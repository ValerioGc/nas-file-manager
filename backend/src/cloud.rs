//! Cloud disks, browsed through the launcher (`/api/cloud` on `NAS_LAUNCHER_SOCKET`, permission
//! `cloud`) and never written. What is chosen comes back to a folder of the NAS, one restore at a
//! time, without replacing a file already there.

use crate::{
    blocking,
    cipher::{bad, passed_on, refusal, unavailable, Refused},
    filesystem::{is_internal, Filesystem},
    launcher::{Interrupted, Launcher, Reply},
    search::SearchIndex,
    Partial,
};
use axum::{
    extract::{Path as RoutePath, Query, State},
    http::StatusCode,
    response::Response,
    routing::get,
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::BTreeSet,
    io,
    sync::{Arc, Mutex, MutexGuard, PoisonError},
    time::{Duration, UNIX_EPOCH},
};

/// Time the launcher may take to answer for the service.
const TIMEOUT: Duration = Duration::from_secs(60);
/// Most files and folders one restore may select.
const MAX_SELECTED: usize = 1000;
/// Folders inside one another that a restore follows.
const MAX_DEPTH: usize = 64;
/// Failed files the page shows by name.
const MAX_FAILURES: usize = 20;
/// Extension of the encrypted copies.
const ENCRYPTED: &str = ".gpg";
/// Operation of the launcher that shows a restore.
const TASK: &str = "nas-file-manager-cloud-restore";

#[derive(Clone)]
pub struct Cloud {
    filesystem: Filesystem,
    launcher: Launcher,
    search: SearchIndex,
    restore: Arc<Mutex<Restore>>,
}

/// The restore under way, or the last one.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Restore {
    pub running: bool,
    pub stopped: bool,
    /// Bytes to download, known once the folders are read, and those downloaded.
    pub total: u64,
    pub done: u64,
    pub restored: usize,
    pub failed: usize,
    pub failures: Vec<Failed>,
    /// What the restore made in the chosen folder that holds encrypted copies, when they are to be
    /// decrypted once it ends.
    pub encrypted: BTreeSet<String>,
    /// Why the restore ended before its last file.
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Failed {
    pub name: String,
    pub reason: String,
}

#[derive(Debug, Clone, Deserialize)]
struct Entry {
    id: String,
    name: String,
    folder: bool,
    size: u64,
    modified: Option<i64>,
}

#[derive(Deserialize)]
struct Listing {
    files: Vec<Entry>,
    next: Option<String>,
}

#[derive(Debug, Deserialize)]
struct FolderQuery {
    folder: Option<String>,
    page: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RestoreRequest {
    /// Folder that holds the selection, the one of the disk when missing.
    folder: Option<String>,
    ids: Vec<String>,
    destination: String,
    #[serde(default)]
    decrypt: bool,
}

/// Why a file, or the whole restore, did not end.
#[derive(Debug, PartialEq, Eq)]
enum Halt {
    Stopped,
    File(String),
    All(String),
}

/// Codes of the launcher that concern one file. Any other one would come back for the next too.
const OF_ONE_FILE: [&str; 2] = ["cloud_missing", "cloud_incomplete"];

fn halt(reply: &Reply) -> Halt {
    let Refused(_, code) = refusal(reply);
    if OF_ONE_FILE.contains(&code.as_str()) {
        Halt::File(code)
    } else {
        Halt::All(code)
    }
}

fn disk_failed(error: &io::Error) -> Halt {
    match error.kind() {
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => {
            Halt::All("nas_full".to_owned())
        }
        _ => Halt::File(error.to_string()),
    }
}

/// Refuses an identifier that could change the address of a request to the launcher.
fn identifier(id: &str) -> Result<(), Refused> {
    let valid = (1..=128).contains(&id.len())
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'));
    valid.then_some(()).ok_or_else(|| bad("cloud_missing"))
}

fn files_address(disk: &str, folder: Option<&str>, page: Option<&str>) -> String {
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    for (name, value) in [("folder", folder), ("page", page)] {
        if let Some(value) = value {
            query.append_pair(name, value);
        }
    }
    format!("/api/cloud/{disk}/files?{}", query.finish())
}

/// The name for the `attempt`th try, the first with the name itself.
fn numbered(name: &str, folder: bool, attempt: usize) -> String {
    if attempt == 0 {
        return name.to_owned();
    }
    match name.rsplit_once('.') {
        Some((stem, extension)) if !folder && !stem.is_empty() => {
            format!("{stem} ({attempt}).{extension}")
        }
        _ => format!("{name} ({attempt})"),
    }
}

/// The part of a restored path that stands right in the folder the restore writes to.
fn top_of<'a>(destination: &str, path: &'a str) -> &'a str {
    let inside = destination.len() + 1;
    path.get(inside..)
        .and_then(|rest| rest.find('/'))
        .map_or(path, |end| &path[..inside + end])
}

/// The first free name for an entry in `folder`, given to `take`, which fails on a taken one.
fn first_free<T>(
    folder: &str,
    entry: &Entry,
    mut take: impl FnMut(&str) -> io::Result<T>,
) -> io::Result<T> {
    let name = &entry.name;
    if name.contains(['/', '\\', '\0'])
        || matches!(name.as_str(), "" | "." | "..")
        || is_internal(name.as_ref())
    {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "invalid_name"));
    }
    (0..1000)
        .map(|attempt| {
            take(&format!(
                "{folder}/{}",
                numbered(name, entry.folder, attempt)
            ))
        })
        .find(|taken| !matches!(taken, Err(error) if error.kind() == io::ErrorKind::AlreadyExists))
        .unwrap_or_else(|| Err(io::ErrorKind::AlreadyExists.into()))
}

impl Cloud {
    pub fn new(filesystem: Filesystem, launcher: Launcher, search: SearchIndex) -> Self {
        Self {
            filesystem,
            launcher,
            search,
            restore: Arc::default(),
        }
    }

    pub fn router<S>(self) -> Router<S>
    where
        S: Clone + Send + Sync + 'static,
    {
        Router::new()
            .route("/api/cloud", get(disks))
            .route("/api/cloud/{disk}/files", get(files))
            .route("/api/cloud/{disk}/restore", axum::routing::post(restore))
            .route("/api/cloud/restore", get(state).delete(stop))
            .with_state(self)
    }

    fn restore(&self) -> MutexGuard<'_, Restore> {
        self.restore.lock().unwrap_or_else(PoisonError::into_inner)
    }

    async fn call(&self, path: &str) -> Result<Reply, Refused> {
        self.launcher
            .fetch("GET", path, None, TIMEOUT)
            .await
            .map_err(unavailable)
    }

    /// Everything a folder of the disk holds.
    async fn list(&self, disk: &str, folder: Option<&str>) -> Result<Vec<Entry>, Halt> {
        let mut entries = Vec::new();
        let mut page: Option<String> = None;
        loop {
            if self.restore().stopped {
                return Err(Halt::Stopped);
            }
            let reply = self
                .call(&files_address(disk, folder, page.as_deref()))
                .await
                .map_err(|Refused(_, reason)| Halt::All(reason))?;
            if reply.status != 200 {
                return Err(halt(&reply));
            }
            let listing: Listing = serde_json::from_slice(&reply.body)
                .map_err(|_| Halt::All("cloud_refused".to_owned()))?;
            entries.extend(listing.files);
            page = listing.next;
            if page.is_none() {
                return Ok(entries);
            }
        }
    }

    fn failed(&self, name: String, reason: String) {
        let mut restore = self.restore();
        restore.failed += 1;
        if restore.failures.len() < MAX_FAILURES {
            restore.failures.push(Failed { name, reason });
        }
    }

    /// Takes note of what went wrong with one file, and gives back what ends the restore.
    fn pass(&self, name: String, result: Result<(), Halt>) -> Result<(), Halt> {
        match result {
            Err(Halt::File(reason)) => {
                self.failed(name, reason);
                Ok(())
            }
            other => other,
        }
    }

    /// Makes the folders of the selection and gives the files to download with their folder.
    async fn prepare(
        &self,
        disk: &str,
        request: &RestoreRequest,
        destination: String,
    ) -> Result<Vec<(String, Entry)>, Halt> {
        let mut selected = self.list(disk, request.folder.as_deref()).await?;
        selected.retain(|entry| request.ids.contains(&entry.id));
        let mut waiting: Vec<(String, Entry, usize)> = selected
            .into_iter()
            .map(|entry| (destination.clone(), entry, 0))
            .collect();
        let mut files = Vec::new();
        while let Some((parent, entry, depth)) = waiting.pop() {
            if !entry.folder {
                self.restore().total += entry.size;
                files.push((parent, entry));
                continue;
            }
            let name = entry.name.clone();
            let opened = self.open_folder(disk, &parent, &entry, depth).await;
            match opened {
                Ok((folder, inside)) => waiting.extend(
                    inside
                        .into_iter()
                        .map(|entry| (folder.clone(), entry, depth + 1)),
                ),
                Err(halt) => self.pass(name, Err(halt))?,
            }
        }
        Ok(files)
    }

    async fn open_folder(
        &self,
        disk: &str,
        parent: &str,
        entry: &Entry,
        depth: usize,
    ) -> Result<(String, Vec<Entry>), Halt> {
        if depth >= MAX_DEPTH {
            return Err(Halt::File("too_deep".to_owned()));
        }
        let inside = self.list(disk, Some(&entry.id)).await?;
        let (filesystem, parent, entry) =
            (self.filesystem.clone(), parent.to_owned(), entry.clone());
        let made = blocking(move || {
            filesystem.verify_nas_mounts()?;
            first_free(&parent, &entry, |path| filesystem.create_directory(path))
        })
        .await
        .map_err(|error| disk_failed(&error))?;
        Ok((made.path, inside))
    }

    /// Downloads one file beside its place and moves it there once complete. Gives its path.
    async fn fetch(&self, disk: &str, folder: &str, entry: &Entry) -> Result<String, Halt> {
        let (path, (destination, partial)) = {
            let (filesystem, folder, entry) =
                (self.filesystem.clone(), folder.to_owned(), entry.clone());
            blocking(move || {
                filesystem.verify_nas_mounts()?;
                first_free(&folder, &entry, |path| {
                    Ok((path.to_owned(), filesystem.upload_paths(path)?))
                })
            })
            .await
            .map_err(|error| disk_failed(&error))?
        };
        let _partial = Partial(Some(partial.clone()));
        let mut file = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&partial)
            .await
            .map_err(|error| disk_failed(&error))?;
        let before = self.restore().done;
        let address = format!("/api/cloud/{disk}/files/{}/content", entry.id);
        let received = |size: usize| {
            let mut restore = self.restore();
            restore.done += size as u64;
            !restore.stopped
        };
        let size = self
            .launcher
            .download(&address, &mut file, received)
            .await
            .map_err(|reason| match reason {
                Interrupted::Stopped => Halt::Stopped,
                Interrupted::Disk(error) => disk_failed(&error),
                Interrupted::Launcher(reason) => Halt::All(reason),
                Interrupted::Refused(reply) => halt(&reply),
            });
        // The progress counts a file as done once passed, whatever came of it.
        self.restore().done = before + entry.size;
        if size? != entry.size {
            return Err(Halt::File("cloud_incomplete".to_owned()));
        }
        let modified = entry
            .modified
            .and_then(|at| u64::try_from(at).ok())
            .map(|at| UNIX_EPOCH + Duration::from_millis(at));
        let file = file.into_std().await;
        let filesystem = self.filesystem.clone();
        blocking(move || {
            if let Some(modified) = modified {
                file.set_modified(modified)?;
            }
            file.sync_all()?;
            filesystem.finish_upload(&partial, &destination)
        })
        .await
        .map_err(|error| disk_failed(&error))?;
        self.restore().restored += 1;
        Ok(path)
    }

    async fn work(
        &self,
        disk: &str,
        request: &RestoreRequest,
        destination: String,
    ) -> Result<(), Halt> {
        let files = self.prepare(disk, request, destination.clone()).await?;
        for (folder, entry) in files {
            if self.restore().stopped {
                return Err(Halt::Stopped);
            }
            let result = self.fetch(disk, &folder, &entry).await.map(|path| {
                if request.decrypt && path.to_lowercase().ends_with(ENCRYPTED) {
                    let top = top_of(&destination, &path).to_owned();
                    self.restore().encrypted.insert(top);
                }
            });
            self.pass(entry.name, result)?;
        }
        Ok(())
    }

    async fn run(self, disk: String, request: RestoreRequest, destination: String) {
        self.launcher
            .start_task(TASK, "Ripristino da disco cloud")
            .await;
        let result = self.work(&disk, &request, destination.clone()).await;
        // The index reads the folder that holds the path it hears.
        self.search.touched(&format!("{destination}/restored"));
        let ended = {
            let mut restore = self.restore();
            restore.running = false;
            if let Err(Halt::All(reason) | Halt::File(reason)) = result {
                restore.error = Some(reason);
            }
            restore.clone()
        };
        let failed = ended.error.is_some() || ended.failed > 0;
        let state = match (ended.stopped, failed) {
            (true, _) => "cancelled",
            (_, true) => "failed",
            _ => "done",
        };
        let detail = format!("{} file", ended.restored);
        self.launcher
            .update_task(TASK, &json!({ "state": state, "detail": detail }))
            .await;
    }
}

async fn disks(State(cloud): State<Cloud>) -> Result<Response, Refused> {
    cloud.call("/api/cloud").await.map(passed_on)
}

async fn files(
    State(cloud): State<Cloud>,
    RoutePath(disk): RoutePath<String>,
    Query(query): Query<FolderQuery>,
) -> Result<Response, Refused> {
    identifier(&disk)?;
    let address = files_address(&disk, query.folder.as_deref(), query.page.as_deref());
    cloud.call(&address).await.map(passed_on)
}

async fn state(State(cloud): State<Cloud>) -> Json<Restore> {
    Json(cloud.restore().clone())
}

/// Starts copying the selection to a folder of the NAS.
async fn restore(
    State(cloud): State<Cloud>,
    RoutePath(disk): RoutePath<String>,
    Json(request): Json<RestoreRequest>,
) -> Result<StatusCode, Refused> {
    identifier(&disk)?;
    request
        .ids
        .iter()
        .chain(&request.folder)
        .try_for_each(|id| identifier(id))?;
    if !(1..=MAX_SELECTED).contains(&request.ids.len()) {
        return Err(bad("invalid_selection"));
    }
    let (filesystem, path) = (cloud.filesystem.clone(), request.destination.clone());
    let destination = blocking(move || {
        filesystem.verify_nas_mounts()?;
        filesystem.shared_folder(&path)
    })
    .await?
    .1
    .path;
    {
        let mut restore = cloud.restore();
        if restore.running {
            return Err(Refused(StatusCode::CONFLICT, "restore_running".to_owned()));
        }
        *restore = Restore {
            running: true,
            ..Restore::default()
        };
    }
    tokio::spawn(cloud.clone().run(disk, request, destination));
    Ok(StatusCode::ACCEPTED)
}

async fn stop(State(cloud): State<Cloud>) -> StatusCode {
    let mut restore = cloud.restore();
    restore.stopped = restore.running;
    StatusCode::NO_CONTENT
}

#[cfg(test)]
#[path = "../tests/cloud.rs"]
mod tests;

//! Encryption of files with the engine of the NAS, reached through the launcher
//! (`/api/cipher` on `NAS_LAUNCHER_SOCKET`, permission `cipher`). The page sends the paths it
//! shows, this module turns them into paths on disk and the answers back, so the browser never
//! learns where the volumes are mounted.

use crate::filesystem::Filesystem;
use crate::launcher::{Launcher, Reply};
use crate::{blocking, status_of};
use axum::{
    extract::{Path as RoutePath, State},
    http::{header::CONTENT_TYPE, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{io, path::PathBuf, time::Duration};

/// Paths of one inspection sent to the launcher, which reads at most 1000.
const INSPECTED_PER_REQUEST: usize = 500;
/// Body sent to the launcher, which refuses more than 32 KiB.
const MAX_BODY: usize = 30 * 1024;
/// Time an operation or an opening may take before the launcher answers.
const ENGINE_TIMEOUT: Duration = Duration::from_secs(130);
/// Most paths one operation may select. Their folders are walked by the engine.
const MAX_SELECTED: usize = 1000;
/// Longest password the launcher passes on.
const MAX_SECRET: usize = 1024;

#[derive(Clone)]
pub struct Cipher {
    filesystem: Filesystem,
    launcher: Launcher,
}

/// Reason a request was refused, with the status sent to the page.
#[derive(Debug, PartialEq, Eq)]
pub struct Refused(pub StatusCode, pub String);

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        (self.0, Json(json!({ "error": self.1 }))).into_response()
    }
}

impl From<io::Error> for Refused {
    fn from(error: io::Error) -> Self {
        Self(
            status_of(&error, StatusCode::BAD_REQUEST),
            error.to_string(),
        )
    }
}

pub(crate) fn bad(reason: &str) -> Refused {
    Refused(StatusCode::BAD_REQUEST, reason.to_owned())
}

pub(crate) fn unavailable(reason: String) -> Refused {
    Refused(StatusCode::SERVICE_UNAVAILABLE, reason)
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct InspectRequest {
    pub paths: Vec<String>,
}

#[derive(Debug, Clone, Copy, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Seal,
    Open,
}

/// Who can open the files an operation encrypts.
#[derive(Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Lock {
    Default,
    Password { password: String },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct JobRequest {
    pub action: Action,
    pub paths: Vec<String>,
    #[serde(default)]
    pub lock: Option<Lock>,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub remember: bool,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PreviewRequest {
    pub path: String,
    #[serde(default)]
    pub password: Option<String>,
    #[serde(default)]
    pub remember: bool,
}

fn secret(value: Option<&String>) -> Result<(), Refused> {
    match value {
        Some(value) if value.is_empty() || value.len() > MAX_SECRET => Err(bad("invalid password")),
        _ => Ok(()),
    }
}

fn too_large() -> Refused {
    Refused(
        StatusCode::PAYLOAD_TOO_LARGE,
        "selection_too_large".to_owned(),
    )
}

/// Refuses an empty selection or one beyond what a single job takes.
fn selection(paths: &[String]) -> Result<(), Refused> {
    match paths.len() {
        0 => Err(bad("the selection is empty")),
        count if count > MAX_SELECTED => Err(too_large()),
        _ => Ok(()),
    }
}

/// The body of an operation for the engine, with the paths on disk.
pub fn job_body(request: &JobRequest, paths: &[PathBuf]) -> Result<Value, Refused> {
    selection(&request.paths)?;
    secret(request.password.as_ref())?;
    let paths: Vec<String> = paths
        .iter()
        .map(|path| path.to_string_lossy().into_owned())
        .collect();
    let body = match (request.action, &request.lock) {
        (Action::Seal, Some(lock)) => {
            if let Lock::Password { password } = lock {
                secret(Some(password))?;
            }
            json!({ "action": "seal", "paths": paths, "lock": lock })
        }
        (Action::Open, None) => json!({
            "action": "open",
            "paths": paths,
            "password": request.password,
            "remember": request.remember,
        }),
        (Action::Seal, None) => return Err(bad("encryption requires a lock")),
        (Action::Open, Some(_)) => return Err(bad("decryption takes no lock")),
    };
    if body.to_string().len() > MAX_BODY {
        return Err(too_large());
    }
    Ok(body)
}

/// Groups of paths small enough for one inspection each.
pub fn batches(paths: &[String]) -> Vec<&[String]> {
    let mut groups = Vec::new();
    let mut start = 0;
    let mut size = 0;
    for (index, path) in paths.iter().enumerate() {
        let cost = path.len() + 4;
        if index > start && (index - start == INSPECTED_PER_REQUEST || size + cost > MAX_BODY) {
            groups.push(&paths[start..index]);
            start = index;
            size = 0;
        }
        size += cost;
    }
    if start < paths.len() {
        groups.push(&paths[start..]);
    }
    groups
}

/// The reason of an answer that is not a success, the `error` of its body when it has one.
pub(crate) fn refusal(reply: &Reply) -> Refused {
    let status = StatusCode::from_u16(reply.status).unwrap_or(StatusCode::BAD_GATEWAY);
    let reason = serde_json::from_slice::<Value>(&reply.body)
        .ok()
        .and_then(|body| body.get("error").and_then(Value::as_str).map(str::to_owned))
        .unwrap_or_else(|| String::from_utf8_lossy(&reply.body).into_owned());
    Refused(status, reason)
}

/// The answer of the launcher passed on to the page as it came, JSON when it names no type.
pub(crate) fn passed_on(reply: Reply) -> Response {
    let status = StatusCode::from_u16(reply.status).unwrap_or(StatusCode::BAD_GATEWAY);
    let kind = reply.kind.unwrap_or_else(|| "application/json".to_owned());
    (status, [(CONTENT_TYPE, kind)], reply.body).into_response()
}

impl Cipher {
    pub fn new(filesystem: Filesystem, launcher: Launcher) -> Self {
        Self {
            filesystem,
            launcher,
        }
    }

    pub fn router<S>(self) -> Router<S>
    where
        S: Clone + Send + Sync + 'static,
    {
        Router::new()
            .route("/api/cipher", get(status))
            .route("/api/cipher/inspect", post(inspect))
            .route("/api/cipher/jobs", post(start))
            .route("/api/cipher/jobs/{id}", get(follow).delete(stop))
            .route("/api/cipher/preview", post(preview))
            .with_state(self)
    }

    async fn call(&self, method: &str, path: &str, body: Option<&Value>) -> Result<Reply, Refused> {
        self.launcher
            .fetch(method, path, body, ENGINE_TIMEOUT)
            .await
            .map_err(unavailable)
    }

    /// Paths on disk of the paths the page sent, in the same order.
    async fn on_disk(&self, paths: Vec<String>) -> Result<Vec<PathBuf>, Refused> {
        let filesystem = self.filesystem.clone();
        Ok(blocking(move || {
            paths
                .iter()
                .map(|path| filesystem.disk_path(path))
                .collect::<io::Result<Vec<_>>>()
        })
        .await?)
    }

    /// Paths of an engine report turned back into the paths the page shows.
    fn shown(&self, mut report: Value) -> Value {
        let show = |value: &mut Value| {
            if let Some(path) = value.as_str() {
                let path = PathBuf::from(path);
                let shown = self.filesystem.display_path(&path).unwrap_or_else(|_| {
                    path.file_name()
                        .map(|name| name.to_string_lossy().into_owned())
                        .unwrap_or_default()
                });
                *value = Value::String(shown);
            }
        };
        if let Some(written) = report.get_mut("written").and_then(Value::as_array_mut) {
            written.iter_mut().for_each(show);
        }
        if let Some(failures) = report.get_mut("failures").and_then(Value::as_array_mut) {
            for failure in failures {
                if let Some(path) = failure.get_mut("path") {
                    show(path);
                }
            }
        }
        report
    }

    fn report(&self, reply: Reply) -> Response {
        if !(200..300).contains(&reply.status) {
            return passed_on(reply);
        }
        match serde_json::from_slice::<Value>(&reply.body) {
            Ok(report) => {
                let status = StatusCode::from_u16(reply.status).unwrap_or(StatusCode::OK);
                (status, Json(self.shown(report))).into_response()
            }
            Err(_) => unavailable("the encryption engine gave a report that cannot be read".into())
                .into_response(),
        }
    }
}

/// Whether the engine is installed and active, as the launcher reports it.
async fn status(State(cipher): State<Cipher>) -> Response {
    match cipher.call("GET", "/api/cipher", None).await {
        Ok(reply) => passed_on(reply),
        Err(refused) => refused.into_response(),
    }
}

/// Whether each file is encrypted, and who can open it. A path that cannot be read here is
/// reported as such without asking the engine.
async fn inspect(
    State(cipher): State<Cipher>,
    Json(request): Json<InspectRequest>,
) -> Result<Json<Vec<Value>>, Refused> {
    let filesystem = cipher.filesystem.clone();
    let shown = request.paths;
    let resolved = {
        let shown = shown.clone();
        blocking(move || {
            Ok(shown
                .iter()
                .map(|path| filesystem.disk_path(path).ok())
                .collect::<Vec<_>>())
        })
        .await?
    };
    let readable: Vec<(usize, String)> = resolved
        .iter()
        .enumerate()
        .filter_map(|(index, path)| {
            path.as_ref()
                .map(|path| (index, path.to_string_lossy().into_owned()))
        })
        .collect();
    let mut states: Vec<Value> = shown
        .iter()
        .map(|path| json!({ "path": path, "state": "unreadable", "error": "invalid_path" }))
        .collect();
    let disk: Vec<String> = readable.iter().map(|(_, path)| path.clone()).collect();
    let mut offset = 0;
    for batch in batches(&disk) {
        let reply = cipher
            .call(
                "POST",
                "/api/cipher/inspect",
                Some(&json!({ "paths": batch })),
            )
            .await?;
        if reply.status != 200 {
            return Err(refusal(&reply));
        }
        let answers: Vec<Value> = serde_json::from_slice(&reply.body).map_err(|_| {
            unavailable("the encryption engine gave an answer that cannot be read".into())
        })?;
        for (position, mut answer) in answers.into_iter().enumerate() {
            let Some((index, _)) = readable.get(offset + position) else {
                break;
            };
            answer["path"] = Value::String(shown[*index].clone());
            states[*index] = answer;
        }
        offset += batch.len();
    }
    Ok(Json(states))
}

/// Starts encrypting or decrypting the selection. The saved previews of the images about to be
/// encrypted are removed first.
async fn start(State(cipher): State<Cipher>, Json(request): Json<JobRequest>) -> Response {
    if let Err(refused) = selection(&request.paths) {
        return refused.into_response();
    }
    let paths = match cipher.on_disk(request.paths.clone()).await {
        Ok(paths) => paths,
        Err(refused) => return refused.into_response(),
    };
    let body = match job_body(&request, &paths) {
        Ok(body) => body,
        Err(refused) => return refused.into_response(),
    };
    if request.action == Action::Seal {
        let filesystem = cipher.filesystem.clone();
        let _ = tokio::task::spawn_blocking(move || filesystem.forget_previews(&paths)).await;
    }
    match cipher.call("POST", "/api/cipher/jobs", Some(&body)).await {
        Ok(reply) => cipher.report(reply),
        Err(refused) => refused.into_response(),
    }
}

async fn follow(State(cipher): State<Cipher>, RoutePath(id): RoutePath<u64>) -> Response {
    match cipher
        .call("GET", &format!("/api/cipher/jobs/{id}"), None)
        .await
    {
        Ok(reply) => cipher.report(reply),
        Err(refused) => refused.into_response(),
    }
}

async fn stop(State(cipher): State<Cipher>, RoutePath(id): RoutePath<u64>) -> Response {
    match cipher
        .call("DELETE", &format!("/api/cipher/jobs/{id}"), None)
        .await
    {
        Ok(reply) if reply.status == 204 => StatusCode::NO_CONTENT.into_response(),
        Ok(reply) => passed_on(reply),
        Err(refused) => refused.into_response(),
    }
}

/// The content of an encrypted file, opened in memory by the engine and never written in clear.
async fn preview(State(cipher): State<Cipher>, Json(request): Json<PreviewRequest>) -> Response {
    if let Err(refused) = secret(request.password.as_ref()) {
        return refused.into_response();
    }
    let path = match cipher.on_disk(vec![request.path]).await {
        Ok(mut paths) => paths.remove(0),
        Err(refused) => return refused.into_response(),
    };
    let body = json!({
        "path": path.to_string_lossy(),
        "password": request.password,
        "remember": request.remember,
    });
    match cipher
        .call("POST", "/api/cipher/preview", Some(&body))
        .await
    {
        Ok(reply) if reply.status == 200 => (
            StatusCode::OK,
            [
                (CONTENT_TYPE, "application/octet-stream"),
                (axum::http::header::CACHE_CONTROL, "no-store"),
            ],
            reply.body,
        )
            .into_response(),
        Ok(reply) => passed_on(reply),
        Err(refused) => refused.into_response(),
    }
}

#[cfg(test)]
#[path = "../tests/cipher.rs"]
mod tests;

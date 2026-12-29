use super::*;
use crate::{
    documents,
    filesystem::{NasVolume, StorageKind},
};
use axum::{
    body::Body,
    http::{header::CONTENT_TYPE, Request},
};
use serde_json::Value;
use std::{
    fs,
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixListener,
};
use tower::ServiceExt;

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Bench {
    base: PathBuf,
    router: Router,
    cloud: Cloud,
    seen: Arc<Mutex<Vec<String>>>,
}

impl Drop for Bench {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

type Answer = (u16, Vec<u8>);

fn listing(files: &Value, next: Option<&str>) -> Answer {
    (
        200,
        json!({ "files": files, "next": next }).to_string().into(),
    )
}

fn refused(code: &str) -> Answer {
    (503, json!({ "error": code }).to_string().into())
}

fn file(id: &str, name: &str, size: usize) -> Value {
    json!({ "id": id, "name": name, "folder": false, "size": size, "modified": 1_700_000_000_000_i64, "note": null })
}

fn folder(id: &str, name: &str) -> Value {
    json!({ "id": id, "name": name, "folder": true, "size": 0, "modified": null, "note": null })
}

const BIG: usize = 300_000;

/// A disk with two pages at its top, a folder in a folder and a file per way of failing.
fn drive(path: &str) -> Answer {
    match path {
        "/api/cloud" => (
            200,
            br#"[{"id":"c-1","name":"Drive","connected":true}]"#.into(),
        ),
        "/api/cloud/c-1/files?" => listing(
            &json!([
                file("a", "a.txt", 1),
                folder("p", "Photos"),
                file("bad", "../up", 1)
            ]),
            Some("2 &"),
        ),
        "/api/cloud/c-1/files?page=2+%26" => listing(
            &json!([
                file("big", "big.bin", BIG),
                file("short", "short.bin", 9),
                file("gone", "gone.bin", 1),
                file("off", "off.bin", 1),
                folder("s", "Sealed"),
                file("top", "top.txt.GPG", 1),
            ]),
            None,
        ),
        "/api/cloud/c-1/files?folder=p" => listing(
            &json!([folder("q", "2026"), file("a", "same.txt", 1)]),
            None,
        ),
        "/api/cloud/c-1/files?folder=s" => listing(
            &json!([folder("t", "in"), file("a", "one.txt.gpg", 1)]),
            None,
        ),
        "/api/cloud/c-1/files?folder=t" => listing(&json!([file("a", "two.txt.gpg", 1)]), None),
        "/api/cloud/c-1/files?folder=q" => listing(&json!([file("a", "in.txt", 1)]), None),
        "/api/cloud/c-1/files/a/content" | "/api/cloud/c-1/files/top/content" => (200, b"a".into()),
        "/api/cloud/c-1/files/big/content" => (200, vec![7; BIG]),
        "/api/cloud/c-1/files/short/content" => (200, b"cut".into()),
        "/api/cloud/c-1/files/off/content" => refused("cloud_offline"),
        _ => refused("cloud_missing"),
    }
}

impl Bench {
    async fn new() -> Self {
        let base = std::env::temp_dir().join(format!(
            "fs-explorer-cloud-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("disk/Back")).unwrap();
        let socket = base.join("launcher.sock");
        let listener = UnixListener::bind(&socket).unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let kept = Arc::clone(&seen);
        tokio::spawn(async move {
            while let Ok((mut stream, _)) = listener.accept().await {
                let mut buffer = [0; 8192];
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                let text = String::from_utf8_lossy(&buffer[..read]).into_owned();
                let path = text.split(' ').nth(1).unwrap_or_default();
                let (status, body) = drive(path);
                kept.lock().unwrap().push(text.clone());
                let head = format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\n\r\n");
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(&body).await;
            }
        });
        let volume = NasVolume {
            id: "vol".to_owned(),
            name: "Dati".to_owned(),
            path: base.join("disk"),
            kind: StorageKind::Device,
        };
        let filesystem = Filesystem::new_nas(&base, vec![volume]).unwrap();
        let pool = documents::open(&base.join("app.sqlite3")).await.unwrap();
        let (search, _) = SearchIndex::new(pool, filesystem.clone());
        let cloud = Cloud::new(filesystem, Launcher::new(Some(socket)), search);
        Self {
            router: cloud.clone().router(),
            base,
            cloud,
            seen,
        }
    }

    async fn send(&self, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .header(CONTENT_TYPE, "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap();
        (status, serde_json::from_slice(&bytes).unwrap_or_default())
    }

    /// Restores entries of the disk to `Back` and gives how it ended.
    async fn restore(&self, ids: &[&str]) -> Restore {
        self.restore_with(ids, false).await
    }

    async fn restore_with(&self, ids: &[&str], decrypt: bool) -> Restore {
        let body = json!({
            "folder": null, "ids": ids, "destination": "vol/Back", "decrypt": decrypt
        });
        let (status, answer) = self.send("POST", "/api/cloud/c-1/restore", body).await;
        assert_eq!(status, StatusCode::ACCEPTED, "{answer}");
        while self.cloud.restore().running {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        self.cloud.restore().clone()
    }

    /// The update that closes the operation, sent to the launcher right after the restore ends.
    async fn closed_task(&self) -> String {
        let sent = async {
            loop {
                let seen = self.seen.lock().unwrap().clone();
                if let Some(update) = seen.into_iter().rfind(|line| line.starts_with("PATCH")) {
                    return update;
                }
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        };
        tokio::time::timeout(Duration::from_secs(10), sent)
            .await
            .expect("the operation was never closed")
    }

    fn back(&self, path: &str) -> PathBuf {
        self.base.join("disk/Back").join(path)
    }

    fn names(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(self.back(""))
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}

#[tokio::test]
async fn shows_the_disks_and_their_folders_as_the_launcher_gives_them() {
    let bench = Bench::new().await;
    let (status, disks) = bench.send("GET", "/api/cloud", json!(null)).await;
    assert_eq!(
        (status, &disks[0]["name"]),
        (StatusCode::OK, &json!("Drive"))
    );
    let (_, top) = bench.send("GET", "/api/cloud/c-1/files", json!(null)).await;
    assert_eq!(top["next"], "2 &");
    let next = "/api/cloud/c-1/files?page=2%20%26";
    let (_, rest) = bench.send("GET", next, json!(null)).await;
    assert_eq!(rest["files"][0]["name"], "big.bin");
    let missing = "/api/cloud/c-1/files?folder=none";
    let (status, answer) = bench.send("GET", missing, json!(null)).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    assert_eq!(answer["error"], "cloud_missing");
    let (status, _) = bench.send("GET", "/api/cloud/c.1/files", json!(null)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn brings_files_and_folders_back_without_replacing_anything() {
    let bench = Bench::new().await;
    fs::write(bench.back("a.txt"), "mine").unwrap();
    fs::create_dir(bench.back("Photos")).unwrap();
    let ended = bench.restore(&["a", "big", "p"]).await;
    assert_eq!(
        ended,
        Restore {
            total: BIG as u64 + 3,
            done: BIG as u64 + 3,
            restored: 4,
            ..Restore::default()
        }
    );
    assert_eq!(
        bench.names(),
        ["Photos", "Photos (1)", "a (1).txt", "a.txt", "big.bin"]
    );
    assert_eq!(fs::read(bench.back("a.txt")).unwrap(), b"mine");
    assert_eq!(fs::read(bench.back("a (1).txt")).unwrap(), b"a");
    assert_eq!(fs::read(bench.back("big.bin")).unwrap(), vec![7; BIG]);
    assert!(bench.back("Photos (1)/2026/in.txt").is_file());
    let modified = fs::metadata(bench.back("big.bin"))
        .unwrap()
        .modified()
        .unwrap();
    assert_eq!(modified, UNIX_EPOCH + Duration::from_secs(1_700_000_000));
    let closed = bench.closed_task().await;
    assert!(closed.contains(r#""state":"done""#), "{closed}");
}

#[tokio::test]
async fn names_what_it_made_with_encrypted_copies_when_asked() {
    let bench = Bench::new().await;
    fs::create_dir(bench.back("Sealed")).unwrap();
    let ended = bench.restore_with(&["a", "p", "s", "top"], true).await;
    let made: Vec<&str> = ended.encrypted.iter().map(String::as_str).collect();
    assert_eq!(made, ["vol/Back/Sealed (1)", "vol/Back/top.txt.GPG"]);
    assert!(bench.back("Sealed (1)/in/two.txt.gpg").is_file());
    assert!(bench.restore(&["s"]).await.encrypted.is_empty());
}

#[tokio::test]
async fn one_bad_file_does_not_hold_back_the_others_and_leaves_nothing_behind() {
    let bench = Bench::new().await;
    let ended = bench.restore(&["bad", "short", "gone", "a"]).await;
    assert_eq!((ended.restored, ended.failed, &ended.error), (1, 3, &None));
    let mut reasons: Vec<_> = ended
        .failures
        .iter()
        .map(|one| one.reason.as_str())
        .collect();
    reasons.sort_unstable();
    assert_eq!(
        reasons,
        ["cloud_incomplete", "cloud_missing", "invalid_name"]
    );
    assert_eq!(bench.names(), ["a.txt"]);
}

#[tokio::test]
async fn ends_when_the_service_is_gone_or_the_restore_is_stopped() {
    let bench = Bench::new().await;
    let ended = bench.restore(&["off"]).await;
    assert_eq!(ended.error.as_deref(), Some("cloud_offline"));
    assert!(bench.names().is_empty());

    let (status, _) = bench
        .send("DELETE", "/api/cloud/restore", json!(null))
        .await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!bench.cloud.restore().stopped);
    *bench.cloud.restore() = Restore {
        running: true,
        ..Restore::default()
    };
    let body = json!({ "folder": "p", "ids": ["a"], "destination": "vol/Back" });
    let (status, answer) = bench.send("POST", "/api/cloud/c-1/restore", body).await;
    assert_eq!(
        (status, &answer["error"]),
        (StatusCode::CONFLICT, &json!("restore_running"))
    );
    bench
        .send("DELETE", "/api/cloud/restore", json!(null))
        .await;
    let request = RestoreRequest {
        folder: None,
        ids: vec!["big".to_owned()],
        destination: String::new(),
        decrypt: false,
    };
    let run = bench
        .cloud
        .clone()
        .run("c-1".to_owned(), request, "vol/Back".to_owned());
    run.await;
    let (_, shown) = bench.send("GET", "/api/cloud/restore", json!(null)).await;
    assert_eq!(
        (&shown["running"], &shown["stopped"]),
        (&json!(false), &json!(true))
    );
    assert_eq!(shown["error"], Value::Null);
    assert!(bench.names().is_empty());

    // A stop during the download leaves no half file.
    let entry: Entry = serde_json::from_value(file("big", "big.bin", BIG)).unwrap();
    assert_eq!(
        bench.cloud.fetch("c-1", "vol/Back", &entry).await,
        Err(Halt::Stopped)
    );
    assert!(bench.names().is_empty());
}

#[tokio::test]
async fn refuses_a_restore_it_cannot_make() {
    let bench = Bench::new().await;
    let many: Vec<String> = (0..1001).map(|id| id.to_string()).collect();
    for (ids, destination) in [
        (json!([]), "vol/Back"),
        (json!(many), "vol/Back"),
        (json!(["../x"]), "vol/Back"),
        (json!(["a"]), "vol/none"),
        (json!(["a"]), ""),
        (json!(["a"]), "vol/../.."),
    ] {
        let body = json!({ "folder": null, "ids": ids, "destination": destination });
        let (status, _) = bench.send("POST", "/api/cloud/c-1/restore", body).await;
        assert!(status.is_client_error(), "{destination} {status}");
    }
    assert!(!bench.cloud.restore().running);
}

#[test]
fn numbers_a_taken_name_and_knows_a_full_disk() {
    assert_eq!(numbered("a.tar.gz", false, 0), "a.tar.gz");
    assert_eq!(numbered("a.tar.gz", false, 2), "a.tar (2).gz");
    assert_eq!(numbered(".env", false, 1), ".env (1)");
    assert_eq!(numbered("v1.2", true, 1), "v1.2 (1)");
    assert_eq!(
        disk_failed(&io::ErrorKind::StorageFull.into()),
        Halt::All("nas_full".to_owned())
    );
}

use super::*;
use crate::filesystem::{NasVolume, PreviewSize, StorageKind};
use axum::{body::Body, http::Request};
use std::{
    fs,
    path::Path,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixListener,
};
use tower::ServiceExt;

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Scratch(PathBuf);

impl Scratch {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "fs-explorer-cipher-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(path.join("root/Foto")).unwrap();
        fs::write(path.join("root/note.txt"), "note").unwrap();
        Self(path)
    }

    fn root(&self) -> PathBuf {
        self.0.join("root").canonicalize().unwrap()
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

type Seen = Arc<Mutex<Vec<(String, String)>>>;

/// A launcher that answers each request with `answer(method and path, body)`.
fn launcher(
    socket: &Path,
    answer: impl Fn(&str, &str) -> (u16, &'static str, String) + Send + Sync + 'static,
) -> Seen {
    let listener = UnixListener::bind(socket).expect("socket");
    let seen: Seen = Arc::default();
    let kept = Arc::clone(&seen);
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = Vec::new();
            let mut buffer = [0; 8192];
            loop {
                let read = stream.read(&mut buffer).await.unwrap_or(0);
                request.extend_from_slice(&buffer[..read]);
                let text = String::from_utf8_lossy(&request).into_owned();
                let complete = text.split_once("\r\n\r\n").is_some_and(|(head, body)| {
                    let length = head
                        .lines()
                        .find_map(|line| line.strip_prefix("Content-Length: "))
                        .and_then(|length| length.parse::<usize>().ok())
                        .unwrap_or(0);
                    body.len() >= length
                });
                if read == 0 || complete {
                    break;
                }
            }
            let text = String::from_utf8_lossy(&request).into_owned();
            let (head, body) = text.split_once("\r\n\r\n").unwrap_or((&text, ""));
            let line = head
                .lines()
                .next()
                .and_then(|line| line.rsplit_once(' '))
                .map(|(start, _)| start.to_owned())
                .unwrap_or_default();
            let (status, kind, reply) = answer(&line, body);
            kept.lock().unwrap().push((line, body.to_owned()));
            let reply = format!(
                "HTTP/1.1 {status} X\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n\r\n{reply}",
                reply.len()
            );
            let _ = stream.write_all(reply.as_bytes()).await;
        }
    });
    seen
}

fn socket(scratch: &Scratch) -> PathBuf {
    scratch.0.join("launcher.sock")
}

fn app(scratch: &Scratch, socket: Option<PathBuf>) -> Router {
    let filesystem = Filesystem::new(scratch.0.join("root")).unwrap();
    Cipher::new(filesystem, Launcher::new(socket)).router()
}

async fn send(app: Router, method: &str, uri: &str, body: Value) -> (StatusCode, String, Vec<u8>) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let kind = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|kind| kind.to_str().ok())
        .unwrap_or_default()
        .to_owned();
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    (status, kind, bytes.to_vec())
}

fn json_of(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap()
}

fn request(action: Action, lock: Option<Lock>, password: Option<&str>) -> JobRequest {
    JobRequest {
        action,
        paths: vec!["note.txt".to_owned()],
        lock,
        password: password.map(str::to_owned),
        remember: true,
    }
}

#[test]
fn builds_the_body_of_an_operation_for_the_engine() {
    let paths = [PathBuf::from("/srv/storage/disk/note.txt")];
    let seal = job_body(&request(Action::Seal, Some(Lock::Default), None), &paths).unwrap();
    assert_eq!(
        seal,
        json!({ "action": "seal", "paths": ["/srv/storage/disk/note.txt"], "lock": { "kind": "default" } })
    );
    let own = Lock::Password {
        password: "a long enough password".to_owned(),
    };
    let sealed = job_body(&request(Action::Seal, Some(own), None), &paths).unwrap();
    assert_eq!(sealed["lock"]["password"], "a long enough password");
    let open = job_body(&request(Action::Open, None, Some("secret")), &paths).unwrap();
    assert_eq!(
        open,
        json!({ "action": "open", "paths": ["/srv/storage/disk/note.txt"], "password": "secret", "remember": true })
    );
}

#[test]
fn refuses_operations_that_do_not_hold_together() {
    let paths = [PathBuf::from("/srv/storage/disk/note.txt")];
    let refused = |request: JobRequest| job_body(&request, &paths).unwrap_err().0;
    assert_eq!(
        refused(request(Action::Seal, None, None)),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        refused(request(Action::Open, Some(Lock::Default), None)),
        StatusCode::BAD_REQUEST
    );
    assert_eq!(
        refused(request(Action::Open, None, Some(""))),
        StatusCode::BAD_REQUEST
    );
    let empty = Lock::Password {
        password: String::new(),
    };
    assert_eq!(
        refused(request(Action::Seal, Some(empty), None)),
        StatusCode::BAD_REQUEST
    );
    let mut none = request(Action::Seal, Some(Lock::Default), None);
    none.paths.clear();
    assert_eq!(refused(none), StatusCode::BAD_REQUEST);
    let long = vec![PathBuf::from(format!("/{}", "a".repeat(4000))); 10];
    let mut many = request(Action::Seal, Some(Lock::Default), None);
    many.paths = vec!["a".to_owned(); 10];
    let too_large = job_body(&many, &long).unwrap_err();
    assert_eq!(
        too_large,
        Refused(
            StatusCode::PAYLOAD_TOO_LARGE,
            "selection_too_large".to_owned()
        )
    );
    many.paths = vec!["a".to_owned(); 1001];
    assert_eq!(job_body(&many, &paths).unwrap_err(), too_large);
}

#[test]
fn splits_inspections_by_count_and_by_size() {
    let short = vec!["/a".to_owned(); 1200];
    let groups = batches(&short);
    assert_eq!(
        groups.iter().map(|group| group.len()).collect::<Vec<_>>(),
        [500, 500, 200]
    );
    let long = vec!["x".repeat(4000); 20];
    let groups = batches(&long);
    assert!(groups.len() > 1);
    assert!(groups
        .iter()
        .all(|group| group.iter().map(|path| path.len() + 4).sum::<usize>() <= MAX_BODY));
    assert_eq!(groups.iter().map(|group| group.len()).sum::<usize>(), 20);
    assert!(batches(&[]).is_empty());
}

#[tokio::test]
async fn inspects_with_paths_on_disk_and_answers_with_the_paths_shown() {
    let scratch = Scratch::new();
    let root = scratch.root();
    let seen = launcher(&socket(&scratch), |_, body| {
        let request: Value = serde_json::from_str(body).unwrap();
        let path = request["paths"][0].as_str().unwrap().to_owned();
        let answer = json!([{ "path": path, "state": "encrypted", "lock": { "kind": "default" } }]);
        (200, "application/json", answer.to_string())
    });
    let (status, _, body) = send(
        app(&scratch, Some(socket(&scratch))),
        "POST",
        "/api/cipher/inspect",
        json!({ "paths": ["note.txt", "missing/file.txt"] }),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        json_of(&body),
        json!([
            { "path": "note.txt", "state": "encrypted", "lock": { "kind": "default" } },
            { "path": "missing/file.txt", "state": "unreadable", "error": "invalid_path" }
        ])
    );
    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 1);
    assert_eq!(seen[0].0, "POST /api/cipher/inspect");
    let sent: Value = serde_json::from_str(&seen[0].1).unwrap();
    assert_eq!(
        sent["paths"],
        json!([root.join("note.txt").to_string_lossy()])
    );
}

#[tokio::test]
async fn passes_on_a_refused_inspection() {
    let scratch = Scratch::new();
    launcher(&socket(&scratch), |_, _| {
        (
            409,
            "application/json",
            r#"{"error":"not_active"}"#.to_owned(),
        )
    });
    let (status, _, body) = send(
        app(&scratch, Some(socket(&scratch))),
        "POST",
        "/api/cipher/inspect",
        json!({ "paths": ["note.txt"] }),
    )
    .await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(json_of(&body), json!({ "error": "not_active" }));
}

#[tokio::test]
async fn starts_an_operation_and_shows_its_report_with_the_paths_of_the_page() {
    let scratch = Scratch::new();
    let root = scratch.root();
    image::RgbImage::from_pixel(64, 64, image::Rgb([10, 200, 90]))
        .save(root.join("Foto/photo.png"))
        .unwrap();
    let filesystem = Filesystem::new(&root).unwrap();
    filesystem
        .preview("Foto/photo.png", PreviewSize::Small)
        .unwrap();
    assert_eq!(filesystem.preview_cache_items().unwrap(), 1);

    let disk = root.clone();
    let seen = launcher(&socket(&scratch), move |line, _| {
        let report = json!({
            "id": 7,
            "action": "seal",
            "state": if line.starts_with("POST") { "running" } else { "done" },
            "files_total": 2,
            "files_done": 2,
            "written": [disk.join("Foto/photo.png.gpg")],
            "failures": [{ "path": disk.join("note.txt"), "error": "io" }],
        });
        let status = if line.starts_with("POST") { 202 } else { 200 };
        (status, "application/json", report.to_string())
    });
    let cipher = Cipher::new(filesystem.clone(), Launcher::new(Some(socket(&scratch))));
    let (status, _, body) = send(
        cipher.clone().router(),
        "POST",
        "/api/cipher/jobs",
        json!({ "action": "seal", "paths": ["Foto", "note.txt"], "lock": { "kind": "default" } }),
    )
    .await;
    assert_eq!(status, StatusCode::ACCEPTED);
    let report = json_of(&body);
    assert_eq!(report["written"], json!(["Foto/photo.png.gpg"]));
    assert_eq!(report["failures"][0]["path"], "note.txt");
    assert_eq!(filesystem.preview_cache_items().unwrap(), 0);

    let (status, _, body) = send(cipher.router(), "GET", "/api/cipher/jobs/7", json!(null)).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_of(&body)["state"], "done");

    let seen = seen.lock().unwrap();
    let sent: Value = serde_json::from_str(&seen[0].1).unwrap();
    assert_eq!(
        sent["paths"],
        json!([
            root.join("Foto").to_string_lossy(),
            root.join("note.txt").to_string_lossy()
        ])
    );
    assert_eq!(seen[1].0, "GET /api/cipher/jobs/7");
}

#[tokio::test]
async fn refuses_an_operation_outside_the_folders_of_the_page() {
    let scratch = Scratch::new();
    let (status, _, _) = send(
        app(&scratch, None),
        "POST",
        "/api/cipher/jobs",
        json!({ "action": "seal", "paths": ["../etc/passwd"], "lock": { "kind": "default" } }),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (status, _, _) = send(
        app(&scratch, None),
        "POST",
        "/api/cipher/jobs",
        json!({ "action": "open", "paths": ["note.txt"], "lock": { "kind": "default" } }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn a_refused_operation_leaves_a_notification() {
    let scratch = Scratch::new();
    fs::write(scratch.root().join("note.txt"), "x").unwrap();
    let seen = launcher(&socket(&scratch), |line, _| {
        if line == "POST /api/cipher/jobs" {
            let refusal = r#"{"error":"access_denied"}"#.to_owned();
            (403, "application/json", refusal)
        } else {
            (200, "application/json", "{}".to_owned())
        }
    });
    let (status, _, body) = send(
        app(&scratch, Some(socket(&scratch))),
        "POST",
        "/api/cipher/jobs",
        json!({ "action": "seal", "paths": ["note.txt"], "lock": { "kind": "default" } }),
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(json_of(&body)["error"], "access_denied");
    let seen = seen.lock().unwrap();
    assert_eq!(seen[1].0, "POST /api/notifications");
    let sent: Value = serde_json::from_str(&seen[1].1).unwrap();
    assert_eq!(sent["key"], "taskFailed");
    assert_eq!(
        sent["params"],
        json!({ "name": "Encrypt files", "reason": "access_denied" })
    );
}

#[tokio::test]
async fn stops_an_operation_and_passes_on_what_the_engine_refuses() {
    let scratch = Scratch::new();
    launcher(&socket(&scratch), |line, _| {
        if line.ends_with("/1") {
            (204, "text/plain", String::new())
        } else {
            (
                404,
                "application/json",
                r#"{"error":"job_not_found"}"#.to_owned(),
            )
        }
    });
    let router = app(&scratch, Some(socket(&scratch)));
    let (status, _, _) = send(router.clone(), "DELETE", "/api/cipher/jobs/1", json!(null)).await;
    assert_eq!(status, StatusCode::NO_CONTENT);
    let (status, _, body) = send(router.clone(), "DELETE", "/api/cipher/jobs/2", json!(null)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(json_of(&body)["error"], "job_not_found");
    let (status, _, _) = send(router, "GET", "/api/cipher/jobs/2", json!(null)).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn opens_a_file_in_memory_and_never_lets_the_browser_keep_it() {
    let scratch = Scratch::new();
    let root = scratch.root();
    let seen = launcher(&socket(&scratch), |_, body| {
        let request: Value = serde_json::from_str(body).unwrap();
        if request["password"] == "right password" {
            (200, "application/octet-stream", "plain content".to_owned())
        } else {
            (
                400,
                "application/json",
                r#"{"error":"wrong_password"}"#.to_owned(),
            )
        }
    });
    let router = app(&scratch, Some(socket(&scratch)));
    let response = router
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/cipher/preview")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({ "path": "note.txt.gpg", "password": "right password" }).to_string(),
                ))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["cache-control"], "no-store");
    let bytes = axum::body::to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap();
    assert_eq!(&bytes[..], b"plain content");

    let (status, kind, body) = send(
        router.clone(),
        "POST",
        "/api/cipher/preview",
        json!({ "path": "note.txt.gpg", "password": "wrong" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert_eq!(kind, "application/json");
    assert_eq!(json_of(&body)["error"], "wrong_password");

    let (status, _, _) = send(
        router,
        "POST",
        "/api/cipher/preview",
        json!({ "path": "note.txt.gpg", "password": "" }),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let seen = seen.lock().unwrap();
    assert_eq!(seen.len(), 2);
    let sent: Value = serde_json::from_str(&seen[0].1).unwrap();
    assert_eq!(
        sent["path"],
        root.join("note.txt.gpg").to_string_lossy().as_ref()
    );
    assert_eq!(sent["remember"], false);
}

#[tokio::test]
async fn reports_the_state_of_the_engine_or_that_the_launcher_is_missing() {
    let scratch = Scratch::new();
    launcher(&socket(&scratch), |_, _| {
        (
            200,
            "application/json",
            r#"{"installed":true,"active":true}"#.to_owned(),
        )
    });
    let (status, _, body) = send(
        app(&scratch, Some(socket(&scratch))),
        "GET",
        "/api/cipher",
        json!(null),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(json_of(&body)["active"], true);
    let (status, _, _) = send(app(&scratch, None), "GET", "/api/cipher", json!(null)).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

#[test]
fn resolves_paths_on_disk_like_the_engine_and_refuses_a_volume() {
    let scratch = Scratch::new();
    let root = scratch.root();
    fs::create_dir_all(root.join("disk/Documenti")).unwrap();
    let filesystem = Filesystem::new_nas(
        &root,
        vec![NasVolume {
            id: "disk".to_owned(),
            name: "Disk".to_owned(),
            path: root.join("disk"),
            kind: StorageKind::Device,
        }],
    )
    .unwrap();
    assert_eq!(
        filesystem.disk_path("disk/Documenti/new.txt").unwrap(),
        root.join("disk/Documenti/new.txt")
    );
    assert_eq!(
        filesystem
            .display_path(&root.join("disk/Documenti/new.txt"))
            .unwrap(),
        "disk/Documenti/new.txt"
    );
    assert_eq!(
        filesystem.disk_path("disk").unwrap_err().kind(),
        io::ErrorKind::PermissionDenied
    );
    assert!(filesystem.disk_path("other/file.txt").is_err());
}

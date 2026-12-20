use std::{
    env,
    os::unix::fs::{symlink, PermissionsExt},
    path::PathBuf,
    sync::atomic::{AtomicU64, Ordering},
};

use axum::{body::Body, http::Request, Router};
use tower::ServiceExt;

use super::*;

static TEST_COUNTER: AtomicU64 = AtomicU64::new(0);

fn folder() -> (Router, PathBuf) {
    let root = env::temp_dir().join(format!(
        "fs-explorer-contents-{}-{}",
        std::process::id(),
        TEST_COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    fs::create_dir(&root).unwrap();
    fs::write(root.join("notes.txt"), "first").unwrap();
    (crate::router(Filesystem::new(&root).unwrap()), root)
}

struct Answer {
    status: StatusCode,
    tag: String,
    body: Vec<u8>,
}

async fn ask(
    app: &Router,
    method: &str,
    path: &str,
    expected: Option<&str>,
    body: impl Into<Body>,
) -> Answer {
    let mut request = Request::builder()
        .method(method)
        .uri(format!("/api/contents?path={path}"));
    if let Some(expected) = expected {
        request = request.header(IF_MATCH, expected);
    }
    let response = app
        .clone()
        .oneshot(request.body(body.into()).unwrap())
        .await
        .unwrap();
    Answer {
        status: response.status(),
        tag: response
            .headers()
            .get(ETAG)
            .map(|value| value.to_str().unwrap().to_owned())
            .unwrap_or_default(),
        body: axum::body::to_bytes(response.into_body(), usize::MAX)
            .await
            .unwrap()
            .to_vec(),
    }
}

#[tokio::test]
async fn replaces_the_version_read_and_keeps_its_permissions() {
    let (app, root) = folder();
    let file = root.join("notes.txt");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o640)).unwrap();

    let read = ask(&app, "GET", "notes.txt", None, "").await;
    assert_eq!(
        (read.status, &read.body[..]),
        (StatusCode::OK, &b"first"[..])
    );

    let saved = ask(&app, "PUT", "notes.txt", Some(&read.tag), "second").await;
    assert_eq!(saved.status, StatusCode::OK);
    assert_ne!(saved.tag, read.tag);
    assert_eq!(fs::read(&file).unwrap(), b"second");
    assert_eq!(
        fs::metadata(&file).unwrap().permissions().mode() & 0o777,
        0o640
    );
    assert_eq!(fs::read_dir(&root).unwrap().count(), 1);

    let again = ask(&app, "PUT", "notes.txt", Some(&saved.tag), "third").await;
    assert_eq!(again.status, StatusCode::OK);
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn a_file_changed_meanwhile_is_replaced_only_on_request() {
    let (app, root) = folder();
    let read = ask(&app, "GET", "notes.txt", None, "").await;
    fs::write(root.join("notes.txt"), "from elsewhere").unwrap();

    let refused = ask(&app, "PUT", "notes.txt", Some(&read.tag), "mine").await;
    assert_eq!(refused.status, StatusCode::PRECONDITION_FAILED);
    let missing = ask(&app, "PUT", "notes.txt", None, "mine").await;
    assert_eq!(missing.status, StatusCode::PRECONDITION_REQUIRED);
    assert_eq!(fs::read(root.join("notes.txt")).unwrap(), b"from elsewhere");

    let forced = ask(&app, "PUT", "notes.txt", Some("*"), "mine").await;
    assert_eq!(forced.status, StatusCode::OK);
    assert_eq!(fs::read(root.join("notes.txt")).unwrap(), b"mine");
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn refuses_what_is_not_a_small_regular_file_inside_the_disks() {
    let (app, root) = folder();
    let outside = root.with_extension("outside");
    fs::write(&outside, "secret").unwrap();
    symlink(&outside, root.join("link.txt")).unwrap();
    fs::File::create(root.join("large.txt"))
        .unwrap()
        .set_len(MAX_BYTES as u64 + 1)
        .unwrap();
    fs::create_dir(root.join("folder")).unwrap();
    let _socket = std::os::unix::net::UnixListener::bind(root.join("socket")).unwrap();

    for (path, status) in [
        ("", StatusCode::BAD_REQUEST),
        ("missing.txt", StatusCode::NOT_FOUND),
        ("link.txt", StatusCode::FORBIDDEN),
        ("..%2Fsecret", StatusCode::FORBIDDEN),
        ("folder", StatusCode::BAD_REQUEST),
        ("socket", StatusCode::BAD_REQUEST),
    ] {
        let read = ask(&app, "GET", path, None, "").await;
        assert_eq!(read.status, status, "read {path}");
        let written = ask(&app, "PUT", path, Some("*"), "text").await;
        assert_eq!(written.status, status, "write {path}");
    }
    let read = ask(&app, "GET", "large.txt", None, "").await;
    assert_eq!(read.status, StatusCode::PAYLOAD_TOO_LARGE);
    let written = ask(
        &app,
        "PUT",
        "notes.txt",
        Some("*"),
        vec![b'a'; MAX_BYTES + 1],
    )
    .await;
    assert_eq!(written.status, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!(fs::read(&outside).unwrap(), b"secret");
    assert_eq!(fs::read(root.join("notes.txt")).unwrap(), b"first");
    fs::remove_file(outside).unwrap();
    fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn a_read_only_file_stays_as_it_is() {
    let (app, root) = folder();
    let file = root.join("notes.txt");
    fs::set_permissions(&file, fs::Permissions::from_mode(0o440)).unwrap();
    let refused = ask(&app, "PUT", "notes.txt", Some("*"), "mine").await;
    assert_eq!(refused.status, StatusCode::FORBIDDEN);
    assert_eq!(fs::read(&file).unwrap(), b"first");
    fs::remove_dir_all(root).unwrap();
}

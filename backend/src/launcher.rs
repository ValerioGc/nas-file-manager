//! Client for the launcher socket `NAS_LAUNCHER_SOCKET`. The launcher identifies this app by its
//! cgroup and lets it write only as itself. Explorer uses it to publish its network shares to Samba
//! (`crate::shares`), and the search index (`crate::search`) uses it to keep the app running,
//! report its first build as a NAS operation, read the inotify limit and warn when it is near. The
//! encryption of files (`crate::cipher`) reaches the engine of the NAS through it, and the browser
//! of the cloud disks (`crate::cloud`) their files.

use serde_json::{json, Value};
use std::{path::PathBuf, time::Duration};
use tokio::{
    fs::File,
    io::{AsyncReadExt, AsyncWriteExt},
    net::UnixStream,
};

const ID: &str = "nas-file-manager";
const TIMEOUT: Duration = Duration::from_secs(10);
/// Longest refusal read from a download, headers included.
const MAX_REFUSAL: usize = 64 * 1024;
/// Longest silence of a download, beyond the time the launcher itself waits for its service.
const STALLED: Duration = Duration::from_secs(150);

#[derive(Debug, Clone, Default)]
pub struct Launcher {
    socket: Option<PathBuf>,
}

/// Status and body of a launcher response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Answer {
    pub status: u16,
    pub body: String,
}

/// Status, content type and raw body of a launcher response.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Reply {
    pub status: u16,
    pub kind: Option<String>,
    pub body: Vec<u8>,
}

/// Why a download did not end.
#[derive(Debug)]
pub enum Interrupted {
    Stopped,
    Disk(std::io::Error),
    Launcher(String),
    Refused(Reply),
}

impl Launcher {
    pub fn new(socket: Option<PathBuf>) -> Self {
        Self { socket }
    }

    pub fn from_env() -> Self {
        Self::new(
            std::env::var_os("NAS_LAUNCHER_SOCKET")
                .filter(|value| !value.is_empty())
                .map(PathBuf::from),
        )
    }

    pub async fn request(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
    ) -> Result<Answer, String> {
        let reply = self.fetch(method, path, body, TIMEOUT).await?;
        Ok(Answer {
            status: reply.status,
            body: String::from_utf8_lossy(&reply.body).into_owned(),
        })
    }

    /// Request whose answer is kept as bytes, for content that is not text, with its own time
    /// limit.
    pub async fn fetch(
        &self,
        method: &str,
        path: &str,
        body: Option<&Value>,
        timeout: Duration,
    ) -> Result<Reply, String> {
        let socket = self.socket.as_ref().ok_or("no launcher socket")?;
        let body = body.map(Value::to_string).unwrap_or_default();
        let exchange = async {
            let mut stream = UnixStream::connect(socket)
                .await
                .map_err(|error| format!("the launcher is not reachable: {error}"))?;
            let request = format!(
                "{method} {path} HTTP/1.1\r\nHost: nas\r\nConnection: close\r\n\
                 Content-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            stream
                .write_all(request.as_bytes())
                .await
                .map_err(|error| format!("the launcher did not take the request: {error}"))?;
            let mut raw = Vec::new();
            stream
                .read_to_end(&mut raw)
                .await
                .map_err(|error| format!("the launcher did not answer: {error}"))?;
            reply(&raw)
        };
        tokio::time::timeout(timeout, exchange)
            .await
            .map_err(|_| "the launcher did not answer in time".to_owned())?
    }

    /// Writes the body of an answer to `file` as it comes, so it never sits in memory. `received`
    /// hears the size of each part and stops the download by answering false. Gives the answer when
    /// the launcher refuses, and the size of the body otherwise.
    pub async fn download(
        &self,
        path: &str,
        file: &mut File,
        received: impl Fn(usize) -> bool,
    ) -> Result<u64, Interrupted> {
        let lost = |reason: std::io::Error| Interrupted::Launcher(reason.to_string());
        let socket = self
            .socket
            .as_ref()
            .ok_or_else(|| Interrupted::Launcher("no launcher socket".to_owned()))?;
        let mut stream = UnixStream::connect(socket).await.map_err(lost)?;
        // HTTP/1.0 has no chunks, so what follows the headers is the content alone.
        let request = format!("GET {path} HTTP/1.0\r\nHost: nas\r\n\r\n");
        stream.write_all(request.as_bytes()).await.map_err(lost)?;

        let mut head = Vec::new();
        let mut buffer = vec![0; 64 * 1024];
        let mut size = 0;
        let mut writing = false;
        loop {
            let read = tokio::time::timeout(STALLED, stream.read(&mut buffer))
                .await
                .map_err(|_| Interrupted::Launcher("the download stalled".to_owned()))?
                .map_err(lost)?;
            let mut part = &buffer[..read];
            if !writing {
                head.extend_from_slice(part);
                let start = head.windows(4).position(|window| window == b"\r\n\r\n");
                let ok = head.split(|byte| *byte == b' ').nth(1) == Some(b"200");
                match start {
                    Some(start) if ok => {
                        writing = true;
                        part = &head[start + 4..];
                    }
                    _ if read == 0 || head.len() > MAX_REFUSAL => {
                        return Err(
                            reply(&head).map_or_else(Interrupted::Launcher, Interrupted::Refused)
                        );
                    }
                    _ => continue,
                }
            }
            if !part.is_empty() {
                file.write_all(part).await.map_err(Interrupted::Disk)?;
                size += part.len() as u64;
                if !received(part.len()) {
                    return Err(Interrupted::Stopped);
                }
            }
            if read == 0 {
                return Ok(size);
            }
        }
    }

    /// Fire and forget request that is only logged. Does nothing without the socket.
    async fn send(&self, method: &str, path: &str, body: &Value) {
        if self.socket.is_none() {
            return;
        }
        match self.request(method, path, Some(body)).await {
            Ok(answer) if answer.status < 300 => {}
            Ok(answer) => eprintln!("<4>the launcher refused {method} {path}: {}", answer.body),
            Err(reason) => eprintln!("<4>{method} {path} was not sent: {reason}"),
        }
    }

    /// Tells the launcher whether this app has background work.
    pub async fn background(&self, needed: bool) {
        self.send(
            "PUT",
            "/api/apps/self/background",
            &json!({ "needed": needed }),
        )
        .await;
    }

    /// Registers an operation in the NAS operation list. It cannot be paused or stopped.
    pub async fn start_task(&self, id: &str, name: &str) {
        let task = json!({
            "id": id,
            "source": ID,
            "name": name,
            "pausable": false,
            "cancellable": false,
        });
        self.send("POST", "/api/tasks", &task).await;
    }

    /// Reports the progress of an operation, or closes it with `state`.
    pub async fn update_task(&self, id: &str, update: &Value) {
        self.send("PATCH", &format!("/api/tasks/{id}"), update)
            .await;
    }

    /// Launcher notification under the name of this app. `key` and `params` let the launcher
    /// translate it.
    pub async fn notify(&self, title: &str, message: &str, key: &str, params: &Value) {
        let notification = json!({
            "title": title,
            "message": message,
            "source": ID,
            "tone": "warning",
            "key": key,
            "params": params,
        });
        self.send("POST", "/api/notifications", &notification).await;
    }

    /// Per-user inotify watch limit, which this app cannot read itself.
    pub async fn inotify_limit(&self) -> Option<u64> {
        let answer = self
            .request("GET", "/api/system/inotify", None)
            .await
            .ok()
            .filter(|answer| answer.status == 200)?;
        serde_json::from_str::<Value>(&answer.body).ok()?["maxUserWatches"].as_u64()
    }
}

/// Status and body of a response, chunked or not.
pub fn parse(raw: &[u8]) -> Result<Answer, String> {
    let reply = reply(raw)?;
    Ok(Answer {
        status: reply.status,
        body: String::from_utf8_lossy(&reply.body).into_owned(),
    })
}

/// Status, content type and body of a response, chunked or not.
pub fn reply(raw: &[u8]) -> Result<Reply, String> {
    let end = raw
        .windows(4)
        .position(|window| window == b"\r\n\r\n")
        .ok_or("the launcher answered something that is not HTTP")?;
    let head = String::from_utf8_lossy(&raw[..end]);
    let body = &raw[end + 4..];
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|code| code.parse().ok())
        .ok_or("the launcher answered without a status")?;
    let header = |name: &str| {
        head.lines().skip(1).find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.trim()
                .eq_ignore_ascii_case(name)
                .then(|| value.trim().to_owned())
        })
    };
    let chunked =
        header("transfer-encoding").is_some_and(|value| value.eq_ignore_ascii_case("chunked"));
    let body = if chunked {
        dechunk(body)
    } else {
        body.to_vec()
    };
    Ok(Reply {
        status,
        kind: header("content-type"),
        body,
    })
}

fn dechunk(mut body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(line) = body.windows(2).position(|window| window == b"\r\n") {
        let size = std::str::from_utf8(&body[..line])
            .ok()
            .and_then(|size| usize::from_str_radix(size.trim(), 16).ok());
        let rest = &body[line + 2..];
        match size {
            Some(size) if size > 0 && rest.len() >= size => {
                out.extend_from_slice(&rest[..size]);
                body = rest[size..].strip_prefix(b"\r\n").unwrap_or(&rest[size..]);
            }
            _ => break,
        }
    }
    out
}

#[cfg(test)]
#[path = "../tests/launcher.rs"]
mod tests;

//! The content of one small file, read and replaced as a whole. Text Editor works on it. A tag tells
//! the version read, so a file changed meanwhile is never replaced by mistake.

use std::{
    fs::{self, Metadata},
    io::{self, Write},
    path::Path,
    time::UNIX_EPOCH,
};

use axum::{
    body::Bytes,
    extract::{DefaultBodyLimit, Query, State},
    http::{
        header::{CACHE_CONTROL, CONTENT_TYPE, ETAG, IF_MATCH},
        HeaderMap, StatusCode,
    },
    response::{IntoResponse, Response},
    routing::{get, MethodRouter},
    Extension, Json,
};

use crate::{
    blocking,
    filesystem::{FileEntry, Filesystem},
    required,
    search::SearchIndex,
    touched, ApiError, Partial, PathQuery,
};

/// Largest content read or written.
pub const MAX_BYTES: usize = 5 * 1024 * 1024;

#[derive(Debug)]
enum Refused {
    Io(io::Error),
    TooLarge,
    Changed,
}

impl From<io::Error> for Refused {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

impl IntoResponse for Refused {
    fn into_response(self) -> Response {
        match self {
            Self::Io(error) => ApiError(error).into_response(),
            Self::TooLarge => {
                (StatusCode::PAYLOAD_TOO_LARGE, "the file is too large").into_response()
            }
            Self::Changed => {
                (StatusCode::PRECONDITION_FAILED, "the file has changed").into_response()
            }
        }
    }
}

pub(crate) fn routes() -> MethodRouter<Filesystem> {
    get(read)
        .put(replace)
        .layer(DefaultBodyLimit::max(MAX_BYTES))
}

fn tag_of(metadata: &Metadata) -> String {
    let modified = metadata
        .modified()
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |elapsed| elapsed.as_nanos());
    format!("\"{modified:x}-{:x}\"", metadata.len())
}

/// Metadata of a regular file. A pipe or a device would block whoever opens it.
fn regular(path: &Path) -> io::Result<Metadata> {
    let metadata = fs::metadata(path)?;
    if metadata.is_file() {
        Ok(metadata)
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "path is not a regular file",
        ))
    }
}

fn content(filesystem: &Filesystem, path: &str) -> Result<(String, Vec<u8>), Refused> {
    let path = filesystem.file_path(path)?;
    let metadata = regular(&path)?;
    if metadata.len() > MAX_BYTES as u64 {
        return Err(Refused::TooLarge);
    }
    Ok((tag_of(&metadata), fs::read(path)?))
}

/// Replaces the content in one step, through a partial file beside it. `expected` is the tag of the
/// version read, or `*` for any.
fn write(
    filesystem: &Filesystem,
    path: &str,
    expected: &str,
    bytes: &[u8],
) -> Result<(String, FileEntry), Refused> {
    let path = filesystem.file_path(path)?;
    let current = regular(&path)?;
    if expected != "*" && expected != tag_of(&current) {
        return Err(Refused::Changed);
    }
    // A rename would replace a read-only file too.
    fs::OpenOptions::new().write(true).open(&path)?;

    let partial = Filesystem::partial_beside(&path)?;
    let _partial = Partial(Some(partial.clone()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&partial)?;
    file.write_all(bytes)?;
    file.set_permissions(current.permissions())?;
    file.sync_all()?;
    let tag = tag_of(&file.metadata()?);
    fs::rename(&partial, &path)?;
    Ok((tag, filesystem.entry_from_path(path)?))
}

async fn read(
    State(filesystem): State<Filesystem>,
    Query(query): Query<PathQuery>,
) -> Result<Response, Refused> {
    let path = required(query.path).map_err(|error| Refused::Io(error.0))?;
    let (tag, bytes) = blocking(move || Ok(content(&filesystem, &path))).await??;
    Ok((
        [
            (ETAG, tag),
            (CONTENT_TYPE, "application/octet-stream".to_owned()),
            (CACHE_CONTROL, "no-store".to_owned()),
        ],
        bytes,
    )
        .into_response())
}

async fn replace(
    State(filesystem): State<Filesystem>,
    search: Option<Extension<SearchIndex>>,
    Query(query): Query<PathQuery>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, Refused> {
    let path = required(query.path).map_err(|error| Refused::Io(error.0))?;
    let Some(expected) = headers
        .get(IF_MATCH)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned)
    else {
        return Ok((StatusCode::PRECONDITION_REQUIRED, "If-Match is missing").into_response());
    };
    let (tag, entry) = blocking(move || Ok(write(&filesystem, &path, &expected, &body))).await??;
    touched(search.as_ref(), &[&entry.path]);
    Ok(([(ETAG, tag)], Json(entry)).into_response())
}

#[cfg(test)]
#[path = "../tests/contents.rs"]
mod tests;

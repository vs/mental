//! `mentaldbg serve`: hands one project's files to the viewer, on
//! 127.0.0.1 only, and nothing else to anyone. The files are those of
//! `.mental/` that the core reads and those the anchors name, when they lie
//! inside the project. Building the snapshot is the core's job, in the
//! browser.

use std::fs;
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, TcpListener};
use std::path::{Component, Path, PathBuf};
use std::thread;
use std::time::{Duration, UNIX_EPOCH};

use anyhow::{Context, bail};
use mental_model::{Anchor, jsonl};

use crate::{Project, Revision, Source};

/// The longest request head read; the viewer's are well under 2 KiB.
const HEAD_LIMIT: usize = 16 * 1024;
/// How long a client may take to send its request.
const READ_TIMEOUT: Duration = Duration::from_secs(5);
/// How long a client may take to read its answer, the largest file included.
const WRITE_TIMEOUT: Duration = Duration::from_secs(30);

/// The files of `.mental/` the core reads, by their path in the project.
const MODEL_FILES: [&str; 6] = [
    ".mental/anchors.jsonl",
    ".mental/diagnostics.jsonl",
    ".mental/model/build_unit.jsonl",
    ".mental/model/format.json",
    ".mental/model/pin.jsonl",
    ".mental/model/site.jsonl",
];

/// Serves the project in `dir` and the viewer in `ui` until the process is
/// stopped, after printing its URL as the first line of `out`.
///
/// # Errors
///
/// When `dir` has no `.mental/` or is not UTF-8, `ui` is not a folder, or
/// the port cannot be had.
pub fn serve(dir: &Path, port: u16, ui: &Path, out: &mut dyn Write) -> anyhow::Result<()> {
    let dir = dir
        .canonicalize()
        .with_context(|| format!("cannot open the project directory `{}`", dir.display()))?;
    if !dir.join(".mental").is_dir() {
        bail!(
            "`{}` has no `.mental/`; run `mentalc build` there first",
            dir.display()
        );
    }
    dir.to_str()
        .with_context(|| format!("the project directory `{}` is not UTF-8", dir.display()))?;
    if !ui.is_dir() {
        bail!(
            "the viewer's folder `{}` is not there; build it with `mise run viewer`, or name \
             another with --ui",
            ui.display()
        );
    }
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port)).with_context(|| {
        format!("cannot listen on 127.0.0.1:{port}; it may be in use: choose another with --port")
    })?;
    let port = listener
        .local_addr()
        .context("cannot read the port the system gave")?
        .port();
    writeln!(out, "http://127.0.0.1:{port}/")
        .and_then(|()| out.flush())
        .context("cannot print the URL")?;
    // One thread per connection and one request per connection: a client
    // that reads slowly, or keeps a connection open, holds up no other.
    // A connection that failed before it was accepted is the client's loss.
    for mut stream in listener.incoming().flatten() {
        let (dir, ui) = (dir.clone(), ui.to_path_buf());
        thread::spawn(move || {
            // A client that left, or never finished asking, gets nothing.
            let _ = stream
                .set_read_timeout(Some(READ_TIMEOUT))
                .and_then(|()| stream.set_write_timeout(Some(WRITE_TIMEOUT)))
                .and_then(|()| exchange(&mut stream, &dir, &ui, port));
        });
    }
    Ok(())
}

/// One request of a connection and its answer, then the connection closes.
fn exchange(stream: &mut (impl Read + Write), dir: &Path, ui: &Path, port: u16) -> io::Result<()> {
    let answer = match read_request(stream)? {
        Ok(request) => answer(&request, dir, ui, port),
        Err(problem) => text(400, problem),
    };
    answer.write_to(stream)
}

/// What `serve` needs of a request.
#[derive(Debug, PartialEq, Eq)]
struct Request {
    method: String,
    path: String,
    host: Option<String>,
    origin: Option<String>,
}

/// The request at the start of `reader`, or what is wrong with it.
///
/// # Errors
///
/// When reading fails, as when the client takes too long.
fn read_request(reader: &mut impl Read) -> io::Result<Result<Request, &'static str>> {
    let mut head = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let read = reader.read(&mut chunk)?;
        if read == 0 {
            return Ok(Err("the request ended before its head did"));
        }
        head.extend_from_slice(&chunk[..read]);
        let within = &head[..head.len().min(HEAD_LIMIT)];
        if let Some(start) = within.windows(4).position(|end| end == b"\r\n\r\n") {
            return Ok(parse(&within[..start + 4]));
        }
        if head.len() >= HEAD_LIMIT {
            return Ok(Err("the request's head is longer than 16 KiB"));
        }
    }
}

/// A complete request head, parsed by httparse.
fn parse(head: &[u8]) -> Result<Request, &'static str> {
    let mut headers = [httparse::EMPTY_HEADER; 64];
    let mut request = httparse::Request::new(&mut headers);
    match request.parse(head) {
        Ok(httparse::Status::Complete(_)) => {}
        Ok(httparse::Status::Partial) | Err(_) => return Err("the request's head does not read"),
    }
    // A Host or Origin that does not read is refused, never taken as absent:
    // an absent Origin passes the origin check.
    let header = |name: &str| {
        request
            .headers
            .iter()
            .find(|header| header.name.eq_ignore_ascii_case(name))
            .map(|header| String::from_utf8(header.value.to_vec()))
            .transpose()
            .map_err(|_| "the request's Host or Origin is not UTF-8")
    };
    let (host, origin) = (header("Host")?, header("Origin")?);
    Ok(Request {
        method: request
            .method
            .expect("httparse gives a complete head its method")
            .to_owned(),
        path: request
            .path
            .expect("httparse gives a complete head its path")
            .to_owned(),
        host,
        origin,
    })
}

/// An answer: its status, its type, and its body.
#[derive(Debug, PartialEq, Eq)]
struct Answer {
    status: u16,
    content_type: &'static str,
    /// The answer changes with the project, so no cache keeps it.
    fresh: bool,
    body: Vec<u8>,
}

impl Answer {
    fn write_to(&self, out: &mut impl Write) -> io::Result<()> {
        let reason = match self.status {
            200 => "OK",
            400 => "Bad Request",
            403 => "Forbidden",
            404 => "Not Found",
            405 => "Method Not Allowed",
            _ => "Internal Server Error",
        };
        let cache = if self.fresh {
            "Cache-Control: no-store\r\n"
        } else {
            ""
        };
        write!(
            out,
            "HTTP/1.1 {} {reason}\r\nContent-Type: {}\r\nContent-Length: {}\r\n{cache}Connection: close\r\n\r\n",
            self.status,
            self.content_type,
            self.body.len(),
        )?;
        out.write_all(&self.body)?;
        out.flush()
    }
}

/// The answer to one request.
fn answer(request: &Request, dir: &Path, ui: &Path, port: u16) -> Answer {
    if !request
        .host
        .as_deref()
        .is_some_and(|host| allowed_host(host, port))
    {
        return text(
            403,
            "mentaldbg serve only answers on 127.0.0.1 and localhost",
        );
    }
    if request
        .origin
        .as_deref()
        .is_some_and(|origin| !allowed_origin(origin, port))
    {
        return text(403, "mentaldbg serve answers only its own pages");
    }
    if request.method != "GET" {
        return text(405, "mentaldbg serve answers only GET");
    }
    let path = request.path.split(['?', '#']).next().unwrap_or_default();
    match path {
        "/api/project" => match project(dir) {
            Ok(project) => json(&project),
            Err(error) => text(500, &format!("{error:#}")),
        },
        "/api/revision" => json(&Revision {
            revision: revision(dir),
        }),
        _ => ui_file(ui, path),
    }
}

/// `true` for `127.0.0.1:<port>` and `localhost:<port>`, the names a page
/// of this server is opened under. Checking it stops DNS rebinding.
fn allowed_host(host: &str, port: u16) -> bool {
    host == format!("127.0.0.1:{port}") || host == format!("localhost:{port}")
}

/// `true` for the origins of this server's own pages.
fn allowed_origin(origin: &str, port: u16) -> bool {
    origin
        .strip_prefix("http://")
        .is_some_and(|host| allowed_host(host, port))
}

/// The project's files as they are now. An anchored file that is absent,
/// outside the project or not text is left out, so its anchors are broken.
///
/// # Errors
///
/// When a file of `.mental/` is there but cannot be read as text.
pub fn project(dir: &Path) -> anyhow::Result<Project> {
    let mut files = Vec::new();
    for path in MODEL_FILES {
        let full = dir.join(path);
        if full.is_file() {
            let text = fs::read_to_string(&full).with_context(|| {
                format!("cannot read `{path}` as text; run `mentalc build` to write it again")
            })?;
            files.push(Source {
                path: path.to_owned(),
                text,
            });
        }
    }
    for path in anchored(dir) {
        if let Ok(text) = fs::read_to_string(dir.join(&path)) {
            files.push(Source { path, text });
        }
    }
    files.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(Project {
        revision: revision(dir),
        dir: dir.to_string_lossy().into_owned(),
        files,
    })
}

/// A text that changes whenever a served file does: one line per file that
/// is there, sorted by path, with its length and modification time.
#[must_use]
pub fn revision(dir: &Path) -> String {
    let mut paths: Vec<String> = MODEL_FILES.map(str::to_owned).into();
    paths.extend(anchored(dir));
    paths.sort();
    paths
        .iter()
        .filter_map(|path| {
            let meta = fs::metadata(dir.join(path)).ok()?;
            let modified = meta
                .modified()
                .ok()
                .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |since| since.as_nanos());
            Some(format!("{path} {} {modified}\n", meta.len()))
        })
        .collect()
}

/// The paths the anchors name that lie inside `dir`, each once. Anchors
/// that do not read name nothing: the core reports them.
fn anchored(dir: &Path) -> Vec<String> {
    let Ok(text) = fs::read_to_string(dir.join(".mental/anchors.jsonl")) else {
        return Vec::new();
    };
    let Ok(anchors) = jsonl::read::<Anchor>(&text) else {
        return Vec::new();
    };
    let mut paths: Vec<String> = anchors
        .into_iter()
        .map(|anchor| anchor.path)
        .filter(|path| inside(dir, path).is_some())
        .collect();
    paths.sort();
    paths.dedup();
    paths
}

/// The file at `path` under `root`, when `path` is relative, has only
/// plain names, and its file, links followed, lies under `root`.
fn inside(root: &Path, path: &str) -> Option<PathBuf> {
    let relative = Path::new(path);
    let plain = !path.is_empty()
        && relative
            .components()
            .all(|component| matches!(component, Component::Normal(_)));
    if !plain {
        return None;
    }
    let full = root.join(relative).canonicalize().ok()?;
    let root = root.canonicalize().ok()?;
    (full.starts_with(&root) && full.is_file()).then_some(full)
}

/// A file of the viewer's folder: `/` is its `index.html`. A name that
/// starts with a dot is never served.
fn ui_file(ui: &Path, path: &str) -> Answer {
    let relative = match path.strip_prefix('/') {
        Some("") => "index.html",
        Some(relative) if !relative.split('/').any(|name| name.starts_with('.')) => relative,
        Some(_) | None => return text(404, "not found"),
    };
    let Some(full) = inside(ui, relative) else {
        return if relative == "index.html" {
            text(404, "the viewer is not built: run `mise run viewer`")
        } else {
            text(404, "not found")
        };
    };
    match fs::read(&full) {
        Ok(body) => Answer {
            status: 200,
            content_type: content_type(&full),
            fresh: false,
            body,
        },
        Err(_) => text(404, "not found"),
    }
}

fn content_type(path: &Path) -> &'static str {
    match path.extension().and_then(|extension| extension.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript",
        Some("css") => "text/css",
        Some("json" | "map") => "application/json",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("woff2") => "font/woff2",
        Some("png") => "image/png",
        _ => "application/octet-stream",
    }
}

fn json<T: serde::Serialize>(value: &T) -> Answer {
    Answer {
        status: 200,
        content_type: "application/json",
        fresh: true,
        body: serde_json::to_vec(value).expect("a project is written as JSON"),
    }
}

fn text(status: u16, message: &str) -> Answer {
    Answer {
        status,
        content_type: "text/plain; charset=utf-8",
        fresh: false,
        body: message.as_bytes().to_vec(),
    }
}

#[cfg(test)]
mod tests;

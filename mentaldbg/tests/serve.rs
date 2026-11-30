//! `mentaldbg serve`, asked over HTTP: run in this process through the
//! command line's `run`, so its coverage is recorded, and once as the binary
//! users get.

mod reference;

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;
use std::{fs, os::unix::fs::symlink, thread};

use clap::Parser;
use mentaldbg::{Cli, Project};
use tempfile::TempDir;

/// A running `mentaldbg serve`. One in this process runs until the tests
/// end; the binary is stopped when dropped.
struct Server {
    child: Option<Child>,
    port: u16,
}

impl Drop for Server {
    fn drop(&mut self) {
        if let Some(child) = &mut self.child {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// The port in the URL that is the first line `serve` prints.
fn port(out: impl Read) -> u16 {
    let mut line = String::new();
    BufReader::new(out)
        .read_line(&mut line)
        .expect("the server prints its URL");
    line.strip_prefix("http://127.0.0.1:")
        .and_then(|rest| rest.strip_suffix("/\n"))
        .and_then(|port| port.parse().ok())
        .unwrap_or_else(|| panic!("the first line is the URL, not {line:?}"))
}

/// An answer: its status code, its headers as written, its body.
struct Answer {
    status: u16,
    head: String,
    body: String,
}

impl Server {
    fn start(dir: &Path, ui: &Path) -> Server {
        let cli = Cli::parse_from([
            "mentaldbg".as_ref(),
            "serve".as_ref(),
            dir.as_os_str(),
            "--ui".as_ref(),
            ui.as_os_str(),
        ]);
        let (out, mut into) = std::io::pipe().expect("a pipe can be made");
        thread::spawn(move || {
            if let Err(error) = mentaldbg::run(&cli, &mut into) {
                let _ = writeln!(into, "{error:#}");
            }
        });
        Server {
            child: None,
            port: port(out),
        }
    }

    fn start_binary(dir: &Path, ui: &Path) -> Server {
        let mut child = Command::new(env!("CARGO_BIN_EXE_mentaldbg"))
            .arg("serve")
            .arg(dir)
            .arg("--ui")
            .arg(ui)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("the binary starts");
        let port = port(child.stdout.take().expect("stdout is piped"));
        Server {
            child: Some(child),
            port,
        }
    }

    fn host(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }

    /// `GET path` with the server's own `Host` and the extra header lines.
    fn get(&self, path: &str, extra: &str) -> Answer {
        self.request(
            &format!("GET {path}"),
            &format!("Host: {}\r\n{extra}", self.host()),
        )
    }

    fn request(&self, line: &str, headers: &str) -> Answer {
        let mut stream =
            TcpStream::connect(("127.0.0.1", self.port)).expect("the server accepts connections");
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .expect("a timeout can be set");
        write!(stream, "{line} HTTP/1.0\r\n{headers}\r\n").expect("the request is sent");
        let mut answer = String::new();
        stream
            .read_to_string(&mut answer)
            .expect("the server answers in text");
        let (head, body) = answer.split_once("\r\n\r\n").expect("an answer has a head");
        let status = head[9..12].parse().expect("the status line has a code");
        Answer {
            status,
            head: head.to_owned(),
            body: body.to_owned(),
        }
    }

    fn project(&self) -> Project {
        let answer = self.get("/api/project", "");
        assert_eq!(answer.status, 200, "{}", answer.body);
        serde_json::from_str(&answer.body).expect("the project is JSON")
    }
}

/// report-jobs with its reference model laid out as `.mental/`.
fn report_jobs() -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    for (path, text) in reference::project("report-jobs") {
        write(dir.path(), &path, &text);
    }
    dir
}

fn write(dir: &Path, path: &str, text: &str) {
    let path = dir.join(path);
    fs::create_dir_all(path.parent().expect("a file has a folder")).expect("folders can be made");
    fs::write(path, text).expect("the directory is writable");
}

/// A UI folder with an `index.html` and a script.
fn ui() -> TempDir {
    let dir = TempDir::new().expect("a temporary directory can be made");
    write(
        dir.path(),
        "index.html",
        "<!doctype html><title>viewer</title>",
    );
    write(dir.path(), "assets/app.js", "export {};");
    dir
}

fn paths(project: &Project) -> Vec<&str> {
    project
        .files
        .iter()
        .map(|file| file.path.as_str())
        .collect()
}

#[test]
fn f5_serves_project() {
    let (dir, ui) = (report_jobs(), ui());
    let server = Server::start(dir.path(), ui.path());
    let project = server.project();
    assert_eq!(
        paths(&project),
        [
            ".mental/anchors.jsonl",
            ".mental/diagnostics.jsonl",
            ".mental/model/build_unit.jsonl",
            ".mental/model/format.json",
            ".mental/model/pin.jsonl",
            ".mental/model/site.jsonl",
            "pyproject.toml",
            "src/app/api.py",
            "src/app/cli.py",
            "src/app/db.py",
            "src/app/models.py",
            "src/app/tasks.py",
            "uv.lock",
        ]
    );
    let canonical = dir.path().canonicalize().unwrap();
    assert_eq!(project.dir, canonical.to_str().unwrap());
    assert_eq!(project.revision.lines().count(), 13);
    let files: Vec<mentaldbg::File<'_>> = project
        .files
        .iter()
        .map(|file| mentaldbg::File {
            path: &file.path,
            text: &file.text,
        })
        .collect();
    assert_eq!(mentaldbg::snapshot(&files).unwrap().edges.len(), 133);
    let answer = server.get("/api/project", "");
    assert!(answer.head.contains("Content-Type: application/json"));
    assert!(answer.head.contains("Cache-Control: no-store"));

    let page = server.get("/", "");
    assert_eq!(
        (page.status, page.body.as_str()),
        (200, "<!doctype html><title>viewer</title>")
    );
    assert!(page.head.contains("Content-Type: text/html; charset=utf-8"));
    let script = server.get("/assets/app.js?v=1", "");
    assert_eq!((script.status, script.body.as_str()), (200, "export {};"));
    assert!(script.head.contains("Content-Type: text/javascript"));
}

#[test]
fn f5_revision_changes_on_rebuild_and_on_source_edit() {
    let (dir, ui) = (report_jobs(), ui());
    let server = Server::start(dir.path(), ui.path());
    let revision = || {
        let answer = server.get("/api/revision", "");
        assert_eq!(answer.status, 200);
        let value: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
        value["revision"].as_str().unwrap().to_owned()
    };
    let first = revision();
    assert_eq!(first, revision());
    assert_eq!(first, server.project().revision);

    write(
        dir.path(),
        ".mental/diagnostics.jsonl",
        "{\"code\":\"syntax-error\",\"message\":\"m\"}\n",
    );
    let rebuilt = revision();
    assert_ne!(rebuilt, first);

    let tasks = dir.path().join("src/app/tasks.py");
    let text = fs::read_to_string(&tasks).unwrap();
    fs::write(&tasks, format!("# edited\n{text}")).unwrap();
    assert_ne!(revision(), rebuilt);
}

#[test]
fn f5_refuses_foreign_host() {
    let (dir, ui) = (report_jobs(), ui());
    let server = Server::start(dir.path(), ui.path());
    let port = server.port;
    for host in [
        "evil.example",
        "evil.example:80",
        &format!("evil.example:{port}"),
        "127.0.0.1",
    ] {
        let answer = server.request("GET /api/project", &format!("Host: {host}\r\n"));
        assert_eq!(answer.status, 403, "Host: {host}");
        assert!(
            answer.body.contains("only answers on 127.0.0.1"),
            "{}",
            answer.body
        );
    }
    assert_eq!(server.request("GET /api/project", "").status, 403);
    let local = server.request("GET /api/revision", &format!("Host: localhost:{port}\r\n"));
    assert_eq!(local.status, 200);
}

#[test]
fn f5_refuses_foreign_origin() {
    let (dir, ui) = (report_jobs(), ui());
    let server = Server::start(dir.path(), ui.path());
    let port = server.port;
    for origin in [
        "http://evil.example",
        "null",
        &format!("http://localhost.evil:{port}"),
    ] {
        let answer = server.get("/api/project", &format!("Origin: {origin}\r\n"));
        assert_eq!(answer.status, 403, "Origin: {origin}");
    }
    for origin in [
        format!("http://127.0.0.1:{port}"),
        format!("http://localhost:{port}"),
    ] {
        let answer = server.get("/api/revision", &format!("Origin: {origin}\r\n"));
        assert_eq!(answer.status, 200, "Origin: {origin}");
    }
}

#[test]
fn f5_refuses_other_paths() {
    let (dir, ui) = (report_jobs(), ui());
    write(ui.path(), "../secret.txt", "secret");
    let server = Server::start(dir.path(), ui.path());
    for path in [
        "/api/file?path=/etc/passwd",
        "/../Cargo.toml",
        "/../secret.txt",
        "/assets/../../secret.txt",
        "/.mental/anchors.jsonl",
        "/missing.js",
        "/assets",
        "//etc/passwd",
    ] {
        let answer = server.get(path, "");
        assert_eq!(answer.status, 404, "{path}");
        assert!(!answer.body.contains("secret"), "{path}");
    }
    let post = server.request("POST /api/project", &format!("Host: {}\r\n", server.host()));
    assert_eq!(post.status, 405);
}

#[test]
fn f5_never_reads_outside_project() {
    let root = TempDir::new().unwrap();
    let dir = root.path().join("shop");
    write(root.path(), "outside.txt", "outside");
    write(&dir, "src/ok.py", "ok\n");
    symlink(root.path().join("outside.txt"), dir.join("link.txt")).unwrap();
    write(&dir, ".mental/model/format.json", "{\"version\":2}\n");
    let anchors = [
        ("a", "../outside.txt"),
        ("b", "/etc/passwd"),
        ("c", "link.txt"),
        ("d", "src/ok.py"),
        ("e", "src/../src/ok.py"),
    ]
    .map(|(id, path)| {
        format!(
            "{{\"id\":\"shop/unit:{id}\",\"path\":\"{path}\",\"lines\":[1,1],\"quote\":\"ok\"}}\n"
        )
    })
    .concat();
    write(&dir, ".mental/anchors.jsonl", &anchors);
    let ui = ui();
    let server = Server::start(&dir, ui.path());
    let project = server.project();
    assert_eq!(
        paths(&project),
        [
            ".mental/anchors.jsonl",
            ".mental/model/format.json",
            "src/ok.py"
        ]
    );
    assert!(project.files.iter().all(|file| file.text != "outside"));
}

#[test]
fn f5_unreadable_anchored_file_is_left_out() {
    let (dir, ui) = (report_jobs(), ui());
    fs::write(dir.path().join("src/app/db.py"), [0xff, 0xfe, b'\n']).unwrap();
    fs::remove_file(dir.path().join("src/app/cli.py")).unwrap();
    let server = Server::start(dir.path(), ui.path());
    let project = server.project();
    let paths = paths(&project);
    assert!(!paths.contains(&"src/app/db.py"));
    assert!(!paths.contains(&"src/app/cli.py"));
    assert!(paths.contains(&"src/app/tasks.py"));
}

#[test]
fn f5_a_model_file_that_is_not_text_is_a_server_error() {
    let (dir, ui) = (report_jobs(), ui());
    fs::write(dir.path().join(".mental/model/pin.jsonl"), [0xff]).unwrap();
    let server = Server::start(dir.path(), ui.path());
    let answer = server.get("/api/project", "");
    assert_eq!(answer.status, 500);
    assert!(
        answer.body.contains(".mental/model/pin.jsonl"),
        "{}",
        answer.body
    );
    assert_eq!(server.get("/api/revision", "").status, 200);
}

#[test]
fn f5_a_client_that_does_not_read_delays_no_other() {
    let (dir, ui) = (report_jobs(), ui());
    write(ui.path(), "assets/big.js", &"x".repeat(32 << 20));
    let server = Server::start(dir.path(), ui.path());
    let mut stalled = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    write!(
        stalled,
        "GET /assets/big.js HTTP/1.0\r\nHost: {}\r\n\r\n",
        server.host()
    )
    .unwrap();
    std::thread::sleep(Duration::from_millis(200));
    let started = std::time::Instant::now();
    assert_eq!(server.get("/api/revision", "").status, 200);
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "the answer took {:?} behind a client that does not read",
        started.elapsed()
    );
    drop(stalled);
}

#[test]
fn f5_the_binary_prints_its_url_and_answers() {
    let (dir, ui) = (report_jobs(), ui());
    let server = Server::start_binary(dir.path(), ui.path());
    assert_eq!(server.get("/api/revision", "").status, 200);
}

#[test]
fn f5_ui_without_index_says_how_to_build_it() {
    let dir = report_jobs();
    let ui = TempDir::new().unwrap();
    let server = Server::start(dir.path(), ui.path());
    let answer = server.get("/", "");
    assert_eq!(answer.status, 404);
    assert!(answer.body.contains("mise run viewer"), "{}", answer.body);
}

/// Runs `mentaldbg` to its end and gives its exit code and stderr.
fn run(args: &[&str], dir: &Path) -> (Option<i32>, String) {
    let output = Command::new(env!("CARGO_BIN_EXE_mentaldbg"))
        .args(args)
        .current_dir(dir)
        .output()
        .expect("the binary runs");
    (
        output.status.code(),
        String::from_utf8(output.stderr).expect("stderr is text"),
    )
}

#[test]
fn f5_no_model_exits_2() {
    let dir = TempDir::new().unwrap();
    let (code, stderr) = run(&["serve"], dir.path());
    assert_eq!(code, Some(2));
    assert!(stderr.contains("has no `.mental/`"), "{stderr}");
    assert!(stderr.contains("run `mentalc build`"), "{stderr}");
}

#[test]
fn f5_port_in_use_exits_2() {
    let taken = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = taken.local_addr().unwrap().port();
    let (dir, ui) = (report_jobs(), ui());
    let ui = ui.path().to_str().unwrap();
    let (code, stderr) = run(
        &["serve", ".", "--port", &port.to_string(), "--ui", ui],
        dir.path(),
    );
    assert_eq!(code, Some(2));
    assert!(stderr.contains(&format!("127.0.0.1:{port}")), "{stderr}");
    assert!(stderr.contains("--port"), "{stderr}");
}

#[test]
fn f5_missing_ui_folder_exits_2() {
    let dir = report_jobs();
    let missing = PathBuf::from("no-such-ui");
    let (code, stderr) = run(
        &["serve", ".", "--ui", missing.to_str().unwrap()],
        dir.path(),
    );
    assert_eq!(code, Some(2));
    assert!(stderr.contains("no-such-ui"), "{stderr}");
    assert!(stderr.contains("mise run viewer"), "{stderr}");
}

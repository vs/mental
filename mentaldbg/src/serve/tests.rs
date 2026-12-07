use std::fs;

use tempfile::TempDir;

use super::*;

#[test]
fn only_the_servers_own_names_are_hosts() {
    assert!(allowed_host("127.0.0.1:4000", 4000));
    assert!(allowed_host("localhost:4000", 4000));
    for host in [
        "127.0.0.1:4001",
        "127.0.0.1",
        "localhost",
        "evil:4000",
        "",
        "LOCALHOST:4000",
    ] {
        assert!(!allowed_host(host, 4000), "{host}");
    }
}

#[test]
fn only_the_servers_own_pages_are_origins() {
    assert!(allowed_origin("http://127.0.0.1:4000", 4000));
    assert!(allowed_origin("http://localhost:4000", 4000));
    for origin in [
        "https://localhost:4000",
        "http://localhost:4000/",
        "null",
        "localhost:4000",
    ] {
        assert!(!allowed_origin(origin, 4000), "{origin}");
    }
}

#[test]
fn inside_takes_only_plain_relative_paths_under_the_root() {
    let root = TempDir::new().unwrap();
    fs::create_dir(root.path().join("src")).unwrap();
    fs::write(root.path().join("src/app.py"), "x").unwrap();
    assert!(inside(root.path(), "src/app.py").is_some());
    for path in [
        "",
        "/src/app.py",
        "../src/app.py",
        "src/../src/app.py",
        "./src/app.py",
        "src",
        "src/none.py",
    ] {
        assert_eq!(inside(root.path(), path), None, "{path}");
    }
    assert_eq!(inside(&root.path().join("gone"), "src/app.py"), None);
}

#[test]
fn every_kind_of_ui_file_has_its_type() {
    let cases = [
        ("a.html", "text/html; charset=utf-8"),
        ("a.js", "text/javascript"),
        ("a.mjs", "text/javascript"),
        ("a.css", "text/css"),
        ("a.json", "application/json"),
        ("a.js.map", "application/json"),
        ("a.wasm", "application/wasm"),
        ("a.svg", "image/svg+xml"),
        ("a.woff2", "font/woff2"),
        ("a.png", "image/png"),
        ("a.bin", "application/octet-stream"),
        ("LICENSE", "application/octet-stream"),
    ];
    for (name, expected) in cases {
        assert_eq!(content_type(Path::new(name)), expected, "{name}");
    }
}

#[test]
fn a_dotted_name_in_the_ui_is_never_served() {
    let ui = TempDir::new().unwrap();
    fs::write(ui.path().join(".env"), "SECRET=1").unwrap();
    assert_eq!(ui_file(ui.path(), "/.env").status, 404);
    assert_eq!(ui_file(ui.path(), "no-slash").status, 404);
}

#[test]
fn a_ui_file_that_cannot_be_read_is_not_found() {
    use std::os::unix::fs::PermissionsExt;
    let ui = TempDir::new().unwrap();
    let locked = ui.path().join("locked.js");
    fs::write(&locked, "x").unwrap();
    fs::set_permissions(&locked, fs::Permissions::from_mode(0o000)).unwrap();
    assert_eq!(ui_file(ui.path(), "/locked.js").status, 404);
}

#[test]
fn a_project_that_is_not_there_says_so() {
    let ui = TempDir::new().unwrap();
    let error = serve(&ui.path().join("gone"), 0, ui.path(), &mut Vec::new()).unwrap_err();
    assert!(
        format!("{error:#}").starts_with("cannot open the project directory `"),
        "{error:#}"
    );
}

#[cfg(target_os = "linux")]
#[test]
fn a_project_whose_name_is_not_utf8_says_so() {
    use std::os::unix::ffi::OsStrExt;
    let root = TempDir::new().unwrap();
    let dir = root.path().join(std::ffi::OsStr::from_bytes(b"shop\xff"));
    fs::create_dir_all(dir.join(".mental")).unwrap();
    let error = serve(&dir, 0, root.path(), &mut Vec::new()).unwrap_err();
    assert!(format!("{error:#}").contains("is not UTF-8"), "{error:#}");
}

#[test]
fn anchors_that_do_not_read_name_no_file() {
    let root = TempDir::new().unwrap();
    assert_eq!(anchored(root.path()), Vec::<String>::new());
    fs::create_dir(root.path().join(".mental")).unwrap();
    fs::write(root.path().join(".mental/anchors.jsonl"), "not json\n").unwrap();
    assert_eq!(anchored(root.path()), Vec::<String>::new());
}

#[test]
fn revision_lists_only_files_that_are_there() {
    let root = TempDir::new().unwrap();
    assert_eq!(revision(root.path()), "");
    fs::create_dir_all(root.path().join(".mental/model")).unwrap();
    fs::write(
        root.path().join(".mental/model/format.json"),
        "{\"version\":3}\n",
    )
    .unwrap();
    let revision = revision(root.path());
    assert!(
        revision.starts_with(".mental/model/format.json 14 "),
        "{revision}"
    );
    assert_eq!(revision.lines().count(), 1);
}

/// A client that sends one byte per read.
struct Trickle<'a>(&'a [u8]);

impl Read for Trickle<'_> {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        let Some((first, rest)) = self.0.split_first() else {
            return Ok(0);
        };
        buffer[0] = *first;
        self.0 = rest;
        Ok(1)
    }
}

/// A connection whose every read and write fails.
struct Broken;

impl Read for Broken {
    fn read(&mut self, _: &mut [u8]) -> io::Result<usize> {
        Err(io::ErrorKind::TimedOut.into())
    }
}

impl Write for Broken {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        Err(io::ErrorKind::BrokenPipe.into())
    }
    fn flush(&mut self) -> io::Result<()> {
        Err(io::ErrorKind::BrokenPipe.into())
    }
}

/// A connection that sends `input` and keeps what it is sent.
struct Duplex {
    input: io::Cursor<Vec<u8>>,
    output: Vec<u8>,
}

impl Read for Duplex {
    fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
        self.input.read(buffer)
    }
}

impl Write for Duplex {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.output.write(bytes)
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn read(bytes: &[u8]) -> Result<Request, &'static str> {
    read_request(&mut io::Cursor::new(bytes)).unwrap()
}

#[test]
fn a_head_that_comes_a_byte_at_a_time_reads_whole() {
    let head = b"GET /api/project?x=1 HTTP/1.1\r\nhOsT: 127.0.0.1:4000\r\nOrigin: http://localhost:4000\r\n\r\n";
    assert_eq!(
        read_request(&mut Trickle(head)).unwrap(),
        Ok(Request {
            method: "GET".into(),
            path: "/api/project?x=1".into(),
            host: Some("127.0.0.1:4000".into()),
            origin: Some("http://localhost:4000".into()),
        })
    );
    let bare = read(b"POST / HTTP/1.1\r\n\r\n").unwrap();
    assert_eq!((bare.host, bare.origin), (None, None));
}

#[test]
fn a_head_is_read_up_to_16_kib_and_no_further() {
    let base = "GET / HTTP/1.1\r\nX: \r\n\r\n".len();
    let head =
        |length: usize| format!("GET / HTTP/1.1\r\nX: {}\r\n\r\n", "a".repeat(length - base));
    assert!(read(head(HEAD_LIMIT - 1).as_bytes()).is_ok());
    assert!(read(head(HEAD_LIMIT).as_bytes()).is_ok());
    assert_eq!(
        read(head(HEAD_LIMIT + 1).as_bytes()),
        Err("the request's head is longer than 16 KiB")
    );
    let endless = format!("GET / HTTP/1.1\r\nX: {}", "a".repeat(HEAD_LIMIT));
    assert_eq!(
        read(endless.as_bytes()),
        Err("the request's head is longer than 16 KiB")
    );
}

#[test]
fn a_request_that_stops_or_does_not_read_is_refused() {
    assert_eq!(
        read(b"GET / HTTP/1.1\r\nHost: a\r\n"),
        Err("the request ended before its head did")
    );
    assert_eq!(read(b""), Err("the request ended before its head did"));
    assert_eq!(
        read(b"GET\0/ HTTP/1.1\r\n\r\n"),
        Err("the request's head does not read")
    );
    for head in [
        &b"GET / HTTP/1.1\r\nHost: \xff\r\n\r\n"[..],
        b"GET / HTTP/1.1\r\nOrigin: \xff\r\n\r\n",
    ] {
        assert_eq!(read(head), Err("the request's Host or Origin is not UTF-8"));
    }
}

#[test]
fn a_failed_read_or_write_ends_the_exchange() {
    let dir = TempDir::new().unwrap();
    assert_eq!(
        exchange(&mut Broken, dir.path(), dir.path(), 4000)
            .unwrap_err()
            .kind(),
        io::ErrorKind::TimedOut
    );
    assert_eq!(
        text(200, "x").write_to(&mut Broken).unwrap_err().kind(),
        io::ErrorKind::BrokenPipe
    );
}

#[test]
fn an_exchange_answers_once_and_closes() {
    let dir = TempDir::new().unwrap();
    let mut connection = Duplex {
        input: io::Cursor::new(b"GET / HTTP/1.1\r\nHost: evil:4000\r\n\r\n".to_vec()),
        output: Vec::new(),
    };
    exchange(&mut connection, dir.path(), dir.path(), 4000).unwrap();
    assert_eq!(
        String::from_utf8(connection.output).unwrap(),
        "HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain; charset=utf-8\r\n\
         Content-Length: 55\r\nConnection: close\r\n\r\n\
         mentaldbg serve only answers on 127.0.0.1 and localhost"
    );
    let mut garbled = Duplex {
        input: io::Cursor::new(b"\0\r\n\r\n".to_vec()),
        output: Vec::new(),
    };
    exchange(&mut garbled, dir.path(), dir.path(), 4000).unwrap();
    assert!(garbled.output.starts_with(b"HTTP/1.1 400 Bad Request\r\n"));
}

#[test]
fn every_status_has_its_reason_and_fresh_answers_are_not_kept() {
    for (status, line) in [
        (200, "200 OK"),
        (400, "400 Bad Request"),
        (403, "403 Forbidden"),
        (404, "404 Not Found"),
        (405, "405 Method Not Allowed"),
        (500, "500 Internal Server Error"),
    ] {
        let mut sent = Vec::new();
        text(status, "").write_to(&mut sent).unwrap();
        let sent = String::from_utf8(sent).unwrap();
        assert!(sent.starts_with(&format!("HTTP/1.1 {line}\r\n")), "{sent}");
        assert!(!sent.contains("Cache-Control"), "{sent}");
    }
    let mut sent = Vec::new();
    json(&1).write_to(&mut sent).unwrap();
    let sent = String::from_utf8(sent).unwrap();
    assert!(sent.contains("\r\nCache-Control: no-store\r\n"), "{sent}");
}

proptest::proptest! {
    #[test]
    fn no_bytes_make_the_reader_panic(
        bytes in proptest::collection::vec(proptest::num::u8::ANY, 0..512),
    ) {
        let _ = read_request(&mut io::Cursor::new(&bytes));
    }

    #[test]
    fn no_head_makes_the_parser_panic(text in "[ -~\r\n\u{80}-\u{ff}]{0,256}") {
        let mut head = text.into_bytes();
        head.extend_from_slice(b"\r\n\r\n");
        let _ = read_request(&mut io::Cursor::new(&head));
    }
}

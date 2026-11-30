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
    assert_eq!(ui_file(ui.path(), "/.env").status_code().0, 404);
    assert_eq!(ui_file(ui.path(), "no-slash").status_code().0, 404);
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
        "{\"version\":2}\n",
    )
    .unwrap();
    let revision = revision(root.path());
    assert!(
        revision.starts_with(".mental/model/format.json 14 "),
        "{revision}"
    );
    assert_eq!(revision.lines().count(), 1);
}

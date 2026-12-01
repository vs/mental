use std::fs;
use std::path::Path;

use super::*;

#[test]
fn every_declaration_of_packs_is_shipped_and_reads() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../packs/python");
    let mut on_disk: Vec<(String, String)> = fs::read_dir(&dir)
        .expect("packs/python reads")
        .map(|entry| entry.expect("an entry of packs/python reads").path())
        .map(|path| {
            let name = path
                .file_name()
                .and_then(|name| name.to_str())
                .expect("a declaration's name is UTF-8")
                .to_owned();
            (
                name,
                fs::read_to_string(&path).expect("a declaration reads"),
            )
        })
        .collect();
    on_disk.sort();
    let compiled: Vec<(String, String)> = DECLARATIONS
        .iter()
        .map(|(name, text)| ((*name).to_owned(), (*text).to_owned()))
        .collect();
    assert_eq!(compiled, on_disk);
    for (shipped, (file, _)) in shipped().iter().zip(DECLARATIONS) {
        assert_eq!(file, format!("{}.toml", shipped.declared.package));
    }
}

#[test]
fn the_generator_hash_changes_with_the_text_and_the_version() {
    let hash = generator("package = \"lib\"\n");
    assert_eq!(hash.len(), 64);
    assert!(hash.bytes().all(|byte| byte.is_ascii_hexdigit()));
    assert_eq!(hash, generator("package = \"lib\"\n"));
    assert_ne!(hash, generator("package = \"lib2\"\n"));
    assert_eq!(
        hash,
        blake3::hash(format!("{}\0package = \"lib\"\n", env!("CARGO_PKG_VERSION")).as_bytes())
            .to_hex()
            .to_string()
    );
}

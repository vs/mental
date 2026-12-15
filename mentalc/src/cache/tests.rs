#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::fs;

use proptest::prelude::*;
use serde_json::json;
use tempfile::TempDir;

use super::*;

/// The key an item is cached under in these tests.
const KEY: &str = "a1b2";

fn answer() -> Value {
    json!({"names": [{"id": "reports/store:report", "text": "report"}]})
}

/// A cache in a fresh `.mental/` folder, with the folder that holds it.
fn cache() -> (Cache, TempDir) {
    let dir = TempDir::new().unwrap();
    (Cache::open(&dir.path().join(".mental")), dir)
}

fn entry(dir: &TempDir, key: &str) -> PathBuf {
    dir.path().join(".mental/cache").join(format!("{key}.json"))
}

fn answer_file(dir: &TempDir, hash: &str) -> PathBuf {
    dir.path()
        .join(".mental/answers")
        .join(format!("{hash}.json"))
}

/// Where a write of `path` puts its text before it renames it in.
fn partial(path: &Path) -> PathBuf {
    let name = path.file_name().unwrap().to_str().unwrap();
    path.with_file_name(format!(".{name}.{}.partial", std::process::id()))
}

/// The message of `error`, which must name `path`.
#[track_caller]
fn naming(error: &CacheError, path: &Path) -> String {
    let message = error.to_string();
    assert!(
        message.contains(&format!("`{}`", path.display())),
        "{message}"
    );
    message
}

#[test]
fn answers_differing_only_in_whitespace_and_key_order_hash_the_same() {
    let sent = "{ \"names\": [ {\"text\": \"r\\u00e9port\",\n  \"id\": \"reports/store:report\"} ],\n\"note\": null }";
    let again = "{\"note\":null,\"names\":[{\"id\":\"reports/store:report\",\"text\":\"réport\"}]}";
    let sent: Value = serde_json::from_str(sent).unwrap();
    let again: Value = serde_json::from_str(again).unwrap();
    let (text, hash) = canonical(&sent);
    assert_eq!(
        text,
        "{\"names\":[{\"id\":\"reports/store:report\",\"text\":\"réport\"}],\"note\":null}"
    );
    assert_eq!(hash, blake3::hash(text.as_bytes()).to_hex().to_string());
    assert_eq!(canonical(&again), (text, hash.clone()));

    let (cache, dir) = cache();
    assert_eq!(cache.put("first", &sent).unwrap(), hash);
    assert_eq!(cache.put("second", &again).unwrap(), hash);
    let answers: Vec<_> = fs::read_dir(dir.path().join(".mental/answers"))
        .unwrap()
        .collect();
    assert_eq!(answers.len(), 1);
    assert_eq!(cache.get("first").unwrap(), cache.get("second").unwrap());
}

/// Any JSON value, its strings with escapes and characters beyond ASCII.
fn json_value() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::from),
        any::<i64>().prop_map(Value::from),
        "[a-z\"\\\\/\n\té☃]{0,6}".prop_map(Value::from),
    ];
    leaf.prop_recursive(4, 32, 4, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..4).prop_map(Value::Array),
            prop::collection::btree_map("[a-zé]{1,3}", inner, 0..4)
                .prop_map(|map| Value::Object(map.into_iter().collect())),
        ]
    })
}

proptest! {
    #[test]
    fn an_answer_read_back_from_pretty_text_hashes_the_same(answer in json_value()) {
        let pretty = serde_json::to_string_pretty(&answer).unwrap();
        let read: Value = serde_json::from_str(&pretty).unwrap();
        prop_assert_eq!(canonical(&read), canonical(&answer));
    }

    #[test]
    fn any_entry_text_is_an_error_naming_the_entry(text in "\\PC{0,40}") {
        let (cache, dir) = cache();
        let entry = entry(&dir, KEY);
        fs::create_dir_all(entry.parent().unwrap()).unwrap();
        fs::write(&entry, &text).unwrap();
        let error = cache.get(KEY).unwrap_err();
        naming(&error, &entry);
    }
}

#[test]
fn a_put_then_get_returns_the_answer() {
    let (cache, dir) = cache();
    assert_eq!(cache.get(KEY).unwrap(), None);
    let hash = cache.put(KEY, &answer()).unwrap();
    assert_eq!(hash, canonical(&answer()).1);
    assert_eq!(cache.get(KEY).unwrap(), Some(answer()));
    assert_eq!(
        fs::read_to_string(entry(&dir, KEY)).unwrap(),
        format!("{{\"answer\":\"{hash}\"}}")
    );
    assert_eq!(
        fs::read_to_string(answer_file(&dir, &hash)).unwrap(),
        canonical(&answer()).0
    );
}

#[test]
fn a_kept_answer_is_stored_by_its_hash_with_no_entry() {
    let (cache, dir) = cache();
    let hash = cache.keep(&answer()).unwrap();
    assert_eq!(hash, canonical(&answer()).1);
    assert_eq!(
        fs::read_to_string(answer_file(&dir, &hash)).unwrap(),
        canonical(&answer()).0
    );
    assert!(!dir.path().join(".mental/cache").exists());
    assert_eq!(cache.answer(&hash).unwrap(), answer());
}

/// An answer the ledger names that is missing, unreadable, or no longer
/// hashes to its name is an error naming it and the fix.
#[test]
fn a_lost_answer_is_an_error_naming_it() {
    let (cache, dir) = cache();
    let hash = cache.keep(&answer()).unwrap();
    let kept = answer_file(&dir, &hash);
    fs::write(&kept, "{\"names\":[]}").unwrap();
    let mut reasons = vec![error_of(&cache, &hash, &kept)];
    fs::remove_file(&kept).unwrap();
    reasons.push(error_of(&cache, &hash, &kept));
    fs::create_dir(&kept).unwrap();
    reasons.push(error_of(&cache, &hash, &kept));
    assert!(
        reasons[0].contains("does not hash to its name"),
        "{}",
        reasons[0]
    );
    assert!(reasons[1].contains("is missing"), "{}", reasons[1]);
    assert!(reasons[2].contains("cannot be read"), "{}", reasons[2]);
}

/// The message of the error `cache` gives for the answer `hash`, which
/// must name `kept` and the fix.
#[track_caller]
fn error_of(cache: &Cache, hash: &str, kept: &Path) -> String {
    let message = naming(&cache.answer(hash).unwrap_err(), kept);
    assert!(message.contains("which the call ledger names"), "{message}");
    assert!(message.contains("put it back"), "{message}");
    message
}

#[test]
fn a_put_over_an_entry_replaces_it() {
    let (cache, _dir) = cache();
    cache.put(KEY, &json!({"terms": []})).unwrap();
    cache.put(KEY, &answer()).unwrap();
    assert_eq!(cache.get(KEY).unwrap(), Some(answer()));
}

#[test]
fn a_corrupt_entry_is_an_error_naming_its_path() {
    let (cache, dir) = cache();
    let entry = entry(&dir, KEY);
    fs::create_dir_all(entry.parent().unwrap()).unwrap();
    for text in ["{\"answer\":", "{\"answer\":\"ab\",\"at\":1}", "{}"] {
        fs::write(&entry, text).unwrap();
        let error = cache.get(KEY).unwrap_err();
        let message = naming(&error, &entry);
        assert!(message.contains("delete it and build again"), "{message}");
    }
}

#[test]
fn an_unreadable_entry_is_an_error_naming_its_path() {
    let (cache, dir) = cache();
    let entry = entry(&dir, KEY);
    fs::create_dir_all(&entry).unwrap();
    naming(&cache.get(KEY).unwrap_err(), &entry);
}

#[test]
fn a_missing_answer_file_is_an_error_naming_its_path() {
    let (cache, dir) = cache();
    let hash = cache.put(KEY, &answer()).unwrap();
    let kept = answer_file(&dir, &hash);
    fs::remove_file(&kept).unwrap();
    let error = cache.get(KEY).unwrap_err();
    let message = naming(&error, &kept);
    naming(&error, &entry(&dir, KEY));
    assert!(message.contains("is missing"), "{message}");
}

#[test]
fn an_answer_that_no_longer_hashes_to_its_name_is_an_error_naming_it() {
    let (cache, dir) = cache();
    let hash = cache.put(KEY, &answer()).unwrap();
    let kept = answer_file(&dir, &hash);
    for text in ["{\"names\":[]}", "{\"names\":"] {
        fs::write(&kept, text).unwrap();
        let error = cache.get(KEY).unwrap_err();
        naming(&error, &kept);
        naming(&error, &entry(&dir, KEY));
    }
}

#[test]
fn an_unreadable_answer_file_is_an_error_naming_its_path() {
    let (cache, dir) = cache();
    let hash = cache.put(KEY, &answer()).unwrap();
    let kept = answer_file(&dir, &hash);
    fs::remove_file(&kept).unwrap();
    fs::create_dir(&kept).unwrap();
    let error = cache.get(KEY).unwrap_err();
    naming(&error, &kept);
    naming(&error, &entry(&dir, KEY));
}

#[cfg(unix)]
#[test]
fn a_failed_write_leaves_no_entry_and_no_partial() {
    let (text, hash) = canonical(&answer());

    let (cache, dir) = cache();
    let entry = entry(&dir, KEY);
    fs::create_dir_all(entry.parent().unwrap()).unwrap();
    std::os::unix::fs::symlink("/dev/null", partial(&entry)).unwrap();
    naming(&cache.put(KEY, &answer()).unwrap_err(), &entry);
    assert!(!entry.exists());
    assert!(fs::symlink_metadata(partial(&entry)).is_err());
    assert_eq!(cache.get(KEY).unwrap(), None);
    assert_eq!(
        fs::read_to_string(answer_file(&dir, &hash)).unwrap(),
        text,
        "an answer kept with no entry is whole"
    );
}

#[test]
fn a_failed_answer_write_leaves_no_entry_and_no_answer() {
    let (cache, dir) = cache();
    let kept = answer_file(&dir, &canonical(&answer()).1);
    fs::create_dir_all(partial(&kept)).unwrap();
    naming(&cache.put(KEY, &answer()).unwrap_err(), &kept);
    assert!(!entry(&dir, KEY).exists());
    assert!(!kept.exists());
}

#[test]
fn a_failed_rename_leaves_the_place_as_it_was() {
    let (cache, dir) = cache();
    let entry = entry(&dir, KEY);
    fs::create_dir_all(entry.join("held")).unwrap();
    naming(&cache.put(KEY, &answer()).unwrap_err(), &entry);
    assert!(entry.join("held").is_dir());
    assert!(!partial(&entry).exists());
}

#[test]
fn a_cache_folder_that_cannot_be_made_is_an_error_naming_it() {
    let (cache, dir) = cache();
    fs::create_dir_all(dir.path().join(".mental")).unwrap();
    fs::write(dir.path().join(".mental/answers"), "").unwrap();
    let hash = canonical(&answer()).1;
    let error = cache.put(KEY, &answer()).unwrap_err();
    let message = naming(&error, &answer_file(&dir, &hash));
    assert!(message.contains("may write to"), "{message}");
}

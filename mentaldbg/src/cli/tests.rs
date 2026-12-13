use std::fs::{self, File};

use mentalvm::{ActivationId, Choice, MessageId, Sched, Sender};
use tempfile::TempDir;

use super::*;
use crate::fixture::{claim, project};
use crate::journal::Level;

/// A project of the claim model whose journal opens its `DONE->RUNNING`
/// witness, at the move level, at 13; and the journal's entries.
fn at_13() -> (TempDir, Vec<Entry>) {
    let dir = project("bug/claim");
    let (_, opened) = claim();
    let mut entries = Vec::new();
    for action in [
        Action::Open(opened),
        Action::Level(Level::Move),
        Action::Goto { step: 13 },
    ] {
        let entry = next(&entries, By::Person, action);
        append(dir.path(), &entry).unwrap();
        entries.push(entry);
    }
    (dir, entries)
}

fn journal(dir: &TempDir) -> String {
    fs::read_to_string(dir.path().join(JOURNAL)).unwrap()
}

/// F13: an action appended while `search --open` searches, after the
/// search read the journal and before it opens the run it found, is kept:
/// the open is refused, saying the journal changed, and journals nothing.
#[test]
fn an_action_during_a_search_refuses_its_open() {
    let (dir, entries) = at_13();
    let (program, hash, read, found) = searched_now(dir.path()).unwrap();
    let meanwhile = next(&entries, By::Agent, Action::Goto { step: 2 });
    append(dir.path(), &meanwhile).unwrap();
    let journaled = journal(&dir);
    let witness = found.opened(1, hash).unwrap();

    let error =
        started_unless_moved(dir.path(), By::Person, false, &program, read, witness).unwrap_err();

    assert_eq!(
        error.to_string(),
        "the journal changed during the search: it held 3 entries when the search began and \
         holds 4 now, so the session may have moved; search again"
    );
    assert_eq!(journal(&dir), journaled);
}

/// F13, F18: `search --open` takes the lock again to open the run it
/// found: held by another `mentaldbg` past its wait, the open is refused
/// and journals nothing.
#[test]
fn a_search_s_open_takes_the_lock_again() {
    let (dir, _) = at_13();
    let (program, hash, read, found) = searched_now(dir.path()).unwrap();
    let held = File::create(dir.path().join(LOCK)).unwrap();
    held.lock().unwrap();
    let journaled = journal(&dir);
    let witness = found.opened(1, hash).unwrap();

    let error =
        started_unless_moved(dir.path(), By::Person, false, &program, read, witness).unwrap_err();

    assert_eq!(
        error.to_string(),
        format!("another mentaldbg holds {LOCK}; wait for it, or end it")
    );
    assert_eq!(journal(&dir), journaled);
}

/// The first move the schedule `opened` journals fires.
fn first_move(opened: &Opened) -> ActivationId {
    (opened.schedule.iter())
        .find_map(|choice| match choice {
            Choice::Sched(Sched::Move(activation)) => Some(activation.clone()),
            _ => None,
        })
        .unwrap()
}

/// `activation`, its message sent by an activation whose message was sent
/// by another, `depth` activations deep.
fn chained(mut activation: ActivationId, depth: usize) -> ActivationId {
    for _ in 0..depth {
        activation = ActivationId {
            port: activation.port.clone(),
            message: MessageId {
                node: activation.message.node.clone(),
                from: Sender::Activation(Box::new(activation)),
                occurrence: 0,
                copy: 0,
            },
        };
    }
    activation
}

/// F13: `save` refuses a run whose file would not read back, a message
/// sent through a chain of 50 activations, deeper than `from_json` reads,
/// saying why and what to do instead.
#[test]
fn a_run_too_deep_to_read_back_is_refused() {
    let (program, opened) = claim();
    let activation = chained(first_move(&opened), 50);
    let session = fold(&program, vec![next(&[], By::Person, Action::Open(opened))]).unwrap();
    let mut saved = session.run.unwrap().saved(String::new());
    saved.schedule = vec![Choice::Sched(Sched::Move(activation))];

    let error = readable_json(&saved).unwrap_err();

    assert_eq!(
        error.to_string(),
        "the run holds a chain of messages deeper than a run file reads back (recursion limit \
         exceeded), so it cannot be saved; step through it in this session instead, as mentalvm \
         could not replay its run file"
    );
}

/// F3, F13: the journal appends only what it reads back. An `open` holds
/// its run's schedule two levels deeper than a run file does: of a message
/// sent through ever more activations, each is appended up to the depth
/// the journal reads, and each past it is refused, saying why and what to
/// do instead; the journal reads at every depth.
#[test]
fn an_open_too_deep_for_the_journal_is_refused() {
    let dir = project("bug/claim");
    let (_, opened) = claim();
    let activation = first_move(&opened);
    let mut entries = Vec::new();
    let mut refused = None;

    for depth in 0..=50 {
        let deep = chained(activation.clone(), depth);
        let opened = Opened {
            schedule: vec![Choice::Sched(Sched::Move(deep))],
            ..opened.clone()
        };
        let entry = next(&entries, By::Person, Action::Open(opened));
        match append(dir.path(), &entry) {
            Ok(()) => entries.push(entry),
            Err(error) => {
                refused.get_or_insert((depth, error.to_string()));
            }
        }
        assert_eq!(
            read_journal(dir.path()).unwrap(),
            entries,
            "at depth {depth}"
        );
    }

    let (first, error) = refused.unwrap();
    assert_eq!(
        entries.len(),
        first,
        "every depth below {first} is appended, none from it"
    );
    assert_eq!(
        error,
        "the run holds a chain of messages deeper than the journal reads back (recursion limit \
         exceeded), so it cannot be opened; step through the current session instead"
    );
}

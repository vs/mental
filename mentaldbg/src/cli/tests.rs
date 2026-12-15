#![expect(
    clippy::disallowed_methods,
    reason = "tests make temp directories and read fixture files"
)]
use std::fs::{self, File};

use clap::CommandFactory;

use mentalvm::{ActivationId, Choice, MessageId, Sched, Sender};
use tempfile::TempDir;

use super::*;
use crate::fixture::{claim, project};
use crate::journal::{Condition, Level};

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

    let error = started_unless_moved(dir.path(), By::Person, &program, read, witness).unwrap_err();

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

    let error = started_unless_moved(dir.path(), By::Person, &program, read, witness).unwrap_err();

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
    let mut saved = session.run.unwrap().saved("0".repeat(64));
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

/// F14: the terminal takes each action the command line takes, from the
/// same definition, each with the same arguments, and `quit`; neither `mcp`
/// nor `--json`.
#[test]
fn the_terminal_takes_the_command_line_s_actions_and_quit() {
    let arguments = |command: &clap::Command| -> BTreeMap<String, Vec<String>> {
        (command.get_subcommands())
            .map(|action| {
                let ids = action
                    .get_arguments()
                    .map(|argument| argument.get_id().to_string());
                (action.get_name().to_owned(), ids.collect())
            })
            .collect()
    };
    let mut line = arguments(&Cli::command());
    assert!(line.remove("mcp").is_some());
    line.insert("quit".to_owned(), Vec::new());

    let terminal = Typed::command();

    assert_eq!(arguments(&terminal), line);
    assert_eq!(terminal.get_arguments().count(), 0, "{terminal:?}");
}

/// A project of the claim model whose journal opens its `DONE->RUNNING`
/// witness, by the person; the journal's entries and the witness's name.
fn opened() -> (TempDir, Vec<Entry>, String) {
    let dir = project("bug/claim");
    let mut entries = Vec::new();
    let (_, opened) = claim();
    let name = opened.name.clone();
    appended(&dir, &mut entries, By::Person, Action::Open(opened));
    (dir, entries, name)
}

/// Appends `action` by `by` after `entries` and gives its seq.
fn appended(dir: &TempDir, entries: &mut Vec<Entry>, by: By, action: Action) -> u64 {
    let entry = next(entries, by, action);
    append(dir.path(), &entry).unwrap();
    entries.push(entry);
    entries.len() as u64
}

/// The screen of a terminal that has seen the journal's first `seen`
/// entries, printing to `out`.
fn watching(out: &mut (dyn Write + Send), seen: usize) -> Screen<'_> {
    Screen {
        out,
        seen,
        own: BTreeSet::new(),
        waiting: false,
        failed: None,
        ended: None,
    }
}

/// F15: each poll prints the entries another process appended since the
/// last, once, as `<by>: <action> -> step <n>`, and skips the terminal's
/// own, known by their seq, so another person's print; while the loop
/// waits at its prompt, it ends the prompt's line first and prompts again
/// after, the prompt naming the run, the level, the position and the
/// focus.
#[test]
fn the_poller_prints_each_entry_another_process_appended_once() {
    let (dir, mut entries, name) = opened();
    let mut out = Vec::new();
    let mut screen = watching(&mut out, 1);

    appended(&dir, &mut entries, By::Agent, Action::Next {});
    polled(dir.path(), &mut screen);
    polled(dir.path(), &mut screen);
    let own = appended(&dir, &mut entries, By::Person, Action::BackNext {});
    screen.own.insert(own);
    polled(dir.path(), &mut screen);
    let own_seen = screen.own.is_empty();
    screen.waiting = true;
    appended(&dir, &mut entries, By::Person, Action::Goto { step: 5 });
    appended(&dir, &mut entries, By::Agent, Action::Goto { step: 11 });
    appended(&dir, &mut entries, By::Agent, Action::Level(Level::Move));
    polled(dir.path(), &mut screen);

    assert!(own_seen);
    assert_eq!(
        String::from_utf8(out).unwrap(),
        format!(
            "agent: next -> step 19\n\nperson: goto 5 -> step 5\nagent: goto 11 -> step 11\n\
             agent: level move -> step 11\n{name} move 11/19 /> "
        )
    );
}

/// F15: a move that lands where the position is and a `cd` to the focus
/// journal nothing, so they mark no seq as the terminal's own, which the
/// next entry, another process's, would take and the poller skip.
#[test]
fn an_action_that_changes_nothing_marks_no_entry_as_its_own() {
    let (dir, _, _) = opened();
    let moved = |command| ran(&command, dir.path(), By::Person).unwrap().0.journaled;

    let to_end = moved(Command::Goto { step: 19 });
    let at_end = moved(Command::Next);
    let to_root = moved(Command::Cd { id: None });

    assert_eq!((to_end, at_end, to_root), (Some(2), None, None));
    assert_eq!(journal(&dir).lines().count(), 2);
}

/// F15: a terminal started on a journal it cannot read takes all of it as
/// seen: once it reads again, the poller prints none of what it held.
#[test]
fn a_terminal_started_on_a_broken_journal_prints_none_of_it_again() {
    let (dir, _, _) = opened();
    let path = dir.path().join(JOURNAL);
    let good = journal(&dir);
    fs::write(&path, format!("{good}not json\n")).unwrap();
    let mut out = Vec::new();
    let mut screen = Screen::new(dir.path(), &mut out);

    polled(dir.path(), &mut screen);
    fs::write(&path, &good).unwrap();
    polled(dir.path(), &mut screen);

    assert_eq!(
        String::from_utf8(out).unwrap(),
        "error: line 2, column 2 of .mental/session.jsonl: expected ident; mentaldbg leaves the \
         journal as it is: to go on, delete line 2 of .mental/session.jsonl\n"
    );
}

/// F15, F18: an entry after which the open run's model has changed prints
/// with no step, as the prompt shows none and `where` refuses.
#[test]
fn an_entry_on_a_model_changed_since_open_prints_without_a_step() {
    let (dir, mut entries, _) = opened();
    let entity = dir.path().join(MODEL).join("entity.jsonl");
    let text = fs::read_to_string(&entity).unwrap();
    fs::write(&entity, text.replace("Report API", "Report service")).unwrap();
    let mut out = Vec::new();
    let mut screen = watching(&mut out, 1);
    screen.waiting = true;

    appended(&dir, &mut entries, By::Agent, Action::Next {});
    polled(dir.path(), &mut screen);
    polled(dir.path(), &mut screen);

    assert_eq!(
        String::from_utf8(out).unwrap(),
        "\nagent: next\nmentaldbg> "
    );
}

/// F15: a last line with no newline yet, another process still writing
/// it, waits for the next poll.
#[test]
fn the_poller_leaves_an_unterminated_last_line_to_its_next_poll() {
    let (dir, entries, _) = opened();
    let mut out = Vec::new();
    let mut screen = watching(&mut out, 1);
    let text = line(&next(&entries, By::Agent, Action::Next {}));
    let (head, tail) = text.split_at(10);
    let write = |part: &str| {
        let journal = File::options().append(true).open(dir.path().join(JOURNAL));
        journal.unwrap().write_all(part.as_bytes()).unwrap();
    };

    write(head);
    polled(dir.path(), &mut screen);
    write(tail);
    polled(dir.path(), &mut screen);

    assert_eq!(String::from_utf8(out).unwrap(), "agent: next -> step 19\n");
}

/// F15, F18: a journal that does not parse or cannot be read prints its
/// error once, not at each poll, and again only after it read well.
#[test]
fn the_poller_prints_a_journal_it_cannot_read_once() {
    let (dir, _, _) = opened();
    let path = dir.path().join(JOURNAL);
    let good = journal(&dir);
    let mut out = Vec::new();
    let mut screen = watching(&mut out, 1);
    let mut poll = |text: Option<&str>| {
        if let Some(text) = text {
            fs::write(&path, text).unwrap();
        }
        polled(dir.path(), &mut screen);
    };

    let bad = format!("{good}not json\n");
    poll(Some(&bad));
    poll(None);
    poll(Some(&good));
    poll(Some(&bad));
    fs::remove_file(&path).unwrap();
    fs::create_dir(&path).unwrap();
    poll(None);
    poll(None);

    let printed = String::from_utf8(out).unwrap();
    let unparsed = "error: line 2, column 2 of .mental/session.jsonl: expected ident; \
                    mentaldbg leaves the journal as it is: to go on, delete line 2 of \
                    .mental/session.jsonl\n";
    assert_eq!(
        printed,
        format!(
            "{unparsed}{unparsed}error: cannot read .mental/session.jsonl; check that it is a \
             file you may read: Is a directory (os error 21)\n"
        )
    );
}

/// F15: a journal cut short, as when a person deletes a line to go on, is
/// followed from its new end: what it held is not printed again.
#[test]
fn the_poller_follows_a_journal_cut_short_from_its_new_end() {
    let (dir, mut entries, name) = opened();
    appended(&dir, &mut entries, By::Agent, Action::Next {});
    let mut out = Vec::new();
    let mut screen = watching(&mut out, 2);

    fs::remove_file(dir.path().join(JOURNAL)).unwrap();
    polled(dir.path(), &mut screen);
    let seen = screen.seen;
    let (_, opened) = claim();
    appended(&dir, &mut Vec::new(), By::Agent, Action::Open(opened));
    polled(dir.path(), &mut screen);

    assert_eq!(seen, 0);
    assert_eq!(
        String::from_utf8(out).unwrap(),
        format!("agent: open {name} -> step 0\n")
    );
}

/// F15: an entry after which no run is open, or whose model cannot be
/// read, prints without a step.
#[test]
fn an_entry_with_no_run_open_or_no_model_prints_without_a_step() {
    let dir = project("bug/claim");
    let mut entries = Vec::new();
    let mut out = Vec::new();
    let mut screen = watching(&mut out, 0);

    appended(&dir, &mut entries, By::Agent, Action::Cd { id: None });
    appended(
        &dir,
        &mut entries,
        By::Agent,
        Action::Break(Condition::Violation),
    );
    polled(dir.path(), &mut screen);
    fs::remove_dir_all(dir.path().join(MODEL)).unwrap();
    let (_, opened) = claim();
    let name = opened.name.clone();
    appended(&dir, &mut entries, By::Agent, Action::Open(opened));
    polled(dir.path(), &mut screen);

    assert_eq!(
        String::from_utf8(out).unwrap(),
        format!("agent: cd /\nagent: break violation\nagent: open {name}\n")
    );
}

/// Output whose every write fails with its kind.
struct Failing(io::ErrorKind);

impl Write for Failing {
    fn write(&mut self, _: &[u8]) -> io::Result<usize> {
        Err(self.0.into())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// F15, F18: output the poller cannot write ends the terminal before it
/// reads another line: with no error when its reader quit, else with the
/// error writing it.
#[test]
fn output_the_poller_cannot_write_ends_the_terminal() {
    for (kind, ended) in [
        (io::ErrorKind::BrokenPipe, Ok(())),
        (
            io::ErrorKind::PermissionDenied,
            Err("cannot write the output: permission denied".to_owned()),
        ),
    ] {
        let (dir, mut entries, _) = opened();
        let mut out = Failing(kind);
        let screen = Mutex::new(watching(&mut out, 1));
        appended(&dir, &mut entries, By::Agent, Action::Next {});
        polled(dir.path(), &mut screen.lock().unwrap());
        let mut input = "where\n".as_bytes();

        let looped = prompting(dir.path(), By::Person, &mut input, &screen);

        assert_eq!(looped.map_err(|error| format!("{error:#}")), ended);
        assert_eq!(input, b"where\n", "no line is read");
    }
}

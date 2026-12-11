//! Stage 4 (specification 9): what the LLM writes into the model, the
//! tasks that ask for it, and the checks each answer passes before it is
//! accepted.

mod answer;
mod checks;
mod schema;
mod task;
#[cfg(test)]
mod tests;

use std::collections::{BTreeMap, BTreeSet};

use mental_extract::Mechanical;
use mental_model::{Anchor, Code, Diagnostic, Id, Kind, Name, Predicate, Summary, Term};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use answer::{NameAnswer, NamesAnswer, SummaryAnswer, TermAnswer, VocabularyAnswer};
pub(crate) use checks::own_slug;
pub use checks::{Check, Failure};
use checks::{Phrases, check_name, check_summary, check_terms, failure, holding};
pub(crate) use task::template;
pub use task::{Role, Task};
use task::{render_names, render_repair, render_summary, render_vocabulary};

use crate::cache::canonical;

/// The repairs a unit is asked after its first answer fails (specification
/// 9.2), so a unit gets 4 answers at most.
const REPAIRS: usize = 3;

const OPEN: &str = "accept and fail take a task of ready_tasks, while its unit is open";

/// Stage 4 of one system as rounds of tasks (specification 9.3): the
/// vocabulary alone, then every name and summary, each failed answer asked
/// again as its unit's repair in the next round. It calls nothing: a driver
/// asks each round's tasks, hands each answer to [`Stage4::accept`] and
/// keeps the items it returns, and hands each cached answer to
/// [`Stage4::recheck`].
#[derive(Clone)]
pub struct Stage4 {
    system: Id,
    derived: Mechanical,
    files: Vec<(String, String)>,
    readme: Option<String>,
    /// The terms of a cached vocabulary that failed its recheck whose
    /// anchors still hold: the vocabulary task shows them, and its answer
    /// adds to them.
    kept: Vec<TermAnswer>,
    /// Each unit under the ID it is about: the system for the vocabulary, a
    /// behavior for its summary, and a record for its name.
    units: BTreeMap<Id, Unit>,
    /// Set with the names' units, once the vocabulary is accepted.
    phrases: Option<Phrases>,
    /// The accepted vocabulary's terms, which a packed names task shows.
    glossary: Vec<Term>,
    /// Set when the vocabulary stands on its kept terms alone.
    warnings: Vec<Diagnostic>,
}

/// What one unit is asked, the answers it turned down, and where it stands.
#[derive(Clone)]
struct Unit {
    /// The unit's first task, which each repair is rendered from.
    task: Task,
    failures: usize,
    state: State,
}

#[derive(Clone)]
enum State {
    /// Waiting for an answer to this task: the first, or a repair.
    Asking(Task),
    Accepted(Item),
    /// Turned down its last repair, the last time with this.
    Unchecked(String),
}

#[derive(Clone)]
enum Item {
    Terms(Vec<(Term, Anchor)>),
    Summary(Summary),
    Name(Name),
}

/// What [`Stage4::accept`] took from an answer: each item that passed,
/// under its cache key with its own part of the answer, and every failure.
/// A packed names answer can do both.
#[derive(Default)]
pub struct Accepted {
    pub items: Vec<(String, Value)>,
    pub failures: Vec<Failure>,
}

/// Who asks stage 4's tasks, which tells how a unit out of tries is asked
/// anew.
#[derive(Clone, Copy)]
pub enum Asker {
    /// A backend the build drives, which counts a unit's tries per build.
    Build,
    /// The coding agent of `--llm agent`, whose tries the call ledger
    /// keeps.
    Agent,
}

/// Stage 4's records once every unit is accepted, each map in ID order and
/// the terms in ID order too, with its warnings.
#[derive(Debug)]
pub struct Finished {
    pub names: BTreeMap<Id, Name>,
    pub summaries: BTreeMap<Id, Summary>,
    pub terms: Vec<(Term, Anchor)>,
    pub warnings: Vec<Diagnostic>,
}

impl Stage4 {
    /// Stage 4 of `system`, whose stage 3 is `derived`, with `files`, each
    /// a path and its text, and its README. It asks nothing when `derived`
    /// has no record to name and no behavior to summarize, as a vocabulary
    /// would then be the glossary of nothing.
    pub fn new(
        system: &Id,
        derived: &Mechanical,
        files: &[(String, String)],
        readme: Option<&str>,
    ) -> Stage4 {
        let mut units = BTreeMap::new();
        if named(derived).next().is_some() || !derived.behaviors.is_empty() {
            let vocabulary = render_vocabulary(system, derived, files, readme, &[]);
            units.insert(system.clone(), Unit::new(vocabulary));
        }
        Stage4 {
            system: system.clone(),
            derived: derived.clone(),
            files: files.to_vec(),
            readme: readme.map(str::to_owned),
            kept: Vec::new(),
            units,
            phrases: None,
            glossary: Vec::new(),
            warnings: Vec::new(),
        }
    }

    /// The next round: the vocabulary alone, then each open unit's task,
    /// a repair where its last answer failed; none once every unit is
    /// settled.
    // shortcut: summaries are asked in one round, not bottom-up along calls,
    // since a summary task does not yet show its callees' summaries; order
    // them when it does (specification 9.1).
    pub fn ready_tasks(&self) -> Vec<Task> {
        (self.units.values())
            .filter_map(Unit::asking)
            .cloned()
            .collect()
    }

    /// `open`, tasks of [`Stage4::ready_tasks`], with the names first asked
    /// packed `size` to a task, each pack where its first name was, so a
    /// backend can ask them in one call. A repair stays alone, rendered
    /// from its own unit.
    ///
    /// # Panics
    ///
    /// When `size` is 0.
    #[must_use]
    pub fn pack(&self, open: Vec<Task>, size: usize) -> Vec<Task> {
        let names: Vec<Id> = (open.iter())
            .filter(|task| task.role == Role::Name)
            .flat_map(|task| task.subject.clone())
            .collect();
        let mut packs = (names.chunks(size))
            .map(|records| render_names(records, &self.derived, &self.glossary));
        let mut placed = 0;
        (open.into_iter())
            .filter_map(|task| {
                if task.role != Role::Name {
                    return Some(task);
                }
                let starts_a_pack = placed % size == 0;
                placed += 1;
                if starts_a_pack { packs.next() } else { None }
            })
            .collect()
    }

    /// The key of each unit `task` asks about: its own, or one per name of
    /// a packed names task.
    ///
    /// # Panics
    ///
    /// When a subject of `task` has no unit.
    #[must_use]
    pub fn units(&self, task: &Task) -> Vec<String> {
        (task.subject.iter())
            .map(|subject| self.units.get(subject).expect(OPEN).task.key.clone())
            .collect()
    }

    /// Checks `answer`, the answer to `task`, and settles each unit it is
    /// about: one that passes is accepted, and one that fails is asked its
    /// repair, or is unchecked after its last. A names answer is split per
    /// record first, so each name passes or fails alone.
    ///
    /// # Panics
    ///
    /// When `task` is no task of [`Stage4::ready_tasks`], or one of its
    /// units is already settled.
    pub fn accept(&mut self, task: &Task, answer: &Value) -> Accepted {
        self.assert_open(task);
        let subject = &task.subject[0];
        match subject.kind() {
            None => self.accept_vocabulary(answer),
            Some(Kind::Behavior) => self.accept_summary(subject, answer),
            Some(_) => self.accept_names(task, answer),
        }
    }

    /// Checks `answer`, the cached answer to `task`, as [`Stage4::accept`]
    /// does, but a failure counts no try: each unit is asked `task` again.
    /// A failing vocabulary's terms whose anchors still hold are kept, and
    /// its task shows them. Returns the failures.
    ///
    /// # Panics
    ///
    /// As [`Stage4::accept`] does.
    pub fn recheck(&mut self, task: &Task, answer: &Value) -> Vec<Failure> {
        let before: Vec<(Id, Unit)> = (task.subject.iter())
            .map(|subject| {
                (
                    subject.clone(),
                    self.units.get(subject).expect(OPEN).clone(),
                )
            })
            .collect();
        let failures = self.accept(task, answer).failures;
        if failures.is_empty() {
            return failures;
        }
        self.units.extend(before);
        if task.subject == [self.system.clone()] {
            self.keep_holding(answer);
        }
        failures
    }

    /// Asks the vocabulary again with the terms of `stale`, a vocabulary
    /// that failed its checks, whose anchors still hold.
    fn keep_holding(&mut self, stale: &Value) {
        let Ok(stale) = read::<VocabularyAnswer>(stale) else {
            return;
        };
        self.kept = holding(&stale, &self.system, &self.files);
        let readme = self.readme.as_deref();
        let task = render_vocabulary(&self.system, &self.derived, &self.files, readme, &self.kept);
        self.units.insert(self.system.clone(), Unit::new(task));
    }

    /// Counts a call to `task` that gave no answer, for `reason`, against
    /// each of its units: each is asked the same task again, or is
    /// unchecked after its last repair. Returns the kept terms, when the
    /// vocabulary is left standing on them.
    ///
    /// # Panics
    ///
    /// As [`Stage4::accept`] does.
    pub fn fail(&mut self, task: &Task, reason: &str) -> Accepted {
        self.assert_open(task);
        for subject in &task.subject {
            let unit = self.units.get_mut(subject).expect(OPEN);
            let again = unit.asking().cloned().expect(OPEN);
            unit.count(again, reason.to_owned());
        }
        let mut accepted = Accepted::default();
        if task.subject == [self.system.clone()] {
            self.stand_on_kept(&mut accepted);
        }
        accepted
    }

    /// Stage 4's records, its tasks asked by `asker`.
    ///
    /// # Errors
    ///
    /// One `term-unchecked`, `summary-unchecked` or `name-unchecked` per
    /// unit that failed its last repair, naming how `asker` asks it anew,
    /// with the warnings.
    ///
    /// # Panics
    ///
    /// When a task is still ready.
    pub fn finish(self, asker: Asker) -> Result<Finished, Vec<Diagnostic>> {
        let mut finished = Finished {
            names: BTreeMap::new(),
            summaries: BTreeMap::new(),
            terms: Vec::new(),
            warnings: self.warnings,
        };
        let mut unchecked = Vec::new();
        for (id, Unit { task, state, .. }) in self.units {
            let code = match id.kind() {
                None => Code::TermUnchecked,
                Some(Kind::Behavior) => Code::SummaryUnchecked,
                Some(_) => Code::NameUnchecked,
            };
            match state {
                State::Accepted(Item::Terms(terms)) => finished.terms = terms,
                State::Accepted(Item::Summary(summary)) => {
                    finished.summaries.insert(id, summary);
                }
                State::Accepted(Item::Name(name)) => {
                    finished.names.insert(id, name);
                }
                State::Unchecked(last) => {
                    let anew = match asker {
                        Asker::Build => "build again to ask anew".to_owned(),
                        Asker::Agent => format!(
                            "to ask it anew, remove the lines of `.mental/calls.jsonl` whose \
                             `units` hold `{}`, or build with another `--llm`, such as \
                             `agent-cli`; a change to its code asks it anew too",
                            task.key
                        ),
                    };
                    unchecked.push(Diagnostic {
                        id: Some(id),
                        code,
                        at: None,
                        message: format!(
                            "the LLM gave no answer that passes its checks in {} tries, the last \
                             failing with: {last}; {anew}",
                            REPAIRS + 1
                        ),
                    });
                }
                State::Asking(_) => panic!("finish follows the last round, when no task is ready"),
            }
        }
        finished.terms.sort_by(|(a, _), (b, _)| a.id.cmp(&b.id));
        if unchecked.is_empty() {
            Ok(finished)
        } else {
            unchecked.extend(finished.warnings);
            Err(unchecked)
        }
    }

    fn assert_open(&self, task: &Task) {
        let open = |subject: &Id| self.units.get(subject).and_then(Unit::asking).is_some();
        assert!(task.subject.iter().all(open), "{OPEN}");
    }

    /// Checks `answer` with the kept terms before its own, a term it repeats
    /// word for word being the kept one: the unit's own answer is the whole
    /// vocabulary.
    fn accept_vocabulary(&mut self, answer: &Value) -> Accepted {
        let (own, checked) = match read::<VocabularyAnswer>(answer) {
            Ok(fresh) => {
                let added = (fresh.terms.into_iter()).filter(|term| !self.kept.contains(term));
                let terms = self.kept.iter().cloned().chain(added).collect();
                let whole = VocabularyAnswer { terms };
                let own = serde_json::to_value(&whole).expect("a vocabulary is strings");
                let call = canonical(&own).1;
                let kept = self.kept.len();
                let checked = check_terms(&whole, kept, &self.system, &call, &self.files);
                (own, checked)
            }
            Err(failed) => (answer.clone(), Err(failed)),
        };
        if let Ok(terms) = &checked {
            self.open_named(terms);
        }
        let mut accepted = Accepted::default();
        let unit = self.units.get_mut(&self.system).expect(OPEN);
        unit.settle(own, checked.map(Item::Terms), &mut accepted);
        self.stand_on_kept(&mut accepted);
        accepted
    }

    /// Accepts the kept terms alone, with a `term-addition-unchecked`
    /// warning, once the vocabulary failed its last repair and has kept
    /// terms: a term is dropped only when its anchor breaks. The item goes
    /// to `accepted`.
    fn stand_on_kept(&mut self, accepted: &mut Accepted) {
        let unit = self.units.get_mut(&self.system).expect(OPEN);
        let State::Unchecked(last) = &unit.state else {
            return;
        };
        if self.kept.is_empty() {
            return;
        }
        let kept = VocabularyAnswer {
            terms: self.kept.clone(),
        };
        let own = serde_json::to_value(&kept).expect("a vocabulary is strings");
        let call = canonical(&own).1;
        let terms = check_terms(&kept, kept.terms.len(), &self.system, &call, &self.files)
            .expect("kept terms are those whose anchors hold, each ID once");
        let key = &unit.task.key;
        self.warnings.push(Diagnostic {
            id: Some(self.system.clone()),
            code: Code::TermAdditionUnchecked,
            at: None,
            message: format!(
                "the LLM gave no terms to add to the {} kept ones that pass their checks in {} \
                 tries, the last failing with: {last}; the kept terms stand; to ask for more, \
                 delete `.mental/cache/{key}.json` and build again",
                kept.terms.len(),
                REPAIRS + 1
            ),
        });
        accepted.items.push((key.clone(), own));
        unit.state = State::Accepted(Item::Terms(terms.clone()));
        self.open_named(&terms);
    }

    /// Opens a unit for the name of each entity, port, state variable,
    /// predicate and move, and for the summary of each behavior, with
    /// `terms` as their glossary.
    fn open_named(&mut self, terms: &[(Term, Anchor)]) {
        let terms: Vec<Term> = terms.iter().map(|(term, _)| term.clone()).collect();
        let derived = &self.derived;
        let names = named(derived).map(|record| {
            let task = render_names(std::slice::from_ref(record), derived, &terms);
            (record.clone(), Unit::new(task))
        });
        let summaries = (derived.behaviors.iter()).map(|behavior| {
            let task = render_summary(behavior, derived, &terms);
            (behavior.id.clone(), Unit::new(task))
        });
        self.units.extend(names.chain(summaries));
        self.phrases = Some(Phrases::new(&terms, derived));
        self.glossary = terms;
    }

    fn accept_summary(&mut self, subject: &Id, answer: &Value) -> Accepted {
        let behavior = (self.derived.behaviors.iter())
            .find(|behavior| behavior.id == *subject)
            .expect("a summary's unit is a behavior of the mechanical model");
        let decided: BTreeSet<&Id> = behavior.nodes.iter().flat_map(|n| &n.decides).collect();
        let predicates: Vec<&Predicate> = (self.derived.predicates.iter())
            .filter(|predicate| decided.contains(&predicate.id))
            .collect();
        let checked = read::<SummaryAnswer>(answer)
            .and_then(|summary| check_summary(behavior, &predicates, &summary))
            .map(|cases| {
                let call = canonical(answer).1;
                Item::Summary(Summary { call, cases })
            });
        let mut accepted = Accepted::default();
        let unit = self.units.get_mut(subject).expect(OPEN);
        unit.settle(answer.clone(), checked, &mut accepted);
        accepted
    }

    /// Splits `answer`, the names of the records `task` lists, per record:
    /// each record's own answer holds the names given for it alone.
    fn accept_names(&mut self, task: &Task, answer: &Value) -> Accepted {
        let mut accepted = Accepted::default();
        let names = match read::<NamesAnswer>(answer) {
            Ok(names) => names,
            Err(failed) => {
                for record in &task.subject {
                    let unit = self.units.get_mut(record).expect(OPEN);
                    unit.repair(answer, &failed);
                }
                accepted.failures = failed;
                return accepted;
            }
        };
        let listed = |given: &&NameAnswer| task.subject.iter().any(|r| r.as_str() == given.id);
        let extra = names.names.iter().filter(|given| !listed(given));
        accepted.failures.extend(extra.map(|given| {
            let message = format_args!(
                "the answer names `{}`, which the task does not list; name only the records it \
                 lists",
                given.id
            );
            failure(Check::Ids, None, message)
        }));
        let phrases = (self.phrases.as_ref()).expect("names are asked once the vocabulary is");
        for record in &task.subject {
            let given: Vec<&NameAnswer> = (names.names.iter())
                .filter(|given| given.id == record.as_str())
                .collect();
            let own = json!({"names": given});
            let checked = match given[..] {
                [one] => check_name(record, &one.text, phrases, &self.derived)
                    .map(|()| {
                        let (text, call) = (one.text.clone(), canonical(&own).1);
                        Item::Name(Name { text, call })
                    })
                    .map_err(|failed| vec![failed]),
                [] => {
                    let message = format_args!(
                        "the answer has no name for `{record}`; name every record the task lists"
                    );
                    Err(vec![failure(Check::Ids, None, message)])
                }
                _ => {
                    let message = format_args!(
                        "the answer names `{record}` {} times; name each record once",
                        given.len()
                    );
                    Err(vec![failure(Check::Ids, None, message)])
                }
            };
            let unit = self.units.get_mut(record).expect(OPEN);
            unit.settle(own, checked, &mut accepted);
        }
        accepted
    }
}

impl Unit {
    fn new(task: Task) -> Unit {
        Unit {
            state: State::Asking(task.clone()),
            task,
            failures: 0,
        }
    }

    fn asking(&self) -> Option<&Task> {
        match &self.state {
            State::Asking(task) => Some(task),
            State::Accepted(_) | State::Unchecked(_) => None,
        }
    }

    /// Accepts the item `checked` holds, and adds it to `accepted` under
    /// the unit's key with `own`, the unit's own answer; else repairs the
    /// unit and adds the failures.
    fn settle(&mut self, own: Value, checked: Result<Item, Vec<Failure>>, accepted: &mut Accepted) {
        match checked {
            Ok(item) => {
                self.state = State::Accepted(item);
                accepted.items.push((self.task.key.clone(), own));
            }
            Err(failures) => {
                self.repair(&own, &failures);
                accepted.failures.extend(failures);
            }
        }
    }

    /// Counts `own`, the unit's own answer, as failing `failures`.
    fn repair(&mut self, own: &Value, failures: &[Failure]) {
        let last: Vec<&str> = failures.iter().map(|f| f.message.as_str()).collect();
        self.count(render_repair(&self.task, own, failures), last.join("; "));
    }

    /// Counts a failed call, whose failure says `last`: the unit asks
    /// `next`, as its next try, while it has repairs left, else it is
    /// unchecked.
    fn count(&mut self, next: Task, last: String) {
        self.failures += 1;
        self.state = if self.failures > REPAIRS {
            State::Unchecked(last)
        } else {
            State::Asking(Task {
                tries: self.failures,
                ..next
            })
        };
    }
}

/// The ID of each entity, port, state variable, predicate and move of
/// `derived`: the records stage 4 names.
fn named(derived: &Mechanical) -> impl Iterator<Item = &Id> {
    (derived.entities.iter().map(|record| &record.id))
        .chain(derived.ports.iter().map(|record| &record.id))
        .chain(derived.state_vars.iter().map(|record| &record.id))
        .chain(derived.predicates.iter().map(|record| &record.id))
        .chain(derived.moves.iter().map(|record| &record.id))
}

/// `answer` read as `T`, or the schema failure that says why it does not.
fn read<T: DeserializeOwned>(answer: &Value) -> Result<T, Vec<Failure>> {
    T::deserialize(answer).map_err(|error| {
        let message = format_args!("{error}; answer with JSON that matches the answer schema");
        vec![failure(Check::Schema, None, message)]
    })
}

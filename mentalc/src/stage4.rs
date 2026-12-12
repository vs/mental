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

use mental_extract::{Facts, Mechanical};
use mental_model::{
    Anchor, Charter, ClassOn, Code, Diagnostic, Entity, EntityKind, Id, Kind, Level, LevelKind,
    Name, Predicate, StepClass, StepName, Summary, Term,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use answer::{
    CharterAnswer, Given, GroupAnswer, NameAnswer, NamesAnswer, StepAnswer, StepNameAnswer,
    SummaryAnswer, TermAnswer, VocabularyAnswer,
};
pub use checks::{Check, Failure};
use checks::{
    Phrases, check_barrier, check_name, check_summary, check_terms, class_footprint,
    component_footprint, failure, footprint, holding,
};
pub(crate) use checks::{barrier_words, own_slug};
pub(crate) use task::template;
use task::{
    Named, render_charter, render_group, render_names, render_repair, render_steps, render_summary,
    render_vocabulary,
};
pub use task::{Role, Task};

use crate::cache::canonical;
use crate::stage6::{Component, Ladder};

/// The repairs a unit is asked after its first answer fails (specification
/// 9.2), so a unit gets 4 answers at most.
const REPAIRS: usize = 3;

const OPEN: &str = "accept and fail take a task of ready_tasks, while its unit is open";

/// Stage 4 of one system as rounds of tasks (specification 9.3): the
/// vocabulary alone, then every name and summary and each build unit's
/// group, each step class's name once its children are named, and each
/// level's charter once its classes are, each failed answer asked again
/// as its unit's repair in the next round. It calls nothing: a driver asks
/// each round's tasks, hands each answer to [`Stage4::accept`] and keeps
/// the items it returns, and hands each cached answer to
/// [`Stage4::recheck`].
#[derive(Clone)]
pub struct Stage4 {
    system: Id,
    derived: Mechanical,
    /// Stage 2's facts, which tell what each module holds and calls.
    facts: Facts,
    /// Stage 6's levels, without charters.
    levels: Vec<Level>,
    /// Stage 6's step classes, unnamed.
    classes: Vec<StepClass>,
    /// Stage 6's default split.
    components: Vec<Component>,
    /// The words a goal's or an outcome's name never says.
    barrier: BTreeSet<String>,
    files: Vec<(String, String)>,
    readme: Option<String>,
    /// The terms of a cached vocabulary that failed its recheck whose
    /// anchors still hold: the vocabulary task shows them, and its answer
    /// adds to them.
    kept: Vec<TermAnswer>,
    /// Each unit under the ID it is about: the system for the vocabulary, a
    /// behavior for its summary, a step class for its step name, a level
    /// for its charter, a build unit's first component for its group, and
    /// a record for its name.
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
    Step(StepName),
    Charter(Charter),
    /// A build unit and its components, named.
    Group(Id, Vec<Entity>),
}

/// A unit's item when its answer passed, or else what failed.
type Verdict = Result<Item, Vec<Failure>>;

/// What [`Stage4::accept`] took from an answer: each item that passed,
/// under its cache key with its own part of the answer, and every failure.
/// A packed names or step names answer can do both.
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
/// the terms and the components in ID order too, with its warnings.
#[derive(Debug)]
pub struct Finished {
    pub names: BTreeMap<Id, Name>,
    pub steps: BTreeMap<Id, StepName>,
    pub charters: BTreeMap<Id, Charter>,
    pub summaries: BTreeMap<Id, Summary>,
    pub terms: Vec<(Term, Anchor)>,
    /// Every build unit's components: named by its group, or stage 6's
    /// split, unnamed, for a unit no group was asked for.
    pub components: Vec<Entity>,
    pub warnings: Vec<Diagnostic>,
}

impl Stage4 {
    /// Stage 4 of `system`, whose stage 2 found `facts`, stage 3 is
    /// `derived` and stage 6 `ladder`, with `barrier`, the words a goal's or
    /// an outcome's name never says, `files`, each a path and its text, and
    /// its README. It asks nothing when `derived` has no record to name and
    /// no behavior to summarize, as a vocabulary would then be the glossary
    /// of nothing, and then keeps stage 6's default split unnamed, as a
    /// flow in a function no entry point runs makes a component but no
    /// record.
    pub fn new(
        system: &Id,
        derived: &Mechanical,
        facts: &Facts,
        ladder: &Ladder,
        barrier: &BTreeSet<String>,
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
            facts: facts.clone(),
            levels: ladder.levels.clone(),
            classes: ladder.classes.clone(),
            components: ladder.components.clone(),
            barrier: barrier.clone(),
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

    /// `open`, tasks of [`Stage4::ready_tasks`], with the names and the
    /// step names first asked packed `size` to a task, each role apart,
    /// each pack where its first task was, so a backend can ask them in one
    /// call. A repair stays alone, rendered from its own unit.
    ///
    /// # Panics
    ///
    /// When `size` is 0.
    #[must_use]
    pub fn pack(&self, open: Vec<Task>, size: usize) -> Vec<Task> {
        let pack = |role: Role, render: &dyn Fn(&[Id]) -> Task| {
            let subjects: Vec<Id> = (open.iter())
                .filter(|task| task.role == role)
                .flat_map(|task| task.subject.clone())
                .collect();
            let tasks: Vec<Task> = subjects.chunks(size).map(render).collect();
            (role, (0_usize, tasks.into_iter()))
        };
        let mut packs = BTreeMap::from([
            pack(Role::Name, &|ids| {
                render_names(ids, &self.derived, &self.glossary)
            }),
            pack(Role::Step, &|ids| self.step_task(ids)),
        ]);
        (open.into_iter())
            .filter_map(|task| {
                let Some((placed, tasks)) = packs.get_mut(&task.role) else {
                    return Some(task);
                };
                let starts_a_pack = *placed % size == 0;
                *placed += 1;
                if starts_a_pack { tasks.next() } else { None }
            })
            .collect()
    }

    /// The key of each unit `task` asks about: its own, or one per name of
    /// a packed names or step names task.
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
    /// repair, or is unchecked after its last. A names or step names answer
    /// is split per subject first, so each name passes or fails alone.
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
            Some(Kind::StepClass) => {
                let given = read::<StepAnswer>(answer).map(|steps| steps.names);
                self.accept_names(task, answer, given, Stage4::check_step)
            }
            Some(Kind::Level) => self.accept_charter(subject, answer),
            Some(Kind::Component) => self.accept_group(subject, answer),
            Some(_) => {
                let given = read::<NamesAnswer>(answer).map(|names| names.names);
                self.accept_names(task, answer, given, Stage4::check_record_name)
            }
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
    /// One `term-unchecked`, `summary-unchecked`, `step-unchecked`,
    /// `charter-unchecked`, `group-unchecked` or `name-unchecked` per unit
    /// that failed its last repair, naming how `asker` asks it anew, with
    /// the warnings.
    ///
    /// # Panics
    ///
    /// When a task is still ready.
    pub fn finish(self, asker: Asker) -> Result<Finished, Vec<Diagnostic>> {
        let mut finished = Finished {
            names: BTreeMap::new(),
            steps: BTreeMap::new(),
            charters: BTreeMap::new(),
            summaries: BTreeMap::new(),
            terms: Vec::new(),
            components: Vec::new(),
            warnings: self.warnings,
        };
        let mut unchecked = Vec::new();
        let mut grouped = BTreeSet::new();
        for (id, Unit { task, state, .. }) in self.units {
            let code = match id.kind() {
                None => Code::TermUnchecked,
                Some(Kind::Behavior) => Code::SummaryUnchecked,
                Some(Kind::StepClass) => Code::StepUnchecked,
                Some(Kind::Level) => Code::CharterUnchecked,
                Some(Kind::Component) => Code::GroupUnchecked,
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
                State::Accepted(Item::Step(step)) => {
                    finished.steps.insert(id, step);
                }
                State::Accepted(Item::Charter(charter)) => {
                    finished.charters.insert(id, charter);
                }
                State::Accepted(Item::Group(unit, components)) => {
                    grouped.insert(unit);
                    finished.components.extend(components);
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
        let ungrouped = self
            .components
            .iter()
            .filter(|split| !grouped.contains(&split.unit));
        finished.components.extend(ungrouped.map(Component::entity));
        finished.components.sort_by(|a, b| a.id.cmp(&b.id));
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
    /// predicate and move, for the summary of each behavior, for the group
    /// of each build unit's components, for the step name of each step
    /// class with no children, and for the charter of each level with no
    /// classes, with `terms` as their glossary.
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
        let units: BTreeSet<&Id> = self.components.iter().map(|split| &split.unit).collect();
        let groups: Vec<(Id, Unit)> = (units.into_iter())
            .map(|unit| {
                let split = self.split(unit);
                let task = render_group(&split, &self.facts, &terms);
                (split[0].id.clone(), Unit::new(task))
            })
            .collect();
        self.units.extend(names.chain(summaries).chain(groups));
        self.phrases = Some(Phrases::new(&terms, derived));
        self.glossary = terms;
        self.open_ready();
    }

    /// Opens a unit for the step name of each step class not yet asked
    /// whose children are all named, and for the charter of each level not
    /// yet asked whose classes are all named; called once the names are
    /// asked.
    fn open_ready(&mut self) {
        let named = |ids: Vec<&Id>| ids.into_iter().all(|id| self.name_of(id).is_some());
        let steps: Vec<Id> = (self.classes.iter())
            .filter(|class| !self.units.contains_key(&class.id))
            .filter(|class| named(class.children.iter().collect()))
            .map(|class| class.id.clone())
            .collect();
        let charters: Vec<Id> = (self.levels.iter())
            .filter(|level| !self.units.contains_key(&level.id))
            .filter(|level| named(self.classes_on(level)))
            .map(|level| level.id.clone())
            .collect();
        for class in steps {
            let task = self.step_task(std::slice::from_ref(&class));
            self.units.insert(class, Unit::new(task));
        }
        for level in charters {
            let task = self.charter_task(&level);
            self.units.insert(level, Unit::new(task));
        }
    }

    /// The name `id`'s unit was given, with what it is for when it is a
    /// step class; none before it is accepted.
    fn name_of<'a>(&'a self, id: &'a Id) -> Option<Named<'a>> {
        match &self.units.get(id)?.state {
            State::Accepted(Item::Name(name)) => Some(Named {
                id,
                name: &name.text,
                so_that: None,
            }),
            State::Accepted(Item::Step(step)) => Some(Named {
                id,
                name: &step.text,
                so_that: Some(&step.so_that),
            }),
            State::Accepted(
                Item::Terms(_) | Item::Summary(_) | Item::Charter(_) | Item::Group(..),
            )
            | State::Asking(_)
            | State::Unchecked(_) => None,
        }
    }

    /// The task naming the step classes `ids`, with their children's names.
    fn step_task(&self, ids: &[Id]) -> Task {
        let classes: Vec<&StepClass> = (ids.iter()).map(|id| self.class(id)).collect();
        let children: BTreeSet<&Id> = classes.iter().flat_map(|class| &class.children).collect();
        let named: Vec<Named> = (children.into_iter())
            .map(|child| {
                (self.name_of(child)).expect("a step is asked once its children are named")
            })
            .collect();
        render_steps(&classes, &named, &self.glossary)
    }

    fn class(&self, id: &Id) -> &StepClass {
        (self.classes.iter())
            .find(|class| class.id == *id)
            .expect("a step unit is about a step class of stage 6")
    }

    /// The IDs of `level`'s classes: stage 3's moves on the move level, and
    /// the step classes under it on any other.
    fn classes_on<'a>(&'a self, level: &Level) -> Vec<&'a Id> {
        match level.kind {
            LevelKind::Move => self.derived.moves.iter().map(|step| &step.id).collect(),
            LevelKind::Outcome | LevelKind::Goal | LevelKind::Activation => (self.classes.iter())
                .map(|class| &class.id)
                .filter(|class| class.parent().as_ref() == Some(&level.id))
                .collect(),
        }
    }

    /// The task writing the charter of the level `id`, with its classes'
    /// names.
    fn charter_task(&self, id: &Id) -> Task {
        let level = (self.levels.iter())
            .find(|level| level.id == *id)
            .expect("a charter unit is about a level of stage 6");
        let named: Vec<Named> = (self.classes_on(level).into_iter())
            .map(|class| {
                (self.name_of(class))
                    .expect("a charter is asked once its level's classes are named")
            })
            .collect();
        render_charter(level, &named, &self.glossary)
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

    /// Checks `answer`, the charter of `level`, and settles its unit.
    fn accept_charter(&mut self, level: &Id, answer: &Value) -> Accepted {
        let checked = read::<CharterAnswer>(answer)
            .and_then(|charter| check_charter(level, charter, canonical(answer).1));
        let mut accepted = Accepted::default();
        let unit = self.units.get_mut(level).expect(OPEN);
        unit.settle(answer.clone(), checked, &mut accepted);
        accepted
    }

    /// The default components of the build unit `unit`, in ID order.
    fn split(&self, unit: &Id) -> Vec<&Component> {
        (self.components.iter())
            .filter(|split| split.unit == *unit)
            .collect()
    }

    /// Checks `answer`, the group of the build unit whose first component
    /// is `first`, and settles its unit.
    fn accept_group(&mut self, first: &Id, answer: &Value) -> Accepted {
        let checked = read::<GroupAnswer>(answer)
            .and_then(|group| self.check_group(first, &group, &canonical(answer).1));
        let mut accepted = Accepted::default();
        let unit = self.units.get_mut(first).expect(OPEN);
        unit.settle(answer.clone(), checked, &mut accepted);
        accepted
    }

    /// The components `given` makes of the build unit whose first default
    /// component is `first`, each named, its call `call`, when its boxes
    /// hold every module of the unit's split once and no other, each box
    /// takes the ID of its first module's default component, no ID twice,
    /// and each name says only what its box's modules touch.
    fn check_group(&self, first: &Id, given: &GroupAnswer, call: &str) -> Verdict {
        let unit = (self.components.iter())
            .find(|split| split.id == *first)
            .map(|split| &split.unit)
            .expect("a group unit is about the first component of a build unit");
        let listed: BTreeMap<&str, &Id> = (self.split(unit).into_iter())
            .flat_map(|split| (split.modules.iter()).map(|module| (module.as_str(), &split.id)))
            .collect();
        let mut counts: BTreeMap<&str, usize> = listed.keys().map(|&module| (module, 0)).collect();
        let mut failures = Vec::new();
        for boxed in &given.components {
            if boxed.modules.is_empty() {
                let message = format_args!(
                    "the box `{}` holds no module; give each box a module",
                    boxed.name
                );
                failures.push(failure(Check::Ids, None, message));
            }
            for module in &boxed.modules {
                if let Some(count) = counts.get_mut(module.as_str()) {
                    *count += 1;
                } else {
                    let message = format_args!(
                        "the answer lists the module `{module}`, which the task does not list; \
                         put only the modules it lists in boxes"
                    );
                    failures.push(failure(Check::Ids, None, message));
                }
            }
        }
        for (module, count) in counts {
            let message = match count {
                0 => format!(
                    "the answer leaves out the module `{module}`; put every module the task \
                     lists in one box"
                ),
                1 => continue,
                _ => format!(
                    "the answer lists the module `{module}` {count} times; put each module in \
                     exactly one box"
                ),
            };
            failures.push(failure(Check::Ids, None, format_args!("{message}")));
        }
        if !failures.is_empty() {
            return Err(failures);
        }
        let phrases = (self.phrases.as_ref()).expect("groups are asked once the vocabulary is");
        let mut taken: BTreeMap<&Id, (&str, &str)> = BTreeMap::new();
        let mut components = Vec::new();
        for boxed in &given.components {
            let module = (boxed.modules.iter().min()).expect("each box holds a module, as checked");
            let id = listed[module.as_str()];
            if let Some((other, its)) = taken.insert(id, (&boxed.name, module)) {
                let message = format_args!(
                    "the boxes `{other}` and `{}` both take the ID `{id}`, as `{its}` and \
                     `{module}` share a slug; put them in one box",
                    boxed.name
                );
                failures.push(failure(Check::Ids, None, message));
                continue;
            }
            let modules: BTreeSet<String> = boxed.modules.iter().cloned().collect();
            let touched = component_footprint(id, unit, &modules, &self.facts, &self.derived);
            failures.extend(check_name(id, &boxed.name, phrases, &touched).err());
            components.push(Entity {
                id: id.clone(),
                kind: EntityKind::Component {
                    unit: unit.clone(),
                    modules,
                },
                name: Some(Name {
                    text: boxed.name.clone(),
                    call: call.to_owned(),
                }),
            });
        }
        if !failures.is_empty() {
            return Err(failures);
        }
        Ok(Item::Group(unit.clone(), components))
    }

    /// Splits `given`, read from `answer`, the names of the records or
    /// step classes `task` lists, per subject: each subject's own answer
    /// holds the names given for it alone, which `check` turns into its item
    /// with the hash of that own answer.
    fn accept_names<G: Given>(
        &mut self,
        task: &Task,
        answer: &Value,
        given: Result<Vec<G>, Vec<Failure>>,
        check: fn(&Stage4, &Id, &G, String) -> Verdict,
    ) -> Accepted {
        let mut accepted = Accepted::default();
        let given = match given {
            Ok(given) => given,
            Err(failed) => {
                for subject in &task.subject {
                    let unit = self.units.get_mut(subject).expect(OPEN);
                    unit.repair(answer, &failed);
                }
                accepted.failures = failed;
                return accepted;
            }
        };
        let listed = |one: &&G| task.subject.iter().any(|s| s.as_str() == one.id());
        let extra = given.iter().filter(|one| !listed(one));
        accepted.failures.extend(extra.map(|one| {
            let message = format_args!(
                "the answer names `{}`, which the task does not list; name only the records it \
                 lists",
                one.id()
            );
            failure(Check::Ids, None, message)
        }));
        for subject in &task.subject {
            let own: Vec<&G> = (given.iter())
                .filter(|one| one.id() == subject.as_str())
                .collect();
            let checked = match own[..] {
                [one] => check(self, subject, one, canonical(&json!({"names": own})).1),
                [] => {
                    let message = format_args!(
                        "the answer has no name for `{subject}`; name every record the task lists"
                    );
                    Err(vec![failure(Check::Ids, None, message)])
                }
                _ => {
                    let message = format_args!(
                        "the answer names `{subject}` {} times; name each record once",
                        own.len()
                    );
                    Err(vec![failure(Check::Ids, None, message)])
                }
            };
            let unit = self.units.get_mut(subject).expect(OPEN);
            unit.settle(json!({"names": own}), checked, &mut accepted);
        }
        self.open_ready();
        accepted
    }

    /// The name `given` of `record`, whose own answer's hash is `call`,
    /// when it names only what the record touches.
    fn check_record_name(&self, record: &Id, given: &NameAnswer, call: String) -> Verdict {
        let phrases = (self.phrases.as_ref()).expect("names are asked once the vocabulary is");
        let touched = footprint(record, &self.derived);
        check_name(record, &given.text, phrases, &touched).map_err(|failed| vec![failed])?;
        let text = given.text.clone();
        Ok(Item::Name(Name { text, call }))
    }

    /// The step name `given` of `class`, whose own answer's hash is
    /// `call`, when it names only what the class's children touch, and,
    /// for a goal or an outcome, says no word of the barrier.
    fn check_step(&self, class: &Id, given: &StepNameAnswer, call: String) -> Verdict {
        let phrases = (self.phrases.as_ref()).expect("step names are asked once the names are");
        let touched = class_footprint(class, &self.classes, &self.derived);
        let mut failures: Vec<Failure> = (check_name(class, &given.text, phrases, &touched).err())
            .into_iter()
            .collect();
        if !matches!(self.class(class).on, ClassOn::Activation { .. }) {
            let texts = [given.text.as_str(), given.so_that.as_str()];
            failures.extend(check_barrier(class, texts, &self.barrier).err());
        }
        if !failures.is_empty() {
            return Err(failures);
        }
        Ok(Item::Step(StepName {
            text: given.text.clone(),
            so_that: given.so_that.clone(),
            call,
        }))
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
    fn settle(&mut self, own: Value, checked: Verdict, accepted: &mut Accepted) {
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

/// The charter `given` of `level`, whose answer's hash is `call`, when its
/// readers and its question each hold an ASCII letter.
fn check_charter(level: &Id, given: CharterAnswer, call: String) -> Verdict {
    let parts = [
        (
            &given.readers,
            "readers",
            "say in words who reads the level",
        ),
        (
            &given.question,
            "question",
            "ask in words what the level answers",
        ),
    ];
    let failures: Vec<Failure> = (parts.into_iter())
        .filter(|(text, ..)| !text.bytes().any(|byte| byte.is_ascii_alphabetic()))
        .map(|(_, part, fix)| {
            let message =
                format_args!("`{level}`'s charter has no ASCII letter in its {part}; {fix}");
            failure(Check::Names, None, message)
        })
        .collect();
    if !failures.is_empty() {
        return Err(failures);
    }
    Ok(Item::Charter(Charter {
        readers: given.readers,
        question: given.question,
        call,
    }))
}

/// `answer` read as `T`, or the schema failure that says why it does not.
fn read<T: DeserializeOwned>(answer: &Value) -> Result<T, Vec<Failure>> {
    T::deserialize(answer).map_err(|error| {
        let message = format_args!("{error}; answer with JSON that matches the answer schema");
        vec![failure(Check::Schema, None, message)]
    })
}

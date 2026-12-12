//! The checks of a term and a name (specification 9.2): a term's quote
//! stands in its file, a name mentions, by whole phrases, only what its
//! record touches, and a goal's or an outcome's never names a system or a
//! package.

use std::collections::{BTreeMap, BTreeSet};

use mental_extract::{Facts, Mechanical, handler};
use mental_model::{
    Anchor, AnchorStatus, Definition, Id, Kind, Lines, Node, Port, PortKind, PortOn, StandsFor,
    StepClass, Term, Written, slugify,
};

use super::{Check, Failure, failure};
use crate::stage4::answer::{TermAnswer, VocabularyAnswer};

/// Checks `answer`, the vocabulary of `system`, whose hash is `call` and
/// whose first `kept` terms are kept ones, against `files`, each a path and
/// its text: each term with its anchor at its quote's first match once
/// every term passes, else every failure.
pub(crate) fn check_terms(
    answer: &VocabularyAnswer,
    kept: usize,
    system: &Id,
    call: &str,
    files: &[(String, String)],
) -> Result<Vec<(Term, Anchor)>, Vec<Failure>> {
    let mut first_by_id: BTreeMap<Id, (&str, bool)> = BTreeMap::new();
    let mut accepted = Vec::new();
    let mut failures = Vec::new();
    for (index, written) in answer.terms.iter().enumerate() {
        let anchor = match anchor(written, system, files) {
            Ok(anchor) => anchor,
            Err(failed) => {
                failures.push(failed);
                continue;
            }
        };
        let (term, id) = (&written.term, &anchor.id);
        match first_by_id.get(id) {
            Some((first, true)) => {
                let message = format_args!(
                    "the term `{term}` has the ID `{id}` of the kept term `{first}`, which stands \
                     as it is; leave it out of the answer, or add a term with another ID"
                );
                failures.push(failure(Check::Vocabulary, None, message));
                continue;
            }
            Some((first, false)) => {
                let message = format_args!(
                    "the term `{term}` has the ID `{id}`, as the term `{first}` does; keep one of \
                     them"
                );
                failures.push(failure(Check::Vocabulary, None, message));
                continue;
            }
            None => {}
        }
        first_by_id.insert(anchor.id.clone(), (term, index < kept));
        let term = Term {
            id: anchor.id.clone(),
            sense: written.sense.clone(),
            call: call.to_owned(),
        };
        accepted.push((term, anchor));
    }
    if failures.is_empty() {
        Ok(accepted)
    } else {
        Err(failures)
    }
}

/// The terms of `answer`, a vocabulary of `system`, whose quotes still
/// stand in `files`, the first of each ID.
pub(crate) fn holding(
    answer: &VocabularyAnswer,
    system: &Id,
    files: &[(String, String)],
) -> Vec<TermAnswer> {
    let mut ids = BTreeSet::new();
    (answer.terms.iter())
        .filter(|written| anchor(written, system, files).is_ok_and(|anchor| ids.insert(anchor.id)))
        .cloned()
        .collect()
}

/// The anchor of `written`, a term of `system`, at its quote's first match
/// in `files`, or why it has none. One trailing newline is dropped from the
/// quote, as an LLM often ends a quote of whole lines with one.
fn anchor(
    written: &TermAnswer,
    system: &Id,
    files: &[(String, String)],
) -> Result<Anchor, Failure> {
    let (term, path) = (&written.term, &written.path);
    let quote = written.quote.strip_suffix('\n').unwrap_or(&written.quote);
    let Some(slug) = slugify(term) else {
        let message = format_args!(
            "the term `{term}` has no ASCII letter to make its ID from; write the word as the \
             code spells it"
        );
        return Err(failure(Check::Vocabulary, None, message));
    };
    let fix = "quote the lines that use the term as they stand";
    if quote.trim().is_empty() {
        let message = format_args!("the term `{term}` quotes nothing; {fix}");
        return Err(failure(Check::Vocabulary, None, message));
    }
    let text = files
        .iter()
        .find(|(file, _)| file == path)
        .map(|(_, text)| text.as_str());
    let mut anchor = Anchor {
        id: system.child(Kind::Term, &slug),
        path: path.clone(),
        lines: Lines::new(1, 1)
            .expect("line 1 is a range of lines, from which the quote moves to its first match"),
        quote: quote.to_owned(),
    };
    match anchor.status(text) {
        AnchorStatus::Exact => {}
        AnchorStatus::Moved(lines) => anchor.lines = lines,
        AnchorStatus::Broken => {
            let message = format_args!(
                "the term `{term}` quotes `{quote}`, which is not whole lines of `{path}`, or \
                 there is no such file; {fix}"
            );
            return Err(failure(Check::Vocabulary, None, message));
        }
    }
    Ok(anchor)
}

/// The phrases a name may say only of a record whose footprint holds them:
/// those of `terms` and of the code names of the stores, fields and ports
/// of `derived` that some record's footprint holds.
#[derive(Clone)]
pub(crate) struct Phrases(BTreeSet<String>);

impl Phrases {
    pub(crate) fn new(terms: &[Term], derived: &Mechanical) -> Phrases {
        let port_names = (derived.ports.iter()).flat_map(|port| code_names(port, derived));
        let own = |id: &Id| own_slug(id).to_owned();
        let phrases = (derived.stores.iter().map(|store| own(&store.id)))
            .chain(derived.state_vars.iter().map(|var| own(&var.id)))
            .chain(port_names)
            .chain(terms.iter().map(|term| own(&term.id)));
        let records = (derived.entities.iter().map(|entity| &entity.id))
            .chain(derived.ports.iter().map(|port| &port.id))
            .chain(derived.state_vars.iter().map(|var| &var.id))
            .chain(derived.predicates.iter().map(|predicate| &predicate.id))
            .chain(derived.moves.iter().map(|made| &made.id));
        let footprints: Vec<BTreeSet<String>> = records.map(|id| footprint(id, derived)).collect();
        let held = phrases.filter(|phrase| footprints.iter().any(|touched| holds(touched, phrase)));
        Phrases(held.collect())
    }
}

/// Checks `text`, the name of `record`, whose footprint is `footprint`:
/// each of `phrases` the name says, its words in a row, must be held by
/// the footprint.
pub(crate) fn check_name(
    record: &Id,
    text: &str,
    phrases: &Phrases,
    footprint: &BTreeSet<String>,
) -> Result<(), Failure> {
    let Some(slug) = slugify(text) else {
        let message = format_args!(
            "the name `{text}` of `{record}` has no ASCII letter; name the record in words"
        );
        return Err(failure(Check::Names, None, message));
    };
    let said = format!("-{}-", slug.as_str());
    // shortcut: phrases match by whole words, so a plural is not its singular
    // ("orders" is not "order"); add stemming when a measured build flags a
    // right name for it.
    let stray: Vec<String> = (phrases.0.iter())
        .filter(|phrase| said.contains(&format!("-{phrase}-")))
        .filter(|phrase| !holds(footprint, phrase))
        .map(|phrase| format!("`{}`", phrase.replace('-', " ")))
        .collect();
    if stray.is_empty() {
        return Ok(());
    }
    let message = format_args!(
        "the name `{text}` of `{record}` says {}, which the record does not read, write or \
         reach; name only what it touches",
        stray.join(", ")
    );
    Err(failure(Check::Names, None, message))
}

/// Checks `texts`, the name and purpose of the goal or outcome class
/// `class`: none may say a word of `barrier`, the names of the systems and
/// packages the project uses, by its whole words.
pub(crate) fn check_barrier(
    class: &Id,
    texts: [&str; 2],
    barrier: &BTreeSet<String>,
) -> Result<(), Failure> {
    let said: Vec<String> = (texts.iter())
        .filter_map(|text| slugify(text))
        .map(|slug| format!("-{}-", slug.as_str()))
        .collect();
    let stray: Vec<String> = (barrier.iter())
        .filter(|word| said.iter().any(|said| said.contains(&format!("-{word}-"))))
        .map(|word| format!("`{}`", word.replace('-', " ")))
        .collect();
    if stray.is_empty() {
        return Ok(());
    }
    let message = format_args!(
        "the name or purpose of `{class}` says {}, the name of a system or a package the project uses, \
         which a goal or an outcome never says; name the step in the words of the people it \
         serves",
        stray.join(", ")
    );
    Err(failure(Check::Barrier, None, message))
}

/// Whether `footprint` holds every word of `phrase`, a slug.
fn holds(footprint: &BTreeSet<String>, phrase: &str) -> bool {
    phrase.split('-').all(|word| footprint.contains(word))
}

/// The words of what `record` touches, with its own: an entity's stores and
/// its ports' footprints, a port's code names and what it reaches, a state
/// variable's field and store, and what the nodes that decide a predicate or
/// make up a move reach.
pub(crate) fn footprint(record: &Id, derived: &Mechanical) -> BTreeSet<String> {
    let under = |id: &Id| id.parent().as_ref() == Some(record);
    let mut footprint: BTreeSet<String> = words(record).collect();
    let stores = derived.stores.iter().filter(|store| under(&store.id));
    footprint.extend(stores.flat_map(|store| words(&store.id)));
    let ports = derived
        .ports
        .iter()
        .filter(|port| port.id == *record || under(&port.id));
    footprint.extend(ports.flat_map(|port| port_footprint(port, derived)));
    for var in derived.state_vars.iter().filter(|var| var.id == *record) {
        footprint.extend(words(&var.field));
        footprint.extend(var.id.parent().iter().flat_map(words));
    }
    let moved = derived.moves.iter().filter(|made| made.id == *record);
    let moved: BTreeSet<&Id> = moved.flat_map(|made| &made.nodes).collect();
    let nodes = derived
        .behaviors
        .iter()
        .flat_map(|behavior| &behavior.nodes);
    let touching = nodes.filter(|node| node.decides.contains(record) || moved.contains(&node.id));
    footprint.extend(touching.flat_map(|node| node_words(node, derived)));
    footprint
}

/// The words of what the step class `class` of `classes` touches, with its
/// own: the footprints of its children, each a move of `derived` or a
/// class of the level below.
pub(crate) fn class_footprint(
    class: &Id,
    classes: &[StepClass],
    derived: &Mechanical,
) -> BTreeSet<String> {
    let mut touched: BTreeSet<String> = words(class).collect();
    let children = (classes.iter())
        .filter(|step| step.id == *class)
        .flat_map(|step| &step.children);
    for child in children {
        touched.extend(if child.kind() == Some(Kind::StepClass) {
            class_footprint(child, classes, derived)
        } else {
            footprint(child, derived)
        });
    }
    touched
}

/// The words of what the component `component` of `modules` of the build
/// unit `unit` touches, with its own: what each effect, obligation and
/// entry point of `facts` in one of its modules reaches, and each class
/// stored in one of them, with its store and that store's state variables.
pub(crate) fn component_footprint(
    component: &Id,
    unit: &Id,
    modules: &BTreeSet<String>,
    facts: &Facts,
    derived: &Mechanical,
) -> BTreeSet<String> {
    let inside = |fact: &Id, definition: &Definition| {
        fact.parent().as_ref() == Some(unit) && modules.contains(&definition.module)
    };
    let mut touched: BTreeSet<String> = words(component).collect();
    let effects = (facts.effects.iter())
        .filter(|effect| inside(&effect.id, &effect.within))
        .map(|effect| &effect.id);
    let obligations = (facts.obligations.iter())
        .filter(|obligation| inside(&obligation.id, &obligation.within))
        .map(|obligation| &obligation.id);
    let entries = (facts.entries.iter())
        .filter(|entry| handler(&entry.kind).is_some_and(|run| inside(&entry.id, run)))
        .map(|entry| &entry.id);
    for fact in effects.chain(obligations).chain(entries) {
        touched.extend(reach_words(fact, derived));
    }
    for stored in (facts.stored.iter()).filter(|stored| inside(&stored.id, &stored.class)) {
        touched.extend(words(&stored.id));
        let stores = derived
            .stores
            .iter()
            .filter(|store| store.stored == stored.id);
        for store in stores {
            let vars = derived.state_vars.iter();
            let vars = vars.filter(|var| var.id.parent().as_ref() == Some(&store.id));
            touched.extend(words(&store.id).chain(vars.flat_map(|var| words(&var.id))));
        }
    }
    touched
}

/// A port's own words and its [`port_words`], with what its behavior's
/// nodes reach when it is provided, or what its effects reach when it is
/// required.
fn port_footprint(port: &Port, derived: &Mechanical) -> BTreeSet<String> {
    let mut footprint: BTreeSet<String> = words(&port.id).collect();
    footprint.extend(port_words(port, derived));
    match &port.kind {
        PortKind::Provided { .. } => {
            let behaviors = derived.behaviors.iter().filter(|b| b.port == port.id);
            let nodes = behaviors.flat_map(|behavior| &behavior.nodes);
            footprint.extend(nodes.flat_map(|node| node_words(node, derived)));
        }
        PortKind::Required { effects, .. } => {
            footprint.extend(
                effects
                    .iter()
                    .flat_map(|effect| reach_words(effect, derived)),
            );
        }
    }
    footprint
}

/// The words of what `node` stands for and decides, and of what it reaches.
fn node_words(node: &Node, derived: &Mechanical) -> BTreeSet<String> {
    let (StandsFor::Effect(fact)
    | StandsFor::Site(fact)
    | StandsFor::Obligation(fact)
    | StandsFor::Starts(fact)) = &node.stands_for;
    let mut node_words = reach_words(fact, derived);
    node_words.extend(node.decides.iter().flat_map(words));
    node_words
}

/// The words of `fact`, an effect, site, obligation or entry, and of what
/// it reaches: the [`port_words`] of the ports it goes through or starts,
/// and the state variables its transitions write, with the values they
/// write.
fn reach_words(fact: &Id, derived: &Mechanical) -> BTreeSet<String> {
    let mut reached: BTreeSet<String> = words(fact).collect();
    let ports = derived.ports.iter().filter(|port| match &port.kind {
        PortKind::Provided { entry } => entry == fact,
        PortKind::Required { effects, .. } => effects.contains(fact),
    });
    reached.extend(ports.flat_map(|port| port_words(port, derived)));
    for machine in &derived.machines {
        for transition in machine.transitions.iter().filter(|t| t.by == *fact) {
            reached.extend(machine.id.parent().iter().flat_map(words));
            reached.extend(transition.to.iter().flat_map(written_words));
        }
    }
    reached
}

/// The words of a port's code names, with those of the state variables of
/// the store it reads or writes, since stage 3 records the row a port
/// touches but not which of its fields.
fn port_words(port: &Port, derived: &Mechanical) -> Vec<String> {
    let names = code_names(port, derived);
    let mut port_words: Vec<String> = names
        .iter()
        .flat_map(|name| name.split('-'))
        .map(str::to_owned)
        .collect();
    if let PortKind::Required {
        on: PortOn::Store(store),
        ..
    } = &port.kind
    {
        let vars = derived.state_vars.iter();
        let vars = vars.filter(|var| var.id.parent().as_ref() == Some(store));
        port_words.extend(vars.flat_map(|var| words(&var.id)));
    }
    port_words
}

/// A port's code names, as slugs: a provided port's own, the store or
/// configuration a required one reaches, the provided ports of the entry it
/// starts, or the literal it names.
fn code_names(port: &Port, derived: &Mechanical) -> Vec<String> {
    let PortKind::Required { on, .. } = &port.kind else {
        return vec![own_slug(&port.id).to_owned()];
    };
    match on {
        PortOn::Store(target) | PortOn::Config(target) => vec![own_slug(target).to_owned()],
        PortOn::Entry(entry) => derived
            .ports
            .iter()
            .filter(
                |started| matches!(&started.kind, PortKind::Provided { entry: at } if at == entry),
            )
            .map(|started| own_slug(&started.id).to_owned())
            .collect(),
        PortOn::Named(literal) => slugify(literal)
            .map(|slug| slug.as_str().to_owned())
            .into_iter()
            .collect(),
    }
}

/// The words of a value a transition writes; none without an ASCII letter.
fn written_words(value: &Written) -> Vec<String> {
    let text = match value {
        Written::Member(member) => &member.name,
        Written::Literal(literal) => literal,
    };
    slugify(text).map_or_else(Vec::new, |slug| {
        slug.as_str().split('-').map(str::to_owned).collect()
    })
}

/// The words of `id`'s own slug.
fn words(id: &Id) -> impl Iterator<Item = String> + '_ {
    own_slug(id).split('-').map(str::to_owned)
}

/// The slug of `id`'s last segment: the part after its last `/` and prefix.
pub(crate) fn own_slug(id: &Id) -> &str {
    id.as_str()
        .rsplit(['/', ':'])
        .next()
        .expect("a split yields at least one part, the whole text when nothing splits it")
}

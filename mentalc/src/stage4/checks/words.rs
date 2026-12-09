//! The checks of a term and a name (specification 9.2): a term's quote
//! stands in its file, and a name mentions, by whole slug words, only what
//! its record touches.

use std::collections::{BTreeMap, BTreeSet};

use mental_extract::Mechanical;
use mental_model::{
    Anchor, AnchorStatus, Id, Kind, Lines, Node, Port, PortKind, PortOn, StandsFor, Term, Written,
    slugify,
};

use super::{Check, Failure, failure};
use crate::stage4::answer::{TermAnswer, VocabularyAnswer};

/// Checks `answer`, the vocabulary of `system`, whose hash is `call`,
/// against `files`, each a path and its text: each term with its anchor at
/// its quote's first match once every term passes, else every failure.
pub(crate) fn check_terms(
    answer: &VocabularyAnswer,
    system: &Id,
    call: &str,
    files: &[(String, String)],
) -> Result<Vec<(Term, Anchor)>, Vec<Failure>> {
    let mut first_by_id: BTreeMap<Id, &str> = BTreeMap::new();
    let mut accepted = Vec::new();
    let mut failures = Vec::new();
    for written in &answer.terms {
        let anchor = match anchor(written, system, files) {
            Ok(anchor) => anchor,
            Err(failed) => {
                failures.push(failed);
                continue;
            }
        };
        if let Some(first) = first_by_id.get(&anchor.id) {
            let message = format_args!(
                "the term `{}` has the ID `{}`, as the term `{first}` does; keep one of them",
                written.term, anchor.id
            );
            failures.push(failure(Check::Vocabulary, None, message));
            continue;
        }
        first_by_id.insert(anchor.id.clone(), &written.term);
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

/// The anchor of `written`, a term of `system`, at its quote's first match
/// in `files`, or why it has none.
fn anchor(
    written: &TermAnswer,
    system: &Id,
    files: &[(String, String)],
) -> Result<Anchor, Failure> {
    let (term, quote, path) = (&written.term, &written.quote, &written.path);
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
        quote: quote.clone(),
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

/// Checks `text`, the name of `record`: each of its words that is a word of
/// one of `terms` or of a code name of a store, field or port in `derived`
/// must be in the record's footprint.
pub(crate) fn check_name(
    record: &Id,
    text: &str,
    terms: &[Term],
    derived: &Mechanical,
) -> Result<(), Failure> {
    let Some(slug) = slugify(text) else {
        let message = format_args!(
            "the name `{text}` of `{record}` has no ASCII letter; name the record in words"
        );
        return Err(failure(Check::Names, None, message));
    };
    let mut checked = code_words(derived);
    checked.extend(terms.iter().flat_map(|term| words(&term.id)));
    let footprint = footprint(record, derived);
    // shortcut: words match whole, so a plural is not its singular ("reports"
    // is not "report"); add stemming when a measured build flags a right name for it.
    let stray: BTreeSet<&str> = slug
        .as_str()
        .split('-')
        .filter(|word| checked.contains(*word) && !footprint.contains(*word))
        .collect();
    if stray.is_empty() {
        return Ok(());
    }
    let stray: Vec<String> = stray.iter().map(|word| format!("`{word}`")).collect();
    let message = format_args!(
        "the name `{text}` of `{record}` says {}, which the record does not read, write or \
         reach; name only what it touches",
        stray.join(", ")
    );
    Err(failure(Check::Names, None, message))
}

/// The words of what `record` touches, with its own: an entity's stores and
/// its ports' footprints, a port's code names and what it reaches, a state
/// variable's field and store, and what the nodes that decide a predicate or
/// make up a move reach.
pub(crate) fn footprint(record: &Id, derived: &Mechanical) -> BTreeSet<String> {
    let under = |id: &Id| id.parent().as_ref() == Some(record);
    let mut footprint: BTreeSet<String> = words(record).into_iter().collect();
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

/// A port's own words and code names, with what its behavior's nodes reach
/// when it is provided, or what its effects reach when it is required.
fn port_footprint(port: &Port, derived: &Mechanical) -> BTreeSet<String> {
    let mut footprint: BTreeSet<String> = words(&port.id).into_iter().collect();
    footprint.extend(code_names(port, derived));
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
/// it reaches: the code names of the ports it goes through or starts, and
/// the state variables its transitions write, with the values they write.
fn reach_words(fact: &Id, derived: &Mechanical) -> BTreeSet<String> {
    let mut reached: BTreeSet<String> = words(fact).into_iter().collect();
    let ports = derived.ports.iter().filter(|port| match &port.kind {
        PortKind::Provided { entry } => entry == fact,
        PortKind::Required { effects, .. } => effects.contains(fact),
    });
    reached.extend(ports.flat_map(|port| code_names(port, derived)));
    for machine in &derived.machines {
        for transition in machine.transitions.iter().filter(|t| t.by == *fact) {
            reached.extend(machine.id.parent().iter().flat_map(words));
            reached.extend(transition.to.iter().flat_map(written_words));
        }
    }
    reached
}

/// The words of every code name of a store, field or port in `derived`; a
/// field's code name is its state variable's.
fn code_words(derived: &Mechanical) -> BTreeSet<String> {
    let stores = derived.stores.iter().map(|store| &store.id);
    let fields = derived.state_vars.iter().map(|var| &var.id);
    let mut code_words: BTreeSet<String> = stores.chain(fields).flat_map(words).collect();
    code_words.extend(
        derived
            .ports
            .iter()
            .flat_map(|port| code_names(port, derived)),
    );
    code_words
}

/// The words of a port's code names: a provided port's own, the store or
/// configuration a required one reaches, the provided ports of the entry it
/// starts, or the literal it names.
fn code_names(port: &Port, derived: &Mechanical) -> Vec<String> {
    let PortKind::Required { on, .. } = &port.kind else {
        return words(&port.id);
    };
    match on {
        PortOn::Store(target) | PortOn::Config(target) => words(target),
        PortOn::Entry(entry) => derived
            .ports
            .iter()
            .filter(
                |started| matches!(&started.kind, PortKind::Provided { entry: at } if at == entry),
            )
            .flat_map(|started| words(&started.id))
            .collect(),
        PortOn::Named(literal) => slug_words(literal),
    }
}

/// The words of a value a transition writes.
fn written_words(value: &Written) -> Vec<String> {
    match value {
        Written::Member(member) => slug_words(&member.name),
        Written::Literal(literal) => slug_words(literal),
    }
}

/// The words of `id`'s own slug: the part after its last `/` and prefix.
fn words(id: &Id) -> Vec<String> {
    let slug = id
        .as_str()
        .rsplit(['/', ':'])
        .next()
        .expect("a split yields at least one part, the whole text when nothing splits it");
    slug_words(slug)
}

/// The `-`-separated words of `text`'s slug; none without an ASCII letter.
fn slug_words(text: &str) -> Vec<String> {
    slugify(text).map_or_else(Vec::new, |slug| {
        slug.as_str().split('-').map(str::to_owned).collect()
    })
}

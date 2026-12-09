//! Guards: the condition on a case or an edge, a formula over full
//! predicate IDs with `!`, `&`, `|` and parentheses, in one canonical text
//! form. Whether an ID names a predicate of the behavior is for the checks
//! that read the model to say.

use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

use crate::id::{Id, IdError};

/// A guard. Its `Display` is the canonical text: one space on each side of
/// `&` and `|`, none after `!`, `&` binding tighter than `|`, and
/// parentheses only where that precedence needs them. Parsing accepts only
/// that text, so a parsed `And` or `Or` holds two or more operands and never
/// one of its own kind directly.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum Guard {
    Pred(Id),
    Not(Box<Guard>),
    And(Vec<Guard>),
    Or(Vec<Guard>),
}

/// How tightly an operator holds its operands, loosest first.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Binding {
    Or,
    And,
    Not,
}

impl Guard {
    fn binding(&self) -> Binding {
        match self {
            Guard::Or(_) => Binding::Or,
            Guard::And(_) => Binding::And,
            Guard::Not(_) | Guard::Pred(_) => Binding::Not,
        }
    }

    /// Writes `self` as an operand of an operator of `binding`.
    fn write_operand(&self, f: &mut fmt::Formatter<'_>, binding: Binding) -> fmt::Result {
        if self.binding() < binding {
            write!(f, "({self})")
        } else {
            write!(f, "{self}")
        }
    }
}

fn write_series(
    f: &mut fmt::Formatter<'_>,
    operands: &[Guard],
    operator: &str,
    binding: Binding,
) -> fmt::Result {
    for (index, operand) in operands.iter().enumerate() {
        if index > 0 {
            f.write_str(operator)?;
        }
        operand.write_operand(f, binding)?;
    }
    Ok(())
}

impl fmt::Display for Guard {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Guard::Pred(id) => write!(f, "{id}"),
            Guard::Not(operand) => {
                f.write_str("!")?;
                operand.write_operand(f, Binding::Not)
            }
            Guard::And(operands) => write_series(f, operands, " & ", Binding::And),
            Guard::Or(operands) => write_series(f, operands, " | ", Binding::Or),
        }
    }
}

impl FromStr for Guard {
    type Err = GuardError;

    /// Accepts only the canonical form; nothing is normalized.
    fn from_str(text: &str) -> Result<Guard, GuardError> {
        let mut parser = Parser { text, at: 0 };
        let guard = parser.or(0)?;
        if parser.peek().is_some() {
            return Err(parser.syntax(AFTER_GUARD));
        }
        let canonical = guard.to_string();
        if canonical != text {
            return Err(GuardError::NotCanonical { canonical });
        }
        Ok(guard)
    }
}

/// Written as its canonical text.
impl Serialize for Guard {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_str(self)
    }
}

/// Read through [`FromStr`], so a text that is not canonical fails with the
/// parser's message.
impl<'de> Deserialize<'de> for Guard {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Guard, D::Error> {
        let text = String::deserialize(deserializer)?;
        text.parse().map_err(serde::de::Error::custom)
    }
}

const OPERAND: &str = "a predicate ID, `!` or `(`";
const AFTER_GUARD: &str = "`&`, `|` or the end of the guard";
const AFTER_GROUP: &str = "`&`, `|` or `)`";
const TOO_DEEP: &str = "at most 64 nested `!` and `(`";
const MAX_NESTING: usize = 64;

/// A recursive-descent parser that skips any whitespace between tokens;
/// the canonical check rejects the spacing afterwards, naming the text it
/// should have been.
struct Parser<'a> {
    text: &'a str,
    at: usize,
}

impl Parser<'_> {
    fn peek(&mut self) -> Option<char> {
        let rest = &self.text[self.at..];
        let token = rest.trim_start();
        self.at += rest.len() - token.len();
        token.chars().next()
    }

    fn eat(&mut self, token: char) -> bool {
        let found = self.peek() == Some(token);
        if found {
            self.at += token.len_utf8();
        }
        found
    }

    fn syntax(&self, expected: &'static str) -> GuardError {
        GuardError::Syntax {
            position: self.at,
            expected,
        }
    }

    /// `and ("|" and)*`, inside `nesting` levels of `!` and `(`.
    fn or(&mut self, nesting: usize) -> Result<Guard, GuardError> {
        let first = self.and(nesting)?;
        if !self.eat('|') {
            return Ok(first);
        }
        let mut operands = vec![first, self.and(nesting)?];
        while self.eat('|') {
            operands.push(self.and(nesting)?);
        }
        Ok(Guard::Or(operands))
    }

    /// `unary ("&" unary)*`.
    fn and(&mut self, nesting: usize) -> Result<Guard, GuardError> {
        let first = self.unary(nesting)?;
        if !self.eat('&') {
            return Ok(first);
        }
        let mut operands = vec![first, self.unary(nesting)?];
        while self.eat('&') {
            operands.push(self.unary(nesting)?);
        }
        Ok(Guard::And(operands))
    }

    /// `"!" unary | "(" or ")" | ID`. The nesting limit keeps a hostile
    /// text from overflowing the stack.
    fn unary(&mut self, nesting: usize) -> Result<Guard, GuardError> {
        if matches!(self.peek(), Some('!' | '(')) && nesting == MAX_NESTING {
            return Err(self.syntax(TOO_DEEP));
        }
        if self.eat('!') {
            return Ok(Guard::Not(Box::new(self.unary(nesting + 1)?)));
        }
        if self.eat('(') {
            let group = self.or(nesting + 1)?;
            if !self.eat(')') {
                return Err(self.syntax(AFTER_GROUP));
            }
            return Ok(group);
        }
        self.operand()
    }

    /// A maximal run of characters other than `!&|()` and whitespace.
    fn operand(&mut self) -> Result<Guard, GuardError> {
        let start = self.at;
        let rest = &self.text[start..];
        let length = rest
            .find(|c: char| "!&|()".contains(c) || c.is_whitespace())
            .unwrap_or(rest.len());
        if length == 0 {
            return Err(self.syntax(OPERAND));
        }
        self.at += length;
        Id::parse(&rest[..length])
            .map(Guard::Pred)
            .map_err(|source| GuardError::Id {
                position: start,
                source,
            })
    }
}

/// Why a text is not a guard; positions are byte offsets into the text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum GuardError {
    Syntax {
        position: usize,
        expected: &'static str,
    },
    /// A guard, but not written in its canonical form, which is `canonical`.
    NotCanonical { canonical: String },
    /// The operand at `position` is not an ID.
    Id { position: usize, source: IdError },
}

impl fmt::Display for GuardError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            GuardError::Syntax { position, expected } => {
                write!(f, "invalid guard at byte {position}: expected {expected}")
            }
            GuardError::NotCanonical { canonical } => write!(
                f,
                "the guard is not in canonical form; write it as `{canonical}`"
            ),
            GuardError::Id { position, source } => write!(
                f,
                "the operand at byte {position} of the guard is not an ID: {source}"
            ),
        }
    }
}

impl std::error::Error for GuardError {}

#[cfg(test)]
mod tests;

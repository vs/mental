//! The versions a declaration was written for: comma-separated clauses
//! such as `>=5.3, <6`, each an operator and a release of dotted numbers.

use std::cmp::Ordering;
use std::fmt;
use std::str::FromStr;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Versions(Vec<(Op, Vec<u64>)>);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Op {
    AtLeast,
    AtMost,
    Above,
    Below,
    Equal,
    NotEqual,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VersionsError(String);

impl fmt::Display for VersionsError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "`{}` is no version range; write clauses such as `>=5.3, <6`, each one of >=, <=, \
             >, <, == or != and a release of dotted numbers",
            self.0
        )
    }
}

impl std::error::Error for VersionsError {}

impl FromStr for Versions {
    type Err = VersionsError;

    fn from_str(text: &str) -> Result<Versions, VersionsError> {
        let fail = || VersionsError(text.to_owned());
        let clauses = text
            .split(", ")
            .map(|clause| {
                let (op, release) = [
                    (">=", Op::AtLeast),
                    ("<=", Op::AtMost),
                    ("==", Op::Equal),
                    ("!=", Op::NotEqual),
                    (">", Op::Above),
                    ("<", Op::Below),
                ]
                .into_iter()
                .find_map(|(word, op)| clause.strip_prefix(word).map(|rest| (op, rest)))
                .ok_or_else(fail)?;
                let numbers = release
                    .split('.')
                    .map(|part| {
                        let canonical = part == "0" || !part.starts_with('0');
                        part.parse::<u64>()
                            .ok()
                            .filter(|_| canonical && part.bytes().all(|b| b.is_ascii_digit()))
                    })
                    .collect::<Option<Vec<u64>>>()
                    .ok_or_else(fail)?;
                Ok((op, numbers))
            })
            .collect::<Result<Vec<_>, VersionsError>>()?;
        Ok(Versions(clauses))
    }
}

impl fmt::Display for Versions {
    /// The range as a declaration writes it.
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let clauses: Vec<String> = self
            .0
            .iter()
            .map(|(op, release)| {
                let word = match op {
                    Op::AtLeast => ">=",
                    Op::AtMost => "<=",
                    Op::Above => ">",
                    Op::Below => "<",
                    Op::Equal => "==",
                    Op::NotEqual => "!=",
                };
                let numbers: Vec<String> = release.iter().map(u64::to_string).collect();
                format!("{word}{}", numbers.join("."))
            })
            .collect();
        f.write_str(&clauses.join(", "))
    }
}

impl Versions {
    /// Whether `version` meets every clause. Its release is its leading
    /// dotted numbers, missing parts counted as 0.
    /// shortcut: pre- and post-release tags (`1.0rc1`, `2.9.0.post0`) are
    /// ignored; compare them in full when a declaration names one.
    #[must_use]
    pub fn contains(&self, version: &str) -> bool {
        let release = release(version);
        self.0.iter().all(|(op, bound)| {
            let order = compare(&release, bound);
            match op {
                Op::AtLeast => order != Ordering::Less,
                Op::AtMost => order != Ordering::Greater,
                Op::Above => order == Ordering::Greater,
                Op::Below => order == Ordering::Less,
                Op::Equal => order == Ordering::Equal,
                Op::NotEqual => order != Ordering::Equal,
            }
        })
    }
}

/// The leading numbers of each dotted part, up to the first part that
/// starts with none.
fn release(version: &str) -> Vec<u64> {
    let mut numbers = Vec::new();
    for part in version.split('.') {
        let digits: String = part.chars().take_while(char::is_ascii_digit).collect();
        let Ok(number) = digits.parse::<u64>() else {
            break;
        };
        numbers.push(number);
        if digits.len() < part.len() {
            break;
        }
    }
    numbers
}

fn compare(release: &[u64], bound: &[u64]) -> Ordering {
    let length = release.len().max(bound.len());
    let part = |numbers: &[u64], i: usize| numbers.get(i).copied().unwrap_or(0);
    (0..length)
        .map(|i| part(release, i).cmp(&part(bound, i)))
        .find(|order| *order != Ordering::Equal)
        .unwrap_or(Ordering::Equal)
}

#[cfg(test)]
mod tests;

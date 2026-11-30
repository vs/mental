//! Anchors: the file, lines and text a record comes from. They live apart
//! from the records, in `anchors.jsonl`, so moving code touches only them.

use serde::{Deserialize, Serialize};

use crate::Id;

/// A range of lines, counted from 1, both ends included; `[first, last]` in JSON.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(try_from = "[u32; 2]", into = "[u32; 2]")]
pub struct Lines {
    first: u32,
    last: u32,
}

impl Lines {
    /// `None` unless `1 <= first <= last`.
    #[must_use]
    pub fn new(first: u32, last: u32) -> Option<Lines> {
        (1 <= first && first <= last).then_some(Lines { first, last })
    }
}

impl Lines {
    #[must_use]
    pub fn first(self) -> u32 {
        self.first
    }

    #[must_use]
    pub fn last(self) -> u32 {
        self.last
    }
}

impl TryFrom<[u32; 2]> for Lines {
    type Error = &'static str;

    fn try_from([first, last]: [u32; 2]) -> Result<Lines, Self::Error> {
        Lines::new(first, last)
            .ok_or("lines are `[first, last]`, counted from 1, with first <= last")
    }
}

impl From<Lines> for [u32; 2] {
    fn from(lines: Lines) -> [u32; 2] {
        [lines.first, lines.last]
    }
}

/// The anchor of one record: one line of `anchors.jsonl`.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Anchor {
    pub id: Id,
    /// Relative to the project directory, with `/` between folders.
    pub path: String,
    pub lines: Lines,
    /// The text the record rests on, as it stands in those lines.
    pub quote: String,
}

/// Whether an anchor's quote stands where the anchor says, in the file as it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AnchorStatus {
    /// The anchored lines hold the quote.
    Exact,
    /// The quote stands at these lines instead.
    Moved(Lines),
    /// The quote is nowhere in the file, or there is no file.
    Broken,
}

impl Anchor {
    /// Checks the anchor against the text of its file, `None` when the file
    /// is absent. Lines are compared whole, without a `\r` at their end. A
    /// quote that stands in several places has moved to the one whose first
    /// line is nearest the anchor's, the earlier on a tie.
    #[must_use]
    pub fn status(&self, text: Option<&str>) -> AnchorStatus {
        let Some(text) = text else {
            return AnchorStatus::Broken;
        };
        let line = |line: &'_ str| line.strip_suffix('\r').unwrap_or(line).to_owned();
        let file: Vec<String> = text.split('\n').map(line).collect();
        let quote: Vec<String> = self.quote.split('\n').map(line).collect();
        let places = file
            .windows(quote.len())
            .enumerate()
            .filter(|(_, window)| *window == quote)
            .filter_map(|(index, _)| {
                let first = u32::try_from(index).ok()?.checked_add(1)?;
                let last = first.checked_add(u32::try_from(quote.len()).ok()? - 1)?;
                Lines::new(first, last)
            });
        match places.min_by_key(|place| (place.first.abs_diff(self.lines.first), place.first)) {
            Some(place) if place == self.lines => AnchorStatus::Exact,
            Some(place) => AnchorStatus::Moved(place),
            None => AnchorStatus::Broken,
        }
    }
}

#[cfg(test)]
mod tests;

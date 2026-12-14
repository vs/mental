//! A person at the terminal and a coding agent over MCP, each a process of
//! the built `mentaldbg` the test talks to through its pipes, both waiting
//! for what they print until one deadline, and killed and reaped when
//! dropped.

use std::io::{BufRead, BufReader, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ExitStatus, Stdio};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError};
use std::thread;
use std::time::Instant;

use serde_json::{Value, json};
use tempfile::TempDir;

use crate::project::{binary, project, ran, searched};

/// The claim model's project with its witnesses in `.mental/runs/` and its
/// `DONE->RUNNING` witness opened by a one-shot `mentaldbg open`, and that
/// witness's path.
pub fn claim() -> (TempDir, String) {
    let dir = project("bug/claim");
    let witness = (searched(dir.path(), "bug/claim").into_iter())
        .find(|path| path.contains("--done--running--"))
        .expect("the claim's search finds the write DONE->RUNNING");
    let opened = ran(dir.path(), &["open", &witness]);
    assert!(opened.status.success(), "{opened:?}");
    (dir, witness)
}

/// `mentaldbg` with no arguments: the terminal, its stdin and stdout piped.
pub struct Terminal {
    child: Child,
    /// `None` once the test ended the terminal.
    stdin: Option<ChildStdin>,
    printed: Receiver<Vec<u8>>,
    /// All it printed so far.
    bytes: Vec<u8>,
    /// Where the next wait reads from.
    read: usize,
    /// The run its prompt names.
    run: String,
    deadline: Instant,
}

impl Terminal {
    /// The terminal started in `dir`, where the run `run` is open, once it
    /// shows its first prompt, which is returned.
    pub fn start(dir: &Path, run: &str, deadline: Instant) -> (Terminal, String) {
        let mut child = binary(dir, &[])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("the built mentaldbg runs");
        let stdin = child.stdin.take();
        let mut stdout = child.stdout.take().expect("stdout is piped");
        let (sender, printed) = mpsc::channel();
        thread::spawn(move || {
            let mut chunk = [0; 4096];
            while let Ok(read @ 1..) = stdout.read(&mut chunk) {
                if sender.send(chunk[..read].to_vec()).is_err() {
                    break;
                }
            }
        });
        let mut terminal = Terminal {
            child,
            stdin,
            printed,
            bytes: Vec::new(),
            read: 0,
            run: run.to_owned(),
            deadline,
        };
        let prompt = terminal.prompted();
        (terminal, prompt)
    }

    /// What the terminal printed since the last wait, up to and with its
    /// next prompt, which must end it.
    pub fn prompted(&mut self) -> String {
        loop {
            let text = String::from_utf8_lossy(&self.bytes[self.read..]).into_owned();
            let last = text.rsplit('\n').next().unwrap_or_default();
            if last.starts_with(&format!("{} ", self.run)) && last.ends_with("> ") {
                self.read = self.bytes.len();
                return text;
            }
            let left = self.deadline.saturating_duration_since(Instant::now());
            match self.printed.recv_timeout(left) {
                Ok(chunk) => self.bytes.extend(chunk),
                Err(ended) => panic!(
                    "no prompt by the deadline ({ended:?}); the terminal printed:\n{}",
                    String::from_utf8_lossy(&self.bytes)
                ),
            }
        }
    }

    /// What `line`, typed at the prompt, printed, up to and with the next
    /// prompt.
    pub fn typed(&mut self, line: &str) -> String {
        let stdin = self
            .stdin
            .as_mut()
            .expect("the test has not ended the terminal");
        writeln!(stdin, "{line}").expect("the terminal reads its stdin");
        self.prompted()
    }

    /// How the terminal exits after `line`, typed at the prompt, once its
    /// stdout ends.
    pub fn ended(mut self, line: &str) -> ExitStatus {
        let mut stdin = self
            .stdin
            .take()
            .expect("the test has not ended the terminal");
        writeln!(stdin, "{line}").expect("the terminal reads its stdin");
        loop {
            let left = self.deadline.saturating_duration_since(Instant::now());
            match self.printed.recv_timeout(left) {
                Ok(_) => {}
                Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => panic!("the terminal ran past the deadline"),
            }
        }
        self.child.wait().expect("the terminal is our child")
    }
}

impl Drop for Terminal {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// `mentaldbg mcp`, a coding agent's server.
pub struct Server {
    child: Child,
    stdin: ChildStdin,
    replies: Receiver<String>,
    id: u64,
    deadline: Instant,
}

impl Server {
    pub fn start(dir: &Path, deadline: Instant) -> Server {
        let mut child = binary(dir, &["mcp"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .expect("the built mentaldbg runs");
        let stdin = child.stdin.take().expect("stdin is piped");
        let stdout = child.stdout.take().expect("stdout is piped");
        let (sender, replies) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let line = line.expect("the server prints UTF-8 lines");
                if sender.send(line).is_err() {
                    break;
                }
            }
        });
        Server {
            child,
            stdin,
            replies,
            id: 0,
            deadline,
        }
    }

    /// The text and the JSON of the tool `name` called with `arguments`,
    /// which must not be an error.
    pub fn call(&mut self, name: &str, arguments: &Value) -> (String, Value) {
        self.id += 1;
        let call = json!({
            "jsonrpc": "2.0",
            "id": self.id,
            "method": "tools/call",
            "params": {"name": name, "arguments": arguments},
        });
        writeln!(self.stdin, "{call}").expect("the server reads its stdin");
        let left = self.deadline.saturating_duration_since(Instant::now());
        let reply = (self.replies.recv_timeout(left))
            .unwrap_or_else(|ended| panic!("no reply to {call} by the deadline: {ended:?}"));
        let reply: Value = serde_json::from_str(&reply).expect("a reply is JSON");
        assert_eq!(reply["id"], self.id, "{reply}");
        let result = &reply["result"];
        assert_eq!(result["isError"], false, "{reply}");
        let text = result["content"][0]["text"]
            .as_str()
            .expect("a result has its text");
        (text.to_owned(), result["structuredContent"].clone())
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

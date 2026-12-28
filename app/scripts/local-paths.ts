import { execFileSync } from "node:child_process";
import {
  createReadStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

const LIMIT_MS = 5 * 60 * 1000;
const PART_BYTES = 1024 * 1024;
/** As long as `/Users/a`, the shortest home folder that macOS gives a user. */
const SHORTEST_FOLDER = 8;
/** What Cargo puts between two flags in `CARGO_ENCODED_RUSTFLAGS`. */
const FLAG_END = "\x1f";

/** A folder of the machine that builds, and what a program calls it instead. */
export interface BuildFolder {
  folder: string;
  neutral: string;
}

/**
 * The folders whose paths a build can leave in a program, by the names that
 * the system and the user give them. The compiler takes the last that matches,
 * so a folder inside another comes after it. Cargo's own is made if it isn't
 * there yet, as Cargo would.
 */
export function buildFolders(checkout: string, rust: string): BuildFolder[] {
  const home = resolve(homedir());
  const cargo = resolve(checkout, process.env.CARGO_HOME || `${home}/.cargo`);
  for (const folder of [home, cargo, rust, checkout]) refuseShort(folder);
  mkdirSync(cargo, { recursive: true });
  return [
    ...namesOf(home, "/home"),
    ...namesOf(cargo, "/cargo"),
    ...namesOf(rust, "/rust"),
    ...namesOf(checkout, "/mental"),
  ].toSorted((one, other) => one.folder.length - other.folder.length);
}

function namesOf(folder: string, neutral: string): BuildFolder[] {
  const real = realpathSync(folder);
  refuseShort(real);
  return [...new Set([folder, real])].map((name) => ({
    folder: name,
    neutral,
  }));
}

function refuseShort(folder: string): void {
  if (folder.length < SHORTEST_FOLDER) {
    throw new Error(
      `${folder} is too short to be told from other text, so no file can be checked for it. Use an account whose home folder is in /Users, and a checkout, a CARGO_HOME and a Rust whose paths have ${SHORTEST_FOLDER} characters or more`,
    );
  }
}

/**
 * The environment for Cargo and the compiler, in which `rust-toolchain.toml`
 * says which Rust they are. rustup would take this variable's before it.
 */
export function pinnedRust(): NodeJS.ProcessEnv {
  return { ...process.env, RUSTUP_TOOLCHAIN: undefined };
}

/**
 * The compiler flags that the user's settings give a build in the checkout,
 * and those that put neutral names for the folders into what it makes. Cargo
 * reads flags from one place only, so its own answer is asked for, by a build
 * of an empty crate in the folder `probe`.
 */
export function rustFlagsHiding(
  folders: BuildFolder[],
  checkout: string,
  target: string,
  probe: string,
): string {
  const files = {
    "Cargo.toml": '[workspace]\n[package]\nname = "probe"\nedition = "2024"\n',
    "src/lib.rs": "",
    "build.rs":
      'fn main() { std::fs::write("flags", std::env::var("CARGO_ENCODED_RUSTFLAGS").unwrap()).unwrap(); }\n',
  };
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(probe, path)), { recursive: true });
    writeFileSync(join(probe, path), text);
  }
  execFileSync(
    "cargo",
    [
      ...["check", "--quiet", "--offline"],
      ...["--manifest-path", join(probe, "Cargo.toml")],
      ...["--target", target],
      ...["--target-dir", join(probe, "target")],
    ],
    { cwd: checkout, env: pinnedRust(), timeout: LIMIT_MS },
  );
  const usual = readFileSync(join(probe, "flags"), "utf8").split(FLAG_END);
  const hiding = folders.map(
    ({ folder, neutral }) => `--remap-path-prefix=${folder}=${neutral}`,
  );
  return [...usual.filter(Boolean), ...hiding].join(FLAG_END);
}

/**
 * Refuses a bundle in which a file or a link names one of the folders, except
 * the file at the path `passedOver`.
 */
export async function refuseLocalPaths(
  bundle: string,
  folders: string[],
  passedOver?: string,
  partBytes = PART_BYTES,
): Promise<void> {
  const search = searchFor(folders);
  const entries = readdirSync(bundle, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    const path = join(entry.parentPath, entry.name);
    if (path === passedOver) continue;
    const found = entry.isSymbolicLink()
      ? search.atEnd.exec(readlinkSync(path, "latin1"))
      : entry.isFile() && (await firstIn(path, search, partBytes));
    if (found) {
      throw new Error(`${path} holds the path ${decoded(found[0])}`);
    }
  }
}

interface Search {
  /** Matches only where the bytes that decide are there. */
  within: RegExp;
  atEnd: RegExp;
  /** The most bytes at the end of a part that `within` can't decide on. */
  undecided: number;
}

/**
 * Finds the folders in text of a character for each byte, since a program
 * holds paths in UTF-8 and in UTF-16. `/Users/ann` isn't in `/Users/anna`.
 */
function searchFor(folders: string[]): Search {
  const bytes = (encoding: BufferEncoding) =>
    folders.map((folder) => Buffer.from(folder, encoding).toString("latin1"));
  const either = (texts: string[]) =>
    texts.map((text) => text.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&")).join("|");
  const wide = bytes("utf16le");
  const narrowPath = `(?:${either(bytes("utf8"))})(?![\\w\\xc2-\\xf4-])`;
  const widePath = `(?:${either(wide)})(?![\\w\\x80-\\xff-]\\0|[^][^\\0])`;
  const path = `(?:${narrowPath}|${widePath})`;
  return {
    within: new RegExp(`${path}(?=[^]{2})`),
    atEnd: new RegExp(path),
    undecided: Math.max(...wide.map((text) => text.length)) + 1,
  };
}

async function firstIn(
  file: string,
  { within, atEnd, undecided }: Search,
  partBytes: number,
): Promise<RegExpExecArray | null> {
  let held = "";
  for await (const part of createReadStream(file, {
    encoding: "latin1",
    highWaterMark: partBytes,
  })) {
    const text = held + part;
    const found = within.exec(text);
    if (found) return found;
    held = text.slice(-undecided);
  }
  return atEnd.exec(held);
}

function decoded(path: string): string {
  const encoding = path.includes("\0") ? "utf16le" : "utf8";
  return Buffer.from(path, "latin1").toString(encoding);
}

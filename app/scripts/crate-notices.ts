import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { z } from "zod";
import { RULE } from "./notices.ts";

const LICENSE = /^(licen[cs]e|copying|unlicense)/i;
const PART_LICENSE = /\/(licen[cs]e|copying|unlicense)/i;
const NOTICE = /(notice|copyright)[^/]*$/i;
const CODE = /\.(c|h|py|rs)$/i;
const NOT_SHIPPED = /^(\.git|target)(\/|$)/;

const metadataText = z.object({
  packages: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      version: z.string(),
      authors: z.array(z.string()),
      license: z.string().nullable(),
      license_file: z.string().nullable(),
      source: z.string().nullable(),
      manifest_path: z.string(),
      targets: z.array(z.object({ kind: z.array(z.string()) })),
    }),
  ),
  resolve: z.object({
    nodes: z.array(
      z.object({
        id: z.string(),
        deps: z.array(
          z.object({
            pkg: z.string(),
            dep_kinds: z.array(z.object({ kind: z.string().nullable() })),
          }),
        ),
      }),
    ),
  }),
});

export type Crate = z.infer<typeof metadataText>["packages"][number];

/**
 * The crates whose code is in the program, itself included, from what
 * `cargo metadata` prints. A macro and what it needs run only in the compiler.
 */
export function cratesOf(printed: string, program: string): Crate[] {
  const { packages, resolve } = metadataText.parse(JSON.parse(printed));
  const crates = new Map(packages.map((crate) => [crate.id, crate]));
  const needs = new Map(resolve.nodes.map(({ id, deps }) => [id, deps]));
  const first = packages.find(({ name }) => name === program);
  if (!first) throw new Error(`Cargo.toml no longer has ${program}`);
  const built = new Set([first]);
  for (const { id } of built) {
    for (const { pkg, dep_kinds } of needs.get(id) ?? []) {
      const crate = crates.get(pkg);
      const isLinked = dep_kinds.some(({ kind }) => kind === null);
      if (crate && isLinked && !isMacro(crate)) built.add(crate);
    }
  }
  return [...built];
}

function isMacro({ targets }: Crate): boolean {
  return targets.some(({ kind }) => kind.includes("proc-macro"));
}

/**
 * Every license text and notice of the crates and of Rust's standard library,
 * each once, below the names of all that come with it. `rustDocs` is the
 * folder of the documentation that Rust is installed with.
 */
export function crateNotices(crates: Crate[], rustDocs: string): string {
  const standard = standardTexts(rustDocs);
  const holders = new Map<string, string[]>();
  for (const [title, text] of [
    ...crates.flatMap((crate) => noticesOf(crate, standard)),
    ...libraryNotices(rustDocs, standard),
  ]) {
    holders.set(text, [...(holders.get(text) ?? []), title]);
  }
  return [...holders]
    .map(([text, titles]) => `${titles.toSorted().join("\n")}\n\n${text}\n`)
    .toSorted()
    .join(RULE);
}

type Notice = [title: string, text: string];

/** The texts that Rust brings of common licenses, by their SPDX names. */
function standardTexts(rustDocs: string): Map<string, string> {
  const folder = join(rustDocs, "licenses");
  return new Map(
    readdirSync(folder).map((file) => [
      file.replace(/\.txt$/, ""),
      textOf(join(folder, file)),
    ]),
  );
}

function libraryNotices(
  rustDocs: string,
  standard: Map<string, string>,
): Notice[] {
  const page = join(rustDocs, "COPYRIGHT-library.html");
  const names = new Set(readFileSync(page, "utf8").match(/[\w.-]+\w/g));
  const named = [...standard].filter(([license]) => names.has(license));
  if (named.length === 0) {
    throw new Error(
      `${page} names no license whose text is in ${rustDocs}/licenses. Use the Rust that rust-toolchain.toml names`,
    );
  }
  return named.map(([license, text]) => [
    `Rust's standard library: ${license}, as rust.html says`,
    text,
  ]);
}

function noticesOf(crate: Crate, standard: Map<string, string>): Notice[] {
  const { name, version, license_file, source, manifest_path } = crate;
  const folder = dirname(manifest_path);
  const files = filesIn(folder).filter(isText);
  if (license_file !== null && !files.includes(license_file)) {
    files.push(license_file);
  }
  const texts = textsIn(folder, files);
  if (!texts.some(([file]) => file === license_file || LICENSE.test(file))) {
    const isPublished = source?.startsWith("registry+");
    const shared = isPublished ? [] : repositoryTexts(folder);
    texts.push(...(shared.length > 0 ? shared : agreedTexts(crate, standard)));
  }
  return texts.map(([title, text]) => [`${name} ${version}: ${title}`, text]);
}

function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)));
}

/** Whether it is a license or a notice, of the crate or of code it took in. */
function isText(file: string): boolean {
  const isNamedSo = [LICENSE, PART_LICENSE, NOTICE].some((name) =>
    name.test(file),
  );
  return isNamedSo && !CODE.test(file) && !NOT_SHIPPED.test(file);
}

function textsIn(folder: string, files: string[]): Notice[] {
  return files
    .map((file): Notice => [file, textOf(join(folder, file))])
    .filter(([, text]) => text !== "");
}

function textOf(path: string): string {
  return readFileSync(path, "utf8").replaceAll("\r\n", "\n").trim();
}

/** The licenses in the nearest folder above that has any, in its repository. */
function repositoryTexts(folder: string): Notice[] {
  const repository = repositoryOf(folder);
  let above = folder;
  let texts: Notice[] = [];
  while (repository && above !== repository && texts.length === 0) {
    above = dirname(above);
    const files = readdirSync(above).filter((file) => LICENSE.test(file));
    texts = textsIn(above, files);
  }
  return texts.map(([file, text]) => [`${file} of its repository`, text]);
}

function repositoryOf(folder: string): string | undefined {
  if (existsSync(join(folder, ".git"))) return folder;
  const above = dirname(folder);
  return above === folder ? undefined : repositoryOf(above);
}

/** The standard texts of what the crate's license expression asks for. */
function agreedTexts(crate: Crate, standard: Map<string, string>): Notice[] {
  const { name, version, authors, license, manifest_path } = crate;
  const expression = license ?? "no license";
  const names = expression
    .split(/[()/\s]+|\b(?:AND|OR|WITH)\b/)
    .filter(Boolean);
  const known = names.filter((one) => standard.has(one));
  const isEnough = /\b(AND|WITH)\b/.test(expression)
    ? known.length === names.length
    : known.length > 0;
  if (!isEnough) {
    throw new Error(
      `${name} ${version} has no license text in ${dirname(manifest_path)}, and Rust brings no standard text for what it names: ${expression}. Ask its authors for a text, or use another crate`,
    );
  }
  const by = authors.join(", ") || "unnamed authors";
  return [...standard]
    .filter(([one]) => known.includes(one))
    .map(([one, text]) => [
      `the standard text of ${one}, since the crate by ${by} comes without one`,
      text,
    ]);
}

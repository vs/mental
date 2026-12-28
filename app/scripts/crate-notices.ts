import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { z } from "zod";
import { RULE } from "./notices.ts";

const LICENSE = /^(licen[cs]e|copying|unlicense)/i;
const PART_LICENSE = /\/(licen[cs]e|copying|unlicense)/i;
const NOTICE = /(notice|copyright)[^/]*$/i;
const CODE = /\.(c|h|py|rs)$/i;
const NOT_SHIPPED = /^(\.git|target)(\/|$)/;
const CRATES_IO = "registry+https://github.com/rust-lang/crates.io-index";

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
      repository: z.string().nullable(),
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
  const first = packages.find(({ name }) => name === program);
  if (!first) throw new Error(`Cargo.toml no longer has ${program}`);
  const macros = new Set(packages.filter(isMacro).map(({ id }) => id));
  const built = new Set([first.id]);
  for (const id of built) {
    const needs = resolve.nodes.filter((node) => node.id === id);
    for (const { pkg, dep_kinds } of needs.flatMap(({ deps }) => deps)) {
      const isLinked = dep_kinds.some(({ kind }) => kind === null);
      if (isLinked && !macros.has(pkg)) built.add(pkg);
    }
  }
  return packages.filter(({ id }) => built.has(id));
}

function isMacro({ targets }: Crate): boolean {
  return targets.some(({ kind }) => kind.includes("proc-macro"));
}

/**
 * Every license text and notice of the crates and of Rust's standard library,
 * each once, below the names of all that come with it and the addresses of
 * their sources. `rustDocs` is the folder of the documentation that Rust is
 * installed with.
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
  const isPublished = source?.startsWith("registry+");
  const above = isPublished ? [] : foldersAbove(folder).map(repositoryTexts);
  const isLicense = ([title]: Notice) =>
    title === license_file || LICENSE.test(title);
  const texts = textsIn(folder, files);
  if (!texts.some(isLicense)) {
    const shared = above
      .map((notices) => notices.filter(isLicense))
      .find(({ length }) => length > 0);
    texts.push(...(shared ?? agreedTexts(crate, standard)));
  }
  texts.push(...above.flat().filter((notice) => !isLicense(notice)));
  const address = addressOf(crate);
  const below = address === undefined ? "" : `\n  ${address}`;
  return texts.map(([title, text]) => [
    `${name} ${version}: ${title}${below}`,
    text,
  ]);
}

/** Where the crate's source is, without a name or a password in the address. */
function addressOf(crate: Crate): string | undefined {
  const { name, version, source, repository } = crate;
  if (source?.startsWith("git+")) {
    const url = new URL(source.slice("git+".length));
    const commit = url.hash.slice(1);
    url.hash = "";
    url.search = "";
    return `${withoutUser(url)} at commit ${commit}`;
  }
  const url = URL.parse(repository ?? "");
  if (url && /^https?:$/.test(url.protocol)) return withoutUser(url);
  return source === CRATES_IO
    ? `https://crates.io/crates/${name}/${version}`
    : undefined;
}

function withoutUser(url: URL): string {
  url.username = "";
  url.password = "";
  return url.href;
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

/** The folders around the crate, up to that of its repository if it has one. */
function foldersAbove(
  folder: string,
  repository = repositoryOf(folder),
): string[] {
  if (repository === undefined || folder === repository) return [];
  const above = dirname(folder);
  return [above, ...foldersAbove(above, repository)];
}

function repositoryOf(folder: string): string | undefined {
  if (existsSync(join(folder, ".git"))) return folder;
  const above = dirname(folder);
  return above === folder ? undefined : repositoryOf(above);
}

function repositoryTexts(folder: string): Notice[] {
  const files = readdirSync(folder).filter(
    (file) => isText(file) && statSync(join(folder, file)).isFile(),
  );
  return textsIn(folder, files).map(([file, text]) => [
    `${file} of its repository`,
    text,
  ]);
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

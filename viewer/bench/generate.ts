import type { ProjectFile } from "../src/core/core.js";
import { project } from "../tests/reference.js";

type Anchor = {
  id: string;
  path: string;
  lines: [number, number];
  quote: string;
};

function isAnchor(value: unknown): value is Anchor {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "path" in value &&
    typeof value.path === "string" &&
    "quote" in value &&
    typeof value.quote === "string"
  );
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line !== "");
}

/**
 * A canonical model of `sites` sites in `files` files, made by repeating the
 * sites of `model`, report-jobs' by default, under new names. Each file holds
 * its sites' quotes one after another, so every anchor is `exact`; the unit
 * and its pins stay as they are.
 */
export function generate(
  sites: number,
  files: number,
  model: ProjectFile[] = project("report-jobs"),
): ProjectFile[] {
  if (sites % files !== 0) {
    throw new Error(`${sites} sites do not share evenly into ${files} files`);
  }
  const base = new Map(model.map((f) => [f.path, f.text]));
  const read = (path: string) => {
    const text = base.get(path);
    if (text === undefined) throw new Error(`the model has no ${path}`);
    return text;
  };
  const anchors = lines(read(".mental/anchors.jsonl")).map((line) => {
    const anchor: unknown = JSON.parse(line);
    if (!isAnchor(anchor)) throw new Error(`not an anchor: ${line}`);
    return anchor;
  });
  const byId = new Map(anchors.map((anchor) => [anchor.id, anchor]));
  const templates = lines(read(".mental/model/site.jsonl")).map((line) => {
    const id = /^\{"id":"([^"]+)"/.exec(line)?.[1];
    const anchor = id === undefined ? undefined : byId.get(id);
    if (anchor === undefined) throw new Error(`a site with no anchor: ${line}`);
    return { line, anchor };
  });

  const kept = anchors.filter((anchor) => !anchor.id.includes("/site:"));
  const made: Anchor[] = [];
  const siteLines: string[] = [];
  const sources: ProjectFile[] = [];
  const perFile = sites / files;
  for (let file = 0; file < files; file += 1) {
    const name = `f${String(file).padStart(4, "0")}`;
    const path = `src/gen/${name}.py`;
    const text: string[] = [];
    for (let slot = 0; slot < perFile; slot += 1) {
      const template = templates[(file * perFile + slot) % templates.length];
      if (template === undefined) throw new Error("the model has no sites");
      const id = template.anchor.id.replace("/site:", `/site:${name}-`);
      const first = text.length + 1;
      text.push(...template.anchor.quote.split("\n"));
      made.push({
        id,
        path,
        lines: [first, text.length],
        quote: template.anchor.quote,
      });
      siteLines.push(template.line.replace(template.anchor.id, id));
    }
    sources.push({ path, text: `${text.join("\n")}\n` });
  }

  const sorted = <T>(items: T[], key: (item: T) => string) =>
    items.sort((a, b) => Number(key(a) > key(b)) - Number(key(a) < key(b)));
  const jsonl = (items: string[]) => items.map((line) => `${line}\n`).join("");
  return [
    {
      path: ".mental/model/format.json",
      text: read(".mental/model/format.json"),
    },
    { path: ".mental/diagnostics.jsonl", text: "" },
    {
      path: ".mental/anchors.jsonl",
      text: jsonl(
        sorted([...kept, ...made], (anchor) => anchor.id).map((anchor) =>
          JSON.stringify({
            id: anchor.id,
            path: anchor.path,
            lines: anchor.lines,
            quote: anchor.quote,
          }),
        ),
      ),
    },
    {
      path: ".mental/model/build_unit.jsonl",
      text: read(".mental/model/build_unit.jsonl"),
    },
    { path: ".mental/model/pin.jsonl", text: read(".mental/model/pin.jsonl") },
    {
      path: ".mental/model/site.jsonl",
      text: jsonl(sorted(siteLines, (line) => line)),
    },
    { path: "pyproject.toml", text: read("pyproject.toml") },
    { path: "uv.lock", text: read("uv.lock") },
    ...sources,
  ];
}

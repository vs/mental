import type { Usage } from "../../host/contract.ts";
import { afterKey } from "./after-key.ts";

/** The usages in one repository, by file. */
export interface UsageGroup {
  repository: string;
  files: { path: string; usages: Usage[] }[];
}

/**
 * Lists each place once. Repositories and files stay in the order they came in,
 * so that what comes later is added below; a file's usages are sorted. An exact
 * one counts before another at its place.
 */
export function mergeUsages(found: Usage[]): UsageGroup[] {
  const groups = new Map<string, Map<string, Map<string, Usage>>>();
  for (const usage of found) {
    const { repository, path, line, column } = usage.place;
    const files = entry(groups, repository, () => new Map());
    const usages = entry(files, path, () => new Map());
    const at = `${line}:${column}`;
    if (!usages.has(at) || usage.match === "exact") usages.set(at, usage);
  }
  return [...groups].map(([repository, files]) => ({
    repository,
    files: [...files].map(([path, usages]) => ({
      path,
      usages: [...usages.values()].sort(
        ({ place: one }, { place: other }) =>
          one.line - other.line || one.column - other.column,
      ),
    })),
  }));
}

/** A line of the list: a heading, or a usage below its two headings. */
export type UsageRow = { key: string } & (
  | { kind: "repository"; repository: string; count: number }
  | {
      kind: "file";
      path: string;
      /** What all in it have in common, `exact` if they differ. */
      match: Usage["match"];
    }
  | {
      kind: "usage";
      usage: Usage;
      /** The place among all usages, from 1. */
      position: number;
      /** `exact` too if the file's heading says how it was matched. */
      match: Usage["match"];
    }
);

export function usageRows(groups: UsageGroup[]): UsageRow[] {
  const rows: UsageRow[] = [];
  let position = 0;
  for (const { repository, files } of groups) {
    const count = files.reduce((sum, { usages }) => sum + usages.length, 0);
    rows.push({ kind: "repository", key: repository, repository, count });
    for (const { path, usages } of files) {
      const common =
        (["copy", "name"] as const).find((each) =>
          usages.every(({ match }) => match === each),
        ) ?? "exact";
      const file = `${repository} ${path}`;
      rows.push({ kind: "file", key: file, path, match: common });
      for (const usage of usages) {
        const { line, column } = usage.place;
        position += 1;
        rows.push({
          kind: "usage",
          key: `${file} ${line}:${column}`,
          usage,
          position,
          match: usage.match === common ? "exact" : usage.match,
        });
      }
    }
  }
  return rows;
}

/** The row a key moves to, or `undefined` for a key that doesn't move. */
export function usageAfterKey(
  rows: UsageRow[],
  from: number,
  key: string,
  page: number,
): number | undefined {
  const usages = rows.flatMap(({ kind }, index) =>
    kind === "usage" ? [index] : [],
  );
  const next = afterKey(usages.length, usages.indexOf(from), key, page);
  return next === undefined ? undefined : usages[next];
}

function entry<K, V>(map: Map<K, V>, key: K, make: () => V): V {
  const found = map.get(key) ?? make();
  map.set(key, found);
  return found;
}

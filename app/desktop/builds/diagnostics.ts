import assert from "node:assert/strict";
import { join, relative, resolve } from "node:path";
import { z } from "zod";
import type { BuildProblem } from "../../host/contract.ts";
import { Access } from "../access.ts";
import { asFailure, Failure } from "../failure.ts";
import { readBytes } from "../files/read.ts";

const LARGEST_ANCHORS_BYTES = 50_000_000;
const MOST_SHOWN_CHARACTERS = 10_000;
const MOST_QUOTED_CHARACTERS = 200;

/** Where `mentalc` places something: its lines are counted from 1. */
const site = z.object({
  path: z.string(),
  lines: z.tuple([z.int().min(1), z.int().min(1)]),
});

const diagnostic = z.object({
  /** The ID of the record it is about. */
  id: z.string().optional(),
  code: z.string(),
  message: z.string(),
  at: site.optional(),
});

const anchor = site.extend({ id: z.string() });

type Site = z.infer<typeof site>;

interface Problems {
  problems: BuildProblem[];
  whyUnplaced: string | null;
}

/**
 * The problems that `mentalc build --json` printed in a repository's folder. One
 * without a place of its own has the place of its record's anchor.
 */
export async function problemsOf(
  output: string,
  folder: string,
  largestAnchors = LARGEST_ANCHORS_BYTES,
): Promise<Problems> {
  const diagnostics = linesOf(output).map((line, index) => {
    const read = parsed(diagnostic, line);
    if (read) return read;
    throw new Failure({
      category: "unavailable",
      message: `mentalc built the model, but line ${index + 1} of what it printed isn't a problem the app can read: ${clipped(line, MOST_QUOTED_CHARACTERS)}. Run it in a terminal to see the problems.`,
    });
  });
  const unplaced = diagnostics.flatMap(({ id, at }) =>
    at || id === undefined ? [] : [id],
  );
  const { anchors, whyUnplaced } = await anchorsOf(
    new Set(unplaced),
    join(folder, ".mental/anchors.jsonl"),
    largestAnchors,
  );
  const placeOf = placesIn(folder);
  const problems = await Promise.all(
    diagnostics.map(async ({ id = "", code, message, at }) => {
      const found = at ?? anchors.get(id);
      return {
        code,
        message: clipped(message),
        place: found ? await placeOf(found) : null,
      };
    }),
  );
  return { problems, whyUnplaced };
}

/** The first anchor of each record, as far as they can be read. */
async function anchorsOf(
  records: Set<string>,
  path: string,
  largest: number,
): Promise<{ anchors: Map<string, Site>; whyUnplaced: string | null }> {
  const anchors = new Map<string, Site>();
  const because = (why: string) => ({
    anchors,
    whyUnplaced: `The places of some problems aren't known: ${why}. Build the model again.`,
  });
  if (records.size === 0) return { anchors, whyUnplaced: null };
  const read = await readBytes(path, largest).catch(asFailure);
  if (read instanceof Failure) {
    const whyUnplaced = `The places of some problems aren't known. ${read.message}`;
    return { anchors, whyUnplaced };
  }
  if (read.kind === "deleted") return because(`${path} is missing`);
  if (read.kind === "not-a-file") return because(`${path} isn't a file`);
  if (read.kind === "too-large") {
    return because(`${path} is larger than ${largest / 1_000_000} MB`);
  }
  let isWhole = true;
  for (const line of linesOf(new TextDecoder().decode(read.bytes))) {
    const found = parsed(anchor, line);
    if (!found) isWhole = false;
    else if (!anchors.has(found.id)) anchors.set(found.id, found);
  }
  const hasEach = [...records].every((id) => anchors.has(id));
  return isWhole || hasEach
    ? { anchors, whyUnplaced: null }
    : because(`some lines of ${path} can't be read`);
}

/** Gives `null` for what is outside the folder or can't be reached. */
function placesIn(folder: string) {
  const access = new Access();
  access.allow(folder);
  const known = new Map<string, Promise<string | null>>();
  const pathOf = async (path: string) => {
    const canonical = await access
      .check(resolve(folder, path))
      .catch(asFailure);
    if (canonical instanceof Failure) return null;
    return relative(folder, canonical).normalize("NFC") || null;
  };
  return async ({ path, lines: [first] }: Site) => {
    const found = known.get(path) ?? pathOf(path);
    known.set(path, found);
    const inside = await found;
    return inside === null
      ? null
      : { path: inside, line: first - 1, column: 0 };
  };
}

function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

function parsed<T>(shape: z.ZodType<T>, line: string): T | undefined {
  try {
    return shape.safeParse(JSON.parse(line)).data;
  } catch (error) {
    assert(error instanceof SyntaxError);
    return undefined;
  }
}

/** A message as long as it can be shown. */
export function clipped(text: string, most = MOST_SHOWN_CHARACTERS): string {
  return text.length > most ? `${text.slice(0, most)}…` : text;
}

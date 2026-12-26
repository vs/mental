import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { standIn, waitWhile } from "./stand-in.ts";

/** What `mentalc build --json` printed for `examples/report-jobs`. */
export const recording = join(import.meta.dirname, "../data/report-jobs.jsonl");

export interface Built {
  /** What it prints: the recording if it's left out. */
  printed?: string;
  said?: string;
  exit?: number;
  /** A program that it starts and doesn't wait for. */
  starts?: string;
  /** The files it leaves in `.mental/model/`, each with its text. */
  model?: Record<string, string>;
  /** What the shell does at the end instead of leaving with `exit`. */
  ending?: string;
}

/**
 * Writes a `mentalc` that does what is given, as often as it is run. One that
 * waits ends once `finish` is called, or `folder` or what started it is gone.
 */
export async function standInMentalc(
  folder: string,
  { printed, said = "", exit = 0, starts, model = {}, ending = "" }: Built = {},
  waits = false,
) {
  const at = (name: string) => join(folder, name);
  await writeFile(at("printed"), printed ?? (await readFile(recording)));
  await writeFile(at("said"), said);
  const files = Object.entries({ "action.jsonl": "{}\n", ...model });
  const path = await standIn(
    at("mentalc"),
    [
      `printf '%s\\n' "$$|$PWD|$*|$PATH" >> '${at("runs")}'`,
      starts ? `'${starts}' &` : "",
      waits ? waitWhile(`! -e '${at("go")}'`, folder) : "",
      "mkdir -p .mental/model",
      ...files.map(
        ([name, text]) => `printf '${text}' > .mental/model/${name}`,
      ),
      `cat '${at("printed")}'`,
      `cat '${at("said")}' >&2`,
      ending,
      `exit ${exit}`,
    ].join("\n"),
  );
  return {
    path,
    finish: () => writeFile(at("go"), ""),
    /** Each run so far that has written its whole line. */
    runs: async () =>
      (await readFile(at("runs"), "utf8"))
        .split("\n")
        .slice(0, -1)
        .map((line) => {
          const [pid, cwd, args, programs] = line.split("|");
          return { pid: Number(pid), cwd, args, programs };
        }),
  };
}

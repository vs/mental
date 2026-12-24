import { readdir, realpath } from "node:fs/promises";
import { parse } from "smol-toml";
import { z } from "zod";
import { Failure, isMissing } from "../failure.ts";
import { readBytes } from "../files/read.ts";

/** Gives `undefined` for a missing file. Bytes that aren't UTF-8 become U+FFFD. */
export async function readText(path: string): Promise<string | undefined> {
  const read = await readBytes(path);
  if (read.kind === "deleted") return undefined;
  if (read.kind === "too-large") {
    throw new Failure({
      category: "validation",
      message: `${path} has ${read.bytes} bytes, more than the 20 MB the app reads. Make it smaller, or put back the file its tool writes.`,
    });
  }
  return new TextDecoder().decode(read.bytes);
}

/** A file in one of the formats that hold data, with what mends a broken one. */
interface DataFile<T> {
  path: string;
  parse: (text: string) => unknown;
  schema: z.ZodType<T>;
  fix: string;
}

export function readToml<T>(
  path: string,
  schema: z.ZodType<T>,
): Promise<T | undefined> {
  return readData({ path, parse, schema, fix: "Correct the file." });
}

export async function readData<T>(file: DataFile<T>): Promise<T | undefined> {
  const text = await readText(file.path);
  if (text === undefined) return undefined;
  const read = z
    .string()
    .transform((held, context): unknown => {
      try {
        return file.parse(held);
      } catch (error) {
        context.addIssue(String(error));
        return z.NEVER;
      }
    })
    .pipe(file.schema)
    .safeParse(text);
  if (read.success) return read.data;
  throw new Failure({
    category: "validation",
    message: `${file.path} can't be read:\n${z.prettifyError(read.error)}\n${file.fix}`,
  });
}

/** The names in a folder, in no order; none if it's missing. */
export async function namesIn(folder: string): Promise<string[]> {
  return (await unlessMissing(folder, readdir(folder))) ?? [];
}

/** The path without links, or `undefined` if it leads to nothing. */
export function canonicalPath(path: string): Promise<string | undefined> {
  return unlessMissing(path, realpath(path));
}

export async function unlessMissing<T>(
  path: string,
  work: Promise<T>,
): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw new Failure({
      category: "unavailable",
      message: `${path} can't be opened: ${error}. Make every folder and link on its way one you can open, then try again.`,
    });
  }
}

import { isUtf8 } from "node:buffer";
import { constants, type FileHandle, open } from "node:fs/promises";
import type { FileContent } from "../../host/contract.ts";
import { shownName } from "../../host/raw-name.ts";
import { onDisk } from "../disk-names.ts";
import { Failure, isMissing } from "../failure.ts";

const LARGEST_HIGHLIGHTED_BYTES = 2_000_000;
export const LARGEST_OPENED_BYTES = 20_000_000;

type FileBytes =
  | { kind: "bytes"; bytes: Uint8Array<ArrayBuffer> }
  | { kind: "not-a-file" }
  | Extract<FileContent, { kind: "too-large" | "deleted" }>;

export async function readSource(path: string): Promise<FileContent> {
  const read = await readBytes(path, LARGEST_OPENED_BYTES);
  if (read.kind === "not-a-file") {
    throw new Failure({
      category: "validation",
      message: `${shownName(path)} isn't a file, so it has no text to show. Open a file.`,
    });
  }
  if (read.kind !== "bytes") return read;
  const { bytes } = read;
  if (bytes.includes(0) || !isUtf8(bytes)) return { kind: "not-text" };
  return {
    kind: "text",
    text: new TextDecoder().decode(bytes),
    highlight: bytes.length <= LARGEST_HIGHLIGHTED_BYTES,
  };
}

export async function readBytes(
  path: string,
  largest: number,
): Promise<FileBytes> {
  let file: FileHandle | undefined;
  try {
    // Without O_NONBLOCK, opening a pipe waits until something writes to it.
    file = await open(onDisk(path), constants.O_RDONLY | constants.O_NONBLOCK);
    return await bytesOf(file, largest);
  } catch (error) {
    if (isMissing(error)) return { kind: "deleted" };
    throw new Failure({
      category: "unavailable",
      message: `${shownName(path)} can't be read: ${error}. Make it a file you can read, then open it again.`,
    });
  } finally {
    await file?.close();
  }
}

async function bytesOf(file: FileHandle, largest: number): Promise<FileBytes> {
  const found = await file.stat();
  if (!found.isFile()) return { kind: "not-a-file" };
  if (found.size > largest) return { kind: "too-large", bytes: found.size };
  return { kind: "bytes", bytes: await file.readFile() };
}

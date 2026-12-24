import { isUtf8 } from "node:buffer";
import { constants, type FileHandle, open } from "node:fs/promises";
import type { FileContent } from "../../host/contract.ts";
import { Failure, isMissing } from "../failure.ts";

const LARGEST_HIGHLIGHTED_BYTES = 2_000_000;
const LARGEST_OPENED_BYTES = 20_000_000;

type FileBytes =
  | { kind: "bytes"; bytes: Uint8Array }
  | Extract<FileContent, { kind: "too-large" | "deleted" }>;

export async function readSource(path: string): Promise<FileContent> {
  const read = await readBytes(path);
  if (read.kind !== "bytes") return read;
  const { bytes } = read;
  if (bytes.includes(0) || !isUtf8(bytes)) return { kind: "not-text" };
  return {
    kind: "text",
    text: new TextDecoder().decode(bytes),
    highlight: bytes.length <= LARGEST_HIGHLIGHTED_BYTES,
  };
}

export async function readBytes(path: string): Promise<FileBytes> {
  let file: FileHandle | undefined;
  try {
    // Without O_NONBLOCK, opening a pipe waits until something writes to it.
    file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
    return await bytesOf(file, path);
  } catch (error) {
    if (isMissing(error)) return { kind: "deleted" };
    if (error instanceof Failure) throw error;
    throw new Failure({
      category: "unavailable",
      message: `${path} can't be read: ${error}. Make it a file you can read, then open it again.`,
    });
  } finally {
    await file?.close();
  }
}

async function bytesOf(file: FileHandle, path: string): Promise<FileBytes> {
  const found = await file.stat();
  if (!found.isFile()) {
    throw new Failure({
      category: "validation",
      message: `${path} isn't a file, so it has no text to show. Open a file.`,
    });
  }
  if (found.size > LARGEST_OPENED_BYTES) {
    return { kind: "too-large", bytes: found.size };
  }
  return { kind: "bytes", bytes: await file.readFile() };
}

import type { ImageType, RepositoryImage } from "../../host/contract.ts";
import { shownName } from "../../host/raw-name.ts";
import { Failure } from "../failure.ts";
import { LARGEST_OPENED_BYTES, readBytes } from "./read.ts";

export async function readImage(path: string): Promise<RepositoryImage> {
  const read = await readBytes(path, LARGEST_OPENED_BYTES);
  switch (read.kind) {
    case "deleted":
      throw new Failure({
        category: "not-found",
        message: `There is no file ${shownName(path)}. Correct the image's address, or put the file there.`,
      });
    case "not-a-file":
      throw refusal(path, "is a folder or another thing that isn't a file");
    case "too-large":
      throw refusal(
        path,
        `has ${read.bytes.toLocaleString("en")} bytes, and an image can have up to ${LARGEST_OPENED_BYTES / 1_000_000} MB`,
      );
    case "bytes": {
      const type = imageType(read.bytes);
      if (type) return { type, bytes: read.bytes };
      throw refusal(path, "isn't an image in PNG, JPEG, GIF, WebP or SVG");
    }
  }
}

function refusal(path: string, why: string): Failure {
  return new Failure({
    category: "validation",
    message: `${shownName(path)} ${why}. Give the address of another image.`,
  });
}

/** By its first bytes, for a name can say anything. */
export function imageType(bytes: Uint8Array): ImageType | undefined {
  const start = latin1(bytes.subarray(0, 12));
  if (start.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(start)) return "image/gif";
  if (/^RIFF.{4}WEBP/s.test(start)) return "image/webp";
  return isSvg(latin1(bytes)) ? "image/svg+xml" : undefined;
}

/** A character for each byte. */
const latin1 = ({ buffer, byteOffset, length }: Uint8Array) =>
  Buffer.from(buffer, byteOffset, length).toString("latin1");

/** A declaration, a comment, a document type, or space before an element. */
const beforeRoot =
  /\s+|<\?.*?\?>|<!--.*?-->|<!DOCTYPE[^[>]*(?:\[.*?\]\s*)?>/isy;
const svgRoot = /<(?:[\w-]+:)?svg(?![\w:.-])/y;

/** Each part is matched alone, so that no text takes long to be told. */
function isSvg(text: string): boolean {
  let at = text.startsWith("\u00ef\u00bb\u00bf") ? 3 : 0;
  for (;;) {
    beforeRoot.lastIndex = at;
    if (!beforeRoot.test(text)) break;
    at = beforeRoot.lastIndex;
  }
  svgRoot.lastIndex = at;
  return svgRoot.test(text);
}

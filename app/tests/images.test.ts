import { chmod, mkdir, symlink, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as fc from "fast-check";
import { beforeEach, expect, test, vi } from "vitest";
import { imageType } from "../desktop/files/image.ts";
import { LARGEST_OPENED_BYTES } from "../desktop/files/read.ts";
import type { Fixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { makeWork, type Work } from "./support/work-folder.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const PNG = "\x89PNG\r\n\x1a\n";
const SVG = "<svg xmlns='http://www.w3.org/2000/svg'/>";
const bytesOf = (text: string) => Buffer.from(text, "latin1");

let fixture: Fixture;
let folder: string;
let opened: Work["opened"];

beforeEach(async () => {
  ({ fixture, folder, opened } = await makeWork());
});

async function readImage(path: string) {
  const { ask, repository } = await opened(folder);
  return ask("files.image", { repository, path });
}

test.each([
  ["PNG", PNG, "image/png"],
  ["JPEG", "\xff\xd8\xff\xe0", "image/jpeg"],
  ["GIF of 1987", "GIF87a", "image/gif"],
  ["GIF of 1989", "GIF89a", "image/gif"],
  ["WebP", "RIFF\x00\x01\x02\x03WEBPVP8 ", "image/webp"],
  ["SVG", SVG, "image/svg+xml"],
  ["SVG that ends at once", "<svg", "image/svg+xml"],
  ["SVG with a prefix", "<s:svg xmlns:s='x'/>", "image/svg+xml"],
  ["SVG after a byte order mark", `\xef\xbb\xbf \r\n${SVG}`, "image/svg+xml"],
  [
    "SVG after all that can precede it",
    `<?xml version="1.0"?>\n<!-- <b> -->\n<!DOCTYPE svg PUBLIC "a" "b" [ <!ENTITY c "d>"> ]>\n<!-- -->${SVG}`,
    "image/svg+xml",
  ],
  ["SVG after a plain doctype", `<!DOCTYPE svg>${SVG}`, "image/svg+xml"],
])("the first bytes tell a %s", (_, bytes, type) => {
  expect(imageType(bytesOf(bytes))).toBe(type);
});

test.each([
  ["nothing", ""],
  ["a cut PNG", PNG.slice(0, -1)],
  ["a cut JPEG", "\xff\xd8"],
  ["another GIF", "GIF88a"],
  ["a sound", "RIFF\x00\x01\x02\x03WAVEfmt "],
  ["a web page", `<!DOCTYPE html><html>${SVG}</html>`],
  ["text about SVG", `An ${SVG}`],
  ["an element with a longer name", "<svgs/>"],
  ["a comment without an end", `<!-- ${SVG}`],
  ["a bitmap", "BM\x00\x00"],
])("%s is no image that a page shows", (_, bytes) => {
  expect(imageType(bytesOf(bytes))).toBeUndefined();
});

test("bytes of any kind are told, whatever follows the first ones", async () => {
  const signatures = fc.constantFrom(PNG, "GIF89a", "\xff\xd8\xff", SVG);
  const text = fc.array(
    fc.constantFrom("<!--", "-->", "<?", "?>", "<!DOCTYPE", "[", "]", ">", " "),
  );
  await fc.assert(
    fc.property(fc.uint8Array(), (rest) => {
      expect([undefined, "image/jpeg"]).toContain(imageType(rest));
    }),
  );
  await fc.assert(
    fc.property(signatures, fc.uint8Array(), (signature, rest) => {
      const first = bytesOf(signature);
      expect(imageType(Buffer.concat([first, rest]))).toBe(imageType(first));
    }),
  );
  await fc.assert(
    fc.property(text, (parts) => {
      expect(imageType(bytesOf(parts.join("")))).toBeUndefined();
    }),
  );
});

test("text made to be slow to read is told at once", () => {
  const started = performance.now();
  for (const part of ["<!--", "<!-- -->", "<?", "<!DOCTYPE [", " ", "\n<"]) {
    expect(imageType(bytesOf(part.repeat(1_000_000)))).toBeUndefined();
  }
  expect(performance.now() - started).toBeLessThan(2_000);
});

test("an image of the repository is read, whatever its name says", async () => {
  await writeFile(join(folder, "logo.png"), SVG);
  expect(await readImage("logo.png")).toEqual({
    ok: true,
    value: { type: "image/svg+xml", bytes: bytesOf(SVG) },
  });
});

test.each([
  [LARGEST_OPENED_BYTES - 1, true],
  [LARGEST_OPENED_BYTES, true],
  [LARGEST_OPENED_BYTES + 1, false],
])("an image of %i bytes is read: %s", async (size, isRead) => {
  const path = join(folder, "large.gif");
  await writeFile(path, "GIF89a");
  await truncate(path, size);
  const reply = await readImage("large.gif");
  expect(reply).toMatchObject(
    isRead
      ? { ok: true, value: { bytes: { length: size } } }
      : {
          ok: false,
          error: {
            category: "validation",
            message: expect.stringMatching(/large\.gif.*20,000,001.*20 MB/),
          },
        },
  );
});

type Make = (path: string) => Promise<unknown>;
test.each<[string, Make, string, RegExp]>([
  ["a file that isn't there", async () => {}, "not-found", /no file .*it\.png/],
  ["a folder", (path) => mkdir(path), "validation", /it\.png is a folder/],
  [
    "text",
    (path) => writeFile(path, "<html>"),
    "validation",
    /it\.png isn't .*PNG, JPEG, GIF, WebP or SVG/,
  ],
  [
    "a file that can't be read",
    async (path) => {
      await writeFile(path, SVG);
      await chmod(path, 0);
    },
    "unavailable",
    /it\.png can't be read/,
  ],
  [
    "a symbolic link that leads out",
    async (path) => {
      await writeFile(join(fixture.root, "secret.svg"), SVG);
      await symlink(join(fixture.root, "secret.svg"), path);
    },
    "validation",
    /outside the workspace/,
  ],
])(
  "%s isn't read as an image, and why is said",
  async (_, make, category, message) => {
    await make(join(folder, "it.png"));
    expect(await readImage("it.png")).toEqual({
      ok: false,
      error: { category, message: expect.stringMatching(message) },
    });
  },
);

test.each(["../secret.svg", "/etc/hosts", "a/../../secret.svg"])(
  "no image is read from %s",
  async (path) => {
    await writeFile(join(fixture.root, "secret.svg"), SVG);
    expect(await readImage(path)).toMatchObject({
      ok: false,
      error: { message: expect.stringContaining("outside the workspace") },
    });
  },
);

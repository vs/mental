import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as fc from "fast-check";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { Failure } from "../desktop/failure.ts";
import { Settings } from "../desktop/settings.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { assertOnDisk } from "./support/on-disk.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;
let data: string;
let file: string;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  data = join(fixture.root, "data");
  file = join(data, "settings.json");
});

test("the program picked last is remembered", async () => {
  const settings = new Settings(data);
  expect(await settings.rustAnalyzer()).toBe(null);
  await settings.setRustAnalyzer("/bin/first");
  await settings.setRustAnalyzer("/bin/second");
  expect(await new Settings(data).rustAnalyzer()).toBe("/bin/second");
  expect(await readdir(data)).toEqual(["settings.json"]);
});

test.each([
  ["isn't JSON", "{"],
  ["has a newer format", '{"format":2,"rustAnalyzer":"/bin/ra"}'],
  ["names no full path", '{"format":1,"rustAnalyzer":"ra"}'],
  [
    "names a path with a zero character",
    '{"format":1,"rustAnalyzer":"/bin/\\u0000ra"}',
  ],
  [
    "holds more than the app knows",
    '{"format":1,"rustAnalyzer":"/bin/ra","more":1}',
  ],
])("a file that %s is reported by its path and stays", async (_, text) => {
  await mkdir(data);
  await writeFile(file, text);
  const settings = new Settings(data);
  const problem = `${file} can't be read, and it leaves the file as it is`;
  await expect(settings.rustAnalyzer()).rejects.toThrow(problem);
  await expect(settings.setRustAnalyzer("/bin/ra")).rejects.toThrow(problem);
  expect(await readFile(file, "utf8")).toBe(text);
});

test("a folder in the file's place is reported", async () => {
  await mkdir(file, { recursive: true });
  await expect(new Settings(data).rustAnalyzer()).rejects.toThrow("EISDIR");
});

test("a data folder that can't be written is reported by its path", async () => {
  await writeFile(data, "");
  const settings = new Settings(join(data, "below"));
  await expect(settings.rustAnalyzer()).rejects.toThrow("ENOTDIR");
  const parent = join(fixture.root, "sealed");
  await mkdir(parent, { mode: 0o500 });
  const below = join(parent, "data");
  await expect(new Settings(below).setRustAnalyzer("/bin/ra")).rejects.toThrow(
    `The app's data folder ${below}`,
  );
});

test("any JSON in the file gives a program or a failure with its path", async () => {
  await mkdir(data);
  await assertOnDisk(
    fc.asyncProperty(
      fc.oneof(
        fc.jsonValue(),
        fc.record({
          format: fc.oneof(fc.constant(1), fc.jsonValue()),
          rustAnalyzer: fc.oneof(
            fc.string().map((name) => `/${name}`),
            fc.jsonValue(),
          ),
        }),
      ),
      async (value) => {
        await writeFile(file, JSON.stringify(value));
        const read = await new Settings(data)
          .rustAnalyzer()
          .catch((error: unknown) => error);
        if (read instanceof Failure) expect(read.message).toContain(file);
        else expect(value).toEqual({ format: 1, rustAnalyzer: read });
      },
    ),
  );
});

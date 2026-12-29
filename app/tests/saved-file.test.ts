import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { isWriting } from "../desktop/files/atomic.ts";
import { SAVE_DELAY_MS, SavedFile } from "../desktop/saved-file.ts";
import type { HostError } from "../host/contract.ts";
import { REAL_SYSTEM_MS, SYSTEM_WAIT } from "./support/limits.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });
vi.mock("node:fs/promises", { spy: true });

let folder: string;
let path: string;
let told: (HostError | null)[];
const tell = vi.fn<(problem: HostError | null) => void>();
const said = vi.spyOn(console, "error");
let file: SavedFile<{ format: 1; at: number }>;

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "mental-saved-"));
  path = join(folder, "state.json");
  told = [];
  said.mockReset();
  tell.mockReset().mockImplementation((problem) => void told.push(problem));
  file = new SavedFile(
    {
      path,
      schema: z.strictObject({ format: z.literal(1), at: z.number() }),
      holds: "where it was",
      renew: "move it",
    },
    tell,
  );
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.mocked(writeFile).mockClear();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.mocked(writeFile).mockReset();
  vi.mocked(rename).mockReset();
  await rm(folder, { recursive: true });
});

const save = (at: number) => file.save({ format: 1, at });
const saved = async () =>
  JSON.parse(await readFile(path, "utf8").catch(() => "null"))?.at ?? null;
const writes = () => vi.mocked(writeFile).mock.calls.length;
const refuse = () =>
  Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });

/** Makes the next write last until the test ends it. */
function holdNextWrite() {
  const held = Promise.withResolvers<void>();
  vi.mocked(writeFile).mockImplementationOnce(async (...given) => {
    await held.promise;
    const disk = await vi.importActual<{ writeFile: typeof writeFile }>(
      "node:fs/promises",
    );
    return disk.writeFile(...given);
  });
  return held;
}

test("a value is saved within a second, and only the last of several", async () => {
  expect(await file.read()).toEqual({ ok: true, value: null });
  save(1);
  await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS - 1);
  save(2);
  expect(writes()).toBe(0);
  await vi.advanceTimersByTimeAsync(1);
  await file.flush();
  expect(await saved()).toBe(2);
  expect(writes()).toBe(1);
  expect(SAVE_DELAY_MS).toBeLessThan(1_000);
  expect(await file.read()).toEqual({ ok: true, value: { format: 1, at: 2 } });
  expect(await readFile(path, "utf8")).toBe(
    '{\n  "format": 1,\n  "at": 2\n}\n',
  );
});

test("a flush begins to write at once, and writes nothing without a change", async () => {
  await file.flush();
  expect(isWriting()).toBe(false);
  save(1);
  const flushed = file.flush();
  expect(isWriting()).toBe(true);
  await flushed;
  expect(await saved()).toBe(1);
  await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
  await file.flush();
  expect(writes()).toBe(1);
});

test("a change during a write is written after it, without a gap a quit could use", async () => {
  const held = holdNextWrite();
  save(1);
  void file.flush();
  save(2);
  void file.flush();
  save(3);
  const flushed = file.flush();
  await expect.poll(writes, { interval: 5, ...SYSTEM_WAIT }).toBe(1);
  const seen: boolean[] = [];
  vi.mocked(rename).mockImplementationOnce(async (...given) => {
    const disk = await vi.importActual<{ rename: typeof rename }>(
      "node:fs/promises",
    );
    await disk.rename(...given);
    setImmediate(() => seen.push(isWriting()));
  });
  held.resolve();
  await flushed;
  expect(seen).toEqual([true]);
  expect(await saved()).toBe(3);
  expect(writes()).toBe(2);
});

test("a write that fails is told once, and tried again at the next change", async () => {
  vi.mocked(writeFile).mockRejectedValueOnce(refuse());
  save(1);
  await file.flush();
  const problem = {
    category: "unavailable",
    message: expect.stringContaining(
      `The app's data folder ${folder} can't be written: Error: EACCES`,
    ),
  };
  expect(told).toEqual([problem]);
  expect(await saved()).toBe(null);

  vi.mocked(writeFile).mockRejectedValueOnce(refuse());
  save(2);
  await file.flush();
  expect(told).toEqual([problem]);

  save(3);
  await file.flush();
  expect(await saved()).toBe(3);
  expect(told).toEqual([problem, null]);

  vi.mocked(writeFile).mockRejectedValueOnce(refuse());
  save(4);
  await file.flush();
  expect(told).toEqual([problem, null, problem]);
  expect(said.mock.calls).toEqual([[problem.message], [problem.message]]);
});

test("a value that couldn't be written is tried again by the next flush", async () => {
  vi.mocked(writeFile).mockRejectedValueOnce(refuse());
  save(1);
  await file.flush();
  await file.flush();
  expect(await saved()).toBe(1);
});

test.each([
  ["waits", () => {}],
  ["is due", () => void file.flush()],
])(
  "a newer value that %s replaces one that couldn't be written",
  async (_, next) => {
    const held = holdNextWrite();
    save(1);
    const flushed = file.flush();
    await expect.poll(writes, { interval: 5, ...SYSTEM_WAIT }).toBe(1);
    save(2);
    next();
    held.reject(refuse());
    await flushed;
    await file.flush();
    await file.flush();
    expect(await saved()).toBe(2);
    expect(writes()).toBe(2);
  },
);

test("a folder that can't be written is told with what has the app write again", async () => {
  vi.mocked(writeFile).mockRejectedValueOnce(refuse());
  save(1);
  await file.flush();
  expect(told).toEqual([
    {
      category: "unavailable",
      message: `The app's data folder ${folder} can't be written: Error: EACCES: permission denied. Make it a folder you can read and write to, then move it.`,
    },
  ]);
});

test("a listener that throws stops no later write, and fails none", async () => {
  tell.mockImplementation(() => {
    throw new Error("the page is gone");
  });
  const held = holdNextWrite();
  save(1);
  const first = file.flush();
  save(2);
  const second = file.flush();
  held.resolve();
  await expect(first).rejects.toThrow("the page is gone");
  await expect(second).rejects.toThrow("the page is gone");
  expect(tell.mock.calls).toEqual([[null]]);
  expect(await saved()).toBe(1);

  await expect(file.flush()).rejects.toThrow("the page is gone");
  expect(await saved()).toBe(2);

  vi.mocked(writeFile).mockRejectedValueOnce(refuse());
  save(3);
  await expect(file.flush()).rejects.toThrow("the page is gone");
  tell.mockReset();
  await file.flush();
  expect(await saved()).toBe(3);
});

test("an error of the disk without a known fix is told as well", async () => {
  vi.mocked(writeFile).mockRejectedValueOnce(new Error("EIO: i/o error"));
  save(1);
  await file.flush();
  expect(told).toEqual([
    {
      category: "unavailable",
      message: `${path} can't be written: Error: EIO: i/o error. Move it, and the app tries again.`,
    },
  ]);
});

test("a folder in the file's place is told, and stays", async () => {
  await mkdir(path);
  const problem = {
    category: "unavailable",
    message: `${path} is a folder, and the app needs a file there to note where it was. Move that folder away, then move it.`,
  };
  expect(await file.read()).toEqual({ ok: false, error: problem });
  save(1);
  await file.flush();
  expect(told).toEqual([problem]);
  expect(await readdir(folder)).toEqual(["state.json"]);
});

test.each([
  ["no JSON", "{", "SyntaxError"],
  ["not UTF-8", Uint8Array.of(0x22, 0xff, 0x22), "TypeError"],
  ["empty", "", "SyntaxError"],
  ["of a newer format", '{"format":2,"at":1}', "expected 1"],
  ["of another kind", '{"format":1,"at":"x"}', "expected number"],
  ["with more in it", '{"format":1,"at":1,"more":1}', "more"],
])(
  "a file that is %s is told, kept, and replaced by the next save",
  async (_, text, reason) => {
    await writeFile(path, text);
    const reply = await file.read();
    expect(reply).toEqual({
      ok: false,
      error: {
        category: "validation",
        message: expect.stringContaining(reason),
      },
    });
    expect(reply).toMatchObject({
      error: {
        message: expect.stringMatching(
          /^The app can't tell where it was, since .*state\.json can't be read:\n.*\nMove it, and the app writes the file again\.$/s,
        ),
      },
    });
    expect(await readFile(path)).toEqual(Buffer.from(text));
    save(5);
    await file.flush();
    expect(await saved()).toBe(5);
    expect(told).toEqual([null]);
  },
);

test("a file the disk refuses to read is told", async () => {
  vi.mocked(readFile).mockRejectedValueOnce(refuse());
  expect(await file.read()).toEqual({
    ok: false,
    error: {
      category: "unavailable",
      message: expect.stringContaining("Error: EACCES: permission denied"),
    },
  });
});

test("any bytes in the file are a value or a problem, never a failure", async () => {
  const text = fc.oneof(
    fc.uint8Array(),
    fc.json().map((json) => new TextEncoder().encode(json)),
  );
  await fc.assert(
    fc.asyncProperty(text, async (bytes) => {
      vi.mocked(readFile).mockResolvedValueOnce(Buffer.from(bytes));
      const reply = await file.read();
      expect(reply.ok || reply.error.message.includes(path)).toBe(true);
    }),
  );
});

const never = async () => {
  await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS * 2);
  await file.flush();
};

test("a value that waits for its time is discarded", async () => {
  save(1);
  await file.discard();
  await never();
  expect(await saved()).toBeNull();
  save(2);
  await file.flush();
  expect(await saved()).toBe(2);
});

test("a discard waits for the write under way, and none follows it", async () => {
  const held = holdNextWrite();
  save(1);
  void file.flush();
  save(2);
  void file.flush();
  save(3);
  const discarded = vi.fn();
  const discard = file.discard().then(discarded);
  await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
  expect(discarded).not.toHaveBeenCalled();
  held.resolve();
  await discard;
  await never();
  expect(await saved()).toBe(1);
  expect(writes()).toBe(1);
});

test("a value whose write failed is discarded, before or meanwhile", async () => {
  vi.mocked(writeFile).mockRejectedValueOnce(refuse());
  save(1);
  await file.flush();
  await file.discard();
  await never();
  expect(writes()).toBe(1);

  vi.mocked(writeFile).mockRejectedValueOnce(refuse());
  save(2);
  void file.flush();
  await file.discard();
  await never();
  expect(writes()).toBe(2);
  expect(await saved()).toBeNull();
});

test("a listener that throws keeps no value from being discarded", async () => {
  tell.mockImplementationOnce(() => {
    throw new Error("no window");
  });
  save(1);
  const flushed = file.flush();
  const discarded = file.discard();
  await expect(flushed).rejects.toThrow("no window");
  await discarded;
});

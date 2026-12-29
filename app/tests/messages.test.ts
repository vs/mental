import { PassThrough } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import * as fc from "fast-check";
import { expect, test, vi } from "vitest";
import { z } from "zod";
import { asFailure, Failure } from "../desktop/failure.ts";
import { connect } from "../desktop/servers/connection.ts";
import {
  documentSymbols,
  hover,
  initialized,
  locations,
  readAnswer,
  serverStatus,
  workspaceSymbols,
} from "../desktop/servers/messages.ts";

const METHOD = "workspace/symbol";

const place = z.object({
  uri: z.string(),
  range: z.object({ line: z.int().min(0), character: z.int().min(0) }),
});

const at = { line: 1, character: 2 };
const range = { start: at, end: at };
const one = { uri: "file:///a.py", range };

test.each([
  ["nothing", null, []],
  ["one place", one, [one]],
  ["several", [one, one], [one, one]],
])("a declaration's answer can be %s", (_, answer, read) => {
  expect(readAnswer("ty", METHOD, locations, answer)).toEqual(read);
});

test("found symbols are a list, or none", () => {
  const read = (answer: unknown) =>
    readAnswer("ty", METHOD, workspaceSymbols, answer);
  const bare = { name: "fetch", kind: 6, location: one };
  const symbols = [bare, { ...bare, containerName: null }];
  expect(read(symbols)).toEqual(symbols);
  expect(read(null)).toEqual([]);
  expect(() => read([{ ...bare, location: { uri: "file:///a.py" } }])).toThrow(
    `ty answers ${METHOD} in a way`,
  );
});

test("found symbols are read whole or refused, whatever a server gives", async () => {
  const text = fc.string({ unit: "binary" });
  const number = fc.oneof(fc.nat(), fc.integer(), fc.double(), fc.string());
  const place = fc.record({ line: number, character: number });
  const symbol = fc.record(
    {
      name: fc.oneof(text, fc.anything()),
      kind: number,
      containerName: fc.option(text),
      location: fc.record({
        uri: text,
        range: fc.record({ start: place, end: place }),
      }),
    },
    { requiredKeys: ["location"] },
  );
  await fc.assert(
    fc.property(fc.oneof(fc.array(symbol), fc.anything()), (answer) => {
      try {
        const read = readAnswer("ty", METHOD, workspaceSymbols, answer);
        expect(read).toEqual(answer ?? []);
        for (const { name, kind } of read) {
          expect(typeof name).toBe("string");
          expect(Number.isInteger(kind)).toBe(true);
        }
      } catch (error) {
        expect(error).toBeInstanceOf(Failure);
      }
    }),
  );
});

test("symbols are a tree, or none", () => {
  const leaf = { name: "fetch", kind: 6, range, selectionRange: range };
  const tree = [{ ...leaf, name: "Client", children: [leaf] }];
  expect(readAnswer("ty", METHOD, documentSymbols, tree)).toEqual(tree);
  expect(readAnswer("ty", METHOD, documentSymbols, null)).toEqual([]);
  const broken = [{ ...tree[0], children: [{ name: "fetch" }] }];
  expect(() => readAnswer("ty", METHOD, documentSymbols, broken)).toThrow(
    `ty answers ${METHOD} in a way`,
  );
});

const python = { language: "python", value: "class Client" };

test.each([
  ["nothing", null, null],
  ["no text", { contents: { kind: "plaintext", value: " \n" } }, null],
  ["none of several", { contents: [] }, null],
  ["plain text", { contents: { kind: "plaintext", value: "a\n" } }, "a"],
  ["a string", { contents: "a" }, "a"],
  ["code", { contents: python }, "class Client"],
  [
    "several",
    { contents: [python, "", "A client."] },
    "class Client\n\nA client.",
  ],
])("what is said about a name can be %s", (_, answer, read) => {
  expect(readAnswer("ty", METHOD, hover, answer)).toBe(read);
});

const nearlyAt = fc.record({
  line: fc.integer({ min: -1 }),
  character: fc.oneof(fc.nat(), fc.float()),
});
const nearlyRange = fc.record({ start: nearlyAt, end: nearlyAt });

const nearly = fc.record({
  uri: fc.oneof(fc.string(), fc.jsonValue()),
  range: fc.oneof(
    fc.record({ line: fc.nat(), character: fc.oneof(fc.nat(), fc.float()) }),
    fc.jsonValue(),
  ),
});

test("any JSON as an answer gives a value or an error with the method", async () => {
  const answers = fc.oneof(
    fc.jsonValue(),
    fc.array(nearly),
    fc.array(
      fc.record(
        { name: fc.string(), selectionRange: nearlyRange },
        { requiredKeys: [] },
      ),
    ),
    fc.record({ uri: fc.string(), range: nearlyRange }),
    fc.record({ contents: fc.oneof(fc.string(), fc.jsonValue()) }),
    fc.record({ health: fc.constantFrom("ok", 1), quiescent: fc.boolean() }),
  );
  await fc.assert(
    fc.property(
      fc.constantFrom<z.ZodType>(
        locations,
        documentSymbols,
        hover,
        initialized,
        serverStatus,
      ),
      answers,
      (schema, answer) => {
        try {
          readAnswer("ty", METHOD, schema, answer);
          expect(schema.safeParse(answer).success).toBe(true);
        } catch (error) {
          expect(error).toBeInstanceOf(Failure);
          const { message } = asFailure(error);
          expect(message).toContain(`ty answers ${METHOD} in a way`);
          expect(message.length).toBeLessThan(500);
        }
      },
    ),
  );
});

test("a large answer is read in time that grows as it does", () => {
  const list = (length: number) =>
    Array.from({ length }, (_, line) => ({
      uri: "file:///a.py",
      range: { line, character: 0 },
    }));
  const longest = (answer: unknown) => {
    const started = performance.now();
    readAnswer("ty", METHOD, z.array(place), answer);
    return performance.now() - started;
  };
  longest(list(20_000));
  expect(longest(list(200_000))).toBeLessThan(2_000);
});

const frame = (body: string, length = Buffer.byteLength(body)) =>
  `Content-Length: ${length}\r\n\r\n${body}`;

/** Connects to a server whose bytes the test writes. */
function connected(largestBytes = 1_000) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const broken = vi.fn();
  stdin.resume();
  const connection = connect("ty", { stdin, stdout }, largestBytes, broken);
  const heard: unknown[] = [];
  const waiting: (() => void)[] = [];
  connection.onNotice("said", (params) => {
    heard.push(params);
    waiting.shift()?.();
  });
  return {
    connection,
    stdout,
    broken,
    heard,
    /** Settles with the next message the connection gives on. */
    next: () => new Promise<void>((resolve) => waiting.push(resolve)),
  };
}

const settled = () => pause(5);

test("messages are the same however their bytes arrive", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.array(fc.string({ unit: "grapheme" }), { minLength: 1, maxLength: 4 }),
      fc.array(fc.integer({ min: 1, max: 40 }), { minLength: 1 }),
      async (texts, sizes) => {
        const { connection, stdout, broken, heard, next } = connected();
        const all = Promise.all(texts.map(next));
        const bytes = Buffer.from(
          texts
            .map((text) =>
              frame(
                JSON.stringify({
                  jsonrpc: "2.0",
                  method: "said",
                  params: [text],
                }),
              ),
            )
            .join(""),
        );
        let at = 0;
        for (const size of sizes) {
          stdout.write(bytes.subarray(at, at + size));
          at += size;
        }
        stdout.write(bytes.subarray(at));
        await all;
        expect(heard).toEqual(texts);
        expect(broken).not.toHaveBeenCalled();
        connection.close();
      },
    ),
  );
});

test("any JSON as a message, or any bytes, throw nothing", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(
        fc.json().map((text) => frame(text)),
        fc
          .record(
            {
              jsonrpc: fc.constant("2.0"),
              id: fc.oneof(fc.nat(), fc.jsonValue()),
              method: fc.oneof(fc.constant("said"), fc.jsonValue()),
              result: fc.jsonValue(),
              error: fc.jsonValue(),
            },
            { requiredKeys: ["jsonrpc"] },
          )
          .map((message) => frame(JSON.stringify(message))),
        fc.string(),
      ),
      async (text) => {
        const { connection, stdout } = connected();
        stdout.write(text);
        await settled();
        connection.close();
      },
    ),
  );
});

test.each([
  [999, 0],
  [1_000, 0],
  [1_001, 1],
])(
  "of messages up to 1000 bytes, one of %i breaks %i",
  async (bytes, times) => {
    const { stdout, broken, heard } = connected();
    const empty = JSON.stringify({
      jsonrpc: "2.0",
      method: "said",
      params: [""],
    });
    const text = "x".repeat(bytes - empty.length);
    stdout.write(frame(empty.replace('""', `"${text}"`)));
    await vi.waitFor(() =>
      expect(heard.length + broken.mock.calls.length).toBe(1),
    );
    expect(broken).toHaveBeenCalledTimes(times);
  },
);

test.each([
  [999, 0],
  [1_000, 0],
  [1_001, 1],
])("a header of %i bytes breaks %i", async (bytes, times) => {
  const { stdout, broken } = connected();
  stdout.write("x".repeat(bytes));
  await settled();
  expect(broken).toHaveBeenCalledTimes(times);
});

import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { PassThrough, Writable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { z } from "zod";
import { Failure } from "../desktop/failure.ts";
import { connect } from "../desktop/servers/connection.ts";
import { lackOf } from "../desktop/servers/failures.ts";
import { type Launched, launchTy } from "../desktop/servers/launch.ts";
import type { Question } from "../desktop/servers/messages.ts";
import { ServerPool } from "../desktop/servers/pool.ts";
import type { LinkedRepository } from "../desktop/trust.ts";
import type { Payload, ServerState } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import {
  answerOf,
  linkedAt,
  type ServerPlan,
  standInServer,
} from "./support/servers.ts";
import { expectEnded } from "./support/stand-in.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
});

const FIND = "workspace/symbol";

/** On a busy machine a stand-in takes seconds to start and to answer. */
const eventually = <T>(check: () => T) =>
  vi.waitFor(check, { timeout: 20_000 });

const find = (limitMs = 20_000, query = "Client"): Question<unknown> => ({
  method: FIND,
  params: { query },
  answer: z.unknown(),
  limitMs,
});

const repository = (trusted = false) => linkedAt(fixture.shared, trusted);

const endsTwice: ServerPlan[] = [
  { exitsAtStart: true },
  { exitsAtStart: true },
];
const works: ServerPlan = { answers: { [FIND]: ["found"] } };
const refused = { category: "unavailable", message: "no server" } as const;
const found = { ok: true, value: ["found"] };
const fails = (message: string) => ({
  ok: false,
  error: { category: "unavailable", message: expect.stringContaining(message) },
});

interface Options {
  limits?: ConstructorParameters<typeof ServerPool>[2];
  /** Changes the start of the stand-in, for both languages. */
  launch?: (
    usual: () => Promise<Launched>,
    signal: AbortSignal,
    linked: LinkedRepository,
  ) => Promise<Launched>;
}

/** A pool whose servers follow the plans, and every list it told. */
async function poolOf(
  plans: ServerPlan[],
  { limits = {}, launch = (usual) => usual() }: Options = {},
) {
  const server = await standInServer(join(fixture.root, "server"), plans);
  const told: Payload<"servers.changed">[] = [];
  const start = (linked: LinkedRepository, signal: AbortSignal) =>
    launch(
      () =>
        launchTy(server.program, join(fixture.root, "caches"), linked, signal),
      signal,
      linked,
    );
  const pool = new ServerPool(
    { python: start, rust: start },
    (statuses) => told.push(statuses),
    limits,
  );
  onTestFinished(() => pool.stopAll());
  const states = () => told.map((statuses) => statuses[0]?.state);
  return {
    pool,
    server,
    told,
    states,
    problem: () => told.at(-1)?.[0]?.problem,
    until: (state: ServerState) =>
      eventually(() => expect(states().at(-1)).toBe(state)),
    untilReceived: (count: number) =>
      eventually(async () =>
        expect(await server.received()).toHaveLength(count),
      ),
  };
}

const loads = async (usual: () => Promise<Launched>) => ({
  ...(await usual()),
  loads: true,
});

describe("a server that ends by itself", () => {
  test("starts again once, and answers every question that waited", async () => {
    const { pool, server, states } = await poolOf([{ exitsOn: FIND }, works]);
    const ask = () => answerOf(pool, repository(), "python", find());
    expect(await Promise.all([ask(), ask()])).toEqual([found, found]);
    expect(await server.starts()).toHaveLength(2);
    expect(states()).toEqual(["loading", "ready", "loading", "ready"]);
  });

  test("starts again once if it ends as it starts, then fails", async () => {
    const { pool, server, problem } = await poolOf([
      { exitsAtStart: true, stderr: "No room.\n" },
    ]);
    const ask = () => answerOf(pool, repository(), "python", find());
    const ended = fails("ty ended by itself (exit code 4)");
    expect(await Promise.all([ask(), ask()])).toEqual([ended, ended]);
    expect(await ask()).toEqual(ended);
    expect(await server.starts()).toHaveLength(2);
    expect(problem()).toEqual({
      message: expect.stringContaining("exit code 4"),
      command: null,
      asksProgram: false,
      said: { by: "ty", text: "No room." },
    });
  });

  test("says which signal ended it", async () => {
    const { pool, server, until, problem } = await poolOf([works]);
    await answerOf(pool, repository(), "python", find());
    for (const starts of [1, 2]) {
      const pid = await eventually(async () => {
        const pids = await server.starts();
        expect(pids).toHaveLength(starts);
        return pids.at(-1) as number;
      });
      process.kill(pid, "SIGKILL");
    }
    await until("failed");
    expect(problem()?.message).toContain("(SIGKILL)");
  });

  test("starts again each time that the last end is long ago", async () => {
    const idleMs = 1_500;
    const { pool, server } = await poolOf([works], { limits: { idleMs } });
    pool.keep([{ repository: repository().id, language: "python" }]);
    await answerOf(pool, repository(), "python", find());
    for (const starts of [1, 2]) {
      const pids = await server.starts();
      expect(pids).toHaveLength(starts);
      process.kill(pids.at(-1) as number);
      await expectEnded(pids.at(-1) as number);
      await pause(idleMs);
      expect(await answerOf(pool, repository(), "python", find())).toEqual(
        found,
      );
    }
    expect(await server.starts()).toHaveLength(3);
  });
});

describe("a restart", () => {
  test("pressed twice starts one server, and counts from none again", async () => {
    const exits = { exitsOn: FIND };
    const { pool, server, states } = await poolOf([exits, exits, exits, works]);
    expect(await answerOf(pool, repository(), "python", find())).toMatchObject({
      ok: false,
    });
    const restart = () => pool.restart(repository(), "python");
    await Promise.all([restart(), restart()]);
    expect(await server.starts()).toHaveLength(3);
    expect(states().at(-1)).toBe("ready");
    expect(await answerOf(pool, repository(), "python", find())).toEqual(found);
  });

  test("replaces a server that runs, and what waited asks the new one", async () => {
    const { pool, server, untilReceived } = await poolOf([
      { neverAnswers: FIND },
      works,
    ]);
    await pool.restart(repository(), "python");
    const asked = answerOf(pool, repository(), "python", find());
    await untilReceived(3);
    await pool.restart(repository(), "python");
    expect(await asked).toEqual(found);
    const [first] = await server.starts();
    await expectEnded(first as number);
  });

  test("that fails is told as a problem", async () => {
    const { pool, until } = await poolOf([{ exitsAtStart: true }]);
    await pool.restart(repository(), "python");
    await until("failed");
  });

  test("of those that failed leaves the others alone", async () => {
    const { pool, states, until } = await poolOf([...endsTwice, works]);
    await answerOf(pool, repository(), "python", find());
    pool.restartFailed("rust");
    expect(states().at(-1)).toBe("failed");
    pool.restartFailed("python");
    expect(states().at(-1)).toBe("loading");
    await until("ready");
    pool.restartFailed("python");
    expect(states().at(-1)).toBe("ready");
  });
});

test("a restart of a server that is starting waits for that one", async () => {
  const lateUntil = join(fixture.root, "go");
  const { pool, server, states, untilReceived } = await poolOf([
    { answersLate: "initialize", lateUntil },
    { exitsAtStart: true },
  ]);
  const first = pool.restart(repository(), "python");
  await untilReceived(1);
  const second = pool.restart(repository(), "python");
  await writeFile(lateUntil, "");
  await second;
  expect(states()).toEqual(["loading", "ready"]);
  await first;
  expect(await server.starts()).toHaveLength(1);
});

describe("time", () => {
  test("a server that isn't ready in time fails, and isn't tried again", async () => {
    const { pool, server, states } = await poolOf(
      [{ neverAnswers: "initialize" }],
      { limits: { readyMs: 1_000 } },
    );
    expect(await answerOf(pool, repository(), "python", find())).toEqual(
      fails("ty wasn't ready within 1 s"),
    );
    expect(states()).toEqual(["loading", "failed"]);
    await eventually(async () => expectEnded(...(await server.starts())));
  });

  test("a question without an answer is canceled, and its late answer dropped", async () => {
    const slow = { answersLate: FIND, lateMs: 600, answers: { b: "b" } };
    const { pool, server } = await poolOf([slow]);
    await pool.restart(repository(), "python");
    expect(await answerOf(pool, repository(), "python", find(300))).toEqual(
      fails(`ty didn't answer ${FIND} within 0.3 s`),
    );
    await pause(500);
    const b = { ...find(), method: "b" };
    expect(await answerOf(pool, repository(), "python", b)).toEqual({
      ok: true,
      value: "b",
    });
    const messages = await server.received();
    const asked = messages.find(({ method }) => method === FIND);
    expect(messages).toContainEqual(
      expect.objectContaining({
        method: "$/cancelRequest",
        params: { id: asked?.id },
      }),
    );
    expect(await server.starts()).toHaveLength(1);
  });

  test("a question while it loads waits, and is asked once it's ready", async () => {
    const status = (quiescent: boolean) => ({ health: "ok", quiescent });
    const plan = { loadsForMs: 500, statuses: [status(false), status(true)] };
    const { pool, states } = await poolOf([{ ...works, ...plan }], {
      launch: loads,
    });
    const asked = answerOf(pool, repository(), "python", find());
    await vi.waitFor(() => expect(states()).toEqual(["loading"]));
    expect(await asked).toEqual(found);
    expect(states()).toEqual(["loading", "ready"]);
  });
});

const stopped = new Error("stopped");

test("a talk that nobody waits for any longer cancels its question, and the server answers the next", async () => {
  const plan = { neverAnswers: FIND, answers: { b: "b" } };
  const { pool, server } = await poolOf([plan]);
  const asks = new AbortController();
  const talk = pool.converse(
    repository(),
    "python",
    ({ ask }) => ask(find()),
    asks.signal,
  );
  const asked = await eventually(async () => {
    const messages = await server.received();
    return messages.find(({ method }) => method === FIND) ?? Promise.reject();
  });
  asks.abort(stopped);
  await expect(talk).rejects.toBe(stopped);
  await eventually(async () =>
    expect(await server.received()).toContainEqual(
      expect.objectContaining({
        method: "$/cancelRequest",
        params: { id: asked.id },
      }),
    ),
  );
  const b = { ...find(), method: "b" };
  expect(await answerOf(pool, repository(), "python", b)).toEqual({
    ok: true,
    value: "b",
  });
  expect(await server.starts()).toHaveLength(1);
});

test("a talk that nobody waits for any longer ends while its server is still loading, and asks nothing", async () => {
  const { pool, server, until } = await poolOf([works], {
    launch: async (usual) => ({ ...(await usual()), loads: true }),
  });
  const asks = new AbortController();
  const talk = vi.fn(async () => {});
  const waits = pool.converse(repository(), "python", talk, asks.signal);
  await until("loading");
  asks.abort(stopped);
  await expect(waits).rejects.toBe(stopped);
  expect(talk).not.toHaveBeenCalled();
  expect(await server.received()).not.toContainEqual(
    expect.objectContaining({ method: FIND }),
  );
});

test("a talk that nobody waits for any longer starts no server if it was over before", async () => {
  const { pool, states } = await poolOf([works]);
  const talk = async () => {};
  await expect(
    pool.converse(repository(), "python", talk, AbortSignal.abort(stopped)),
  ).rejects.toBe(stopped);
  expect(states()).toEqual([]);
});
describe("the servers that nobody needs", () => {
  const at = (id: string) => ({ ...repository(true), id });
  const running = (told: Payload<"servers.changed">[]) =>
    (told.at(-1) ?? [])
      .filter(({ state }) => state !== "stopped")
      .map((each) => each.repository);
  const limits = { mostRunning: { python: 2, rust: 1 } };

  test("end when others start: the one unneeded longest first", async () => {
    const { pool, told } = await poolOf([works], { limits });
    const ask = (id: string) => answerOf(pool, at(id), "python", find());
    await ask("a");
    await ask("b");
    expect(running(told)).toEqual(["a", "b"]);
    await ask("a");
    await ask("c");
    expect(running(told)).toEqual(["a", "c"]);
  });

  test("don't count for another language, or while they are kept or asked", async () => {
    const plan = { answersLate: FIND, lateMs: 1_500, answers: { b: "b" } };
    const { pool, told } = await poolOf([plan], { limits });
    const b = { ...find(), method: "b" };
    pool.keep([{ repository: "kept", language: "python" }]);
    await answerOf(pool, at("kept"), "python", b);
    await answerOf(pool, at("rust"), "rust", b);
    const asked = answerOf(pool, at("asked"), "python", find());
    await answerOf(pool, at("new"), "python", b);
    expect(running(told)).toEqual(["kept", "rust", "asked", "new"]);
    await asked;
    await answerOf(pool, at("next"), "python", b);
    expect(running(told)).toEqual(["kept", "rust", "next"]);
  });
});

describe("those there is room to ask", () => {
  const at = (id: string) => ({ ...repository(true), id });
  const roomIn = (pool: ServerPool) =>
    pool.withRoom("python", ["a", "b", "c", "d"].map(at)).map(({ id }) => id);

  test("are the ones that run, and as many more as may", async () => {
    const limits = { mostRunning: { python: 2, rust: 1 } };
    const { pool } = await poolOf([works], { limits });
    expect(roomIn(pool)).toEqual(["a", "b"]);
    await answerOf(pool, at("d"), "python", find());
    await answerOf(pool, at("rust"), "rust", find());
    expect(roomIn(pool)).toEqual(["d", "a"]);
    await answerOf(pool, at("c"), "python", find());
    expect(roomIn(pool)).toEqual(["c", "d"]);
    pool.keep([
      { repository: "kept", language: "python" },
      { repository: "c", language: "python" },
      { repository: "d", language: "python" },
    ]);
    await answerOf(pool, at("kept"), "python", find());
    expect(roomIn(pool)).toEqual(["c", "d"]);
  });

  test("are a ready one, one that starts, one that failed, then others", async () => {
    const limits = { mostRunning: { python: 3, rust: 1 } };
    const starting = Promise.withResolvers<never>();
    const { pool } = await poolOf([works], {
      limits,
      launch: async (usual, _, { id }) => {
        if (id === "a") throw new Failure(refused);
        return id === "b" ? starting.promise : usual();
      },
    });
    await answerOf(pool, at("a"), "python", find());
    const waits = answerOf(pool, at("b"), "python", find());
    await answerOf(pool, at("d"), "python", find());
    expect(roomIn(pool)).toEqual(["d", "b", "a", "c"]);
    starting.reject(new Failure(refused));
    await waits;
  });
});

describe("an idle server", () => {
  test("stops, and a new question starts another", async () => {
    const { pool, server, until } = await poolOf([works], {
      limits: { idleMs: 300 },
    });
    await answerOf(pool, repository(), "python", find());
    await until("stopped");
    await expectEnded(...(await server.starts()));
    expect(await answerOf(pool, repository(), "python", find())).toEqual(found);
    expect(await server.starts()).toHaveLength(2);
  });

  test.each([
    ["", () => {}],
    [" when no server is kept", (pool: ServerPool) => pool.keep([])],
  ])(
    "a question that takes longer than the idle time is answered%s",
    async (_, meanwhile) => {
      const { pool, server } = await poolOf(
        [{ ...works, answersLate: FIND, lateMs: 900 }],
        { limits: { idleMs: 200 } },
      );
      await pool.restart(repository(), "python");
      const answered = answerOf(pool, repository(), "python", find());
      meanwhile(pool);
      expect(await answered).toEqual(found);
      expect(await server.starts()).toHaveLength(1);
    },
  );

  test("runs on while it is kept, until it is kept no more", async () => {
    const { pool, server, states, until } = await poolOf([works], {
      limits: { idleMs: 200 },
    });
    pool.keep([{ repository: repository().id, language: "python" }]);
    pool.startKept(repository(), "rust");
    expect(states().at(-1)).toBe(undefined);
    pool.startKept(repository(), "python");
    pool.startKept(repository(), "python");
    await until("ready");
    await pause(800);
    expect(states().at(-1)).toBe("ready");
    pool.keep([]);
    await until("stopped");
    expect(await server.starts()).toHaveLength(1);
  });
});

test("an idle server stops though the page tells again and again which are kept", async () => {
  const { pool, states } = await poolOf([works], { limits: { idleMs: 500 } });
  await answerOf(pool, repository(), "python", find());
  const isStopped = () => {
    pool.keep([]);
    return states().at(-1);
  };
  await expect
    .poll(isStopped, { interval: 100, timeout: 5_000 })
    .toBe("stopped");
});

test("a server nobody keeps ends a whole idle time after its last question", async () => {
  const idleMs = 1_500;
  const { pool, states, until } = await poolOf([works], {
    limits: { idleMs },
  });
  await answerOf(pool, repository(), "python", find());
  await pause(0.7 * idleMs);
  await answerOf(pool, repository(), "python", find());
  await pause(0.7 * idleMs);
  expect(states().at(-1)).toBe("ready");
  await until("stopped");
});

describe("a server that failed", () => {
  test("isn't started by a file that is open, and stays failed", async () => {
    const { pool, server, states } = await poolOf(endsTwice);
    await answerOf(pool, repository(), "python", find());
    pool.keep([{ repository: repository().id, language: "python" }]);
    pool.startKept(repository(), "python");
    expect(states().at(-1)).toBe("failed");
    expect(await server.starts()).toHaveLength(2);
  });

  test("stops when idle also after a restart that nobody waits for", async () => {
    const idleMs = 300;
    const refuses = { errors: { initialize: "No." } };
    const { pool, states, until } = await poolOf([refuses, works], {
      limits: { idleMs },
    });
    await answerOf(pool, repository(), "python", find());
    expect(states().at(-1)).toBe("failed");
    // The time that began with the failure is over, so it can't end the next.
    await pause(2 * idleMs);
    pool.restartFailed("python");
    expect(states().at(-1)).toBe("loading");
    await until("stopped");
  });
});

test("a window that opens later is told how the servers are", async () => {
  const { pool, told } = await poolOf([works]);
  await pool.restart(repository(), "python");
  const before = told.length;
  pool.keep([]);
  expect(told.slice(before)).toMatchObject([[{ state: "ready" }]]);
});

describe("what a server says", () => {
  test.each([
    ["a message that isn't JSON", "Content-Length: 1\r\n\r\n{"],
    ["a message without a length", "Content-Type: x\r\n\r\n{}"],
    ["something that isn't a message", "x".repeat(1_001)],
    ["a message of 10001 bytes", "Content-Length: 10001\r\n\r\n"],
  ])("%s ends it", async (what, raw) => {
    const { pool, server } = await poolOf([{ writesRawOn: FIND, raw }], {
      limits: { largestBytes: 10_000 },
    });
    expect(await answerOf(pool, repository(), "python", find())).toEqual(
      fails(`ty sent ${what}, so the app ended it`),
    );
    await expectEnded(...(await server.starts()));
  });

  test("asks of the app are refused, and the server goes on", async () => {
    const asks = [
      "workspace/configuration",
      "client/registerCapability",
      "window/workDoneProgress/create",
    ];
    const { pool, server } = await poolOf([{ ...works, asks }]);
    expect(await answerOf(pool, repository(), "python", find())).toEqual(found);
    await eventually(async () => {
      const refused = { error: { code: -32601 } };
      expect(
        (await server.received()).filter(({ method }) => !method),
      ).toMatchObject([refused, refused, refused]);
    });
  });
});

describe("a server's last words", () => {
  test("more on stderr than the app keeps doesn't hold it up", async () => {
    const lines = "0123456789 and more\n".repeat(50_000);
    const { pool, problem } = await poolOf([
      { stderr: lines, exitsOn: "a", ...works },
    ]);
    expect(await answerOf(pool, repository(), "python", find())).toEqual(found);
    await answerOf(pool, repository(), "python", { ...find(), method: "a" });
    const said = problem()?.said?.text.split("\n") ?? [];
    expect(said).toHaveLength(20);
    // The stand-in's end can cut the last one.
    expect(new Set(said.slice(0, -1))).toEqual(
      new Set(["0123456789 and more"]),
    );
  });

  test("the last of its lines are shown", async () => {
    const numbered = Array.from({ length: 21 }, (_, at) => `line ${at}`);
    const { pool, problem } = await poolOf([
      { stderr: numbered.join("\n"), exitsAtStart: true },
    ]);
    await answerOf(pool, repository(), "python", find());
    expect(problem()?.said?.text.split("\n")).toEqual(numbered.slice(1));
  });

  test("only whole lines of its last words are shown", async () => {
    const stderr = `https://user:secret${"x".repeat(1_900)}\nThe end.`;
    const { pool, problem } = await poolOf([{ stderr, exitsAtStart: true }]);
    await answerOf(pool, repository(), "python", find());
    expect(problem()?.said?.text).toBe("The end.");
  });

  test.each([
    [1_899, true],
    [1_900, true],
    [1_901, false],
  ])("one line of %i characters is shown: %s", async (length, isShown) => {
    const text = "x".repeat(length);
    const plan = { stderr: text, exitsAtStart: true };
    const { pool, problem } = await poolOf([plan]);
    await answerOf(pool, repository(), "python", find());
    expect(problem()?.said).toEqual(isShown ? { by: "ty", text } : null);
  });
});

test("a server that has closed its input is said to read no more", async () => {
  const stdin = new Writable({
    write: (_chunk, _encoding, done) => done(new Error("write EPIPE")),
  });
  const onBroken = vi.fn();
  const streams = { stdin, stdout: new PassThrough() };
  const { ask } = connect("ty", streams, 1_000, onBroken);
  const { signal } = new AbortController();
  await expect(ask(FIND, {}, 50, signal)).rejects.toThrow("didn't answer");
  expect(onBroken.mock.calls).toEqual([["no longer reads what it's sent"]]);
});

describe("a server that", () => {
  test.each(["pause" as const, "close" as const])(
    "a server that reads no more is replaced: %s",
    async (deafens) => {
      const { pool, server } = await poolOf([{ deafens }, works]);
      await pool.restart(repository(), "python");
      const large = find(700, "x".repeat(2_000_000));
      expect(await answerOf(pool, repository(), "python", large)).toEqual(
        found,
      );
      expect(await server.starts()).toHaveLength(2);
    },
  );

  test("answers with an error fails that question only", async () => {
    const { pool, server } = await poolOf([
      { errors: { a: "It is unsure." }, ...works },
    ]);
    const a = { ...find(), method: "a" };
    expect(await answerOf(pool, repository(), "python", a)).toEqual(
      fails("ty can't answer a: It is unsure."),
    );
    expect(await answerOf(pool, repository(), "python", find())).toEqual(found);
    expect(await server.starts()).toHaveLength(1);
  });

  test("answers in another shape is named with the method", async () => {
    const { pool } = await poolOf([works]);
    const question = { ...find(), answer: z.array(z.number()) };
    expect(await answerOf(pool, repository(), "python", question)).toEqual(
      fails(`ty answers ${FIND} in a way the app can't read, at 0: `),
    );
  });

  test.each([
    ["it can't load", { message: "No core." }, "can't load", "No core."],
    ["it can't load, but not why", {}, "can't load", "it doesn't say why"],
    ["nonsense", { quiescent: 1 }, "serverStatus", "at quiescent"],
  ])("says %s as it loads fails", async (_, status, ...texts) => {
    const statuses = [{ health: "error", quiescent: true, ...status }];
    const { pool, problem } = await poolOf([{ statuses }], { launch: loads });
    await pool.restart(repository(), "python");
    for (const text of texts) expect(problem()?.message).toContain(text);
  });

  test("counts columns in another way fails", async () => {
    const initialize = { capabilities: { positionEncoding: "utf-8" } };
    const { pool, problem } = await poolOf([{ answers: { initialize } }]);
    await pool.restart(repository(), "python");
    expect(problem()?.message).toContain("at capabilities.positionEncoding");
  });
});

const SYSROOT =
  "Failed to read Cargo metadata with dependencies for sysroot of";
const OLD = "Workspace `/a` is using an outdated toolchain version `1.93.0`";

const LACKS = `${SYSROOT} \`/a\`: --offline was specified`;

const warning = (message: string | null) => ({
  health: "warning",
  quiescent: true,
  message,
});

/** What rust-analyzer says of itself, as it goes over the wire. */
function framed(params: object): string {
  const method = "experimental/serverStatus";
  const body = JSON.stringify({ jsonrpc: "2.0", method, params });
  return `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`;
}

/** A server that is ready, with a warning. */
const readyWith = async (message: string | null) => {
  const statuses = [warning(message)];
  const app = await poolOf([{ ...works, statuses }], { launch: loads });
  await app.pool.restart(repository(), "python");
  await app.until("ready");
  return app;
};

describe("a server that is ready but can't load Rust's standard library", () => {
  test.each([
    "no matching package named `hashbrown` found\nAs a reminder, you're using offline mode (--offline)",
    "no matching package named `hashbrown` found\nnote: offline mode (via `--offline`) can fail",
    "failed to download `cc v1.2.0`\n\nCaused by:\n  attempting to make an HTTP request, but --offline was specified",
  ])("names what downloads its crates, and answers: %s", async (why) => {
    const message = `${OLD}.\n\n${SYSROOT} \`/a/Cargo.toml\`: \`cargo metadata\` exited with an error: ${why}`;
    const { pool, problem } = await readyWith(message);
    expect(problem()).toEqual({
      message: expect.stringContaining(`${fixture.shared}, then restart`),
      command:
        'RUSTC_BOOTSTRAP=1 cargo fetch --locked --manifest-path "$(rustc --print sysroot)/lib/rustlib/src/rust/library/Cargo.toml"',
      asksProgram: false,
      said: null,
    });
    expect(await answerOf(pool, repository(), "python", find())).toEqual(found);
  });

  test("says so until it is started again and can", async () => {
    const { pool, told } = await poolOf(
      [{ statuses: [warning(LACKS)] }, { statuses: [warning(null)] }],
      { launch: loads },
    );
    await pool.restart(repository(), "python");
    await pool.restart(repository(), "python");
    const states = told.map(([seat]) => [seat?.state, seat?.problem !== null]);
    expect(states).toEqual([
      ["loading", false],
      ["loading", false],
      ["ready", true],
      ["stopped", false],
      ["loading", false],
      ["ready", false],
    ]);
  });
});

describe("what a server that is ready lacks", () => {
  test.each([
    ["lacks them", null, LACKS],
    ["no longer does", LACKS, null],
  ])("tells the page when it %s", async (_, first, then) => {
    const { pool, told } = await poolOf(
      [
        {
          ...works,
          statuses: [warning(first)],
          writesRawOn: FIND,
          raw: framed(warning(then)).repeat(2),
        },
      ],
      { launch: loads },
    );
    await pool.restart(repository(), "python");
    const before = told.length;
    expect(told.at(-1)).toMatchObject([{ state: "ready" }]);
    expect(!!told.at(-1)?.[0]?.problem).toBe(first !== null);
    await answerOf(pool, repository(), "python", find());
    expect(told).toHaveLength(before + 1);
    expect(told.at(-1)).toMatchObject([{ state: "ready" }]);
    expect(!!told.at(-1)?.[0]?.problem).toBe(then !== null);
  });

  test("says so only once it is ready", async () => {
    const { pool, told } = await poolOf(
      [
        {
          writesRawOn: "initialize",
          raw: framed(warning(LACKS)),
          answersLate: "initialize",
          lateMs: 200,
        },
      ],
      { launch: loads },
    );
    await pool.restart(repository(), "python");
    const states = told.map(([seat]) => [seat?.state, !!seat?.problem]);
    expect(states).toEqual([
      ["loading", false],
      ["loading", false],
      ["ready", true],
    ]);
  });
});

describe("a warning about Rust's standard library", () => {
  test.each([
    [99_999, true],
    [100_000, true],
    [100_001, false],
  ])("is known from a warning of %i characters: %s", (length, isKnown) => {
    const before = `${"x".repeat(length - LACKS.length - 2)}\n\n`;
    expect(lackOf("/a", before + LACKS) !== null).toBe(isKnown);
  });

  test("is known at once from a long warning", async () => {
    const long = `${SYSROOT} `.repeat(480_000 / SYSROOT.length);
    const start = performance.now();
    expect(lackOf("/a", long)).toBeNull();
    expect(performance.now() - start).toBeLessThan(500);
  });

  test.each([
    ["no message", null],
    [
      "the offline mode of another warning",
      `${SYSROOT} \`/a\`: permission denied\n\nFailed to load \`/b\`: --offline was specified`,
    ],
    ["another warning", OLD],
    ["another cause", `${SYSROOT} \`/a\`: failed to parse manifest`],
    [
      "a missing lockfile",
      `${SYSROOT} \`/a\`: cannot create the lock file; remove --locked and use --offline instead.`,
    ],
    [
      "crates of its own",
      "Failed to read Cargo metadata: --offline was specified",
    ],
  ])("names nothing for %s", async (_, message) => {
    const { problem } = await readyWith(message);
    expect(problem()).toBeNull();
  });
});

test.each([499, 500, 501])(
  "a server's message of %i characters is quoted up to 500",
  async (length) => {
    const text = "x".repeat(length);
    const quoted = `: ${"x".repeat(Math.min(length, 500))}. `;
    const asked = await poolOf([{ errors: { a: text }, ...works }]);
    const a = { ...find(), method: "a" };
    expect(await answerOf(asked.pool, repository(), "python", a)).toMatchObject(
      {
        error: { message: expect.stringContaining(quoted) },
      },
    );
    const statuses = [{ health: "error", quiescent: true, message: text }];
    const loaded = await poolOf([{ statuses }], { launch: loads });
    await loaded.pool.restart(repository(), "python");
    expect(loaded.problem()?.message).toContain(quoted);
  },
);

describe("a repository that is unlinked", () => {
  test("ends its server, and what waits for it", async () => {
    const { pool, server, told } = await poolOf([{ neverAnswers: FIND }]);
    await pool.restart(repository(), "python");
    const asked = answerOf(pool, repository(), "python", find());
    pool.forget("another");
    expect(told.at(-1)).toMatchObject([{ state: "ready" }]);
    pool.forget(repository().id);
    expect(await asked).toEqual(fails("was unlinked or located"));
    expect(told.at(-1)).toEqual([]);
    await expectEnded(...(await server.starts()));
    expect(await server.starts()).toHaveLength(1);
  });

  test("ends a server that is about to start", async () => {
    const launched = Promise.withResolvers<Launched>();
    const { pool, server } = await poolOf([works], {
      launch: async (usual) => {
        launched.resolve(await usual());
        await pause(100);
        return launched.promise;
      },
    });
    const asked = answerOf(pool, repository(), "python", find());
    const { ended } = await launched.promise;
    await pool.stopAll();
    expect(await Promise.race([ended, "runs"])).not.toBe("runs");
    expect(await asked).toEqual(fails("the app quits"));
    expect(await answerOf(pool, repository(), "python", find())).toEqual(
      fails("the app quits"),
    );
    expect((await server.starts()).length).toBeLessThanOrEqual(1);
  });

  test("starts nothing once it is unlinked", async () => {
    const { pool, server } = await poolOf([works]);
    const asked = answerOf(pool, repository(), "python", find());
    pool.forget(repository().id);
    expect(await asked).toMatchObject({ ok: false });
    await pool.stopAll();
    expect(await server.starts()).toEqual([]);
  });
});

test("rust-analyzer starts only with trust", async () => {
  const { pool, server, told } = await poolOf([works]);
  expect(await answerOf(pool, repository(), "rust", find())).toMatchObject({
    error: { message: expect.stringContaining("only once you trust it") },
  });
  expect(told).toEqual([]);
  expect(await server.starts()).toEqual([]);
  expect(await answerOf(pool, repository(true), "rust", find())).toEqual(found);
});

test("a repository of two languages has a server for each", async () => {
  const { pool, server, told } = await poolOf([works]);
  for (const language of ["python", "rust"] as const) {
    expect(await answerOf(pool, repository(true), language, find())).toEqual(
      found,
    );
  }
  expect(await server.starts()).toHaveLength(2);
  expect(told.at(-1)).toEqual(
    ["python", "rust"].map((language) => ({
      repository: repository().id,
      language,
      state: "ready",
      problem: null,
    })),
  );
});

test("a mistake of the app's own as a server starts is told as one", async () => {
  const { pool, problem } = await poolOf([works], {
    launch: () => Promise.reject(new TypeError("no function")),
  });
  expect(await answerOf(pool, repository(), "python", find())).toEqual({
    ok: false,
    error: {
      category: "internal",
      message: expect.stringContaining("can't be started: TypeError: no func"),
    },
  });
  expect(problem()?.asksProgram).toBe(false);
});

const DOCUMENT = "textDocument/";
const uriOf = (name: string) => pathToFileURL(join(fixture.shared, name)).href;
const file = (text: string, name = "a.py") => ({
  path: join(fixture.shared, name),
  language: "python" as const,
  text,
});
/** What a server was told of files and asked, in order. */
const heard = async (server: { received(): Promise<object[]> }) =>
  ((await server.received()) as { method: string; params: object }[])
    .filter(({ method }) => method.startsWith(DOCUMENT) || method === FIND)
    .map(({ method, params }) =>
      method === FIND
        ? FIND
        : [
            method.replace(DOCUMENT, ""),
            (params as { textDocument: object }).textDocument,
            ...((params as { contentChanges?: object[] }).contentChanges ?? []),
          ],
    );
const opened = (text: string) => [
  "didOpen",
  { uri: uriOf("a.py"), languageId: "python", version: 1, text },
];
const closed = () => ["didClose", { uri: uriOf("a.py") }];
const isHeard = (
  server: { received(): Promise<object[]> },
  expected: unknown[],
) =>
  vi.waitFor(async () => expect(await heard(server)).toEqual(expected), {
    timeout: 5_000,
  });

describe("a file that a server reads from the app", () => {
  test("is opened again when the server ends between that and the question", async () => {
    const { pool, server } = await poolOf([{ exitsOn: FIND }, works]);
    const answer = await pool.converse(
      repository(),
      "python",
      async ({ open, ask }) => {
        open(file("one\r\ntwo\rthree"));
        return ask(find());
      },
    );
    expect(answer).toEqual(["found"]);
    const text = opened("one\ntwo\nthree");
    await isHeard(server, [text, FIND, text, FIND, closed()]);
  });

  test("is opened once by two talks, changes with its text, and closes after the last", async () => {
    const { pool, server } = await poolOf([works]);
    const first = Promise.withResolvers<void>();
    const talk = (text: string, until: Promise<void>) =>
      pool.converse(repository(), "python", async ({ open, ask }) => {
        open(file(text));
        await ask(find());
        await until;
      });
    const waiting = talk("one", first.promise);
    await isHeard(server, [opened("one"), FIND]);
    await talk("one", Promise.resolve());
    await talk("two", Promise.resolve());
    const changed = [
      "didChange",
      { uri: uriOf("a.py"), version: 2 },
      { text: "two" },
    ];
    await isHeard(server, [opened("one"), FIND, FIND, changed, FIND]);
    first.resolve();
    await waiting;
    const all = [opened("one"), FIND, FIND, changed, FIND, closed()];
    await isHeard(server, all);
    await talk("three", Promise.resolve());
    await isHeard(server, [...all, opened("three"), FIND, closed()]);
  });

  test("isn't opened by a talk that is over", async () => {
    const { pool, server } = await poolOf([works]);
    const late = await pool.converse(
      repository(),
      "python",
      async ({ open, ask }) => ({
        open: () => open(file("late")),
        ask: () => ask(find()),
      }),
    );
    expect(late.open).toThrow("is over");
    await expect(late.ask()).rejects.toThrow("is over");
    await answerOf(pool, repository(), "python", find());
    await isHeard(server, [FIND]);
  });
});

test("an answer that a change overtook is asked for again, in the time there is", async () => {
  const { pool } = await poolOf([{ ...works, overtaken: FIND, times: 3 }]);
  expect(await answerOf(pool, repository(), "python", find())).toEqual(found);
});

test("a server that says so each time isn't asked all the time", async () => {
  const always = { ...works, overtaken: FIND, times: 1e9 };
  const { pool, server } = await poolOf([always]);
  expect(await answerOf(pool, repository(), "python", find(300))).toEqual(
    fails("didn't answer workspace/symbol within 0.3 s"),
  );
  const asked = (await server.received()).filter(
    ({ method }) => method === FIND,
  );
  expect(asked.length).toBeLessThanOrEqual(300 / 50 + 1);
});

const TOLD = "workspace/didChangeWatchedFiles";
const [CREATED, CHANGED, DELETED] = [1, 2, 3];

/** What a server that runs is told when these paths changed. */
async function toldOf(language: "python" | "rust", paths: string[]) {
  const { pool, server } = await poolOf([works]);
  await answerOf(pool, repository(true), language, find());
  pool.tellChanged(fixture.base, paths);
  const isTold = async () => {
    const told = (await server.received()).filter(
      ({ method }) => method === TOLD,
    );
    expect(told).toHaveLength(1);
    const { changes } = (told[0] as { params: object }).params as {
      changes: { uri: string; type: number }[];
    };
    return changes.map(({ uri, type }) => [
      relative(fixture.base, fileURLToPath(uri)),
      type,
    ]);
  };
  return vi.waitFor(isTold, { timeout: 5_000 });
}

describe("a change on disk", () => {
  test("is told to ty as gone and there again, whole folders too", async () => {
    expect(await toldOf("python", ["src/lib.rs", "", "gone.py"])).toEqual([
      ["src/lib.rs", DELETED],
      ["src/lib.rs", CREATED],
      ["", DELETED],
      ["", CREATED],
      ["gone.py", DELETED],
    ]);
  });

  test("is told to rust-analyzer file by file, of those a crate has", async () => {
    await writeFile(join(fixture.base, "notes.md"), "");
    expect(await toldOf("rust", ["src/lib.rs", "notes.md", "gone.rs"])).toEqual(
      [
        ["src/lib.rs", CHANGED],
        ["gone.rs", DELETED],
      ],
    );
  });

  test("is told to rust-analyzer as each file of a changed folder", async () => {
    expect((await toldOf("rust", [""])).sort()).toEqual([
      ["Cargo.lock", CHANGED],
      ["Cargo.toml", CHANGED],
      ["src/lib.rs", CHANGED],
    ]);
  });

  test("is told to rust-analyzer without what Cargo and others keep", async () => {
    const kept = {
      "target/CACHEDIR.TAG": "",
      "target/debug/out.rs": "",
      "node_modules/one/lib.rs": "",
      ".git/one.rs": "",
      "src/target/mod.rs": "",
    };
    for (const [path, text] of Object.entries(kept)) {
      await mkdir(dirname(join(fixture.base, path)), { recursive: true });
      await writeFile(join(fixture.base, path), text);
    }
    expect((await toldOf("rust", [""])).sort()).toEqual([
      ["Cargo.lock", CHANGED],
      ["Cargo.toml", CHANGED],
      ["src/lib.rs", CHANGED],
      ["src/target/mod.rs", CHANGED],
    ]);
  });

  test("in a folder that can't be read is told as far as it can, and ends no server", async () => {
    const closed = join(fixture.base, "src");
    await chmod(closed, 0o000);
    onTestFinished(() => chmod(closed, 0o755));
    expect((await toldOf("rust", [""])).sort()).toEqual([
      ["Cargo.lock", CHANGED],
      ["Cargo.toml", CHANGED],
    ]);
  });
});

describe("a change on disk as a server starts or ends", () => {
  test("while a server starts is told once it is ready", async () => {
    const lateUntil = join(fixture.root, "go");
    const plan = { ...works, answersLate: "initialize", lateUntil };
    const { pool, server, states, untilReceived } = await poolOf([plan]);
    const asked = answerOf(pool, repository(), "python", find());
    await untilReceived(1);
    pool.tellChanged(fixture.shared, ["a.py"]);
    await writeFile(lateUntil, "");
    expect(await asked).toEqual(found);
    await eventually(async () => {
      const methods = (await server.received()).map(({ method }) => method);
      expect(methods.indexOf(TOLD)).toBeGreaterThan(
        methods.indexOf("initialized"),
      );
    });
    expect(await server.starts()).toHaveLength(1);
    expect(states()).toEqual(["loading", "ready"]);
  });

  test("is told to no server that ended, and starts none", async () => {
    const { pool, server, until } = await poolOf([{ exitsAtStart: true }]);
    const asked = answerOf(pool, repository(), "python", find());
    pool.tellChanged(fixture.shared, ["a.py"]);
    expect(await asked).toMatchObject({ ok: false });
    await until("failed");
    pool.tellChanged(fixture.shared, ["a.py"]);
    expect(await server.starts()).toHaveLength(2);
  });
});

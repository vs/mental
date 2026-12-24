import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { expect, onTestFinished, test } from "vitest";
import { endApp } from "./support/launch.ts";

/** A program that has run `script`, and lasts until it's told to end. */
async function program(script = ""): Promise<ChildProcess> {
  const lasting = `${script}; setInterval(() => {}, 1_000); console.log("ready");`;
  const started = spawn(process.execPath, ["-e", lasting]);
  onTestFinished(() => void started.kill("SIGKILL"));
  await once(started.stdout, "data");
  return started;
}

/** An app whose `close` does this to its program. */
const closing = (close: () => unknown) => ({ close: async () => void close() });

test.each([
  ["a code that isn't 0", "SIGUSR2", "code 3"],
  ["a signal", "SIGTERM", "SIGTERM"],
  ["a SIGKILL from elsewhere", "SIGKILL", "SIGKILL"],
] as const)(
  "an app that ends with %s fails its test",
  async (_, signal, named) => {
    const script = 'process.on("SIGUSR2", () => process.exit(3))';
    const quitting = await program(script);
    const app = closing(() => quitting.kill(signal));
    await expect(endApp(app, quitting)).rejects.toThrow(named);

    const gone = await program(script);
    gone.kill(signal);
    await once(gone, "exit");
    await expect(endApp(app, gone)).rejects.toThrow(named);
  },
);

test("an app that quits by itself is fine", async () => {
  const quitting = await program(
    'process.on("SIGUSR2", () => process.exit(0))',
  );
  const app = closing(() => quitting.kill("SIGUSR2"));
  await endApp(app, quitting);
  await endApp(app, quitting);
});

test("an app that doesn't quit in time is killed and fails its test once", async () => {
  const hanging = await program();
  const app = closing(() => {});
  await expect(endApp(app, hanging, 100)).rejects.toThrow(
    "didn't quit within 100 ms",
  );
  expect(hanging.signalCode).toBe("SIGKILL");
  await endApp(app, hanging);
});

test("an app that can't be told to quit fails its test with the reason", async () => {
  const hanging = await program();
  const app = closing(() => {
    throw new Error("The connection is gone.");
  });
  await expect(endApp(app, hanging, 100)).rejects.toThrow(
    "Closing it failed with Error: The connection is gone.",
  );
});

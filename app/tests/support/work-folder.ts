import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, vi } from "vitest";
import { dispatch } from "../../desktop/dispatch.ts";
import type { Failure } from "../../desktop/failure.ts";
import { watchRepository } from "../../desktop/files/watch.ts";
import { desktopHandlers } from "../../desktop/handlers.ts";
import { WorkspaceStore } from "../../desktop/workspaces.ts";
import { events } from "../../host/contract.ts";
import { type Fixture, makeFixture } from "./fixture.ts";
import { standInWindows } from "./stand-in-windows.ts";
import { put } from "./written-files.ts";

export interface Opened {
  store: WorkspaceStore;
  workspace: string;
  repository: string;
  sent: { event: string; payload: object }[];
  ask(name: string, params: object): Promise<unknown>;
  pick(path: string | null): void;
  stop(): void;
}

export interface Work {
  fixture: Fixture;
  /** Is empty. */
  folder: string;
  /** Writes files that each hold their own path. */
  put(...paths: string[]): Promise<void>;
  /** The desktop part with one added repository, as the page reaches it. */
  opened(path: string, limitMs?: number): Promise<Opened>;
}

/** A folder beside the shared repositories, which goes with the test. */
export async function makeWork(): Promise<Work> {
  const fixture = await makeFixture();
  onTestFinished(async () => {
    vi.unstubAllEnvs();
    await fixture.remove();
  });
  const folder = join(fixture.root, "work");
  await mkdir(folder);
  // Neither the user's shell nor their Git settings decide a test.
  vi.stubEnv("SHELL", "/usr/bin/false");
  // rustup looks for its toolchains in HOME unless it is told where they are.
  const { RUSTUP_HOME = join(homedir(), ".rustup") } = process.env;
  vi.stubEnv("RUSTUP_HOME", RUSTUP_HOME);
  vi.stubEnv("HOME", fixture.root);
  vi.stubEnv("XDG_CONFIG_HOME", undefined);
  return {
    fixture,
    folder,
    put: async (...paths) => {
      for (const path of paths) {
        await put(join(folder, path), `${path}\n`);
      }
    },
    opened: (path, limitMs) =>
      openedIn(join(fixture.root, "data"), path, limitMs),
  };
}

async function openedIn(
  data: string,
  path: string,
  limitMs?: number,
): Promise<Opened> {
  const store = new WorkspaceStore(data);
  const { id: workspace } = await store.create("Work");
  const added = await store.add(workspace, path);
  let picked: string | null = path;
  const sent: Opened["sent"] = [];
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({
      pickFolder: async () => picked,
      send: (event, payload) => {
        expect(events[event].safeParse(payload).error).toBeUndefined();
        sent.push({ event, payload });
      },
    }),
    { limitMs },
  );
  onTestFinished(stop);
  return {
    store,
    workspace,
    repository: added.id,
    sent,
    ask: (name, params) => dispatch(handlers, name, params),
    pick: (next) => {
      picked = next;
    },
    stop,
  };
}

/** Follows a folder, and keeps what is told of it. */
export function watched(path: string, checkMs?: number) {
  const calls: string[][] = [];
  const ended = vi.fn<(failure: Failure) => void>();
  const stop = watchRepository(
    path,
    (paths) => calls.push(paths),
    ended,
    checkMs,
  );
  onTestFinished(stop);
  return { calls, ended, stop };
}

export function systemError(code: string): Error {
  return Object.assign(new Error(`${code}: injected`), { code });
}

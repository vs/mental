import { randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  afterEach,
  beforeEach,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import {
  type Host,
  type Params,
  type RequestName,
  type Result,
  requests,
} from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { recorded, recordedHost } from "./support/recorded-host.ts";
import { standInMentalc } from "./support/stand-in-mentalc.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  vi.stubEnv("SHELL", "/usr/bin/false");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function desktopHost(): Promise<Host> {
  const { path: mentalc } = await standInMentalc(fixture.root);
  const store = new WorkspaceStore(join(fixture.root, "data"));
  const { handlers, stop } = desktopHandlers(
    store,
    standInWindows({ pickFolder: async () => fixture.shared }),
    { mentalc },
  );
  onTestFinished(stop);
  return {
    request: async <N extends RequestName>(name: N, params: Params<N>) => {
      const reply = await dispatch(handlers, name, params);
      return reply.ok ? { ok: true, value: reply.value as Result<N> } : reply;
    },
    on: () => () => {},
  };
}

/** Asks `host`, and keeps the names of the requests it answered as agreed. */
function asking(host: Host) {
  const answered = new Set<string>();
  const ask = async <N extends RequestName>(name: N, params: Params<N>) => {
    const reply = await host.request(name, params);
    if (!reply.ok) throw new Error(`${name}: ${reply.error.message}`);
    expect(requests[name].result.safeParse(reply.value).error).toBe(undefined);
    answered.add(name);
    return reply.value;
  };
  return { ask, answered };
}

test("both hosts keep the contract", async () => {
  for (const host of [await desktopHost(), recordedHost(recorded)]) {
    const { ask, answered } = asking(host);
    const workspace = await ask("workspace.create", { name: "Services" });
    const linked = await ask("workspace.link", { workspace: workspace.id });
    const repository = linked?.id ?? "nothing linked";
    const renamed = { workspace: workspace.id, name: "Work" };
    await ask("workspace.rename", renamed);
    await ask("workspace.open", { workspace: workspace.id });
    await ask("workspace.switch", { workspace: workspace.id });
    await ask("workspace.list", {});
    await ask("workspace.manage", { repository });
    await ask("menu.show", { page: "main", commands: [] });
    const located = await ask("workspace.locate", { repository });
    const [path] = await ask("files.list", { repository });
    const file = await ask("files.read", { repository, path: String(path) });
    expect(file.kind).toBe("text");
    const start = { path: "src/shared/client.py", line: 0, column: 6 };
    const place = { repository, ...start };
    expect(await ask("navigation.declaration", place)).toEqual([
      { place, matchedByName: false, installedCopy: null, problem: null },
    ]);
    expect(await ask("navigation.hover", place)).toContain("Client");
    const search = randomUUID();
    expect(await ask("usages.find", { search, place })).toEqual({
      searching: [repository],
      problems: [],
      omitsUses: false,
    });
    await ask("usages.cancel", { search });
    const named = { search, workspace: workspace.id, query: "Client" };
    await ask("names.search", { ...named, what: "symbols" });
    await ask("names.cancel", { search });
    await ask("libraries.list", { repository });
    await ask("links.list", { workspace: workspace.id });
    await ask("workspace.trust", { repository, path: String(located?.path) });
    const server = { repository, language: "python" } as const;
    await ask("servers.keep", { servers: [server] });
    await ask("servers.restart", server);
    await ask("servers.pick", {});
    await ask("build.start", { repository });
    await ask("build.list", {});
    await ask("build.cancel", { path: String(located?.path) });
    await ask("model.read", { workspace: workspace.id });
    await ask("workspace.unlink", { repository });
    await ask("workspace.remove", { workspace: workspace.id });
    expect([...answered].sort()).toEqual(Object.keys(requests).sort());
  }
});

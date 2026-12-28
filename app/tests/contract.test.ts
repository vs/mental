import { randomUUID } from "node:crypto";
import { cp, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
import { git } from "./support/git.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { recorded, recordedHost } from "./support/recorded-host.ts";
import { standInMentalc } from "./support/stand-in-mentalc.ts";
import { standInWindows } from "./support/stand-in-windows.ts";
import { stateOf } from "./support/view-state.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

let fixture: Fixture;
/** The folder of a library that the environment of `shared` has. */
let beside: string;

beforeEach(async () => {
  fixture = await makeFixture();
  onTestFinished(() => fixture.remove());
  vi.stubEnv("SHELL", "/usr/bin/false");
  beside = join(fixture.root, "beside");
  await mkdir(beside);
  git(beside, ["init", "--quiet"]);
  const environment = join(fixture.shared, ".venv");
  await cp(join(fixture.svcLive, ".venv"), environment, { recursive: true });
  await writeFile(
    join(
      environment,
      "lib/python3.13/site-packages/shared-1.0.0.dist-info/direct_url.json",
    ),
    JSON.stringify({ url: pathToFileURL(beside).href, dir_info: {} }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function desktopHost(): Promise<Host> {
  const { path: mentalc } = await standInMentalc(fixture.root);
  await writeFile(join(fixture.shared, "logo.svg"), "<svg/>");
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

const CLIENT = { path: "src/shared/client.py", line: 0, column: 6 };

test("both hosts keep the contract", async () => {
  for (const host of [await desktopHost(), recordedHost(recorded)]) {
    const { ask, answered } = asking(host);
    const workspace = await ask("workspace.create", { name: "Services" });
    const added = await ask("workspace.add", { workspace: workspace.id });
    const repository = added?.id ?? "nothing added";
    const renamed = { workspace: workspace.id, name: "Work" };
    await ask("workspace.rename", renamed);
    await ask("workspace.open", { workspace: workspace.id });
    await ask("workspace.switch", { workspace: workspace.id });
    await ask("workspace.list", {});
    await ask("view.save", { workspace: workspace.id, state: stateOf([]) });
    await ask("view.read", { workspace: workspace.id });
    await ask("workspace.manage", { repository });
    await ask("menu.show", { page: "main", commands: [] });
    const located = await ask("workspace.locate", { repository });
    const [path] = await ask("files.list", { repository });
    const file = { repository, path: String(path) };
    expect(await ask("files.read", file)).toMatchObject({ kind: "text" });
    await ask("files.gone", { files: [file] });
    await ask("files.image", { repository, path: "logo.svg" });
    await ask("web.open", { address: "https://elsewhere.example/" });
    const place = { repository, ...CLIENT };
    expect(await ask("navigation.declaration", place)).toEqual([
      { place, installedCopy: null, problem: null },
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
    const library = { library: "shared", path: beside };
    await ask("workspace.addLibrary", { repository, ...library });
    await ask("workspace.trust", { repository, path: String(located?.path) });
    const server = { repository, language: "python" } as const;
    await ask("servers.keep", { servers: [server] });
    await ask("servers.restart", server);
    await ask("servers.pick", {});
    await ask("build.start", { repository });
    await ask("build.list", {});
    await ask("build.cancel", { path: String(located?.path) });
    await ask("model.read", { workspace: workspace.id });
    await ask("workspace.drop", { repository });
    await ask("workspace.remove", { workspace: workspace.id });
    expect([...answered].sort()).toEqual(Object.keys(requests).sort());
  }
});

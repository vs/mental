import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Handlers } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";
import { REAL_SYSTEM_MS } from "./support/limits.ts";
import { standInWindows } from "./support/stand-in-windows.ts";

vi.setConfig({ testTimeout: REAL_SYSTEM_MS });

const WORKSPACE_ID = "0b9f3c52-6a0e-4d0b-9d0e-3f6f3f1f7a10";

let fixture: Fixture;
let store: WorkspaceStore;
let picked: string | null;
let handlers: Handlers;

beforeEach(async () => {
  fixture = await makeFixture();
  store = new WorkspaceStore(join(fixture.root, "data"));
  ({ handlers } = desktopHandlers(
    store,
    standInWindows({ pickFolder: async () => picked }),
  ));
});

afterEach(() => fixture.remove());

test.each(["workspace.destroy", "toString", "__proto__"])(
  "an unknown request %s is refused by name",
  async (name) => {
    expect(await dispatch(handlers, name, {})).toEqual({
      ok: false,
      error: {
        category: "validation",
        message: expect.stringContaining(`"${name}"`),
      },
    });
  },
);

test.each([
  ["workspace.create", { name: " " }],
  ["workspace.create", undefined],
  ["workspace.rename", { workspace: WORKSPACE_ID, name: "" }],
  ["workspace.rename", { workspace: WORKSPACE_ID, name: " \n\t" }],
  ["workspace.rename", { workspace: "../Work", name: "Work" }],
  ["workspace.remove", { workspace: "../../elsewhere" }],
  ["workspace.open", { workspace: "../../elsewhere" }],
  ["workspace.manage", { repository: "#elsewhere" }],
  ["workspace.add", { workspace: "../../elsewhere" }],
  ["workspace.add", { workspace: WORKSPACE_ID, folder: "/etc" }],
  [
    "workspace.locate",
    { repository: "0b9f3c52-6a0e-4d0b-9d0e-3f6f3f1f7a10", folder: "/etc" },
  ],
])("%s refuses the parameters %j", async (name, params) => {
  expect(await dispatch(handlers, name, params)).toEqual({
    ok: false,
    error: {
      category: "validation",
      message: expect.stringContaining(name),
    },
  });
});

test.each([
  [new Error("disk full"), "disk full"],
  ["a bare string", "a bare string"],
])("a handler that throws %s gives internal", async (thrown, text) => {
  const broken: Handlers = {
    ...handlers,
    "workspace.list": () => Promise.reject(thrown),
  };
  const reply = await dispatch(broken, "workspace.list", {});
  expect(reply).toMatchObject({ ok: false, error: { category: "internal" } });
  expect(JSON.stringify(reply)).toContain("workspace.list");
  expect(JSON.stringify(reply)).toContain(text);
});

test("a result that doesn't fit its schema gives internal", async () => {
  const broken: Handlers = {
    ...handlers,
    "workspace.create": async ({ name }) => ({
      id: "not-an-id",
      name,
      repositories: [],
    }),
  };
  expect(
    await dispatch(broken, "workspace.create", { name: "Work" }),
  ).toMatchObject({
    ok: false,
    error: {
      category: "internal",
      message: expect.stringContaining("workspace.create"),
    },
  });
});

test("the workspace requests answer from the store and the picker", async () => {
  const created = await dispatch(handlers, "workspace.create", {
    name: " Work ",
  });
  const workspace = (await store.list()).found[0];
  expect(workspace?.name).toBe("Work");
  expect(created).toEqual({ ok: true, value: workspace });

  picked = null;
  const inWorkspace = { workspace: workspace?.id };
  const canceled = { ok: true, value: null };
  expect(await dispatch(handlers, "workspace.add", inWorkspace)).toEqual(
    canceled,
  );
  picked = fixture.shared;
  const added = await dispatch(handlers, "workspace.add", inWorkspace);
  const repository = (await store.list()).found[0]?.repositories[0];
  expect(repository?.path).toBe(fixture.shared);
  expect(added).toEqual({ ok: true, value: repository });

  const target = { repository: repository?.id };
  picked = null;
  expect(await dispatch(handlers, "workspace.locate", target)).toEqual(
    canceled,
  );
  picked = fixture.base;
  expect(await dispatch(handlers, "workspace.locate", target)).toEqual({
    ok: true,
    value: {
      ...repository,
      name: "base",
      path: fixture.base,
      shownPath: fixture.base,
      languages: ["rust"],
    },
  });

  expect(await dispatch(handlers, "workspace.drop", target)).toEqual({
    ok: true,
    value: undefined,
  });
  expect(await dispatch(handlers, "workspace.list", {})).toEqual({
    ok: true,
    value: {
      found: [{ id: workspace?.id, name: "Work", repositories: [] }],
      open: null,
      problems: [],
    },
  });
});

test("a workspace is renamed by the rule it is named by", async () => {
  const { id } = await store.create("Work");
  const rename = (name: string) =>
    dispatch(handlers, "workspace.rename", { workspace: id, name });
  const named = (name: string) => ({
    ok: true,
    value: { id, name, repositories: [] },
  });
  expect(await rename(" x ")).toEqual(named("x"));
  expect(await rename("x")).toEqual(named("x"));
  await store.create("Other");
  expect(await rename(" other ")).toEqual({
    ok: false,
    error: {
      category: "validation",
      message:
        'The name "Other" is taken by another workspace. Type another name.',
    },
  });
});

test("an error the store names reaches the page unchanged", async () => {
  const repository = "0b9f3c52-6a0e-4d0b-9d0e-3f6f3f1f7a10";
  expect(
    await dispatch(handlers, "workspace.drop", { repository }),
  ).toMatchObject({
    ok: false,
    error: {
      category: "not-found",
      message: expect.stringContaining(repository),
    },
  });
});

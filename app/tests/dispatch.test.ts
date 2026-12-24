import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { dispatch } from "../desktop/dispatch.ts";
import { desktopHandlers } from "../desktop/handlers.ts";
import { WorkspaceStore } from "../desktop/workspaces.ts";
import type { Handlers } from "../host/contract.ts";
import { type Fixture, makeFixture } from "./support/fixture.ts";

let fixture: Fixture;
let store: WorkspaceStore;
let picked: string | null;
let handlers: Handlers;

beforeEach(async () => {
  fixture = await makeFixture();
  store = new WorkspaceStore(join(fixture.root, "data"));
  ({ handlers } = desktopHandlers(
    store,
    async () => picked,
    () => {},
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
  ["workspace.link", { workspace: "../../elsewhere" }],
  [
    "workspace.link",
    { workspace: "0b9f3c52-6a0e-4d0b-9d0e-3f6f3f1f7a10", folder: "/etc" },
  ],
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
  const link = { workspace: workspace?.id };
  const canceled = { ok: true, value: null };
  expect(await dispatch(handlers, "workspace.link", link)).toEqual(canceled);
  picked = fixture.shared;
  const linked = await dispatch(handlers, "workspace.link", link);
  const repository = (await store.list()).found[0]?.repositories[0];
  expect(repository?.path).toBe(fixture.shared);
  expect(linked).toEqual({ ok: true, value: repository });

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
      languages: ["rust"],
    },
  });

  expect(await dispatch(handlers, "workspace.unlink", target)).toEqual({
    ok: true,
    value: undefined,
  });
  expect(await dispatch(handlers, "workspace.list", {})).toEqual({
    ok: true,
    value: {
      found: [{ id: workspace?.id, name: "Work", repositories: [] }],
      problems: [],
    },
  });
});

test("an error the store names reaches the page unchanged", async () => {
  const repository = "0b9f3c52-6a0e-4d0b-9d0e-3f6f3f1f7a10";
  expect(
    await dispatch(handlers, "workspace.unlink", { repository }),
  ).toMatchObject({
    ok: false,
    error: {
      category: "not-found",
      message: expect.stringContaining(repository),
    },
  });
});

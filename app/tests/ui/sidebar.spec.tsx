import { expect, test } from "vitest";
import { page } from "vitest/browser";
import type {
  HostError,
  Params,
  RequestName,
  Workspace,
} from "../../host/contract.ts";
import {
  type Answers,
  missingSvcLive,
  recorded,
  recordedHost,
  services,
  shared,
} from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import { App } from "../../ui/app.tsx";

const tools: Workspace = {
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c005",
  name: "Tools",
  repositories: [],
};
const refused: HostError = {
  category: "validation",
  message: "Another repository holds that folder. Pick a different one.",
};

const button = (name: string) => page.getByRole("button", { name });
const repositories = page.getByRole("list", { name: "Repositories" });

/** Shows the app over workspaces the test changes, and records its requests. */
function showApp(found: Workspace[], changed: Partial<Answers> = {}) {
  const asked: [RequestName, unknown][] = [];
  const answers: Answers = {
    ...recorded,
    "workspace.list": () => ({ ok: true, value: { found, problems: [] } }),
    ...changed,
  };
  const { request, on } = recordedHost(answers);
  const host = {
    request: <N extends RequestName>(name: N, params: Params<N>) => {
      if (name !== "workspace.list") asked.push([name, params]);
      return request(name, params);
    },
    on,
  };
  show(<App host={host} />);
  return asked;
}

test("F14 shows the workspace in a plain browser", async () => {
  showApp([services]);
  await expect.element(repositories).toBeVisible();
  const [first, second] = repositories.getByRole("listitem").elements();
  expect(first?.textContent).toContain("shared");
  expect(second?.textContent).toContain("svc-live");
  expect(second?.textContent).toContain("Missing /code/svc-live");
  await expect.element(button("Locate svc-live")).toBeVisible();
  await expect.element(button("Unlink svc-live")).toBeVisible();
  await expect.element(button("Locate shared")).not.toBeInTheDocument();
});

test("a missing repository is located", async () => {
  const found = [services];
  const asked = showApp(found, {
    "workspace.locate": () => {
      const located: typeof shared = { ...missingSvcLive, state: "present" };
      found[0] = { ...services, repositories: [shared, located] };
      return { ok: true, value: located };
    },
  });
  await button("Locate svc-live").click();
  await expect.element(button("Locate svc-live")).not.toBeInTheDocument();
  expect(asked).toEqual([
    ["workspace.locate", { repository: missingSvcLive.id }],
  ]);
});

test("a repository is unlinked", async () => {
  const found = [services];
  const asked = showApp(found, {
    "workspace.unlink": () => {
      found[0] = { ...services, repositories: [shared] };
      return { ok: true, value: undefined };
    },
  });
  await button("Unlink svc-live").click();
  await expect.element(button("Unlink svc-live")).not.toBeInTheDocument();
  await expect.element(repositories).toMatchTextContent("shared");
  expect(asked).toEqual([
    ["workspace.unlink", { repository: missingSvcLive.id }],
  ]);
});

test("a folder is linked into the workspace shown", async () => {
  const found = [tools];
  const asked = showApp(found, {
    "workspace.link": () => {
      found[0] = { ...tools, repositories: [shared] };
      return { ok: true, value: shared };
    },
  });
  await button("Link a folder").click();
  await expect.element(repositories).toMatchTextContent("shared");
  expect(asked).toEqual([["workspace.link", { workspace: tools.id }]]);
});

test("a refused request says why until the next one works", async () => {
  const replies: ReturnType<Answers["workspace.link"]>[] = [
    { ok: false, error: refused },
    { ok: true, value: null },
  ];
  showApp([services], {
    "workspace.link": () => replies.shift() ?? { ok: true, value: null },
  });
  await button("Link a folder").click();
  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent(refused.message);
  await button("Link a folder").click();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
});

test("the first workspace is named and then shown", async () => {
  const found: Workspace[] = [];
  const asked = showApp(found, {
    "workspace.create": () => {
      found.push(services, tools);
      return { ok: true, value: tools };
    },
  });
  await expect.element(button("Cancel")).not.toBeInTheDocument();
  await page.getByLabelText("Name the workspace").fill("Tools");
  await button("Create workspace").click();
  await expect
    .element(page.getByRole("combobox", { name: "Workspace" }))
    .toHaveDisplayValue("Tools");
  await expect.element(button("Link a folder")).toBeVisible();
  expect(asked).toEqual([["workspace.create", { name: "Tools" }]]);
});

test("a workspace that can't be created keeps the name typed", async () => {
  showApp([], { "workspace.create": () => ({ ok: false, error: refused }) });
  const name = page.getByLabelText("Name the workspace");
  await name.fill("Tools");
  await button("Create workspace").click();
  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent(refused.message);
  await expect.element(name).toHaveValue("Tools");
});

test("a blank name is not sent", async () => {
  const asked = showApp([]);
  await page.getByLabelText("Name the workspace").fill("  ");
  await button("Create workspace").click();
  expect(asked).toEqual([]);
});

test("another workspace is chosen, and naming one is called off", async () => {
  showApp([services, tools]);
  const choice = page.getByRole("combobox", { name: "Workspace" });
  await expect.element(repositories).toMatchTextContent("shared");
  await choice.selectOptions("Tools");
  await expect.element(repositories).not.toMatchTextContent("shared");
  await button("New workspace").click();
  await expect.element(button("Link a folder")).not.toBeInTheDocument();
  await button("Cancel").click();
  await expect.element(button("Link a folder")).toBeVisible();
  await expect.element(choice).toHaveDisplayValue("Tools");
});

test("a workspace that can't be read is reported beside the others", async () => {
  const problems = [{ ...refused, message: "Can't read /data/broken.json." }];
  showApp([], {
    "workspace.list": () => ({
      ok: true,
      value: { found: [services], problems },
    }),
  });
  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent("Can't read /data/broken.json.");
  await expect.element(repositories).toMatchTextContent("shared");
});

test("a list that can't be read says why", async () => {
  showApp([], {
    "workspace.list": () => ({ ok: false, error: refused }),
  });
  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent(refused.message);
  await expect.element(button("Create workspace")).not.toBeInTheDocument();
});

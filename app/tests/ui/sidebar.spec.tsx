/// <reference types="vite/client" />
import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  Host,
  HostError,
  Params,
  RequestName,
  Workspace,
} from "../../host/contract.ts";
import { App } from "../../ui/app.tsx";
import {
  type Answers,
  missingSvcLive,
  recorded,
  recordedHost,
  services,
  shared,
} from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import "../../ui/theme.css";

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
  await expect.element(repositories).toHaveFocus();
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
  await button("New workspace").click();
  await button("Unlink svc-live").click();
  await expect.element(button("Unlink svc-live")).not.toBeInTheDocument();
  await expect.element(repositories).toHaveFocus();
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
  showApp([services], {
    "workspace.create": () => ({ ok: false, error: refused }),
  });
  await button("New workspace").click();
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
  await expect.element(repositories).toHaveFocus();
});

test("another workspace is created and shown", async () => {
  const found = [services];
  showApp(found, {
    "workspace.create": () => {
      found.push(tools);
      return { ok: true, value: tools };
    },
  });
  await button("New workspace").click();
  await page.getByLabelText("Name the workspace").fill("Tools");
  await button("Create workspace").click();
  await expect
    .element(page.getByRole("combobox", { name: "Workspace" }))
    .toHaveDisplayValue("Tools");
  await expect.element(button("Create workspace")).not.toBeInTheDocument();
  await expect.element(repositories).toHaveFocus();
});

test("a workspace that can't be read is reported beside the others", async () => {
  const problems = [{ ...refused, message: "Can't read /data/broken.json." }];
  showApp([], {
    "workspace.list": () => ({
      ok: true,
      value: { found: [services], problems },
    }),
    "workspace.link": () => ({ ok: false, error: refused }),
  });
  const alert = page.getByRole("alert");
  await expect
    .element(alert)
    .toMatchTextContent("Can't read /data/broken.json.");
  await expect.element(repositories).toMatchTextContent("shared");
  await button("Link a folder").click();
  await expect.element(alert).toMatchTextContent(refused.message);
  await expect
    .element(alert)
    .toMatchTextContent("Can't read /data/broken.json.");
});

test("a list that can't be read says why until it is read again", async () => {
  const unread: HostError = { category: "unavailable", message: "No access." };
  const replies: ReturnType<Answers["workspace.list"]>[] = [
    { ok: false, error: refused },
    { ok: false, error: unread },
    { ok: true, value: { found: [services], problems: [] } },
  ];
  showApp([], {
    "workspace.list": () => replies.shift() ?? { ok: false, error: refused },
  });
  await expect
    .element(page.getByRole("alert"))
    .toMatchTextContent(refused.message);
  await expect.element(button("Create workspace")).not.toBeInTheDocument();
  await button("Try again").click();
  await expect.element(page.getByText(unread.message)).toBeVisible();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
  await expect.element(button("Try again")).toHaveFocus();
  await button("Try again").click();
  await expect.element(repositories).toHaveFocus();
  await expect.element(page.getByText(unread.message)).not.toBeInTheDocument();
  await expect.element(button("Try again")).not.toBeInTheDocument();
});

test("a refusal and a list that fails after it are both shown", async () => {
  const unread: HostError = { category: "unavailable", message: "No access." };
  const replies: ReturnType<Answers["workspace.list"]>[] = [
    { ok: true, value: { found: [services], problems: [] } },
  ];
  showApp([], {
    "workspace.list": () => replies.shift() ?? { ok: false, error: unread },
    "workspace.link": () => ({ ok: false, error: refused }),
  });
  await button("Link a folder").click();
  await expect.element(button("Try again")).toBeVisible();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await expect.element(page.getByText(unread.message)).toBeVisible();
  await expect.element(repositories).toMatchTextContent("shared");
});

test("a refusal that a workspace's problem already says shows once", async () => {
  showApp([], {
    "workspace.list": () => ({
      ok: true,
      value: { found: [services], problems: [refused] },
    }),
    "workspace.link": () => ({ ok: false, error: refused }),
    "workspace.unlink": () => ({
      ok: false,
      error: { ...refused, message: "Not linked." },
    }),
  });
  await button("Unlink shared").click();
  await expect.element(page.getByText("Not linked.")).toBeVisible();
  await button("Link a folder").click();
  await expect.element(page.getByText("Not linked.")).not.toBeInTheDocument();
  expect(page.getByText(refused.message).elements()).toHaveLength(1);
});

test("the name field is next once a list read again is empty", async () => {
  const replies: ReturnType<Answers["workspace.list"]>[] = [
    { ok: false, error: refused },
  ];
  const empty = { found: [], problems: [] };
  showApp([], {
    "workspace.list": () => replies.shift() ?? { ok: true, value: empty },
  });
  await button("Try again").click();
  await expect.element(page.getByLabelText("Name the workspace")).toHaveFocus();
});

test("a request keeps the focus, and no other is sent meanwhile", async () => {
  const picked = Promise.withResolvers<void>();
  const asked: RequestName[] = [];
  const { request, on } = recordedHost({
    ...recorded,
    "workspace.link": () => ({ ok: true, value: null }),
  });
  const host: Host = {
    request: async (name, params) => {
      asked.push(name);
      if (name === "workspace.link") await picked.promise;
      return request(name, params);
    },
    on,
  };
  show(<App host={host} />);
  const link = button("Link a folder");
  await link.click();
  const app = document.querySelector<HTMLElement>("[aria-busy]");
  await expect.element(app).toHaveAttribute("aria-busy", "true");
  await expect.element(link).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await button("Unlink shared").click();
  await link.click();
  picked.resolve();
  await expect.element(app).toHaveAttribute("aria-busy", "false");
  await expect.element(link).toHaveFocus();
  expect(asked).toEqual(["workspace.list", "workspace.link", "workspace.list"]);
});

test.each(["light", "dark"])("text is readable in %s", async (scheme) => {
  document.documentElement.style.colorScheme = scheme;
  onTestFinished(() => {
    document.documentElement.style.colorScheme = "";
  });
  showApp([services], {
    "workspace.link": () => ({ ok: false, error: refused }),
  });
  await button("Link a folder").click();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await button("New workspace").click();
  await expect.element(button("Create workspace")).toBeVisible();
  const texts = [...document.querySelectorAll<HTMLElement>("body *")].filter(
    ({ childNodes }) =>
      [...childNodes].some(
        (node) => node instanceof Text && node.data.trim() !== "",
      ),
  );
  const faint = texts
    .map((element) => [element.textContent, contrast(element)] as const)
    .filter(([, ratio]) => ratio < 4.5);
  expect(texts.length).toBeGreaterThan(8);
  expect(faint).toEqual([]);
});

/** The WCAG contrast ratio of an element's text on what is behind it. */
function contrast(element: HTMLElement): number {
  let behind: Element | null = element;
  while (behind && getComputedStyle(behind).backgroundColor.endsWith(", 0)")) {
    behind = behind.parentElement;
  }
  const [dark, light] = [
    luminance(getComputedStyle(element).color),
    luminance(getComputedStyle(behind ?? element).backgroundColor),
  ].sort((one, other) => one - other) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

function luminance(color: string): number {
  const [red, green, blue] = (color.match(/\d+/g) ?? []).map((part) => {
    const value = Number(part) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

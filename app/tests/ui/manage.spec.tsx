/// <reference types="vite/client" />
import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { HostError, Repository, Workspace } from "../../host/contract.ts";
import { App } from "../../ui/app.tsx";
import { ManageWorkspaces } from "../../ui/manage.tsx";
import { reduceMotion, showIn, textsInSight } from "../support/contrast.ts";
import {
  breakOff,
  expectListRefused,
  expectReadAgain,
  expectReportedBeside,
  expectUsable,
  listUnreadTwice,
  unreadable,
} from "../support/failing-host.ts";
import {
  type LiveAnswers,
  missingSvcLive,
  type RecordedHost,
  recorded,
  recordedHost,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import { workspaceList } from "../support/workspace-list.ts";
import "../../ui/theme.css";

const refused: HostError = {
  category: "validation",
  message: "Another repository holds that folder. Pick a different one.",
};
const taken: HostError = {
  category: "validation",
  message: 'The name "Tools" is taken by another workspace. Type another name.',
};
const unread: HostError = { category: "unavailable", message: "No access." };
const nothing = { dropped: [], located: [] };

const button = (name: string) =>
  page.getByRole("button", { name, exact: true });
const heading = (name: string) =>
  page.getByRole("heading", { name, level: 1, exact: true });
const workspaces = page.getByRole("list", { name: "Workspaces" });
const entry = (name: string) =>
  workspaces.getByRole("button", { name: new RegExp(`^${name}\\b`) });
const folders = page.getByRole("list", { name: "Folders" });
const nameField = page.getByLabelText("Name the workspace");
const newName = page.getByLabelText("Rename the workspace");
const confirmation = page.getByRole("dialog");
const alert = page.getByRole("alert");
const whole = () => document.querySelector<HTMLElement>(".manage");

/** A host whose workspaces a test changes, and which tells of each change. */
function hostOf(found: Workspace[], answers: Partial<LiveAnswers> = {}) {
  return recordedHost({
    ...recorded,
    "workspace.list": () => workspaceList(found),
    ...answers,
  });
}

function showManage(
  found: Workspace[],
  answers: Partial<LiveAnswers> = {},
): RecordedHost {
  const host = hostOf(found, answers);
  show(<ManageWorkspaces host={host} />);
  return host;
}

function showWithSlowPicker() {
  const picked = Promise.withResolvers<void>();
  const { asked } = showManage([services], {
    "workspace.add": async () => {
      await picked.promise;
      return { ok: true, value: null };
    },
  });
  return { asked, pickNothing: picked.resolve };
}

/** Opens the page as the mark on a missing folder does. */
function openAt(repository: string): void {
  window.location.hash = repository;
  onTestFinished(() => {
    window.location.hash = "";
  });
}

/** Services and Tools, which a test changes as the desktop part does. */
function changingHost(): RecordedHost {
  const found = [services, tools];
  const host: RecordedHost = hostOf(found, {
    "workspace.rename": ({ name }) => {
      if (name === tools.name) return { ok: false, error: taken };
      found[0] = { ...(found[0] as Workspace), name };
      host.tell("workspace.changed", nothing);
      return { ok: true, value: found[0] };
    },
    "workspace.drop": ({ repository }) => {
      const { repositories, ...rest } = found[0] as Workspace;
      const left = repositories.filter(({ id }) => id !== repository);
      found[0] = { ...rest, repositories: left };
      host.tell("workspace.changed", { ...nothing, dropped: [repository] });
      return { ok: true, value: undefined };
    },
    "workspace.remove": () => {
      found.shift();
      host.tell("workspace.changed", { ...nothing, dropped: [shared.id] });
      return { ok: true, value: undefined };
    },
  });
  return host;
}

test("F16 manages workspaces", async () => {
  const host = changingHost();
  show(<App host={host} />);
  show(<ManageWorkspaces host={host} />);
  const repositories = page.getByRole("list", { name: "Repositories" });
  await expect.element(repositories).toMatchTextContent("svc-live");

  await button("Rename").click();
  await newName.fill("Tools");
  await userEvent.keyboard("{Enter}");
  const refusal = page.getByText(taken.message);
  await expect.element(refusal).toBeVisible();
  await newName.fill("Reports");
  await userEvent.keyboard("{Enter}");
  await expect.element(button("Workspace: Reports")).toBeVisible();
  await expect.element(refusal).not.toBeInTheDocument();
  await button("Remove svc-live from the workspace").click();
  await expect.element(repositories).not.toMatchTextContent("svc-live");
  await expect.element(repositories).toMatchTextContent("shared");

  await button("Remove workspace").click();
  await expect.element(confirmation).toMatchTextContent("Reports");
  await expect
    .element(confirmation)
    .toMatchTextContent(
      "folders stay where they are, and no file in them is changed or deleted",
    );
  await confirmation
    .getByRole("button", {
      name: "Remove workspace",
    })
    .click();
  await expect.element(workspaces).not.toMatchTextContent("Reports");
  await expect.element(heading("Tools")).toHaveFocus();
  expect(host.asked).toEqual([
    ["workspace.rename", { workspace: services.id, name: "Tools" }],
    ["workspace.rename", { workspace: services.id, name: "Reports" }],
    ["workspace.drop", { repository: missingSvcLive.id }],
    ["workspace.remove", { workspace: services.id }],
  ]);
});

test("the workspace that is open is the one shown first", async () => {
  showManage([], {
    "workspace.list": () => workspaceList([services, tools], [], tools.id),
  });
  await expect.element(heading("Tools")).toBeVisible();
  const entries = workspaces.getByRole("button");
  expect(entries.elements().map(({ textContent }) => textContent)).toEqual([
    "Services2 folders",
    "Tools0 folders",
  ]);
  await expect.element(entries.nth(1)).toHaveAttribute("aria-current", "true");
  await entries.nth(0).click();
  await expect.element(heading("Services")).toBeVisible();
  await expect.element(entries.nth(0)).toHaveAttribute("aria-current", "true");
  await expect.element(entries.nth(1)).not.toHaveAttribute("aria-current");
});

test("the workspace shown is opened", async () => {
  const { asked } = showManage([services, tools]);
  await entry("Tools").click();
  await button("Open workspace").click();
  expect(asked).toEqual([["workspace.open", { workspace: tools.id }]]);
});

test("only a missing folder is located, and both are removed", async () => {
  showManage([services]);
  await expect.element(button("Locate svc-live")).toBeVisible();
  const [first, second] = folders.getByRole("listitem").elements();
  expect(first?.textContent).toContain("/code/shared");
  expect(second?.textContent).toContain("/code/svc-live can't be found");
  await expect
    .element(button("Remove svc-live from the workspace"))
    .toBeVisible();
  await expect
    .element(button("Remove shared from the workspace"))
    .toBeVisible();
  await expect.element(button("Locate shared")).not.toBeInTheDocument();
});

test("a folder's path is short to see, and full to point at and to hear", async () => {
  const path = "/Users/a/code/shared";
  const shownPath = "~/code/shared";
  showManage([{ ...services, repositories: [{ ...shared, path, shownPath }] }]);
  const seen = page.getByTitle(path);
  await expect.element(seen).toHaveTextContent(shownPath);
  const heard = folders.element().cloneNode(true) as Element;
  heard.querySelector("[aria-hidden=true][title]")?.remove();
  expect(heard.textContent).toContain(path);
  expect(heard.textContent).not.toContain(shownPath);
  getSelection()?.selectAllChildren(
    seen.element().closest(".folder-path") as Element,
  );
  expect(getSelection()?.toString()).toBe(shownPath);
});

test("notes and paths are 12 px", async () => {
  showManage([services]);
  await expect.element(folders).toBeVisible();
  for (const selector of ["small", ".folder-path"]) {
    const element = document.querySelector(selector) as Element;
    expect.soft(getComputedStyle(element).fontSize, selector).toBe("12px");
  }
});

test("the button that removes a folder says that no file is deleted", async () => {
  showManage([services]);
  await expect
    .element(button("Remove shared from the workspace"))
    .toHaveAccessibleDescription(
      "Your folders stay where they are, also those you remove from the workspace. Nothing here changes or deletes a file in them.",
    );
});

test("a missing repository is located", async () => {
  const found = [services];
  const { asked } = showManage(found, {
    "workspace.locate": () => {
      const located: typeof shared = { ...missingSvcLive, state: "present" };
      found[0] = { ...services, repositories: [shared, located] };
      return { ok: true, value: located };
    },
  });
  await button("Locate svc-live").click();
  await expect.element(button("Locate svc-live")).not.toBeInTheDocument();
  await expect.element(heading("Services")).toHaveFocus();
  expect(asked).toEqual([
    ["workspace.locate", { repository: missingSvcLive.id }],
  ]);
});

test("a repository is removed", async () => {
  const found = [services];
  const { asked } = showManage(found, {
    "workspace.drop": () => {
      found[0] = { ...services, repositories: [shared] };
      return { ok: true, value: undefined };
    },
  });
  await button("Remove svc-live from the workspace").click();
  await expect
    .element(button("Remove svc-live from the workspace"))
    .not.toBeInTheDocument();
  await expect.element(heading("Services")).toHaveFocus();
  await expect.element(folders).toMatchTextContent("shared");
  expect(asked).toEqual([
    ["workspace.drop", { repository: missingSvcLive.id }],
  ]);
});

test("a folder is added to the workspace shown", async () => {
  const found = [tools];
  const { asked } = showManage(found, {
    "workspace.add": () => {
      found[0] = { ...tools, repositories: [shared] };
      return { ok: true, value: shared };
    },
  });
  await button("Choose a folder to add").click();
  await expect.element(folders).toMatchTextContent("shared");
  expect(asked).toEqual([["workspace.add", { workspace: tools.id }]]);
});

test("a refused request says why until the next one works", async () => {
  const replies: ReturnType<LiveAnswers["workspace.add"]>[] = [
    { ok: false, error: refused },
    { ok: true, value: null },
  ];
  showManage([services], {
    "workspace.add": () => replies.shift() ?? { ok: true, value: null },
  });
  await button("Choose a folder to add").click();
  await expect.element(alert).toMatchTextContent(refused.message);
  await button("Choose a folder to add").click();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
});

test("the first workspace is named and then shown", async () => {
  const found: Workspace[] = [];
  const { asked } = showManage(found, {
    "workspace.create": () => {
      found.push(services, tools);
      return { ok: true, value: tools };
    },
  });
  await expect.element(nameField).toHaveFocus();
  await expect.element(alert).toBeEmptyDOMElement();
  await expect.element(button("Cancel")).not.toBeInTheDocument();
  await expect.element(button("New workspace")).not.toBeInTheDocument();
  await userEvent.keyboard("Tools{Enter}");
  await expect.element(heading("Tools")).toHaveFocus();
  await expect.element(button("Choose a folder to add")).toBeVisible();
  expect(asked).toEqual([["workspace.create", { name: "Tools" }]]);
});

test("a workspace that can't be created keeps the name typed", async () => {
  showManage([services], {
    "workspace.create": () => ({ ok: false, error: refused }),
  });
  await button("New workspace").click();
  await nameField.fill("Tools");
  await button("Create workspace").click();
  await expect.element(alert).toMatchTextContent(refused.message);
  await expect.element(nameField).toHaveValue("Tools");
});

test("a name that is refused is typed anew without a click", async () => {
  const { asked } = showManage([services], {
    "workspace.create": () => ({ ok: false, error: taken }),
    "workspace.rename": () => ({ ok: false, error: taken }),
  });
  await button("Rename").click();
  await newName.fill("Tools");
  await button("Save").click();
  await expect.element(alert).toMatchTextContent(taken.message);
  await expect.element(newName).toHaveFocus();
  await userEvent.keyboard(" 2{Enter}");
  await expect.element(newName).toHaveFocus();

  await button("New workspace").click();
  await nameField.fill("Tools");
  await button("Create workspace").click();
  await expect.element(nameField).toHaveFocus();
  await userEvent.keyboard(" 3{Enter}");
  await expect
    .poll(() => asked)
    .toEqual([
      ["workspace.rename", { workspace: services.id, name: "Tools" }],
      ["workspace.rename", { workspace: services.id, name: "Tools 2" }],
      ["workspace.create", { name: "Tools" }],
      ["workspace.create", { name: "Tools 3" }],
    ]);
});

test("a refused name takes no focus back from where it went", async () => {
  const answered = Promise.withResolvers<{ ok: false; error: HostError }>();
  showManage([services, tools], {
    "workspace.rename": () => answered.promise,
  });
  await button("Rename").click();
  await newName.fill("Tools");
  await button("Save").click();
  (entry("Tools").element() as HTMLElement).focus();
  answered.resolve({ ok: false, error: taken });
  await expect.element(alert).toMatchTextContent(taken.message);
  await expect.element(entry("Tools")).toHaveFocus();
});

test("a workspace that shows by itself takes no focus from nowhere", async () => {
  const found = [services, tools];
  const host = showManage(found);
  await entry("Services").click();
  (entry("Services").element() as HTMLElement).blur();
  found.shift();
  host.tell("workspace.changed", { ...nothing, dropped: [shared.id] });
  await expect.element(heading("Tools")).toBeVisible();
  // The focus would be given only after the workspace is drawn.
  await new Promise((later) => setTimeout(later, 100));
  expect(document.activeElement).toBe(document.body);
});

test("a blank name is not sent", async () => {
  const first = showManage([]);
  await nameField.fill("  ");
  await button("Create workspace").click();
  expect(first.asked).toEqual([]);
});

test("a blank new name is not sent", async () => {
  const { asked } = showManage([services]);
  await button("Rename").click();
  await newName.fill("  ");
  await button("Save").click();
  expect(asked).toEqual([]);
});

test("another workspace is chosen, and naming one is called off", async () => {
  showManage([services, tools]);
  await expect.element(folders).toMatchTextContent("shared");
  await entry("Tools").click();
  await expect.element(page.getByText("shared")).not.toBeInTheDocument();
  await button("New workspace").click();
  await expect.element(nameField).toHaveFocus();
  await expect
    .element(button("Choose a folder to add"))
    .not.toBeInTheDocument();
  await button("Cancel").click();
  await expect.element(heading("Tools")).toHaveFocus();
  await button("New workspace").click();
  await userEvent.keyboard("{Escape}");
  await expect.element(heading("Tools")).toHaveFocus();
  await button("New workspace").click();
  await entry("Services").click();
  await expect.element(heading("Services")).toBeVisible();
});

test("another workspace is created and shown", async () => {
  const found = [services];
  showManage(found, {
    "workspace.create": () => {
      found.push(tools);
      return { ok: true, value: tools };
    },
  });
  await button("New workspace").click();
  await nameField.fill("Tools");
  await button("Create workspace").click();
  await expect.element(heading("Tools")).toHaveFocus();
  await expect.element(button("Create workspace")).not.toBeInTheDocument();
});

test("a workspace that can't be read is reported beside the others", async () => {
  showManage([], {
    "workspace.list": () => workspaceList([services], unreadable),
    "workspace.add": () => ({ ok: false, error: refused }),
  });
  await expectReportedBeside(folders);
  await button("Choose a folder to add").click();
  await expect.element(alert).toMatchTextContent(refused.message);
  await expectReportedBeside(folders);
});

test("a list that can't be read says why until it is read again", async () => {
  showManage([], listUnreadTwice());
  await expectListRefused();
  await expect.element(button("Create workspace")).not.toBeInTheDocument();
  await expect.element(button("New workspace")).not.toBeInTheDocument();
  await expectReadAgain(heading("Services"));
});

test("a refusal and a list that fails after it are both shown", async () => {
  const replies = [workspaceList([services])];
  showManage([], {
    "workspace.list": () => replies.shift() ?? { ok: false, error: unread },
    "workspace.add": () => ({ ok: false, error: refused }),
  });
  await button("Choose a folder to add").click();
  await expect.element(button("Try again")).toBeVisible();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await expect.element(page.getByText(unread.message)).toBeVisible();
  await expect.element(folders).toMatchTextContent("shared");
});

test("a folder that didn't answer can be asked again", async () => {
  const lists = [workspaceList([services], [unread])];
  showManage([], {
    "workspace.list": () => lists.shift() ?? workspaceList([services]),
  });
  await expect.element(alert).toMatchTextContent(unread.message);
  await button("Try again").click();
  await expect.element(alert).toMatchTextContent(/^$/);
  await expect.element(button("Try again")).not.toBeInTheDocument();
});

test("a workspace file that must be corrected first offers no new try", async () => {
  showManage([], {
    "workspace.list": () => workspaceList([services], [refused]),
  });
  await expect.element(alert).toMatchTextContent(refused.message);
  await expect.element(button("Try again")).not.toBeInTheDocument();
});

test("a refusal that a workspace's problem already says shows once", async () => {
  showManage([], {
    "workspace.list": () => workspaceList([services], [refused]),
    "workspace.add": () => ({ ok: false, error: refused }),
    "workspace.drop": () => ({
      ok: false,
      error: { ...refused, message: "Not removed." },
    }),
  });
  await button("Remove shared from the workspace").click();
  await expect.element(page.getByText("Not removed.")).toBeVisible();
  await button("Choose a folder to add").click();
  await expect.element(page.getByText("Not removed.")).not.toBeInTheDocument();
  expect(page.getByText(refused.message).elements()).toHaveLength(1);
});

test("the name field is next once a list read again is empty", async () => {
  const replies = [{ ok: false, error: refused } as const];
  showManage([], {
    "workspace.list": () => replies.shift() ?? workspaceList([]),
  });
  await button("Try again").click();
  await expect.element(nameField).toHaveFocus();
});

test("a request keeps the focus, and no other is sent meanwhile", async () => {
  const { asked, pickNothing } = showWithSlowPicker();
  const add = button("Choose a folder to add");
  await add.click();
  await expect.element(whole()).toHaveAttribute("aria-busy", "true");
  await expect.element(add).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await button("Remove shared from the workspace").click({ force: true });
  await add.click({ force: true });
  pickNothing();
  await expect.element(whole()).toHaveAttribute("aria-busy", "false");
  await expect.element(add).toHaveFocus();
  expect(asked).toEqual([["workspace.add", { workspace: services.id }]]);
});

test("a name that is sent twice makes one workspace", async () => {
  const created = Promise.withResolvers<void>();
  const { asked } = showManage([services], {
    "workspace.create": async () => {
      await created.promise;
      return { ok: true, value: tools };
    },
  });
  await button("New workspace").click();
  await userEvent.keyboard("Tools{Enter}");
  await expect.element(whole()).toHaveAttribute("aria-busy", "true");
  await userEvent.keyboard("{Enter}");
  created.resolve();
  await expect.element(whole()).toHaveAttribute("aria-busy", "false");
  expect(asked).toEqual([["workspace.create", { name: "Tools" }]]);
});

test("a request that breaks off says so and leaves the page usable", async () => {
  const { asked } = showManage([services], { "workspace.add": breakOff });
  await expectUsable(button("Choose a folder to add"), asked);
});

test("a list that breaks off says so and is read again", async () => {
  let broken = true;
  showManage([], {
    "workspace.list": () => {
      if (broken) throw new Error("no answer");
      return workspaceList([services]);
    },
  });
  await expect.element(alert).toMatchTextContent("no answer");
  broken = false;
  await button("Try again").click();
  await expect.element(heading("Services")).toBeVisible();
});

test("a rename that fails keeps the name typed, and can be called off", async () => {
  showManage([services], {
    "workspace.rename": () => ({ ok: false, error: unread }),
  });
  await button("Rename").click();
  await expect.element(newName).toHaveFocus();
  await expect.element(newName).toHaveValue("Services");
  await newName.fill("Reports");
  await button("Save").click();
  await expect.element(alert).toMatchTextContent(unread.message);
  await expect.element(newName).toHaveValue("Reports");
  await newName.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(heading("Services")).toBeVisible();
  await expect.element(button("Rename")).toHaveFocus();
  await button("Rename").click();
  await expect.element(newName).toHaveValue("Services");
  await button("Cancel").click();
  await expect.element(button("Rename")).toHaveFocus();
});

test("typing a new name replaces the old one", async () => {
  const { asked } = showManage([services]);
  await button("Rename").click();
  await expect.element(newName).toHaveFocus();
  await userEvent.keyboard("Reports{Enter}");
  await expect.element(button("Rename")).toHaveFocus();
  expect(asked).toEqual([
    ["workspace.rename", { workspace: services.id, name: "Reports" }],
  ]);
});

test("a removal is sent only once it's confirmed", async () => {
  const { asked } = showManage([services]);
  await button("Remove workspace").click();
  const cancel = confirmation.getByRole("button", { name: "Cancel" });
  await expect.element(cancel).toHaveFocus();
  await expect
    .element(
      page.getByRole("dialog", { name: "Remove the workspace Services?" }),
    )
    .toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(confirmation).not.toBeInTheDocument();
  await expect.element(button("Remove workspace")).toHaveFocus();
  await button("Remove workspace").click();
  await cancel.click();
  await expect.element(confirmation).not.toBeInTheDocument();
  await expect.element(button("Remove workspace")).toHaveFocus();
  expect(asked).toEqual([]);
});

test("a removal confirmed during another request waits until it can be sent", async () => {
  const { asked, pickNothing } = showWithSlowPicker();
  await button("Choose a folder to add").click();
  await button("Remove workspace").click();
  const remove = confirmation.getByRole("button", {
    name: "Remove workspace",
  });
  await expect.element(remove).toBeDisabled();
  (remove.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(remove).toHaveFocus();
  pickNothing();
  await expect.element(remove).toBeEnabled();
  await expect.element(remove).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(confirmation).not.toBeInTheDocument();
  expect(asked).toEqual([
    ["workspace.add", { workspace: services.id }],
    ["workspace.remove", { workspace: services.id }],
  ]);
});

test("a removal that fails says why and keeps the workspace", async () => {
  showManage([services], {
    "workspace.remove": () => ({ ok: false, error: unread }),
  });
  await button("Remove workspace").click();
  await confirmation
    .getByRole("button", {
      name: "Remove workspace",
    })
    .click();
  await expect.element(alert).toMatchTextContent(unread.message);
  await expect.element(heading("Services")).toBeVisible();
  await expect.element(button("Remove workspace")).toHaveFocus();
});

test("after the last workspace is removed the next one is named", async () => {
  const found = [tools];
  showManage(found, {
    "workspace.remove": () => {
      found.pop();
      return { ok: true, value: undefined };
    },
  });
  await button("Remove workspace").click();
  await confirmation
    .getByRole("button", {
      name: "Remove workspace",
    })
    .click();
  await expect.element(nameField).toHaveFocus();
});

test("a change made elsewhere is shown without being asked for", async () => {
  const found = [services, tools];
  const host = showManage(found);
  await expect.element(heading("Services")).toBeVisible();
  found[0] = { ...services, name: "Reports" };
  host.tell("workspace.changed", nothing);
  await expect.element(heading("Reports")).toBeVisible();
});

test("the page opens at the folder asked for, each time it is asked", async () => {
  openAt(missingSvcLive.id);
  const found = [tools, services];
  showManage(found, {
    "workspace.drop": () => {
      found[1] = { ...services, repositories: [shared] };
      return { ok: true, value: undefined };
    },
  });
  const missing = folders.getByRole("listitem").nth(1);
  await expect.element(heading("Services")).toBeVisible();
  await expect.element(missing).toHaveFocus();
  await expect.element(missing).toMatchTextContent("svc-live");
  await entry("Tools").click();
  await expect.element(heading("Tools")).toBeVisible();
  await button("New workspace").click();
  await expect.element(nameField).toHaveFocus();
  openAt(missingSvcLive.id);
  await expect.element(missing).toHaveFocus();
  await expect.element(nameField).not.toBeInTheDocument();
  await button("Remove svc-live from the workspace").click();
  await expect
    .element(button("Remove svc-live from the workspace"))
    .not.toBeInTheDocument();
  await expect.element(heading("Services")).toBeVisible();
});

test("a folder asked for closes the confirmation of a removal", async () => {
  const { asked } = showManage([services]);
  await button("Remove workspace").click();
  await expect.element(confirmation).toBeVisible();
  openAt(missingSvcLive.id);
  await expect.element(confirmation).not.toBeInTheDocument();
  await expect.element(folders.getByRole("listitem").nth(1)).toHaveFocus();
  expect(asked).toEqual([]);
});

test("a folder asked for that is gone leaves the page as it is", async () => {
  openAt(tools.id);
  showManage([services]);
  await expect.element(heading("Services")).toBeVisible();
});

const many = Array.from({ length: 100 }, (_, index) => ({
  ...tools,
  id: `6f0f2f0e-55a5-4c0e-9a55-${String(index).padStart(12, "0")}`,
  name: `Workspace ${index}`,
}));

test("a hundred workspaces scroll, with the one shown in sight", async () => {
  await page.viewport(820, 540);
  showManage([], {
    "workspace.list": () => workspaceList(many, [], many[80]?.id),
  });
  await expect.element(entry("Workspace 80")).toBeInViewport({ ratio: 1 });
  await expect.element(button("New workspace")).toBeInViewport({ ratio: 1 });
  await expect.element(button("Open workspace")).toBeInViewport({ ratio: 1 });
});

test("a hundred folders scroll, and the window doesn't", async () => {
  await page.viewport(820, 540);
  const repositories = many.map(({ id }) => ({ ...shared, id }));
  showManage([{ ...services, repositories }]);
  await expect.element(heading("Services")).toBeVisible();
  const main = page.getByRole("main").element();
  expect(main.scrollHeight).toBeGreaterThan(main.clientHeight);
  expect(document.documentElement.scrollHeight).toBe(540);
});

test.each([820, 480, 320])(
  "long names and paths stay in a window %i wide",
  async (width) => {
    await page.viewport(width, 540);
    const name = "reports-of-every-quarter".repeat(8);
    const long = (each: Repository) => {
      const path = `/code/${name}/${each.name}/${name}`;
      return { ...each, name, path, shownPath: path };
    };
    const repositories = services.repositories.map(long);
    showManage([{ ...services, name, repositories }]);
    await expect.element(heading(name)).toBeVisible();
    const main = page.getByRole("main").element();
    expect(main.scrollWidth).toBe(main.clientWidth);
    expect(document.documentElement.scrollWidth).toBe(width);
    for (const each of page.getByRole("button").elements()) {
      const { left, right } = each.getBoundingClientRect();
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(width);
    }
    await expect
      .element(button(`Remove shared/${name} from the workspace`))
      .toBeVisible();
  },
);

test.each(["light", "dark"])("text is readable in %s", async (scheme) => {
  showIn(scheme);
  await reduceMotion();
  showManage([services], {
    "workspace.add": () => ({ ok: false, error: refused }),
  });
  const readable = (...expected: string[]) => {
    const texts = textsInSight();
    expect(texts.map(({ text }) => text)).toEqual(
      expect.arrayContaining(expected),
    );
    expect(texts.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
  };
  await button("Choose a folder to add").click();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  readable("shared", "/code/shared", "2 folders", "Locate…", refused.message);
  await button("Remove workspace").click();
  await expect.element(confirmation).toBeVisible();
  readable("Remove the workspace Services?", "Cancel", "Remove workspace");
  await confirmation.getByRole("button", { name: "Cancel" }).click();
  await button("New workspace").click();
  readable("Name the workspace", "Create workspace", "Cancel");
});

test("folders of the same name are located and removed by the ends of their paths", async () => {
  const path = "/gone/shared";
  const twin = { ...missingSvcLive, name: shared.name, path, shownPath: path };
  showManage([{ ...services, repositories: [shared, twin] }]);
  await expect
    .element(button("Remove code/shared from the workspace"))
    .toBeVisible();
  await expect
    .element(button("Remove gone/shared from the workspace"))
    .toBeVisible();
  await expect.element(button("Locate gone/shared")).toBeVisible();
});

import { expect, onTestFinished, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  HostError,
  Library,
  Params,
  Repository,
} from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import {
  type LiveAnswers,
  missingSvcLive,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import { button, row, showFiles } from "../support/shown-files.tsx";
import { workspaceList } from "../support/workspace-list.ts";

const OUTSIDE = "/code/libs/report";
const refused: HostError = { category: "validation", message: "Not there." };

function library(name: string, localPath: string | null): Library {
  return {
    name,
    version: "1.0.0",
    direct: true,
    standard: false,
    root: "/code/shared/.venv",
    files: [`${name}.py`],
    localPath,
  };
}

const report = library("report", OUTSIDE);
const added: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c007",
  name: "report",
  path: OUTSIDE,
  shownPath: OUTSIDE,
};

const section = button("Libraries of shared");
const entries = page
  .getByRole("list", { name: "Libraries of shared from outside the workspace" })
  .getByRole("listitem");
const add = button("Add to the workspace: report");

/**
 * Shows the libraries of a repository, whose workspace gets the folder that is
 * asked for.
 */
async function showLibraries(
  found: Library[],
  answers: Partial<LiveAnswers> = {},
) {
  const repositories = [shared, missingSvcLive];
  const asked: Params<"workspace.addLibrary">[] = [];
  const host = await showFiles(
    { "main.py": "" },
    {
      "workspace.list": () =>
        workspaceList([{ ...services, repositories: [...repositories] }]),
      "workspace.addLibrary": (params) => {
        asked.push(params);
        repositories.push(added);
        return { ok: true, value: added };
      },
      "libraries.list": () => ({ ok: true, value: { found, problems: [] } }),
      ...answers,
    },
  );
  await section.click();
  const tellAdded = () => {
    repositories.push(added);
    host.tell("workspace.changed", { dropped: [], located: [] });
  };
  const listings = () =>
    host.asked.filter(([name]) => name === "libraries.list").length;
  return { host, asked, tellAdded, listings };
}

test("one press adds the folder of a library, and shows its files", async () => {
  const { asked } = await showLibraries([report]);
  await expect
    .element(entries)
    .toMatchTextContent(
      `report 1.0.0 comes from a folder outside the workspace:${OUTSIDE}`,
    );
  await userEvent.keyboard("{Tab}");
  await expect.element(add).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(button("report")).toHaveFocus();
  await expect
    .element(button("report"))
    .toHaveAttribute("aria-expanded", "true");
  await expect
    .element(page.getByRole("tree", { name: "Files of report" }))
    .toBeVisible();
  await expect.element(entries).not.toBeInTheDocument();
  await expect.element(section).toBeVisible();
  expect(asked).toEqual([
    { repository: shared.id, library: "report", path: OUTSIDE },
  ]);
});

test("only a folder outside the workspace is offered, and each once", async () => {
  await showLibraries([
    library("published", null),
    library("own", shared.path),
    library("member", `${shared.path}/libs/member`),
    library("of-a-missing-one", `${missingSvcLive.path}/part`),
    library("beside", `${shared.path}-beside`),
    library("above", "/code"),
    report,
    library("report-rs", OUTSIDE),
  ]);
  await expect.element(row("published 1.0.0")).toBeVisible();
  const names = () =>
    entries.elements().map(({ textContent }) => textContent.split(" ")[0]);
  await expect.poll(names).toEqual(["beside", "above", "report"]);
});

test("nothing is outside a workspace that holds the whole disk", async () => {
  const disk = { ...added, name: "disk", path: "/" };
  await showLibraries([report], {
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [shared, disk] }]),
  });
  await expect.element(row("report 1.0.0")).toBeVisible();
  await expect.element(entries).not.toBeInTheDocument();
});

test("the path shows where it leads, whatever is in it", async () => {
  const path = `/code/א/ב/a\u202Eb  c/${"long".repeat(60)}/end `;
  document.documentElement.dir = "rtl";
  onTestFinished(() => document.documentElement.removeAttribute("dir"));
  await showLibraries([
    { ...library("re\u200Bport", path), version: "1\u202E0" },
  ]);
  const shown = `/code/א/ב/a\\u{202E}b \\u{20}c/${"long".repeat(60)}/end\\u{20}`;
  const element = page.getByText("/code/", { exact: false }).last();
  await expect.element(element).toBeVisible();
  const whole = document.querySelector(".outside-library .folder-path");
  expect(whole?.textContent).toBe(shown);
  await expect
    .element(button("Add to the workspace: re\\u{200B}port"))
    .toBeVisible();
  await expect
    .element(entries)
    .toMatchTextContent("re\\u{200B}port 1\\u{202E}0 comes from");
  await expect
    .element(button("Add to the workspace: re\\u{200B}port"))
    .toHaveAccessibleDescription(shown);
  const parts = [...(whole as Element).querySelectorAll("bdi")].map((part) =>
    part.getBoundingClientRect(),
  );
  const [, alef, bet] = parts as DOMRect[];
  expect(alef?.right).toBeLessThanOrEqual(bet?.left ?? 0);
  const box = (whole as Element).getBoundingClientRect();
  for (const { left, right } of parts) {
    expect(left).toBeGreaterThanOrEqual(box.left);
    expect(right).toBeLessThanOrEqual(box.right + 0.5);
  }
  expect((whole as Element).scrollHeight).toBe((whole as Element).clientHeight);
});

test("a refused folder says why, and the libraries are listed again", async () => {
  const { listings } = await showLibraries([report], {
    "workspace.addLibrary": () => ({ ok: false, error: refused }),
  });
  await add.click();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await expect.poll(listings).toBe(2);
  await expect.element(add).toHaveFocus();
  await add.click();
  await expect.poll(listings).toBe(3);
});

async function leadsNowhereOnceAdded(tellAdded: () => void) {
  tellAdded();
  await expect.element(entries).not.toBeInTheDocument();
  await expect.element(section).toHaveFocus();
  await expect
    .element(button("report"))
    .toHaveAttribute("aria-expanded", "false");
}

test("a folder that was refused and is added elsewhere leads nowhere", async () => {
  const { listings, tellAdded } = await showLibraries([report], {
    "workspace.addLibrary": () => ({ ok: false, error: refused }),
  });
  await add.click();
  await expect.poll(listings).toBe(2);
  await expect.element(add).toHaveFocus();
  await leadsNowhereOnceAdded(tellAdded);
});

test("a double click adds one folder, though the next one takes its place", async () => {
  const other = library("zebra", "/code/zebra");
  const { asked } = await showLibraries([report, other]);
  const next = button("Add to the workspace: zebra");
  await add.dblClick({ delay: 60 });
  await expect.element(add).not.toBeInTheDocument();
  await expect.element(next).toBeVisible();
  expect(asked.map(({ library }) => library)).toEqual(["report"]);
  (next.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => asked.length).toBe(2);
});

test("a later click adds the next folder", async () => {
  const other = library("zebra", "/code/zebra");
  const { asked } = await showLibraries([report, other]);
  await add.click();
  await expect.element(add).not.toBeInTheDocument();
  await button("Add to the workspace: zebra").click();
  await expect
    .poll(() => asked.map(({ library }) => library))
    .toEqual(["report", "zebra"]);
});

test("a second press while the first is under way asks nothing", async () => {
  const answer = Promise.withResolvers<void>();
  const asked: unknown[] = [];
  await showLibraries([report], {
    "workspace.addLibrary": async (params) => {
      asked.push(params);
      await answer.promise;
      return { ok: false, error: refused };
    },
  });
  await add.click();
  await userEvent.keyboard("{Enter}");
  answer.resolve();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  expect(asked).toHaveLength(1);
});

test("a folder that another window adds takes the focus nowhere far", async () => {
  const { tellAdded } = await showLibraries([report]);
  await userEvent.keyboard("{Tab}");
  await expect.element(add).toHaveFocus();
  await leadsNowhereOnceAdded(tellAdded);
});

test("the focus stays where the user took it meanwhile", async () => {
  const answer = Promise.withResolvers<void>();
  const repositories = [shared];
  await showLibraries([report], {
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [...repositories] }]),
    "workspace.addLibrary": async () => {
      await answer.promise;
      repositories.push(added);
      return { ok: true, value: added };
    },
  });
  await add.click();
  await section.click();
  await section.click();
  answer.resolve();
  await expect.element(button("report")).toBeVisible();
  await expect.element(section).toHaveFocus();
});

test("a folder that is added after the focus was given up leads nowhere", async () => {
  const answer = Promise.withResolvers<void>();
  const repositories = [shared];
  await showLibraries([report], {
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [...repositories] }]),
    "workspace.addLibrary": async () => {
      await answer.promise;
      repositories.push(added);
      return { ok: true, value: added };
    },
  });
  await add.click();
  (add.element() as HTMLElement).blur();
  answer.resolve();
  await expect
    .element(button("report"))
    .toHaveAttribute("aria-expanded", "false");
  expect(document.activeElement).toBe(document.body);
});

test("an answer after the workspace was switched leads nowhere", async () => {
  const answer = Promise.withResolvers<void>();
  let found = [services, tools];
  const { host } = await showLibraries([report], {
    "workspace.list": () => workspaceList(found),
    "workspace.addLibrary": async () => {
      await answer.promise;
      return { ok: true, value: added };
    },
  });
  await add.click();
  found = [tools, { ...services, repositories: [shared, added] }];
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(section).not.toBeInTheDocument();
  answer.resolve();
  await expect
    .poll(() => document.querySelector(".app")?.ariaBusy)
    .toBe("false");
  found = [{ ...services, repositories: [shared, added] }, tools];
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect
    .element(button("report"))
    .toHaveAttribute("aria-expanded", "false");
});

test.each(["light", "dark"])("the entry is readable in %s", async (scheme) => {
  showIn(scheme);
  await showLibraries([report]);
  await expect.element(add).toBeVisible();
  const texts = textsInSight();
  expect(texts.map(({ text }) => text)).toContain("Add to the workspace");
  expect(texts.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
});

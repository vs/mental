import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  HostError,
  Libraries,
  Library,
  Reply,
  Repository,
} from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import {
  type LiveAnswers,
  missingSvcLive,
  services,
  shared,
} from "../support/recorded-host.ts";
import {
  button,
  panel,
  row,
  showFiles,
  shownTab,
  tab,
  tellChanged,
} from "../support/shown-files.tsx";
import { workspaceList } from "../support/workspace-list.ts";

const SITE = "/code/shared/.venv/lib/python3.13/site-packages";
const STANDARD = "/uv/python/cpython-3.13/lib/python3.13";
const refused: HostError = { category: "unavailable", message: "No access." };
const unsynced = {
  message: "There is no environment.",
  command: "uv sync",
  asksTrust: false,
  cargoMessage: null,
};

function library(name: string, more: Partial<Library> = {}): Library {
  return {
    name,
    version: "1.0.0",
    direct: true,
    standard: false,
    root: SITE,
    files: [`${name}-1.0.0.dist-info/METADATA`, `${name}/__init__.py`],
    localPath: null,
    ...more,
  };
}

const python = library("Python", {
  version: "3.13.0",
  direct: false,
  standard: true,
  root: STANDARD,
  files: ["json/decoder.py", "os.py"],
});
const everyKind = [
  library("alib"),
  library("blib", { direct: false }),
  library("clib", { direct: false }),
  python,
];

const listed = (...found: Library[]): Reply<Libraries> => ({
  ok: true,
  value: { found, problems: [] },
});
const troubled: Reply<Libraries> = {
  ok: true,
  value: { found: [], problems: [unsynced] },
};
const holding = (...repositories: Repository[]): Partial<LiveAnswers> => ({
  "workspace.list": () => workspaceList([{ ...services, repositories }]),
});

const text = (held: string) =>
  ({
    ok: true,
    value: { kind: "text", text: held, highlight: true },
  }) as const;

const missingShared = { ...shared, state: "missing" as const };
const other = { ...shared, id: missingSvcLive.id, name: "other" };

const section = button("Libraries of shared");
const tree = page.getByRole("tree", { name: "Libraries of shared" });
const rows = tree.getByRole("treeitem");
const names = () => rows.elements().map(({ textContent }) => textContent);
const waiting = page.getByText("Listing libraries");

async function showLibraries(
  list: LiveAnswers["libraries.list"],
  answers: Partial<LiveAnswers> = {},
) {
  const host = await showFiles(
    { "main.py": "" },
    {
      "files.read": ({ path }) => text(`# ${path}`),
      "libraries.list": list,
      ...answers,
    },
  );
  await section.click();
  return host;
}

test("a repository's libraries are listed below its files", async () => {
  await showLibraries(() => listed(...everyKind));
  await expect.element(section).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(names)
    .toEqual(["alib 1.0.0", "Indirect", "Standard library"]);
  await expect
    .element(row("Indirect"))
    .toHaveAttribute("aria-expanded", "false");
  await row("Indirect").click();
  await expect.element(row("blib 1.0.0")).toBeVisible();
  await expect.element(row("clib 1.0.0")).toBeVisible();
  await section.click();
  await expect.element(tree).not.toBeInTheDocument();
});

test("two libraries with one name and version have a folder each", async () => {
  const regex = (root: string, file: string) =>
    library("regex", { version: "1.0.0", root, files: [file] });
  const found = [regex("/py", "one.py"), regex("/rs", "two.rs")];
  await showLibraries(() => listed(...found));
  await expect.poll(names).toEqual(["regex 1.0.0", "regex 1.0.0 (2)"]);
  await row("regex 1.0.0 (2)").click();
  await row("two.rs").click();
  await expect.element(panel).toMatchTextContent("# /rs/two.rs");
});

test("a section of one library is a section still", async () => {
  await showLibraries(() => listed(library("blib", { direct: false }), python));
  await expect.poll(names).toEqual(["Indirect", "Standard library"]);
  for (const name of ["Indirect", "Standard library"]) {
    await expect.element(row(name)).toHaveAttribute("aria-expanded", "false");
    await row(name).click();
  }
  await expect
    .poll(names)
    .toEqual(["Indirect", "blib 1.0.0", "Standard library", "Python 3.13.0"]);
});

test("a library's file opens as read-only library code", async () => {
  await showLibraries(() => listed(...everyKind));
  await row("alib 1.0.0").click();
  await row("alib").click();
  await row("__init__.py").click();
  const marked = tab("__init__.py read-only library code");
  await expect.element(marked).toHaveClass("temporary");
  await expect
    .element(marked)
    .toHaveAttribute("title", `${SITE}/alib/__init__.py`);
  await expect.element(marked).toMatchTextContent("read-only library code");
  await expect.element(panel).toMatchTextContent(`# ${SITE}/alib/__init__.py`);
  await expect
    .element(row("__init__.py"))
    .toHaveAttribute("aria-selected", "true");
  await row("__init__.py").dblClick();
  await expect.element(marked).not.toHaveClass("temporary");
  await row("main.py").click();
  await expect.element(shownTab).toHaveAccessibleName("main.py");
});

test("a name in a library's file has its menu too", async () => {
  const host = await showLibraries(() => listed(...everyKind), {
    "files.read": () => text("name = 1"),
  });
  await row("alib 1.0.0").click();
  await row("alib").click();
  await row("__init__.py").click();
  await panel
    .getByText("name = 1", { exact: true })
    .click({ button: "right", position: { x: 15, y: 10 }, scroll: "none" });
  await page.getByRole("menuitem", { name: /^Go to declaration/ }).click();
  const place = { repository: shared.id, path: `${SITE}/alib/__init__.py` };
  await expect
    .poll(() => host.asked)
    .toContainEqual([
      "navigation.declaration",
      { ...place, line: 0, column: 0 },
    ]);
});

test("the header above a library's file outside the repository is its path", async () => {
  await showLibraries(() => listed(python));
  await row("Standard library").click();
  await row("Python 3.13.0").click();
  await row("os.py").click();
  const path = "uv / python / cpython-3.13 / lib / python3.13 / os.py";
  await expect.element(page.getByText(path, { exact: true })).toBeVisible();
});

test("the libraries are used from the keyboard", async () => {
  await showLibraries(() => listed(...everyKind));
  await expect.element(tree).toBeVisible();
  await expect.element(section).toHaveFocus();
  await userEvent.keyboard("{Tab}");
  await expect.element(tree).toHaveFocus();
  await userEvent.keyboard("{End}{ArrowRight}{End}{ArrowRight}");
  await expect.element(row("os.py")).toBeVisible();
  await userEvent.keyboard("{End}{Enter}");
  await expect
    .element(tab("os.py read-only library code"))
    .not.toHaveClass("temporary");
  await expect.element(tree).toHaveFocus();
});

test("a repository in no language has no libraries", async () => {
  await showFiles({ "a.txt": "" }, holding({ ...shared, languages: [] }));
  await expect.element(row("a.txt")).toBeVisible();
  await expect.element(section).not.toBeInTheDocument();
});

test("a slow answer for one repository doesn't hold back another", async () => {
  const slow = Promise.withResolvers<void>();
  await showLibraries(
    async ({ repository }) => {
      if (repository === shared.id) await slow.promise;
      return listed(library(repository === shared.id ? "late" : "early"));
    },
    holding(shared, other),
  );
  await expect.element(waiting).toBeVisible();
  await button("other").click();
  await button("Libraries of other").click();
  await expect.element(row("early 1.0.0")).toBeVisible();
  await expect.element(waiting).toBeVisible();
  slow.resolve();
  await expect.element(row("late 1.0.0")).toBeVisible();
  await expect.element(waiting).not.toBeInTheDocument();
});

test("a missing environment says what to run, until it is there", async () => {
  let answer = listed(...everyKind);
  const host = await showLibraries(() => answer);
  await expect.element(tree).toBeVisible();
  await userEvent.keyboard("{Tab}");
  answer = troubled;
  tellChanged(host, ".venv");
  const problem = page.getByRole("alert").filter({ hasText: unsynced.message });
  await expect.element(problem.getByText("uv sync")).toBeVisible();
  await expect.element(tree).not.toBeInTheDocument();
  await expect.element(section).toHaveFocus();
  await expect.element(row("main.py")).toBeVisible();
  answer = listed(python);
  tellChanged(host, ".venv/lib/python3.13/site-packages/a.py");
  await expect.element(row("Standard library")).toBeVisible();
  await expect.element(problem).not.toBeInTheDocument();
});

test("what was found is listed beside a problem without a command", async () => {
  const problem = {
    message: "uv.lock can't be read.",
    command: null,
    asksTrust: false,
    cargoMessage: null,
  };
  await showLibraries(() => ({
    ok: true,
    value: { found: [library("alib")], problems: [problem] },
  }));
  await expect.element(page.getByText(problem.message)).toBeVisible();
  await expect.element(row("alib 1.0.0")).toBeVisible();
  expect(document.querySelector(".unlisted code")).toBeNull();
});

test("libraries that can't be listed can be asked for again", async () => {
  let answer: Reply<Libraries> = { ok: false, error: refused };
  await showLibraries(() => answer);
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await expect.element(waiting).not.toBeInTheDocument();
  answer = listed(library("alib"));
  await button("List libraries of shared again").click();
  await expect.element(row("alib 1.0.0")).toBeVisible();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
  await expect.element(section).toHaveFocus();
});

/** Answers each request when the test says so. */
function heldAnswers() {
  const asked: PromiseWithResolvers<Reply<Libraries>>[] = [];
  const list = () => {
    const answer = Promise.withResolvers<Reply<Libraries>>();
    asked.push(answer);
    return answer.promise;
  };
  return { asked, list };
}

test("an answer that comes after its repository was removed is left", async () => {
  const found = [services];
  const { asked, list } = heldAnswers();
  const host = await showLibraries(list, {
    "workspace.list": () => workspaceList(found),
  });
  await expect.poll(() => asked.length).toBe(1);
  found[0] = { ...services, repositories: [] };
  host.tell("workspace.changed", { dropped: [shared.id], located: [] });
  await expect.element(section).not.toBeInTheDocument();
  found[0] = services;
  host.tell("workspace.changed", { dropped: [], located: [] });
  await button("shared").click();
  await expect.element(section).toHaveAttribute("aria-expanded", "false");
  await section.click();
  asked[0]?.resolve(listed(library("old")));
  await expect.poll(() => asked.length).toBe(2);
  await expect.element(waiting).toBeVisible();
  asked[1]?.resolve(listed(library("new")));
  await expect.element(row("new 1.0.0")).toBeVisible();
  await expect.element(row("old 1.0.0")).not.toBeInTheDocument();
});

test("an answer that comes after its repository was located is left", async () => {
  const found = [services];
  const { asked, list } = heldAnswers();
  const host = await showLibraries(list, {
    "workspace.list": () => workspaceList(found),
  });
  await expect.poll(() => asked.length).toBe(1);
  found[0] = { ...services, repositories: [missingShared] };
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(section).not.toBeInTheDocument();
  found[0] = services;
  host.tell("workspace.changed", { dropped: [], located: [shared.id] });
  await expect.element(section).toHaveAttribute("aria-expanded", "true");
  asked[0]?.resolve(listed(library("old")));
  await expect.poll(() => asked.length).toBe(2);
  await expect.element(waiting).toBeVisible();
  asked[1]?.resolve(listed(library("new")));
  await expect.element(row("new 1.0.0")).toBeVisible();
});

const environmentChanges = [
  "",
  "pyproject.toml",
  "uv.lock",
  ".venv",
  ".venv/x",
  "Cargo.toml",
  "crates/one/Cargo.toml",
  "Cargo.lock",
  "rust-toolchain",
  "rust-toolchain.toml",
  ".cargo",
  ".cargo/config",
  ".cargo/config.toml",
];

test("libraries are listed and read again when the environment changes", async () => {
  let lists = 0;
  const read: string[] = [];
  const count = () => {
    lists++;
    return listed(python);
  };
  const host = await showLibraries(count, {
    "files.read": ({ path }) => {
      read.push(path);
      return text(path);
    },
  });
  await row("Standard library").click();
  await row("Python 3.13.0").click();
  await row("os.py").click();
  const os = `${STANDARD}/os.py`;
  await expect.poll(() => read).toEqual([os]);
  for (const [index, path] of environmentChanges.entries()) {
    tellChanged(host, path);
    await expect.poll(() => lists).toBe(index + 2);
    await expect.poll(() => read).toHaveLength(index + 2);
  }
  tellChanged(
    host,
    "main.py",
    "docs/uv.lock",
    ".venvs/x",
    "docs/Cargo.lock",
    "aCargo.toml",
    ".cargo/registry/index/cache",
    ".cargo/config.toml.swp",
    ".cargo/config/x",
    "crates/one/.cargo/config.toml",
  );
  await section.click();
  tellChanged(host, "uv.lock");
  const asked = environmentChanges.length + 2;
  await expect.poll(() => read).toHaveLength(asked);
  await section.click();
  await expect.poll(() => lists).toBe(asked);
  await button("shared").click();
  tellChanged(host, "uv.lock");
  await expect.poll(() => read).toHaveLength(asked + 1);
  expect(lists).toBe(asked);
  await button("shared").click();
  await expect.poll(() => lists).toBe(asked + 1);
});

test("files of the same name say which library they are from", async () => {
  await showLibraries(() => listed(library("alib"), library("blib")));
  for (const name of ["alib", "blib"]) {
    await row(`${name} 1.0.0`).click();
    await row(name).click();
    await row("__init__.py").last().dblClick();
  }
  const tabs = page.getByRole("tab");
  const mark = "read-only library code";
  await expect
    .poll(() => tabs.elements().map(({ textContent }) => textContent))
    .toEqual([`__init__.py …/alib ${mark}`, `__init__.py …/blib ${mark}`]);
  await expect
    .element(tabs.first())
    .toHaveAccessibleName(
      `__init__.py ${SITE}/alib ${mark}`.replace("/code/", ""),
    );
});

test("one library's file opened from two repositories is told apart", async () => {
  await showLibraries(() => listed(python), holding(shared, other));
  await button("other").click();
  await button("Libraries of other").click();
  for (const name of ["Standard library", "Python 3.13.0"]) {
    await expect.poll(() => row(name).elements()).toHaveLength(2);
    await row(name).first().click();
    await row(name).last().click();
  }
  const files = row("os.py");
  await userEvent.dblClick(files.first());
  await expect.element(files.first()).toHaveAttribute("aria-selected", "true");
  await expect.element(files.last()).toHaveAttribute("aria-selected", "false");
  await userEvent.dblClick(files.last());
  await expect.element(files.first()).toHaveAttribute("aria-selected", "false");
  for (const name of ["shared", "other"]) {
    await expect
      .element(tab(`os.py ${name} ${STANDARD} read-only library code`))
      .toBeInTheDocument();
  }
});

/**
 * Shows a repository to locate, with a library's file and its own open, beside
 * another with a library's file open.
 */
async function openBeforeLocating() {
  const found = [{ ...services, repositories: [shared, other] }];
  const read: string[] = [];
  const list: LiveAnswers["libraries.list"] = ({ repository }) =>
    listed(repository === shared.id ? library("alib") : python);
  const host = await showLibraries(list, {
    "workspace.list": () => workspaceList(found),
    "files.read": ({ path }) => {
      read.push(path);
      return text(path);
    },
  });
  await button("other").click();
  await button("Libraries of other").click();
  await row("Standard library").click();
  await row("Python 3.13.0").click();
  await row("os.py").dblClick();
  await row("main.py").first().dblClick();
  await row("alib 1.0.0").click();
  await row("alib").click();
  await row("__init__.py").dblClick();
  found[0] = { ...services, repositories: [missingShared, other] };
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(section).not.toBeInTheDocument();
  found[0] = { ...services, repositories: [shared, other] };
  return { host, read };
}

const inLibrary = tab("__init__.py read-only library code");

test("a located repository's library tabs are closed", async () => {
  const { host, read } = await openBeforeLocating();
  host.tell("workspace.changed", { dropped: [], located: [shared.id] });
  await expect
    .poll(() => read.filter((path) => path === "main.py"))
    .toHaveLength(2);
  await expect.element(inLibrary).not.toBeInTheDocument();
  await expect.element(tab("os.py read-only library code")).toBeInTheDocument();
  await expect.element(shownTab).toHaveAccessibleName("main.py");
});

test("a missing folder that is back without a locate keeps its tabs", async () => {
  const { host } = await openBeforeLocating();
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(section).toBeVisible();
  await expect
    .element(shownTab)
    .toHaveAccessibleName("__init__.py read-only library code");
});

test("a located repository that was never open isn't listed", async () => {
  let lists = 0;
  const listFiles = (): Reply<string[]> => {
    lists++;
    return { ok: true, value: [] };
  };
  let repository = missingSvcLive;
  const host = await showFiles(
    {},
    {
      "workspace.list": () =>
        workspaceList([{ ...services, repositories: [shared, repository] }]),
      "files.list": listFiles,
    },
  );
  await expect.poll(() => lists).toBe(1);
  repository = { ...missingSvcLive, state: "present" };
  host.tell("workspace.changed", { dropped: [], located: [repository.id] });
  await expect.element(button("svc-live")).toBeVisible();
  await expect.element(page.getByText("no files")).not.toBeInTheDocument();
  expect(lists).toBe(1);
});

test.each(["pyproject.toml", "Cargo.toml", ""])(
  "a change of %j can give a repository a language",
  async (changed) => {
    let repository: Repository = { ...shared, languages: [] };
    let lists = 0;
    const host = await showFiles(
      { "main.py": "" },
      {
        "workspace.list": () => {
          lists += 1;
          return workspaceList([{ ...services, repositories: [repository] }]);
        },
      },
    );
    await expect.element(row("main.py")).toBeVisible();
    await expect.element(section).not.toBeInTheDocument();
    repository = shared;
    const before = lists;
    tellChanged(host, "docs/pyproject.toml");
    expect(lists).toBe(before);
    tellChanged(host, changed);
    await expect.element(section).toBeVisible();
    repository = { ...shared, languages: [] };
    await button("shared").click();
    await button("shared").click();
    await expect.element(row("main.py")).toBeVisible();
    await expect.element(section).not.toBeInTheDocument();
  },
);

test("an older list of workspaces doesn't take the place of a newer", async () => {
  const older = Promise.withResolvers<void>();
  let lists = 0;
  const answer = (languages: Repository["languages"]) =>
    workspaceList([{ ...services, repositories: [{ ...shared, languages }] }]);
  const host = await showFiles(
    { "main.py": "" },
    {
      "workspace.list": async () => {
        lists++;
        if (lists !== 3) return answer(lists > 3 ? ["python"] : []);
        await older.promise;
        return answer([]);
      },
    },
  );
  await expect.element(row("main.py")).toBeVisible();
  await expect.poll(() => lists).toBe(2);
  tellChanged(host, "pyproject.toml");
  await expect.poll(() => lists).toBe(3);
  tellChanged(host, "pyproject.toml");
  await expect.element(section).toBeVisible();
  older.resolve();
  await section.click();
  await expect.element(section).toHaveAttribute("aria-expanded", "true");
});

test.each(["light", "dark"])("libraries are readable in %s", async (scheme) => {
  showIn(scheme);
  await showLibraries(() => ({
    ok: true,
    value: { found: [library("alib")], problems: [unsynced] },
  }));
  await row("alib 1.0.0").click();
  await row("alib").click();
  await row("__init__.py").click();
  await expect.element(shownTab).toBeVisible();
  const texts = textsInSight();
  expect(texts.map(({ text }) => text)).toContain("uv sync");
  expect(texts.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
});

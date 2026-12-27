import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { HostError } from "../../host/contract.ts";
import { App } from "../../ui/app.tsx";
import {
  type Answers,
  missingSvcLive,
  type RecordedHost,
  recorded,
  recordedHost,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import { show } from "../support/show.ts";
import {
  button,
  type Disk,
  row,
  showFiles,
  shownTab,
  tab,
  tellChanged,
} from "../support/shown-files.tsx";
import { workspaceList } from "../support/workspace-list.ts";

const refused: HostError = { category: "unavailable", message: "No access." };
const tree = page.getByRole("tree", { name: "Files of shared" });
const rows = page.getByRole("treeitem");
const names = () => rows.elements().map(({ textContent }) => textContent);
const activeName = () => {
  const id = tree.element().getAttribute("aria-activedescendant") ?? "";
  return document.getElementById(id)?.textContent;
};

function smallDisk(): Disk {
  return { "src/app/main.py": "# main", "src/app/run.py": "", "uv.lock": "" };
}

test("a repository's files are shown while it is open", async () => {
  await showFiles(smallDisk());
  await expect
    .element(row("src/app"))
    .toHaveAttribute("aria-expanded", "false");
  await row("src/app").click();
  await expect.poll(names).toEqual(["src/app", "main.py", "run.py", "uv.lock"]);
  await expect.element(row("run.py")).toHaveAttribute("aria-level", "2");
  await expect.element(row("run.py")).toHaveAttribute("aria-posinset", "2");
  await expect.element(row("run.py")).toHaveAttribute("aria-setsize", "2");
  await expect.element(row("uv.lock")).not.toHaveAttribute("aria-expanded");
  await button("shared").click();
  await expect.element(tree).not.toBeInTheDocument();
  await button("shared").click();
  await expect.element(row("main.py")).toBeVisible();
});

test("the tree is used from the keyboard", async () => {
  await showFiles(smallDisk());
  await expect.element(tree).toBeVisible();
  button("shared").element().focus();
  await userEvent.keyboard("{Tab}{Tab}");
  await expect.element(tree).toHaveFocus();
  expect(activeName()).toBe("src/app");
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(row("main.py")).toBeVisible();
  await userEvent.keyboard("{ArrowRight}");
  await expect.poll(activeName).toBe("main.py");
  await userEvent.keyboard(" ");
  await expect.element(tab("main.py")).toHaveClass("temporary");
  await expect.element(row("main.py")).toHaveAttribute("aria-selected", "true");
  await userEvent.keyboard("{Enter}");
  await expect.element(tab("main.py")).not.toHaveClass("temporary");
  await expect.element(tree).toHaveFocus();
  await userEvent.keyboard("{ArrowLeft}");
  await expect.poll(activeName).toBe("src/app");
  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(row("main.py")).not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  await expect.element(row("main.py")).toBeVisible();
  await userEvent.keyboard("u");
  await expect.poll(activeName).toBe("uv.lock");
  await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
  await expect.element(button("shared")).toHaveFocus();
});

test.each(["{ArrowRight}", "{Enter}"])(
  "the active row stays on a folder that %s opens",
  async (key) => {
    await showFiles(smallDisk());
    await row("src/app").click();
    await row("main.py").click();
    await row("src/app").click();
    await button("shared").click();
    await expect.element(tree).not.toBeInTheDocument();
    await button("shared").click();
    await userEvent.keyboard("{Tab}{Tab}");
    await expect.element(tree).toHaveFocus();
    expect(activeName()).toBe("src/app");
    await userEvent.keyboard(key);
    await expect.element(row("main.py")).toBeVisible();
    expect(activeName()).toBe("src/app");
  },
);

test("a shortcut on the tree is left to others", async () => {
  await showFiles(smallDisk());
  await row("uv.lock").click();
  await userEvent.keyboard("{Meta>}s{/Meta}{Control>}s{/Control}{Alt>}s{/Alt}");
  expect(activeName()).toBe("uv.lock");
});

test("a change on disk keeps the open folders, the row and the focus", async () => {
  const disk = smallDisk();
  const host = await showFiles(disk);
  await row("src/app").click();
  await row("run.py").click();
  disk["src/new.py"] = "";
  delete disk["src/app/main.py"];
  tellChanged(host, "src");
  await expect
    .poll(names)
    .toEqual(["src", "app", "run.py", "new.py", "uv.lock"]);
  await expect.element(tree).toHaveFocus();
  expect(activeName()).toBe("run.py");
  delete disk["src/app/run.py"];
  tellChanged(host, "src/app/run.py");
  await expect.poll(names).toEqual(["src", "new.py", "uv.lock"]);
  expect(activeName()).toBe("src");
  await expect.element(shownTab).toMatchTextContent("deleted");
});

test("the active row stays at its folder when a new file splits that", async () => {
  const disk: Disk = { "docs/a.md": "", ...smallDisk() };
  const host = await showFiles(disk);
  await row("src/app").click();
  await row("src/app").click();
  expect(activeName()).toBe("src/app");
  disk["src/new.py"] = "";
  tellChanged(host, "src/new.py");
  await expect.poll(names).toEqual(["docs", "src", "uv.lock"]);
  expect(activeName()).toBe("src");
  delete disk["src/new.py"];
  tellChanged(host, "src/new.py");
  await expect.poll(names).toEqual(["docs", "src/app", "uv.lock"]);
  await expect.poll(activeName).toBe("src/app");
});

test("nothing is drawn again when a change left everything as it was", async () => {
  let reads = 0;
  const host = await showFiles(smallDisk(), {
    "files.read": () => {
      reads++;
      return {
        ok: true,
        value: { kind: "text", text: "# main", highlight: true },
      };
    },
  });
  await row("src/app").click();
  await row("main.py").click();
  await expect.element(page.getByText("# main")).toBeVisible();
  const drawn: MutationRecord[] = [];
  const observer = new MutationObserver((found) => drawn.push(...found));
  observer.observe(document.body, {
    attributes: true,
    characterData: true,
    childList: true,
    subtree: true,
  });
  const before = reads;
  tellChanged(host, "");
  await expect.poll(() => reads).toBe(before + 1);
  await new Promise((resolve) => setTimeout(resolve, 100));
  observer.disconnect();
  expect(drawn).toEqual([]);
});

test("only the files a change names are read again", async () => {
  const read: string[] = [];
  const host = await showFiles(
    { "src/a.py": "", "src/b.py": "", "srcs.py": "" },
    {
      "files.read": ({ path }) => {
        read.push(path);
        return { ok: true, value: { kind: "not-text" } };
      },
    },
  );
  await row("src").click();
  for (const name of ["a.py", "b.py", "srcs.py"]) await row(name).dblClick();
  await expect.poll(() => read).toHaveLength(3);
  read.length = 0;
  tellChanged(host, "src/b.py", "other.py");
  tellChanged(host, "src");
  await expect
    .poll(() => read.toSorted())
    .toEqual(["src/a.py", "src/b.py", "src/b.py"]);
  host.tell("files.changed", { repository: missingSvcLive.id, paths: [""] });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(read).toHaveLength(3);
});

test("a repository that can't be listed says why until it can", async () => {
  const replies: ReturnType<Answers["files.list"]>[] = [
    { ok: false, error: refused },
    { ok: false, error: refused },
    { ok: true, value: [] },
  ];
  await showFiles(
    {},
    { "files.list": () => replies.shift() ?? { ok: true, value: ["a.py"] } },
  );
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await button("List shared again").click();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await expect.poll(() => replies).toHaveLength(1);
  await button("List shared again").click();
  await expect.element(page.getByText("No files")).toBeVisible();
  await expect.element(button("shared")).toHaveFocus();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
});

test("a repository no longer followed is listed and read again", async () => {
  const disk = smallDisk();
  const host = await showFiles(disk);
  await row("src/app").click();
  await row("main.py").click();
  await button("shared").click();
  host.tell("files.unwatched", { repository: shared.id, error: refused });
  await expect.element(page.getByText(refused.message)).toBeVisible();
  disk["src/app/main.py"] = "# newer";
  await button("List shared again").click();
  await expect.element(page.getByText("# newer")).toBeVisible();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
});

test("a repository whose folder moved away is marked as missing", async () => {
  const found = [services];
  const asked = { workspaces: 0, files: 0 };
  const host = await showFiles(smallDisk(), {
    "workspace.list": () => {
      asked.workspaces += 1;
      return workspaceList(found);
    },
    "files.list": () => {
      asked.files += 1;
      return { ok: true, value: ["a.py"] };
    },
  });
  await expect.element(row("a.py")).toBeVisible();
  await expect.poll(() => asked).toEqual({ workspaces: 2, files: 1 });
  found[0] = { ...services, repositories: [{ ...shared, state: "missing" }] };
  host.tell("files.unwatched", { repository: shared.id, error: refused });
  await expect
    .element(
      button("shared is missing: locate it or remove it from the workspace"),
    )
    .toBeVisible();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(asked).toEqual({ workspaces: 3, files: 1 });
});

test("a repository that can never be followed is listed once per press", async () => {
  const asked = { workspaces: 0, files: 0 };
  const host: RecordedHost = recordedHost({
    ...recorded,
    "workspace.list": () => {
      asked.workspaces += 1;
      return workspaceList([services]);
    },
    "files.list": () => {
      asked.files += 1;
      host.tell("files.unwatched", { repository: shared.id, error: refused });
      return { ok: true, value: ["a.py"] };
    },
  });
  show(<App host={host} />);
  await button("shared").click();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await expect.poll(() => asked).toEqual({ workspaces: 3, files: 1 });
  await button("List shared again").click();
  await expect.poll(() => asked).toEqual({ workspaces: 4, files: 2 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(asked).toEqual({ workspaces: 4, files: 2 });
});

test("a list that breaks off says so, and can be asked for again", async () => {
  let broken = true;
  await showFiles(smallDisk(), {
    "files.list": () => {
      if (broken) throw new Error("broken off");
      return { ok: true, value: ["a.py"] };
    },
  });
  await expect.element(page.getByText(/broken off/)).toBeVisible();
  broken = false;
  await button("List shared again").click();
  await expect.element(row("a.py")).toBeVisible();
});

test("a repository opened again after it was no longer followed is read again", async () => {
  const disk = smallDisk();
  const host = await showFiles(disk);
  await row("src/app").click();
  await row("main.py").click();
  await expect.element(page.getByText("# main")).toBeVisible();
  host.tell("files.unwatched", { repository: shared.id, error: refused });
  await expect.element(page.getByText(refused.message)).toBeVisible();
  disk["src/app/main.py"] = "# newer";
  await button("shared").click();
  await button("shared").click();
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
  await expect.element(page.getByText("# newer")).toBeVisible();
});

/** Removes `shared`, and adds it again under the same ID. */
function addedAgain() {
  const found = [services];
  return {
    answers: { "workspace.list": () => workspaceList(found) },
    remove(host: RecordedHost): void {
      found[0] = { ...services, repositories: [] };
      host.tell("workspace.changed", { dropped: [shared.id], located: [] });
    },
    add(host: RecordedHost): void {
      found[0] = services;
      host.tell("workspace.changed", { dropped: [], located: [] });
    },
  };
}

test("no list is kept of a repository that was removed", async () => {
  const lists = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  let asked = 0;
  const { answers, remove, add } = addedAgain();
  const host = await showFiles(smallDisk(), {
    ...answers,
    "files.list": async () => {
      await lists[asked++]?.promise;
      return { ok: true, value: ["a.py"] };
    },
  });
  remove(host);
  await expect.element(button("shared")).not.toBeInTheDocument();
  lists[0]?.resolve();
  add(host);
  await expect
    .element(button("shared"))
    .toHaveAttribute("aria-expanded", "false");
  await button("shared").click();
  await expect.poll(() => asked).toBe(2);
  await expect.element(page.getByText("Listing files")).toBeVisible();
  lists[1]?.resolve();
  await expect.element(row("a.py")).toBeVisible();
});

test("no text is kept of a repository that was removed", async () => {
  const { answers, remove, add } = addedAgain();
  const host = await showFiles({ "a.py": "# old" }, answers);
  await row("a.py").click();
  await expect.element(page.getByText("# old")).toBeVisible();
  remove(host);
  await expect.element(button("shared")).not.toBeInTheDocument();
  add(host);
  await expect.element(button("shared")).toBeVisible();
  await expect.element(page.getByText("# old")).not.toBeInTheDocument();
});

test("a request that is refused keeps the files", async () => {
  await showFiles(smallDisk(), {
    "workspace.list": () => workspaceList([services, tools]),
    "workspace.switch": () => ({ ok: false, error: refused }),
  });
  await button("Workspace: Services").click();
  await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
  await expect.element(page.getByText(refused.message)).toBeVisible();
  await expect.element(row("uv.lock")).toBeVisible();
});

test("a repository no longer followed says so after a list on its way", async () => {
  const listed = Promise.withResolvers<void>();
  const { request, on, tell } = recordedHost(recorded);
  show(
    <App
      host={{
        on,
        request: async (name, params) => {
          if (name === "files.list") await listed.promise;
          return request(name, params);
        },
      }}
    />,
  );
  await button("shared").click();
  await expect.element(page.getByText("Listing files")).toBeVisible();
  tell("files.unwatched", { repository: shared.id, error: refused });
  listed.resolve();
  await expect.element(row("pyproject.toml")).toBeVisible();
  await expect.element(page.getByText(refused.message)).toBeVisible();
});

test("a repository that is located again is listed again", async () => {
  const found = [services];
  const disk: Disk = { "old.py": "" };
  const host = await showFiles(disk, {
    "workspace.list": () => workspaceList(found),
  });
  const located = [missingSvcLive.id];
  const locate = () => {
    const present = { ...missingSvcLive, state: "present" as const };
    found[0] = { ...services, repositories: [present] };
    host.tell("workspace.changed", { dropped: [], located });
  };
  locate();
  await button("svc-live").click();
  await expect.element(row("old.py")).toBeVisible();
  found[0] = { ...services, repositories: [missingSvcLive] };
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(tree).not.toBeInTheDocument();
  disk["new.py"] = "";
  locate();
  await expect.element(row("new.py")).toBeVisible();
});

test("a large tree draws only the rows in sight", async () => {
  const disk = Object.fromEntries(
    Array.from({ length: 5_000 }, (_, index) => [
      `file-${String(index).padStart(4, "0")}.py`,
      "",
    ]),
  );
  await showFiles(disk);
  await expect.element(row("file-0000.py")).toBeVisible();
  expect(rows.elements().length).toBeLessThan(100);
  const sidebar = document.querySelector(".sidebar-trees") as HTMLElement;
  sidebar.scrollTop = sidebar.scrollHeight / 2;
  await expect.element(row("file-2500.py")).toBeVisible();
  await expect.element(row("file-0010.py")).not.toBeInTheDocument();
  expect(rows.elements().length).toBeLessThan(100);
  await row("file-2500.py").click();
  await userEvent.keyboard("{End}");
  await expect.element(row("file-4999.py")).toBeInViewport();
  await userEvent.keyboard("{Home}");
  await expect.element(row("file-0000.py")).toBeInViewport();
});

test("only a click on a row does something", async () => {
  await showFiles(smallDisk());
  await expect.element(tree).toBeVisible();
  for (const type of ["click", "dblclick"]) {
    tree.element().dispatchEvent(new MouseEvent(type, { bubbles: true }));
  }
  await row("src/app").dblClick();
  await expect.poll(names).toEqual(["src/app", "uv.lock"]);
  await expect.element(shownTab).not.toBeInTheDocument();
});

test("only a repository that is open is listed when it changes", async () => {
  let lists = 0;
  const host = await showFiles(smallDisk(), {
    "files.list": () => {
      lists++;
      return { ok: true, value: ["a.py"] };
    },
  });
  await expect.element(row("a.py")).toBeVisible();
  tellChanged(host, "a.py");
  await expect.poll(() => lists).toBe(2);
  await button("shared").click();
  tellChanged(host, "a.py");
  host.tell("files.changed", { repository: missingSvcLive.id, paths: [""] });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(lists).toBe(2);
});

test("a host that was replaced isn't heard any more", async () => {
  let lists = 0;
  const answers: Answers = {
    ...recorded,
    "files.list": () => {
      lists++;
      return { ok: true, value: ["a.py"] };
    },
  };
  const [first, second] = [recordedHost(answers), recordedHost(answers)];
  const showAnew = show(<App host={first} />);
  await button("shared").click();
  await expect.poll(() => lists).toBe(1);
  showAnew(<App host={second} />);
  await expect
    .poll(() => {
      tellChanged(second, "a.py");
      return lists;
    })
    .toBeGreaterThan(1);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const before = lists;
  tellChanged(first, "a.py");
  first.tell("files.unwatched", { repository: shared.id, error: refused });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(lists).toBe(before);
  await expect.element(page.getByText(refused.message)).not.toBeInTheDocument();
});

test("the active row comes into sight when the tree gets the focus", async () => {
  const disk = Object.fromEntries(
    Array.from({ length: 500 }, (_, index) => [`file-${index + 100}.py`, ""]),
  );
  await showFiles(disk);
  await expect.element(row("file-100.py")).toBeVisible();
  const sidebar = document.querySelector(".sidebar-trees") as HTMLElement;
  button("shared").element().focus();
  sidebar.scrollTop = 6_000;
  await expect.element(row("file-100.py")).not.toBeInViewport();
  await userEvent.keyboard("{Tab}{Tab}");
  await expect.element(tree).toHaveFocus();
  await expect.element(row("file-100.py")).toBeInViewport();
});

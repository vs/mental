import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  HostError,
  Link,
  Links,
  Reply,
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
import {
  button,
  row,
  showFiles,
  tellChanged,
} from "../support/shown-files.tsx";
import { switchable, workspaceList } from "../support/workspace-list.ts";

const copy: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c006",
  name: "svc-copy",
  path: "/code/svc-copy",
};
const all = [copy, shared, missingSvcLive];
const workspace = { ...services, repositories: all };

const to = ({ id }: Repository, by: Link["by"]): Link => ({
  from: shared.id,
  to: id,
  by,
});
const both = [to(missingSvcLive, "name"), to(copy, "path")];

const found = (
  links: Link[],
  problems: Links["problems"] = [],
): Reply<Links> => ({ ok: true, value: { found: links, problems } });

/** Shows `shared` open among three repositories, and counts what is asked. */
async function showLinks(
  answer: () => Reply<Links> | Promise<Reply<Links>>,
  answers: Partial<LiveAnswers> = {},
) {
  let asked = 0;
  const host = await showFiles(
    { "pyproject.toml": "" },
    {
      "workspace.list": () => workspaceList([workspace]),
      "links.list": () => {
        asked += 1;
        return answer();
      },
      ...answers,
    },
  );
  await expect.element(row("pyproject.toml")).toBeVisible();
  return { host, asked: () => asked };
}

const links = page.getByRole("list", { name: "Links of shared" });
const shownLinks = () =>
  links
    .getByRole("listitem")
    .elements()
    .map(({ textContent }) => textContent);
const waiting = page.getByRole("status").getByText("Finding links");
const alert = page.getByRole("navigation").getByRole("alert");

test("links are in the order of the repositories, and a guess says so", async () => {
  await showLinks(() => found(both));
  await expect.element(links).toBeVisible();
  expect(shownLinks()).toEqual(["svc-copy", "svc-live linked by name"]);
  await expect
    .element(links.getByRole("listitem").first())
    .toHaveAttribute("title", "/code/svc-copy");
  expect(links.getByRole("button").elements()).toEqual([]);
  expect(links.getByRole("link").elements()).toEqual([]);
  await button("shared").click();
  await expect.element(links).not.toBeInTheDocument();
});

test("a repository with no link has no list of them", async () => {
  await showLinks(() => found([to(copy, "path")]));
  await expect.element(links).toBeVisible();
  await button("svc-copy").click();
  await expect.element(button("Libraries of svc-copy")).toBeVisible();
  await expect
    .element(page.getByRole("list", { name: "Links of svc-copy" }))
    .not.toBeInTheDocument();
});

test("links are found again when a dependency file changes, and not else", async () => {
  let now = [to(copy, "path")];
  const { host, asked } = await showLinks(() => found(now));
  await expect.element(links).toBeVisible();
  now = both;
  for (const path of [
    "",
    "pyproject.toml",
    "uv.lock",
    ".venv",
    ".venv/pyvenv.cfg",
    "Cargo.lock",
    "crates/one/Cargo.toml",
  ]) {
    const before = asked();
    tellChanged(host, "README.md", path);
    await expect.poll(asked).toBeGreaterThan(before);
  }
  await expect.poll(shownLinks).toHaveLength(2);
  const before = asked();
  tellChanged(host, "src/shared/client.py");
  host.tell("files.changed", { repository: tools.id, paths: ["uv.lock"] });
  await userEvent.keyboard("{Tab}");
  expect(asked()).toBe(before);
});

test("links are found again when a repository is linked, trusted or opened", async () => {
  let repositories = [shared];
  const { host, asked } = await showLinks(() => found(both), {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
  });
  await expect.element(links).not.toBeInTheDocument();
  const workspaceChanged = () =>
    host.tell("workspace.changed", { unlinked: [], located: [] });

  repositories = [shared, copy];
  let before = asked();
  workspaceChanged();
  await expect.poll(shownLinks).toEqual(["svc-copy"]);
  await expect.poll(asked).toBeGreaterThan(before);

  repositories = [{ ...shared, trusted: true }, copy];
  before = asked();
  workspaceChanged();
  await expect.poll(asked).toBeGreaterThan(before);

  before = asked();
  await button("svc-copy").click();
  await expect.poll(asked).toBeGreaterThan(before);

  repositories = [{ ...shared, trusted: true }];
  workspaceChanged();
  await expect.element(links).not.toBeInTheDocument();
});

test("links are found again when a repository's files are listed again", async () => {
  const { host, asked } = await showLinks(() => found(both));
  const error = { category: "unavailable", message: "Not watched." } as const;
  host.tell("files.unwatched", { repository: shared.id, error });
  await expect.element(button("List shared again")).toBeVisible();
  const before = asked();
  await button("List shared again").click();
  await expect.poll(asked).toBeGreaterThan(before);
});

test("the newest links win, and changes meanwhile are asked for once", async () => {
  const replies: ((reply: Reply<Links>) => void)[] = [];
  const { host, asked } = await showLinks(
    () => new Promise((resolve) => replies.push(resolve)),
  );
  await expect.element(waiting).toBeVisible();
  expect(asked()).toBe(1);
  for (let turn = 0; turn < 5; turn += 1) tellChanged(host, "uv.lock");
  replies[0]?.(found([to(copy, "path")]));
  await expect.poll(asked).toBe(2);
  replies[1]?.(found([to(missingSvcLive, "name")]));
  await expect.poll(shownLinks).toEqual(["svc-live linked by name"]);
  expect(asked()).toBe(2);
});

test("the place that says links are awaited is there before it says so", async () => {
  const answer = Promise.withResolvers<Reply<Links>>();
  await showLinks(() => answer.promise);
  await expect.element(waiting).toBeVisible();
  const place = waiting.element().parentElement;
  await button("shared").click();
  await expect.element(waiting).not.toBeInTheDocument();
  await button("shared").click();
  await expect.element(waiting).toBeVisible();
  expect(waiting.element().parentElement).toBe(place);
  answer.resolve(found(both));
  await expect.element(links).toBeVisible();
  await expect.element(waiting).not.toBeInTheDocument();
});

test("another workspace shows its own links", async () => {
  const others = { ...tools, repositories: [{ ...shared, id: copy.id }] };
  const asked: string[] = [];
  await showLinks(() => found(both), {
    ...switchable([workspace, others]),
    "links.list": ({ workspace }) => {
      asked.push(workspace);
      return found(both);
    },
  });
  await expect.element(links).toBeVisible();
  await button("Workspace: Services").click();
  await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
  await expect.poll(() => asked).toContain(tools.id);
  await expect.element(links).not.toBeInTheDocument();
});

test("no links are asked for once no workspace is open", async () => {
  let listed: (typeof workspace)[] = [workspace];
  const { host, asked } = await showLinks(() => found(both), {
    "workspace.list": () => workspaceList(listed),
  });
  await expect.element(links).toBeVisible();
  const before = asked();
  listed = [];
  host.tell("workspace.changed", { unlinked: [], located: [] });
  await expect.element(page.getByText("No workspace is open")).toBeVisible();
  listed = [workspace];
  host.tell("workspace.changed", { unlinked: [], located: [] });
  await expect.element(links).toBeVisible();
  await expect.poll(asked).toBeGreaterThan(before);
  expect(asked()).toBe(before + 1);
});

test("a repository whose links can't be found says why, open or not", async () => {
  await showLinks(() =>
    found(
      [to(copy, "path")],
      [
        {
          repository: copy.id,
          message: "Some links of svc-copy can be missing: no lock.",
          command: "cargo generate-lockfile",
        },
      ],
    ),
  );
  await expect
    .element(alert)
    .toHaveTextContent(
      "Some links of svc-copy can be missing: no lock.cargo generate-lockfile",
    );
  expect(shownLinks()).toEqual(["svc-copy"]);
});

test("a search for links that fails can be tried again, and keeps the old", async () => {
  const slow: Reply<Links> = {
    ok: false,
    error: { category: "unavailable", message: "The disk is slow." },
  };
  let reply = found([to(copy, "path")]);
  const { host } = await showLinks(() => reply);
  await expect.element(links).toBeVisible();
  reply = slow;
  tellChanged(host, "uv.lock");
  await expect.element(alert).toMatchTextContent("The disk is slow.");
  expect(shownLinks()).toEqual(["svc-copy"]);
  reply = found(both);
  await button("Find links again").click();
  await expect.element(alert).not.toBeInTheDocument();
  await expect.poll(shownLinks).toHaveLength(2);
  await expect
    .element(page.getByRole("list", { name: "Repositories" }))
    .toHaveFocus();
});

test("an open Rust repository says that its links wait for trust", async () => {
  let repository: Repository = { ...shared, languages: ["rust"] };
  const { host } = await showLinks(() => found([]), {
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [repository] }]),
  });
  const note = page.getByText(
    "Its Rust links show once you trust it, under Libraries.",
  );
  const becomes = (change: Partial<Repository>) => {
    repository = { ...repository, ...change };
    host.tell("workspace.changed", { unlinked: [], located: [] });
  };
  await expect.element(note).toBeVisible();
  await button("shared").click();
  await expect.element(note).not.toBeInTheDocument();
  await button("shared").click();
  await expect.element(note).toBeVisible();
  becomes({ state: "missing" });
  await expect.element(note).not.toBeInTheDocument();
  becomes({ state: "present" });
  await expect.element(note).toBeVisible();
  becomes({ trusted: true });
  await expect.element(note).not.toBeInTheDocument();
});

test("closing a repository or listing the same workspaces finds no links", async () => {
  let problems: HostError[] = [];
  const { host, asked } = await showLinks(() => found(both), {
    "workspace.list": () => workspaceList([workspace], problems),
  });
  await expect.element(links).toBeVisible();
  await expect.poll(asked).toBe(2);
  problems = [{ category: "unavailable", message: "A folder is silent." }];
  host.tell("workspace.changed", { unlinked: [], located: [] });
  await expect.element(page.getByText("A folder is silent.")).toBeVisible();
  await button("shared").click();
  await expect.element(links).not.toBeInTheDocument();
  await button("shared").click();
  await expect.element(links).toBeVisible();
  await expect.poll(asked).toBeGreaterThan(2);
  expect(asked()).toBe(3);
});

test.each(["light", "dark"])(
  "links can be read in %s, and whole",
  async (scheme) => {
    showIn(scheme);
    const long = { ...copy, name: `svc-${"long-".repeat(30)}` };
    await showLinks(() => found(both), {
      "workspace.list": () =>
        workspaceList([
          { ...services, repositories: [long, shared, missingSvcLive] },
        ]),
    });
    await expect.element(links).toBeVisible();
    const texts = textsInSight();
    expect(texts.map(({ text }) => text)).toContain(" linked by name");
    expect(texts.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
    const list = links.element();
    const sidebar = page.getByRole("navigation").element();
    expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(
      sidebar.getBoundingClientRect().right,
    );
    for (const each of list.querySelectorAll("*")) {
      expect(each.scrollWidth).toBeLessThanOrEqual(
        each.clientWidth || Infinity,
      );
    }
  },
);

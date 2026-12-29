import { expect, test } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";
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
  listAgainWithProblem,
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

const to = ({ id }: Repository): Link => ({ from: shared.id, to: id });
const both = [to(missingSvcLive), to(copy)];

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

test("links are in the order of the repositories", async () => {
  await showLinks(() => found(both));
  await expect.element(links).toBeVisible();
  expect(shownLinks()).toEqual(["svc-copy", "svc-live"]);
  await expect
    .element(links.getByRole("button").first())
    .toHaveAttribute("title", "/code/svc-copy");
  await button("shared").click();
  await expect.element(links).not.toBeInTheDocument();
});

test("a repository with no link has no list of them", async () => {
  await showLinks(() => found([to(copy)]));
  await expect.element(links).toBeVisible();
  await button("svc-copy").click();
  await expect.element(button("Libraries of svc-copy")).toBeVisible();
  await expect
    .element(page.getByRole("list", { name: "Links of svc-copy" }))
    .not.toBeInTheDocument();
});

test("links are found again when a dependency file changes, and not else", async () => {
  let now = [to(copy)];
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

test("links are found again when a repository is added, trusted or opened", async () => {
  let repositories = [shared];
  const { host, asked } = await showLinks(() => found(both), {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
  });
  await expect.element(links).not.toBeInTheDocument();
  const workspaceChanged = () =>
    host.tell("workspace.changed", { dropped: [], located: [] });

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
  replies[0]?.(found([to(copy)]));
  await expect.poll(asked).toBe(2);
  replies[1]?.(found([to(missingSvcLive)]));
  await expect.poll(shownLinks).toEqual(["svc-live"]);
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
  const other = { ...copy, id: tools.id, name: "svc-tools" };
  const others = { ...tools, repositories: [shared, other] };
  await showLinks(() => found(both), {
    ...switchable([workspace, others]),
    "links.list": ({ workspace }) =>
      found(workspace === tools.id ? [to(other)] : both),
  });
  await expect.element(links).toBeVisible();
  await button("Workspace: Services").click();
  await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
  await expect.poll(shownLinks).toEqual(["svc-tools"]);
});

const linkTo = (name: string) => button(`${name}, linked repository`);
const missingMark = button(
  "svc-live is missing: locate it or remove it from the workspace",
);
const sidebar = () => document.querySelector(".sidebar-trees") as HTMLElement;

/** The whole of it, however far the sidebar is scrolled. */
function isInSight(control: Locator): boolean {
  const { top, bottom } = control.element().getBoundingClientRect();
  const around = sidebar().getBoundingClientRect();
  return top >= around.top && bottom <= around.bottom;
}

async function expectLedTo(toggle: Locator): Promise<void> {
  await expect.element(toggle).toHaveFocus();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  expect(isInSight(toggle)).toBe(true);
}

/** `shared` leads to two repositories far below it, out of sight. */
async function showFarLinks(answers: Partial<LiveAnswers> = {}) {
  const between = Array.from({ length: 40 }, (_, index) => ({
    ...shared,
    id: `between-${index}`,
    name: `between-${index}`,
    path: `/code/between-${index}`,
  }));
  const repositories = [shared, ...between, copy, missingSvcLive];
  const shown = await showLinks(() => found(both), {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
    ...answers,
  });
  await expect.element(links).toBeVisible();
  return { ...shown, repositories };
}

test("a link leads to its repository", async () => {
  await showFarLinks();
  const target = button("svc-copy");
  expect(isInSight(target)).toBe(false);
  await linkTo("svc-copy").click();
  await expectLedTo(target);

  sidebar().scrollTop = 0;
  await linkTo("svc-copy").click();
  await expectLedTo(target);

  await target.click();
  await expect.element(target).toHaveAttribute("aria-expanded", "false");
  linkTo("svc-copy").element().focus();
  await userEvent.keyboard("{Enter}");
  await expectLedTo(target);

  linkTo("svc-live").element().focus();
  expect(isInSight(missingMark)).toBe(false);
  await userEvent.keyboard("{Enter}");
  await expect.element(missingMark).toHaveFocus();
  expect(isInSight(missingMark)).toBe(true);
});

test("a link that opens its repository lists it like a press on it", async () => {
  const { host, asked } = await showFarLinks();
  const before = asked();
  await linkTo("svc-copy").click();
  await expect.poll(asked).toBeGreaterThan(before);
  const listed = ({ id }: Repository) =>
    host.asked.filter(
      ([name, params]) =>
        name === "files.list" &&
        (params as { repository: string }).repository === id,
    );
  expect(listed(copy)).toHaveLength(1);
  await linkTo("svc-live").click();
  await expect.element(missingMark).toHaveFocus();
  expect(listed(missingSvcLive)).toEqual([]);
  expect(host.asked.filter(([name]) => name === "workspace.manage")).toEqual(
    [],
  );
});

test("lists that come late don't move a repository that a link led to", async () => {
  const files = Array.from({ length: 300 }, (_, index) => `file-${index}.py`);
  const late = new Map<string, () => void>();
  await showFarLinks({
    "files.list": ({ repository }) =>
      repository === shared.id
        ? { ok: true, value: ["pyproject.toml"] }
        : new Promise((resolve) => {
            late.set(repository, () => resolve({ ok: true, value: files }));
          }),
  });
  await button("between-3").click();
  const target = button("svc-copy");
  await linkTo("svc-copy").click();
  await expect.element(target).toHaveFocus();
  const { top } = target.element().getBoundingClientRect();
  const height = sidebar().scrollHeight;
  for (const each of [copy.id, "between-3"]) late.get(each)?.();
  await expect
    .poll(() => sidebar().scrollHeight)
    .toBeGreaterThan(height + 2 * 300 * 25);
  await expect
    .poll(() => target.element().getBoundingClientRect().top)
    .toBeCloseTo(top, 0);
  expect(isInSight(target)).toBe(true);
});

test("a repository that a link led to goes missing, comes back and is removed", async () => {
  let repositories: Repository[] = [shared, copy, missingSvcLive];
  const never = new Promise<never>(() => {});
  const { host } = await showLinks(() => found(both), {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
    "files.list": ({ repository }) =>
      repository === shared.id
        ? { ok: true, value: ["pyproject.toml"] }
        : never,
  });
  const becomes = (next: Repository[], dropped: string[] = []) => {
    repositories = next;
    host.tell("workspace.changed", { dropped, located: [] });
  };
  await linkTo("svc-copy").click();
  await expect.element(button("svc-copy")).toHaveFocus();
  becomes([shared, { ...copy, state: "missing" }, missingSvcLive]);
  const mark = button(
    "svc-copy is missing: locate it or remove it from the workspace",
  );
  await expect.element(mark).toHaveFocus();

  becomes([shared, copy, missingSvcLive]);
  await expect.element(button("svc-copy")).toHaveFocus();
  becomes([shared, missingSvcLive], [copy.id]);
  await expect.element(button("svc-copy")).not.toBeInTheDocument();
  await linkTo("svc-live").click();
  await expect.element(missingMark).toHaveFocus();
});

test("a workspace switched after a link led to a repository stays usable", async () => {
  const answer = Promise.withResolvers<Reply<string[]>>();
  await showLinks(() => found(both), {
    ...switchable([workspace, { ...tools, repositories: [shared] }]),
    "files.list": ({ repository }) =>
      repository === shared.id
        ? { ok: true, value: ["pyproject.toml"] }
        : answer.promise,
  });
  await linkTo("svc-copy").click();
  await button("Workspace: Services").click();
  await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
  await expect.element(button("Workspace: Tools")).toHaveFocus();
  answer.resolve({ ok: true, value: ["late.py"] });
  await button("Workspace: Tools").click();
  await page.getByRole("menuitemradio", { name: /^Services/ }).click();
  await expect.element(row("late.py")).toBeVisible();
});

test("the focus goes to the repository when its link that has it is gone", async () => {
  let now = both;
  const { host } = await showLinks(() => found(now));
  await expect.element(links).toBeVisible();
  linkTo("svc-copy").element().focus();
  now = [to(missingSvcLive)];
  tellChanged(host, "uv.lock");
  await expect.element(linkTo("svc-copy")).not.toBeInTheDocument();
  await expect.element(button("shared")).toHaveFocus();
});

test("the sidebar stays where it is scrolled when what goes away had no focus", async () => {
  let now = both;
  const { host, repositories } = await showFarLinks({
    "links.list": () => found(now),
  });
  sidebar().scrollTop = 521;
  (document.activeElement as HTMLElement).blur();
  const inSight = button("between-20").element();
  const { top } = inSight.getBoundingClientRect();
  now = [to(missingSvcLive)];
  tellChanged(host, "uv.lock");
  await expect.element(linkTo("svc-copy")).not.toBeInTheDocument();
  expect(inSight.getBoundingClientRect().top).toBeCloseTo(top, 0);
  expect(document.activeElement).toBe(document.body);

  repositories[1] = { ...(repositories[1] as Repository), state: "missing" };
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect
    .element(page.getByRole("button", { name: /^between-0 is missing/ }))
    .toBeInTheDocument();
  expect(inSight.getBoundingClientRect().top).toBeCloseTo(top, 0);
  expect(document.activeElement).toBe(document.body);
});

test("a link looks like a row of the sidebar, and says that it leads on", async () => {
  await showLinks(() => found(both));
  await expect.element(links).toBeVisible();
  const link = linkTo("svc-copy");
  const { height } = link.element().getBoundingClientRect();
  expect(height).toBeCloseTo(24.2, 0);
  const styleOf = (element: Element) => {
    const { color, backgroundColor, outlineStyle } = getComputedStyle(element);
    return { color, backgroundColor, outlineStyle };
  };
  const file = row("pyproject.toml").element();
  expect(styleOf(link.element())).toEqual(styleOf(file));
  const rest = styleOf(file);
  await link.hover();
  await expect
    .poll(() => styleOf(link.element()).backgroundColor)
    .not.toBe(rest.backgroundColor);
  await Promise.all(document.getAnimations().map(({ finished }) => finished));
  const hovered = styleOf(link.element());
  await row("pyproject.toml").hover();
  await expect.poll(() => styleOf(file)).toEqual(hovered);

  await link.click();
  expect(styleOf(button("svc-copy").element()).outlineStyle).toBe("none");
  linkTo("svc-live").element().focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(missingMark).toHaveFocus();
  expect(styleOf(missingMark.element()).outlineStyle).toBe("solid");
  link.element().focus();
  expect(styleOf(link.element()).outlineStyle).toBe("solid");
});

test("no links are asked for once no workspace is open", async () => {
  let listed: (typeof workspace)[] = [workspace];
  const { host, asked } = await showLinks(() => found(both), {
    "workspace.list": () => workspaceList(listed),
  });
  await expect.element(links).toBeVisible();
  const before = asked();
  listed = [];
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(page.getByText("No workspace is open")).toBeVisible();
  listed = [workspace];
  host.tell("workspace.changed", { dropped: [], located: [] });
  await expect.element(links).toBeVisible();
  await expect.poll(asked).toBeGreaterThan(before);
  expect(asked()).toBe(before + 1);
});

test("a repository whose links can't be found says why, open or not", async () => {
  await showLinks(() =>
    found(
      [to(copy)],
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
  let reply = found([to(copy)]);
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
    host.tell("workspace.changed", { dropped: [], located: [] });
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
  const problems: HostError[] = [];
  const { host, asked } = await showLinks(() => found(both), {
    "workspace.list": () => workspaceList([workspace], problems),
  });
  await expect.element(links).toBeVisible();
  await expect.poll(asked).toBe(2);
  await listAgainWithProblem(host, problems);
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
    const named = texts.filter(({ text }) => text === "svc-live");
    expect(named, "the repository and the link to it").toHaveLength(2);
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

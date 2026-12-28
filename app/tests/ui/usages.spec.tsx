import { beforeEach, describe, expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  Params,
  Payload,
  Repository,
  Result,
  Usage,
} from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import { breakOff } from "../support/failing-host.ts";
import {
  type LiveAnswers,
  type RecordedHost,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  row,
  showFiles,
  shownTab,
  tab,
} from "../support/shown-files.tsx";
import { clickInPlace, cursorLine, fileOf, lines } from "../support/source.ts";
import { switchable, workspaceList } from "../support/workspace-list.ts";

const copying: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c007",
  name: "svc-copy",
  path: "/code/svc-copy",
};
const other: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c008",
  path: "/other/shared",
};
const filled = { ...services, repositories: [shared, copying] };

beforeEach(() => page.viewport(1280, 800));

const disk = (): Disk => ({
  "client.py": "class Client: ...\nvalue = Client\n= 1 +\n",
  "report.py": fileOf(lines(1, 200)),
});

const panel = page.getByRole("complementary", { name: "Usages of Client" });
const list = panel.getByRole("listbox", { name: "Usages of Client" });
const options = list.getByRole("option");
const status = panel.getByRole("status");
const close = panel.getByRole("button", { name: "Close", exact: true });
const again = panel.getByRole("button", { name: "Search again", exact: true });
const source = page.getByRole("textbox", { name: /^Source of/ });

const usage = (
  line: number,
  {
    path = "report.py",
    repository = shared.id,
    match = "exact",
  }: Partial<Pick<Usage["place"], "path" | "repository"> & Usage> = {},
): Usage => ({
  place: { repository, path, line: line - 1, column: 5 },
  line: `x = 🎉 Client(${line})`,
  name: { from: 7, to: 13 },
  match,
});

type Search = Params<"usages.find">;

/** The searches asked for so far, the newest last. */
const searches = (host: RecordedHost) =>
  host.asked
    .filter(([name]) => name === "usages.find")
    .map(([, params]) => params as Search);
const newest = (host: RecordedHost) => searches(host).at(-1) as Search;

const cancelled = (host: RecordedHost) =>
  host.asked
    .filter(([name]) => name === "usages.cancel")
    .map(([, params]) => (params as Params<"usages.cancel">).search);

const tellFound = (host: RecordedHost, ...usages: Usage[]) =>
  host.tell("usages.found", { search: newest(host).search, usages });
const tellFinished = (
  host: RecordedHost,
  repository = shared.id,
  how: Partial<Payload<"usages.finished">> = {},
) =>
  host.tell("usages.finished", {
    search: newest(host).search,
    repository,
    problem: null,
    omitted: 0,
    ...how,
  });

const asking = (
  value: Partial<Result<"usages.find">>,
): Partial<LiveAnswers> => ({
  "workspace.list": () => workspaceList([filled]),
  "usages.find": () => ({
    ok: true,
    value: {
      searching: [shared.id, copying.id],
      problems: [],
      omitsUses: false,
      ...value,
    },
  }),
});

/** Asks for the usages of `Client` with the cursor on it. */
async function search(answers: Partial<LiveAnswers> = asking({})) {
  const host = await showFiles(disk(), answers);
  await row("client.py").click();
  await clickInPlace("value = Client");
  await userEvent.keyboard("{Shift>}{F12}{/Shift}");
  await expect.poll(() => searches(host)).toHaveLength(1);
  return host;
}

const activeOption = () => {
  const id = document.activeElement?.getAttribute("aria-activedescendant");
  return document.getElementById(id ?? "")?.getAttribute("aria-label");
};
const optionLabels = () =>
  options.elements().map((each) => each.getAttribute("aria-label"));

test("a name's menu asks for its usages, wherever the cursor is", async () => {
  const host = await showFiles(disk(), asking({}));
  await row("client.py").click();
  await clickInPlace("class Client: ...");
  await page
    .getByText("value = Client")
    .click({ button: "right", position: { x: 90, y: 10 }, scroll: "none" });
  await page.getByRole("menuitem", { name: /^Find usages/ }).click();
  await expect.poll(() => searches(host)).toHaveLength(1);
  expect(newest(host).place).toMatchObject({ line: 1, column: 8 });
  await expect.element(list).toBeVisible();
});

test("the name found in a line stands on a ground with 4 px corners", async () => {
  const host = await search();
  tellFound(host, usage(3));
  await expect.element(list.getByRole("mark")).toBeVisible();
  const mark = list.getByRole("mark").element();
  expect(getComputedStyle(mark).borderRadius).toBe("4px");
});

test("lists usages by repository and file as they come", async () => {
  const host = await search();
  expect(newest(host).place).toEqual({
    repository: shared.id,
    path: "client.py",
    line: 1,
    column: 8,
  });
  await expect
    .element(status)
    .toHaveTextContent("Still searching shared and svc-copy…");
  await expect.element(list).toHaveAttribute("aria-busy", "true");
  tellFound(host, usage(3), usage(1));
  tellFinished(host);
  await expect.element(status).toHaveTextContent("Still searching svc-copy…");
  tellFound(
    host,
    usage(2, { repository: copying.id, path: "main.py", match: "copy" }),
  );
  tellFinished(host, copying.id);
  await expect.element(status).toHaveTextContent("3 usages in 2 repositories.");
  await expect.element(list).toHaveAttribute("aria-busy", "false");
  expect(
    [...list.element().children].map(({ textContent }) => textContent),
  ).toEqual([
    "shared2",
    "report.py",
    "1x = 🎉 Client(1)",
    "3x = 🎉 Client(3)",
    "svc-copy1",
    "main.pyThrough an installed copy",
    "2x = 🎉 Client(2)",
  ]);
  expect(optionLabels()).toEqual([
    "x = 🎉 Client(1), report.py line 1, shared",
    "x = 🎉 Client(3), report.py line 3, shared",
    "x = 🎉 Client(2), main.py line 2, svc-copy, through an installed copy",
  ]);
  expect(
    [...list.element().querySelectorAll("mark")].map(
      (each) => each.textContent,
    ),
  ).toEqual(["Client", "Client", "Client"]);
  await expect
    .element(panel.getByText("Usages inside libraries aren't searched."))
    .toBeVisible();
});

test.each([true, false])(
  "says whether uses of a parameter can be missing: %s",
  async (omitsUses) => {
    await search(asking({ omitsUses }));
    await expect
      .element(status)
      .toHaveTextContent("Still searching shared and svc-copy…");
    await expect
      .poll(() =>
        panel
          .getByText(
            "Some uses of a parameter in other repositories can be missing.",
            { exact: false },
          )
          .elements(),
      )
      .toHaveLength(omitsUses ? 1 : 0);
  },
);

test("marks how each usage was matched if a file has several ways", async () => {
  const host = await search();
  tellFound(
    host,
    usage(1),
    usage(2, { match: "copy" }),
    usage(3, { match: "name" }),
  );
  await expect.element(options).toHaveLength(3);
  expect(options.elements().map(({ textContent }) => textContent)).toEqual([
    "1x = 🎉 Client(1)",
    "2x = 🎉 Client(2)Through an installed copy",
    "3x = 🎉 Client(3)Matched by name",
  ]);
  expect(optionLabels().at(-1)).toMatch(/, matched by name$/);
});

test("shows a file's name as the tree does", async () => {
  const host = await search();
  tellFound(host, usage(1, { path: "d/bad-\\xE9.py" }));
  await expect
    .poll(optionLabels)
    .toEqual(["x = 🎉 Client(1), bad-\\\\xE9.py line 1, shared"]);
  await expect
    .element(list.getByTitle("d/bad-\\\\xE9.py"))
    .toHaveTextContent("d/bad-\\\\xE9.py");
});

test("names repositories of one name by their folders", async () => {
  const host = await search({
    ...asking({ searching: [shared.id, other.id, copying.id] }),
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [shared, other, copying] }]),
  });
  tellFound(host, usage(1, { repository: other.id }));
  await expect
    .element(status)
    .toHaveTextContent(
      "Still searching code/shared, other/shared and svc-copy…",
    );
  await expect
    .element(list.getByTitle("/other/shared"))
    .toMatchTextContent(/^other\/shared$/);
});

test("counts the repositories when many are searched", async () => {
  const repositories = Array.from({ length: 4 }, (_, index) => ({
    ...shared,
    id: `6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c10${index}`,
    name: `svc-${index}`,
    path: `/code/svc-${index}`,
  }));
  await search({
    ...asking({ searching: repositories.map(({ id }) => id) }),
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [shared, ...repositories] }]),
  });
  await expect
    .element(status)
    .toHaveTextContent("Still searching svc-0, svc-1, svc-2 and 1 more…");
});

test("lists what is told before it is known who is asked", async () => {
  const held = Promise.withResolvers<void>();
  const answers = asking({ searching: [shared.id] });
  const host = await search({
    ...answers,
    "usages.find": async (params) => {
      await held.promise;
      return (answers as LiveAnswers)["usages.find"](params);
    },
  });
  await expect
    .element(status)
    .toHaveTextContent("Looking for where Client is declared…");
  tellFound(host, usage(1));
  tellFinished(host);
  await expect.element(options).toHaveLength(1);
  held.resolve();
  await expect.element(status).toHaveTextContent("1 usage in 1 repository.");
});

test("says when nothing uses the name", async () => {
  const host = await search(asking({ searching: [shared.id] }));
  tellFinished(host);
  await expect.element(status).toHaveTextContent("No usages found.");
  await expect.element(again).not.toBeInTheDocument();
});

test("a new search ends the one before, and nothing of it is listed", async () => {
  const host = await search();
  const [first] = searches(host) as [Search];
  tellFound(host, usage(1));
  await clickInPlace("value = Client");
  await userEvent.keyboard("{Shift>}{F12}{/Shift}");
  await expect.poll(() => searches(host)).toHaveLength(2);
  expect(newest(host).search).not.toBe(first.search);
  expect(cancelled(host)).toEqual([first.search]);
  host.tell("usages.found", { search: first.search, usages: [usage(7)] });
  tellFinished(host, shared.id, {
    search: first.search,
    problem: { message: "Too slow.", command: null },
  });
  tellFound(host, usage(9));
  await expect.element(options).toHaveLength(1);
  expect(optionLabels()).toEqual([expect.stringContaining("line 9")]);
  expect(page.getByText("Too slow.").elements()).toEqual([]);
});

test("says where to put the cursor when it is on no name", async () => {
  const host = await showFiles(disk(), asking({}));
  await row("client.py").click();
  await clickInPlace("= 1 +");
  await userEvent.keyboard("{Shift>}{F12}{/Shift}");
  await expect
    .element(page.getByText(/then press Shift-F12 to find its usages/))
    .toBeVisible();
  expect(searches(host)).toEqual([]);
});

describe("a search that can't begin", () => {
  test("says why, and can be tried again", async () => {
    let tries = 0;
    const host = await search({
      ...asking({}),
      "usages.find": () => {
        tries += 1;
        if (tries === 1) return breakOff();
        const message = "Nothing says where this is declared.";
        return { ok: false, error: { category: "not-found", message } };
      },
    });
    const problem = panel.getByRole("alert");
    await expect.element(problem).toMatchTextContent("The app gave no answer");
    await expect.element(status).toHaveTextContent("");
    await again.click();
    await expect.element(problem).toMatchTextContent("Nothing says where");
    expect(searches(host)[1]?.place).toEqual(searches(host)[0]?.place);
    await expect.element(list).toHaveFocus();
  });
});

test("says once what goes wrong twice in a repository", async () => {
  const problem = { message: "The disk is slow.", command: null };
  const host = await search(
    asking({ problems: [{ repository: shared.id, ...problem }] }),
  );
  tellFinished(host, shared.id, { problem });
  tellFinished(host, copying.id, { problem });
  await expect.element(again).toBeVisible();
  await expect.element(panel.getByText(problem.message)).toHaveLength(2);
});

test("names a repository that isn't searched when nothing else is found", async () => {
  const message = "svc-copy depends on a package named shared.";
  const host = await search(
    asking({
      searching: [shared.id],
      problems: [{ repository: copying.id, message, command: null }],
    }),
  );
  tellFinished(host);
  await expect.element(status).toHaveTextContent("No usages found.");
  await expect
    .element(panel.getByRole("article", { name: "svc-copy" }))
    .toMatchTextContent(message);
});

test("names each repository that couldn't be searched, and why", async () => {
  const host = await search(
    asking({
      searching: [shared.id],
      problems: [
        {
          repository: copying.id,
          message: "svc-copy has no environment.",
          command: "uv sync --locked",
        },
        { repository: other.id, message: "Not added.", command: null },
      ],
    }),
  );
  const [copyProblem, sharedProblem] = ["svc-copy", "shared"].map((name) =>
    panel.getByRole("article", { name }),
  ) as [typeof panel, typeof panel];
  await expect.element(copyProblem).toMatchTextContent("has no environment");
  await expect.element(copyProblem).toMatchTextContent("uv sync --locked");
  await expect.element(again).not.toBeInTheDocument();
  tellFound(host, usage(1));
  tellFinished(host, shared.id, {
    problem: { message: "ty ended three times.", command: null },
    omitted: 1200,
  });
  await expect
    .element(sharedProblem)
    .toMatchTextContent("ty ended three times.");
  await expect
    .element(
      panel.getByText("The list is full: 1,200 more usages aren't in it."),
    )
    .toBeVisible();
  await expect.element(panel.getByText("Not added.")).not.toBeInTheDocument();
  await expect.element(status).toHaveTextContent("1 usage in 1 repository.");
  await again.click();
  await expect.poll(() => searches(host)).toHaveLength(2);
});

describe("by keyboard", () => {
  const three = (host: RecordedHost) =>
    tellFound(
      host,
      usage(150),
      usage(151),
      usage(4, { path: "client.py", repository: copying.id }),
    );

  test("the list has the focus, and Enter opens a usage in the source", async () => {
    const host = await search();
    await expect.element(list).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    three(host);
    await expect.poll(activeOption).toContain("line 150");
    await userEvent.keyboard("{ArrowDown}");
    expect(activeOption()).toContain("line 151");
    await userEvent.keyboard("{Meta>}{ArrowDown}{/Meta}x");
    expect(activeOption()).toContain("line 151");
    await userEvent.keyboard("{Enter}");
    await expect.element(shownTab).toMatchTextContent("report.py");
    await expect.element(source).toHaveFocus();
    expect(cursorLine()).toBe("line_151 = 151");
    await button("Back").click();
    await expect.element(shownTab).toMatchTextContent("client.py");
    await expect.element(panel).toBeVisible();
  });

  test("Escape closes the panel and goes back to the source", async () => {
    const host = await search();
    await expect.element(list).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(panel).not.toBeInTheDocument();
    await expect.element(source).toHaveFocus();
    expect(cursorLine()).toBe("value = Client");
    expect(cancelled(host)).toEqual([newest(host).search]);
    tellFound(host, usage(1));
    await expect.element(panel).not.toBeInTheDocument();
  });

  test("a usage opens with no tab open, and Escape then leaves the focus on the page", async () => {
    const host = await search();
    three(host);
    await expect.element(options).toHaveLength(3);
    await page.getByRole("button", { name: "Close client.py" }).click();
    await expect.element(tab("client.py")).not.toBeInTheDocument();
    list.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(source).toHaveFocus();
    await page.getByRole("button", { name: "Close report.py" }).click();
    list.element().focus();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("main")).toHaveFocus();
  });
});

test("opens the usage that is pressed, and closes by its button", async () => {
  const host = await search();
  tellFound(host, usage(9), usage(120));
  await list.getByText("report.py").click();
  await expect.element(shownTab).toMatchTextContent("client.py");
  await list.click({ position: { x: 20, y: 200 } });
  await expect.element(shownTab).toMatchTextContent("client.py");
  await options.nth(1).click();
  await expect.element(shownTab).toMatchTextContent("report.py");
  await expect.poll(cursorLine).toBe("line_120 = 120");
  await close.click();
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(source).toHaveFocus();
});

test("closes when another workspace is opened", async () => {
  const host = await search({ ...asking({}), ...switchable([filled, tools]) });
  tellFound(host, usage(1));
  await button("Workspace: Services").click();
  await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
  await expect.element(panel).not.toBeInTheDocument();
  expect(cancelled(host)).toEqual([newest(host).search]);
});

test("drops what is in a repository that is removed", async () => {
  let repositories = [shared, copying];
  const host = await search({
    ...asking({}),
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
  });
  tellFound(host, usage(1), usage(1, { repository: copying.id }));
  tellFinished(host, copying.id, { omitted: 1200 });
  const isFull = panel.getByText(/^The list is full/);
  await expect.element(options).toHaveLength(2);
  await expect.element(isFull).toBeVisible();
  repositories = [shared];
  host.tell("workspace.changed", { dropped: [copying.id], located: [] });
  await expect.element(options).toHaveLength(1);
  await expect.element(isFull).not.toBeInTheDocument();
  await expect.element(status).toHaveTextContent("Still searching shared…");
});

const many = (count: number, repository = shared.id) =>
  Array.from({ length: count }, (_, index) =>
    usage(index + 1, { repository, path: `file-${Math.floor(index / 10)}.py` }),
  );

const scroller = () => list.element().parentElement as HTMLElement;
const topOf = (text: RegExp) =>
  list.getByRole("option", { name: text }).element().getBoundingClientRect()
    .top;

test("draws only the rows in sight", async () => {
  const host = await search();
  const usages = many(2518);
  for (let from = 0; from < usages.length; from += 500) {
    tellFound(host, ...usages.slice(from, from + 500));
  }
  await expect.element(options.first()).toHaveAttribute("aria-setsize", "2518");
  expect(list.element().childElementCount).toBeLessThan(200);
  await userEvent.keyboard("{End}");
  await expect.poll(activeOption).toContain("line 2518,");
  const last = list.getByRole("option", { name: /line 2518,/ });
  await expect.element(last).toHaveAttribute("aria-posinset", "2518");
  await expect.element(last).toBeInViewport();
  expect(list.element().childElementCount).toBeLessThan(200);
  scroller().scrollTop = 0;
  await expect.element(options.first()).toBeInViewport();
  expect(activeOption()).toContain("line 2518,");
  await userEvent.keyboard("{PageUp}");
  await expect.poll(activeOption).not.toContain("line 2518,");
  await userEvent.keyboard("{Home}");
  await expect.poll(activeOption).toContain("line 1,");
});

describe("what comes later keeps in its place", () => {
  const inCopy = many(300, copying.id);

  test("the first row in sight", async () => {
    const host = await search();
    tellFound(host, ...many(20), ...inCopy);
    await expect
      .element(options.first())
      .toHaveAttribute("aria-setsize", "320");
    scroller().scrollTop = 2500;
    const watched = /line 90, svc-copy/;
    await expect
      .element(list.getByRole("option", { name: watched }))
      .toBeInViewport();
    const before = topOf(watched);
    tellFound(host, ...many(80).slice(20));
    await expect
      .element(options.first())
      .toHaveAttribute("aria-setsize", "380");
    await expect.poll(() => topOf(watched)).toBeCloseTo(before, 0);
  });

  test("the chosen row, if it is in sight", async () => {
    const host = await search();
    tellFound(host, usage(5), usage(6), ...inCopy);
    await expect
      .element(options.first())
      .toHaveAttribute("aria-setsize", "302");
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(activeOption).toContain("line 6");
    const before = topOf(/line 6, shared/);
    // These come between the first row and the chosen one.
    tellFound(host, ...Array.from({ length: 4 }, (_, at) => usage(at + 1)));
    await expect
      .element(options.first())
      .toHaveAttribute("aria-setsize", "306");
    await expect.poll(() => topOf(/line 6, shared/)).toBeCloseTo(before, 0);
    expect(activeOption()).toContain("line 6");
  });
});

async function searchWithServer() {
  const host = await search();
  const { repository } = newest(host).place;
  host.tell("servers.changed", [
    {
      repository,
      language: "python",
      state: "ready",
      problem: null,
    },
  ]);
  const corner = page.getByText("Python ready");
  await expect.element(corner).toBeVisible();
  return corner;
}

describe("the look", () => {
  test.each(["light", "dark"])("has readable text in %s", async (scheme) => {
    showIn(scheme);
    const host = await search(
      asking({
        problems: [
          { repository: copying.id, message: "No.", command: "uv sync" },
        ],
      }),
    );
    tellFound(host, usage(1), usage(2, { match: "copy" }));
    tellFinished(host, shared.id, {
      problem: { message: "ty ended.", command: null },
      omitted: 2,
    });
    await expect.element(options).toHaveLength(2);
    for (const { text, contrast } of textsInSight()) {
      expect(contrast, text).toBeGreaterThanOrEqual(4.5);
    }
  });

  const box = (element: Element) => element.getBoundingClientRect();

  test("leaves the source its room, and the servers' corner beside it", async () => {
    const corner = await searchWithServer();
    expect(box(panel.element()).right).toBe(1280);
    expect(box(panel.element()).width).toBe(360);
    expect(box(source.element()).right).toBeLessThanOrEqual(920);
    expect(box(corner.element()).right).toBeLessThanOrEqual(920);
  });

  test("lies over the source in a small window, not over the servers", async () => {
    const corner = await searchWithServer();
    await page.viewport(640, 480);
    const { left, right, width, bottom } = box(panel.element());
    expect(bottom).toBeLessThanOrEqual(box(corner.element()).top);
    expect(right).toBe(640);
    expect(width).toBe(300);
    expect(box(page.getByRole("main").element()).right).toBe(640);
    expect(document.elementFromPoint(left + 5, 200)?.closest("aside")).toBe(
      panel.element(),
    );
  });
});

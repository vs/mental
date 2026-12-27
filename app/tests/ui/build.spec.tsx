import { flushSync } from "react-dom";
import { beforeEach, describe, expect, onTestFinished, test, vi } from "vitest";
import { type Locator, page, userEvent } from "vitest/browser";
import type {
  Build,
  BuildEnd,
  BuildProblem,
  Reply,
  Repository,
} from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import { breakOff } from "../support/failing-host.ts";
import {
  type LiveAnswers,
  missingSvcLive,
  type RecordedHost,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  row,
  showApp,
  showFiles,
  shownTab,
} from "../support/shown-files.tsx";
import { clickInPlace, cursorLine } from "../support/source.ts";
import { switchable, workspaceList } from "../support/workspace-list.ts";
import "../../ui/theme.css";

const jobs: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c009",
  name: "jobs",
  path: "/code/jobs",
};
const rusty: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c010",
  name: "rusty",
  path: "/code/rusty",
  languages: ["rust"],
};

beforeEach(() => page.viewport(1280, 800));

const disk = (): Disk => ({
  "client.py": "class Client: ...\nvalue = Client\n",
  "rates.py": "first = 1\nsecond = 2\nthird = 3\n",
});

const LOST = "A move of this record can be lost:\ntwo actions race.";
const five: BuildProblem[] = [
  { code: "outcome-unhandled", message: "Not handled.", place: at(0) },
  { code: "state-stranded", message: "Nothing leaves this.", place: null },
  { code: "config-optional", message: "It can be unset.", place: at(1) },
  { code: "move-race", message: LOST, place: at(2) },
  { code: "move-race", message: "Another race.", place: at(0) },
];

function at(line: number): BuildProblem["place"] {
  return { path: "rates.py", line, column: 0 };
}

const finished = (
  how: Partial<Extract<BuildEnd, { kind: "finished" }>> = {},
): BuildEnd => ({
  kind: "finished",
  code: 0,
  problems: five,
  hasModel: true,
  whyUnplaced: null,
  ...how,
});

const failed = (command: string | null): BuildEnd => ({
  kind: "failed",
  message: "No `claude` is on PATH.",
  command,
});

const built = (end: BuildEnd | null, { path, ago = 0 } = { ...shared }) =>
  ({ path, startedAt: Date.now() - ago, end }) satisfies Build;

const tell = (host: RecordedHost, ...told: Parameters<typeof built>) =>
  host.tell("build.changed", built(...told));

const holding = (...repositories: Repository[]): Partial<LiveAnswers> => ({
  "workspace.list": () => workspaceList([{ ...services, repositories }]),
});

const listing = (...builds: Build[]): Partial<LiveAnswers> => ({
  "build.list": () => ({ ok: true, value: builds }),
});

const panel = page.getByRole("complementary", { name: "Model of shared" });
const list = panel.getByRole("listbox", { name: "Problems" });
const options = list.getByRole("option");
const detail = panel.getByRole("region", { name: "The chosen problem" });
const alert = panel.getByRole("alert");
const timer = panel.getByRole("timer");
const news = page.getByRole("status", { name: "Model builds" });
const source = page.getByRole("textbox", { name: /^Source of/ });
const main = page.getByRole("main");
const buildShared = button("Build the model of shared");
const starting = button("Building the model of shared");
const cancelShared = button("Cancel the build of shared");
const result = button("5 problems in shared");
const strip = page.getByRole("region", { name: "Actions" });
const press = (keys: string) => userEvent.keyboard(keys);
const PROBLEMS = "{ControlOrMeta>}j{/ControlOrMeta}";
const USAGES = "{Shift>}{F12}{/Shift}";

/** The desktop part tells of a build before it answers that it started. */
const unanswered: Partial<LiveAnswers> = {
  "build.start": () => new Promise<never>(() => {}),
};

const started = ({ asked }: RecordedHost) =>
  asked.filter(([name]) => name === "build.start");

const cancels = ({ asked }: RecordedHost) =>
  asked.filter(([name]) => name === "build.cancel");

const activeOption = () => {
  const id = document.activeElement?.getAttribute("aria-activedescendant");
  return document.getElementById(id ?? "")?.textContent;
};

/** With the end of a build that ran before the page was there. */
async function showEnded(end: BuildEnd, answers: Partial<LiveAnswers> = {}) {
  const host = await showFiles(disk(), { ...listing(built(end)), ...answers });
  await press(PROBLEMS);
  await expect.element(panel).toBeVisible();
  return host;
}

test("a press builds the model, and its problems come in the panel", async () => {
  const host = await showFiles(disk(), unanswered);
  await expect.element(panel).not.toBeInTheDocument();
  await buildShared.click();
  expect(started(host)).toEqual([["build.start", { repository: shared.id }]]);
  tell(host, null, { ...shared, ago: 65_000 });
  await expect.element(timer).toMatchTextContent(/^1 min [5-9] s$/);
  await expect.element(news).toHaveTextContent("Building the model of shared…");
  await expect.element(cancelShared).toHaveLength(2);

  tell(host, finished());
  await expect
    .element(panel.getByRole("heading", { name: "5 problems" }))
    .toBeVisible();
  await expect.element(timer).not.toBeInTheDocument();
  await expect
    .element(news)
    .toHaveTextContent("The model of shared is built: 5 problems.");
  expect(options.elements().map(({ textContent }) => textContent)).toEqual([
    "outcome-unhandledrates.py:1Not handled.",
    "state-strandedno placeNothing leaves this.",
    "config-optionalrates.py:2It can be unset.",
    `move-racerates.py:3${LOST}`,
    "move-racerates.py:1Another race.",
  ]);
  // What had the focus keeps it: the user can be at something else by now.
  await expect.element(buildShared).toHaveFocus();
});

test("a problem shows its file's name as the tree does", async () => {
  const place = { path: "d/bad-\\xE9.py", line: 0, column: 0 };
  await showEnded(
    finished({ problems: [{ code: "move-race", message: LOST, place }] }),
  );
  await expect
    .element(options.getByTitle("d/bad-\\\\xE9.py"))
    .toHaveTextContent("bad-\\\\xE9.py:1");
});

describe("the strip builds", () => {
  const pressed = async (host: RecordedHost) => {
    await strip.getByRole("button", { name: /^Build model/ }).click();
    return started(host).map(([, params]) => params);
  };

  test("the only Python repository", async () => {
    const host = await showFiles(disk(), {
      ...holding(rusty, shared),
      ...unanswered,
    });
    expect(await pressed(host)).toEqual([{ repository: shared.id }]);
    await expect.element(panel).toBeVisible();
  });

  test("the Python repository of the open file, if there are more", async () => {
    const host = await showFiles(disk(), holding(jobs, shared));
    const unclear = strip.getByRole("button", {
      name: "Build model: open a file of a Python repository first",
    });
    await expect.element(unclear).toHaveAttribute("aria-disabled", "true");
    await unclear.click({ force: true });
    expect(started(host)).toEqual([]);
    await row("client.py").click();
    expect(await pressed(host)).toEqual([{ repository: shared.id }]);
  });

  test("nothing without a workspace", async () => {
    showApp({ "workspace.list": () => workspaceList([]) });
    await expect
      .element(strip.getByRole("button", { name: /^Build model/ }))
      .toHaveAttribute("aria-disabled", "true");
    await press(PROBLEMS);
    await expect
      .element(strip.getByRole("button", { name: "Problems" }))
      .toHaveAttribute("aria-disabled", "true");
  });
});

test("only a Python repository that is there has the button", async () => {
  await showFiles(disk(), holding(shared, rusty, missingSvcLive));
  await expect.element(buildShared).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: /^Build the model/ }))
    .toHaveLength(1);
});

test.each([
  ["in the strip", strip.getByRole("button", { name: "Build model: shared" })],
  ["at the repository", buildShared],
])("a press %s leaves the focus at its button", async (_, pressed) => {
  await showFiles(disk(), unanswered);
  const button = pressed.element();
  await pressed.click();
  await expect.element(panel).toBeVisible();
  expect(document.activeElement).toBe(button);
});

describe("says how a build ended:", () => {
  test("errors in the project and no model", async () => {
    await showEnded(
      finished({ code: 1, hasModel: false, problems: five.slice(0, 1) }),
    );
    await expect
      .element(panel.getByRole("heading", { name: "Errors in the project" }))
      .toBeVisible();
    await expect.element(panel.getByText("There is no model.")).toBeVisible();
    await expect.element(options).toHaveLength(1);
    await expect.element(button("1 problem in shared")).toBeVisible();
  });

  test("errors in the project beside a model", async () => {
    await showEnded(finished({ code: 1 }));
    await expect
      .element(panel.getByRole("heading", { name: "Errors in the project" }))
      .toBeVisible();
    await expect
      .element(panel.getByText("There is no model."))
      .not.toBeInTheDocument();
    expect(result.element().querySelector(".warning")).not.toBeNull();
  });
});

describe("says that a build ended with", () => {
  test("no problems", async () => {
    const host = await showEnded(finished({ problems: [] }));
    await expect
      .element(panel.getByRole("heading", { name: "No problems" }))
      .toBeVisible();
    await expect.element(list).not.toBeInTheDocument();
    await expect.element(button("No problems in shared")).toBeVisible();
    tell(host, finished({ problems: [] }));
    await expect
      .element(news)
      .toHaveTextContent("The model of shared is built: no problems.");
    tell(host, finished({ problems: [], hasModel: false }));
    await expect
      .element(news)
      .toHaveTextContent("shared has no model: no problems.");
  });

  test("why the places aren't known", async () => {
    await showEnded(finished({ whyUnplaced: "anchors.jsonl is gone." }));
    await expect
      .element(panel.getByText("anchors.jsonl is gone."))
      .toBeVisible();
    await expect.element(options).toHaveLength(5);
  });

  test.each(["mentalc build", null])(
    "a failure, with what to run: %s",
    async (command) => {
      const host = await showEnded(failed(command));
      await expect
        .element(alert)
        .toMatchTextContent(`No \`claude\` is on PATH.${command ?? ""}`);
      await expect.element(button("The build of shared failed")).toBeVisible();
      await expect
        .element(buildShared)
        .not.toHaveAttribute("aria-disabled", "true");
      tell(host, failed(command));
      await expect
        .element(news)
        .toHaveTextContent("The model of shared couldn't be built.");
    },
  );
});

describe("a build that can't start", () => {
  test("says why, until it is started again", async () => {
    let answer: LiveAnswers["build.start"] = breakOff;
    const host = await showFiles(disk(), {
      "build.start": (asked) => answer(asked),
    });
    await buildShared.click();
    await expect.element(alert).toMatchTextContent("no answer");
    await expect.element(news).toHaveTextContent("");
    const error = { category: "not-found", message: "It is gone." } as const;
    answer = () => ({ ok: false, error });
    await buildShared.click();
    await expect.element(alert).toMatchTextContent("It is gone.");
    await expect.element(alert).toHaveLength(1);
    let start = () => {};
    answer = () =>
      new Promise((resolve) => {
        start = () => resolve({ ok: true, value: undefined });
      });
    await buildShared.click();
    await expect.element(panel.getByText("Starting the build…")).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
    await expect.element(starting).toHaveLength(2);
    for (const each of starting.all()) {
      await expect.element(each).toHaveAttribute("aria-disabled", "true");
      await each.click({ force: true });
    }
    expect(started(host)).toHaveLength(3);
    tell(host, null);
    start();
    await expect.element(timer).toBeVisible();
    tell(host, finished());
    await expect.element(options).toHaveLength(5);
  });
});

/** With a build that can be canceled, which a test answers. */
async function showRunning() {
  const answered = Promise.withResolvers<Reply<void>>();
  const host = await showFiles(disk(), {
    ...listing(built(null, { ...shared, ago: 1_000 })),
    "build.cancel": () => answered.promise,
  });
  return { host, answer: answered.resolve };
}

describe("a build that runs", () => {
  test("is canceled once, and says so when it has ended", async () => {
    const { host, answer } = await showRunning();
    const cancel = cancelShared.last();
    await cancel.click();
    const canceling = button("Canceling the build of shared");
    await expect.element(canceling).toHaveLength(2);
    for (const each of canceling.all()) await each.click({ force: true });
    // As from a menu that isn't up to date yet.
    host.tell("command.run", { page: "main", id: `build.cancel:${shared.id}` });
    expect(cancels(host)).toEqual([["build.cancel", { path: shared.path }]]);
    await expect.element(news).toHaveTextContent("");
    tell(host, { kind: "canceled" });
    answer({ ok: true, value: undefined });
    await expect
      .element(news)
      .toHaveTextContent("The build of shared was canceled.");
    await expect.element(buildShared).toHaveFocus();
    await button("The build of shared was canceled").click();
    await expect
      .element(panel.getByRole("heading", { name: "Canceled" }))
      .toBeVisible();
  });

  test("is canceled from the strip", async () => {
    const { host } = await showRunning();
    await strip
      .getByRole("button", { name: "Cancel the build of shared" })
      .click();
    expect(cancels(host)).toHaveLength(1);
  });
});

/** The later click of a double click, with the pointer where the first was. */
const clickAgain = (element: Element) =>
  element.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));

/**
 * Stops the page's clock, which a test moves on with what it returns. The page
 * shows then what that changed.
 */
function stoppedClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  onTestFinished(() => void vi.useRealTimers());
  return (milliseconds: number) =>
    flushSync(() => vi.advanceTimersByTime(milliseconds));
}

/** Waits for the page, and leaves a stopped clock where it is. */
const awaiting = (locator: Locator) => expect.element(locator, { interval: 0 });

/** Tells of a build, and leaves nothing for the page to do later. */
const hear = (...told: Parameters<typeof tell>) =>
  flushSync(() => tell(...told));

const PLACES = [
  ["in the strip", strip.getByRole("button", { name: "Build model: shared" })],
  ["at the repository", buildShared],
] as const;
const AGAIN: [string, (button: Element) => unknown][] = [
  ["a double click", clickAgain],
  ["two clicks", (button) => (button as HTMLElement).click()],
  ["Enter pressed twice", () => press("{Enter}")],
];

describe.each(PLACES)("%s", (_, place) => {
  test.each(AGAIN)(
    "a double click starts a build and leaves it running: %s",
    async (_, pressAgain) => {
      const host = await showFiles(disk(), unanswered);
      const pass = stoppedClock();
      const pressed = place.element() as HTMLElement;
      pressed.focus();
      await press("{Enter}");
      expect(started(host)).toHaveLength(1);
      await pressAgain(pressed);
      hear(host, null);
      await awaiting(timer).toBeVisible();
      await pressAgain(pressed);
      pass(999);
      await pressAgain(pressed);
      expect(cancels(host)).toEqual([]);
      expect(started(host)).toHaveLength(1);
      await awaiting(starting).toHaveLength(2);
      expect(document.activeElement).toBe(pressed);

      pass(1);
      expect(cancelShared.elements()).toHaveLength(2);
      expect(document.activeElement).toBe(pressed);
      await press("{Enter}");
      expect(cancels(host)).toHaveLength(1);
      expect(document.activeElement).toBe(pressed);
    },
  );
});

describe("Cancel counts", () => {
  test("from the start of the build, whenever the page hears of it", async () => {
    const pass = stoppedClock();
    const host = await showFiles(disk(), listing());
    hear(host, null, { ...shared, ago: 600 });
    pass(399);
    expect(starting.elements()).toHaveLength(2);
    pass(1);
    expect(cancelShared.elements()).toHaveLength(2);
  });

  test("a second later at most if the clock was set back", async () => {
    const pass = stoppedClock();
    const host = await showFiles(disk(), listing());
    hear(host, null, { ...shared, ago: -3_600_000 });
    pass(999);
    expect(starting.elements()).toHaveLength(2);
    pass(1);
    expect(cancelShared.elements()).toHaveLength(2);
  });

  test("at once for a build that has run for 25 days", async () => {
    // A browser takes a delay below -2 ** 31 ms for one of up to 25 days.
    const ago = 2 ** 31 + 60_000;
    await showFiles(disk(), listing(built(null, { ...shared, ago })));
    await expect.element(cancelShared).toHaveLength(2);
  });

  test("for each build anew, from the palette and the menu too", async () => {
    const pass = stoppedClock();
    const host = await showFiles(disk(), holding(shared, jobs));
    const cancel = () =>
      host.tell("command.run", {
        page: "main",
        id: `build.cancel:${shared.id}`,
      });
    hear(host, null);
    await awaiting(starting).toBeVisible();
    pass(700);
    hear(host, null, { ...jobs, ago: 0 });
    cancel();
    expect(cancels(host)).toEqual([]);
    pass(300);
    expect(cancelShared.elements()).toHaveLength(1);
    expect(button("Building the model of jobs").elements()).toHaveLength(1);
    hear(host, finished());
    hear(host, null);
    await awaiting(starting).toBeVisible();
    cancel();
    expect(cancels(host)).toEqual([]);
    pass(1_000);
    expect(cancelShared.elements()).toHaveLength(1);
    cancel();
    expect(cancels(host)).toHaveLength(1);
  });
});

describe("a double click", () => {
  test("cancels a build and doesn't start another", async () => {
    const { host, answer } = await showRunning();
    await cancelShared.last().click();
    tell(host, { kind: "canceled" });
    answer({ ok: true, value: undefined });
    await expect.element(buildShared).toBeVisible();
    clickAgain(buildShared.last().element());
    expect(started(host)).toEqual([]);
  });
});

describe("a build whose cancel is answered", () => {
  test("goes on if it can't be canceled, which says why", async () => {
    const { host, answer } = await showRunning();
    await press(PROBLEMS);
    await cancelShared.last().click();
    const error = {
      category: "unavailable",
      message: "It didn't end.",
    } as const;
    answer({ ok: false, error });
    await expect.element(alert).toMatchTextContent("It didn't end.");
    await expect.element(timer).toBeVisible();
    await expect.element(cancelShared).toHaveLength(2);
    tell(host, finished());
    await expect.element(options).toHaveLength(5);
    await expect.element(alert).not.toBeInTheDocument();
  });

  test("says what it found if it ended before the cancel", async () => {
    const { host, answer } = await showRunning();
    await cancelShared.last().click();
    tell(host, finished());
    answer({ ok: true, value: undefined });
    await expect.element(result).toBeVisible();
    await expect.element(buildShared).toBeVisible();
  });
});

describe("the reason why a build can't start", () => {
  const refusing: Partial<LiveAnswers> = { "build.start": breakOff };

  test("is shown until a build of its folder is told of", async () => {
    const host = await showFiles(disk(), {
      ...holding(shared, jobs),
      ...refusing,
    });
    await buildShared.click();
    await expect.element(alert).toBeVisible();
    await expect.element(button("The build of shared failed")).toBeVisible();
    tell(host, finished(), jobs);
    await expect.element(button("5 problems in jobs")).toBeVisible();
    await expect.element(alert).toBeVisible();
    tell(host, finished());
    await expect.element(options).toHaveLength(5);
    await expect.element(alert).not.toBeInTheDocument();
    await expect.element(result).toBeVisible();
  });

  test("isn't shown once its build is told of before the answer", async () => {
    let refuse = () => {};
    const host = await showFiles(disk(), {
      "build.start": () =>
        new Promise((_, reject) => {
          refuse = () => reject(new Error("Late."));
        }),
    });
    await buildShared.click();
    tell(host, finished());
    await expect.element(options).toHaveLength(5);
    refuse();
    // By the time that a key was pressed, the page has the answer.
    await press("{Shift}");
    await expect.element(result).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });

  test("isn't shown beside a build that is listed as running", async () => {
    let answer: LiveAnswers["build.list"] = breakOff;
    await showFiles(disk(), {
      ...refusing,
      "build.list": () => answer({}),
    });
    await buildShared.click();
    await expect.element(alert).toBeVisible();
    answer = () => ({ ok: true, value: [built(null)] });
    await button("Try again").click();
    await expect.element(timer).toBeVisible();
    await expect.element(alert).not.toBeInTheDocument();
  });

  test("is in a panel that Command-J closes", async () => {
    await showFiles(disk(), refusing);
    await buildShared.click();
    await expect.element(alert).toBeVisible();
    await press(PROBLEMS);
    await expect.element(panel).not.toBeInTheDocument();
  });
});

const moved = { ...shared, path: "/code/moved" };

/** Shows it, and what locates it. */
async function showLocatable(answers: Partial<LiveAnswers>) {
  let repositories = [shared];
  const host = await showFiles(disk(), {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
    ...answers,
  });
  const locate = (to = moved) => {
    repositories = [to];
    host.tell("workspace.changed", { dropped: [], located: [shared.id] });
  };
  return { host, locate };
}

test("a repository can be built where it was once its start has moved away", async () => {
  const start = Promise.withResolvers<{ ok: true; value: undefined }>();
  const { host, locate } = await showLocatable({
    "build.start": () => start.promise,
  });
  await buildShared.click();
  await expect.element(panel.getByText("Starting the build…")).toBeVisible();
  locate();
  await expect.element(buildShared).toBeVisible();
  tell(host, finished(), { ...moved, ago: 0 });
  start.resolve({ ok: true, value: undefined });
  await expect.element(result).toBeVisible();
  locate(shared);
  await expect.element(result).not.toBeInTheDocument();
  await expect.element(buildShared).toBeVisible();
});

describe("a repository that is located somewhere else", () => {
  test("still shows why its build was ended", async () => {
    const { host, locate } = await showLocatable(listing(built(null)));
    await press(PROBLEMS);
    await expect.element(timer).toBeVisible();
    tell(host, failed(null));
    tell(host, failed(null), { ...moved, ago: 0 });
    locate();
    await expect
      .element(news)
      .toHaveTextContent("The model of shared couldn't be built.");
    await expect.element(alert).toMatchTextContent("No `claude` is on PATH.");
    await press(PROBLEMS);
    await expect.element(panel).not.toBeInTheDocument();
    await press(PROBLEMS);
    await expect.element(alert).toBeVisible();
  });

  test("doesn't show the problems of the folder before", async () => {
    const { locate } = await showLocatable(listing(built(finished())));
    await press(PROBLEMS);
    await expect.element(options).toHaveLength(5);
    locate();
    await expect.element(panel).not.toBeInTheDocument();
    await expect.element(result).not.toBeInTheDocument();
  });

  test("doesn't show why the folder before wasn't built", async () => {
    const { locate } = await showLocatable({ "build.start": breakOff });
    await buildShared.click();
    await expect.element(alert).toBeVisible();
    locate();
    await expect.element(panel).not.toBeInTheDocument();
    await expect
      .element(button("The build of shared failed"))
      .not.toBeInTheDocument();
  });
});

describe("the builds that ran before the page did", () => {
  test.each([
    [3_725_000, "1 h 2 min"],
    [7 * 3_600_000, "7 h 0 min"],
    [48 * 3_600_000, "48 h 0 min"],
  ])("are shown, with the %i ms since they started", async (ago, text) => {
    await showFiles(disk(), listing(built(null, { ...shared, ago })));
    await button("The model of shared is being built").click();
    await expect.element(timer).toHaveTextContent(text);
    await expect.element(news).toHaveTextContent("");
  });

  test("don't replace what came since", async () => {
    let list = () => {};
    const late: LiveAnswers["build.list"] = () =>
      new Promise((resolve) => {
        list = () =>
          resolve({ ok: true, value: [built(null), built(null, jobs)] });
      });
    const host = await showFiles(disk(), {
      ...holding(shared, jobs),
      "build.list": late,
    });
    tell(host, finished());
    await expect.element(result).toBeVisible();
    list();
    await expect
      .element(button("The model of jobs is being built"))
      .toBeVisible();
    await expect.element(result).toBeVisible();
  });

  test("can be asked for again", async () => {
    let answer: LiveAnswers["build.list"] = breakOff;
    await showFiles(disk(), { "build.list": () => answer({}) });
    const refusal = main.getByText(/no answer/);
    await expect.element(refusal).toBeVisible();
    answer = () => ({ ok: true, value: [built(finished())] });
    await button("Try again").click();
    await expect.element(result).toBeVisible();
    await expect.element(refusal).not.toBeInTheDocument();
  });
});

describe("a clock that was set back", () => {
  test("shows no time below zero", async () => {
    await showFiles(disk(), listing(built(null, { ...shared, ago: -60_000 })));
    await press(PROBLEMS);
    await expect.element(timer).toHaveTextContent("0 s");
  });
});

test("the time goes on without a word to a screen reader", async () => {
  await showFiles(disk(), listing(built(null)));
  await press(PROBLEMS);
  await expect.element(timer).toBeVisible();
  const said = vi.fn();
  const spoken = new MutationObserver(said);
  onTestFinished(() => spoken.disconnect());
  for (const each of document.querySelectorAll("[role=status], [aria-live]")) {
    spoken.observe(each, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  }
  const before = timer.element().textContent;
  await expect
    .poll(() => timer.element().textContent, { timeout: 5_000 })
    .not.toBe(before);
  expect(said).not.toHaveBeenCalled();
  expect(timer.element().closest("[role=status], [aria-live]")).toBeNull();
});

const hasPanelFocus = () => panel.element().contains(document.activeElement);

describe("the keyboard", () => {
  test("goes through the problems and opens their places", async () => {
    await showEnded(finished());
    await expect.element(list).toHaveFocus();
    expect(activeOption()).toContain("Not handled.");
    await expect.element(detail).toHaveTextContent("Not handled.");
    await press("{ArrowDown}{ArrowDown}{ArrowDown}");
    await expect.element(detail).toHaveTextContent(LOST.replace("\n", " "));
    await press("{Enter}");
    await expect.element(shownTab).toHaveTextContent("rates.py");
    await expect.element(source).toHaveFocus();
    await expect.poll(cursorLine).toBe("third = 3");
    await expect.element(list).toBeVisible();
    await press(PROBLEMS);
    await expect.element(panel).not.toBeInTheDocument();
    await expect.element(source).toHaveFocus();
    await press(PROBLEMS);
    await expect.element(list).toHaveFocus();
    await press("{Escape}");
    await expect.element(panel).not.toBeInTheDocument();
    await expect.element(source).toHaveFocus();
  });

  test("stays at a problem that has no place", async () => {
    await showEnded(finished());
    await press("{ArrowDown}{Enter}");
    await expect
      .element(detail)
      .toHaveTextContent("Nothing leaves this.mentalc names no place for it.");
    await expect.element(list).toHaveFocus();
    await expect.element(shownTab).not.toBeInTheDocument();
  });
});

describe("the keyboard and what is beside the page", () => {
  test("goes between usages and problems, and keeps both", async () => {
    await showFiles(disk(), listing(built(finished())));
    await row("client.py").click();
    await clickInPlace("value = Client");
    await press(USAGES);
    const usages = page.getByRole("listbox", { name: "Usages of Client" });
    await expect.element(usages).toHaveFocus();
    await press(PROBLEMS);
    await expect.element(list).toHaveFocus();
    await expect.element(usages).not.toBeInTheDocument();
    await press(PROBLEMS);
    await expect.element(usages).toHaveFocus();
    await expect.element(list).not.toBeInTheDocument();
    await press(PROBLEMS);
    await clickInPlace("value = Client");
    await press(USAGES);
    await expect.element(usages).toHaveFocus();
    await expect.element(list).not.toBeInTheDocument();
  });

  test("keeps a focus when the list goes for the next build", async () => {
    const host = await showEnded(finished());
    await expect.element(list).toHaveFocus();
    tell(host, null);
    await expect.element(timer).toBeVisible();
    await expect.poll(hasPanelFocus).toBe(true);
  });

  test("reaches the panel of a build that runs", async () => {
    const host = await showFiles(disk(), listing(built(null)));
    await press(PROBLEMS);
    await expect.element(timer).toBeVisible();
    await expect.poll(hasPanelFocus).toBe(true);
    tell(host, finished());
    await expect.element(list).toHaveFocus();
  });
});

test("a click on a problem opens its place", async () => {
  await showEnded(finished());
  await options.nth(2).click();
  await expect.element(shownTab).toHaveTextContent("rates.py");
  await expect.poll(cursorLine).toBe("second = 2");
  await expect.element(options.nth(2)).toHaveAttribute("aria-selected", "true");
});

describe("a build of a repository that isn't in front", () => {
  const jobsPanel = page.getByRole("complementary", { name: "Model of jobs" });

  test("shows how it ended at its repository", async () => {
    const host = await showFiles(disk(), holding(shared, jobs));
    await row("client.py").click();
    tell(host, finished(), jobs);
    await expect
      .element(news)
      .toHaveTextContent("The model of jobs is built: 5 problems.");
    await expect.element(jobsPanel).not.toBeInTheDocument();
    await button("5 problems in jobs").click();
    await expect.element(jobsPanel).toBeVisible();
    await expect.element(jobsPanel.getByRole("listbox")).toHaveFocus();
  });

  test("comes after the one in front, and the newest before others", async () => {
    await showFiles(disk(), {
      ...holding(shared, jobs),
      ...listing(
        built(finished(), { ...shared, ago: 9_000 }),
        built(finished(), jobs),
      ),
    });
    await press(PROBLEMS);
    await expect.element(jobsPanel).toBeVisible();
    await press(PROBLEMS);
    await expect.element(jobsPanel).not.toBeInTheDocument();
    await row("client.py").click();
    await press(PROBLEMS);
    await expect.element(panel).toBeVisible();
  });

  test("is told of in each workspace that has its folder", async () => {
    const there = { ...tools, repositories: [{ ...shared, id: jobs.id }] };
    const host = await showFiles(disk(), switchable([services, there]));
    tell(host, finished());
    await expect.element(news).toMatchTextContent("is built");
    tell(host, finished(), jobs);
    await expect.element(news).toHaveTextContent("");
    await result.click();
    await expect.element(panel).toBeVisible();
    await button("Workspace: Services").click();
    await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
    await expect.element(button("Workspace: Tools")).toBeVisible();
    await expect.element(panel).not.toBeInTheDocument();
    await expect.element(result).toBeVisible();
    await button("Workspace: Tools").click();
    await page.getByRole("menuitemradio", { name: /^Services/ }).click();
    await expect.element(button("Workspace: Services")).toBeVisible();
    await expect.element(result).toBeVisible();
    await expect.element(panel).not.toBeInTheDocument();
  });
});

test("a removed repository takes its panel away", async () => {
  let repositories = [shared, jobs];
  const host = await showEnded(finished(), {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
  });
  repositories = [jobs];
  host.tell("workspace.changed", { dropped: [shared.id], located: [] });
  await expect.element(panel).not.toBeInTheDocument();
  await expect.element(main).toHaveFocus();
});

test("draws only the problems in sight", async () => {
  const problems = Array.from({ length: 5_000 }, (_, index) => ({
    code: "move-race",
    message: `Race ${index + 1}. ${"It can be lost. ".repeat(20)}`,
    place: at(index % 3),
  }));
  await showEnded(finished({ problems }));
  await expect
    .element(panel.getByRole("heading", { name: "5,000 problems" }))
    .toBeVisible();
  await expect.element(options.first()).toHaveAttribute("aria-setsize", "5000");
  expect(list.element().childElementCount).toBeLessThan(100);
  await press("{End}");
  await expect.poll(activeOption).toContain("Race 5000.");
  await expect
    .element(list.getByRole("option", { name: /Race 5000\./ }))
    .toBeInViewport();
  await press("{PageUp}");
  await expect.poll(activeOption).not.toContain("Race 5000.");
  await press("{Home}");
  await expect.poll(activeOption).toContain("Race 1.");
  await press("a");
  expect(activeOption()).toContain("Race 1.");
  expect(list.element().childElementCount).toBeLessThan(100);
});

test("a long message is cut in its row and whole below", async () => {
  const message = `${"It goes on.\n".repeat(400)}${"x".repeat(4_000)} the end`;
  const long = { code: "long", message, place: at(0) };
  const next = { ...long, message: `The next. ${message}` };
  await showEnded(finished({ problems: [long, next, ...five] }));
  const first = options.first().element();
  const { height, top, bottom } = first.getBoundingClientRect();
  const inside = [...first.children].map((each) =>
    each.getBoundingClientRect(),
  );
  expect(Math.min(...inside.map((each) => each.top)) - top).toBeGreaterThan(3);
  expect(
    bottom - Math.max(...inside.map((each) => each.bottom)),
  ).toBeGreaterThan(3);
  expect(first.textContent?.length).toBeLessThan(400);
  expect(height).toBeLessThan(70);
  expect(options.nth(1).element().getBoundingClientRect().top).toBeCloseTo(
    bottom,
    0,
  );
  const whole = detail.element();
  expect(whole.textContent).toContain(message);
  expect(whole.scrollWidth).toBeLessThanOrEqual(whole.clientWidth);
  expect(whole.scrollHeight).toBeGreaterThan(whole.clientHeight);
  expect(list.element().parentElement?.clientHeight).toBeGreaterThan(250);
  whole.scrollTop = 500;
  await press("{ArrowDown}");
  await expect.element(detail).toMatchTextContent("The next.");
  expect(detail.element().scrollTop).toBe(0);
});

describe("the look", () => {
  const states: [string, BuildEnd | null][] = [
    ["running", null],
    ["canceled", { kind: "canceled" }],
    ["problems", finished({ whyUnplaced: "No places." })],
    ["errors", finished({ code: 1, hasModel: false })],
    ["failure", failed("mentalc build")],
  ];
  const looks = ["light", "dark"].flatMap((scheme) =>
    states.map(([name, end]) => ({ scheme, name, end })),
  );

  test.each(looks)(
    "has readable text in $scheme: $name",
    async ({ scheme, end }) => {
      showIn(scheme);
      await showFiles(disk(), listing(built(end)));
      await press(PROBLEMS);
      await expect.element(panel).toBeVisible();
      for (const { text, contrast } of textsInSight()) {
        expect(contrast, text).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

test("models of repositories with the same name are told apart", async () => {
  const twin = { ...jobs, name: shared.name, path: "/other/shared" };
  const host = await showFiles(disk(), holding(shared, twin));
  await row("client.py").click();
  await expect
    .element(strip.getByRole("button", { name: "Build model: /code/shared" }))
    .toBeVisible();
  tell(host, finished(), twin);
  await expect
    .element(news)
    .toHaveTextContent("The model of /other/shared is built: 5 problems.");
  await button("5 problems in /other/shared").click();
  await expect
    .element(
      page.getByRole("complementary", { name: "Model of /other/shared" }),
    )
    .toBeVisible();
  await button("Build the model of /other/shared").click();
  await expect
    .poll(() => started(host))
    .toEqual([["build.start", { repository: twin.id }]]);
});

test.each([
  [2, 270],
  [1, 210],
])("a page is one row in a list lower than %i rows", async (rows, height) => {
  await page.viewport(1280, height);
  await showEnded(finished());
  await expect.poll(activeOption).toContain("Not handled.");
  const scroller = list.element().closest(".scrolls-rows") as Element;
  const pitch = options.first().element().clientHeight;
  expect(Math.ceil(scroller.clientHeight / pitch)).toBe(rows);
  await press("{PageDown}");
  await expect.poll(activeOption).toContain("Nothing leaves this.");
  await press("{PageUp}");
  await expect.poll(activeOption).toContain("Not handled.");
});

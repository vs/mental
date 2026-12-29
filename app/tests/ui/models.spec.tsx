import { beforeEach, describe, expect, test } from "vitest";
import { page } from "vitest/browser";
import type { Model, Params, Repository } from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import { breakOff } from "../support/failing-host.ts";
import {
  type LiveAnswers,
  type RecordedHost,
  services,
  shared,
} from "../support/recorded-host.ts";
import { button, showFiles } from "../support/shown-files.tsx";
import { switchable, workspaceList } from "../support/workspace-list.ts";
import "../../ui/theme.css";

const { path } = shared;
const jobs: Repository = {
  ...shared,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c009",
  name: "jobs",
  path: "/code/jobs",
};
const builtAt = new Date(2026, 11, 24, 9, 5).getTime();
const UNREADABLE = "The model can't be read: make it readable.";

const piece = page.getByRole("status", { name: "Model", exact: true });
const markOf = (name: string) =>
  button(`Build the model of ${name}`).element().previousElementSibling;
const said = (text: string) =>
  page.getByRole("main").getByRole("alert").filter({ hasText: text });

const show = (answers: Partial<LiveAnswers> = {}) => showFiles({}, answers);
const tell = (host: RecordedHost, model: Model) =>
  host.tell("model.changed", model);

beforeEach(() => page.viewport(1280, 800));

const states: [model: Model, mark: string | undefined, words: string][] = [
  [{ state: "none", path }, undefined, "No model"],
  [{ state: "current", path }, undefined, "Model up to date"],
  [{ state: "out-of-date", path }, "out of date", "Model out of date"],
  [
    { state: "may-be-incomplete", path },
    "may be incomplete",
    "Model may be incomplete",
  ],
  [
    { state: "built-outside", path, builtAt },
    "built outside",
    `Model built outside the app on ${new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(builtAt)}`,
  ],
  [
    { state: "unreadable", path, message: UNREADABLE },
    "can't be read",
    "Model can't be read",
  ],
];

test.each(states)(
  "$state is said in words, and starts no build",
  async (model, mark, words) => {
    const host = await show();
    await expect.element(piece).toHaveTextContent("");
    tell(host, model);
    await expect.element(piece).toHaveTextContent(words);
    expect(markOf("shared")?.textContent).toBe(mark ?? "shared");
    expect(markOf("shared")?.closest("[role=status]")).toBeNull();
    const builds = host.asked.filter(([name]) => name === "build.start");
    expect(builds).toEqual([]);
  },
);

test("a model that can't be read says why, until it can", async () => {
  const asked: Params<"model.read">[] = [];
  const host = await show({
    "model.read": (params) => {
      asked.push(params);
      return { ok: true, value: undefined };
    },
  });
  await expect.poll(() => asked).toContainEqual({ workspace: services.id });
  tell(host, { state: "unreadable", path, message: UNREADABLE });
  await expect.element(said(UNREADABLE)).toBeVisible();
  const before = asked.length;
  await button("Try again").click();
  await expect.poll(() => asked).toHaveLength(before + 1);
  tell(host, { state: "current", path });
  await expect.element(said(UNREADABLE)).not.toBeInTheDocument();
});

test("models that couldn't be asked for can be asked for again", async () => {
  let answer: LiveAnswers["model.read"] = breakOff;
  await show({ "model.read": (params) => answer(params) });
  await expect.element(said("no answer")).toBeVisible();
  answer = () => ({ ok: true, value: undefined });
  await button("Try again").click();
  await expect.element(said("no answer")).not.toBeInTheDocument();
});

test("the models are asked for with each workspace that is opened", async () => {
  const asked: Params<"model.read">[] = [];
  const other = { ...services, id: jobs.id, name: "other" };
  await show({
    ...switchable([services, other]),
    "model.read": (params) => {
      asked.push(params);
      return { ok: true, value: undefined };
    },
  });
  await page.getByRole("button", { name: "Workspace: Services" }).click();
  await page.getByRole("menuitemradio", { name: /^other/ }).click();
  await expect
    .poll(() => [...new Set(asked.map(({ workspace }) => workspace))])
    .toEqual([services.id, other.id]);
});

test("a model has no mark from the press that builds it", async () => {
  const host = await show({ "build.start": () => new Promise(() => {}) });
  tell(host, { state: "out-of-date", path });
  await expect.element(piece).toHaveTextContent("Model out of date");
  await button("Build the model of shared").click();
  await expect.element(piece).toHaveTextContent("");
  await expect.element(page.getByText("out of date")).not.toBeInTheDocument();
});

test("a build that runs has no mark, nor has its end until it is read", async () => {
  const host = await show();
  tell(host, { state: "out-of-date", path });
  await expect.element(piece).toHaveTextContent("Model out of date");
  const running = { path, startedAt: Date.now() - 1_000, end: null };
  host.tell("build.changed", running);
  await expect.element(piece).toHaveTextContent("");
  tell(host, { state: "out-of-date", path });
  await expect.element(button("Cancel the build of shared")).toHaveLength(2);
  await expect.element(piece).toHaveTextContent("");
  await expect.element(page.getByText("out of date")).not.toBeInTheDocument();
  host.tell("build.changed", { ...running, end: { kind: "canceled" } });
  await expect.element(button("Build the model of shared")).toBeVisible();
  await expect.element(piece).toHaveTextContent("");
  tell(host, { state: "may-be-incomplete", path });
  await expect.element(piece).toHaveTextContent("Model may be incomplete");
});

test("each repository has its mark, and none is in the piece if none is chosen", async () => {
  const repositories = [shared, jobs];
  const host = await show({
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
  });
  tell(host, { state: "out-of-date", path });
  tell(host, { state: "may-be-incomplete", path: jobs.path });
  await expect.poll(() => markOf("shared")?.textContent).toBe("out of date");
  expect(markOf("jobs")?.textContent).toBe("may be incomplete");
  await expect.element(piece).toHaveTextContent("");
});

describe("a mark without room", () => {
  /** By fractions of a pixel, which are enough for an ellipsis. */
  const isCut = (element: Element) => {
    const text = document.createRange();
    text.selectNodeContents(element);
    const { width } = element.getBoundingClientRect();
    return text.getBoundingClientRect().width > width;
  };

  test.each([
    { name: "report-jobs", isNameCut: false },
    {
      name: "a-repository-with-a-name-wider-than-the-sidebar",
      isNameCut: true,
    },
  ])("gives way before the name $name does", async ({ name, isNameCut }) => {
    const repositories = [shared, { ...jobs, name }];
    const host = await show({
      "workspace.list": () => workspaceList([{ ...services, repositories }]),
    });
    const running = { path: jobs.path, startedAt: Date.now(), end: null };
    host.tell("build.changed", { ...running, end: { kind: "canceled" } });
    tell(host, { state: "may-be-incomplete", path: jobs.path });
    await expect.poll(() => markOf(name)?.textContent).toMatch("may be");
    const mark = markOf(name) as HTMLElement;
    const shown = page.getByText(name, { exact: true }).first().element();
    expect(shown.className).toBe("repository-name");
    expect([isCut(shown), isCut(mark)]).toEqual([isNameCut, true]);
    expect(mark.title).toBe("may be incomplete");
    expect(getComputedStyle(mark).fontSize).toBe("13px");
  });
});

describe("the look", () => {
  const looks = ["light", "dark"].flatMap((scheme) =>
    states.map(([model]) => ({ scheme, state: model.state, model })),
  );

  test.each(looks)(
    "has readable text in $scheme: $state",
    async ({ scheme, model }) => {
      showIn(scheme);
      tell(await show(), model);
      await expect.element(piece).not.toHaveTextContent("");
      for (const { text, contrast } of textsInSight()) {
        expect(contrast, text).toBeGreaterThanOrEqual(4.5);
      }
    },
  );
});

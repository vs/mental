import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  HostError,
  Libraries,
  Library,
  Params,
  Reply,
} from "../../host/contract.ts";
import { showIn, textsInSight } from "../support/contrast.ts";
import {
  type LiveAnswers,
  services,
  shared,
} from "../support/recorded-host.ts";
import {
  button,
  listAgainWithProblem,
  row,
  showFiles,
  tellChanged,
} from "../support/shown-files.tsx";
import { workspaceList } from "../support/workspace-list.ts";

const tool = { ...shared, languages: ["rust" as const] };

const untrusted = {
  message: "The app runs Cargo in /code/shared only once you trust it.",
  command: null,
  asksTrust: true,
  cargoMessage: null,
};
const unsynced = {
  message: "There is no environment.",
  command: "uv sync",
  asksTrust: false,
  cargoMessage: null,
};
const failed = {
  message: "Cargo can't list the libraries of /code/shared.",
  command: "cargo tree --locked --offline",
  asksTrust: false,
  cargoMessage: `error: no answer from https://${"a".repeat(200)}.dev\n\nCaused by:\n  no network`,
};
const serde: Library = {
  name: "serde",
  version: "1.0.0",
  direct: true,
  standard: false,
  root: "/cargo/registry/src/serde-1.0.0",
  files: ["Cargo.toml", "src/lib.rs"],
  localPath: null,
};

const trustsAsked: Params<"workspace.trust">[] = [];
const section = button("Libraries of shared");
const trust = button("Trust shared");
const waiting = page.getByRole("navigation").getByRole("status").nth(1);
const alerts = page.getByRole("alert");

const listed = (value: Libraries): Reply<Libraries> => ({ ok: true, value });

/** Shows a Rust repository that isn't trusted, with its libraries open. */
async function showUntrusted(answers: Partial<LiveAnswers> = {}) {
  trustsAsked.length = 0;
  let trusted = false;
  const host = await showFiles(
    { "src/main.rs": "" },
    {
      "workspace.list": () =>
        workspaceList([{ ...services, repositories: [{ ...tool, trusted }] }]),
      "workspace.trust": (asked) => {
        trustsAsked.push(asked);
        trusted = true;
        return { ok: true, value: { ...tool, trusted } };
      },
      "libraries.list": () =>
        listed(
          trusted
            ? { found: [serde], problems: [] }
            : { found: [], problems: [untrusted] },
        ),
      ...answers,
    },
  );
  await section.click();
  await expect.element(trust).toBeVisible();
  return host;
}

test("trust is asked once, and the libraries follow without a click", async () => {
  const answer = Promise.withResolvers<Reply<Libraries>>();
  const answers = [
    () => listed({ found: [], problems: [untrusted] }),
    () => answer.promise,
  ];
  await showUntrusted({ "libraries.list": () => answers.shift()?.() as never });
  await expect
    .element(alerts.filter({ hasText: untrusted.message }))
    .toBeVisible();
  await userEvent.keyboard("{Tab}");
  await expect.element(trust).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(waiting).toHaveTextContent("Listing libraries");
  await expect.element(trust).not.toBeInTheDocument();
  await expect.element(section).toHaveFocus();
  answer.resolve(listed({ found: [serde], problems: [] }));
  await expect.element(row("serde 1.0.0")).toBeVisible();
  await expect.element(waiting).toHaveTextContent("");
  expect(trustsAsked).toEqual([{ repository: shared.id, path: shared.path }]);
});

test("a trust that can't be stored says why, and can be given again", async () => {
  const message = "The disk is full.";
  await showUntrusted({
    "workspace.trust": () => ({
      ok: false,
      error: { category: "unavailable", message },
    }),
  });
  await trust.click();
  await expect.element(page.getByText(message)).toBeVisible();
  await expect.element(trust).toBeEnabled();
  await expect.element(waiting).toHaveTextContent("");
});

test("trust that was refused can be given again while the workspaces are listed", async () => {
  let hangs = false;
  let refused = 0;
  await showUntrusted({
    "workspace.list": () =>
      hangs
        ? new Promise(() => {})
        : workspaceList([{ ...services, repositories: [tool] }]),
    "workspace.trust": () => {
      hangs = true;
      refused += 1;
      const message = `Refused ${refused}.`;
      return { ok: false, error: { category: "unavailable", message } };
    },
  });
  await trust.click();
  await expect.element(page.getByText("Refused 1.")).toBeVisible();
  await trust.click();
  await expect.element(page.getByText("Refused 2.")).toBeVisible();
});

test("a trust stored after its request was given up shows the libraries", async () => {
  let trusted = false;
  const message = "The change took too long.";
  const host = await showUntrusted({
    "workspace.list": () =>
      workspaceList([{ ...services, repositories: [{ ...tool, trusted }] }]),
    "workspace.trust": () => ({
      ok: false,
      error: { category: "unavailable", message },
    }),
    "libraries.list": () =>
      listed(
        trusted
          ? { found: [serde], problems: [] }
          : { found: [], problems: [untrusted] },
      ),
  });
  await trust.click();
  await expect.element(page.getByText(message)).toBeVisible();
  trusted = true;
  host.tell("workspace.changed", { unlinked: [], located: [] });
  await expect.element(row("serde 1.0.0")).toBeVisible();
  await expect.element(trust).not.toBeInTheDocument();
});

test("a repository trusted before isn't listed again with the workspaces", async () => {
  const problems: HostError[] = [];
  let asked = 0;
  const host = await showFiles(
    { "src/main.rs": "" },
    {
      "workspace.list": () =>
        workspaceList(
          [{ ...services, repositories: [{ ...tool, trusted: true }] }],
          problems,
        ),
      "libraries.list": () => {
        asked += 1;
        return listed({ found: [serde], problems: [] });
      },
    },
  );
  await section.click();
  await expect.element(row("serde 1.0.0")).toBeVisible();
  expect(asked).toBe(1);
  await listAgainWithProblem(host, problems);
  await section.click();
  await expect.element(row("serde 1.0.0")).not.toBeInTheDocument();
  expect(asked).toBe(1);
});

test("an answer from before the trust is left", async () => {
  const before = Promise.withResolvers<Reply<Libraries>>();
  const after = Promise.withResolvers<Reply<Libraries>>();
  const answers = [
    () => listed({ found: [], problems: [untrusted] }),
    () => before.promise,
    () => after.promise,
  ];
  const host = await showUntrusted({
    "libraries.list": () => answers.shift()?.() as never,
  });
  tellChanged(host, "Cargo.toml");
  await trust.click();
  await expect.element(waiting).toHaveTextContent("Listing libraries");
  before.resolve(listed({ found: [], problems: [untrusted] }));
  await expect.poll(() => answers).toHaveLength(0);
  await expect.element(trust).not.toBeInTheDocument();
  after.resolve(listed({ found: [serde], problems: [] }));
  await expect.element(row("serde 1.0.0")).toBeVisible();
});

test("trust given while the files are listed still lists the libraries", async () => {
  await showUntrusted({ "files.list": () => new Promise(() => {}) });
  await expect.element(page.getByText("Listing files")).toBeVisible();
  await trust.click();
  await expect.element(row("serde 1.0.0")).toBeVisible();
  await expect.element(trust).not.toBeInTheDocument();
});

test("the problem of each language is shown beside the libraries", async () => {
  await showUntrusted({
    "libraries.list": () =>
      listed({ found: [serde], problems: [unsynced, untrusted] }),
  });
  const synced = alerts.filter({ hasText: unsynced.message });
  await expect.element(synced.getByText("uv sync")).toBeVisible();
  await expect.element(synced.getByRole("button")).not.toBeInTheDocument();
  await expect.element(row("serde 1.0.0")).toBeVisible();
});

test("Cargo's message is shown whole beside the alert, not in it", async () => {
  await showUntrusted({
    "libraries.list": () =>
      listed({ found: [], problems: [failed, untrusted] }),
  });
  const said = page.getByRole("figure", { name: "Cargo's message" });
  await expect.element(said).toBeVisible();
  const lines = said.getByText(/no network/).element();
  expect(lines.textContent).toBe(failed.cargoMessage);
  await expect
    .element(alerts.filter({ hasText: failed.message }))
    .toHaveTextContent(`${failed.message}${failed.command}`);
  expect(getComputedStyle(lines).whiteSpaceCollapse).toBe("preserve");
  const sidebar = lines.closest(".sidebar-trees") as HTMLElement;
  expect(sidebar.scrollWidth).toBe(sidebar.clientWidth);
  expect(lines.scrollWidth).toBe(lines.clientWidth);
});

test("a problem that Cargo said nothing of has no message", async () => {
  await showUntrusted();
  await expect.element(page.getByRole("figure")).not.toBeInTheDocument();
});

test("the place that says what is awaited is there before it says so", async () => {
  const answer = Promise.withResolvers<Reply<Libraries>>();
  await showFiles(
    { "src/main.rs": "" },
    { "libraries.list": () => answer.promise },
  );
  await expect.element(waiting).toBeInTheDocument();
  const place = waiting.element();
  expect(place.textContent).toBe("");
  await section.click();
  await expect.element(waiting).toHaveTextContent("Listing libraries");
  expect(waiting.element()).toBe(place);
  answer.resolve(listed({ found: [serde], problems: [] }));
  await expect.element(waiting).toHaveTextContent("");
  expect(waiting.element()).toBe(place);
});

test.each(["light", "dark"])(
  "the question and Cargo's message are readable in %s",
  async (scheme) => {
    showIn(scheme);
    await showUntrusted({
      "libraries.list": () =>
        listed({ found: [], problems: [failed, untrusted] }),
    });
    const texts = textsInSight();
    expect(texts.map(({ text }) => text)).toEqual(
      expect.arrayContaining([
        untrusted.message,
        "Trust shared",
        "Cargo's message",
        failed.cargoMessage,
      ]),
    );
    expect(texts.filter(({ contrast }) => contrast < 4.5)).toEqual([]);
  },
);

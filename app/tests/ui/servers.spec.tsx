import { expect, test } from "vitest";
import { page, userEvent } from "vitest/browser";
import type {
  Params,
  Reply,
  Repository,
  ServerStatus,
} from "../../host/contract.ts";
import { reduceMotion, showIn, textsInSight } from "../support/contrast.ts";
import {
  type LiveAnswers,
  type RecordedHost,
  services,
  shared,
  tools,
} from "../support/recorded-host.ts";
import { button, panel, row, showFiles, tab } from "../support/shown-files.tsx";
import { switchable, workspaceList } from "../support/workspace-list.ts";

type Server = Params<"servers.restart">;
type Problem = NonNullable<ServerStatus["problem"]>;

const both: Repository = {
  ...shared,
  languages: ["python", "rust"],
  trusted: true,
};
const core: Repository = {
  ...both,
  id: "6f0f2f0e-55a5-4c0e-9a55-0f7e35a1c006",
  name: "core",
  path: "/code/core",
};
const python: Server = { repository: shared.id, language: "python" };
const rust: Server = { repository: shared.id, language: "rust" };

const crashed: Problem = {
  message: "ty ended by itself (exit code 101). Restart it to go on.",
  command: null,
  asksProgram: false,
  said: { by: "ty", text: "thread 'main' panicked\nat src/main.rs:1" },
};
const missing: Problem = {
  message: "There is no rust-analyzer. Install it, or pick another one.",
  command: "rustup component add rust-analyzer",
  asksProgram: true,
  said: null,
};
const incomplete: Problem = {
  message: "The crates of Rust's standard library aren't downloaded.",
  command: "cargo fetch --locked",
  asksProgram: false,
  said: null,
};

const disk = {
  "README.md": "",
  "app.py": "import os\n",
  "app.pyi": "",
  "lib.rs": "fn main() {}\n",
};
const spoken = page.getByRole("status", { name: "Language servers" });
const problems = page.getByRole("region", {
  name: "Language server problems",
});

const status = (
  server: Server,
  state: ServerStatus["state"],
  problem: Problem | null = null,
): ServerStatus => ({ ...server, state, problem });

/** Shows the files of a repository, and collects what the page asks for. */
async function showServers(
  repository: Repository = both,
  answers: Partial<LiveAnswers> = {},
) {
  const kept: Server[][] = [];
  const asked: unknown[] = [];
  let repositories = [repository];
  const host = await showFiles(disk, {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
    "servers.keep": ({ servers }) => {
      kept.push(servers);
      return { ok: true, value: undefined };
    },
    "servers.restart": (server) => {
      asked.push(server);
      return { ok: true, value: undefined };
    },
    "servers.pick": () => {
      asked.push("pick");
      return { ok: true, value: undefined };
    },
    ...answers,
  });
  const change = (next: Repository[]) => {
    repositories = next;
    host.tell("workspace.changed", { dropped: [], located: [] });
  };
  const keeps = (...servers: Server[]) =>
    expect.poll(() => kept.at(-1)).toEqual(servers);
  return { host, kept, asked, change, keeps };
}

const done: Reply<void> = { ok: true, value: undefined };
const refused = (message: string): Reply<void> => ({
  ok: false,
  error: { category: "unavailable", message },
});

const tell = (host: RecordedHost, ...statuses: ServerStatus[]) =>
  host.tell("servers.changed", statuses);

test("the servers of the open files are kept until their tabs close", async () => {
  const { keeps } = await showServers();
  await keeps();
  await row("README.md").dblClick();
  await row("app.py").dblClick();
  await keeps(python);
  await row("app.pyi").dblClick();
  await row("lib.rs").dblClick();
  await keeps(python, rust);
  await button("Close app.py").click();
  await expect.element(tab("app.py")).not.toBeInTheDocument();
  await button("Close lib.rs").click();
  await keeps(python);
  await button("Close app.pyi").click();
  await keeps();
});

test.each([
  ["its repository has the language", { languages: [] }, []],
  [
    "its repository is trusted with rust-analyzer",
    { trusted: false },
    [python],
  ],
])("a server is kept only once %s", async (_, lacking, before) => {
  const { keeps, change } = await showServers({ ...both, ...lacking });
  await row("app.py").dblClick();
  await row("lib.rs").dblClick();
  await expect.element(tab("lib.rs")).toBeVisible();
  await keeps(...before);
  change([both]);
  await keeps(python, rust);
});

test("a folder that is gone keeps no server, and one that is back does", async () => {
  const { keeps, change } = await showServers();
  await row("app.py").dblClick();
  await keeps(python);
  change([{ ...both, state: "missing" }]);
  await keeps();
  change([both]);
  await keeps(python);
});

test("servers are asked for again after each change of the workspaces", async () => {
  const { kept, keeps, change } = await showServers();
  await row("app.py").dblClick();
  await keeps(python);
  const before = kept.length;
  change([{ ...both, path: "/elsewhere/shared" }]);
  await expect.poll(() => kept.length).toBeGreaterThan(before);
  expect(kept.at(-1)).toEqual([python]);
});

test("another workspace keeps its own servers, and shows only those", async () => {
  const kept: Server[][] = [];
  const { host } = await showServers(both, {
    ...switchable([{ ...services, repositories: [both] }, tools]),
    "servers.keep": ({ servers }) => {
      kept.push(servers);
      return { ok: true, value: undefined };
    },
  });
  await row("app.py").dblClick();
  tell(host, status(python, "ready"));
  await expect.element(spoken).toHaveTextContent("Python ready");
  await button("Workspace: Services").click();
  await page.getByRole("menuitemradio", { name: /^Tools/ }).click();
  await expect.poll(() => kept.at(-1)).toEqual([]);
  await expect.element(spoken).toHaveTextContent("");
  tell(host, status(python, "failed", crashed));
  await expect.element(button("Workspace: Tools")).toBeVisible();
  await expect.element(problems).not.toBeInTheDocument();
});

test("the state of the servers is said in words at the bottom right", async () => {
  const { host, change } = await showServers();
  await expect.element(spoken).toHaveTextContent("");
  change([both, core]);
  await expect.element(button("core")).toBeVisible();
  const inCore = { ...rust, repository: core.id };
  const said = async (text: string, ...statuses: ServerStatus[]) => {
    tell(host, ...statuses);
    await expect.element(spoken).toHaveTextContent(text);
  };
  await said("Loading Python in shared", status(python, "loading"));
  await said(
    "Loading Rust in core",
    status(python, "ready"),
    status(inCore, "loading"),
  );
  await said(
    "Loading 2 language servers",
    status(python, "loading"),
    status(inCore, "loading"),
  );
  await said("Python ready", status(python, "ready"));
  await said("Rust ready", status(rust, "ready"), status(inCore, "ready"));
  await said("Rust ready", status(inCore, "ready"), status(python, "stopped"));
  await said(
    "Python and Rust ready",
    status(inCore, "ready"),
    status(python, "ready"),
  );
  const piece = spoken.element().firstElementChild as Element;
  const { right, bottom } = piece.getBoundingClientRect();
  expect([right, bottom]).toEqual([innerWidth, innerHeight]);
  await said("", status(python, "stopped"));
});

test("a failed server shows its error and restarts, while files still open", async () => {
  const { host, asked } = await showServers();
  await row("app.py").dblClick();
  tell(host, status(python, "failed", crashed));
  await expect.element(problems).toBeVisible();
  await expect
    .element(problems.getByRole("alert"))
    .toMatchTextContent(crashed.message);
  await expect
    .element(problems.getByRole("figure"))
    .toMatchTextContent("ty's message");
  await expect.element(problems.getByText(/panicked/)).toBeVisible();
  await expect.element(button("Pick another program…")).not.toBeInTheDocument();
  await row("lib.rs").dblClick();
  await expect.element(panel).toMatchTextContent("fn main");
  await expect.element(problems).toBeVisible();
  await button("Restart").click();
  expect(asked).toEqual([python]);
  tell(host, status(python, "loading"));
  await expect.element(problems).not.toBeInTheDocument();
  await expect.element(button("Sidebar")).toBeVisible();
  expect(document.activeElement).not.toBe(document.body);
});

test("a server that is ready but lacks something says what, and restarts", async () => {
  const { host, asked } = await showServers();
  tell(host, status(rust, "ready", incomplete));
  await expect.element(problems.getByText(incomplete.message)).toBeVisible();
  await expect
    .element(problems.getByText(incomplete.command as string))
    .toBeVisible();
  await expect.element(spoken).toHaveTextContent("Rust ready");
  await expect.element(button("Rust is incomplete in shared")).toBeVisible();
  await button("Restart").click();
  expect(asked).toEqual([rust]);
  tell(
    host,
    status(rust, "ready", incomplete),
    status(python, "failed", crashed),
  );
  await expect
    .element(button("2 language servers have problems"))
    .toBeVisible();
  tell(host, status(rust, "ready"), status(python, "ready"));
  await expect.element(problems).not.toBeInTheDocument();
});

test("a missing rust-analyzer says how to install it, or takes another", async () => {
  const { host, asked } = await showServers();
  tell(host, status(rust, "failed", missing));
  await expect.element(problems.getByText(missing.message)).toBeVisible();
  await expect
    .element(problems.getByText(missing.command as string))
    .toBeVisible();
  await expect.element(problems.getByRole("figure")).not.toBeInTheDocument();
  await button("Pick another program…").click();
  expect(asked).toEqual(["pick"]);
});

test("what failed can be put away and brought back by keyboard", async () => {
  const { host, asked } = await showServers();
  tell(host, status(rust, "failed", missing));
  const toggle = button("Rust failed in shared");
  await expect.element(toggle).toHaveAttribute("aria-expanded", "true");
  (toggle.element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(problems).not.toBeInTheDocument();
  await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
  tell(
    host,
    status(rust, "failed", missing),
    status(python, "failed", crashed),
  );
  await expect.element(button("2 language servers failed")).toHaveFocus();
  await expect.element(problems).not.toBeInTheDocument();
  await userEvent.keyboard("{Enter}");
  await expect.element(problems).toBeVisible();
  await userEvent.tab({ shift: true });
  const inPython = problems.getByRole("article", { name: "Python in shared" });
  const restart = inPython.getByRole("button", { name: "Restart" });
  await expect.element(restart).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(asked).toEqual([python]);
  tell(host, status(rust, "failed", missing), status(python, "loading"));
  await expect.element(inPython).not.toBeInTheDocument();
  await expect.element(toggle).toHaveFocus();
  await expect.element(spoken).toHaveTextContent("Loading Python in shared");
});

test("a request that is refused says why, and can be made again", async () => {
  const replies: (() => Reply<void>)[] = [
    () => ({
      ok: false,
      error: { category: "validation", message: "That is a folder." },
    }),
    () => {
      throw new Error("no answer");
    },
    () => ({ ok: true, value: undefined }),
  ];
  let picks = 0;
  const { host } = await showServers(both, {
    "servers.pick": () => {
      picks += 1;
      return (replies.shift() as () => Reply<void>)();
    },
  });
  tell(host, status(rust, "failed", missing));
  await button("Pick another program…").click();
  await expect.element(page.getByText("That is a folder.")).toBeVisible();
  const again = button("Try again");
  await again.click();
  await expect.element(page.getByText(/no answer/)).toBeVisible();
  await again.click();
  await expect.element(again).not.toBeInTheDocument();
  expect(picks).toBe(3);
});

/** Python failed, and its first restart is refused. */
async function showRefusedRestart() {
  const replies = [refused("The disk is slow."), done];
  const { host, keeps } = await showServers(both, {
    "servers.restart": () => replies.shift() as Reply<void>,
  });
  tell(host, status(python, "failed", crashed));
  await button("Restart").click();
  const refusal = problems.getByText("The disk is slow.");
  await expect.element(refusal).toBeVisible();
  return { host, keeps, refusal };
}

test("a refused restart stays until it is made, whatever else is asked", async () => {
  const { keeps, refusal } = await showRefusedRestart();
  await row("lib.rs").dblClick();
  await keeps(rust);
  await expect.element(panel).toMatchTextContent("fn main");
  await expect.element(refusal).toBeVisible();
  await button("Try again").click();
  await expect.element(refusal).not.toBeInTheDocument();
  await expect.element(button("Python failed in shared")).toHaveFocus();
});

test("a refusal goes with its problem, and the next problem comes without it", async () => {
  const { host, refusal } = await showRefusedRestart();
  tell(host, status(python, "ready"));
  await expect.element(problems).not.toBeInTheDocument();
  tell(host, status(python, "failed", crashed));
  await expect.element(problems.getByText(crashed.message)).toBeVisible();
  await expect.element(refusal).not.toBeInTheDocument();
});

const saidOfClosed = page.getByRole("status", {
  name: "Closed language server problems",
});

/** Closes the problems while Python's server is the one that failed. */
async function closeOverPython(answers: Partial<LiveAnswers> = {}) {
  const { host } = await showServers(both, answers);
  tell(host, status(python, "failed", crashed));
  await button("Python failed in shared").click();
  await expect.element(problems).not.toBeInTheDocument();
  return host;
}

test("once closed, the problems stay closed at each new refusal, and the mark tells of it", async () => {
  await closeOverPython({
    "servers.restart": () => refused("The disk is slow."),
  });
  await expect
    .element(saidOfClosed)
    .toHaveTextContent("Python failed in shared");
  await row("app.py").click();
  const palette = "{ControlOrMeta>}{Shift>}p{/Shift}{/ControlOrMeta}";
  for (const count of ["1 request refused", "2 requests refused"]) {
    const mark = button(`Python failed in shared, ${count}`);
    await userEvent.keyboard(palette);
    await userEvent.keyboard("restart python{Enter}");
    await expect.element(mark).toHaveAttribute("aria-expanded", "false");
    await expect.element(saidOfClosed).toMatchTextContent(count);
    await expect.element(problems).not.toBeInTheDocument();
    await expect.element(page.getByRole("tree")).toHaveFocus();
  }
  await button("Python failed in shared, 2 requests refused").click();
  await expect.element(problems.getByText("The disk is slow.")).toBeVisible();
  await expect.element(button("Python failed in shared")).toBeVisible();
  await expect.element(saidOfClosed).toHaveTextContent("");
});

test("closed problems count what is refused about any server, until it is made", async () => {
  let reply: Reply<void> = done;
  const { host } = await showServers(both, {
    "servers.keep": () => reply,
    "servers.restart": () => reply,
  });
  const failed = "Python failed in shared";
  tell(host, status(python, "failed", crashed));
  await button(failed).click();
  reply = refused("The disk is slow.");
  await row("app.py").dblClick();
  await button(`${failed}, 1 request refused`).click();
  await problems.getByRole("button", { name: "Restart" }).click();
  await expect.element(problems.getByText("The disk is slow.")).toHaveLength(2);
  await button(failed).click();
  await expect.element(button(`${failed}, 2 requests refused`)).toBeVisible();
  reply = done;
  await row("lib.rs").dblClick();
  await expect.element(button(`${failed}, 1 request refused`)).toBeVisible();
  tell(host, status(python, "ready"));
  reply = refused("The disk is slow.");
  await button("Close lib.rs").click();
  await expect.element(button("Language servers failed")).toBeVisible();
  await expect.element(problems).toBeVisible();
});

test("closed problems stay closed while a server keeps failing", async () => {
  const { host } = await showServers();
  await expect.element(saidOfClosed).toHaveTextContent("");
  tell(host, status(python, "failed", crashed));
  const mark = button("Python failed in shared");
  await mark.click();
  await expect.element(problems).not.toBeInTheDocument();
  tell(host, status(python, "loading"));
  await expect.element(mark).not.toBeInTheDocument();
  await expect.element(saidOfClosed).toHaveTextContent("");
  tell(host, status(python, "failed", crashed));
  await expect.element(mark).toHaveAttribute("aria-expanded", "false");
  await expect
    .element(saidOfClosed)
    .toHaveTextContent("Python failed in shared");
  await expect.element(problems).not.toBeInTheDocument();
});

test("closed problems open again with the first one after all were solved", async () => {
  const host = await closeOverPython();
  tell(host, status(python, "ready"), status(rust, "loading"));
  await expect
    .element(button("Python failed in shared"))
    .not.toBeInTheDocument();
  tell(host, status(python, "ready"), status(rust, "failed", missing));
  await expect.element(problems.getByText(missing.message)).toBeVisible();
});

test("a refusal with no failed server can be closed, and stays closed", async () => {
  let reply: Reply<void> = done;
  await showServers(both, { "servers.keep": () => reply });
  reply = refused("The disk is slow.");
  await row("app.py").dblClick();
  await expect.element(problems.getByText("The disk is slow.")).toBeVisible();
  await button("Language servers failed").click();
  await expect
    .element(button("Language servers failed, 1 request refused"))
    .toHaveAttribute("aria-expanded", "false");
  await expect.element(problems).not.toBeInTheDocument();
});

test("a server that first fails while the problems are closed keeps them closed", async () => {
  const host = await closeOverPython();
  tell(
    host,
    status(python, "failed", crashed),
    status(rust, "failed", missing),
  );
  await expect
    .element(button("2 language servers failed"))
    .toHaveAttribute("aria-expanded", "false");
  tell(host, status(python, "ready"), status(rust, "loading"));
  await expect.element(spoken).toMatchTextContent("Loading Rust in shared");
  tell(host, status(python, "ready"), status(rust, "failed", missing));
  await expect
    .element(button("Rust failed in shared"))
    .toHaveAttribute("aria-expanded", "false");
  await expect.element(problems).not.toBeInTheDocument();
});

/** Both servers failed, and the test answers what is asked about each. */
async function showBothFailed() {
  const waiting: ((reply: Reply<void>) => void)[] = [];
  const ask = () => new Promise<Reply<void>>((answer) => waiting.push(answer));
  const { host } = await showServers(both, {
    "servers.restart": ask,
    "servers.pick": ask,
  });
  const failed = [
    status(python, "failed", crashed),
    status(rust, "failed", missing),
  ];
  tell(host, ...failed);
  const at = (name: string) => {
    const article = problems.getByRole("article", { name });
    return {
      press: (action: string) =>
        article.getByRole("button", { name: action }).click(),
      refusal: article.getByText("The disk is slow."),
      other: article.getByText("That is a folder."),
    };
  };
  const answer = async (reply: Reply<void>) => {
    await expect.poll(() => waiting.length).toBe(1);
    waiting.pop()?.(reply);
  };
  const inPython = at("Python in shared");
  const inRust = at("Rust in shared");
  return { host, failed, answer, waiting, inPython, inRust };
}

test.each([
  ["restart", "Restart", "Pick another program…"],
  ["pick", "Pick another program…", "Restart"],
])(
  "a refused %s stays beside its server, whatever is asked about another",
  async (first, action, next) => {
    const { answer, waiting, inPython, inRust } = await showBothFailed();
    const [one, other] =
      first === "restart" ? [inPython, inRust] : [inRust, inPython];
    await one.press(action);
    await answer(refused("The disk is slow."));
    await expect.element(one.refusal).toBeVisible();
    await other.press(next);
    await expect.poll(() => waiting.length).toBe(1);
    await expect.element(one.refusal).toBeVisible();
    await expect.element(other.refusal).not.toBeInTheDocument();

    await answer(refused("That is a folder."));
    await expect.element(other.other).toBeVisible();
    await expect.element(one.refusal).toBeVisible();
    await one.press("Try again");
    await answer(done);
    await expect.element(one.refusal).not.toBeInTheDocument();
    await expect.element(other.other).toBeVisible();
  },
);

test("a server that failed again shows no refusal from before", async () => {
  const { host, failed, answer, waiting, inPython, inRust } =
    await showBothFailed();
  await inPython.press("Restart");
  await answer(refused("The disk is slow."));
  await expect.element(inPython.refusal).toBeVisible();
  await inRust.press("Restart");
  await answer(refused("That is a folder."));
  await expect.element(inRust.other).toBeVisible();
  tell(host, status(python, "ready"), status(rust, "failed", missing));
  await expect.element(button("Rust failed in shared")).toBeVisible();
  await expect.element(inRust.other).toBeVisible();
  tell(host, ...failed);
  await inPython.press("Restart");
  await expect.poll(() => waiting.length).toBe(1);
  await expect.element(inPython.refusal).not.toBeInTheDocument();
  await expect.element(inPython.other).not.toBeInTheDocument();
});

/** Shows the files, where each list of servers is answered by the test. */
async function answerKeeps() {
  const kept: { servers: Server[]; answer: (reply: Reply<void>) => void }[] =
    [];
  const { host } = await showServers(both, {
    "servers.keep": ({ servers }) =>
      new Promise((answer) => {
        kept.push({ servers, answer });
      }),
  });
  await row("app.py").dblClick();
  await expect.poll(() => kept.at(-1)?.servers).toEqual([python]);
  const answer = (at: number, reply: Reply<void>) => kept.at(at)?.answer(reply);
  const openRust = async () => {
    await row("lib.rs").dblClick();
    await expect.poll(() => kept.at(-1)?.servers).toEqual([python, rust]);
  };
  return { host, kept, answer, openRust };
}

test("servers that were refused are asked for as they are needed now", async () => {
  const { kept, answer, openRust } = await answerKeeps();
  answer(-1, refused("The disk is slow."));
  await expect.element(button("Try again")).toBeVisible();
  await expect.element(button("Language servers failed")).toBeVisible();
  await openRust();
  const before = kept.length;
  await button("Try again").click();
  await expect.poll(() => kept.length).toBe(before + 1);
  expect(kept.at(-1)?.servers).toEqual([python, rust]);
  answer(-1, done);
  await expect.element(problems).not.toBeInTheDocument();
});

test("servers kept on a second try leave the focus beside what still failed", async () => {
  const { host, answer } = await answerKeeps();
  tell(host, status(rust, "failed", missing));
  answer(-1, refused("The disk is slow."));
  await button("Try again").click();
  answer(-1, done);
  await expect.element(button("Try again")).not.toBeInTheDocument();
  await expect.element(problems).toBeVisible();
  await expect.element(button("Rust failed in shared")).toHaveFocus();
});

test("a late answer to an older request counts for nothing", async () => {
  const { answer, openRust } = await answerKeeps();
  await openRust();
  answer(-1, refused("The newest one."));
  await expect.element(problems.getByText("The newest one.")).toBeVisible();
  answer(-2, done);
  await new Promise(requestAnimationFrame);
  await expect.element(problems.getByText("The newest one.")).toBeVisible();
});

test("a change of state moves nothing else on the page", async () => {
  const { host } = await showServers();
  await row("app.py").dblClick();
  await expect.element(panel).toMatchTextContent("import os");
  const boxes = () =>
    [...document.querySelectorAll(".app > *, .cm-line, [role=treeitem]")]
      .filter((each) => !each.matches(".servers"))
      .map((each) => JSON.stringify(each.getBoundingClientRect()));
  const before = boxes();
  for (const each of [
    status(python, "loading"),
    status(python, "ready"),
    status(python, "failed", crashed),
  ]) {
    tell(host, each);
    const { state } = each;
    const shown = state === "failed" ? problems : spoken.getByText(/Python/);
    await expect.element(shown).toBeVisible();
    expect(boxes()).toEqual(before);
  }
});

test("a long message leaves the way to put it away in sight", async () => {
  await page.viewport(600, 400);
  const { host } = await showServers();
  const text = Array.from({ length: 20 }, () => "word ".repeat(19)).join("\n");
  const long = { ...crashed, said: { by: "ty", text } };
  tell(host, status(python, "failed", long), status(rust, "failed", missing));
  await expect.element(problems).toBeVisible();
  const { top, left, bottom } = problems.element().getBoundingClientRect();
  expect(top).toBeGreaterThanOrEqual(40);
  expect(left).toBeGreaterThanOrEqual(0);
  const toggle = button("2 language servers failed").element();
  expect(bottom).toBeLessThanOrEqual(toggle.getBoundingClientRect().top);
  expect(problems.element().scrollHeight).toBeGreaterThan(
    problems.element().clientHeight,
  );
});

test.each(["light", "dark"])(
  "the state and the problems of servers are readable in %s",
  async (scheme) => {
    showIn(scheme);
    await reduceMotion();
    await page.viewport(1280, 800);
    const { host } = await showServers();
    const unreadable = () =>
      textsInSight().filter(({ contrast }) => contrast < 4.5);
    tell(host, status(python, "loading"), status(rust, "failed", missing));
    await expect.element(spoken).toHaveTextContent("Loading Python in shared");
    expect(unreadable()).toEqual([]);
    tell(host, status(python, "failed", crashed), status(rust, "ready"));
    await expect.element(spoken).toHaveTextContent("Rust ready");
    for (const under of [
      button("Restart"),
      button("Python failed in shared"),
    ]) {
      await under.hover();
      expect(unreadable()).toEqual([]);
    }
  },
);

test("servers of repositories with the same name are told apart", async () => {
  const twin = { ...core, name: shared.name, path: "/other/shared" };
  const repositories = [both, twin];
  const { host } = await showServers(both, {
    "workspace.list": () => workspaceList([{ ...services, repositories }]),
  });
  tell(host, status({ repository: twin.id, language: "rust" }, "loading"));
  await expect
    .element(spoken)
    .toHaveTextContent("Loading Rust in /other/shared");
  tell(host, status(python, "failed", crashed));
  await expect.element(button("Python failed in /code/shared")).toBeVisible();
  await expect
    .element(problems.getByRole("article", { name: "Python in /code/shared" }))
    .toBeVisible();
});

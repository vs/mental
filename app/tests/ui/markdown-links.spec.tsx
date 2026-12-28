import { expect, test, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";
import type { FileContent, Reply } from "../../host/contract.ts";
import type { LiveAnswers } from "../support/recorded-host.ts";
import {
  button,
  type Disk,
  row,
  showFiles,
  shownTab,
  tab,
} from "../support/shown-files.tsx";
import { cursorLine } from "../support/source.ts";

const shownPage = page.getByRole("document", { name: /^Page of / });
const textbox = page.getByRole("textbox");
const shown = () => shownPage.element() as HTMLElement;
/** By its text: where it leads is in its style, which has no name here. */
const link = (text: string) =>
  page.getByRole("link").filter({ hasText: new RegExp(`^${text}$`) });
const notice = page.getByRole("tabpanel").getByRole("alert");
const heading = (name: string) => page.getByRole("heading", { name });

const FAR = "words\n\n".repeat(60);

async function openPage(
  text: string,
  others: Disk = {},
  answers: Partial<LiveAnswers> = {},
) {
  const host = await showFiles({ "README.md": text, ...others }, answers);
  await row("README.md").dblClick();
  await expect.element(shownPage).toHaveAttribute("aria-busy", "false");
  const opened = () =>
    host.asked
      .filter(([name]) => name === "web.open")
      .map(([, params]) => params);
  return { ...host, opened };
}

/** How far below the top of the view it starts. */
const depthOf = (name: string) =>
  heading(name).element().getBoundingClientRect().top -
  shown().getBoundingClientRect().top;

/** What the page shows about where the link leads, before it is followed. */
const leadsTo = (name: string) =>
  getComputedStyle(link(name).element(), "::after").content;

test("goes to a heading of the page, and Back to where the link was", async () => {
  await openPage(`${FAR}[down](#The-Place)\n\n${FAR}# The *place*\n\n${FAR}`);
  link("down").element().scrollIntoView({ block: "center" });
  await expect.poll(() => shown().scrollTop).toBeGreaterThan(100);
  const left = shown().scrollTop;
  for (const _ of [1, 2]) {
    await link("down").click({ scroll: "none" });
    await expect.poll(() => Math.abs(depthOf("The place"))).toBeLessThan(2);
    await expect.element(heading("The place")).toHaveFocus();
    await button("Back").click();
    await expect.poll(() => shown().scrollTop).toBe(left);
  }
  await button("Forward").click();
  await expect.poll(() => Math.abs(depthOf("The place"))).toBeLessThan(2);
  shown().scrollTop = left;
  await link("down").click({ scroll: "none" });
  await button("Back").click();
  await expect.poll(() => shown().scrollTop).toBe(left);
});

test.for(["#top", "#", "README.md"])(
  "%s leads to the start of the page",
  async (address) => {
    await openPage(`# Start\n\n${FAR}[up](${address})\n\n${FAR}`);
    link("up").element().scrollIntoView();
    await link("up").click();
    await expect.poll(() => shown().scrollTop).toBe(0);
    await button("Back").click();
    await expect.poll(() => shown().scrollTop).toBeGreaterThan(100);
  },
);

test("the page has the focus after a link to a start without a heading", async () => {
  await openPage(`${FAR}[up](#top)\n\n${FAR}`);
  await link("up").click();
  await expect.poll(() => shown().scrollTop).toBe(0);
  expect(document.activeElement).toBe(shown());
});

test("goes to a heading named top, if the page has one", async () => {
  await openPage(`[up](#top)\n\n${FAR}# Top\n\n${FAR}`);
  await link("up").click();
  await expect.poll(() => Math.abs(depthOf("Top"))).toBeLessThan(2);
});

test("opens a Markdown file as its page, at a heading of it", async () => {
  await openPage("[other](docs/b.md#deep) [whole](docs/b.md)", {
    "docs/b.md": `# Other\n\n${FAR}## Deep\n\n${FAR}`,
  });
  await link("other").click();
  await expect.element(shownTab).toHaveAccessibleName("b.md");
  await expect.element(heading("Deep")).toBeInTheDocument();
  await expect.poll(() => Math.abs(depthOf("Deep"))).toBeLessThan(2);
  await expect.element(heading("Deep")).toHaveFocus();
  await button("Back").click();
  await expect.element(shownTab).toHaveAccessibleName("README.md");
  await link("whole").click();
  await expect.element(heading("Other")).toBeVisible();
  expect(shown().scrollTop).toBe(0);
});

test("opens a line in the source, also of a Markdown file", async () => {
  await openPage("[code](a.py#L3) [own](#L1) [file](a.py)", {
    "a.py": "one\ntwo\nthree\nfour",
  });
  await link("code").click();
  await expect.element(textbox).toBeVisible();
  await expect.poll(cursorLine).toBe("three");
  await button("Back").click();
  await link("file").click();
  await expect.poll(cursorLine).toBe("one");
  await button("Back").click();
  await link("own").click();
  await expect.element(textbox).toMatchTextContent("[code](a.py#L3)");
  await button("Back").click();
  await expect.element(shownPage).toBeVisible();
});

test("opens an https address once for a click, shown before it", async () => {
  const { opened } = await openPage(
    "[here](https://a.example/x?y#z) [bank](https://p\u0430yp\u0430l.example)",
  );
  const shownFor = async (name: string) => {
    await link(name).hover();
    return leadsTo(name);
  };
  expect(leadsTo("here")).toBe("none");
  expect(await shownFor("here")).toContain("https://a.example/x?y#z");
  expect(await shownFor("bank")).toContain("https://xn--pypl-53dc.example/");
  expect(opened()).toEqual([]);
  await link("here").dblClick();
  await link("bank").click();
  expect(opened()).toEqual([
    { address: "https://a.example/x?y#z" },
    { address: "https://xn--pypl-53dc.example/" },
  ]);
  await expect.element(notice).not.toBeInTheDocument();
});

test("is followed by the keyboard, once for a key", async () => {
  const { opened } = await openPage("[here](https://a.example/) [b](b.md)");
  shown().focus();
  await userEvent.keyboard("{Tab}");
  await expect.element(link("here")).toHaveFocus();
  expect(leadsTo("here")).toContain("https://a.example/");
  expect(getComputedStyle(link("here").element()).outlineStyle).toBe("solid");
  await userEvent.keyboard("{Enter>5/}");
  expect(opened()).toHaveLength(1);
  await userEvent.keyboard("{Tab}");
  await expect.element(link("b")).toHaveFocus();
  await expect.element(link("b")).toHaveAccessibleDescription("shared/b.md");
});

test("shows one address, that of the link under the pointer first", async () => {
  await openPage("# Top\n\n[one](1.md) [two](2.md) [three](3.md)");
  const told = () =>
    ["one", "two", "three"].filter((name) => leadsTo(name) !== "none");
  shown().focus();
  await userEvent.keyboard("{Tab}{Tab}");
  await expect.element(link("two")).toHaveFocus();
  expect(told()).toEqual(["two"]);
  await link("one").hover();
  expect(told()).toEqual(["one"]);
  await link("three").hover();
  expect(told()).toEqual(["three"]);
  await link("two").hover();
  expect(told()).toEqual(["two"]);
  await link("one").hover();
  await heading("Top").hover();
  expect(told()).toEqual(["two"]);
});

test("a middle click opens nothing", async () => {
  const { opened } = await openPage("[here](https://a.example/)");
  const here = link("here").element();
  const middle = { button: 1, bubbles: true, cancelable: true };
  expect(here.dispatchEvent(new MouseEvent("auxclick", middle))).toBe(false);
  expect(opened()).toEqual([]);
  await link("here").click({ modifiers: ["ControlOrMeta"] });
  await link("here").click({ modifiers: ["Shift"] });
  expect(opened()).toHaveLength(2);
});

test("says why a browser didn't open", async () => {
  const message = "Your browser didn't open.";
  await openPage(
    "[here](https://a.example/)",
    {},
    {
      "web.open": () => ({
        ok: false,
        error: { category: "unavailable", message },
      }),
    },
  );
  await link("here").click();
  await expect.element(notice).toMatchTextContent(message);
});

test.for([
  ["javascript:alert(1)", "start with javascript:"],
  ["JaVaScRiPt:alert(1)", "start with javascript:"],
  ["file:///etc/hosts", "start with file:"],
  ["data:text/html,x", "start with data:"],
  ["http://a.example", "start with http:"],
  ["vscode://a", "start with vscode:"],
  ["//a.example/x", "doesn't start with https:"],
  ["https://me:word@a.example", "a user's name or a password"],
  ["../../etc/hosts", "leads out of the repositories"],
  ["a%2f..%2fb.md", "holds a character"],
  ["docs/", "leads to a folder"],
  ["#missing", "no heading"],
] as const)("%s opens nothing, and why is said", async ([address, why]) => {
  const host = await openPage(`[it](<${address}>)`);
  await link("it").hover();
  if (address !== "#missing") expect(leadsTo("it")).toContain(why);
  const before = host.asked.length;
  await link("it").click();
  await expect.element(notice).toMatchTextContent(why);
  expect(host.asked).toHaveLength(before);
  await button("Close").click();
  await expect.element(notice).not.toBeInTheDocument();
});

test("says that a file isn't there, or why it can't be read, and stays", async () => {
  const message = "It is outside the workspace.";
  await openPage(
    "[gone](gone.md#x) [out](out.md)",
    {},
    {
      "files.read": ({ path }) => {
        if (path === "out.md") {
          return { ok: false, error: { category: "validation", message } };
        }
        const text = "[gone](gone.md#x) [out](out.md)";
        return path === "README.md"
          ? { ok: true, value: { kind: "text", text, highlight: true } }
          : { ok: true, value: { kind: "deleted" } };
      },
    },
  );
  await link("gone").click();
  await expect.element(notice).toMatchTextContent("There is no file gone.md");
  await link("out").click();
  await expect.element(notice).toMatchTextContent(message);
  await expect.element(tab("README.md")).toBeVisible();
  await expect.element(shownTab).toHaveAccessibleName("README.md");
});

test("says on the page reached that it has no such heading", async () => {
  await openPage("[other](b.md#gone)", { "b.md": "# Other" });
  await link("other").click();
  await expect.element(heading("Other")).toBeVisible();
  await expect.element(notice).toMatchTextContent("no heading #gone");
});

test.for([
  ["that is too large", { kind: "text", text: "# Far", highlight: false }],
  ["that can't be read", `${">".repeat(10_000)} deep`],
] as const)(
  "names the heading it leads to in a page %s",
  async ([, content]) => {
    await openPage("[far](b.md#far%20off) [whole](b.md)", { "b.md": content });
    const status = page.getByRole("tabpanel").getByRole("status");
    await link("far").click();
    await expect.element(textbox).toBeVisible();
    await expect
      .element(status)
      .toMatchTextContent("The link leads to its heading #far off");
    await button("Back").click();
    await link("whole").click();
    await expect.element(textbox).toBeVisible();
    await expect.element(status).not.toMatchTextContent("heading");
  },
);

test("a link that is slow to open is given up once the user moves on", async () => {
  const slow = Promise.withResolvers<Reply<FileContent>>();
  const text = (text: string): Reply<FileContent> => ({
    ok: true,
    value: { kind: "text", text, highlight: true },
  });
  let reads = 0;
  await openPage(
    "[other](b.md)",
    { "a.py": "" },
    {
      "files.read": ({ path }) => {
        if (path === "a.py") return text("one");
        if (path === "README.md") return text("[other](b.md)");
        reads += 1;
        return slow.promise;
      },
    },
  );
  await link("other").click();
  await vi.waitFor(() => expect(reads).toBe(1));
  await row("a.py").click();
  await expect.element(textbox).toMatchTextContent("one");
  slow.resolve(text("# Other"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  await expect.element(shownTab).toHaveAccessibleName("a.py");
  await expect.element(tab("b.md")).not.toBeInTheDocument();
});

test("a mark in a link leads to its footnote only", async () => {
  const { opened } = await openPage("[a[^1]](https://a.example/)\n\n[^1]: n");
  await button("Footnote 1").click();
  await expect.element(button("Back to mark 1 of footnote 1")).toHaveFocus();
  expect(opened()).toEqual([]);
});

test("where a link leads stays in sight, however long it is", async () => {
  await openPage(`[long](https://a.example/${"x".repeat(7_000)})`);
  await link("long").hover();
  const box = getComputedStyle(link("long").element(), "::after");
  expect(Number.parseFloat(box.height)).toBeLessThan(200);
  expect(Number.parseFloat(box.width)).toBeLessThan(shown().clientWidth);
  expect(shown().scrollWidth).toBe(shown().clientWidth);
  expect(shown().scrollHeight).toBe(shown().clientHeight);
});

test("a screen reader hears a link by its text, and where it leads", async () => {
  await openPage("[here](https://a.example/)");
  await link("here").hover();
  const { nodes } = await cdp().send("Accessibility.queryAXTree", {
    role: "link",
    ...(await documentNode()),
  });
  const heard = nodes.map(({ name, description }) => [
    name?.value,
    description?.value,
  ]);
  expect(heard).toEqual([["here", "https://a.example/"]]);
});

/** The page's own frame, which the browser's tools count apart. */
async function documentNode() {
  const { result } = await cdp().send("Runtime.evaluate", {
    expression: "document.querySelector('iframe').contentDocument",
  });
  return { objectId: result.objectId as string };
}

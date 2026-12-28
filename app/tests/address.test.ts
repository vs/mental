import * as fc from "fast-check";
import { expect, test } from "vitest";
import { MOST_ADDRESS, webAddress } from "../host/web-address.ts";
import { leadsTo, targetOf } from "../ui/state/address.ts";

const app = { id: "app", path: "/work/app" };
const nested = { id: "nested", path: "/work/app/vendor/nested" };
const other = { id: "other", path: "/work/other" };
const repositories = [app, nested, other];

const page = { repository: "app", path: "docs/guide/start.md" };
const at = (address: string, from = page) =>
  targetOf(address, from, repositories);
const file = (path: string, repository = "app") => ({
  kind: "file",
  file: { repository, path },
});

test.each([
  ["next.md", "docs/guide/next.md"],
  ["./next.md", "docs/guide/next.md"],
  ["../a/./b.py", "docs/a/b.py"],
  ["../../README.md", "README.md"],
  ["/README.md", "README.md"],
  ["a%20b.md", "docs/guide/a b.md"],
  ["a b.md", "docs/guide/a b.md"],
  ["%C3%BCber.md", "docs/guide/über.md"],
  ["bad%E9.md", "docs/guide/bad\udce9.md"],
  ["what%3F%23.md", "docs/guide/what?#.md"],
  ["100%.md", "docs/guide/100%.md"],
  ["100%25.md", "docs/guide/100%.md"],
  ["%2e%2e/b.md", "docs/b.md"],
  ["a.md?raw=true", "docs/guide/a.md"],
  ["a.py#main", "docs/guide/a.py"],
  ["a.py#", "docs/guide/a.py"],
  ["a\\b.md", "docs/guide/a\\b.md"],
  ["/\\elsewhere.example/x.md", "\\elsewhere.example/x.md"],
  ["a/x:y.md", "docs/guide/a/x:y.md"],
])("%s is a file of the repository", (address, path) => {
  expect(at(address)).toEqual(file(path));
});

test.each([
  ["#setup", page.path, "setup"],
  ["#", page.path, undefined],
  ["?plain=1", page.path, undefined],
  ["next.md#set-up", "docs/guide/next.md", "set-up"],
  ["next.md?plain=1#a?b", "docs/guide/next.md", "a?b"],
  ["#%D0%BF%D1%83%D1%82%D1%8C", page.path, "путь"],
  ["#Lines", page.path, "Lines"],
  ["#l10", page.path, "l10"],
  ["#L1234567890", page.path, "L1234567890"],
])("%s leads to a heading, if to anything", (address, path, heading) => {
  expect(at(address)).toEqual({
    ...file(path),
    ...(heading && { heading }),
  });
});

test.each([
  ["a.py#L10", 9],
  ["a.py#L10-L20", 9],
  ["a.py#L10-20", 9],
  ["a.py#L10C3-L20C4", 9],
  ["a.py#L1", 0],
  ["a.py#L0", 0],
  ["a.py#L999999999", 999_999_998],
])("%s leads to a line", (address, line) => {
  expect(at(address)).toEqual({ ...file("docs/guide/a.py"), line });
});

test("a file in another repository of the workspace is one of that", () => {
  expect(at("../../../other/a.md")).toEqual(file("a.md", "other"));
  expect(at("/vendor/nested/a.md")).toEqual(file("a.md", "nested"));
  expect(at("../../b.md", { repository: "nested", path: "docs/a.md" })).toEqual(
    file("vendor/b.md"),
  );
});

test("a library's file leads to those around it", () => {
  const library = { repository: "app", path: "/lib/pkg/docs/a.md" };
  expect(at("b.md", library)).toEqual(file("/lib/pkg/docs/b.md"));
  expect(at("../../../../../x.md", library)).toEqual(file("/x.md"));
  expect(at("#x", library)).toEqual({ ...file(library.path), heading: "x" });
  expect(at("/README.md", library)).toMatchObject({
    kind: "refused",
    why: expect.stringContaining("which the app doesn't know"),
  });
});

test.each([
  ["", "There is no address here"],
  ["../../../secret.md", "leads out of the repositories"],
  ["../../../app-other/secret.md", "leads out of the repositories"],
  ["/../secret.md", "leads out of the repositories"],
  ["%2E%2e/%2e%2e/%2e%2e/secret.md", "leads out of the repositories"],
  ["..", "leads to a folder"],
  [".", "leads to a folder"],
  ["/", "leads to a folder"],
  ["images/", "leads to a folder"],
  ["../../..", "leads to a folder"],
  ["..%2f..%2fsecret.md", "holds a character"],
  ["a%00.md", "holds a character"],
  ["a%0A.md", "holds a character"],
  ["a\n.md", "holds a character"],
  ["java\tscript:alert(1)", "holds a character"],
  ["\u0001javascript:alert(1)", "holds a character"],
  ["#a\u0085b", "holds a character"],
  ["//elsewhere.example/x", "names a server"],
  ["javascript:alert(1)", "start with javascript:"],
  ["JaVaScRiPt:alert(1)", "start with javascript:"],
  ["file:///etc/hosts", "start with file:"],
  ["http://elsewhere.example/", "start with http:"],
  ["data:text/html,x", "start with data:"],
  ["blob:https://elsewhere.example/x", "start with blob:"],
  ["mailto:somebody@elsewhere.example", "start with mailto:"],
  ["vscode://file/x", "start with vscode:"],
  ["x-custom.a+b:c", "start with x-custom.a+b:"],
  ["https://", "isn't whole"],
  ["https://a b/", "isn't whole"],
  ["https://name@elsewhere.example/", "a user's name"],
  ["https://:word@elsewhere.example/", "a user's name"],
  ["https://known.example@elsewhere.example/", "a user's name"],
])("%j is refused, and says why", (address, why) => {
  expect(at(address)).toEqual({
    kind: "refused",
    why: expect.stringContaining(why),
  });
});

test.each([
  ["https://a.example", "https://a.example/"],
  ["HTTPS://A.Example/B?c#d", "https://a.example/B?c#d"],
  ["https:a.example/b", "https://a.example/b"],
  ["https://a.example/ü \u202e", "https://a.example/%C3%BC%20%E2%80%AE"],
  ["https://аррlе.example/", "https://xn--l-7sbq6ba.example/"],
])("%s opens in the browser, as it is shown", (address, shown) => {
  expect(at(address)).toEqual({ kind: "web", address: shown });
  expect(webAddress(shown)).toEqual({ address: shown });
});

test("an address can be as long as the limit, and no longer", () => {
  const start = "https://a.example/";
  const longest = start.padEnd(MOST_ADDRESS, "x");
  const shorter = longest.slice(0, -1);
  expect(at(shorter)).toEqual({ kind: "web", address: shorter });
  expect(at(longest)).toEqual({ kind: "web", address: longest });
  const tooLong = {
    kind: "refused",
    why: expect.stringContaining("longer than 8,000 characters"),
  };
  expect(at(`${longest}x`)).toEqual(tooLong);
  // It grows as it is written for a browser.
  expect(at(`${shorter}ü`)).toEqual(tooLong);
  expect(at("x".repeat(MOST_ADDRESS + 1))).toEqual(tooLong);
});

test("no address leads anywhere but to a file or a whole https address", async () => {
  const piece = fc.oneof(
    fc.constantFrom(
      ..."../ ./ / // \\ % %2f %2F %2e %00 # ? : @ L10 https: file: javascript: data: \t \n".split(
        " ",
      ),
    ),
    fc.string({ unit: "binary" }),
  );
  const address = fc.array(piece).map((pieces) => pieces.join(""));
  await fc.assert(
    fc.property(fc.oneof(address, fc.webUrl()), (address) => {
      const target = at(address);
      if (target.kind === "web") {
        const { protocol, username, password, href } = new URL(target.address);
        expect([protocol, username, password]).toEqual(["https:", "", ""]);
        expect(href).toBe(target.address);
        expect(target.address).toMatch(/^[!-~]+$/);
      }
      if (target.kind === "file") {
        const { repository, path } = target.file;
        expect(repositories.map(({ id }) => id)).toContain(repository);
        expect(path).toMatch(/^[^/\0]/);
        const names = path.split("/");
        for (const out of ["", ".", ".."]) expect(names).not.toContain(out);
      }
    }),
    { numRuns: 1_000 },
  );
});

test("the path of any file, encoded, leads to it", async () => {
  const name = fc
    .string({ unit: "grapheme", minLength: 1 })
    .filter((each) => !/^\.\.?$|[/\p{Cc}]/u.test(each));
  await fc.assert(
    fc.property(fc.array(name, { minLength: 1, maxLength: 5 }), (names) => {
      const address = `/${names.map(encodeURIComponent).join("/")}`;
      expect(at(address)).toEqual(file(names.join("/")));
    }),
  );
});

test.each([
  ["https://\u0430.example/x", "https://xn--80a.example/x"],
  ["b.md", "one/docs/b.md"],
  ["b.md#the%20place", "one/docs/b.md#the place"],
  ["../a.py#L10", "one/a.py, line 10"],
  ["#here", "one/docs/a.md#here"],
  ["bad-%FF.md", "one/docs/bad-\\xFF.md"],
  ["javascript:x", expect.stringContaining("javascript:")],
])("before %s is followed, it says %s", (address, told) => {
  const repositories = [{ id: "1", path: "/work/one", name: "one" }];
  const from = { repository: "1", path: "docs/a.md" };
  const target = targetOf(address, from, repositories);
  expect(leadsTo(target, repositories)).toEqual(told);
});

test("a library's file is told by its whole path", () => {
  const repositories = [{ id: "1", path: "/work/one", name: "one" }];
  const from = { repository: "1", path: "/lib/a/README.md" };
  const target = targetOf("b.md", from, repositories);
  expect(leadsTo(target, repositories)).toBe("/lib/a/b.md");
});

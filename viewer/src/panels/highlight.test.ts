import { expect, test } from "vitest";
import { tokens } from "./highlight.js";

test("tokens_for_python_and_java", () => {
  const python = "def run(x):\n    return 'a'  # done\n";
  const tagged = tokens("src/app.py", python).map((token) => [
    python.slice(token.from, token.to),
    token.tag,
  ]);
  expect(tagged).toContainEqual(["def", "tok-keyword"]);
  expect(tagged).toContainEqual(["'a'", "tok-string"]);
  expect(tagged).toContainEqual(["# done", "tok-comment"]);
  const java = "class A { int n = 1; }";
  const javaTags = tokens("src/main/java/A.java", java).map((token) => [
    java.slice(token.from, token.to),
    token.tag,
  ]);
  expect(javaTags).toContainEqual(["class", "tok-keyword"]);
  expect(javaTags).toContainEqual(["1", "tok-number"]);
});

test("tokens_none_for_other_files", () => {
  for (const path of ["uv.lock", "pyproject.toml", "LICENSE", "src/app.pyc"]) {
    expect(tokens(path, "name = 'x'")).toEqual([]);
  }
});

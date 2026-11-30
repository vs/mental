import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMIT, expect, heading, pick, test } from "./fixture.js";

test("f14_rebuild", async ({ page, served }) => {
  await page.goto(served.url);
  await pick(page, "commit", "generate-report-callee-s-commit-0");
  await expect(heading(page)).toHaveText("callee s.commit()");
  const sites = readFileSync(
    join(served.dir, ".mental/model/site.jsonl"),
    "utf8",
  );
  served.write(
    ".mental/model/site.jsonl",
    sites
      .split("\n")
      .filter((line) => !line.includes(`"${COMMIT}"`))
      .join("\n"),
  );
  await expect(heading(page)).toHaveText("src/app/tasks.py", { timeout: 2000 });
  await expect(page.getByRole("alert")).toContainText(
    `${COMMIT} is no longer in the model`,
  );
});

test("f14_source_edit_marks_moved", async ({ page, served }) => {
  await page.goto(served.url);
  await pick(page, "commit", "generate-report-callee-s-commit-0");
  const tasks = readFileSync(join(served.dir, "src/app/tasks.py"), "utf8");
  served.write("src/app/tasks.py", `# an edit above\n${tasks}`);
  const code = page.getByRole("region", { name: "Code" });
  await expect(code.getByText("the quote has moved")).toBeVisible({
    timeout: 2000,
  });
  await expect(code.locator('[data-line="33"]')).toHaveClass(/marked moved/);
});

test("a rebuild the core rejects keeps the model and says why", async ({
  page,
  served,
}) => {
  await page.goto(served.url);
  await expect(page.getByRole("tree")).toBeVisible();
  served.write(".mental/model/format.json", '{"version":1}\n');
  await expect(page.getByRole("alert")).toContainText("format version 1", {
    timeout: 2000,
  });
  await expect(page.getByRole("tree")).toBeVisible();
});

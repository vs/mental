import AxeBuilder from "@axe-core/playwright";
import { expect, heading, test } from "./fixture.js";

test("f15_keyboard_only", async ({ page, served }) => {
  await page.goto(served.url);
  await expect(page.getByRole("tree")).toBeVisible();
  await page.getByRole("treeitem", { name: /^reports/ }).focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("src/app/api.py");
  await page.keyboard.press("ArrowRight");
  await expect(
    page.getByRole("treeitem", { name: /^src\/app\/api\.py/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(heading(page)).not.toHaveText("src/app/api.py");
  await page.getByRole("combobox", { name: "Search the model" }).focus();
  await page.keyboard.type("uv.lock");
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("uv.lock");
});

test("f15_axe_finds_nothing", async ({ page, served }) => {
  await page.goto(served.url);
  await page.getByRole("treeitem", { name: /^src\/app\/tasks\.py/ }).click();
  await expect(heading(page)).toHaveText("src/app/tasks.py");
  const results = await new AxeBuilder({ page }).exclude("canvas").analyze();
  expect(
    results.violations.map(
      (violation) =>
        `${violation.id}: ${violation.nodes.map((node) => node.target).join(", ")}`,
    ),
  ).toEqual([]);
});

test("f10_default_skin", async ({ page, served }) => {
  await page.goto(served.url);
  await expect(page.getByRole("tree")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await expect(page.getByLabel("Picture of the model")).toHaveScreenshot(
    "closed-unit.png",
    { maxDiffPixelRatio: 0.02 },
  );
});

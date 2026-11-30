import { COMMIT, expect, heading, pick, test, UNIT } from "./fixture.js";

test("f11_search_to_focus", async ({ page, served }) => {
  await page.goto(served.url);
  await expect(page.getByRole("tree", { name: "Model" })).toBeVisible();
  await pick(page, "commit", "generate-report-callee-s-commit-0");
  await expect(heading(page)).toHaveText("callee s.commit()");
  await expect(page).toHaveURL(
    new RegExp(`focus=${encodeURIComponent(COMMIT)}`),
  );
  await expect(
    page.getByRole("treeitem", { name: /^src\/app\/tasks\.py/ }),
  ).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("treeitem", { selected: true })).toHaveText(
    /callee s\.commit\(\)/,
  );
  await expect(page.getByRole("navigation", { name: "Breadcrumb" })).toHaveText(
    /src\/app\/tasks\.py.*callee s\.commit\(\)/,
  );
  const url = page.url();
  await page.goto("about:blank");
  await page.goto(url);
  await expect(heading(page)).toHaveText("callee s.commit()");
});

test("f11_back_and_forward", async ({ page, served }) => {
  await page.goto(served.url);
  await page.getByRole("treeitem", { name: /^amqp 5\.4\.2/ }).click();
  await expect(heading(page)).toHaveText("amqp 5.4.2");
  await page.getByRole("treeitem", { name: /^uv\.lock/ }).click();
  await expect(heading(page)).toHaveText("uv.lock");
  await page.goBack();
  await expect(heading(page)).toHaveText("amqp 5.4.2");
  await page.goForward();
  await expect(heading(page)).toHaveText("uv.lock");
});

test("f12_upstream", async ({ page, served }) => {
  await page.goto(served.url);
  await page.getByRole("treeitem", { name: /^sqlalchemy/ }).click();
  await page.getByRole("button", { name: "What leads here" }).click();
  await expect(page).toHaveURL(/trace=up/);
  await expect(
    page.getByRole("button", { name: "What leads here" }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("f12_downstream", async ({ page, served }) => {
  await page.goto(served.url);
  await page.getByRole("treeitem", { name: /^src\/app\/db\.py/ }).click();
  await page.getByRole("button", { name: "What this leads to" }).click();
  await expect(page).toHaveURL(/trace=down/);
  await expect(heading(page)).toHaveText("src/app/db.py");
});

test("f13_code_beside_the_picture", async ({ page, served }) => {
  await page.goto(served.url);
  await pick(page, "commit", "generate-report-callee-s-commit-0");
  const code = page.getByRole("region", { name: "Code" });
  await expect(
    code.getByRole("link", { name: "src/app/tasks.py:32" }),
  ).toHaveAttribute(
    "href",
    /^vscode:\/\/file\/.*mental-viewer-.*\/src\/app\/tasks\.py:32$/,
  );
  await expect(code.locator('[data-line="32"]')).toHaveClass(/marked exact/);
  await expect(
    code.getByText("the quote stands where the anchor says"),
  ).toBeVisible();
  await code.locator('[data-line="52"] button').click();
  await expect(page).toHaveURL(/commit-1/);
  await expect(page.getByRole("region", { name: "Details" })).toContainText(
    `${UNIT}/pin:sqlalchemy`,
  );
});

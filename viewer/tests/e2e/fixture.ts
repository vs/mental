import { spawn } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { test as base, type Page } from "@playwright/test";
import { project } from "../reference.js";

export const repository = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../..",
);

/**
 * `mentaldbg serve` on `dir` with the built viewer, and how to stop it. The
 * binary is built by `mise run viewer:e2e` or `viewer:bench`, so the tests
 * do not wait on cargo.
 */
export async function serve(
  dir: string,
): Promise<{ url: string; stop: () => void }> {
  const server = spawn(
    join(repository, "target/debug/mentaldbg"),
    ["serve", dir, "--ui", join(repository, "viewer/dist")],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const url = await new Promise<string>((resolve, reject) => {
    server.once("exit", (code) =>
      reject(new Error(`mentaldbg serve exited with ${code}`)),
    );
    createInterface({ input: server.stdout }).once("line", resolve);
  });
  return { url, stop: () => server.kill() };
}

/** Writes `text` at `path` under `dir`, making its folders. */
export function writeUnder(dir: string, path: string, text: string): void {
  mkdirSync(dirname(join(dir, path)), { recursive: true });
  writeFileSync(join(dir, path), text);
}

/** A copy of report-jobs with its reference model as `.mental/`, served on 127.0.0.1. */
export type Served = {
  url: string;
  dir: string;
  write(path: string, text: string): void;
};

export const test = base.extend<{ served: Served }>({
  // Playwright reads this parameter as a pattern to learn what a fixture needs.
  served: async ({ baseURL: _none }, use) => {
    const dir = mkdtempSync(join(tmpdir(), "mental-viewer-"));
    const write = (path: string, text: string) => writeUnder(dir, path, text);
    for (const file of project("report-jobs")) write(file.path, file.text);
    const server = await serve(dir);
    await use({ url: server.url, dir, write });
    server.stop();
    rmSync(dir, { recursive: true, force: true });
  },
});

export const UNIT = "reports/unit:reports";
export const COMMIT = `${UNIT}/site:app-tasks-generate-report-callee-s-commit-0`;

/** Searches for `query` and picks the result whose key ends with `key`. */
export async function pick(
  page: Page,
  query: string,
  key: string,
): Promise<void> {
  await page.getByRole("combobox", { name: "Search the model" }).fill(query);
  await page
    .getByRole("option", { name: new RegExp(`${key}$`) })
    .dispatchEvent("mousedown");
}

/** The details panel's heading: the focused node's label. */
export function heading(page: Page) {
  return page.getByRole("region", { name: "Details" }).getByRole("heading");
}

export { expect } from "@playwright/test";

// @vitest-environment jsdom
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

/** The page's globals the viewer starts with: a #root, a Worker, fetch. */
const page = vi.hoisted(() => {
  const root = document.createElement("div");
  root.id = "root";
  document.body.append(root);
  const workers: (string | URL)[] = [];
  class Worker {
    constructor(url: string | URL) {
      workers.push(url);
    }
    addEventListener() {}
    postMessage() {}
    terminate() {}
  }
  Object.assign(globalThis, { Worker, fetch: () => new Promise(() => {}) });
  return { workers };
});

vi.mock("../render/mount.js", () => ({ mount: () => new Promise(() => {}) }));

import "../main.js";
import { start } from "./start.js";

afterEach(cleanup);

test("the page starts the viewer in its #root, with the core and ELK in workers", async () => {
  await act(async () => {});
  expect(screen.getByText(/Loading the model/)).toBeTruthy();
  expect(page.workers.map(String)).toEqual([
    expect.stringContaining("worker"),
    expect.stringContaining("elk-worker"),
  ]);
});

/** Runs `body` with `localStorage` throwing `error` when read. */
async function storageThrowing(error: Error, body: () => Promise<void>) {
  const kept = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => {
      throw error;
    },
  });
  try {
    await body();
  } finally {
    if (kept !== undefined)
      Object.defineProperty(globalThis, "localStorage", kept);
  }
}

test("a browser that blocks the site's data still starts the viewer, keeping no layouts", async () => {
  await storageThrowing(
    new DOMException("the site's data is blocked", "SecurityError"),
    async () => {
      const root = document.createElement("div");
      document.body.append(root);
      await act(async () => start(root));
      expect(root.textContent).toMatch(/Loading the model/);
      root.remove();
    },
  );
});

test("local storage failing other than blocked passes the error on", async () => {
  await storageThrowing(new TypeError("broken"), async () => {
    expect(() => start(document.createElement("div"))).toThrow("broken");
  });
});

test("a page with no #root says so and how to fix it", () => {
  expect(() => start(null)).toThrow(
    "the page has no element with the id `root` to show the viewer in; rebuild it with `mise run viewer`",
  );
});

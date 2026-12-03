import { rmSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { answer, startCore } from "../src/core/core.js";
import { repository, serve, writeUnder } from "../tests/e2e/fixture.js";
import { coreModule } from "../tests/reference.js";
import { generate } from "./generate.js";

const SITES = 5000;
const FILES = 500;
/** Also read by the native bench, `mentaldbg/examples/bench.rs`. */
const dir = join(repository, "target/bench/project");
const files = generate(SITES, FILES);

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? Number.NaN;
}

function report(what: string, ms: number, target?: number): void {
  const verdict =
    target === undefined
      ? "no target"
      : `target ${target} ms, ${ms <= target ? "met" : "MISSED"}`;
  console.log(`bench: ${what}: ${ms.toFixed(1)} ms (${verdict})`);
}

/** When the page drew its whole picture: the first picture after the stage placed every container. */
function wholePicture(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const check = () => {
          const placed = performance.getEntriesByName("scene-placed")[0];
          const drawn =
            placed === undefined
              ? undefined
              : performance
                  .getEntriesByName("picture-drawn")
                  .find((mark) => mark.startTime >= placed.startTime);
          if (drawn === undefined) setTimeout(check, 20);
          else resolve(drawn.startTime);
        };
        check();
      }),
  );
}

test.beforeAll(() => {
  rmSync(dir, { recursive: true, force: true });
  for (const file of files) writeUnder(dir, file.path, file.text);
});

test("the core builds the snapshot", () => {
  startCore(coreModule());
  const times: number[] = [];
  for (let run = 0; run < 5; run += 1) {
    const start = performance.now();
    const reply = answer({ id: run, files });
    times.push(performance.now() - start);
    if ("error" in reply) throw new Error(reply.error);
    expect(
      reply.snapshot.nodes.filter((node) => node.kind === "site"),
    ).toHaveLength(SITES);
  }
  report("buildSnapshot in Node's V8, median of 5", median(times), 1500);
});

/** The time from the latest mark named `after` to the first picture drawn after it. */
function drawnAfter(page: Page, after: string): Promise<number> {
  return page.evaluate(
    (name) =>
      new Promise<number>((resolve) => {
        const check = () => {
          const start = performance.getEntriesByName(name).at(-1)?.startTime;
          const drawn =
            start === undefined
              ? undefined
              : performance
                  .getEntriesByName("picture-drawn")
                  .find((mark) => mark.startTime > start);
          if (start !== undefined && drawn !== undefined) {
            resolve(drawn.startTime - start);
          } else {
            setTimeout(check, 5);
          }
        };
        check();
      }),
    after,
  );
}

test("the page", async ({ page }) => {
  const server = await serve(dir);
  try {
    await page.goto(server.url);
    await page.waitForFunction(
      () => performance.getEntriesByName("picture-drawn").length > 0,
      null,
      { timeout: 60_000 },
    );
    const first = await page.evaluate(
      () => performance.getEntriesByName("picture-drawn")[0]?.startTime ?? 0,
    );
    report("navigation to the first picture", first, 1000);
    report(
      "navigation to the whole picture, first visit",
      await wholePicture(page),
    );
    await page.reload();
    report("reload to the whole picture", await wholePicture(page), 1000);
    console.log(
      `bench: drawing with ${await page.evaluate(() => {
        const gl = document.createElement("canvas").getContext("webgl2");
        const info = gl?.getExtension("WEBGL_debug_renderer_info");
        const renderer =
          gl && info
            ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
            : "no WebGL2";
        return `${renderer}; WebGPU ${"gpu" in navigator ? "present" : "absent"}`;
      })}`,
    );

    const clicks: number[] = [];
    for (const file of [10, 120, 250, 380, 490]) {
      const name = `src/gen/f${String(file).padStart(4, "0")}.py`;
      const item = page.getByRole("treeitem", { name: new RegExp(`^${name}`) });
      await item.scrollIntoViewIfNeeded();
      await page.evaluate(() =>
        document.addEventListener(
          "click",
          () => performance.mark("bench-click"),
          { capture: true, once: true },
        ),
      );
      await item.click();
      clicks.push(await drawnAfter(page, "bench-click"));
    }
    report("click to the new focus drawn, median of 5", median(clicks), 100);

    const p99 = await page.evaluate(async () => {
      const canvas = document.querySelector("canvas");
      if (canvas === null) throw new Error("the page has no canvas");
      const box = canvas.getBoundingClientRect();
      const fire = (type: string, dx: number) =>
        canvas.dispatchEvent(
          new PointerEvent(type, {
            clientX: box.left + box.width / 2 + dx,
            clientY: box.top + box.height / 2,
            bubbles: true,
          }),
        );
      fire("pointerdown", 0);
      const stamps: number[] = [];
      await new Promise<void>((resolve) => {
        const frame = (time: number) => {
          stamps.push(time);
          if (stamps.length > 300) {
            resolve();
            return;
          }
          fire("pointermove", (stamps.length % 200) - 100);
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
      });
      fire("pointerup", 50);
      const gaps = stamps
        .slice(1)
        .map((time, at) => time - (stamps[at] ?? time))
        .sort((a, b) => a - b);
      return gaps[Math.ceil(gaps.length * 0.99) - 1] ?? Number.NaN;
    });
    report("frame time while panning, 99th percentile of 300", p99, 16.7);
  } finally {
    server.stop();
  }
});

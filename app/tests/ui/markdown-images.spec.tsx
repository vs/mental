import { expect, onTestFinished, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { ImageType, Reply, RepositoryImage } from "../../host/contract.ts";
import {
  MOST_PICTURED,
  MOST_PICTURES,
  MOST_PIXELS,
} from "../../ui/pictures.ts";
import { MOST_COPIES } from "../../ui/repeated.ts";
import { reduceMotion } from "../support/contrast.ts";
import { edgeColors } from "../support/pixels.ts";
import type { LiveAnswers } from "../support/recorded-host.ts";
import {
  button,
  depthOf,
  FAR,
  openReadme,
  shown,
  shownPage,
  tellChanged,
} from "../support/shown-files.tsx";

const picture = (name: string) => page.getByRole("img", { name, exact: true });
const imageOf = (name: string) => picture(name).element() as HTMLImageElement;
const pictures = () => [...shown().querySelectorAll("img")];
const heading = page.getByRole("heading", { name: "There" });

const imageIn = (
  type: ImageType,
  bytes: BlobPart[],
): Promise<Reply<RepositoryImage>> =>
  new Blob(bytes).arrayBuffer().then((buffer) => ({
    ok: true,
    value: { type, bytes: new Uint8Array(buffer) },
  }));

const svg = (width: number, height: number, inside = "") =>
  imageIn("image/svg+xml", [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${inside}</svg>`,
  ]);

/** Two looks of one pixel each: black, then white. */
const MOVING = Uint8Array.from([
  ...[0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 1, 0, 1, 0, 0x80, 0, 0],
  ...[0, 0, 0, 255, 255, 255],
  ...[0x21, 0xf9, 4, 0, 50, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
  ...[2, 2, 0x44, 1, 0],
  ...[0x21, 0xf9, 4, 0, 50, 0, 0, 0, 0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0],
  ...[2, 2, 0x4c, 1, 0, 0x3b],
]);

async function stillImage(): Promise<Reply<RepositoryImage>> {
  const canvas = new OffscreenCanvas(2, 2);
  canvas.getContext("2d");
  const blob = await canvas.convertToBlob({ type: "image/webp" });
  return imageIn("image/webp", [blob]);
}

type Images = LiveAnswers["files.image"];

async function openPage(text: string, image: Images = () => svg(40, 20)) {
  const disk = { "README.md": text };
  const host = await openReadme(disk, { "files.image": image });
  const asked = () =>
    host.asked
      .filter(([name]) => name === "files.image")
      .map(([, params]) => (params as { path: string }).path);
  return { host, asked, disk };
}

test("shows the images of the repository, each read once", async () => {
  const { asked } = await openPage(
    "![A *plan*](docs/a.svg) ![Again](./docs/a.svg#L1) ![](/b%20c.svg) ![](b.svg)",
  );
  await expect.element(picture("A plan")).toBeVisible();
  await expect.element(picture("Again")).toBeVisible();
  await expect.element(picture("/b%20c.svg")).toBeVisible();
  await expect.element(picture("b.svg")).toBeVisible();
  const { width, height } = imageOf("A plan").getBoundingClientRect();
  expect([width, height]).toEqual([40, 20]);
  expect(asked()).toEqual(["docs/a.svg", "b c.svg", "b.svg"]);
});

test("until an image is there, its text is, and then why it isn't", async () => {
  const slow = Promise.withResolvers<Reply<RepositoryImage>>();
  await openPage("Look: ![A plan](a.svg)", () => slow.promise);
  expect(shown().textContent).toBe("Look: A plan");
  const message = "There is no file a.svg.";
  slow.resolve({ ok: false, error: { category: "not-found", message } });
  await expect.element(shownPage).toMatchTextContent(`A plan (${message})`);
  expect(pictures()).toEqual([]);
});

test("an app that gives no answer is told in place of the image", async () => {
  await openPage("![A plan](a.svg)", () => Promise.reject(new Error("ended")));
  await expect.element(shownPage).toMatchTextContent("The app gave no answer");
});

test("an image from the internet is a link, and nothing is asked", async () => {
  const contacted = vi.spyOn(globalThis, "fetch");
  const made = vi.spyOn(globalThis, "Image");
  const { host, asked } = await openPage(
    "![far](https://a.example/i.png) [in ![one](https://a.example/i.png) link](https://b.example/)",
  );
  const links = page.getByRole("link");
  await expect.element(links).toHaveLength(2);
  await links.nth(0).click();
  await links.nth(1).click();
  const opened = host.asked.filter(([name]) => name === "web.open");
  expect(opened.map(([, params]) => params)).toEqual([
    { address: "https://a.example/i.png" },
    { address: "https://b.example/" },
  ]);
  expect(links.nth(0).element().getAttribute("aria-description")).toBe(
    "An image from the internet, which isn't loaded: https://a.example/i.png",
  );
  expect(links.nth(1).element().textContent).toBe("in one link");
  expect([asked(), pictures()]).toEqual([[], []]);
  expect(contacted).not.toHaveBeenCalled();
  expect(made).not.toHaveBeenCalled();
});

test.for([
  ["data:image/png;base64,AAAA", "start with data:"],
  ["file:///etc/i.png", "start with file:"],
  ["http://a.example/i.png", "start with http:"],
  ["//a.example/i.png", "doesn't start with https:"],
  ["../../i.png", "leads out of the repositories"],
  ["https://me@a.example/i.png", "a user's name or a password"],
] as const)("the image %s isn't loaded, and why is said", async (given) => {
  const [address, why] = given;
  const { asked } = await openPage(`![it](${address})`);
  await expect.element(shownPage).toMatchTextContent(why);
  expect(page.getByRole("link").elements()).toEqual([]);
  expect([asked(), pictures()]).toEqual([[], []]);
});

test("an image in a link is followed", async () => {
  const { host } = await openPage("[![logo](a.svg)](https://a.example/)");
  await picture("logo").click();
  expect(host.asked).toContainEqual([
    "web.open",
    { address: "https://a.example/" },
  ]);
});

test.for([
  ["damaged", () => imageIn("image/png", ["no image"]), "damaged or empty"],
  ["empty", () => svg(0, 20), "damaged or empty"],
  ["too large to draw", () => svg(MOST_PIXELS / 100, 101), "101 pixels"],
  ["as large as can be", () => svg(MOST_PIXELS / 100, 100), undefined],
  ["a little smaller", () => svg(MOST_PIXELS / 100, 99), undefined],
] as const)("an image that is %s", async ([, image, why]) => {
  const left = watchAddresses();
  await openPage("![A plan](a.svg)", image);
  if (why) {
    await expect.element(shownPage).toMatchTextContent(why);
    expect(left()).toBe(0);
  } else await expect.element(picture("A plan")).toBeVisible();
});

/** Counts the blob addresses that weren't given back. */
function watchAddresses(): () => number {
  const made = vi.spyOn(URL, "createObjectURL");
  const given = vi.spyOn(URL, "revokeObjectURL");
  onTestFinished(() => {
    made.mockRestore();
    given.mockRestore();
  });
  return () => {
    const back = new Set(given.mock.calls.map(([url]) => url));
    return made.mock.results.filter(({ value }) => !back.has(value)).length;
  };
}

test("an image that changes is shown anew, and the last is given back", async () => {
  const left = watchAddresses();
  let width = 40;
  const { host, asked } = await openPage("![A plan](a.svg)", () =>
    svg(width, 20),
  );
  await expect.element(picture("A plan")).toHaveAttribute("width", "40");
  const kept = imageOf("A plan");
  width = 60;
  tellChanged(host, "b.svg");
  tellChanged(host, "a.svg");
  tellChanged(host, "a.svg");
  await expect.element(picture("A plan")).toHaveAttribute("width", "60");
  expect(imageOf("A plan")).toBe(kept);
  await expect.poll(left).toBe(1);
  expect(asked().length).toBeLessThanOrEqual(3);
  await button("Show source").click();
  await expect.poll(left).toBe(0);
});

test("an image that changes while it is read is read again after that", async () => {
  const slow = Promise.withResolvers<Reply<RepositoryImage>>();
  const answers = [slow.promise, svg(60, 20)];
  const { host, asked } = await openPage("![A plan](a.svg)", () =>
    Promise.resolve(answers.shift() as (typeof answers)[number]),
  );
  await expect.poll(asked).toHaveLength(1);
  tellChanged(host, "a.svg");
  await new Promise((later) => setTimeout(later, 100));
  slow.resolve(await svg(40, 20));
  await expect.element(picture("A plan")).toHaveAttribute("width", "60");
  await new Promise((later) => setTimeout(later, 300));
  expect([imageOf("A plan").width, asked().length]).toEqual([60, 2]);
});

test("an image that comes once its page was left is given back", async () => {
  const left = watchAddresses();
  const slow = Promise.withResolvers<Reply<RepositoryImage>>();
  const { asked } = await openPage(
    Array.from({ length: 6 }, (_, at) => `![A](${at}.svg)`).join(" "),
    () => slow.promise,
  );
  await vi.waitFor(() => expect(asked()).toHaveLength(4));
  await button("Show source").click();
  await expect.element(shownPage).not.toBeInTheDocument();
  slow.resolve(await svg(40, 20));
  await vi.waitFor(() =>
    expect(vi.mocked(URL.createObjectURL)).toHaveBeenCalledTimes(4),
  );
  await expect.poll(left).toBe(0);
  expect(asked()).toHaveLength(4);
});

test("shows many images, and says of the rest that they are too many", async () => {
  const left = watchAddresses();
  let reading = 0;
  let most = 0;
  const lines = Array.from(
    { length: MOST_PICTURES + 1 },
    (_, at) => `![A](${at}.svg)`,
  );
  const { host, disk } = await openPage(lines.join("\n"), async () => {
    reading += 1;
    most = Math.max(most, reading);
    const image = await svg(4, 2);
    reading -= 1;
    return image;
  });
  await vi.waitFor(() => expect(pictures()).toHaveLength(MOST_PICTURES), {
    timeout: 10_000,
  });
  expect(most).toBe(4);
  const reasons = [...shown().querySelectorAll(".picture")];
  expect(reasons.map(({ textContent }) => textContent)).toEqual([
    "A (Only 1,000 images show in a page.)",
  ]);
  tellChanged(host, `${MOST_PICTURES}.svg`);

  disk["README.md"] = lines.slice(1).join("\n");
  tellChanged(host, "README.md");
  await expect.poll(() => shown().querySelectorAll(".picture").length).toBe(0);
  expect(pictures()).toHaveLength(MOST_PICTURES);
  await button("Show source").click();
  await expect.poll(left).toBe(0);
});

/** The browser takes a while to read a page's worth of images. */
const LARGE_WAIT = { timeout: 10_000 };

/** The size of a page's images together. */
test.for([
  [-1, 2],
  [0, 2],
  [1, 1],
] as const)(
  "images of %i bytes beyond the limit: %i are shown",
  async (given) => {
    const [beyond, count] = given;
    const half = MOST_PICTURED / 2;
    await openPage("![A](a.svg) ![B](b.svg)", ({ path }) =>
      sizedImage(path === "a.svg" ? half : half + beyond),
    );
    await vi.waitFor(() => expect(pictures()).toHaveLength(count), LARGE_WAIT);
    if (count === 1) {
      await expect
        .element(shownPage, LARGE_WAIT)
        .toMatchTextContent("up to 100 MB of images");
    }
  },
);

/** What follows the end of a GIF is no part of it. */
const sizedImage = (bytes: number) =>
  imageIn("image/gif", [MOVING, " ".repeat(bytes - MOVING.length)]);

test("an image without room among the others gets it once they leave", async () => {
  const { host, asked, disk } = await openPage(
    "![A](a.svg) ![B](b.svg) ![C](c.svg)",
    ({ path }) => sizedImage(path === "c.svg" ? 100 : MOST_PICTURED * 0.6),
  );
  await vi.waitFor(() => expect(pictures()).toHaveLength(2), LARGE_WAIT);
  await expect
    .element(shownPage, LARGE_WAIT)
    .toMatchTextContent("up to 100 MB of images");
  const [first] = pictures().map(({ alt }) => alt);
  const other = first === "A" ? "B" : "A";
  const change = (text: string) => {
    disk["README.md"] = text;
    tellChanged(host, "README.md");
  };
  change("![A](a.svg) ![B](b.svg)");
  await expect.poll(() => shown().textContent).not.toContain("C");
  await new Promise((later) => setTimeout(later, 300));
  expect(asked()).toHaveLength(3);
  change(`![${other}](${other.toLowerCase()}.svg)`);
  await expect.element(picture(other), LARGE_WAIT).toBeVisible();
  expect(asked()).toHaveLength(4);
});

test("an image without room among the others is shown once it is small", async () => {
  let bytes = MOST_PICTURED;
  const { host } = await openPage("![A](a.svg) ![B](b.svg)", ({ path }) =>
    sizedImage(path === "a.svg" ? 100 : bytes),
  );
  await expect
    .element(shownPage, LARGE_WAIT)
    .toMatchTextContent("up to 100 MB of images");
  bytes = 100;
  tellChanged(host, "a.svg");
  tellChanged(host, "b.svg");
  await vi.waitFor(() => expect(pictures()).toHaveLength(2), LARGE_WAIT);
});

test.each<[string, Images, number]>([
  ["is smaller", () => sizedImage(100), 2],
  [
    "can't be read",
    () => ({ ok: false, error: { category: "not-found", message: "Gone." } }),
    1,
  ],
])(
  "an image without room gets it once a shown one %s",
  async (_, then, most) => {
    const answers: Record<string, Images> = {};
    const { host } = await openPage("![A](a.svg) ![B](b.svg)", (asked) =>
      (answers[asked.path] ?? (() => sizedImage(MOST_PICTURED * 0.6)))(asked),
    );
    await expect
      .element(shownPage, LARGE_WAIT)
      .toMatchTextContent("up to 100 MB of images");
    await vi.waitFor(() => expect(pictures()).toHaveLength(1), LARGE_WAIT);
    const [first] = pictures().map(({ alt }) => alt);
    const [path, other] = first === "A" ? ["a.svg", "B"] : ["b.svg", "A"];
    answers[path] = then;
    tellChanged(host, path);
    await expect.element(picture(other), LARGE_WAIT).toBeVisible();
    await vi.waitFor(() => expect(pictures()).toHaveLength(most), LARGE_WAIT);
  },
);

const drawing = (inside: string) =>
  imageIn("image/svg+xml", [
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="40" height="20">${inside}</svg>`,
  ]);
/** Ten times as many copies for each level. */
const nested = (levels: number, address = 'href="#l') =>
  drawing(
    Array.from({ length: levels }, (_, at) => {
      const inside =
        at === 0 ? "<path/>" : `<use ${address}${at - 1}"/>`.repeat(10);
      return `<g id="l${at}">${inside}</g>`;
    }).join(""),
  );
const copies = (count: number) =>
  drawing(`<g id="a">${"<path/>".repeat(count - 1)}</g><use href="#a"/>`);

test.for([
  ["one less than the most copies", () => copies(MOST_COPIES - 1), true],
  ["the most copies", () => copies(MOST_COPIES), true],
  ["one more than that", () => copies(MOST_COPIES + 1), false],
  ["more parts than that, and no copies", () => plain(MOST_COPIES + 1), true],
  ["a few levels of copies", () => nested(4), true],
  ["many levels of copies", () => nested(6), false],
  ["them in the old spelling", () => nested(6, 'xlink:href="#l'), false],
  ["them in an odd spelling", () => nested(6, 'href="#%6c'), false],
  ["a copy of itself", () => drawing('<g id="a"><use href="#a"/></g>'), false],
  [
    "copies of nothing",
    () => drawing('<use/><use href="#none"/><use href="#%"/><use href="a"/>'),
    true,
  ],
] as const)("an SVG with %s", async ([, image, isShown]) => {
  const left = watchAddresses();
  await openPage("![A](a.svg)", image);
  if (isShown) await expect.element(picture("A")).toBeVisible();
  else {
    await expect.element(shownPage).toMatchTextContent("repeats its parts");
    expect(left()).toBe(0);
  }
});

const plain = (count: number) => drawing("<path/>".repeat(count));

test("moves unless less motion is asked for", async () => {
  await openPage("![A](a.gif)", () => imageIn("image/gif", [MOVING]));
  await expect.element(picture("A")).toBeVisible();
  expect(await typeOf("A")).toBe("image/gif");
});

/** The browser makes a still picture once it is idle, or a second later. */
const STILL_WAIT = { timeout: 5_000 };

const typeOf = async (name: string) =>
  (await (await fetch(imageOf(name).src)).blob()).type;

test("shows the first look of what moves, if less motion is asked for", async () => {
  await reduceMotion();
  const left = watchAddresses();
  const red = '<rect width="40" height="20" fill="#f00"/>';
  await openPage("![A](a.gif) ![B](b.webp) ![C](c.svg)", ({ path }) => {
    if (path === "c.svg") return svg(40, 20, red);
    if (path === "b.webp") return stillImage();
    return imageIn("image/gif", [MOVING]);
  });
  await vi.waitFor(() => expect(pictures()).toHaveLength(3), STILL_WAIT);
  const types = await Promise.all(["A", "B", "C"].map(typeOf));
  expect(types).toEqual(["image/png", "image/webp", "image/png"]);
  expect(imageOf("C").width).toBe(40);
  expect(await edgeColors(imageOf("C"), 2)).toEqual(new Set(["255 0 0"]));
  expect(left()).toBe(3);
});

test("shows no image whose motion can't be stopped", async () => {
  await reduceMotion();
  const toBlob = vi
    .spyOn(HTMLCanvasElement.prototype, "toBlob")
    .mockImplementation((tell) => tell(null));
  onTestFinished(() => toBlob.mockRestore());
  await openPage("![A](c.svg)");
  await expect.element(shownPage).toMatchTextContent("can't be drawn still");
});

test("what can't be drawn still says why, and keeps nothing from the others", async () => {
  await reduceMotion();
  const left = watchAddresses();
  const { host, asked } = await openPage(
    "![A](0.svg) ![B](1.svg) ![C](2.svg) ![D](3.svg) ![E](4.svg)",
    ({ path }) =>
      path === "4.svg"
        ? svg(40, 20)
        : svg(40, 20, '<foreignObject width="9" height="9"/>'),
  );
  await expect.element(picture("E")).toBeVisible();
  const reasons = [...shown().querySelectorAll(".picture")];
  expect(reasons).toHaveLength(4);
  for (const { textContent } of reasons) {
    expect(textContent).toContain("can't be drawn still");
  }
  expect(left()).toBe(1);
  tellChanged(host, "0.svg");
  await expect.poll(asked).toHaveLength(6);
});

test("an image that fails for no known reason keeps nothing from the others", async () => {
  await reduceMotion();
  const thrown: unknown[] = [];
  const hear = (event: PromiseRejectionEvent) => {
    thrown.push(event.reason);
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  window.addEventListener("unhandledrejection", hear, { capture: true });
  const drawn = vi.spyOn(CanvasRenderingContext2D.prototype, "drawImage");
  for (const _ of [1, 2, 3, 4]) {
    drawn.mockImplementationOnce(() => {
      throw new TypeError("a mistake");
    });
  }
  onTestFinished(() => {
    drawn.mockRestore();
    window.removeEventListener("unhandledrejection", hear, { capture: true });
  });
  const { host } = await openPage(
    Array.from({ length: 5 }, (_, at) => `![A${at}](${at}.svg)`).join(" "),
  );
  await vi.waitFor(() => expect(pictures()).toHaveLength(1), STILL_WAIT);
  expect(thrown.map(String)).toEqual(Array(4).fill("TypeError: a mistake"));
  for (const at of [0, 1, 2, 3]) tellChanged(host, `${at}.svg`);
  await vi.waitFor(() => expect(pictures()).toHaveLength(5), STILL_WAIT);
});

test("stands still once less motion is asked for, and moves again", async () => {
  await openPage("![A](a.gif)", () => imageIn("image/gif", [MOVING]));
  await expect.element(picture("A")).toBeVisible();
  await reduceMotion();
  await expect.poll(() => typeOf("A"), STILL_WAIT).toBe("image/png");
  await reduceMotion(false);
  await expect.poll(() => typeOf("A")).toBe("image/gif");
});

test("what has no room isn't read again for less motion", async () => {
  const { asked } = await openPage("![A](a.svg) ![B](b.svg)", ({ path }) =>
    sizedImage(path === "a.svg" ? 100 : MOST_PICTURED),
  );
  await expect
    .element(shownPage, LARGE_WAIT)
    .toMatchTextContent("up to 100 MB of images");
  await reduceMotion();
  await expect.poll(() => typeOf("A"), STILL_WAIT).toBe("image/png");
  expect(asked().toSorted()).toEqual(["a.svg", "a.svg", "b.svg"]);
});

test("a still image is drawn no larger than the page shows it", async () => {
  await reduceMotion();
  await openPage("![A](a.svg)", () => svg(7000, 3500));
  await expect.element(picture("A")).toBeVisible();
  const { src, width } = imageOf("A");
  const drawn = await createImageBitmap(await (await fetch(src)).blob());
  expect([drawn.width, drawn.height]).toEqual([
    width * devicePixelRatio,
    (width * devicePixelRatio) / 2,
  ]);
});

test("an image that the browser can't look into is shown still", async () => {
  await reduceMotion();
  const Unread = class {
    tracks = { ready: Promise.reject(new Error("no")) };
    close = () => undefined;
  };
  vi.stubGlobal("ImageDecoder", Unread);
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  await openPage("![A](a.webp)", stillImage);
  await expect.element(picture("A")).toBeVisible();
  expect(await typeOf("A")).toBe("image/png");
});

test("images that come late move neither the place nor the text", async () => {
  const slow = [1, 2].map(() =>
    Promise.withResolvers<Reply<RepositoryImage>>(),
  );
  await openPage(
    `[down](#there)\n\n![A](0.svg)\n\n![B](1.svg)\n\n${FAR}# There\n\n${FAR}`,
    ({ path }) => (slow[Number(path[0])] as (typeof slow)[number]).promise,
  );
  await page.getByRole("link").click();
  await expect.poll(() => Math.abs(depthOf(heading))).toBeLessThan(2);
  slow[0]?.resolve(await svg(400, 300));
  await expect.element(picture("A")).toBeInTheDocument();
  await vi.waitFor(() => expect(Math.abs(depthOf(heading))).toBeLessThan(2));

  shown().scrollTop -= 100;
  await new Promise(requestAnimationFrame);
  const depth = depthOf(heading);
  slow[1]?.resolve(await svg(400, 300));
  await expect.element(picture("B")).toBeInTheDocument();
  await new Promise(requestAnimationFrame);
  expect(Math.abs(depthOf(heading) - depth)).toBeLessThan(2);
});

test("a wide image fits the column, and scrolls nothing", async () => {
  await openPage(
    "![A](a.svg)\n\n- > - ![B](a.svg)\n\n| ![C](a.svg) |\n|---|\n| 1 |",
    () => svg(4000, 1000),
  );
  await vi.waitFor(() => expect(pictures()).toHaveLength(3));
  const { width, height } = imageOf("A").getBoundingClientRect();
  expect([width, height]).toEqual([700, 175]);
  expect(imageOf("C").getBoundingClientRect().width).toBeGreaterThan(300);
  expect(shown().scrollWidth).toBe(shown().clientWidth);
});

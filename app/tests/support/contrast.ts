import type {} from "@vitest/browser-playwright";
import { onTestFinished } from "vitest";
import { cdp, page } from "vitest/browser";

/** Shows the page in one color scheme until the test ends. */
export function showIn(scheme: string): void {
  document.documentElement.style.colorScheme = scheme;
  onTestFinished(() => {
    document.documentElement.style.colorScheme = "";
  });
}

/** Asks the page for less motion, as the system's setting does. */
export async function reduceMotion(): Promise<void> {
  const setMedia = async (value: string) => {
    await cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value }],
    });
  };
  await setMedia("reduce");
  onTestFinished(() => setMedia(""));
}

export function textsInSight() {
  return [...document.querySelectorAll<HTMLElement>("body *")]
    .filter((element) => element.checkVisibility({ visibilityProperty: true }))
    .filter(({ childNodes }) =>
      [...childNodes].some(
        (node) => node instanceof Text && node.data.trim() !== "",
      ),
    )
    .map((element) => ({
      text: element.textContent,
      contrast: wcagContrast(element),
    }));
}

/** The text's contrast with all that is painted behind it, one on the other. */
function wcagContrast(element: HTMLElement): number {
  const layers = layersDownTo(element);
  return contrastOn(layers, getComputedStyle(element).color);
}

interface Layer {
  backgroundColor: string;
  opacity: string;
}

/** The contrast of a text's color on the layers, the lowest first. */
export function contrastOn(layers: Layer[], color: string): number {
  const painted = new OffscreenCanvas(1, 1).getContext("2d", {
    willReadFrequently: true,
  }) as OffscreenCanvasRenderingContext2D;
  const paint = (color: string) => {
    painted.fillStyle = color;
    painted.fillRect(0, 0, 1, 1);
    return luminance(painted.getImageData(0, 0, 1, 1).data);
  };
  let behind = 0;
  for (const { backgroundColor, opacity } of layers) {
    painted.globalAlpha *= Number(opacity);
    behind = paint(backgroundColor);
  }
  const text = paint(color);
  return (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05);
}

function layersDownTo(element: Element): Layer[] {
  const parent = element.parentElement;
  return [
    ...(parent ? layersDownTo(parent) : []),
    getComputedStyle(element),
    getComputedStyle(element, "::before"),
  ];
}

/** The color that fills most of the element on the screen. */
export async function groundOf(element: Element): Promise<string> {
  const picture = await page.screenshot({ element, save: false });
  const bytes = Uint8Array.from(atob(picture), (each) => each.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes]));
  const { width, height } = image;
  const canvas = new OffscreenCanvas(width, height);
  const drawn = canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
  drawn.drawImage(image, 0, 0);
  const { data } = drawn.getImageData(0, 0, width, height);
  const counts = new Map<string, number>();
  for (let at = 0; at < data.length; at += 4) {
    const color = `rgb(${data.slice(at, at + 3).join(" ")})`;
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const [most] = [...counts].sort(([, a], [, b]) => b - a);
  return (most as [string, number])[0];
}

function luminance(color: ArrayLike<number>): number {
  const [red, green, blue] = [color[0], color[1], color[2]].map((part) => {
    const value = Number(part) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

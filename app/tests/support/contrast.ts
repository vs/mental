import type {} from "@vitest/browser-playwright";
import { onTestFinished } from "vitest";
import { cdp } from "vitest/browser";
import { colorOf, pixelsOf } from "./pixels.ts";

/** Shows the page in one color scheme until the test ends. */
export function showIn(scheme: string): void {
  document.documentElement.style.colorScheme = scheme;
  onTestFinished(() => {
    document.documentElement.style.colorScheme = "";
  });
}

/** Asks the page for less motion or not, as the system's setting does. */
export const reduceMotion = (isAsked = true) =>
  emulateMedia("prefers-reduced-motion", isAsked ? "reduce" : "");

/** Gives the page the few colors of a contrast theme of the system. */
export const forceColors = () => emulateMedia("forced-colors", "active");

async function emulateMedia(name: string, wanted: string): Promise<void> {
  const setMedia = async (value: string) => {
    await cdp().send("Emulation.setEmulatedMedia", {
      features: [{ name, value }],
    });
  };
  await setMedia(wanted);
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
  const { pixels, width, height } = await pixelsOf(element);
  const { data } = pixels.getImageData(0, 0, width, height);
  const counts = new Map<string, number>();
  for (let at = 0; at < data.length; at += 4) {
    const color = `rgb(${data.slice(at, at + 3).join(" ")})`;
    counts.set(color, (counts.get(color) ?? 0) + 1);
  }
  const [most] = [...counts].sort(([, a], [, b]) => b - a);
  return (most as [string, number])[0];
}

/**
 * The outline of an element as the screen shows it, or its border without one:
 * the color, and the least contrast with what is outside and inside of it.
 */
export async function edgeOf(element: Element) {
  const { outlineStyle, outlineWidth, outlineOffset, borderTopWidth } =
    getComputedStyle(element);
  const isBorder = outlineStyle === "none";
  const width = Number.parseFloat(isBorder ? borderTopWidth : outlineWidth);
  const end = isBorder ? width : -Number.parseFloat(outlineOffset);
  const { left, top, width: whole } = element.getBoundingClientRect();
  const { pixels } = await pixelsOf(document.body);
  const at = (below: number) => {
    const x = Math.round(left + whole / 2);
    const { data } = pixels.getImageData(x, Math.round(top) + below, 1, 1);
    return `rgb(${data.slice(0, 3).join(" ")})`;
  };
  const color = at(end - 1);
  const beside = [at(end - width - 2), at(end + 1)];
  const contrasts = beside.map((backgroundColor) =>
    contrastOn([{ backgroundColor, opacity: "1" }], color),
  );
  return { color, contrast: Math.min(...contrasts) };
}

/** Whether a color is a gray, or as near to one as the app's own grays. */
export function isNeutral(color: string): boolean {
  const parts = colorOf(color).split(" ").map(Number);
  return Math.max(...parts) - Math.min(...parts) < 16;
}

function luminance(color: ArrayLike<number>): number {
  const [red, green, blue] = [color[0], color[1], color[2]].map((part) => {
    const value = Number(part) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

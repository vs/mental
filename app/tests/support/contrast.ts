import type {} from "@vitest/browser-playwright";
import { onTestFinished } from "vitest";
import { cdp } from "vitest/browser";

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
  const painted = new OffscreenCanvas(1, 1).getContext("2d", {
    willReadFrequently: true,
  }) as OffscreenCanvasRenderingContext2D;
  const paint = (color: string) => {
    painted.fillStyle = color;
    painted.fillRect(0, 0, 1, 1);
    return luminance(painted.getImageData(0, 0, 1, 1).data);
  };
  let behind = 0;
  for (const { backgroundColor, opacity } of stylesDownTo(element)) {
    painted.globalAlpha *= Number(opacity);
    behind = paint(backgroundColor);
  }
  const text = paint(getComputedStyle(element).color);
  return (Math.max(text, behind) + 0.05) / (Math.min(text, behind) + 0.05);
}

function stylesDownTo(element: Element): CSSStyleDeclaration[] {
  const parent = element.parentElement;
  return [...(parent ? stylesDownTo(parent) : []), getComputedStyle(element)];
}

function luminance(color: ArrayLike<number>): number {
  const [red, green, blue] = [color[0], color[1], color[2]].map((part) => {
    const value = Number(part) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

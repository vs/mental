import { onTestFinished } from "vitest";

/** Shows the page in one color scheme until the test ends. */
export function showIn(scheme: string): void {
  document.documentElement.style.colorScheme = scheme;
  onTestFinished(() => {
    document.documentElement.style.colorScheme = "";
  });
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

function wcagContrast(element: HTMLElement): number {
  let behind: Element | null = element;
  while (behind && getComputedStyle(behind).backgroundColor.endsWith(", 0)")) {
    behind = behind.parentElement;
  }
  const [dark, light] = [
    luminance(getComputedStyle(element).color),
    luminance(getComputedStyle(behind ?? element).backgroundColor),
  ].sort((one, other) => one - other) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

function luminance(color: string): number {
  const [red, green, blue] = (color.match(/\d+/g) ?? []).map((part) => {
    const value = Number(part) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
}

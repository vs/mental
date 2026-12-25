import { page } from "vitest/browser";

/** The colors along the four edges of an element, `inset` pixels inside it. */
export async function edgeColors(
  element: Element,
  inset: number,
): Promise<Set<string>> {
  const { pixels, width, height } = await pixelsOf(element);
  const scale = width / element.getBoundingClientRect().width;
  const near = Math.floor(inset * scale);
  const colorsIn = (...area: [number, number, number, number]) => {
    const { data } = pixels.getImageData(...area);
    return Array.from({ length: data.length / 4 }, (_, index) =>
      data.slice(index * 4, index * 4 + 3).join(" "),
    );
  };
  return new Set([
    ...colorsIn(near, near, width - 2 * near, 1),
    ...colorsIn(near, height - 1 - near, width - 2 * near, 1),
    ...colorsIn(near, near, 1, height - 2 * near),
    ...colorsIn(width - 1 - near, near, 1, height - 2 * near),
  ]);
}

/** The element as the screen shows it. */
export async function pixelsOf(element: Element) {
  const taken = await page.screenshot({ element, save: false });
  const image = new Image();
  image.src = `data:image/png;base64,${taken}`;
  await image.decode();
  const { width, height } = image;
  const pixels = drawing(width, height);
  pixels.drawImage(image, 0, 0);
  return { pixels, width, height };
}

/** A CSS color as `edgeColors` gives it. */
export function colorOf(color: string): string {
  const pixel = drawing(1, 1);
  pixel.fillStyle = color;
  pixel.fillRect(0, 0, 1, 1);
  return pixel.getImageData(0, 0, 1, 1).data.slice(0, 3).join(" ");
}

function drawing(
  width: number,
  height: number,
): OffscreenCanvasRenderingContext2D {
  const canvas = new OffscreenCanvas(width, height);
  return canvas.getContext("2d") as OffscreenCanvasRenderingContext2D;
}

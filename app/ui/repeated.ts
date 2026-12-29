import { decoded } from "./state/address.ts";

/** Of the parts of an SVG. Drawing them takes about 0.3 s, which nothing ends. */
export const MOST_COPIES = 100_000;

const SVG = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";

/** Follows what each `use` of an SVG copies, which can hold others, or itself. */
export function isTooRepeated(bytes: Uint8Array): boolean {
  const text = new TextDecoder().decode(bytes);
  const inert = new DOMParser().parseFromString(text, "image/svg+xml");
  const reached = [...inert.getElementsByTagNameNS(SVG, "use")].flatMap(copied);
  let copies = reached.length;
  while (copies <= MOST_COPIES) {
    const part = reached.pop();
    if (!part) return false;
    const inside = [...part.children, ...copied(part)];
    copies += inside.length;
    for (const each of inside) reached.push(each);
  }
  return true;
}

function copied(part: Element): Element[] {
  if (part.localName !== "use") return [];
  const address =
    part.getAttribute("href") ?? part.getAttributeNS(XLINK, "href") ?? "";
  // Only what the drawing itself holds: an image can load nothing else.
  const id = URL.parse(address, "svg:drawing")?.hash.slice(1) ?? "";
  const found = part.ownerDocument.getElementById(decoded(id));
  return found ? [found] : [];
}

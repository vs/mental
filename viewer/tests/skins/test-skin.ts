import type { Skin, Style, StyleName } from "../../src/skin/skin.js";

const plain: Style = {
  fill: "#000000",
  stroke: "#111111",
  strokeWidth: 3,
  radius: 0,
  text: "#eeeeee",
  font: "text",
  fontSize: 20,
};

const names: StyleName[] = [
  "system",
  "unit",
  "pin",
  "site",
  "file",
  "module",
  "stdlib",
  "target",
  "derived",
  "focus",
  "dimmed",
  "bundle",
  "bundle-focus",
  "port",
  "problem",
  "broken",
  "moved",
];

/** A skin unlike the default in every look, to show that looks are all a skin changes. */
export const testSkin: Skin = {
  name: "test",
  background: "#222222",
  styles: Object.fromEntries(names.map((name) => [name, plain])) as Record<
    StyleName,
    Style
  >,
  fonts: {
    heading: { family: "Georgia", weight: "700" },
    text: { family: "Georgia", weight: "400" },
    mono: { family: "Courier", weight: "400" },
  },
};

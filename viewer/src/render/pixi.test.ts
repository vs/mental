import { readFileSync } from "node:fs";
import { Container, Graphics, Text } from "pixi.js";
import { expect, test } from "vitest";
import { repositoryFile } from "../../tests/reference.js";
import { testSkin } from "../../tests/skins/test-skin.js";
import { defaultSkin } from "../skin/default.js";
import type { DrawItem } from "./drawlist.js";
import { paint, toPixi } from "./pixi.js";

const items: DrawItem[] = [
  {
    kind: "rect",
    container: "s",
    key: "s/a",
    x: 10,
    y: 20,
    width: 200,
    height: 100,
    style: "unit",
  },
  {
    kind: "text",
    container: "s",
    x: 18,
    y: 28,
    text: "reports",
    style: "unit",
  },
  {
    kind: "line",
    container: "s",
    id: "w",
    points: [
      { x: 0, y: 0 },
      { x: 5, y: 0 },
    ],
    style: "bundle",
  },
  { kind: "frame", container: "s/a", parent: "s", x: 14, y: 42, scale: 0.5 },
  {
    kind: "rect",
    container: "s/a",
    key: "s/a/one",
    x: 0,
    y: 0,
    width: 50,
    height: 30,
    style: "site",
  },
  {
    kind: "text",
    container: "s/a",
    x: 8,
    y: 8,
    text: "callee",
    style: "focus",
  },
];

/** Everything about a painted item but its look. */
function geometry(painted: ReturnType<typeof paint>) {
  return painted.map(shape);
}

function shape(item: ReturnType<typeof paint>[number]): unknown {
  switch (item.kind) {
    case "frame":
      return item;
    case "rect":
      return [
        item.kind,
        item.container,
        item.x,
        item.y,
        item.width,
        item.height,
      ];
    case "line":
      return [item.kind, item.container, item.points];
    case "text":
      return [item.kind, item.container, item.x, item.y, item.text];
  }
}

test("f10_skin_changes_looks_only", () => {
  const plain = paint(items, defaultSkin);
  const other = paint(items, testSkin);
  expect(geometry(other)).toEqual(geometry(plain));
  expect(plain[0]).toMatchObject({
    fill: "#f3f2f0",
    stroke: "#d8d5d0",
    radius: 12,
  });
  expect(other[0]).toMatchObject({
    fill: "#000000",
    stroke: "#111111",
    radius: 0,
  });
  expect(plain[1]).toMatchObject({
    fontFamily: "Fixel Display, system-ui, sans-serif",
    fontWeight: "600",
  });
  expect(other[1]).toMatchObject({ fontFamily: "Georgia", fontWeight: "400" });
  expect(plain[2]).toMatchObject({ color: "#d8d5d0", width: 1.5 });
  expect(plain[5]).toMatchObject({
    color: "#9a4310",
    fontFamily: "Cascadia Mono, SF Mono, ui-monospace, monospace",
  });
});

test("f10_default_skin_is_the_design_language", () => {
  const toml = repositoryFile("docs/alpha/principles.toml");
  const line = toml.split("\n").find((text) => text.startsWith("palette = ["));
  const palette = new Set(line?.match(/#[0-9a-f]{6}/g));
  expect(palette.size).toBeGreaterThan(10);
  const colors = [
    defaultSkin.background,
    ...Object.values(defaultSkin.styles).flatMap((style) => [
      style.fill,
      style.stroke,
      style.text,
    ]),
  ];
  for (const color of colors) {
    expect(palette.has(color), `${color} is in the design language`).toBe(true);
  }
  expect(defaultSkin.fonts.heading.family.startsWith("Fixel Display,")).toBe(
    true,
  );
  expect(defaultSkin.fonts.text.family.startsWith("Fixel Text,")).toBe(true);
  expect(defaultSkin.fonts.mono.family.startsWith("Cascadia Mono,")).toBe(true);
  expect(
    Object.values(defaultSkin.styles).every((style) =>
      [6, 9, 12, 16].includes(style.radius),
    ),
  ).toBe(true);
  expect(
    readFileSync(new URL("../skin/default.ts", import.meta.url), "utf8"),
  ).not.toMatch(/oklch|rgb\(/);
});

test("toPixi nests each container by its frame", () => {
  const top = toPixi(items, defaultSkin);
  expect(top.children).toHaveLength(1);
  const [root] = top.children;
  if (!(root instanceof Container)) throw new Error("the root is a container");
  expect(root.children.map((child) => child.constructor.name)).toEqual([
    "Graphics",
    "Text",
    "Graphics",
    "Container",
  ]);
  const [, label, , inner] = root.children;
  if (!(inner instanceof Container) || !(label instanceof Text)) {
    throw new Error("a frame is a container and a label is text");
  }
  expect([inner.x, inner.y, inner.scale.x]).toEqual([14, 42, 0.5]);
  expect(inner.children[0]).toBeInstanceOf(Graphics);
  expect([label.x, label.y, label.text, label.style.fontFamily]).toEqual([
    18,
    28,
    "reports",
    "Fixel Display, system-ui, sans-serif",
  ]);
  expect(toPixi([], defaultSkin).children).toHaveLength(0);
});

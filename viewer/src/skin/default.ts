import type { Skin, Style } from "./skin.js";

/** The colours of docs/alpha/design-language.md. */
const color = {
  background: "#fdfcfa",
  surface: "#f3f2f0",
  raised: "#ffffff",
  inset: "#f7f6f4",
  text: "#262521",
  muted: "#696960",
  line: "#d8d5d0",
  accent: "#b35017",
  accentFill: "#f6ebe3",
  accentText: "#9a4310",
  warning: "#886914",
  danger: "#b7493f",
} as const;

/** A component: a raised box with a hairline, its label in mono. */
const raised: Style = {
  fill: color.raised,
  stroke: color.line,
  strokeWidth: 1,
  radius: 6,
  text: color.text,
  font: "mono",
  fontSize: 11,
};

/** A group: a surface panel, its label as a heading. */
const group: Style = {
  ...raised,
  fill: color.surface,
  radius: 12,
  font: "heading",
  fontSize: 13,
};

/** What no record stands for: inset and muted, so it never reads as fact. */
const derived: Style = { ...raised, fill: color.inset, text: color.muted };

/** The default skin: the design language, as plain boxes and hairline bundles. */
export const defaultSkin: Skin = {
  name: "plain",
  background: color.background,
  styles: {
    system: { ...group, radius: 16, fontSize: 14 },
    unit: group,
    pin: raised,
    site: raised,
    file: derived,
    module: derived,
    stdlib: derived,
    target: derived,
    derived,
    focus: {
      ...raised,
      fill: color.accentFill,
      stroke: color.accent,
      strokeWidth: 2,
      text: color.accentText,
    },
    dimmed: { ...raised, fill: color.background, text: color.line },
    bundle: {
      ...raised,
      stroke: color.line,
      strokeWidth: 1.5,
      text: color.muted,
      fontSize: 10,
    },
    "bundle-focus": {
      ...raised,
      stroke: color.accent,
      strokeWidth: 2,
      text: color.accentText,
      fontSize: 10,
    },
    port: { ...raised, stroke: color.muted },
    problem: {
      ...raised,
      fill: color.danger,
      stroke: color.danger,
      text: color.raised,
      fontSize: 10,
    },
    broken: { ...raised, stroke: color.danger, strokeWidth: 2 },
    moved: { ...raised, stroke: color.warning, strokeWidth: 2 },
  },
  fonts: {
    heading: { family: "Fixel Display, system-ui, sans-serif", weight: "600" },
    text: { family: "Fixel Text, system-ui, sans-serif", weight: "400" },
    mono: {
      family: "Cascadia Mono, SF Mono, ui-monospace, monospace",
      weight: "500",
    },
  },
};

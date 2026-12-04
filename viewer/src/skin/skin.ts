import type { NodeKind } from "../contract/snapshot.js";

/** The three faces a skin names: headings, prose, and what the machine made. */
type Font = "heading" | "text" | "mono";

/** How one kind of thing looks: colours, line, corners and type. */
export type Style = {
  fill: string;
  stroke: string;
  strokeWidth: number;
  radius: number;
  text: string;
  font: Font;
  fontSize: number;
};

/** What a draw list names; a skin gives each a style. */
export type StyleName =
  | NodeKind
  | "derived"
  | "focus"
  | "dimmed"
  | "bundle"
  | "bundle-focus"
  | "port"
  | "problem"
  | "broken"
  | "moved";

/**
 * How a scene looks, as data: a style for every name and a family and weight
 * for every face. A skin moves nothing; the stage places.
 */
export type Skin = {
  name: string;
  background: string;
  styles: Record<StyleName, Style>;
  fonts: Record<
    Font,
    { family: string; weight: "400" | "500" | "600" | "700" }
  >;
};

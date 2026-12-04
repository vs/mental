import { Container, Graphics, Text } from "pixi.js";
import type { Skin } from "../skin/skin.js";
import type { Point } from "../stage/scene.js";
import type { Key } from "../state/store.js";
import type { DrawItem } from "./drawlist.js";

/** A draw item with its skin's look filled in: what a backend draws. */
export type Paint =
  | {
      kind: "frame";
      container: Key;
      parent: Key;
      x: number;
      y: number;
      scale: number;
    }
  | {
      kind: "rect";
      container: Key;
      x: number;
      y: number;
      width: number;
      height: number;
      fill: string;
      stroke: string;
      strokeWidth: number;
      radius: number;
    }
  | {
      kind: "line";
      container: Key;
      points: Point[];
      color: string;
      width: number;
    }
  | {
      kind: "text";
      container: Key;
      x: number;
      y: number;
      text: string;
      color: string;
      fontFamily: string;
      fontWeight: "400" | "500" | "600" | "700";
      fontSize: number;
    };

/** The draw list in `skin`: positions as they are, looks from the skin. */
export function paint(items: readonly DrawItem[], skin: Skin): Paint[] {
  return items.map((item) => paintOne(item, skin));
}

function paintOne(item: DrawItem, skin: Skin): Paint {
  switch (item.kind) {
    case "frame":
      return item;
    case "rect": {
      const style = skin.styles[item.style];
      const { container, x, y, width, height } = item;
      return {
        kind: "rect",
        container,
        x,
        y,
        width,
        height,
        fill: style.fill,
        stroke: style.stroke,
        strokeWidth: style.strokeWidth,
        radius: style.radius,
      };
    }
    case "line": {
      const style = skin.styles[item.style];
      return {
        kind: "line",
        container: item.container,
        points: item.points,
        color: style.stroke,
        width: style.strokeWidth,
      };
    }
    case "text": {
      const style = skin.styles[item.style];
      const font = skin.fonts[style.font];
      return {
        kind: "text",
        container: item.container,
        x: item.x,
        y: item.y,
        text: item.text,
        color: style.text,
        fontFamily: font.family,
        fontWeight: font.weight,
        fontSize: style.fontSize,
      };
    }
  }
}

/**
 * The draw list as PixiJS display objects, in `skin`: one container per
 * scene container, nested by the frames, the root's first.
 */
export function toPixi(items: readonly DrawItem[], skin: Skin): Container {
  const top = new Container();
  const containers = new Map<Key, Container>();
  const into = (key: Key) => {
    const known = containers.get(key);
    if (known !== undefined) return known;
    const made = new Container();
    containers.set(key, made);
    top.addChild(made);
    return made;
  };
  for (const item of paint(items, skin)) {
    add(item, into);
  }
  return top;
}

/** Adds one painted item to the container `into` gives for its key. */
function add(item: Paint, into: (key: Key) => Container): void {
  switch (item.kind) {
    case "frame": {
      // Made at the top, then moved into its parent with its place and scale.
      const frame = into(item.container);
      frame.position.set(item.x, item.y);
      frame.scale.set(item.scale);
      into(item.parent).addChild(frame);
      return;
    }
    case "rect":
      into(item.container).addChild(
        new Graphics()
          .roundRect(item.x, item.y, item.width, item.height, item.radius)
          .fill(item.fill)
          .stroke({ color: item.stroke, width: item.strokeWidth }),
      );
      return;
    case "line":
      into(item.container).addChild(
        new Graphics()
          .poly(item.points, false)
          .stroke({ color: item.color, width: item.width }),
      );
      return;
    case "text": {
      const text = new Text({
        text: item.text,
        style: {
          fill: item.color,
          fontFamily: item.fontFamily,
          fontWeight: item.fontWeight,
          fontSize: item.fontSize,
        },
      });
      text.position.set(item.x, item.y);
      into(item.container).addChild(text);
      return;
    }
  }
}

import type { Extension } from "@codemirror/state";
import {
  closeHoverTooltips,
  EditorView,
  hasHoverTooltips,
  hoverTooltip,
  type TooltipView,
  tooltips,
  ViewPlugin,
} from "@codemirror/view";
import { type Name, nameAt } from "./names.ts";

const HOVER_MS = 300;

const MODIFIERS = ["Shift", "Control", "Alt", "Meta", "CapsLock"];

/** Shows what is known of the name that the pointer rests on, as text. */
export function signatures(
  signatureOf: (name: Name) => Promise<string | null>,
): Extension {
  let awaited: Name | undefined;
  /** Something ended the hover, and the pointer hasn't moved since. */
  let isOver = false;

  const tooltip = hoverTooltip(
    async ({ state }, position, side) => {
      const name = isOver ? undefined : nameAt(state, position, side);
      awaited = name;
      const signature = name && (await signatureOf(name));
      if (!signature || awaited !== name) return null;
      return {
        pos: name.from,
        end: name.to,
        above: true,
        create: (view) => showText(view, signature),
      };
    },
    { hoverTime: HOVER_MS, hideOnChange: true },
  );

  function putAway(view: EditorView): void {
    awaited = undefined;
    isOver = true;
    if (hasHoverTooltips(view.state)) {
      view.dispatch({ effects: closeHoverTooltips });
    }
  }

  return [
    tooltip,
    tooltips({
      tooltipSpace: ({ scrollDOM }) => scrollDOM.getBoundingClientRect(),
    }),
    ViewPlugin.define((view) => endings(view, putAway)),
    EditorView.domEventObservers({
      mousemove() {
        isOver = false;
      },
    }),
  ];
}

/** All that ends a hover, and is no move of the pointer inside the source. */
function endings(view: EditorView, putAway: (view: EditorView) => void) {
  const listening = new AbortController();
  const { signal } = listening;
  const end = () => putAway(view);
  const isInTooltip = (node: Node | null) =>
    view.dom.querySelector(".cm-tooltip")?.contains(node);
  document.addEventListener(
    "keydown",
    ({ key, metaKey }) => {
      const isCopying =
        metaKey &&
        key.toLowerCase() === "c" &&
        isInTooltip((getSelection() as Selection).anchorNode);
      if (!MODIFIERS.includes(key) && !isCopying) end();
    },
    { signal, capture: true },
  );
  view.scrollDOM.addEventListener("scroll", end, { signal });
  view.contentDOM.addEventListener("mousedown", end, { signal });
  view.dom.addEventListener("mouseleave", end, { signal });
  return { destroy: () => listening.abort() };
}

function showText({ scrollDOM }: EditorView, text: string): TooltipView {
  const dom = document.createElement("div");
  dom.role = "tooltip";
  dom.className = "signature";
  dom.style.maxWidth = `min(72ch, ${scrollDOM.clientWidth}px)`;
  dom.textContent = text;
  return { dom };
}

import {
  createContext,
  type ReactNode,
  type RefObject,
  use,
  useEffect,
  useEffectEvent,
  useMemo,
} from "react";
import type { OpenFile, Repository } from "../host/contract.ts";
import { shownName } from "../host/raw-name.ts";
import { leadsTo, type Target, targetOf } from "./state/address.ts";
import { isSameFile, type Spot } from "./state/history.ts";
import type { MarkdownPage } from "./state/markdown.ts";

/** What a page does with its links. */
export interface Links {
  repositories: Repository[];
  /** For a link that leads elsewhere than to a place in its page. */
  onFollow: (target: Target) => void;
  onGoTo: (spot: Spot) => void;
  onProblem: (message: string) => void;
}

/** What a link shows. When it changes, each link is drawn anew. */
export interface Shown {
  targetOf: (address: string) => Target;
  leadsTo: (address: string) => string;
}

export const ShownLinks = createContext<Shown | undefined>(undefined);
export const InLink = createContext(false);

/** Follows the links in the view, and returns what they show. */
export function usePageLinks(
  view: RefObject<HTMLElement | null>,
  page: MarkdownPage | undefined,
  { repository, path }: OpenFile,
  links: Links,
): Shown {
  const { repositories } = links;
  const shown = useMemo(() => {
    const target = (address: string) =>
      targetOf(address, { repository, path }, repositories);
    return {
      targetOf: target,
      leadsTo: (address: string) => leadsTo(target(address), repositories),
    };
  }, [repository, path, repositories]);

  const follow = useEffectEvent((address: string) => {
    const target = shown.targetOf(address);
    const isInPage =
      target.kind === "file" &&
      target.line === undefined &&
      isSameFile(target.file, { repository, path });
    if (!isInPage) {
      links.onFollow(target);
      return;
    }
    const start: Spot = {
      place: { repository, path, line: 0, column: 0 },
      view: "page",
      heading: target.heading,
    };
    const spot = atHeading(start, page as MarkdownPage);
    if (spot.heading) links.onProblem(noHeading(spot.heading));
    else links.onGoTo(spot);
  });
  useEffect(() => followClicks(view.current as HTMLElement, follow), [view]);
  return shown;
}

/**
 * The browser itself never follows a link of the page. Returns what ends this.
 */
function followClicks(
  view: HTMLElement,
  follow: (address: string) => void,
): () => void {
  function handle(event: MouseEvent | KeyboardEvent): void {
    const on = event.target as Element;
    const link = on.closest<HTMLElement>(".link");
    if (!link) return;
    // A held key would follow it again and again.
    const isPress = event.type === "keydown";
    if (isPress && !(event as KeyboardEvent).repeat) return;
    event.preventDefault();
    // A footnote's mark can be in a link. The second of two clicks is no other.
    const isOwn = !on.closest("button") && event.detail < 2;
    if (event.type === "click" && isOwn) follow(link.dataset.address as string);
  }
  const events = ["click", "auxclick", "keydown"] as const;
  for (const event of events) view.addEventListener(event, handle);
  return () => {
    for (const event of events) view.removeEventListener(event, handle);
  };
}

/** Tells where it leads before it is followed. */
export function Link(props: {
  address: string;
  /** Goes before that. */
  note?: string;
  children: ReactNode;
}) {
  const { leadsTo } = use(ShownLinks) as Shown;
  const { address, note = "", children } = props;
  const told = note + leadsTo(address);
  return (
    <a
      href="#page"
      className="link"
      data-address={address}
      aria-description={told}
      draggable={false}
    >
      <InLink value={true}>{children}</InLink>
    </a>
  );
}

/** The spot at its heading, or as it is for a heading that the page lacks. */
export function atHeading(spot: Spot, { anchors }: MarkdownPage): Spot {
  if (!spot.heading) return spot;
  const name = spot.heading.toLowerCase();
  const line = anchors.get(name) ?? (name === "top" ? 0 : undefined);
  if (line === undefined) return spot;
  const place = { ...spot.place, line, column: 0 };
  return { ...spot, place, topLine: line, heading: undefined };
}

export const noHeading = (anchor: string) =>
  `This page has no heading #${shownName(anchor)}. It may have been renamed since the link was written.`;

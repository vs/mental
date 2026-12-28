import type { ReactNode } from "react";
import type { FileContent, Host } from "../host/contract.ts";
import { shownName } from "../host/raw-name.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { MarkdownView } from "./markdown.tsx";
import type { Links } from "./markdown-links.tsx";
import { useMarkdownPage } from "./markdown-page.ts";
import { SourceView, type SourceViewProps } from "./source.tsx";
import type { Spot } from "./state/history.ts";
import { fileName } from "./state/tabs.ts";

interface FileViewProps extends Omit<SourceViewProps, "spot"> {
  host: Host;
  /** Where the tab is now: a view that moves draws nothing anew. */
  spotNow: () => Spot;
  onPageSpot: (spot: Spot) => void;
  links: Links;
}

/** A file in the view that its tab has. Only a text can be a page. */
export function FileView(props: FileViewProps) {
  const { content, spotNow } = props;
  const spot = spotNow();
  if (content.kind !== "text" || spot.view !== "page") {
    return <SourceView {...props} spot={spot} />;
  }
  if (content.highlight) {
    return <MarkdownFile {...props} content={content} />;
  }
  return (
    <SourceInstead {...props}>
      The app shows Markdown files of up to 2 MB as a page. This one is larger,
      so here is its source.
    </SourceInstead>
  );
}

function MarkdownFile(
  props: FileViewProps & { content: Extract<FileContent, { kind: "text" }> },
) {
  const { spotNow, arrived, textRef, onPageSpot } = props;
  const { content, reading } = useMarkdownPage(props.content);
  const isFailed = reading === "failed";
  useRestoreLostFocusAfter(!isFailed, textRef);
  useRestoreLostFocusAfter(isFailed, textRef);
  if (isFailed) {
    return (
      <SourceInstead {...props}>
        This file couldn't be read as a page, so here is its source.
      </SourceInstead>
    );
  }
  return (
    <MarkdownView
      host={props.host}
      name={fileName(spotNow().place.path)}
      page={reading}
      content={content}
      spotNow={spotNow}
      arrived={arrived}
      pageRef={textRef}
      onSpot={onPageSpot}
      links={props.links}
    />
  );
}

function SourceInstead({
  children,
  ...source
}: FileViewProps & { children: ReactNode }) {
  const { heading } = source.spotNow();
  return (
    <>
      <p role="status" className="source-instead">
        {children}
        {heading &&
          ` The link leads to its heading #${shownName(heading)}: search the source for it.`}
      </p>
      <SourceView {...source} spot={source.spotNow()} />
    </>
  );
}

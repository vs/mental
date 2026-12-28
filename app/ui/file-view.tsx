import { type ReactNode, useState } from "react";
import type { FileContent } from "../host/contract.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { MarkdownView } from "./markdown.tsx";
import { useMarkdownPage } from "./markdown-page.ts";
import { SourceView, type SourceViewProps } from "./source.tsx";
import type { Spot } from "./state/history.ts";
import { isMarkdown } from "./state/markdown.ts";
import { fileName } from "./state/tabs.ts";

interface FileViewProps extends Omit<SourceViewProps, "spot"> {
  /** Where the tab is now: a view that moves draws nothing anew. */
  spotNow: () => Spot;
  onPageSpot: (spot: Spot) => void;
}

/** A file in the view that suits it. The source suits every file. */
export function FileView(props: FileViewProps) {
  const { content, spotNow, arrived } = props;
  const spot = spotNow();
  const [last, setLast] = useState({ arrived, spot });
  if (arrived && arrived !== last.arrived) setLast({ arrived, spot: arrived });

  const isPage =
    content.kind === "text" &&
    isMarkdown(spot.place.path) &&
    !isInSource(last.spot);
  if (!isPage) return <SourceView {...props} spot={spot} />;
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

/** Whether it names a line, or was left somewhere in the source. */
const isInSource = ({ place, scrollTop }: Spot) =>
  scrollTop !== 0 || place.line > 0 || place.column > 0;

function MarkdownFile(
  props: FileViewProps & { content: Extract<FileContent, { kind: "text" }> },
) {
  const { spotNow, arrived, textRef, onPageSpot } = props;
  const { content, reading } = useMarkdownPage(props.content);
  const isFailed = reading === "failed";
  useRestoreLostFocusAfter(!isFailed, textRef);
  if (isFailed) {
    return (
      <SourceInstead {...props}>
        This file couldn't be read as a page, so here is its source.
      </SourceInstead>
    );
  }
  return (
    <MarkdownView
      name={fileName(spotNow().place.path)}
      page={reading}
      content={content}
      spotNow={spotNow}
      arrived={arrived}
      pageRef={textRef}
      onSpot={onPageSpot}
    />
  );
}

function SourceInstead({
  children,
  ...source
}: FileViewProps & { children: ReactNode }) {
  return (
    <>
      <p role="status" className="source-instead">
        {children}
      </p>
      <SourceView {...source} spot={source.spotNow()} />
    </>
  );
}

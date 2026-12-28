import { type ReactNode, useState } from "react";
import type { FileContent } from "../host/contract.ts";
import { useRestoreLostFocusAfter } from "./lost-focus.ts";
import { MarkdownView } from "./markdown.tsx";
import { useMarkdownPage } from "./markdown-page.ts";
import { SourceView, type SourceViewProps } from "./source.tsx";
import type { Spot } from "./state/history.ts";
import { isMarkdown } from "./state/markdown.ts";
import { fileName } from "./state/tabs.ts";

interface FileViewProps extends SourceViewProps {
  onPageScroll: (top: number) => void;
}

/** A file in the view that suits it. The source suits every file. */
export function FileView({ onPageScroll, ...props }: FileViewProps) {
  const { content, spot, arrived } = props;
  const [last, setLast] = useState({ arrived, spot });
  if (arrived && arrived !== last.arrived) setLast({ arrived, spot: arrived });

  const isPage =
    content.kind === "text" &&
    isMarkdown(spot.place.path) &&
    !isInSource(last.spot);
  if (!isPage) return <SourceView {...props} />;
  if (content.highlight) {
    return (
      <MarkdownFile {...props} content={content} onPageScroll={onPageScroll} />
    );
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
  const { content, spot, arrived, textRef, onPageScroll } = props;
  const page = useMarkdownPage(content);
  const isFailed = page === "failed";
  useRestoreLostFocusAfter(!isFailed, textRef);
  if (isFailed) {
    return (
      <SourceInstead {...props}>
        This file is too involved to show as a page, so here is its source.
      </SourceInstead>
    );
  }
  return (
    <MarkdownView
      name={fileName(spot.place.path)}
      page={page}
      spot={spot}
      arrived={arrived}
      pageRef={textRef}
      onScroll={onPageScroll}
    />
  );
}

function SourceInstead({
  children,
  ...source
}: SourceViewProps & { children: ReactNode }) {
  return (
    <>
      <p role="status" className="source-instead">
        {children}
      </p>
      <SourceView {...source} />
    </>
  );
}

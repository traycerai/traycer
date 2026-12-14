import type { ReactNode } from "react";
import {
  DiffContentFrame,
  DiffContentPrimitive,
} from "@/components/diff/diff-content-primitive";
import { buildSnapshotUnifiedPatch } from "@/lib/diff/snapshot-diff-patch";
import type { DiffHeadings } from "./skill-dialog-words";

/**
 * One file's two texts side by side: removed lines marked on the left, added
 * lines on the right, under the headings the caller gives. A file that does not
 * exist on a side arrives as an empty text, so a new file reads as all added
 * and a removed one as all removed.
 */
export function SkillTextDiff(props: {
  readonly path: string;
  readonly before: string;
  readonly after: string;
  readonly headings: DiffHeadings;
  /** Names this pair of texts, so a rendered diff is reused only for the same pair. */
  readonly cacheScope: string;
  readonly onDrawn: (() => void) | undefined;
}): ReactNode {
  const patch = buildSnapshotUnifiedPatch({
    filePath: props.path,
    beforeContent: props.before,
    afterContent: props.after,
    ignoreWhitespace: false,
  });
  return (
    <div className="min-w-0 overflow-hidden rounded-md border border-border/60">
      {/* The split view draws its two columns at equal widths, so two equal
          headings stand over them. */}
      <div className="grid grid-cols-2 border-b border-border/60 bg-foreground/3 text-ui-xs font-medium text-muted-foreground">
        <span className="truncate border-r border-border/60 px-2.5 py-1.5">
          {props.headings.before}
        </span>
        <span className="truncate px-2.5 py-1.5">{props.headings.after}</span>
      </div>
      <DiffContentFrame
        sizing="content"
        banner={null}
        scrollContainerRef={null}
        onScroll={null}
        fileIdentity={null}
      >
        <DiffContentPrimitive
          patch={patch}
          cacheScope={props.cacheScope}
          mode="split"
          wordWrap
          backgrounds
          lineNumbers={false}
          indicatorStyle="bars"
          fileHeaders={false}
          isEmptyFile={false}
          onDrawn={props.onDrawn}
        />
      </DiffContentFrame>
    </div>
  );
}

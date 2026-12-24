import { useMemo } from "react";
import { Maximize2 } from "lucide-react";
import {
  useChatSnapshotDiffOpener,
  type DiffRowTarget,
} from "@/components/chat/chat-diff-target";
import { useTileDragSource } from "@/components/epic-canvas/dnd/use-tile-drag-source";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
/**
 * Floating "open full diff" affordance for the artifact diff viewer. Opens the
 * merged diff in a canvas tab, mirroring a `file_change` path: single click = a
 * non-sticky preview tab (replaced by the next preview), double click = a
 * pinned tab, drag = a tab where it is dropped.
 *
 * Positioning: it is rendered INSIDE the card / row's sticky header and pinned
 * to that header's bottom (`top-full`), so it floats at the top-right of the
 * diff just BELOW the header and stays there while a large diff scrolls - both
 * the header and this button pin together, the button always under the header,
 * never overlapping it (no header-height measurement needed).
 *
 * Rendered as a `role="button"` span (not a `<button>`) because the surrounding
 * header is already a `<button>` / CollapsibleTrigger; nesting buttons is
 * invalid HTML. `stopPropagation` keeps clicks off that header trigger. Renders
 * nothing when no chat diff target is in context (isolated render).
 */
export function OpenFullDiffControl(props: {
  readonly filePath: string;
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly title: string | null;
  /** What the diff is of, for its name among several; `null` on its own. */
  readonly subject: string | null;
}) {
  const opener = useChatSnapshotDiffOpener();
  const target = useMemo<DiffRowTarget | null>(
    () =>
      opener === null
        ? null
        : opener.hash({
            filePath: props.filePath,
            beforeHash: props.beforeHash,
            afterHash: props.afterHash,
            title: props.title,
          }),
    [opener, props.filePath, props.beforeHash, props.afterHash, props.title],
  );
  const { isDraggable, setNodeRef, listeners, isDragging } = useTileDragSource(
    target === null ? null : target.dragData,
  );
  if (target === null) return null;
  const grabCursor = isDragging ? "cursor-grabbing" : "cursor-grab";
  return (
    <TooltipWrapper
      label="Open full diff"
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        ref={setNodeRef}
        {...listeners}
        role="button"
        tabIndex={0}
        aria-label={
          props.subject === null
            ? "Open full diff"
            : `Open full diff: ${props.subject}`
        }
        onClick={(event) => {
          event.stopPropagation();
          target.onClick();
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          target.onDoubleClick();
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          event.preventDefault();
          event.stopPropagation();
          target.onClick();
        }}
        className={cn(
          "absolute top-full right-2 z-30 mt-2 flex size-7 items-center justify-center",
          // A solid surface so the button reads clearly over diff rows. `--muted`
          // is the distinct neutral (unlike `--popover`/`--card`, which equal
          // `--background` in most themes and so blend into the diff base rows).
          // muted-fill-ok: a border-border and a shadow delimit the button whatever its fill
          "rounded-md border border-border bg-muted text-muted-foreground shadow-md",
          isDraggable ? grabCursor : "cursor-pointer",
          "transition-colors hover:bg-accent hover:text-foreground",
          "focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-none",
        )}
      >
        <Maximize2 aria-hidden className="size-3.5" />
      </span>
    </TooltipWrapper>
  );
}

/**
 * The labelled form, for a diff of two texts. A real button, so it goes beside
 * a disclosure row's trigger (`SegmentRow`'s `headerAction`), never inside it.
 */
export function OpenFullTextDiffControl(props: {
  readonly textId: string;
  readonly filePath: string;
  readonly beforeContent: string;
  readonly afterContent: string;
  readonly title: string;
}) {
  const { textId, filePath, beforeContent, afterContent, title } = props;
  const opener = useChatSnapshotDiffOpener();
  const target = useMemo<DiffRowTarget | null>(
    () =>
      opener === null
        ? null
        : opener.text({
            textId,
            filePath,
            beforeContent,
            afterContent,
            title,
          }),
    [opener, textId, filePath, beforeContent, afterContent, title],
  );
  const { setNodeRef, listeners } = useTileDragSource(
    target === null ? null : target.dragData,
  );
  if (target === null) return null;
  return (
    <Button
      ref={setNodeRef}
      {...listeners}
      type="button"
      size="xs"
      variant="muted"
      aria-label={`Full diff: ${title}`}
      onClick={target.onClick}
      onDoubleClick={target.onDoubleClick}
    >
      <Maximize2 aria-hidden />
      Full diff
    </Button>
  );
}

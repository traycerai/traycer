import type { ReactNode } from "react";
import { X } from "lucide-react";
import {
  ANNOTATION_STALENESS_COPY,
  annotationStalenessHint,
} from "@traycer/protocol/host/agent/gui/annotation-card-text";

import { AttachmentPicture } from "@/components/chat/attachments/attachment-image-tile";
import {
  useAnnotationPicture,
  type AnnotationPictureSource,
} from "@/components/chat/attachments/use-annotation-picture";
import {
  OpenAttachedCommentButton,
  type AttachedCommentTask,
} from "@/components/chat/composer/open-attached-comment-button";
import { imageStateLabel } from "@/components/chat/image-state-label";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { attachedCommentText } from "@/lib/composer/attached-comments";
import { useLiveBrowserSession } from "@/lib/browser-view/sessions/use-live-browser-session";
import {
  formatAnnotationCounts,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { cn } from "@/lib/utils";

interface AnnotationCardProps extends AnnotationPictureSource {
  /** `row` stands in a list whose heading already names the page. */
  readonly layout: "card" | "row";
  readonly onRemove: ((annotationId: string) => void) | null;
  /**
   * The open task in which a press on a canvas card shows what it is on, or
   * `null` for a card that opens nothing.
   */
  readonly opensIn: AttachedCommentTask | null;
  /** Shows the picture large. A card that opens its artifact has no use for it. */
  readonly onOpenPicture: () => void;
}

/** One comment made on a page or a canvas, attached to a message. */
export function BrowserAnnotationCard(props: AnnotationCardProps): ReactNode {
  const { record, layout, onRemove, opensIn } = props;
  const picture = useAnnotationPicture(props);
  const staleness = useStalenessCopy(record);
  const { text, detail, place } = attachedCommentText(record);
  const counts = markedCounts(record);
  const words = text ?? "No comment";
  const thumbnail = <AttachmentPicture image={picture} alt="" />;
  const body = (
    <span className="flex min-w-0 flex-1 flex-col text-start">
      <span
        data-find-skip={text === null ? "" : undefined}
        className={cn(
          "min-w-0 text-ui-sm font-medium text-foreground wrap-anywhere",
          text === null && "text-foreground/75",
          onRemove !== null && "line-clamp-3",
        )}
      >
        {words}
      </span>
      {detail === null ? null : (
        <span className="min-w-0 truncate text-ui-xs text-foreground/75">
          {detail}
        </span>
      )}
      {staleness === null && layout === "row" ? null : (
        <span
          data-find-skip=""
          className={cn(
            "min-w-0 truncate text-ui-xs text-foreground/75",
            staleness !== null && "text-warning-foreground",
          )}
        >
          {staleness ?? place}
        </span>
      )}
      {counts.length > 0 ? (
        <span data-find-skip="" className="sr-only">
          {counts}
        </span>
      ) : null}
    </span>
  );
  const contents =
    opensIn !== null && !("tabId" in record) ? (
      <OpenAttachedCommentButton
        record={record}
        task={opensIn}
        name={[words, detail].filter(Boolean).join(", ")}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-start"
      >
        <span className={PICTURE_FRAME}>{thumbnail}</span>
        {body}
      </OpenAttachedCommentButton>
    ) : (
      <>
        <button
          type="button"
          aria-label={`Open picture: ${words}${imageStateLabel(picture)}`}
          aria-haspopup="dialog"
          onMouseDown={(event) => event.preventDefault()}
          onClick={props.onOpenPicture}
          className={cn(
            PICTURE_FRAME,
            "cursor-zoom-in outline-none focus-visible:ring-2 focus-visible:ring-ring",
          )}
        >
          {thumbnail}
        </button>
        {body}
      </>
    );
  return (
    <TooltipWrapper
      label={[words, place, counts, staleness]
        .filter((part) => part !== null && part.length > 0)
        .join(" · ")}
      side="top"
      sideOffset={6}
      align="start"
    >
      <div
        data-testid="browser-annotation-card"
        data-annotation-id={record.annotationId}
        data-annotation-source={record.source.kind}
        className={cn(
          "group flex items-center gap-2.5",
          layout === "card"
            ? "min-h-14 min-w-[min(100%,15rem)] flex-1 rounded-xl bg-foreground/5 p-2 pe-2.5"
            : "w-full min-w-0 py-1",
        )}
      >
        {contents}
        {onRemove === null ? null : (
          <Button
            type="button"
            variant="muted"
            size="icon-xs"
            aria-label="Remove annotation"
            className="shrink-0"
            onClick={() => onRemove(record.annotationId)}
          >
            <X />
          </Button>
        )}
      </div>
    </TooltipWrapper>
  );
}

const PICTURE_FRAME =
  "flex h-10 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-foreground/5";

/** What was marked, for the tooltip and a screen reader. */
function markedCounts(record: BrowserAnnotationRecord): string {
  const dropped = record.droppedElementCount;
  return [
    formatAnnotationCounts(record.counts),
    dropped > 0 ? `${dropped} over budget` : "",
  ]
    .filter((part) => part.length > 0)
    .join(", ");
}

/**
 * Resolved across every open coordinator, not the surrounding sessions
 * context: an annotation taken on one host is attached to a chat that may be
 * pinned to another (see `browserSessionAcrossCoordinators`).
 */
function useStalenessCopy(record: BrowserAnnotationRecord): string | null {
  const session = useLiveBrowserSession(
    record.source.kind === "browser" ? record.source.sessionId : "",
  );
  const hint = annotationStalenessHint(
    record,
    session === null ? null : [session],
  );
  return hint === null ? null : ANNOTATION_STALENESS_COPY[hint];
}

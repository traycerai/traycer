import { useMemo, type ReactNode } from "react";
import { X } from "lucide-react";

import { AttachmentPicture } from "@/components/chat/attachments/attachment-image-tile";
import {
  useAnnotationPicture,
  type AnnotationPictureSource,
} from "@/components/chat/attachments/use-annotation-picture";
import { useCommentWarnings } from "@/components/chat/attachments/use-comment-warnings";
import {
  OpenAttachedCommentButton,
  type AttachedCommentTask,
} from "@/components/chat/composer/open-attached-comment-button";
import { imageStateLabel } from "@/components/chat/image-state-label";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { attachedCommentText } from "@/lib/composer/attached-comments";
import { formatAnnotationCounts } from "@/lib/browser-view/annotation/browser-annotation-record";
import { cn } from "@/lib/utils";

interface AnnotationCardProps extends AnnotationPictureSource {
  /** `row` stands in a list whose heading already names the page. */
  readonly layout: "card" | "row";
  readonly onRemove: ((annotationId: string) => void) | null;
  /** Whether the message is being sent, so Remove can't be pressed. */
  readonly locked: boolean;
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
  const records = useMemo(() => [record], [record]);
  const { stale, dropped } = useCommentWarnings(records);
  const { text, detail, place } = attachedCommentText(record);
  const counts = formatAnnotationCounts(record.counts);
  const about = stale ?? (layout === "card" ? place : null);
  const words = text ?? "No comment";
  const thumbnail = <AttachmentPicture image={picture} alt="" />;
  const body = (
    <span
      className={cn(
        "flex min-w-0 flex-1 flex-col text-start",
        TEXT_WIDTH[layout],
      )}
    >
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
        <span className="line-clamp-2 min-w-0 text-ui-xs text-foreground/75 wrap-anywhere">
          {detail}
        </span>
      )}
      {about === null ? null : (
        <span
          data-find-skip=""
          className={cn(
            "min-w-0 truncate text-ui-xs text-foreground/75",
            stale !== null && "text-warning-foreground",
          )}
        >
          {about}
        </span>
      )}
      {dropped === null ? null : (
        <span data-find-skip="" className="text-ui-xs text-foreground/75">
          {dropped}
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
      label={[words, detail, place, counts, dropped, stale]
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
            ? "min-h-14 min-w-[min(100%,15rem)] max-w-max flex-1 rounded-xl bg-foreground/5 p-2 pe-2.5"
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
            disabled={props.locked}
            onClick={() => onRemove(record.annotationId)}
          >
            <X />
          </Button>
        )}
      </div>
    </TooltipWrapper>
  );
}

const TEXT_WIDTH = { card: "max-w-96", row: null };

const PICTURE_FRAME =
  "flex h-10 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-foreground/5";

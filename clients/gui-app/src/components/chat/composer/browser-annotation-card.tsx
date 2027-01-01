import { useMemo, type ReactNode } from "react";
import { X } from "lucide-react";

import { AttachmentPicture } from "@/components/chat/attachments/attachment-image-tile";
import {
  useAnnotationPicture,
  type AnnotationPictureSource,
} from "@/components/chat/attachments/use-annotation-picture";
import { useCommentWarnings } from "@/components/chat/attachments/use-comment-warnings";
import { OpenAttachedCommentButton } from "@/components/chat/composer/open-attached-comment-button";
import type { AttachedCommentTask } from "@/components/chat/composer/use-open-attached-comment";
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
  /**
   * Whether the picture stays a button of its own on a card that opens
   * something, beside the words that open it.
   */
  readonly pictureApart: boolean;
  /** Shows the picture large. */
  readonly onOpenPicture: () => void;
}

/** One comment made on a page or a canvas, attached to a message. */
export function BrowserAnnotationCard(props: AnnotationCardProps): ReactNode {
  const { record, layout, onRemove, opensIn, pictureApart } = props;
  const picture = useAnnotationPicture(props);
  const records = useMemo(() => [record], [record]);
  const { stale, dropped } = useCommentWarnings(records);
  const { text, detail, place } = attachedCommentText(record);
  const counts = formatAnnotationCounts(record.counts);
  const about = stale ?? (layout === "card" ? place : null);
  const words = text ?? "No comment";
  const thumbnail = (
    <span className="flex h-10 w-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border/70 bg-foreground/5">
      <AttachmentPicture image={picture} alt="" />
    </span>
  );
  const pictureButton = (
    <button
      type="button"
      aria-label={`Open picture: ${words}${imageStateLabel(picture)}`}
      aria-haspopup="dialog"
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onOpenPicture}
      className={cn(
        "relative shrink-0 cursor-zoom-in rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring",
        // A finger's target, out to the card's edges.
        layout === "card" &&
          "after:absolute after:-inset-y-2 after:-start-2 after:-end-1",
      )}
    >
      {thumbnail}
    </button>
  );
  const body = (
    <CardWords
      layout={layout}
      words={words}
      saysNothing={text === null}
      detail={detail}
      about={about}
      isStale={stale !== null}
      dropped={dropped}
      counts={counts}
      clamped={onRemove !== null}
    />
  );
  const contents =
    opensIn !== null && !("tabId" in record) ? (
      <>
        {pictureApart ? pictureButton : null}
        <OpenAttachedCommentButton
          record={record}
          task={opensIn}
          name={[words, detail].filter(Boolean).join(", ")}
          inText={pictureApart}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2.5 text-start",
            pictureApart &&
              // Its target goes out to the card's edges, behind the words: over them,
              // no press would reach the text.
              "isolate -ms-1.5 self-stretch ps-1.5 after:absolute after:-inset-y-2 after:start-0 after:-end-2.5 after:-z-10",
          )}
        >
          {pictureApart ? null : thumbnail}
          {body}
        </OpenAttachedCommentButton>
      </>
    ) : (
      <>
        {pictureButton}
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

/** What a comment says, and under it what it is on and what to know of it. */
function CardWords(props: {
  readonly layout: "card" | "row";
  readonly words: string;
  readonly saysNothing: boolean;
  readonly detail: string | null;
  /** The page it is on, or that the page has changed since. */
  readonly about: string | null;
  readonly isStale: boolean;
  readonly dropped: string | null;
  readonly counts: string;
  readonly clamped: boolean;
}): ReactNode {
  const { saysNothing, detail, about, dropped, counts } = props;
  return (
    <span
      className={cn(
        "flex min-w-0 flex-1 flex-col text-start",
        TEXT_WIDTH[props.layout],
      )}
    >
      <span
        data-find-skip={saysNothing ? "" : undefined}
        className={cn(
          "min-w-0 text-ui-sm font-medium text-foreground wrap-anywhere",
          saysNothing && "text-foreground/75",
          props.clamped && "line-clamp-3",
        )}
      >
        {props.words}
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
            props.isStale && "text-warning-foreground",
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
        <span data-find-skip="" className="sr-only select-none">
          {counts}
        </span>
      ) : null}
    </span>
  );
}

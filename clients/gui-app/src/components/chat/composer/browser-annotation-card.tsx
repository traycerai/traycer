import { ImageOff, X } from "lucide-react";
import {
  ANNOTATION_STALENESS_COPY,
  annotationStalenessHint,
  canvasAnnotationCardText,
} from "@traycer/protocol/host/agent/gui/annotation-card-text";
import type { CanvasAnnotationRecord } from "@traycer/protocol/persistence/epic/messages";

import {
  OpenAttachedCommentButton,
  type AttachedCommentTask,
} from "@/components/chat/composer/open-attached-comment-button";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { type ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import {
  useImageBlobUrl,
  useImageBlobUrlState,
} from "@/lib/attachments/use-image-blob-url";
import { useLiveBrowserSession } from "@/lib/browser-view/sessions/use-live-browser-session";
import {
  formatAnnotationCounts,
  type BrowserAnnotationRecord,
} from "@/lib/browser-view/annotation/browser-annotation-record";
import { cn } from "@/lib/utils";

interface AnnotationCardProps {
  readonly record: BrowserAnnotationRecord;
  readonly onRemove: ((annotationId: string) => void) | null;
  readonly imageFetcher: ScopedImageBytesFetcher;
  readonly sessionObjectUrl: (hash: string) => string | null;
  /**
   * The open task in which a press on a canvas card shows what it is on, or
   * `null` for a card that opens nothing.
   */
  readonly opensIn: AttachedCommentTask | null;
}

export function BrowserAnnotationCard(props: AnnotationCardProps) {
  return "tabId" in props.record ? (
    <BrowserSourceAnnotationCard {...props} record={props.record} />
  ) : (
    <CanvasAnnotationCard {...props} record={props.record} />
  );
}

function BrowserSourceAnnotationCard(
  props: Omit<AnnotationCardProps, "record"> & {
    readonly record: Extract<
      BrowserAnnotationRecord,
      { source: { kind: "browser" } }
    >;
  },
) {
  const { record, onRemove, imageFetcher } = props;
  // Resolved across every open coordinator, not the surrounding sessions
  // context: an annotation taken on one host is attached to a chat that may be
  // pinned to another (see `browserSessionAcrossCoordinators`).
  const session = useLiveBrowserSession(record.source.sessionId);
  const sessionUrl = props.sessionObjectUrl(record.imageHash);
  const blobUrl = useImageBlobUrl(record.imageHash, "image/png", imageFetcher);
  const src = sessionUrl ?? blobUrl;
  const counts = formatAnnotationCounts(record.counts);
  const dropped =
    record.droppedElementCount > 0
      ? `${record.droppedElementCount} over budget`
      : "";
  const countsLine = [counts, dropped]
    .filter((part) => part.length > 0)
    .join(", ");
  const staleness = annotationStalenessHint(
    record,
    session === null ? null : [session],
  );
  const stalenessCopy =
    staleness === null ? "" : ANNOTATION_STALENESS_COPY[staleness];
  const secondary = stalenessCopy.length > 0 ? stalenessCopy : countsLine;
  const written = record.comment.trim();
  const comment = written.length > 0 ? written : "No comment";
  const title = [comment, countsLine, stalenessCopy]
    .filter((part) => part.length > 0)
    .join(" · ");

  return (
    <TooltipWrapper label={title} side="top" sideOffset={6} align="start">
      <div
        data-testid="browser-annotation-card"
        data-annotation-id={record.annotationId}
        data-annotation-tab={record.source.tabId}
        className="group flex min-h-10 max-w-[min(70vw,16rem)] shrink-0 items-center gap-2 rounded-lg bg-foreground/5 p-1 pe-1.5"
      >
        <div
          className={cn(
            "relative size-8 shrink-0 overflow-hidden rounded bg-foreground/5",
            src === null && "bg-foreground/8",
          )}
        >
          {src === null ? (
            <div
              className="size-full animate-pulse bg-foreground/10"
              aria-hidden
            />
          ) : (
            <img
              src={src}
              alt=""
              className="size-full object-cover outline outline-1 -outline-offset-1 outline-black/10 dark:outline-white/10"
            />
          )}
        </div>
        <div className="flex min-w-0 flex-1 items-baseline gap-1">
          <p
            data-find-skip={written.length > 0 ? undefined : ""}
            className="min-w-0 truncate text-ui-sm font-medium text-foreground"
          >
            {comment}
          </p>
          {secondary.length > 0 ? (
            <span
              data-find-skip=""
              className={cn(
                "max-w-24 shrink-0 truncate text-ui-xs text-muted-foreground",
                staleness !== null && "text-warning-foreground",
              )}
            >
              · {secondary}
            </span>
          ) : null}
          {stalenessCopy.length > 0 && countsLine.length > 0 ? (
            <span className="sr-only">{countsLine}</span>
          ) : null}
        </div>
        {onRemove === null ? null : (
          <Button
            type="button"
            variant="muted"
            size="icon-xs"
            aria-label="Remove annotation"
            className="shrink-0 opacity-50 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
            onClick={() => onRemove(record.annotationId)}
          >
            <X />
          </Button>
        )}
      </div>
    </TooltipWrapper>
  );
}

function CanvasAnnotationCard(
  props: Omit<AnnotationCardProps, "record"> & {
    readonly record: CanvasAnnotationRecord;
  },
) {
  const { record, opensIn } = props;
  const blob = useImageBlobUrlState(
    record.imageHash,
    "image/png",
    props.imageFetcher,
  );
  const src =
    (record.imageHash === null
      ? null
      : props.sessionObjectUrl(record.imageHash)) ?? blob.url;
  const { title, label } = canvasAnnotationCardText(record);
  let thumbnail = <ImageOff className="size-4 text-muted-foreground" />;
  if (src !== null) {
    thumbnail = <img src={src} alt="" className="size-full object-cover" />;
  } else if (record.imageHash !== null && blob.status === "loading") {
    thumbnail = (
      <span className="size-full animate-pulse bg-foreground/10" aria-hidden />
    );
  }
  const body = (
    <>
      <span className="flex size-8 shrink-0 items-center justify-center overflow-hidden rounded bg-foreground/8">
        {thumbnail}
      </span>
      <span className="flex min-w-0 flex-col">
        <TooltipWrapper label={title} side="top" sideOffset={6} align="start">
          <span className="truncate text-ui-sm font-medium">{title}</span>
        </TooltipWrapper>
        <TooltipWrapper label={label} side="top" sideOffset={6} align="start">
          <span className="max-w-64 truncate text-ui-xs text-muted-foreground">
            {label}
          </span>
        </TooltipWrapper>
      </span>
    </>
  );
  const bodyClassName = "flex min-w-0 items-center gap-2 text-start";
  return (
    <div
      data-testid="browser-annotation-card"
      data-annotation-id={record.annotationId}
      data-annotation-source="canvas"
      className="group flex max-w-sm shrink-0 items-center gap-1 rounded-lg bg-foreground/5 p-1 pe-1.5"
    >
      {opensIn === null ? (
        <div className={bodyClassName}>{body}</div>
      ) : (
        <OpenAttachedCommentButton
          record={record}
          task={opensIn}
          name={[title, label].filter(Boolean).join(", ")}
          className={bodyClassName}
        >
          {body}
        </OpenAttachedCommentButton>
      )}
      {props.onRemove === null ? null : (
        <Button
          type="button"
          variant="muted"
          size="icon-xs"
          aria-label="Remove annotation"
          onClick={() => props.onRemove?.(record.annotationId)}
        >
          <X />
        </Button>
      )}
    </div>
  );
}

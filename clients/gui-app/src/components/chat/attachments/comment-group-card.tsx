import type { ReactNode } from "react";

import { AttachmentPicture } from "@/components/chat/attachments/attachment-image-tile";
import {
  useAnnotationPicture,
  type AnnotationPictureSource,
} from "@/components/chat/attachments/use-annotation-picture";
import { attachedCommentsSummary } from "@/lib/composer/attached-comments";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { cn } from "@/lib/utils";

const FAN = ["z-30", "z-20 -ms-7", "z-10 -ms-7"];

/** Several attached comments as one card, which a press opens. */
export function CommentGroupCard(
  props: Omit<AnnotationPictureSource, "record"> & {
    readonly records: ReadonlyArray<BrowserAnnotationRecord>;
    /** What a press does, at the card's end; `null` where the card alone says it. */
    readonly action: string | null;
    readonly onOpen: () => void;
  },
): ReactNode {
  const { title, preview } = attachedCommentsSummary(props.records);
  return (
    <button
      type="button"
      data-testid="comment-group-card"
      // The words of the first comment alone would light one match of many.
      data-find-skip=""
      aria-haspopup={props.action === null ? "dialog" : undefined}
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onOpen}
      className="flex min-h-14 min-w-[min(100%,15rem)] flex-1 cursor-pointer items-center gap-2.5 rounded-xl bg-foreground/5 p-2 pe-2.5 text-start outline-none transition-colors hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      <span className="flex shrink-0" aria-hidden>
        {props.records.slice(0, FAN.length).map((record, index) => (
          <FanPicture
            key={record.annotationId}
            record={record}
            imageFetcher={props.imageFetcher}
            sessionObjectUrl={props.sessionObjectUrl}
            className={FAN[index]}
          />
        ))}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-ui-sm font-semibold text-foreground">
          {title}
        </span>
        {preview === null ? null : (
          <span className="truncate text-ui-xs text-foreground/75">
            {preview}
          </span>
        )}
      </span>
      {props.action === null ? null : (
        <span className="shrink-0 text-ui-xs font-medium text-foreground/75">
          {props.action}
        </span>
      )}
    </button>
  );
}

function FanPicture(
  props: AnnotationPictureSource & { readonly className: string },
): ReactNode {
  return (
    <span
      className={cn(
        "relative flex h-10 w-12 items-center justify-center overflow-hidden rounded-lg border border-border bg-background shadow-sm",
        props.className,
      )}
    >
      <AttachmentPicture image={useAnnotationPicture(props)} alt="" />
    </span>
  );
}

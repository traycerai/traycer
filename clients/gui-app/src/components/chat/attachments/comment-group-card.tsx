import type { ReactNode } from "react";

import { AttachmentGroupCard } from "@/components/chat/attachments/attachment-group-card";
import { AttachmentPicture } from "@/components/chat/attachments/attachment-image-tile";
import {
  useAnnotationPicture,
  type AnnotationPictureSource,
} from "@/components/chat/attachments/use-annotation-picture";
import { CommentWarningLine } from "@/components/chat/attachments/comment-warning-line";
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
    <AttachmentGroupCard
      kind="comment"
      attributes={{}}
      title={title}
      preview={preview}
      warning={<CommentWarningLine records={props.records} />}
      action={props.action}
      opensDialog={props.action === null}
      onOpen={props.onOpen}
      picture={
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
      }
    />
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

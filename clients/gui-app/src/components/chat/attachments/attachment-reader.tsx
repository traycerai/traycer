import { useLayoutEffect, useRef, type ReactNode } from "react";

import { AttachmentPicture } from "@/components/chat/attachments/attachment-image-tile";
import {
  useAnnotationPicture,
  type AnnotationPictureSource,
} from "@/components/chat/attachments/use-annotation-picture";
import { CommentWarningLine } from "@/components/chat/attachments/comment-warning-line";
import {
  ExpandedImageBody,
  ExpandedImageDialogContent,
} from "@/components/chat/expanded-image-dialog";
import {
  attachedCommentPlaces,
  attachedCommentText,
} from "@/lib/composer/attached-comments";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { cn } from "@/lib/utils";

/** An attached image as the reader shows it. */
export interface ReaderImage {
  readonly key: string;
  readonly title: string;
  /** The image small, for the list beside it. */
  readonly thumbnail: ReactNode;
  /** The image large, as an `ExpandedImageBody`. */
  readonly picture: ReactNode;
}

/** Attached comments, and where the bytes of their pictures come from. */
export interface ReaderComments extends Omit<
  AnnotationPictureSource,
  "record"
> {
  readonly records: ReadonlyArray<BrowserAnnotationRecord>;
}

/** Which attachment the reader shows, kept while it animates closed. */
export interface AttachmentReaderState {
  readonly open: boolean;
  /** An image's key, or a comment's annotation id. */
  readonly shownKey: string | null;
}

interface ReaderItem extends ReaderImage {
  /** What was said about it; `null` for an attached image. */
  readonly comment: {
    readonly words: string;
    readonly detail: string | null;
    readonly place: string;
    readonly placeKey: string;
    readonly warning: ReactNode;
  } | null;
}

/** Attached comments as reader items, those of one page together. */
function commentItems(comments: ReaderComments): ReadonlyArray<ReaderItem> {
  const { records, imageFetcher, sessionObjectUrl } = comments;
  return attachedCommentPlaces(records).flatMap((place) =>
    place.records.map((record) => {
      const { text, detail } = attachedCommentText(record);
      const words = text ?? "No comment";
      const source = { record, imageFetcher, sessionObjectUrl };
      return {
        key: record.annotationId,
        title: words,
        thumbnail: <AnnotationThumbnail {...source} />,
        picture: <ExpandedAnnotation {...source} />,
        comment: {
          words,
          detail,
          place: place.name,
          placeKey: place.key,
          warning: <CommentWarningLine records={[record]} />,
        },
      };
    }),
  );
}

/**
 * The attachments of one message, large, one at a time. With comments among
 * them, a list beside the picture says what each is about; on a phone the
 * words of the one shown stand under it.
 */
export function AttachmentReader(props: {
  readonly images: ReadonlyArray<ReaderImage>;
  readonly comments: ReaderComments | null;
  readonly shownKey: string | null;
  readonly onShow: (key: string) => void;
  readonly onCloseAutoFocus: (event: Event) => void;
}): ReactNode {
  const { images, comments, shownKey } = props;
  const items: ReadonlyArray<ReaderItem> = [
    ...images.map((image) => ({ ...image, comment: null })),
    ...(comments === null ? [] : commentItems(comments)),
  ];
  const index = items.findIndex((item) => item.key === shownKey);
  if (index === -1) return null;
  const shown = items[index];
  const onNavigate = (next: number): void => props.onShow(items[next].key);
  return (
    <ExpandedImageDialogContent
      title={shown.title}
      navigation={{ index, count: items.length, onNavigate }}
      onCloseAutoFocus={props.onCloseAutoFocus}
      aside={
        items.length > images.length ? (
          <ReaderAside items={items} index={index} onNavigate={onNavigate} />
        ) : null
      }
    >
      {/* Keyed so each picture opens fitted, never at its neighbour's zoom. */}
      <div key={shown.key}>{shown.picture}</div>
    </ExpandedImageDialogContent>
  );
}

function ReaderAside(props: {
  readonly items: ReadonlyArray<ReaderItem>;
  readonly index: number;
  readonly onNavigate: (index: number) => void;
}): ReactNode {
  const { items, index, onNavigate } = props;
  const activeRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [index]);
  const shown = items.at(index)?.comment ?? null;
  const entries = items.map((item, position) => ({ item, position }));
  const images = entries.filter(({ item }) => item.comment === null);
  const comments = entries.flatMap(({ item, position }) =>
    item.comment === null ? [] : [{ ...item, position, comment: item.comment }],
  );
  return (
    <>
      {shown === null ? null : (
        <div
          // Each comment is read from its start.
          key={items[index].key}
          className="max-h-[25vh] overflow-y-auto md:hidden"
        >
          <p className="text-ui font-medium wrap-anywhere">{shown.words}</p>
          {shown.detail === null ? null : (
            <p className="text-ui-sm text-muted-foreground wrap-anywhere">
              {shown.detail}
            </p>
          )}
          <p className="text-ui-xs text-muted-foreground">{shown.place}</p>
          {shown.warning}
        </div>
      )}
      <nav
        aria-label="Attachments"
        className="hidden max-h-[var(--image-stage-height)] min-h-0 flex-col gap-1 overflow-y-auto pe-1 md:flex"
      >
        {images.length === 0 ? null : (
          <>
            {/* The dialog's close button stands over the first heading's end. */}
            <h3 className={HEADING}>Images</h3>
            <div className="flex flex-wrap gap-2 px-2 pb-2">
              {images.map(({ item, position }) => (
                <button
                  key={item.key}
                  ref={position === index ? activeRef : undefined}
                  type="button"
                  aria-label={item.title}
                  aria-current={position === index}
                  onClick={() => onNavigate(position)}
                  className="size-12 cursor-pointer overflow-hidden rounded-lg border border-border outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current=true]:border-foreground"
                >
                  {item.thumbnail}
                </button>
              ))}
            </div>
          </>
        )}
        {comments.map(({ key, thumbnail, comment, position }, order) => (
          <div key={key} className="contents">
            {comments.at(order - 1)?.comment.placeKey === comment.placeKey &&
            order > 0 ? null : (
              <h3 className={HEADING}>{comment.place}</h3>
            )}
            <button
              ref={position === index ? activeRef : undefined}
              type="button"
              aria-current={position === index}
              onClick={() => onNavigate(position)}
              className="flex cursor-pointer items-start gap-2.5 rounded-lg p-2 text-start outline-none hover:bg-foreground/5 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-[current=true]:bg-foreground/8"
            >
              <span className="flex h-10 w-12 shrink-0 overflow-hidden rounded-lg border border-border">
                {thumbnail}
              </span>
              <span className="flex min-w-0 flex-col">
                <span
                  className={cn(
                    "text-ui-sm wrap-anywhere",
                    position === index ? "font-medium" : "line-clamp-2",
                  )}
                >
                  {comment.words}
                </span>
                {comment.detail === null ? null : (
                  <span
                    className={cn(
                      "text-ui-xs text-muted-foreground",
                      position === index ? "wrap-anywhere" : "truncate",
                    )}
                  >
                    {comment.detail}
                  </span>
                )}
                {comment.warning}
              </span>
            </button>
          </div>
        ))}
      </nav>
    </>
  );
}

const HEADING =
  "truncate px-2 pt-1 pe-8 text-ui-xs font-medium text-muted-foreground";

function AnnotationThumbnail(props: AnnotationPictureSource): ReactNode {
  return <AttachmentPicture image={useAnnotationPicture(props)} alt="" />;
}

function ExpandedAnnotation(props: AnnotationPictureSource): ReactNode {
  return (
    <ExpandedImageBody
      alt={attachedCommentText(props.record).text ?? "Marked place"}
      image={useAnnotationPicture(props)}
      suggestedName={props.record.imageFileName}
    />
  );
}

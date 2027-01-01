import { use, useMemo, useRef, useState, type ReactNode } from "react";
import {
  sessionImageBytes,
  sessionObjectUrl,
} from "@/lib/composer/landing-image-store";
import { sniffImageMimeType } from "@/lib/attachments/image-mime-signature";
import { OpeningBotContext } from "@/components/courier/use-courier-chat";
import {
  AttachmentImageTile,
  AttachmentPicture,
  MoreImagesTile,
} from "@/components/chat/attachments/attachment-image-tile";
import {
  AttachmentReader,
  type AttachmentReaderState,
  type ReaderComments,
  type ReaderImage,
} from "@/components/chat/attachments/attachment-reader";
import { useImageTilesInRow } from "@/components/chat/attachments/use-image-tiles-in-row";
import { CommentGroupCard } from "@/components/chat/attachments/comment-group-card";
import {
  PrQuoteCard,
  PrQuoteGroupCard,
} from "@/components/chat/attachments/pr-quote-card";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { ExpandedImageBody } from "@/components/chat/expanded-image-dialog";
import {
  type AttachmentBlobSrcState,
  useChatAttachmentBlobSrc,
} from "@/lib/attachments/use-attachment-blob-src";
import {
  buildImageAttachmentDisplayLabels,
  fallbackImageAttachmentDisplayLabel,
  type ImageAttachmentDisplayLabel,
} from "@/lib/composer/image-attachment-labels";
import { useChatImageFetcher } from "@/lib/attachments/use-chat-image-fetcher";
import type { AttachedPrQuote } from "@/lib/composer/attached-pr-quotes";
import { attachedCommentPlaces } from "@/lib/composer/attached-comments";
import { useMaybeOpenEpicId } from "@/lib/epic-selectors";
import {
  useCardFind,
  useOpenedByFind,
} from "@/stores/chats/chat-find-force-store-context";
import type { BrowserAnnotationRecord } from "@traycer/protocol/persistence/epic/schemas";
import type { Attachment, ImageAttachment } from "@/lib/composer/types";
import { cn } from "@/lib/utils";

interface UserMessageAttachmentGalleryProps {
  readonly messageId?: string;
  readonly align: "start" | "end";
  readonly attachments: ReadonlyArray<Attachment>;
  /**
   * The message's page and canvas comments. Their pictures are attachments
   * too, which are left out of the images.
   */
  readonly browserAnnotations:
    | ReadonlyArray<BrowserAnnotationRecord>
    | undefined;
  /** The comments' find unit; `null` where the message shows no comments. */
  readonly annotationsFindUnitId: string | null;
  /** The message's quotes from pull requests; `null` where it shows none. */
  readonly prQuotes: SentPrQuotes | null;
}

interface SentPrQuotes {
  readonly quotes: ReadonlyArray<AttachedPrQuote>;
  readonly findUnitId: string;
}

const NO_ANNOTATIONS: ReadonlyArray<BrowserAnnotationRecord> = [];

/**
 * What a sent message carries above its text, as the message box showed it:
 * images, comments, then quotes from pull requests.
 */
export function UserMessageAttachmentGallery({
  messageId,
  align,
  attachments,
  browserAnnotations,
  annotationsFindUnitId,
  prQuotes,
}: UserMessageAttachmentGalleryProps): ReactNode {
  const previews = use(OpeningBotContext)?.previews;
  const urls = previews?.messageId === messageId ? previews?.urls : undefined;
  const images = useMemo(() => {
    const excludeHashes = new Set(
      (browserAnnotations ?? []).map((annotation) => annotation.imageHash),
    );
    const imageAttachments = attachments
      .filter(isImageAttachment)
      .filter(
        (attachment) =>
          attachment.hash === null || !excludeHashes.has(attachment.hash),
      );
    const labels = buildImageAttachmentDisplayLabels(
      imageAttachments.map((attachment, index) => ({
        id: String(index),
        fileName: attachment.name ?? "image",
      })),
    );
    return imageAttachments.map((attachment, index) => ({
      // Prefix with the stable list index so two images that share name+size and
      // both lack hash/dataUrl can't collide into the same React key.
      key: `${index}:${imageAttachmentRenderKey(attachment)}`,
      attachment,
      preview:
        attachment.hash === null ? null : (urls?.get(attachment.hash) ?? null),
      label:
        labels.get(String(index)) ??
        fallbackImageAttachmentDisplayLabel({
          id: "fallback",
          fileName: imageAttachmentAlt(attachment),
        }),
    }));
  }, [attachments, browserAnnotations, urls]);
  const annotations =
    annotationsFindUnitId === null
      ? NO_ANNOTATIONS
      : (browserAnnotations ?? NO_ANNOTATIONS);
  const shownQuotes = prQuotes?.quotes.length ? prQuotes : null;
  if (images.length === 0 && annotations.length === 0 && shownQuotes === null) {
    return null;
  }
  const imageItems = images.map((image) => ({
    ...image,
    title: imageAttachmentAlt(image.attachment),
    thumbnail: (
      <AttachmentImageThumbnail
        preview={image.preview}
        attachment={image.attachment}
      />
    ),
    picture: (
      <ExpandedAttachmentImage
        preview={image.preview}
        attachment={image.attachment}
      />
    ),
  }));
  return annotations.length === 0 || annotationsFindUnitId === null ? (
    <SentShelf
      align={align}
      images={imageItems}
      annotations={null}
      prQuotes={shownQuotes}
    />
  ) : (
    <SentShelfWithComments
      align={align}
      images={imageItems}
      annotations={annotations}
      findUnitId={annotationsFindUnitId}
      prQuotes={shownQuotes}
    />
  );
}

interface SentImageItem extends ReaderImage {
  readonly attachment: ImageAttachment;
  readonly preview: string | null;
  readonly label: ImageAttachmentDisplayLabel;
}

/** Apart from the images' shelf, as only comments read through this fetcher. */
function SentShelfWithComments(props: {
  readonly align: "start" | "end";
  readonly images: ReadonlyArray<SentImageItem>;
  readonly annotations: ReadonlyArray<BrowserAnnotationRecord>;
  readonly findUnitId: string;
  readonly prQuotes: SentPrQuotes | null;
}): ReactNode {
  const epicId = useMaybeOpenEpicId();
  return (
    <SentShelf
      prQuotes={props.prQuotes}
      align={props.align}
      images={props.images}
      annotations={{
        records: props.annotations,
        findUnitId: props.findUnitId,
        imageFetcher: useChatImageFetcher(true),
        sessionObjectUrl: noSessionObjectUrl,
        opensIn: epicId === null ? null : { epicId, covers: [] },
      }}
    />
  );
}

function noSessionObjectUrl(_hash: string): string | null {
  return null;
}

interface SentAnnotations extends ReaderComments {
  readonly findUnitId: string;
}

function SentShelf({
  align,
  images,
  annotations,
  prQuotes,
}: {
  readonly align: "start" | "end";
  readonly images: ReadonlyArray<SentImageItem>;
  readonly annotations: SentAnnotations | null;
  readonly prQuotes: SentPrQuotes | null;
}): ReactNode {
  const [viewer, setViewer] = useState<AttachmentReaderState>({
    open: false,
    shownKey: null,
  });
  const shelfRef = useRef<HTMLDivElement>(null);
  // Only the keyboard puts focus on a tile (a mouse press leaves it where it
  // was), so a viewer opened from a focused tile returns focus to the set,
  // and any other open leaves it to the dialog's own return.
  const openedFromRef = useRef<HTMLElement | null>(null);
  const tiles = useImageTilesInRow(images.length);
  const openAt = (shownKey: string): void => {
    const focused = document.activeElement;
    openedFromRef.current =
      focused instanceof HTMLElement && shelfRef.current?.contains(focused)
        ? focused
        : null;
    setViewer({ open: true, shownKey });
  };
  return (
    <Dialog
      open={viewer.open}
      onOpenChange={(open) => setViewer((current) => ({ ...current, open }))}
    >
      <div ref={shelfRef} className="mb-2 w-full min-w-0">
        {images.length === 0 ? null : <div {...tiles.ruler} />}
        <div
          className={cn(
            "flex flex-wrap gap-2",
            align === "start" ? "justify-start" : "justify-end",
          )}
        >
          {images.slice(0, tiles.shown).map((image) => (
            <SentImageTile
              key={image.key}
              image={image}
              onOpen={() => openAt(image.key)}
            />
          ))}
          {images.length > tiles.shown ? (
            <MoreImagesTile
              count={images.length - tiles.shown}
              onOpen={() => openAt(images[tiles.shown].key)}
            />
          ) : null}
          {annotations === null ? null : (
            <SentComments annotations={annotations} onOpen={openAt} />
          )}
          {prQuotes === null ? null : <SentQuotes {...prQuotes} />}
        </div>
      </div>
      <AttachmentReader
        images={images}
        comments={annotations}
        open={viewer.open}
        shownKey={viewer.shownKey}
        onShow={(shownKey) => setViewer({ open: true, shownKey })}
        onClose={() => setViewer((current) => ({ ...current, open: false }))}
        // Focus returns to the tile of the image last shown, which after
        // stepping through the set is not the one that opened it.
        onCloseAutoFocus={(event) => {
          const openedFrom = openedFromRef.current;
          if (openedFrom === null) return;
          event.preventDefault();
          const shown = shelfRef.current?.querySelectorAll<HTMLElement>(
            "[data-attachment-image-tile]",
          )[images.findIndex((image) => image.key === viewer.shownKey)];
          (shown ?? openedFrom).focus({ preventScroll: true });
        }}
      />
    </Dialog>
  );
}

/**
 * One comment in full, or a card for several that opens the reader. A match
 * of the chat's find opens that card in place, where its words can be lit.
 */
function SentComments(props: {
  readonly annotations: SentAnnotations;
  readonly onOpen: (annotationId: string) => void;
}): ReactNode {
  const { records, findUnitId, imageFetcher, sessionObjectUrl, opensIn } =
    props.annotations;
  const [listed, setListed] = useOpenedByFind(
    useCardFind(findUnitId),
    useState(false),
  );
  if (records.length > 1 && !listed) {
    return (
      <CommentGroupCard
        records={records}
        imageFetcher={imageFetcher}
        sessionObjectUrl={sessionObjectUrl}
        action={null}
        onOpen={() =>
          props.onOpen(
            attachedCommentPlaces(records)[0].records[0].annotationId,
          )
        }
      />
    );
  }
  return (
    <SentCards
      findUnitId={findUnitId}
      onShowLess={records.length > 1 ? () => setListed(false) : null}
    >
      {records.map((record) => (
        <BrowserAnnotationCard
          key={record.annotationId}
          layout="card"
          record={record}
          onRemove={null}
          locked={false}
          imageFetcher={imageFetcher}
          sessionObjectUrl={sessionObjectUrl}
          opensIn={opensIn}
          pictureApart
          onOpenPicture={() => props.onOpen(record.annotationId)}
        />
      ))}
    </SentCards>
  );
}

/** One quote, or a card for several that a press or a find match opens in place. */
function SentQuotes({ quotes, findUnitId }: SentPrQuotes): ReactNode {
  const [listed, setListed] = useOpenedByFind(
    useCardFind(findUnitId),
    useState(false),
  );
  if (quotes.length > 1 && !listed) {
    return (
      <PrQuoteGroupCard
        quotes={quotes}
        action={null}
        onOpen={() => setListed(true)}
      />
    );
  }
  return (
    <SentCards
      findUnitId={findUnitId}
      onShowLess={quotes.length > 1 ? () => setListed(false) : null}
    >
      {[...quotes.entries()].map(([index, quote]) => (
        <PrQuoteCard
          key={index}
          quote={quote}
          layout="card"
          onRemove={null}
          locked={false}
        />
      ))}
    </SentCards>
  );
}

/** The cards of one kind in full; `onShowLess` is `null` for a single one. */
function SentCards(props: {
  readonly findUnitId: string;
  readonly onShowLess: (() => void) | null;
  readonly children: ReactNode;
}): ReactNode {
  const { onShowLess } = props;
  return (
    <div
      data-chat-find-unit={props.findUnitId}
      className={cn(
        "grid gap-2",
        onShowLess === null
          ? "min-w-[min(100%,15rem)] max-w-max flex-1"
          : // Listed cards share the width of the widest.
            "w-fit max-w-full min-w-[min(100%,15rem)] *:max-w-none",
      )}
    >
      {props.children}
      {onShowLess === null ? null : (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-find-skip=""
          onClick={onShowLess}
        >
          Show less
        </Button>
      )}
    </div>
  );
}

function imageAttachmentAlt(attachment: ImageAttachment): string {
  return attachment.name || "Image attachment";
}

function isImageAttachment(
  attachment: Attachment,
): attachment is ImageAttachment {
  return attachment.kind === "image";
}

function imageAttachmentRenderKey(attachment: ImageAttachment): string {
  return [
    attachment.name ?? "image",
    attachment.size ?? 0,
    attachment.hash ?? attachment.dataUrl?.slice(-64) ?? "",
  ].join(":");
}

/**
 * Resolves the image source: persisted images (`hash`) fetch their bytes off the
 * chat plane (this chat's tab host, epic doc as the legacy fallback) into a
 * shared blob URL via the content-addressed cache; draft/optimistic images
 * render their inline `dataUrl` directly.
 */
function useImageAttachmentSrc(
  attachment: ImageAttachment,
  preview: string | null,
): AttachmentBlobSrcState {
  const { hash, mediaType, dataUrl } = attachment;
  const image = useChatAttachmentBlobSrc(hash, mediaType, dataUrl);
  if (preview === null || hash === null || sessionObjectUrl(hash) !== preview)
    return image;
  // Expanded image actions need the type of the bytes they actually use.
  const bytes = sessionImageBytes(hash);
  const type = bytes === null ? null : sniffImageMimeType(bytes);
  return type === null
    ? image
    : { status: "ready", src: preview, mediaType: type };
}

function SentImageTile({
  image,
  onOpen,
}: {
  readonly image: SentImageItem;
  readonly onOpen: () => void;
}): ReactNode {
  return (
    <AttachmentImageTile
      label={image.label}
      image={useImageAttachmentSrc(image.attachment, image.preview)}
      alt={imageAttachmentAlt(image.attachment)}
      onOpen={onOpen}
      onRemove={null}
    />
  );
}

function AttachmentImageThumbnail({
  attachment,
  preview,
}: {
  readonly attachment: ImageAttachment;
  readonly preview: string | null;
}): ReactNode {
  const image = useImageAttachmentSrc(attachment, preview);
  return <AttachmentPicture image={image} alt="" />;
}

/**
 * The shown image of the set. It resolves its own source, sharing the cache
 * entry its thumbnail already holds, so only the image on screen is read.
 */
function ExpandedAttachmentImage({
  attachment,
  preview,
}: {
  readonly attachment: ImageAttachment;
  readonly preview: string | null;
}): ReactNode {
  const image = useImageAttachmentSrc(attachment, preview);
  return (
    <ExpandedImageBody
      alt={imageAttachmentAlt(attachment)}
      image={image}
      suggestedName={attachment.name ?? null}
    />
  );
}

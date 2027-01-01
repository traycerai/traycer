import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import { MoreImagesTile } from "@/components/chat/attachments/attachment-image-tile";
import { useImageTilesInRow } from "@/components/chat/attachments/use-image-tiles-in-row";
import { AttachmentList } from "@/components/chat/attachments/attachment-list";
import {
  AttachmentReader,
  type AttachmentReaderState,
} from "@/components/chat/attachments/attachment-reader";
import {
  PrQuoteCard,
  PrQuoteGroupCard,
} from "@/components/chat/attachments/pr-quote-card";
import { CommentGroupCard } from "@/components/chat/attachments/comment-group-card";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import {
  useShownSignal,
  type AttachedCommentTask,
} from "@/components/chat/composer/use-open-attached-comment";
import { Dialog } from "@/components/ui/dialog";
import { type ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { endLookUpsOf } from "@/lib/comments/comment-editor-registry";
import { attachedCommentPlaces } from "@/lib/composer/attached-comments";
import {
  attachedPrQuoteGroups,
  splitAttachedPrQuotes,
  withoutPrQuotes,
  type AttachedPrQuote,
} from "@/lib/composer/attached-pr-quotes";
import {
  attachmentRemovalStands,
  contentBeforeRemoval,
  type AttachmentRemoval,
} from "@/lib/composer/attachment-removal";
import { normalizeComposerContentWithSelection } from "@/lib/composer/composer-content-normalizer";
import {
  collectImageAtoms,
  type ComposerImageAtom,
} from "@/lib/composer/image-atoms";
import {
  buildImageAttachmentDisplayLabels,
  fallbackImageAttachmentDisplayLabel,
  type ImageAttachmentDisplayLabel,
} from "@/lib/composer/image-attachment-labels";
import { holdRemovedAttachmentBytes } from "@/lib/composer/removed-attachment-bytes";

import {
  ComposerImageThumbnail,
  ExpandedComposerImage,
  ImageAttachmentChip,
} from "./image-attachment-chip";

/** The page and canvas comments a message box holds beside its text. */
export interface ComposerComments {
  readonly records: ReadonlyArray<BrowserAnnotationRecord>;
  /** Takes comments off, and returns what puts them back in their places. */
  readonly remove: (annotationIds: ReadonlySet<string>) => () => void;
  /** What the card of several says; the words of sent ones can't be changed. */
  readonly listAction: "Edit" | "View";
  readonly imageFetcher: ScopedImageBytesFetcher;
  readonly sessionObjectUrl: (hash: string) => string | null;
  readonly opensIn: AttachedCommentTask | null;
}

export interface AttachmentStripProps {
  content: JsonContent;
  onRemoveImage: (id: string) => void;
  /** Puts in the document as a removal or its undo leaves it. */
  readonly onReplaceContent: (content: JsonContent) => void;
  /**
   * Byte source for hash-only chips (epic doc for chat, IndexedDB for landing),
   * bundled with the subject its bytes are authorized against - the blob cache
   * keys on both, so a bare function is deliberately not accepted here.
   */
  fetcher: ScopedImageBytesFetcher;
  /** Same-session synchronous object-URL lookup; chat passes a no-op. */
  sessionObjectUrl: (hash: string) => string | null;
  /** Whether what the box holds is being sent, so nothing can be taken off. */
  readonly locked: boolean;
  /** `null` for a message box that takes none. */
  readonly comments: ComposerComments | null;
}

interface Removal extends AttachmentRemoval {
  readonly restoreRecords: () => void;
  readonly releaseBytes: () => void;
  /** Whether the box has held what this removal left, so Undo was offered. */
  readonly offered: boolean;
}

const NO_RECORDS: ReadonlyArray<BrowserAnnotationRecord> = [];

/** What a press in the list takes off. */
interface Chosen {
  readonly images: ReadonlyArray<ComposerImageAtom>;
  readonly taken: ReadonlyArray<BrowserAnnotationRecord>;
  readonly removedQuotes: ReadonlySet<number>;
}

const NOTHING_CHOSEN: Chosen = {
  images: [],
  taken: NO_RECORDS,
  removedQuotes: new Set(),
};

/** The last removal, until the box changes and it can no longer be undone. */
function useRemoval(
  content: JsonContent,
  records: ReadonlyArray<BrowserAnnotationRecord>,
): {
  readonly removal: Removal | null;
  readonly undoable: boolean;
  readonly setRemoval: (removal: Removal | null) => void;
} {
  const [removal, setRemoval] = useState<Removal | null>(null);
  const releaseBytes = removal?.releaseBytes;
  useEffect(() => releaseBytes, [releaseBytes]);
  const undoable =
    removal !== null &&
    attachmentRemovalStands(
      removal,
      content,
      records.map((record) => record.annotationId),
    );
  if (removal !== null && removal.offered !== undoable) {
    setRemoval(undoable ? { ...removal, offered: true } : null);
  }
  return { removal, undoable, setRemoval };
}

/**
 * What is attached to the message being written, above its text: images,
 * comments, then quotes from pull requests. Several comments, or several
 * quotes, share one card, which opens the list where each can be taken off.
 */
export function AttachmentStrip(props: AttachmentStripProps) {
  const { comments, fetcher, sessionObjectUrl, locked } = props;
  // As the editor takes it: a queued message's comment pictures stand outside
  // its paragraphs until the first edit, and that change is not the person's.
  const content = useMemo(
    () => normalizeComposerContentWithSelection(props.content, null).content,
    [props.content],
  );
  const records = comments?.records ?? NO_RECORDS;
  const atoms = useMemo(() => collectImageAtoms(content), [content]);
  const { quotes } = useMemo(() => splitAttachedPrQuotes(content), [content]);
  const labels = useMemo(
    () => buildImageAttachmentDisplayLabels(atoms),
    [atoms],
  );
  const [viewer, setViewer] = useState<AttachmentReaderState>({
    open: false,
    shownKey: null,
  });
  const [listOpen, setListOpen] = useState(false);
  const listShown = useShownSignal(listOpen ? "list" : null);
  const { removal, undoable, setRemoval } = useRemoval(content, records);
  const shelfRef = useRef<HTMLDivElement>(null);
  const tiles = useImageTilesInRow(atoms.length);
  const attached = atoms.length + records.length + quotes.length;
  if (attached === 0 && !(listOpen && undoable)) {
    // A sent or cleared box closes its list: the next attachment starts anew.
    if (listOpen) setListOpen(false);
    return null;
  }

  function removeQuotes(indexes: ReadonlySet<number>): void {
    if (indexes.size === 0) return;
    props.onReplaceContent(withoutPrQuotes(content, indexes));
  }

  function removeFromList(chosen: Partial<Chosen>): void {
    const { images, taken, removedQuotes } = { ...NOTHING_CHOSEN, ...chosen };
    const removedRecordIds = new Set(
      taken.map((record) => record.annotationId),
    );
    const releaseBytes = holdRemovedAttachmentBytes(
      [
        ...images.map((atom) => atom.hash),
        ...taken.map((record) => record.imageHash),
      ].filter((hash) => hash !== null),
    );
    // First, as it puts in the document this render holds, images included.
    removeQuotes(removedQuotes);
    for (const atom of images) props.onRemoveImage(atom.id);
    const restoreRecords =
      comments === null || taken.length === 0
        ? () => undefined
        : takeOff(comments, removedRecordIds);
    setRemoval({
      content,
      recordIds: records.map((record) => record.annotationId),
      removedImageIds: new Set(images.map((atom) => atom.id)),
      removedRecordIds,
      removedQuotes,
      restoreRecords,
      releaseBytes,
      offered: false,
    });
  }

  function undoRemoval(undone: Removal): void {
    if (undone.removedImageIds.size + undone.removedQuotes.size > 0) {
      props.onReplaceContent(contentBeforeRemoval(undone, content));
    }
    undone.restoreRecords();
    setRemoval(null);
  }

  const labelOf = (atom: ComposerImageAtom): ImageAttachmentDisplayLabel =>
    labels.get(atom.id) ??
    fallbackImageAttachmentDisplayLabel({
      id: atom.id,
      fileName: atom.fileName,
    });
  const openViewer = (shownKey: string): void =>
    setViewer({ open: true, shownKey });
  const imageTile = (
    atom: ComposerImageAtom,
    onRemove: () => void,
  ): ReactNode => (
    <ImageAttachmentChip
      key={atom.id}
      atom={atom}
      displayLabel={labelOf(atom)}
      onRemove={locked ? null : onRemove}
      onOpen={() => openViewer(atom.id)}
      fetcher={fetcher}
      sessionObjectUrl={sessionObjectUrl}
    />
  );

  return (
    <Dialog
      open={viewer.open}
      onOpenChange={(open) => setViewer((current) => ({ ...current, open }))}
    >
      <div
        ref={shelfRef}
        data-composer-attachment-strip=""
        className="min-w-0 flex-1 basis-full"
      >
        {listOpen ? (
          <AttachmentList
            title={attachmentsTitle({
              images: atoms.length,
              comments: records.length,
              quotes: quotes.length,
            })}
            locked={locked}
            onRemoveAll={() =>
              removeFromList({
                images: atoms,
                taken: records,
                removedQuotes: new Set(quotes.keys()),
              })
            }
            onDone={() => {
              setRemoval(null);
              setListOpen(false);
              focusDraft(shelfRef);
            }}
            removed={
              removal === null || !undoable
                ? null
                : {
                    label: `Removed ${attachmentsTitle({
                      images: removal.removedImageIds.size,
                      comments: removal.removedRecordIds.size,
                      quotes: removal.removedQuotes.size,
                    })}`,
                    onUndo: () => undoRemoval(removal),
                  }
            }
            images={
              atoms.length === 0
                ? null
                : atoms.map((atom) =>
                    imageTile(atom, () => removeFromList({ images: [atom] })),
                  )
            }
            places={[
              ...listedPlaces(comments, {
                locked,
                listShown,
                onRemove: (record) => removeFromList({ taken: [record] }),
                onOpenPicture: openViewer,
              }),
              ...listedQuotes(quotes, locked, (index) =>
                removeFromList({ removedQuotes: new Set([index]) }),
              ),
            ]}
          />
        ) : (
          <>
            {atoms.length === 0 ? null : <div {...tiles.ruler} />}
            <div className="flex flex-wrap gap-2">
              {atoms
                .slice(0, tiles.shown)
                .map((atom) =>
                  imageTile(atom, () => props.onRemoveImage(atom.id)),
                )}
              {atoms.length > tiles.shown ? (
                <MoreImagesTile
                  count={atoms.length - tiles.shown}
                  onOpen={() => setListOpen(true)}
                />
              ) : null}
              {comments === null ? null : (
                <ShelfComments
                  comments={comments}
                  locked={locked}
                  onOpenList={() => setListOpen(true)}
                  onOpenPicture={openViewer}
                />
              )}
              <ShelfQuotes
                quotes={quotes}
                locked={locked}
                onRemoveOnly={() => removeQuotes(new Set([0]))}
                onOpenList={() => setListOpen(true)}
              />
            </div>
          </>
        )}
      </div>
      <AttachmentReader
        images={atoms.map((atom) => {
          const source = { atom, fetcher, sessionObjectUrl };
          return {
            key: atom.id,
            title: labelOf(atom).title,
            thumbnail: <ComposerImageThumbnail {...source} />,
            picture: <ExpandedComposerImage {...source} />,
          };
        })}
        comments={comments}
        open={viewer.open}
        shownKey={viewer.shownKey}
        onShow={openViewer}
        onClose={() => setViewer((current) => ({ ...current, open: false }))}
        // Closing the viewer hands the caret back to the draft, or the open
        // list its Escape.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const list = shelfRef.current?.querySelector<HTMLElement>(
            "[data-attachment-list]",
          );
          if (list) list.focus({ preventScroll: true });
          else focusDraft(shelfRef);
        }}
      />
    </Dialog>
  );
}

function listedPlaces(
  comments: ComposerComments | null,
  press: {
    readonly locked: boolean;
    readonly listShown: () => AbortSignal;
    readonly onRemove: (record: BrowserAnnotationRecord) => void;
    readonly onOpenPicture: (annotationId: string) => void;
  },
): ComponentProps<typeof AttachmentList>["places"] {
  if (comments === null) return [];
  const opensIn: AttachedCommentTask | null = comments.opensIn && {
    epicId: comments.opensIn.epicId,
    covers: [
      // It stands beside what opens, so it stays.
      { shown: press.listShown, close: (next) => next() },
      ...comments.opensIn.covers,
    ],
  };
  return attachedCommentPlaces(comments.records).map((place) => ({
    key: place.key,
    name: place.name,
    rows: place.records.map((record) => (
      <BrowserAnnotationCard
        key={record.annotationId}
        layout="row"
        record={record}
        onRemove={() => press.onRemove(record)}
        locked={press.locked}
        imageFetcher={comments.imageFetcher}
        sessionObjectUrl={comments.sessionObjectUrl}
        opensIn={opensIn}
        pictureApart={false}
        onOpenPicture={() => press.onOpenPicture(record.annotationId)}
      />
    )),
  }));
}

function listedQuotes(
  quotes: ReadonlyArray<AttachedPrQuote>,
  locked: boolean,
  onRemove: (index: number) => void,
): ComponentProps<typeof AttachmentList>["places"] {
  return attachedPrQuoteGroups(quotes).map((group) => ({
    key: `pull-request:${group.slug}`,
    name: group.slug,
    rows: group.quotes.map(({ index, quote }) => (
      <PrQuoteCard
        key={index}
        quote={quote}
        layout="row"
        onRemove={() => onRemove(index)}
        locked={locked}
      />
    )),
  }));
}

function ShelfQuotes(props: {
  readonly quotes: ReadonlyArray<AttachedPrQuote>;
  readonly locked: boolean;
  readonly onRemoveOnly: () => void;
  readonly onOpenList: () => void;
}): ReactNode {
  const { quotes } = props;
  if (quotes.length === 0) return null;
  return quotes.length === 1 ? (
    <PrQuoteCard
      quote={quotes[0]}
      layout="card"
      onRemove={props.onRemoveOnly}
      locked={props.locked}
    />
  ) : (
    <PrQuoteGroupCard quotes={quotes} action="Edit" onOpen={props.onOpenList} />
  );
}

function ShelfComments(props: {
  readonly locked: boolean;
  readonly comments: ComposerComments;
  readonly onOpenList: () => void;
  readonly onOpenPicture: (annotationId: string) => void;
}): ReactNode {
  const { records, imageFetcher, sessionObjectUrl, opensIn } = props.comments;
  const [first] = records;
  if (records.length === 0) return null;
  return (
    <div data-testid="browser-annotation-cards" className="contents">
      {records.length === 1 ? (
        <BrowserAnnotationCard
          layout="card"
          record={first}
          onRemove={(annotationId) =>
            takeOff(props.comments, new Set([annotationId]))
          }
          locked={props.locked}
          imageFetcher={imageFetcher}
          sessionObjectUrl={sessionObjectUrl}
          opensIn={opensIn}
          pictureApart={false}
          onOpenPicture={() => props.onOpenPicture(first.annotationId)}
        />
      ) : (
        <CommentGroupCard
          records={records}
          imageFetcher={imageFetcher}
          sessionObjectUrl={sessionObjectUrl}
          action={props.comments.listAction}
          onOpen={props.onOpenList}
        />
      )}
    </div>
  );
}

/** A press on a comment that still waits goes with the comment. */
function takeOff(
  comments: ComposerComments,
  annotationIds: ReadonlySet<string>,
): () => void {
  endLookUpsOf(annotationIds);
  return comments.remove(annotationIds);
}

function focusDraft(shelf: RefObject<HTMLElement | null>): void {
  shelf.current
    ?.closest<HTMLElement>("[data-composer-shell]")
    ?.querySelector<HTMLElement>("[data-composer-editor]")
    ?.focus();
}

function attachmentsTitle(counts: {
  readonly images: number;
  readonly comments: number;
  readonly quotes: number;
}): string {
  const parts = [
    counted(counts.images, "image"),
    counted(counts.comments, "comment"),
    counted(counts.quotes, "quote"),
  ].filter((part) => part !== null);
  return parts.length === 0 ? "No attachments" : parts.join(", ");
}

function counted(count: number, noun: string): string | null {
  if (count === 0) return null;
  return `${String(count)} ${noun}${count === 1 ? "" : "s"}`;
}

/** Shared stable no-op for surfaces with no same-session object-URL cache. */
export const NO_SESSION_OBJECT_URL = (): string | null => null;

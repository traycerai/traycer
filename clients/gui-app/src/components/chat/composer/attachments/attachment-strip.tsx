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
import { CommentGroupCard } from "@/components/chat/attachments/comment-group-card";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import type { AttachedCommentTask } from "@/components/chat/composer/open-attached-comment-button";
import { Dialog } from "@/components/ui/dialog";
import { type ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import { attachedCommentPlaces } from "@/lib/composer/attached-comments";
import {
  attachmentRemovalStands,
  contentBeforeRemoval,
  type AttachmentRemoval,
} from "@/lib/composer/attachment-removal";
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
  readonly imageFetcher: ScopedImageBytesFetcher;
  readonly sessionObjectUrl: (hash: string) => string | null;
  readonly opensIn: AttachedCommentTask;
}

export interface AttachmentStripProps {
  content: JsonContent;
  onRemoveImage: (id: string) => void;
  /** Puts back the document an undone removal started from. */
  readonly onRestoreContent: (content: JsonContent) => void;
  /**
   * Byte source for hash-only chips (epic doc for chat, IndexedDB for landing),
   * bundled with the subject its bytes are authorized against - the blob cache
   * keys on both, so a bare function is deliberately not accepted here.
   */
  fetcher: ScopedImageBytesFetcher;
  /** Same-session synchronous object-URL lookup; chat passes a no-op. */
  sessionObjectUrl: (hash: string) => string | null;
  /** `null` for a message box that takes none. */
  readonly comments: ComposerComments | null;
}

interface Removal extends AttachmentRemoval {
  readonly restoreRecords: () => void;
  readonly releaseBytes: () => void;
}

const NO_RECORDS: ReadonlyArray<BrowserAnnotationRecord> = [];

/**
 * What is attached to the message being written, above its text: images, then
 * comments. Several comments share one card, which opens the list where each
 * can be taken off.
 */
export function AttachmentStrip(props: AttachmentStripProps) {
  const { content, comments, fetcher, sessionObjectUrl } = props;
  const records = comments?.records ?? NO_RECORDS;
  const atoms = useMemo(() => collectImageAtoms(content), [content]);
  const labels = useMemo(
    () => buildImageAttachmentDisplayLabels(atoms),
    [atoms],
  );
  const [viewer, setViewer] = useState<AttachmentReaderState>({
    open: false,
    shownKey: null,
  });
  const [listOpen, setListOpen] = useState(false);
  const [removal, setRemoval] = useState<Removal | null>(null);
  const shelfRef = useRef<HTMLDivElement>(null);
  const tiles = useImageTilesInRow(atoms.length);
  // The bytes go once this removal can no longer be undone.
  useEffect(() => removal?.releaseBytes, [removal]);

  const undoable =
    removal !== null &&
    attachmentRemovalStands(
      removal,
      content,
      records.map((record) => record.annotationId),
    );
  if (atoms.length === 0 && records.length === 0 && !(listOpen && undoable)) {
    // A sent or cleared box closes its list: the next attachment starts anew.
    if (listOpen) setListOpen(false);
    return null;
  }

  function removeFromList(
    images: ReadonlyArray<ComposerImageAtom>,
    taken: ReadonlyArray<BrowserAnnotationRecord>,
  ): void {
    const removedRecordIds = new Set(
      taken.map((record) => record.annotationId),
    );
    const releaseBytes = holdRemovedAttachmentBytes(
      [
        ...images.map((atom) => atom.hash),
        ...taken.map((record) => record.imageHash),
      ].filter((hash) => hash !== null),
    );
    for (const atom of images) props.onRemoveImage(atom.id);
    const restoreRecords =
      comments === null || taken.length === 0
        ? () => undefined
        : comments.remove(removedRecordIds);
    setRemoval({
      content,
      recordIds: records.map((record) => record.annotationId),
      removedImageIds: new Set(images.map((atom) => atom.id)),
      removedRecordIds,
      restoreRecords,
      releaseBytes,
    });
  }

  function undoRemoval(undone: Removal): void {
    if (undone.removedImageIds.size > 0) {
      props.onRestoreContent(contentBeforeRemoval(undone, content));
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
      onRemove={onRemove}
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
        className="min-w-0 flex-1"
      >
        {listOpen ? (
          <AttachmentList
            title={attachmentsTitle(atoms.length, records.length)}
            onRemoveAll={() => removeFromList(atoms, records)}
            onDone={() => {
              setRemoval(null);
              setListOpen(false);
              focusDraft(shelfRef);
            }}
            removed={
              removal === null || !undoable
                ? null
                : {
                    label: `Removed ${attachmentsTitle(
                      removal.removedImageIds.size,
                      removal.removedRecordIds.size,
                    )}`,
                    onUndo: () => undoRemoval(removal),
                  }
            }
            images={
              atoms.length === 0
                ? null
                : atoms.map((atom) =>
                    imageTile(atom, () => removeFromList([atom], [])),
                  )
            }
            places={listedPlaces(comments, {
              onRemove: (record) => removeFromList([], [record]),
              onOpenPicture: openViewer,
            })}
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
                  onOpenList={() => setListOpen(true)}
                  onOpenPicture={openViewer}
                />
              )}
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
        shownKey={viewer.shownKey}
        onShow={openViewer}
        // Closing the viewer hands the caret back to the draft.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          focusDraft(shelfRef);
        }}
      />
    </Dialog>
  );
}

function listedPlaces(
  comments: ComposerComments | null,
  press: {
    readonly onRemove: (record: BrowserAnnotationRecord) => void;
    readonly onOpenPicture: (annotationId: string) => void;
  },
): ComponentProps<typeof AttachmentList>["places"] {
  if (comments === null) return [];
  return attachedCommentPlaces(comments.records).map((place) => ({
    key: place.key,
    name: place.name,
    rows: place.records.map((record) => (
      <BrowserAnnotationCard
        key={record.annotationId}
        layout="row"
        record={record}
        onRemove={() => press.onRemove(record)}
        imageFetcher={comments.imageFetcher}
        sessionObjectUrl={comments.sessionObjectUrl}
        opensIn={comments.opensIn}
        onOpenPicture={() => press.onOpenPicture(record.annotationId)}
      />
    )),
  }));
}

function ShelfComments(props: {
  readonly comments: ComposerComments;
  readonly onOpenList: () => void;
  readonly onOpenPicture: (annotationId: string) => void;
}): ReactNode {
  const { records, remove, imageFetcher, sessionObjectUrl, opensIn } =
    props.comments;
  const [first] = records;
  if (records.length === 0) return null;
  return (
    <div data-testid="browser-annotation-cards" className="contents">
      {records.length === 1 ? (
        <BrowserAnnotationCard
          layout="card"
          record={first}
          onRemove={(annotationId) => {
            remove(new Set([annotationId]));
          }}
          imageFetcher={imageFetcher}
          sessionObjectUrl={sessionObjectUrl}
          opensIn={opensIn}
          onOpenPicture={() => props.onOpenPicture(first.annotationId)}
        />
      ) : (
        <CommentGroupCard
          records={records}
          imageFetcher={imageFetcher}
          sessionObjectUrl={sessionObjectUrl}
          action="Edit"
          onOpen={props.onOpenList}
        />
      )}
    </div>
  );
}

function focusDraft(shelf: RefObject<HTMLElement | null>): void {
  shelf.current
    ?.closest<HTMLElement>("[data-composer-shell]")
    ?.querySelector<HTMLElement>("[data-composer-editor]")
    ?.focus();
}

function attachmentsTitle(images: number, comments: number): string {
  const parts = [
    images === 0 ? null : `${images} ${images === 1 ? "image" : "images"}`,
    comments === 0
      ? null
      : `${comments} ${comments === 1 ? "comment" : "comments"}`,
  ].filter((part) => part !== null);
  return parts.length === 0 ? "No attachments" : parts.join(", ");
}

/** Shared stable no-op for surfaces with no same-session object-URL cache. */
export const NO_SESSION_OBJECT_URL = (): string | null => null;

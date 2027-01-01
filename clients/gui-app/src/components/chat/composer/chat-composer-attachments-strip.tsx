import { use } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

import type { ChatMessageEditing } from "@/components/chat/chat-message";
import {
  AttachmentStrip,
  NO_SESSION_OBJECT_URL,
  type ComposerComments,
} from "@/components/chat/composer/attachments/attachment-strip";
import { AppMessageDraftPill } from "@/components/chat/composer/app-message-draft-pill";
import { CourierReplyBar } from "@/components/courier/courier-reply-bar";
import { ReplyQuoteEditCard } from "@/components/courier/courier-reply-edit";
import { QueueEditReplyQuoteContext } from "@/components/courier/use-reply-quote-edit";
import { QueueEditDraftPill } from "@/components/chat/composer/queue-edit-draft-pill";
import { useLandingImageFetcher } from "@/hooks/composer/use-landing-image-fetcher";
import type { ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import { useChatImageFetcher } from "@/lib/attachments/use-chat-image-fetcher";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

interface ChatComposerAttachmentsStripProps {
  readonly content: JsonContent;
  readonly memoryOnly?: boolean;
  /** The chat composer's draft; `null` for a message editor that keeps none. */
  readonly draftAddress: ChatDraftAddress | null;
  /** The tab's host, which a reply the message box holds is keyed by. */
  readonly hostId: string | null;
  readonly editingQueueItemId: string | null;
  readonly onCancelQueueEdit: (() => void) | null;
  /** See `QueueEditDraftPill`'s `note`. */
  readonly queueEditNote: string | null;
  readonly onRemoveImage: (id: string) => void;
  /** See `AttachmentStrip`. */
  readonly locked: boolean;
  /** See `AttachmentStrip`. */
  readonly onReplaceContent: (content: JsonContent) => void;
  /** The edit of a sent message that holds the content; `null` for a draft. */
  readonly edited: Pick<
    ChatMessageEditing,
    "comments" | "currentEpicId" | "onKeepComments"
  > | null;
}

export function ChatComposerAttachmentsStrip(
  props: ChatComposerAttachmentsStripProps,
) {
  // Chat-plane bytes for hash-only chips, scoped by the surrounding tile's
  // `ChatAttachmentScopeContext` - the same chat the composer posts into.
  // A pasted hash can be served by the live host while this draft is pending.
  const fetcher = useChatImageFetcher(props.memoryOnly !== true);
  const annotationImageFetcher = useLandingImageFetcher();
  const draftAddress = props.draftAddress;
  const queueEditReplyQuote = use(QueueEditReplyQuoteContext);
  const browserAnnotations = useComposerDraftStore(
    (state) =>
      (draftAddress === null
        ? null
        : selectComposerDraft(state.drafts, draftAddress)
            ?.browserAnnotations) ?? EMPTY_ANNOTATIONS,
  );
  return (
    <>
      <QueueEditDraftPill
        editingQueueItemId={props.editingQueueItemId}
        onCancel={props.onCancelQueueEdit}
        note={props.queueEditNote}
      />
      {draftAddress === null || props.editingQueueItemId !== null ? null : (
        <CourierReplyBar hostId={props.hostId} chatId={draftAddress.chatId} />
      )}
      {props.editingQueueItemId === null ||
      queueEditReplyQuote === null ? null : (
        <ReplyQuoteEditCard
          quote={queueEditReplyQuote}
          chatId={draftAddress?.chatId ?? null}
        />
      )}
      {draftAddress === null ? null : (
        <AppMessageDraftPill draftAddress={draftAddress} />
      )}
      <AttachmentStrip
        content={props.content}
        locked={props.locked}
        onRemoveImage={props.onRemoveImage}
        fetcher={fetcher}
        sessionObjectUrl={NO_SESSION_OBJECT_URL}
        onReplaceContent={props.onReplaceContent}
        comments={
          draftAddress === null
            ? editedComments(props.edited, fetcher)
            : {
                records: browserAnnotations,
                remove: (ids) =>
                  removeDraftComments(draftAddress, browserAnnotations, ids),
                listAction: "Edit",
                imageFetcher: annotationImageFetcher,
                sessionObjectUrl,
                opensIn: { epicId: draftAddress.epicId, covers: [] },
              }
        }
      />
    </>
  );
}

const EMPTY_ANNOTATIONS: readonly never[] = [];

function editedComments(
  edited: ChatComposerAttachmentsStripProps["edited"],
  imageFetcher: ScopedImageBytesFetcher,
): ComposerComments | null {
  if (edited === null || edited.comments === null) return null;
  const { comments, currentEpicId, onKeepComments } = edited;
  const { kept } = comments;
  return {
    records: kept,
    remove: (ids) => {
      onKeepComments(kept.filter(({ annotationId }) => !ids.has(annotationId)));
      return () => onKeepComments(kept);
    },
    listAction: "View",
    imageFetcher,
    sessionObjectUrl: NO_SESSION_OBJECT_URL,
    opensIn:
      currentEpicId === null ? null : { epicId: currentEpicId, covers: [] },
  };
}

function removeDraftComments(
  address: ChatDraftAddress,
  records: ReadonlyArray<BrowserAnnotationRecord>,
  ids: ReadonlySet<string>,
): () => void {
  const removeEach = (removed: ReadonlyArray<BrowserAnnotationRecord>) => {
    const store = useComposerDraftStore.getState();
    for (const { annotationId } of removed) {
      store.removeBrowserAnnotation(address, annotationId);
    }
  };
  removeEach(records.filter((record) => ids.has(record.annotationId)));
  scheduleLandingImageReconcile();
  return () => {
    // The store puts records back at the end, so all of them go back in order.
    removeEach(records);
    useComposerDraftStore
      .getState()
      .restoreBrowserAnnotations(address, records);
  };
}

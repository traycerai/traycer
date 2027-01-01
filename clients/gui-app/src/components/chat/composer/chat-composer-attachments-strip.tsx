import { use } from "react";
import type { JsonContent } from "@traycer/protocol/common/registry";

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
import { useChatImageFetcher } from "@/lib/attachments/use-chat-image-fetcher";
import type { ScopedImageBytesFetcher } from "@/lib/attachments/image-blob-cache";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import type { BrowserAnnotationRecord } from "@/lib/browser-view/annotation/browser-annotation-record";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

/** The comments an edit of a sent message still holds. */
export interface EditedMessageComments {
  readonly records: ReadonlyArray<BrowserAnnotationRecord>;
  readonly onChange: (records: ReadonlyArray<BrowserAnnotationRecord>) => void;
  readonly epicId: string | null;
}

interface ChatComposerAttachmentsStripProps {
  readonly content: JsonContent;
  readonly memoryOnly?: boolean;
  /** The chat composer's draft; `null` for a message editor that keeps none. */
  readonly draftAddress: ChatDraftAddress | null;
  /** `null` outside an edit of a sent message, or where it keeps none. */
  readonly editedComments: EditedMessageComments | null;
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
  const comments = ((): ComposerComments | null => {
    if (props.editedComments !== null) {
      return sentComments(props.editedComments, fetcher);
    }
    if (draftAddress === null) return null;
    return {
      records: browserAnnotations,
      remove: (ids) =>
        removeDraftComments(draftAddress, browserAnnotations, ids),
      imageFetcher: annotationImageFetcher,
      sessionObjectUrl,
      opensIn: { epicId: draftAddress.epicId, onOpen: null },
    };
  })();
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
        comments={comments}
      />
    </>
  );
}

const EMPTY_ANNOTATIONS: readonly never[] = [];

/** A sent comment's picture is the chat's, and a removal the edit's alone. */
function sentComments(
  { records, onChange, epicId }: EditedMessageComments,
  imageFetcher: ScopedImageBytesFetcher,
): ComposerComments {
  return {
    records,
    remove: (ids) => {
      onChange(records.filter((record) => !ids.has(record.annotationId)));
      return () => onChange(records);
    },
    imageFetcher,
    sessionObjectUrl: NO_SESSION_OBJECT_URL,
    opensIn: epicId === null ? null : { epicId, onOpen: null },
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

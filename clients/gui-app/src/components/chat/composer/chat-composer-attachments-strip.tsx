import type { JsonContent } from "@traycer/protocol/common/registry";

import {
  AttachmentStrip,
  NO_SESSION_OBJECT_URL,
} from "@/components/chat/composer/attachments/attachment-strip";
import { BrowserAnnotationCard } from "@/components/chat/composer/browser-annotation-card";
import { AppMessageDraftPill } from "@/components/chat/composer/app-message-draft-pill";
import { QueueEditDraftPill } from "@/components/chat/composer/queue-edit-draft-pill";
import { useLandingImageFetcher } from "@/hooks/composer/use-landing-image-fetcher";
import { useChatImageFetcher } from "@/lib/attachments/use-chat-image-fetcher";
import { scheduleLandingImageReconcile } from "@/lib/composer/landing-image-gc";
import { sessionObjectUrl } from "@/lib/composer/landing-image-store";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";
import {
  selectComposerDraft,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";

interface ChatComposerAttachmentsStripProps {
  readonly content: JsonContent;
  /** The chat composer's draft; `null` for a message editor that keeps none. */
  readonly draftAddress: ChatDraftAddress | null;
  readonly editingQueueItemId: string | null;
  readonly onCancelQueueEdit: (() => void) | null;
  /** See `QueueEditDraftPill`'s `note`. */
  readonly queueEditNote: string | null;
  readonly onRemoveImage: (id: string) => void;
}

export function ChatComposerAttachmentsStrip(
  props: ChatComposerAttachmentsStripProps,
) {
  // Chat-plane bytes for hash-only chips, scoped by the surrounding tile's
  // `ChatAttachmentScopeContext` - the same chat the composer posts into.
  const fetcher = useChatImageFetcher();
  const annotationImageFetcher = useLandingImageFetcher();
  const draftAddress = props.draftAddress;
  const browserAnnotations = useComposerDraftStore(
    (state) =>
      (draftAddress === null
        ? null
        : selectComposerDraft(state.drafts, draftAddress)
            ?.browserAnnotations) ?? EMPTY_ANNOTATIONS,
  );
  const removeBrowserAnnotation = (annotationId: string) => {
    if (draftAddress === null) return;
    useComposerDraftStore
      .getState()
      .removeBrowserAnnotation(draftAddress, annotationId);
    scheduleLandingImageReconcile();
  };
  return (
    <>
      <QueueEditDraftPill
        editingQueueItemId={props.editingQueueItemId}
        onCancel={props.onCancelQueueEdit}
        note={props.queueEditNote}
      />
      {draftAddress === null ? null : (
        <AppMessageDraftPill draftAddress={draftAddress} />
      )}
      <AttachmentStrip
        content={props.content}
        onRemoveImage={props.onRemoveImage}
        fetcher={fetcher}
        sessionObjectUrl={NO_SESSION_OBJECT_URL}
        leadingAttachments={
          browserAnnotations.length > 0 ? (
            <div data-testid="browser-annotation-cards" className="contents">
              {browserAnnotations.map((record) => (
                <BrowserAnnotationCard
                  key={record.annotationId}
                  record={record}
                  onRemove={removeBrowserAnnotation}
                  imageFetcher={annotationImageFetcher}
                  sessionObjectUrl={sessionObjectUrl}
                />
              ))}
            </div>
          ) : undefined
        }
      />
    </>
  );
}

const EMPTY_ANNOTATIONS: readonly never[] = [];

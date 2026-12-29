import { use, useCallback, useSyncExternalStore } from "react";
import { QueuedMessageStagesContext } from "@/components/chat/queued-message-stages";
import { pendingFileAttachmentIds } from "@/lib/composer/file-attachments";
import {
  readFileAttachmentUploadStatus,
  subscribeFileAttachmentUploads,
} from "@/lib/composer/file-attachment-upload";
import type { ChatBoxSandbox } from "@/lib/sandboxes/chat-sandbox-state";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import type { ChatDraftAddress } from "@/lib/drafts/chat-draft-address";

interface FileSendHoldInput {
  readonly draftAddress: ChatDraftAddress;
  readonly filesHostId: string;
  readonly box: ChatBoxSandbox | null;
  readonly sendRefused: boolean;
  readonly opening: boolean;
  readonly editsWaitingMessage: boolean;
  readonly draftHasPendingFile: boolean;
  /** Something attached is not ready yet, a file on its way included. */
  readonly attachmentPending: boolean;
  /** What besides a file on its way still has to be ready. */
  readonly preparing: ReadonlyArray<boolean>;
}

/** Only a live upload can give Send an action before the file is ready. */
function uploadAction(
  input: FileSendHoldInput,
  streamReconnecting: boolean,
): "start" | "notice" | null {
  if (
    !input.draftHasPendingFile ||
    input.sendRefused ||
    input.preparing.includes(true)
  )
    return null;
  const { box } = input;
  if (box === null)
    return streamReconnecting && !input.opening && !input.editsWaitingMessage
      ? "notice"
      : null;
  return box.kind === "resting" &&
    !box.sandbox.frozen &&
    box.sandbox.hostId === input.filesHostId
    ? "start"
    : null;
}

/**
 * Over a sleeping sandbox Send can start it, including for an open edit.
 * While reconnecting, a press can explain the upload. Neither action lets
 * the message through the submit hook's attachment check.
 */
export function useFileSendHold(input: FileSendHoldInput): {
  readonly startsSandboxOnly: boolean;
  readonly holdsSend: boolean;
  readonly uploadNoticeDue: (() => boolean) | null;
} {
  const { draftAddress, box } = input;
  const { streamReconnecting } = use(QueuedMessageStagesContext);
  const action = uploadAction(input, streamReconnecting);
  const asks = action !== null;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!asks) return () => undefined;
      const stopUploads = subscribeFileAttachmentUploads(listener);
      const stopDrafts = useComposerDraftStore.subscribe(listener);
      return () => {
        stopUploads();
        stopDrafts();
      };
    },
    [asks],
  );
  const everyFileWaits = useCallback(() => {
    if (!asks) return false;
    const ids = pendingFileAttachmentIds(
      readComposerDraftSnapshot(draftAddress).content,
    );
    return (
      ids.length > 0 &&
      ids.every((id) => readFileAttachmentUploadStatus(id) === "uploading")
    );
  }, [asks, draftAddress]);
  const uploading = useSyncExternalStore(subscribe, everyFileWaits);
  const startsForEdit =
    box?.kind === "resting" && input.editsWaitingMessage && !input.sendRefused;
  return {
    startsSandboxOnly: startsForEdit || (action === "start" && uploading),
    holdsSend: input.attachmentPending && !startsForEdit && !uploading,
    uploadNoticeDue: action === "notice" ? everyFileWaits : null,
  };
}

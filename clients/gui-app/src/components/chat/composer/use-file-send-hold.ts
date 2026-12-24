import { useCallback, useSyncExternalStore } from "react";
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

/**
 * What a file on its way does to Send. Over a sleeping sandbox Send only starts
 * it and leaves the message in the box: the files go up once it is awake, and
 * the message goes after them. A file nobody uploads any more never gets there,
 * so it holds Send as elsewhere.
 */
export function useFileSendHold(input: {
  readonly draftAddress: ChatDraftAddress;
  readonly filesHostId: string;
  readonly box: ChatBoxSandbox | null;
  readonly sendRefused: boolean;
  readonly draftHasPendingFile: boolean;
  /** Something attached is not ready yet, a file on its way included. */
  readonly attachmentPending: boolean;
  /** What besides a file on its way still has to be ready. */
  readonly preparing: ReadonlyArray<boolean>;
}): { readonly startsSandboxForFile: boolean; readonly holdsSend: boolean } {
  const { draftAddress, filesHostId, box } = input;
  const asks =
    box?.kind === "resting" &&
    !box.sandbox.frozen &&
    box.sandbox.hostId === filesHostId &&
    input.draftHasPendingFile &&
    !input.sendRefused &&
    !input.preparing.includes(true);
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
  const everyFileWaits = useCallback(
    () =>
      asks &&
      pendingFileAttachmentIds(
        readComposerDraftSnapshot(draftAddress).content,
      ).every((id) => readFileAttachmentUploadStatus(id) === "uploading"),
    [asks, draftAddress],
  );
  const startsSandboxForFile = useSyncExternalStore(subscribe, everyFileWaits);
  return {
    startsSandboxForFile,
    holdsSend: input.attachmentPending && !startsSandboxForFile,
  };
}

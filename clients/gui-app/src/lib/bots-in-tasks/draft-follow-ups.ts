import { requireAccountStorageLock } from "@/lib/persist/account-storage-lock";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  interruptedOpening,
  openSentDraft,
  type InitialChatHandoff,
  refreshInitialHandoff,
  saveSentDraftQueue,
  selectUnsettledFollowUps,
  taskFollowUpBlocks,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import type { ChatDraft } from "@/stores/task-bots/chat-draft-store";
import { holdReturnedMessages, sentBoxText } from "./sent-draft-box";

function bindingsOf(row: InitialChatHandoff) {
  return row.workspaceBindings
    ? { workspaceBindings: row.workspaceBindings }
    : {};
}

/** Prestart can replace the proposed id. An anchored thread can also end
 * up in a chat the host already has. Keep the preview and its queued sends
 * together through both changes, without making a second first send. */
export function bindDraftFollowUps(
  draft: ChatDraft,
  chatId: string,
): Promise<void> {
  return requireAccountStorageLock(() => {
    if (useAuthStore.getState().profile?.userId !== draft.userId) return;
    const request = draft.submission?.request;
    const initial = request?.initialMessage;
    if (!initial) return;
    const preview = useInitialChatHandoffStore
      .getState()
      .sentDrafts.get(draft.id);
    const saved = refreshInitialHandoff(
      { ...draft, sentDraftId: draft.id },
      false,
    );
    if (saved === undefined)
      throw new Error("Couldn't save this draft on this device.");
    const base = preview ?? saved;
    if (!canBindQueue(base, draft)) return;
    const fields = {
      hostId: draft.hostId,
      userId: draft.userId,
      epicId: draft.epicId,
      chatId,
      messageId: initial.messageId,
      clientActionId: initial.clientActionId,
      content: initial.content,
      settings: { ...base.settings, ...request.settings },
      worktreeIntent: base.worktreeIntent,
      createdAt: base.createdAt,
      browserAnnotations: base.browserAnnotations,
      ...bindingsOf(base),
    };
    if (
      saved &&
      saved.hostId === draft.hostId &&
      !saveSentDraftQueue({ ...saved, ...fields })
    )
      throw new Error("Couldn't save this draft on this device.");
    if (preview) openSentDraft({ ...fields, draftId: draft.id });
  });
}

/** A final refusal has no Retry. Fold the queue into the later edit, which
 * the first-send transaction saves alongside the refused first message.
 * Only remove the exact queue after the draft write has succeeded. */
export function returnDraftFollowUps(draft: ChatDraft) {
  return requireAccountStorageLock(() => {
    const row = refreshInitialHandoff(
      { ...draft, sentDraftId: draft.id },
      false,
    );
    if (sentBoxText(draft.id) === null) return null;
    holdReturnedMessages(draft.id, { type: "doc", content: [] });
    if (
      !row ||
      row.messageId !== draft.messageId ||
      row.hostId !== draft.hostId
    )
      return null;
    const items = selectUnsettledFollowUps(
      useInitialChatHandoffStore.getState(),
      row,
    );
    holdReturnedMessages(draft.id, {
      type: "doc",
      content: taskFollowUpBlocks(items),
    });
    return () =>
      requireAccountStorageLock(() => {
        if (refreshInitialHandoff(row, false) === row)
          useInitialChatHandoffStore.getState().consume(row);
      });
  });
}

// Cancellation can win the storage lock before a redirect binds the queue.
function canBindQueue(
  row: InitialChatHandoff | null,
  draft: ChatDraft,
): row is InitialChatHandoff {
  return (
    row !== null &&
    row.hostId === draft.hostId &&
    row.userId === draft.userId &&
    row.epicId === draft.epicId &&
    !interruptedOpening(useInitialChatHandoffStore.getState(), row)
      ?.queueCancelled
  );
}

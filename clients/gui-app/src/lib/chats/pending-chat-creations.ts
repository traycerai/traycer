/**
 * The creation surfaces' door to the open-epic store's pending-creation
 * registry (`stores/epics/open-epic/pending-chat-creations.ts`).
 *
 * Mutation callbacks and commands can pass epicId outside render.
 * Created-here tracking runs even without a live session. Only projection
 * needs an open epic.
 */
import {
  forgetChatCreatedHere,
  noteChatCreatedHere,
  noteForkedChatCreatedHere,
} from "@/lib/bots-in-tasks/created-here";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useAuthStore } from "@/stores/auth/auth-store";
import type { PendingChatCreation } from "@/stores/epics/open-epic/pending-chat-creations";

export type { PendingChatCreation };

/**
 * Show a chat that has just been created, before any record for it exists.
 *
 * Called with the facts of the request that made it, so the row says what was
 * actually asked for - notably `hostId`, which is the host the create was
 * dialled at and NOT whichever host happens to be active.
 */
export function beginPendingChatCreation(
  epicId: string,
  pending: PendingChatCreation,
): void {
  if (pending.fromFork === true) {
    noteForkedChatCreatedHere(pending.chatId);
  } else {
    noteChatCreatedHere(pending.chatId);
  }
  const handle = getOpenEpicRegistry().get(epicId);
  if (handle === null) return;
  const { chats } = handle.store.getState();
  const botChatId = pending.thread?.botChatId;
  const bot =
    botChatId !== undefined && Object.hasOwn(chats.byId, botChatId)
      ? chats.byId[botChatId]
      : undefined;
  // A team host can list an environment's bot as owned by the viewer. That
  // answer applies to the current viewer and the computer serving the bot.
  const viewerUserId = useAuthStore.getState().contextMetadata?.userId ?? null;
  const harnessId =
    pending.harnessId ??
    (viewerUserId !== null &&
    viewerUserId === pending.ownerUserId &&
    bot?.hostId === pending.hostId &&
    bot.ownedByViewer
      ? bot.runSettingsSummary
      : undefined);
  handle.store
    .getState()
    .beginPendingChatCreation(
      harnessId === undefined ? pending : { ...pending, harnessId },
    );
}

/**
 * Take it back down: the create failed, so no record will ever arrive to
 * replace it. Idempotent, and safe for a chat that was never registered.
 */
export function clearPendingChatCreation(epicId: string, chatId: string): void {
  forgetChatCreatedHere(chatId);
  const handle = getOpenEpicRegistry().get(epicId);
  if (handle === null) return;
  handle.store.getState().clearPendingChatCreation(chatId);
}

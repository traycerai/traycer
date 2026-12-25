import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { enqueuePersistChatRunSettings } from "@/lib/chats/chat-run-settings-write-queue";
import { isChatRunInProgress } from "@/stores/chats/chat-session-store";
import type { ChatSession, ComputerClient } from "../../../client";
import { call } from "../../../live/directory/rpc";

/** Writes the chat's settings on its computer. Null when it did not take them. */
export function persistSettings(
  session: ChatSession,
  remote: ComputerClient["remote"],
  settings: ChatRunSettings,
): Promise<ChatRunSettings | null> {
  return remote === null
    ? Promise.resolve(null)
    : enqueuePersistChatRunSettings(
        (params) => call(remote, "epic.updateChatRunSettings", params, null),
        { epicId: session.epicId, chatId: session.chatId, settings },
      );
}

/**
 * A choice made in the field reaches everything that runs on the chat's
 * settings: the next send, the turns nobody typed, the queued messages and,
 * where it can still take it, the running turn.
 */
export function applySettings(
  session: ChatSession,
  remote: ComputerClient["remote"],
  settings: ChatRunSettings,
  editedItem: string | null,
): void {
  const state = session.store.getState();
  const before = state.currentComposerSettings ?? state.chat?.settings ?? null;
  state.setCurrentComposerSettings(settings);
  void persistSettings(session, remote, settings);
  state.restampQueuedItemSettings(settings, editedItem);
  if (before === null || !isChatRunInProgress(state.runStatus)) return;
  if (settings.permissionMode !== before.permissionMode)
    state.updateActivePermissionMode(settings.permissionMode);
  if (
    settings.profileId !== before.profileId &&
    settings.harnessId === before.harnessId
  )
    state.updateActiveProfile(settings.harnessId, settings.profileId ?? null);
}

import { useEffect, useState } from "react";
import type {
  WorktreeBindingEntry,
  WorktreeWorkspaceSummaryV15,
} from "@traycer/protocol/host/worktree-schemas";
import type { TokenUsage } from "@traycer/protocol/persistence/epic/foundation";
import { useAuthStore } from "@/stores/auth/auth-store";
import { clearOnAccountChange } from "@/stores/auth/clear-on-account-change";
import { createChatDurableCache } from "@/stores/chats/chat-durable-cache";

export interface LiveChatFolder {
  readonly entry: WorktreeBindingEntry;
  readonly summary: WorktreeWorkspaceSummaryV15;
  readonly missing: boolean;
}

export interface LiveChatKey {
  readonly epicId: string;
  readonly chatId: string;
  readonly hostId: string;
}

/** What a live chat's row under its message box had last. */
export interface LastLiveChat {
  readonly folders: ReadonlyArray<LiveChatFolder>;
  readonly usage: TokenUsage | null;
}

interface RememberedChat {
  readonly userId: string;
  readonly hostId: string;
  readonly folders: ReadonlyArray<LiveChatFolder> | null;
  readonly usage: TokenUsage | null;
}

const remembered = createChatDurableCache<RememberedChat>(200);

clearOnAccountChange(remembered.clear);

function readRemembered(
  userId: string,
  chat: LiveChatKey,
): RememberedChat | null {
  const last = remembered.get(chat);
  return last?.userId === userId && last.hostId === chat.hostId ? last : null;
}

function remember(
  userId: string,
  chat: LiveChatKey,
  values: Partial<Pick<RememberedChat, "folders" | "usage">>,
): void {
  remembered.set(chat, {
    folders: null,
    usage: null,
    ...readRemembered(userId, chat),
    ...values,
    userId,
    hostId: chat.hostId,
  });
}

/**
 * The account a chat was opened by. An update that arrives after the person
 * changed accounts is still the first account's.
 */
function useOpeningUserId(): string | null {
  return useState(() => useAuthStore.getState().profile?.userId ?? null)[0];
}

/** Keeps a live chat's folders; `null` while the chat has not named them. */
export function useRememberLiveFolders(
  chat: LiveChatKey,
  folders: ReadonlyArray<LiveChatFolder> | null,
): void {
  const { epicId, chatId, hostId } = chat;
  const userId = useOpeningUserId();
  useEffect(() => {
    if (userId === null || folders === null) return;
    remember(userId, { epicId, chatId, hostId }, { folders });
  }, [userId, epicId, chatId, hostId, folders]);
}

/** Keeps a live chat's context use; `null` before a turn has reported any. */
export function useRememberLiveUsage(
  chat: LiveChatKey,
  usage: TokenUsage | null,
): void {
  const { epicId, chatId, hostId } = chat;
  const userId = useOpeningUserId();
  useEffect(() => {
    if (userId === null || usage === null) return;
    remember(userId, { epicId, chatId, hostId }, { usage });
  }, [userId, epicId, chatId, hostId, usage]);
}

/**
 * What this app last had from the chat live on `hostId` for this account since
 * it started, or `null`.
 */
export function readLastLiveChat(
  userId: string,
  chat: LiveChatKey,
): LastLiveChat | null {
  const last = readRemembered(userId, chat);
  return last === null || last.folders === null
    ? null
    : { folders: last.folders, usage: last.usage };
}

export function evictLastLiveChat(
  chat: Pick<LiveChatKey, "epicId" | "chatId">,
): void {
  remembered.deleteChat(chat);
}

export function evictLastLiveChatsForEpic(epicId: string): void {
  remembered.deleteEpic(epicId);
}

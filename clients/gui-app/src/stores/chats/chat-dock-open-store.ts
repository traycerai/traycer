import { create } from "zustand";
import type { ChatDockSection } from "@/lib/chat/chat-dock-sections";

/**
 * Which of a bot or thread chat's two worker lists above its message box is
 * open: the workers working or waiting, or the workers that failed.
 */
export type WorkerList = "working" | "failed";

/**
 * A chat's open worker list, and whether it has had something to list since it
 * was opened. The panel opens a bot's chat with its working list asked for
 * before the workers have arrived, which is not yet shown; a list that has
 * shown workers and has none left is closed, wherever and whenever that is
 * seen, so it never opens again by itself with the next worker.
 */
export interface WorkerListEntry {
  readonly list: WorkerList;
  readonly shown: boolean;
}

/**
 * The one list a chat has open from the chip row above its message box: either
 * one of the five dock sections or one of the two worker lists.
 *
 * Stored as one value per chat so opening any chip closes whichever list was
 * open in a single store update.
 */
export type ChatDockOpenEntry = ChatDockSection | WorkerListEntry;

export function isWorkerListEntry(
  entry: ChatDockOpenEntry | undefined,
): entry is WorkerListEntry {
  return typeof entry === "object" && entry !== null;
}

function isDockSection(
  entry: ChatDockOpenEntry | undefined,
): entry is ChatDockSection {
  return typeof entry === "string";
}

function sameWorkerEntry(
  current: ChatDockOpenEntry | undefined,
  next: WorkerListEntry,
): boolean {
  return (
    isWorkerListEntry(current) &&
    current.list === next.list &&
    current.shown === next.shown
  );
}

/**
 * Key for legacy callers that address a worker list by `chatId` alone without
 * an `epicId`. Uses `null` in the task slot so it can never collide with a
 * scoped `chatDockKey(epicId, chatId)` where `epicId` is always a string.
 */
function unscopedWorkerKey(chatId: string): string {
  return JSON.stringify([null, chatId]);
}

function chatIdFromDockKey(key: string): string | null {
  try {
    const parsed: unknown = JSON.parse(key);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      (typeof parsed[0] === "string" || parsed[0] === null) &&
      typeof parsed[1] === "string"
    ) {
      return parsed[1];
    }
  } catch {
    // Non-JSON keys cannot match a chat id.
  }
  return null;
}

/**
 * Which chip-opened list each chat has open (L-142).
 *
 * Per CHAT rather than per tile, and outside the React tree, because a
 * same-pane chat switch is a full REMOUNT in this app: component state would
 * lose the open panel every time the user looked at a sibling chat and came
 * back, which is not what "I opened Files changed in this conversation" means.
 *
 * Session-lifetime and never written to disk. What a pill is OPENED to is a
 * glance, not a preference - `compact` is the persisted statement about how a
 * chat's dock opens, and having one glance silently redefine it for every chat
 * on this machine is the failure the per-chat reveal exists to avoid.
 *
 * Nothing ever auto-opens: a chat with no entry here has no panel attached.
 *
 * The Message queue's fold lives here too (#2441), for the same reason and one
 * more: the queue panel unmounts whenever the queue drains, so a fold kept in
 * the panel came back open with the next queued message - in a busy chat, all
 * the time. A chat with no entry has its queue OPEN, which is what it always
 * was; only a fold the user made is remembered. It is keyed by the tab's HOST
 * as well as the chat: chat ids are host-minted, so two hosts can each hold a
 * chat with the same id (gui-app AGENTS.md: a chat id is not a host binding).
 *
 * Both are keyed by the chat's task too, for the same reason: two tasks can
 * each hold a chat with the same id.
 */
const MAX_REMEMBERED_CHATS = 64;

interface ChatDockOpenState {
  /** Keyed by `chatDockKey` (or `unscopedWorkerKey` for chatId-only callers). */
  readonly openByChat: ReadonlyMap<string, ChatDockOpenEntry>;
  /** Opens `section`, closing any open dock section or worker list, or closes it if already open. */
  readonly toggleSection: (chatKey: string, section: ChatDockSection) => void;
  /** Closes an open dock section for `chatKey` without disturbing a worker list. */
  readonly closeSection: (chatKey: string) => void;
  /**
   * Opens a worker list for `(epicId, chatId)` (closing any open dock section
   * or other worker list), or clears an open worker list when `entry` is null.
   */
  readonly setWorkerList: (
    chatId: string,
    entry: WorkerListEntry | null,
    epicId: string | null,
  ) => void;
  /**
   * Host, task and chat keys (`queueFoldKey`) whose Message queue the user
   * folded; absent means open.
   */
  readonly queueCollapsedByHostChat: ReadonlyMap<string, boolean>;
  readonly setQueueCollapsed: (
    hostId: string,
    epicId: string,
    chatId: string,
    collapsed: boolean,
  ) => void;
}

/**
 * Insertion-ordered and bounded: a long-lived window can visit thousands of
 * chats, and the oldest entry is the one nobody is looking at.
 */
function withBoundedEntry<T>(
  current: ReadonlyMap<string, T>,
  key: string,
  value: T,
): ReadonlyMap<string, T> {
  const next = new Map(current);
  // Delete first so a re-opened chat moves to the END of the insertion order
  // and cannot be evicted while it is the one on screen.
  next.delete(key);
  next.set(key, value);
  while (next.size > MAX_REMEMBERED_CHATS) {
    const oldest = next.keys().next();
    if (oldest.done === true) break;
    next.delete(oldest.value);
  }
  return next;
}

export const useChatDockOpenStore = create<ChatDockOpenState>((set) => ({
  openByChat: new Map<string, ChatDockOpenEntry>(),
  toggleSection: (chatKey, section) => {
    set((state) => {
      const chatId = chatIdFromDockKey(chatKey);
      const unscopedKey = chatId === null ? null : unscopedWorkerKey(chatId);
      if (state.openByChat.get(chatKey) === section) {
        const next = new Map(state.openByChat);
        next.delete(chatKey);
        if (unscopedKey !== null) next.delete(unscopedKey);
        return { openByChat: next };
      }
      if (unscopedKey !== null && state.openByChat.has(unscopedKey)) {
        const cleaned = new Map(state.openByChat);
        cleaned.delete(unscopedKey);
        return {
          openByChat: withBoundedEntry(cleaned, chatKey, section),
        };
      }
      return {
        openByChat: withBoundedEntry(state.openByChat, chatKey, section),
      };
    });
  },
  closeSection: (chatKey) => {
    set((state) => {
      if (!isDockSection(state.openByChat.get(chatKey))) return state;
      const next = new Map(state.openByChat);
      next.delete(chatKey);
      return { openByChat: next };
    });
  },
  setWorkerList: (chatId, entry, epicId) => {
    set((state) => {
      const unscopedKey = unscopedWorkerKey(chatId);
      if (epicId !== null) {
        const scopedKey = chatDockKey(epicId, chatId);
        if (entry === null) {
          const dropScoped = isWorkerListEntry(state.openByChat.get(scopedKey));
          const dropUnscoped = isWorkerListEntry(
            state.openByChat.get(unscopedKey),
          );
          if (!dropScoped && !dropUnscoped) return state;
          const next = new Map(state.openByChat);
          if (dropScoped) next.delete(scopedKey);
          if (dropUnscoped) next.delete(unscopedKey);
          return { openByChat: next };
        }
        const hasUnscoped = state.openByChat.has(unscopedKey);
        if (
          sameWorkerEntry(state.openByChat.get(scopedKey), entry) &&
          !hasUnscoped
        ) {
          return state;
        }
        if (hasUnscoped) {
          const cleaned = new Map(state.openByChat);
          cleaned.delete(unscopedKey);
          return {
            openByChat: withBoundedEntry(cleaned, scopedKey, entry),
          };
        }
        return {
          openByChat: withBoundedEntry(state.openByChat, scopedKey, entry),
        };
      }
      if (entry === null) {
        const toDelete: string[] = [];
        for (const [key, value] of state.openByChat) {
          if (isWorkerListEntry(value) && chatIdFromDockKey(key) === chatId) {
            toDelete.push(key);
          }
        }
        if (toDelete.length === 0) return state;
        const next = new Map(state.openByChat);
        for (const key of toDelete) next.delete(key);
        return { openByChat: next };
      }
      const otherKeys: string[] = [];
      for (const key of state.openByChat.keys()) {
        if (key !== unscopedKey && chatIdFromDockKey(key) === chatId) {
          otherKeys.push(key);
        }
      }
      if (
        sameWorkerEntry(state.openByChat.get(unscopedKey), entry) &&
        otherKeys.length === 0
      ) {
        return state;
      }
      if (otherKeys.length > 0) {
        const cleaned = new Map(state.openByChat);
        for (const key of otherKeys) cleaned.delete(key);
        return {
          openByChat: withBoundedEntry(cleaned, unscopedKey, entry),
        };
      }
      return {
        openByChat: withBoundedEntry(state.openByChat, unscopedKey, entry),
      };
    });
  },
  queueCollapsedByHostChat: new Map<string, boolean>(),
  setQueueCollapsed: (hostId, epicId, chatId, collapsed) => {
    const key = queueFoldKey(hostId, epicId, chatId);
    set((state) => {
      if (collapsed) {
        return {
          queueCollapsedByHostChat: withBoundedEntry(
            state.queueCollapsedByHostChat,
            key,
            true,
          ),
        };
      }
      // Open is the default, so an opened queue drops its entry rather than
      // holding a slot in the bound.
      if (!state.queueCollapsedByHostChat.has(key)) return state;
      const next = new Map(state.queueCollapsedByHostChat);
      next.delete(key);
      return { queueCollapsedByHostChat: next };
    });
  },
}));

/**
 * One key per (task, chat). A JSON pair rather than a joined string, so no
 * character in either id can make two different pairs collide.
 */
export function chatDockKey(epicId: string, chatId: string): string {
  return JSON.stringify([epicId, chatId]);
}

export function selectWorkerListEntry(
  openByChat: ReadonlyMap<string, ChatDockOpenEntry>,
  chatId: string,
  epicId: string | null,
): WorkerListEntry | null {
  if (epicId !== null) {
    const scoped = openByChat.get(chatDockKey(epicId, chatId));
    if (scoped !== undefined) {
      return isWorkerListEntry(scoped) ? scoped : null;
    }
    const unscoped = openByChat.get(unscopedWorkerKey(chatId));
    return isWorkerListEntry(unscoped) ? unscoped : null;
  }
  const unscoped = openByChat.get(unscopedWorkerKey(chatId));
  if (isWorkerListEntry(unscoped)) return unscoped;
  for (const [key, value] of openByChat) {
    if (isWorkerListEntry(value) && chatIdFromDockKey(key) === chatId) {
      return value;
    }
  }
  return null;
}

export function useChatDockOpenSection(
  chatKey: string,
): ChatDockSection | null {
  return useChatDockOpenStore((state) => {
    const entry = state.openByChat.get(chatKey);
    return isDockSection(entry) ? entry : null;
  });
}

export function useChatDockWorkerListOpen(
  epicId: string,
  chatId: string,
): boolean {
  return useChatDockOpenStore(
    (state) => selectWorkerListEntry(state.openByChat, chatId, epicId) !== null,
  );
}

/** One key per (host, task, chat), on the same no-collision rule. */
export function queueFoldKey(
  hostId: string,
  epicId: string,
  chatId: string,
): string {
  return JSON.stringify([hostId, epicId, chatId]);
}

export function useChatQueueCollapsed(
  hostId: string,
  epicId: string,
  chatId: string,
): boolean {
  const key = queueFoldKey(hostId, epicId, chatId);
  return useChatDockOpenStore(
    (state) => state.queueCollapsedByHostChat.get(key) === true,
  );
}

import { create } from "zustand";
import type { ChatDockPanel } from "@/lib/chat/chat-dock-sections";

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

/** The chat's open requests, listed from the line's "needs you" segment. */
export interface RequestsListEntry {
  readonly requests: true;
}

/**
 * The one list a chat has open from the chip row above its message box: one
 * of the dock panels, one of the two worker lists, or the open
 * requests.
 *
 * Stored as one value per `(epicId, chatId)` so opening any chip closes
 * whichever list was open in a single store update.
 */
export type ChatDockOpenEntry =
  | ChatDockPanel
  | WorkerListEntry
  | RequestsListEntry;

const REQUESTS_LIST: RequestsListEntry = { requests: true };

export function isWorkerListEntry(
  entry: ChatDockOpenEntry | undefined,
): entry is WorkerListEntry {
  return typeof entry === "object" && "list" in entry;
}

function isRequestsListEntry(
  entry: ChatDockOpenEntry | undefined,
): entry is RequestsListEntry {
  return typeof entry === "object" && "requests" in entry;
}

function isDockSection(
  entry: ChatDockOpenEntry | undefined,
): entry is ChatDockPanel {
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
 * One list opens by itself: the Message queue, when this window sends a message
 * that waits in it (`useOpenQueueOnSend`). Otherwise a chat with no entry here
 * has no panel attached.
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
  /** Keyed by `chatDockKey(epicId, chatId)`. */
  readonly openByChat: ReadonlyMap<string, ChatDockOpenEntry>;
  /** Opens `section`, closing any open dock section or worker list, or closes it if already open. */
  readonly toggleSection: (chatKey: string, section: ChatDockPanel) => void;
  /** Opens `section`, closing any other open list; an open one stays open. */
  readonly openSection: (chatKey: string, section: ChatDockPanel) => void;
  /** Closes an open dock section for `chatKey` without disturbing a worker list. */
  readonly closeSection: (chatKey: string) => void;
  /**
   * Opens a worker list for `(epicId, chatId)` (closing any open dock section
   * or other worker list), or clears an open worker list when `entry` is null.
   */
  readonly setWorkerList: (
    epicId: string,
    chatId: string,
    entry: WorkerListEntry | null,
  ) => void;
  /**
   * Opens the open-requests list for `chatKey` (closing any other list), or
   * closes it without disturbing another list.
   */
  readonly setRequestsList: (chatKey: string, open: boolean) => void;
  /** Closes whichever list `chatKey` has open. */
  readonly closeList: (chatKey: string) => void;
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
      if (state.openByChat.get(chatKey) === section) {
        const next = new Map(state.openByChat);
        next.delete(chatKey);
        return { openByChat: next };
      }
      return {
        openByChat: withBoundedEntry(state.openByChat, chatKey, section),
      };
    });
  },
  openSection: (chatKey, section) => {
    set((state) => {
      if (state.openByChat.get(chatKey) === section) return state;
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
  setWorkerList: (epicId, chatId, entry) => {
    const key = chatDockKey(epicId, chatId);
    set((state) => {
      const current = state.openByChat.get(key);
      if (entry === null) {
        if (!isWorkerListEntry(current)) return state;
        const next = new Map(state.openByChat);
        next.delete(key);
        return { openByChat: next };
      }
      if (sameWorkerEntry(current, entry)) return state;
      return {
        openByChat: withBoundedEntry(state.openByChat, key, entry),
      };
    });
  },
  setRequestsList: (chatKey, open) => {
    set((state) => {
      const current = state.openByChat.get(chatKey);
      if (open) {
        if (isRequestsListEntry(current)) return state;
        return {
          openByChat: withBoundedEntry(
            state.openByChat,
            chatKey,
            REQUESTS_LIST,
          ),
        };
      }
      if (!isRequestsListEntry(current)) return state;
      const next = new Map(state.openByChat);
      next.delete(chatKey);
      return { openByChat: next };
    });
  },
  closeList: (chatKey) => {
    set((state) => {
      if (!state.openByChat.has(chatKey)) return state;
      const next = new Map(state.openByChat);
      next.delete(chatKey);
      return { openByChat: next };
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
  epicId: string,
  chatId: string,
): WorkerListEntry | null {
  const entry = openByChat.get(chatDockKey(epicId, chatId));
  return isWorkerListEntry(entry) ? entry : null;
}

export function useChatDockOpenSection(chatKey: string): ChatDockPanel | null {
  return useChatDockOpenStore((state) => {
    const entry = state.openByChat.get(chatKey);
    return isDockSection(entry) ? entry : null;
  });
}

/**
 * Whether the chat's open list is one of the line's own, a worker list or
 * the open requests, rather than a dock section's.
 */
export function useChatDockLineListOpen(
  epicId: string,
  chatId: string,
): boolean {
  return useChatDockOpenStore(
    (state) =>
      typeof state.openByChat.get(chatDockKey(epicId, chatId)) === "object",
  );
}

/** Whether the chat's open requests are the list open above its box. */
export function useChatDockRequestsListOpen(chatKey: string): boolean {
  return useChatDockOpenStore((state) =>
    isRequestsListEntry(state.openByChat.get(chatKey)),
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

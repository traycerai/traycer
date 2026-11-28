import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";

/** What this device knows about one thread chat. */
export interface ThreadReadEntry {
  /** Set only by the person; absent means the default for the thread's owner. */
  readonly following: boolean | undefined;
  /** The newest `updatedAt` of the thread the person has seen; 0 when never seen. */
  readonly lastSeenAt: number;
}

/** The chat fields the selectors read. */
export interface ThreadReadSubject {
  readonly id: string;
  readonly updatedAt: number;
}

export interface ThreadReadState {
  readonly byChatId: Readonly<Record<string, ThreadReadEntry>>;
  /** Never moves `lastSeenAt` backwards. */
  readonly markThreadSeen: (chatId: string, at: number) => void;
  readonly setThreadFollowing: (chatId: string, following: boolean) => void;
}

const THREAD_READ_PERSIST_KEY = persistKey(STORE_KEYS.taskThreadReads);

function entryOf(
  byChatId: Readonly<Record<string, ThreadReadEntry>>,
  chatId: string,
): ThreadReadEntry | null {
  return Object.hasOwn(byChatId, chatId) ? byChatId[chatId] : null;
}

export const useThreadReadStore = create<ThreadReadState>()(
  persist(
    (set) => ({
      byChatId: {},
      markThreadSeen: (chatId, at) => {
        set((state) => {
          const entry = entryOf(state.byChatId, chatId);
          if (entry !== null && entry.lastSeenAt >= at) return state;
          return {
            byChatId: {
              ...state.byChatId,
              [chatId]: {
                following: entry?.following,
                lastSeenAt: at,
              },
            },
          };
        });
      },
      setThreadFollowing: (chatId, following) => {
        set((state) => {
          const entry = entryOf(state.byChatId, chatId);
          if (entry?.following === following) return state;
          return {
            byChatId: {
              ...state.byChatId,
              [chatId]: { following, lastSeenAt: entry?.lastSeenAt ?? 0 },
            },
          };
        });
      },
    }),
    {
      ...basePersistOptions(THREAD_READ_PERSIST_KEY),
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ byChatId: state.byChatId }),
    },
  ),
);

/** Another window's read or follow change reaches this one live. */
installCrossWindowRehydrate(useThreadReadStore, THREAD_READ_PERSIST_KEY);

/** A thread this device never saw is unread. */
export function isThreadUnread(
  state: Pick<ThreadReadState, "byChatId">,
  chat: ThreadReadSubject,
): boolean {
  const entry = entryOf(state.byChatId, chat.id);
  return chat.updatedAt > (entry?.lastSeenAt ?? 0);
}

/** The person follows their own threads until they unfollow; others' only once they follow. */
export function isThreadFollowed(
  state: Pick<ThreadReadState, "byChatId">,
  chat: ThreadReadSubject,
  viewerOwnsIt: boolean,
): boolean {
  return entryOf(state.byChatId, chat.id)?.following ?? viewerOwnsIt;
}

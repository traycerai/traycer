import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useShallow } from "zustand/react/shallow";
import {
  basePersistOptions,
  installCrossWindowRehydrate,
  persistKey,
  STORE_KEYS,
} from "@/lib/persist";
import { useAuthStore } from "@/stores/auth/auth-store";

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

type ThreadReads = Readonly<Record<string, ThreadReadEntry>>;

export interface ThreadReadState {
  /** Every signed-in person's entries on this device, by user id. */
  readonly byViewer: Readonly<Record<string, ThreadReads>>;
  /** The signed-in person, or `null` while nobody is. */
  readonly viewerId: string | null;
  /** The signed-in person's entries, by chat id; empty while nobody is. */
  readonly byChatId: ThreadReads;
  /** Never moves `lastSeenAt` backwards. */
  readonly markThreadSeen: (chatId: string, at: number) => void;
  readonly setThreadFollowing: (chatId: string, following: boolean) => void;
  /**
   * Seen up to now, for each thread the person has no entry for yet: a
   * thread starts read from the moment this device first meets it.
   */
  readonly meetThreads: (threads: ReadonlyArray<ThreadReadSubject>) => void;
}

const THREAD_READ_PERSIST_KEY = persistKey(STORE_KEYS.taskThreadReads);

/** Entries became per person; the earlier entries name nobody and are dropped. */
const THREAD_READ_PERSIST_VERSION = 2;

const NO_READS: ThreadReads = {};

function entryOf(
  byChatId: ThreadReads,
  chatId: string,
): ThreadReadEntry | null {
  return Object.hasOwn(byChatId, chatId) ? byChatId[chatId] : null;
}

function readsOf(
  byViewer: Readonly<Record<string, ThreadReads>>,
  viewerId: string | null,
): ThreadReads {
  if (viewerId === null || !Object.hasOwn(byViewer, viewerId)) return NO_READS;
  return byViewer[viewerId];
}

function currentViewerId(): string | null {
  return useAuthStore.getState().profile?.userId ?? null;
}

/**
 * The viewer's entries with the one for `chatId` replaced by what `next`
 * makes of it; `null` when that changes nothing, and while nobody is signed in.
 */
function withEntry(
  state: ThreadReadState,
  chatId: string,
  next: (entry: ThreadReadEntry | null) => ThreadReadEntry | null,
): Partial<ThreadReadState> | null {
  const viewerId = state.viewerId;
  if (viewerId === null) return null;
  const entry = next(entryOf(state.byChatId, chatId));
  if (entry === null) return null;
  const byChatId = { ...state.byChatId, [chatId]: entry };
  return { byChatId, byViewer: { ...state.byViewer, [viewerId]: byChatId } };
}

/**
 * The viewer's entries with each of `threads` it has none for seen up to its
 * `updatedAt`; `null` when it has one for each, and while nobody is signed in.
 */
function withThreadsMet(
  state: ThreadReadState,
  threads: ReadonlyArray<ThreadReadSubject>,
): Partial<ThreadReadState> | null {
  const viewerId = state.viewerId;
  if (viewerId === null) return null;
  const met = threads.filter(
    (thread) => entryOf(state.byChatId, thread.id) === null,
  );
  if (met.length === 0) return null;
  const byChatId: Record<string, ThreadReadEntry> = { ...state.byChatId };
  for (const thread of met) {
    byChatId[thread.id] = {
      following: undefined,
      lastSeenAt: thread.updatedAt,
    };
  }
  return { byChatId, byViewer: { ...state.byViewer, [viewerId]: byChatId } };
}

/**
 * Set by a rehydrate that kept reads storage does not hold, until this window
 * writes them back.
 */
let storageBehind = false;

/**
 * Storage's entries with this window's newer reads kept: entry by entry the
 * later `lastSeenAt` and storage's `following`, so another window's write
 * never moves a read backwards. Nothing stored (another window signing out
 * clears storage) clears this window's entries too.
 */
function mergedReads(
  current: Readonly<Record<string, ThreadReads>>,
  persisted: unknown,
): Readonly<Record<string, ThreadReads>> {
  const stored = readPersistedByViewer(persisted);
  if (typeof persisted !== "object" || persisted === null) return stored;
  const merged: Record<string, ThreadReads> = { ...stored };
  const viewers: ReadonlyArray<[string, ThreadReads]> = Object.entries(current);
  for (const [viewerId, reads] of viewers) {
    const storedReads = readsOf(stored, viewerId);
    const entries: Record<string, ThreadReadEntry> = { ...storedReads };
    const pairs: ReadonlyArray<[string, ThreadReadEntry]> =
      Object.entries(reads);
    for (const [chatId, entry] of pairs) {
      const storedEntry = entryOf(storedReads, chatId);
      if (storedEntry !== null && storedEntry.lastSeenAt >= entry.lastSeenAt) {
        continue;
      }
      storageBehind = true;
      entries[chatId] = {
        following:
          storedEntry === null ? entry.following : storedEntry.following,
        lastSeenAt: entry.lastSeenAt,
      };
    }
    merged[viewerId] = entries;
  }
  return merged;
}

export const useThreadReadStore = create<ThreadReadState>()(
  persist(
    (set, get) => {
      // `persist` writes the whole map on every `set`, so an action that
      // changes nothing must not call it: the write would put this window's
      // older entries over a newer one another window has just stored.
      const write = (next: Partial<ThreadReadState> | null): void => {
        if (next !== null) set(next);
      };
      return {
        byViewer: {},
        viewerId: currentViewerId(),
        byChatId: NO_READS,
        markThreadSeen: (chatId, at) => {
          write(
            withEntry(get(), chatId, (entry) =>
              entry !== null && entry.lastSeenAt >= at
                ? null
                : { following: entry?.following, lastSeenAt: at },
            ),
          );
        },
        setThreadFollowing: (chatId, following) => {
          write(
            withEntry(get(), chatId, (entry) =>
              entry?.following === following
                ? null
                : { following, lastSeenAt: entry?.lastSeenAt ?? 0 },
            ),
          );
        },
        meetThreads: (threads) => {
          write(withThreadsMet(get(), threads));
        },
      };
    },
    {
      ...basePersistOptions(THREAD_READ_PERSIST_KEY),
      version: THREAD_READ_PERSIST_VERSION,
      storage: createJSONStorage(() => localStorage),
      partialize: (state) => ({ byViewer: state.byViewer }),
      migrate: () => ({ byViewer: {} }),
      merge: (persisted, current) => {
        const byViewer = mergedReads(current.byViewer, persisted);
        return {
          ...current,
          byViewer,
          byChatId: readsOf(byViewer, current.viewerId),
        };
      },
    },
  ),
);

function readPersistedByViewer(
  persisted: unknown,
): Readonly<Record<string, ThreadReads>> {
  if (typeof persisted !== "object" || persisted === null) return {};
  const byViewer: unknown = Reflect.get(persisted, "byViewer");
  if (typeof byViewer !== "object" || byViewer === null) return {};
  const reads: Record<string, ThreadReads> = {};
  const viewers: ReadonlyArray<[string, unknown]> = Object.entries(byViewer);
  for (const [viewerId, entries] of viewers) {
    if (typeof entries === "object" && entries !== null) {
      reads[viewerId] = readEntries(entries);
    }
  }
  return reads;
}

function readEntries(entries: object): ThreadReads {
  const pairs: ReadonlyArray<[string, unknown]> = Object.entries(entries);
  const reads: Record<string, ThreadReadEntry> = {};
  for (const [chatId, entry] of pairs) {
    if (isReadEntry(entry)) reads[chatId] = entry;
  }
  return reads;
}

function isReadEntry(value: unknown): value is ThreadReadEntry {
  if (typeof value !== "object" || value === null) return false;
  const following: unknown = Reflect.get(value, "following");
  const lastSeenAt: unknown = Reflect.get(value, "lastSeenAt");
  return (
    (following === undefined || typeof following === "boolean") &&
    typeof lastSeenAt === "number"
  );
}

/** Another window's read or follow change reaches this one live. */
installCrossWindowRehydrate(useThreadReadStore, THREAD_READ_PERSIST_KEY);

/** Newer reads a rehydrate kept go back to storage, for the other windows and a reload. */
useThreadReadStore.persist.onFinishHydration((state) => {
  if (!storageBehind) return;
  storageBehind = false;
  useThreadReadStore.setState({ byViewer: state.byViewer });
});

useAuthStore.subscribe((next, previous) => {
  const viewerId = next.profile?.userId ?? null;
  if (viewerId === (previous.profile?.userId ?? null)) return;
  useThreadReadStore.setState((state) => ({
    viewerId,
    byChatId: readsOf(state.byViewer, viewerId),
  }));
});

/**
 * The person's entries for `chatIds` alone, so a reader repaints when one of
 * them changes and not when any other thread is seen.
 */
export function useThreadReads(
  chatIds: ReadonlyArray<string>,
): Readonly<Record<string, ThreadReadEntry>> {
  return useThreadReadStore(
    useShallow((state) => {
      const reads: Record<string, ThreadReadEntry> = {};
      for (const chatId of chatIds) {
        const entry = entryOf(state.byChatId, chatId);
        if (entry !== null) reads[chatId] = entry;
      }
      return reads;
    }),
  );
}

/**
 * Whether a thread moved since the person last saw it. A thread this device
 * has not met yet is read: `meetThreads` gives it its starting point.
 */
export function isThreadUnread(
  state: Pick<ThreadReadState, "byChatId">,
  chat: ThreadReadSubject,
): boolean {
  const entry = entryOf(state.byChatId, chat.id);
  return entry !== null && chat.updatedAt > entry.lastSeenAt;
}

/** The person follows their own threads until they unfollow; others' only once they follow. */
export function isThreadFollowed(
  state: Pick<ThreadReadState, "byChatId">,
  chat: ThreadReadSubject,
  viewerOwnsIt: boolean,
): boolean {
  return entryOf(state.byChatId, chat.id)?.following ?? viewerOwnsIt;
}

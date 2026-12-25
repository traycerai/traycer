import { rowSkeletonEntrySchemaV172 } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  buildSkeletonResumeOffer,
  acceptsSkeletonResume,
  type ChatSkeletonResume,
} from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";
import type {
  TranscriptIndex,
  TranscriptWindow,
} from "@/stores/chats/transcript-window";
import {
  clearDurableSkeletons,
  hasDurableSkeletonHint,
  hintedDurableSkeletonKeysForUser,
  loadDurableSkeleton,
  removeDurableSkeleton,
  saveDurableSkeleton,
  skeletonResumeStorageKey,
} from "./skeleton-resume-durable-cache";

/**
 * Complete skeletons from this window, kept so a later `chat.subscribe@1.19`
 * can resume instead of re-downloading them.
 *
 * A warm chat session already resumes on reconnect: it still holds its
 * skeleton, and its offer is built from that. A session the warm pool evicted,
 * or whose epic was parked, holds nothing - so the next open of the same chat
 * used to cost the whole skeleton again, which on a phone switching between a
 * handful of tasks is most opens. This keeps just enough to describe that
 * skeleton to the host: the claim, and the entries it describes.
 *
 * ## Compact, not resident
 *
 * The entries are held as ONE JSON string, not as the entry objects. A string
 * is a single heap cell the garbage collector does not walk, where the same
 * rows as objects are thousands of cells it walks on every cycle - and GC
 * pressure, not byte count, is what a phone pays for. The string is parsed only
 * when a host actually resumes from it. Everything is bounded by
 * {@link SKELETON_RESUME_CACHE_MAX_CHARS} across all chats, oldest out first.
 *
 * ## One per index
 *
 * A chat has an index of every row and, on a host that builds one, an index of
 * the rows Focused lists. Each is saved, bounded and forgotten on its own, so a
 * Focused index too short to describe costs a chat nothing of its other one.
 *
 * The same bounded entry is persisted in an account-partitioned IndexedDB
 * store. It is erased on sign-out and on the explicit persisted-state wipe.
 * A cold load is attempted only when the tiny presence hint names this chat.
 *
 * A stale entry is harmless by construction: the host compares digests, and a
 * skeleton that moved since it was cached simply matches fewer blocks.
 */

/** One index's budget across all chats, in UTF-16 code units of cached JSON. */
export const SKELETON_RESUME_CACHE_MAX_CHARS = 4 * 1024 * 1024;

/** Chats one index is held for at most, whatever their size. */
export const SKELETON_RESUME_CACHE_MAX_CHATS = 8;

export interface SkeletonResumeCacheKey {
  readonly userId: string | null;
  readonly hostId: string;
  readonly epicId: string;
  readonly chatId: string;
}

/** A cached skeleton, as the offer path reads it. */
export interface CachedSkeletonResume {
  readonly claim: ChatSkeletonResume;
  /** The described entries, parsed on demand - see the module doc. */
  readEntries(): readonly RowSkeletonEntry[];
}

type Stored = {
  readonly claim: ChatSkeletonResume;
  readonly entriesJson: string;
};

interface IndexCache {
  readonly index: TranscriptIndex;
  readonly entries: Map<string, Stored>;
  chars: number;
}

const caches: Readonly<Record<TranscriptIndex, IndexCache>> = {
  detailed: { index: "detailed", entries: new Map(), chars: 0 },
  focused: { index: "focused", entries: new Map(), chars: 0 },
};
let resetEpoch = 0;

function drop(cache: IndexCache, cacheKey: string): void {
  const stored = cache.entries.get(cacheKey);
  if (stored === undefined) return;
  cache.chars -= stored.entriesJson.length;
  cache.entries.delete(cacheKey);
}

/** Hold `stored` as the newest entry, then drop the oldest past the bounds. */
function hold(cache: IndexCache, cacheKey: string, stored: Stored): void {
  drop(cache, cacheKey);
  cache.entries.set(cacheKey, stored);
  cache.chars += stored.entriesJson.length;
  // Map iteration is insertion order, and `drop` + `set` above re-inserts, so
  // the first key is always the least recently remembered or read.
  while (
    cache.chars > SKELETON_RESUME_CACHE_MAX_CHARS ||
    cache.entries.size > SKELETON_RESUME_CACHE_MAX_CHATS
  ) {
    const oldest = cache.entries.keys().next().value;
    if (oldest === undefined) break;
    drop(cache, oldest);
  }
}

/**
 * Keep what a closing chat's window could offer, under the index the window
 * counts in. A window with nothing to offer - incomplete, invalidated, or under
 * one block - forgets any older copy of that index instead, since an older
 * skeleton of a chat the client no longer trusts is not worth its budget.
 */
export function rememberSkeletonForResume(
  key: SkeletonResumeCacheKey,
  window: TranscriptWindow,
): void {
  const cache = caches[window.focused === null ? "detailed" : "focused"];
  const cacheKey = skeletonResumeStorageKey(key, cache.index);
  const forget = (): void => {
    drop(cache, cacheKey);
    if (key.userId !== null)
      void removeDurableSkeleton(cacheKey).catch(() => undefined);
  };
  if (!window.skeletonComplete || window.invalidated) {
    forget();
    return;
  }
  const offer = buildSkeletonResumeOffer(window.skeleton, window.rowCount);
  if (offer === null) {
    forget();
    return;
  }
  const old = cache.entries.get(cacheKey);
  if (
    old !== undefined &&
    old.claim.blockDigests.length === offer.claim.blockDigests.length &&
    old.claim.blockDigests.every(
      (digest, index) => digest === offer.claim.blockDigests[index],
    )
  ) {
    return;
  }
  const entriesJson = JSON.stringify(offer.entries);
  // One chat larger than the whole budget is not cached at all, rather than
  // evicting everything else to make room it still would not have.
  if (entriesJson.length > SKELETON_RESUME_CACHE_MAX_CHARS) {
    forget();
    return;
  }
  const stored = { claim: offer.claim, entriesJson };
  hold(cache, cacheKey, stored);
  if (key.userId !== null)
    void saveDurableSkeleton(cacheKey, stored).catch(() => undefined);
}

/** This chat's saved indexes that are on disk and not in memory. */
function durableKeysToLoad(key: SkeletonResumeCacheKey) {
  if (key.userId === null) return [];
  return [caches.detailed, caches.focused]
    .map((cache) => ({
      cache,
      cacheKey: skeletonResumeStorageKey(key, cache.index),
    }))
    .filter(
      ({ cache, cacheKey }) =>
        !cache.entries.has(cacheKey) && hasDurableSkeletonHint(cacheKey),
    );
}

/** A no-hint miss requires no IndexedDB work before subscribing. */
export function shouldLoadDurableSkeletonForResume(
  key: SkeletonResumeCacheKey,
): boolean {
  return durableKeysToLoad(key).length > 0;
}

/** Load into the private cache only. No row is published before host confirmation. */
export async function hydrateSkeletonForResume(
  key: SkeletonResumeCacheKey,
): Promise<void> {
  const epoch = resetEpoch;
  await Promise.all(
    durableKeysToLoad(key).map(async ({ cache, cacheKey }) => {
      const loaded = await loadDurableSkeleton(cacheKey);
      if (
        loaded === null ||
        epoch !== resetEpoch ||
        cache.entries.has(cacheKey) ||
        loaded.entriesJson.length > SKELETON_RESUME_CACHE_MAX_CHARS
      )
        return;
      hold(cache, cacheKey, loaded);
    }),
  );
}

/** Start account-scoped loads before a chat tab opens; never delay the open. */
export function primeDurableSkeletonsForResume(userId: string): void {
  for (const key of hintedDurableSkeletonKeysForUser(userId)) {
    void hydrateSkeletonForResume(key).catch(() => undefined);
  }
}

/**
 * What to offer when asking for `index`, or `null`. Reading refreshes its
 * recency. An ask for the Focused index with none saved offers the index of
 * every row: a host without a Focused index answers with that one.
 */
export function readSkeletonForResume(
  key: SkeletonResumeCacheKey,
  index: TranscriptIndex,
): CachedSkeletonResume | null {
  const own = readIndex(key, caches[index]);
  return own === null && index === "focused"
    ? readIndex(key, caches.detailed)
    : own;
}

function readIndex(
  key: SkeletonResumeCacheKey,
  cache: IndexCache,
): CachedSkeletonResume | null {
  const cacheKey = skeletonResumeStorageKey(key, cache.index);
  const stored = cache.entries.get(cacheKey);
  if (stored === undefined) return null;
  cache.entries.delete(cacheKey);
  cache.entries.set(cacheKey, stored);
  let parsed: readonly RowSkeletonEntry[] | null = null;
  return {
    claim: stored.claim,
    readEntries: () => {
      if (parsed === null) {
        try {
          const raw: unknown = JSON.parse(stored.entriesJson);
          if (!Array.isArray(raw)) throw new Error("Invalid cache entries");
          // The newest entry shape, a superset of every line's: the frozen
          // pre-1.53 entry would strip a cached `personReaction` and make the
          // rebuilt digests differ from the claim the host already matched.
          const entries: RowSkeletonEntry[] = raw.map((entry) =>
            rowSkeletonEntrySchemaV172.parse(entry),
          );
          const rebuilt = buildSkeletonResumeOffer(entries, entries.length);
          if (
            !acceptsSkeletonResume(stored.claim) ||
            rebuilt === null ||
            entries.length !==
              stored.claim.blockDigests.length * stored.claim.blockSize ||
            rebuilt.claim.blockDigests.length !==
              stored.claim.blockDigests.length ||
            rebuilt.claim.blockDigests.some(
              (digest, index) => digest !== stored.claim.blockDigests[index],
            )
          ) {
            throw new Error("Invalid cache claim");
          }
          parsed = entries;
        } catch {
          drop(cache, cacheKey);
          void removeDurableSkeleton(cacheKey).catch(() => undefined);
          // Never include a stored key or row in an Error message: callers may
          // surface it in logs after this boundary.
          throw new Error("Skeleton resume cache entry is invalid.");
        }
      }
      return parsed;
    },
  };
}

function dropMemory(): void {
  for (const cache of [caches.detailed, caches.focused]) {
    cache.entries.clear();
    cache.chars = 0;
  }
}

/** Drop memory immediately, then fence and clear the durable cache. */
export function clearAllSkeletonsForResume(): Promise<void> {
  resetEpoch += 1;
  dropMemory();
  return clearDurableSkeletons().catch(() => undefined);
}

/** Synchronous identity teardown entry point; the disk clear is queued. */
export function forgetAllSkeletonsForResume(): void {
  void clearAllSkeletonsForResume();
}

/** One index's cache size, for tests. */
export function skeletonResumeCacheStatsForTests(index: TranscriptIndex): {
  readonly chats: number;
  readonly chars: number;
} {
  return { chats: caches[index].entries.size, chars: caches[index].chars };
}

/** Simulate a WebView process eviction without touching IndexedDB. */
export function dropMemorySkeletonsForTests(): void {
  dropMemory();
}

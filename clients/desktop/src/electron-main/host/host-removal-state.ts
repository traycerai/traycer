import { app } from "electron";
import { join } from "node:path";
import type { HostRemovalState } from "../../ipc-contracts/host-management-types";
import {
  createJsonFileStore,
  type JsonFileStore,
} from "../app/json-file-store";
import { log } from "../app/logger";

/**
 * Persistent "the user removed Traycer's background components" sentinel.
 *
 * Set by the in-app "Remove Traycer" action (Settings → General → Danger
 * Zone). While set, every auto-provision / respawn `HostController` intent
 * (`convergeReady`, `respawn`, `recoverIfDown`, the launch-time
 * `applyStaged` reconcile) short-circuits, so a removed host is never
 * silently reinstalled when it goes unreachable - which is exactly what the
 * app does today whenever the host goes down. Cleared by an explicit
 * reinstall.
 *
 * Lives under `userData` (a desktop-app-level decision), NOT under
 * `~/.traycer` - removal does not touch the user's data directory.
 */
const DEFAULT_STATE: HostRemovalState = { removedByUser: false };

let store: JsonFileStore<HostRemovalState> | null = null;
let cached: HostRemovalState | null = null;
let loadInFlight: Promise<HostRemovalState> | null = null;
// Each `mark` / `clear` is numbered as it starts; `adoptedMutation` is the
// number of the one whose value the cache holds.
let lastMutation = 0;
let adoptedMutation = 0;
const changeListeners = new Set<() => void>();

export function hostRemovalStatePath(): string {
  return join(app.getPath("userData"), "host-removal-state.json");
}

function getStore(): JsonFileStore<HostRemovalState> {
  if (store === null) {
    store = createJsonFileStore<HostRemovalState>(
      hostRemovalStatePath(),
      DEFAULT_STATE,
      parseRemovalState,
    );
  }
  return store;
}

function parseRemovalState(value: unknown): HostRemovalState {
  if (
    value !== null &&
    typeof value === "object" &&
    (value as { removedByUser?: unknown }).removedByUser === true
  ) {
    return "removalIncomplete" in value && value.removalIncomplete === true
      ? { removedByUser: true, removalIncomplete: true }
      : { removedByUser: true };
  }
  return DEFAULT_STATE;
}

/**
 * Whether the user has removed Traycer's background components on this
 * device. Reads the cached value after the first load; the cache is kept in
 * lockstep with `mark` / `clear` below so a synchronous-feeling read after a
 * mutation always reflects it.
 *
 * The initial load ADOPTS ONCE and never overwrites. A completed `mark` /
 * `clear` installs the authoritative value directly, and a first read's disk
 * load can still be in flight while that happens - its result is then a
 * pre-mutation snapshot. The previous unconditional `cached = await load()`
 * let that stale snapshot overwrite a confirmed mark, after which every
 * gate in the auto-provision paths read removed=false from cache while disk
 * said true - re-enabling exactly the silent host reinstall this sentinel
 * exists to prevent, until the next process restart. Concurrent first reads
 * also share one in-flight load, so the adoption decision happens once.
 * (`JsonFileStore.load` is non-throwing by contract - it falls back - so the
 * in-flight promise cannot stick around rejected.)
 */
export async function isHostRemovedByUser(): Promise<boolean> {
  return (await readHostRemovalState()).removedByUser;
}

export async function readHostRemovalState(): Promise<HostRemovalState> {
  if (cached === null) {
    if (loadInFlight === null) {
      loadInFlight = getStore().load();
    }
    const loaded = await loadInFlight;
    loadInFlight = null;
    if (cached === null) {
      cached = loaded;
    }
  }
  return cached;
}

/** Notify every window when suppression or the pending cleanup changes. */
export function onHostRemovalStateChanged(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

/**
 * Caches `next` for mutation number `mutation`, unless the cache already holds
 * this mutation or a later one; a reset counts as holding every mutation
 * started before it. Both writers queue their save as they start, before any
 * listener runs, so the store writes in start order. A mark caches only after
 * its readback, which can finish after a later clear has written and been
 * cached; caching the mark then would leave the cache true while the disk says
 * false.
 */
function adopt(mutation: number, next: HostRemovalState): void {
  if (mutation <= adoptedMutation) return;
  adoptedMutation = mutation;
  const changed =
    cached?.removedByUser !== next.removedByUser ||
    cached?.removalIncomplete !== next.removalIncomplete;
  cached = next;
  if (!changed) return;
  for (const listener of changeListeners) {
    try {
      listener();
    } catch (err) {
      log.warn("[host-removal] change listener threw", err);
    }
  }
}

/** Mark the device as removed-by-user and persist it. */
export async function markHostRemovedByUser(): Promise<void> {
  await persistRemoval({ removedByUser: true });
}

export async function markRemovalIncomplete(): Promise<void> {
  await persistRemoval({ removedByUser: true, removalIncomplete: true });
}

async function persistRemoval(next: HostRemovalState): Promise<void> {
  lastMutation += 1;
  const mutation = lastMutation;
  const store = getStore();
  await store.save(next);
  await store.flush();
  // `JsonFileStore.save` logs-and-swallows a write failure, so read the
  // sentinel back to confirm it actually reached disk. If it didn't, throw so
  // the uninstall fails loudly *before* the host is removed - removing the host
  // with a sentinel that won't survive a restart is exactly what would let the
  // app silently reinstall the host the user asked to remove. Only adopt the
  // in-memory cache once the write is confirmed, so it never diverges from disk.
  const persisted = await store.load();
  if (
    !persisted.removedByUser ||
    persisted.removalIncomplete !== next.removalIncomplete
  ) {
    throw new Error("Failed to persist host removal state to disk");
  }
  adopt(mutation, next);
  log.info("[host-removal] marked removed by user");
}

/** Clear the sentinel so the next ensure reinstalls the host. */
export async function clearHostRemovedByUser(): Promise<void> {
  lastMutation += 1;
  const mutation = lastMutation;
  const next: HostRemovalState = { removedByUser: false };
  // Queued before the listeners run: one of them may start a mark, whose
  // write must land after this one.
  const saving = getStore().save(next);
  adopt(mutation, next);
  await saving;
  log.info("[host-removal] cleared removed-by-user");
}

/**
 * Test-only: both the in-memory cache and the memoized store handle are
 * module-level and would otherwise leak across test cases that point
 * `app.getPath("userData")` at a fresh temp dir per test (e.g. a
 * `HostController` suite exercising `removeTraycer`/`uninstallHost` against
 * real on-disk state).
 */
export function __resetHostRemovalStateForTest(): void {
  store = null;
  cached = null;
  loadInFlight = null;
  // A mutation a previous case left in flight must not be cached in the next.
  adoptedMutation = lastMutation;
  changeListeners.clear();
}

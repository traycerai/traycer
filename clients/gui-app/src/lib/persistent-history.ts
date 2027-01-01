import {
  createHistory,
  type HistoryLocation,
  type HistoryState,
  type RouterHistory,
} from "@tanstack/react-router";
import { updateTaskAddress } from "@traycer-clients/shared/task-address";
import { appLogger, describeLogError } from "@/lib/logger";
import { clearHistorySearchParams, isHistoryPath } from "@/lib/history-search";
import {
  captureAccountWriteLifetime,
  subscribeAccountPreferences,
} from "@/lib/persist/preference-storage";

/**
 * `ParsedHistoryState` is not exported from `@tanstack/react-router`, so we
 * redeclare it here to type the callbacks passed to `createHistory` (whose
 * `pushState`/`replaceState` arguments are declared as `any` upstream).
 * Mirrors the shape from `@tanstack/history` exactly: the augmentable
 * `HistoryState` interface plus the three `__TSR_*` fields the router
 * stamps onto every entry.
 */
type ParsedHistoryState = HistoryState & {
  readonly key?: string;
  readonly __TSR_key?: string;
  readonly __TSR_index: number;
};

/**
 * A prune that changes the stack updates controller subscribers without
 * notifying the router. Navigate via history methods so the router sees
 * actual moves.
 */
export interface PersistentHistoryController {
  getEntries(): ReadonlyArray<string>;
  /**
   * The stable identity of each entry, positionally parallel to `getEntries`.
   *
   * Use the key for stored state. Pruning, capping or collapsing renumbers
   * indices, and pushing after going back can reuse one for another screen.
   * A null key means the entry is unaddressable.
   */
  getEntryKeys(): ReadonlyArray<string | null>;
  getIndex(): number;
  canGoBack(): boolean; // index > 0 over the live stack
  canGoForward(): boolean; // index < entries.length - 1
  /**
   * Removes every NON-current entry for which `isDead(href)` is true, then
   * collapses any adjacent byte-identical entries the removal left behind (or
   * that were already present) so no two neighbouring entries ever share an
   * href - two adjacent identical hrefs are always a dead back/forward step.
   * Remaps the index to the surviving current entry, re-stamps `__TSR_index`
   * contiguously, persists, and notifies CONTROLLER subscribers only. Returns
   * whether the stack changed, including a collapse-only change.
   *
   * Critically load-free: it never calls `history.notify()` and so never drives
   * `router.load()`. The current entry is never pruned.
   */
  prune(isDead: (href: string) => boolean): boolean;
  subscribe(cb: () => void): () => void;
}

/**
 * Only createPersistentMemoryHistory stamps this brand. It enables in-app
 * navigation for app-owned histories.
 */
export const PERSISTENT_HISTORY_CONTROLLER: unique symbol = Symbol(
  "traycer.persistentHistoryController",
);

/** The branded history returned by `createPersistentMemoryHistory`. */
export type PersistentRouterHistory = RouterHistory & {
  readonly [PERSISTENT_HISTORY_CONTROLLER]: PersistentHistoryController;
};

function isPersistentHistoryController(
  value: unknown,
): value is PersistentHistoryController {
  if (!isRecord(value)) return false;
  return (
    typeof value.getEntries === "function" &&
    typeof value.getEntryKeys === "function" &&
    typeof value.getIndex === "function" &&
    typeof value.canGoBack === "function" &&
    typeof value.canGoForward === "function" &&
    typeof value.prune === "function" &&
    typeof value.subscribe === "function"
  );
}

/**
 * Reads the controller back from the CURRENT router's history via the brand.
 * Returns `null` for unbranded histories, keeping in-app navigation inert
 * there. A runtime type guard avoids an unsafe cast.
 */
export function getHistoryController(
  history: RouterHistory,
): PersistentHistoryController | null {
  if (!(PERSISTENT_HISTORY_CONTROLLER in history)) return null;
  const candidate: unknown = history[PERSISTENT_HISTORY_CONTROLLER];
  return isPersistentHistoryController(candidate) ? candidate : null;
}

/**
 * URL persistence for the Electron renderer.
 *
 * Electron launches can lose the route unless the shell supplies one. Read
 * per-window localStorage synchronously to avoid a flash at boot. Persist in
 * navigation methods because createMemoryHistory().subscribe() can miss
 * changes.
 */

const STORAGE_KEY_PREFIX = "traycer-gui-app:last-route";
const CONSUMED_INITIAL_ROUTE_KEY_PREFIX =
  "traycer-gui-app:consumed-initial-route";
const MAX_ENTRIES = 100;

type LocationState = HistoryLocation["state"];

interface PersistedState {
  /** The stack as seeded: History filters stripped. */
  readonly entries: ReadonlyArray<string>;
  readonly index: number;
  /** The account whose History filters the saved stack holds. */
  readonly account: string | null;
  /** The saved entries as they were, filters and all. */
  readonly saved: ReadonlyArray<string>;
}

function buildStorageKey(windowId: string): string {
  return `${STORAGE_KEY_PREFIX}:${windowId}`;
}

function buildConsumedInitialRouteKey(
  windowId: string | null,
  initialRoute: string,
): string {
  return `${CONSUMED_INITIAL_ROUTE_KEY_PREFIX}:${windowId ?? "unknown"}:${initialRoute}`;
}

/**
 * Loads this window's remembered stack, or `null` when nothing usable is
 * stored (no key, rejected shape, or read failure). Returning `null` - rather
 * than a `{ entries: ["/"], index: 0 }` default - lets the seed logic tell a
 * genuinely empty window apart from one whose current entry happens to be `/`,
 * which matters when merging a shell override into the remembered stack.
 */
function loadPersistedState(windowId: string | null): PersistedState | null {
  if (typeof window === "undefined") return null;
  if (windowId === null) return null;
  const storageKey = buildStorageKey(windowId);
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!isPersistedState(parsed)) {
      appLogger.warn("[history] persisted route state rejected", {
        windowId,
      });
      removePersistedState(storageKey);
      return null;
    }
    const safeIndex = Math.min(
      Math.max(parsed.index, 0),
      parsed.entries.length - 1,
    );
    // Both lists get the update: where they differ, the entry held a History
    // filter that waits for its account (`seedEntryOwnership`).
    const saved = parsed.entries.map(updateTaskAddress);
    return {
      entries: saved.map(sharedHistoryHref),
      index: safeIndex,
      account:
        "account" in parsed && typeof parsed.account === "string"
          ? parsed.account
          : null,
      saved,
    };
  } catch (error) {
    appLogger.warn("[history] persisted route state load failed", {
      windowId,
      error: describeLogError(error),
    });
    removePersistedState(storageKey);
    return null;
  }
}

/**
 * Reads only this window's persisted cursor for legacy desktop migration.
 * It deliberately does not construct history or create tabs; callers use it
 * solely as route proof for the History/Settings singleton import rule.
 */
export function readPersistedCurrentRoute(
  windowId: string | null,
): string | null {
  const persisted = loadPersistedState(windowId);
  if (persisted === null) return null;
  return persisted.entries[persisted.index] ?? null;
}

function removePersistedState(storageKey: string): void {
  try {
    window.localStorage.removeItem(storageKey);
  } catch {
    // Keep route recovery best-effort; the load failure was already logged.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isPersistedState(
  value: unknown,
): value is Pick<PersistedState, "entries" | "index"> {
  if (!isRecord(value)) return false;
  const entries = value.entries;
  if (!Array.isArray(entries)) return false;
  if (entries.length === 0) return false;
  if (!entries.every((e) => typeof e === "string" && e.length > 0)) {
    return false;
  }
  const index = value.index;
  if (typeof index !== "number") return false;
  if (!Number.isInteger(index)) return false;
  return true;
}

// Strip shared or unowned History filters as windows outlive accounts.
function sharedHistoryHref(href: string): string {
  const query = href.indexOf("?");
  if (query < 0 || !isHistoryPath(href.slice(0, query))) return href;
  const url = new URL(href, "https://history.invalid");
  const keep = clearHistorySearchParams(Object.fromEntries(url.searchParams));
  for (const key of [...url.searchParams.keys()])
    if (!Object.hasOwn(keep, key)) url.searchParams.delete(key);
  return url.pathname + url.search + url.hash;
}

function persistState(
  windowId: string | null,
  entries: ReadonlyArray<string>,
  index: number,
  account: string | null,
): void {
  if (typeof window === "undefined") return;
  if (windowId === null) return;
  // Fresh starts and auth redirects land on `/`. Saving it would erase
  // the user's last real route.
  if (entries[index] === "/") return;
  // Nor the signed-out quit surface. It is reached only by the desktop's
  // "Settings…" while signed out; restoring it would open the next launch on
  // that card, which nobody asked for.
  if (entries[index] === "/when-you-quit") return;
  try {
    // Seed and push already cap the stack. Slicing the tail here could drop
    // the current entry while the cursor is deep in back history.
    window.localStorage.setItem(
      buildStorageKey(windowId),
      JSON.stringify(
        account === null
          ? { entries: entries.map(sharedHistoryHref), index }
          : { entries, index, account },
      ),
    );
  } catch (error) {
    appLogger.warn("[history] persisted route state write failed", {
      windowId,
      entryCount: entries.length,
      error: describeLogError(error),
    });
    // localStorage unavailable (private mode, quota, disabled) - fail silent.
  }
}

function clearPersistedState(windowId: string | null): void {
  if (typeof window === "undefined") return;
  if (windowId === null) return;
  try {
    window.localStorage.removeItem(buildStorageKey(windowId));
  } catch (error) {
    appLogger.warn("[history] persisted route state clear failed", {
      windowId,
      error: describeLogError(error),
    });
    // localStorage unavailable (private mode, quota, disabled) - fail silent.
  }
}

function consumeShellOverride(
  initialRoute: string | null,
  windowId: string | null,
): string | null {
  if (initialRoute === null) return null;
  const normalized = normalizeRoute(initialRoute);
  if (windowId === null) return normalized;
  if (typeof window === "undefined") return normalized;
  try {
    const key = buildConsumedInitialRouteKey(windowId, normalized);
    if (window.sessionStorage.getItem(key) === "true") return null;
    window.sessionStorage.setItem(key, "true");
  } catch (error) {
    appLogger.warn("[history] initial route consume marker failed", {
      windowId,
      error: describeLogError(error),
    });
    // sessionStorage unavailable - keep the explicit route so boot still works.
  }
  return normalized;
}

function createRandomKey(): string {
  return (Math.random() + 1).toString(36).substring(7);
}

function makeInitialState(index: number): LocationState {
  const key = createRandomKey();
  return {
    key,
    __TSR_key: key,
    __TSR_index: index,
  };
}

function computePathnameEnd(
  href: string,
  searchIndex: number,
  hashIndex: number,
): number {
  if (hashIndex > 0 && searchIndex > 0) return Math.min(hashIndex, searchIndex);
  if (hashIndex > 0) return hashIndex;
  if (searchIndex > 0) return searchIndex;
  return href.length;
}

function parseHref(href: string, state: LocationState): HistoryLocation {
  const searchIndex = href.indexOf("?");
  const hashIndex = href.indexOf("#");
  const pathnameEnd = computePathnameEnd(href, searchIndex, hashIndex);
  return {
    href,
    pathname: href.substring(0, pathnameEnd),
    hash: hashIndex > -1 ? href.substring(hashIndex) : "",
    search:
      searchIndex > -1
        ? href.slice(searchIndex, hashIndex === -1 ? undefined : hashIndex)
        : "",
    state,
  };
}

function normalizeRoute(route: string | null): string {
  if (route === null) return "/";
  if (!route.startsWith("/")) return "/";
  return route;
}

/**
 * Re-stamp every entry's `__TSR_index` to its array position, so the stack stays
 * contiguous after any structural mutation (push, cap, replace-collapse, prune).
 * Keeps `getLocation`'s `state.__TSR_index` aligned with the cursor for the next
 * real navigation. The single owner of the re-stamp invariant.
 */
function restampIndices(states: LocationState[]): void {
  const restamped: LocationState[] = states.map((entryState, i) => ({
    ...entryState,
    __TSR_index: i,
  }));
  states.splice(0, states.length, ...restamped);
}

/**
 * Bounds the in-memory stack to `MAX_ENTRIES` IN PLACE, keeping a contiguous
 * window that always contains the current entry, and re-stamps `__TSR_index` to
 * match the new array positions. Returns the remapped index.
 *
 * A push places the cursor at the tail. On an oversized restore it may
 * be deep in back history, so anchor the window on the cursor.
 */
function capStackInPlace(
  entries: string[],
  states: LocationState[],
  index: number,
): number {
  if (entries.length <= MAX_ENTRIES) return index;
  const start = Math.max(0, Math.min(entries.length - MAX_ENTRIES, index));
  entries.splice(0, start);
  entries.splice(MAX_ENTRIES);
  states.splice(0, start);
  states.splice(MAX_ENTRIES);
  restampIndices(states);
  return index - start;
}

interface PruneSurvivor {
  readonly href: string;
  readonly state: LocationState;
  readonly wasCurrent: boolean;
}

/**
 * Collapses adjacent byte-identical entries in a `prune`-filtered survivor
 * list. Two adjacent identical hrefs are always a dead back/forward step
 * (`go(-1)`/`go(1)` moves the cursor but not the rendered location), so this
 * runs unconditionally over the whole list - not just over runs the dead-entry
 * filter just made adjacent. When the current entry is part of a collapsed
 * run, the surviving slot inherits the current marker so the cursor keeps
 * pointing at the same href (mirrors the current-preserving collapse in
 * `replaceState`).
 */
function collapseAdjacentDuplicates(
  survivors: ReadonlyArray<PruneSurvivor>,
  effectiveHref: (entry: PruneSurvivor) => string,
): PruneSurvivor[] {
  return survivors.reduce<PruneSurvivor[]>((collapsed, entry) => {
    if (collapsed.length === 0) return [entry];
    const previous = collapsed[collapsed.length - 1];
    if (effectiveHref(previous) !== effectiveHref(entry)) {
      return [...collapsed, entry];
    }
    if (entry.wasCurrent) {
      // The CURRENT entry wins the collapse wholesale - state and key, not
      // only the marker. The prune is load-free, so the router's cached
      // location keeps carrying the current entry's key; a survivor wearing
      // the earlier entry's key would make everything filed against the
      // cached identity (frozen-screen snapshots among it) unreachable, and
      // could resurface whatever was filed under the earlier one instead.
      collapsed[collapsed.length - 1] = entry;
    }
    return collapsed;
  }, []);
}

function stateEntryKey(entryState: LocationState): string | null {
  if (typeof entryState.__TSR_key === "string") {
    return entryState.__TSR_key;
  }
  return typeof entryState.key === "string" ? entryState.key : null;
}

function applyCollapsedInPlace(
  entries: string[],
  states: LocationState[],
  collapsed: ReadonlyArray<PruneSurvivor>,
): number | null {
  if (collapsed.length === entries.length) return null;
  const nextIndex = collapsed.findIndex((entry) => entry.wasCurrent);
  entries.splice(0, entries.length, ...collapsed.map((entry) => entry.href));
  states.splice(0, states.length, ...collapsed.map((entry) => entry.state));
  restampIndices(states);
  return nextIndex;
}

/**
 * Preserve back and forward history on a matching shell route. Treat a new
 * route like a push that drops forward entries. A bare `/` starts fresh.
 */
function computeSeededStack(
  persisted: PersistedState | null,
  shellOverride: string | null,
): { entries: string[]; index: number; persistedCount: number } {
  if (shellOverride === null) {
    if (persisted === null)
      return { entries: ["/"], index: 0, persistedCount: 0 };
    return {
      entries: [...persisted.entries],
      index: persisted.index,
      persistedCount: persisted.entries.length,
    };
  }
  if (shellOverride === "/")
    return { entries: ["/"], index: 0, persistedCount: 0 };
  if (persisted === null)
    return { entries: [shellOverride], index: 0, persistedCount: 0 };
  if (persisted.entries[persisted.index] === shellOverride) {
    return {
      entries: [...persisted.entries],
      index: persisted.index,
      persistedCount: persisted.entries.length,
    };
  }
  return {
    entries: [
      ...persisted.entries.slice(0, persisted.index + 1),
      shellOverride,
    ],
    index: persisted.index + 1,
    persistedCount: persisted.index + 1,
  };
}

function seedEntryOwnership(
  persisted: PersistedState | null,
  persistedCount: number,
  states: ReadonlyArray<LocationState>,
): {
  readonly heldByKey: Map<string, string>;
  readonly ownedKeys: Set<string>;
} {
  const heldByKey = new Map<string, string>();
  const ownedKeys = new Set<string>();
  for (let i = 0; i < persistedCount; i += 1) {
    const key = stateEntryKey(states[i]);
    if (key === null) continue;
    ownedKeys.add(key);
    if (
      persisted !== null &&
      persisted.account !== null &&
      persisted.saved[i] !== persisted.entries[i]
    ) {
      heldByKey.set(key, persisted.saved[i]);
    }
  }
  return { heldByKey, ownedKeys };
}

/**
 * Electron persists per window. A null window id keeps mobile history in
 * memory so a resume keeps the stack but a cold launch cannot navigate
 * back into yesterday's session. Web uses the browser's own history.
 */
export function createPersistentMemoryHistory(
  initialRoute: string | null,
  windowId: string | null,
): PersistentRouterHistory {
  let persisted = loadPersistedState(windowId);
  const shellOverride = consumeShellOverride(initialRoute, windowId);
  if (shellOverride === "/") {
    // A shell override of / requests a clean stack. Clear the old one
    // here because persistState skips the landing page.
    clearPersistedState(windowId);
    persisted = null;
  }

  const seed = computeSeededStack(persisted, shellOverride);
  const entries: string[] = seed.entries;
  const states: LocationState[] = entries.map((_entry, i) =>
    makeInitialState(i),
  );
  const { heldByKey, ownedKeys } = seedEntryOwnership(
    persisted,
    seed.persistedCount,
    states,
  );
  // Bound a legacy/oversized seed before anything reads the stack.
  let index = capStackInPlace(entries, states, seed.index);

  // The account whose History filters the live stack holds. The saved
  // stack's filters wait in `heldByKey` until the window's account is known: a
  // marked stack on disk is not overwritten before then.
  let mark = persisted?.account ?? null;
  let waitingForAccount = heldByKey.size > 0;
  const save = (): void => {
    if (!waitingForAccount) persistState(windowId, entries, index, mark);
  };

  let blockers: Parameters<
    NonNullable<Parameters<typeof createHistory>[0]["setBlockers"]>
  >[0] = [];

  // Controller-only subscriber store. Poked by the navigation callbacks below
  // and by `prune`, so navigability recomputes without ever calling
  // `history.notify()` (which would drive `router.load()`).
  const controllerSubscribers = new Set<() => void>();
  const notifyController = () => {
    controllerSubscribers.forEach((cb) => cb());
  };

  save();

  let resolvedAccount: string | null = null;
  const noteOwnedState = (state: ParsedHistoryState): void => {
    if (resolvedAccount === null) return;
    const key = stateEntryKey(state);
    if (key !== null) ownedKeys.add(key);
  };

  const history = createHistory({
    getLocation: () =>
      parseHref(
        entries[index] ?? "/",
        states[index] ?? makeInitialState(index),
      ),
    getLength: () => entries.length,
    pushState: (path: string, state: ParsedHistoryState) => {
      noteOwnedState(state);
      if (index < entries.length - 1) {
        entries.splice(index + 1);
        states.splice(index + 1);
      }
      // A fallback focus after closing a pane can push the same tab again.
      // Keep the new state without adding an empty back step.
      if (entries[index] === path) {
        states[index] = state;
        restampIndices(states);
        save();
        notifyController();
        return;
      }
      entries.push(path);
      states.push(state);
      index = entries.length - 1;
      // Cap at the point of growth: the cursor is the tail here, so the
      // front-drop can never remove the current entry.
      index = capStackInPlace(entries, states, index);
      // Re-stamp unconditionally: TanStack derives the pushed `__TSR_index` from
      // its CACHED `location`, which a prior load-free `prune` (it never calls
      // `history.notify()`) may have left stale. Re-stamping keeps the stack's
      // `__TSR_index` contiguous regardless of that cache.
      restampIndices(states);
      save();
      notifyController();
    },
    replaceState: (path: string, state: ParsedHistoryState) => {
      noteOwnedState(state);
      entries[index] = path;
      states[index] = state;
      // Closing an overlay can match the previous entry. A cold redirect
      // can match the next. Drop either duplicate to avoid an empty step
      // and keep the replaced state TanStack caches.
      if (index > 0 && entries[index - 1] === path) {
        entries.splice(index - 1, 1);
        states.splice(index - 1, 1);
        index -= 1;
      }
      if (index < entries.length - 1 && entries[index + 1] === path) {
        entries.splice(index + 1, 1);
        states.splice(index + 1, 1);
      }
      // Restamp even without a collapse. A load-free prune can leave the
      // router's cached __TSR_index stale, just as on push.
      restampIndices(states);
      save();
      notifyController();
    },
    back: () => {
      index = Math.max(index - 1, 0);
      save();
      notifyController();
    },
    forward: () => {
      index = Math.min(index + 1, entries.length - 1);
      save();
      notifyController();
    },
    go: (n) => {
      index = Math.min(Math.max(index + n, 0), entries.length - 1);
      save();
      notifyController();
    },
    createHref: (path) => path,
    getBlockers: () => blockers,
    setBlockers: (newBlockers) => {
      blockers = newBlockers;
    },
    destroy: () => {
      stopListening?.();
    },
  });
  // Once per account the window takes: the account that saved the held
  // filters gets them back; an account that follows another's stack gets it
  // without them. Both change the entries in place, so each entry keeps its
  // state and key. A stack nobody owns yet passes to the first account as it is.
  const resolveAccount = (): void => {
    const { accountId } = captureAccountWriteLifetime();
    if (accountId === null || accountId === resolvedAccount) return;
    resolvedAccount = accountId;
    const restored = mark === accountId ? heldByKey : null;
    const strip = mark !== null && mark !== accountId;
    const before = [...entries];
    const beforeIndex = index;
    entries.forEach((href, i) => {
      const key = stateEntryKey(states[i]);
      const saved = key === null ? undefined : restored?.get(key);
      if (saved !== undefined && sharedHistoryHref(saved) === href) {
        entries[i] = saved;
      } else if (strip && (key === null || ownedKeys.has(key))) {
        entries[i] = sharedHistoryHref(href);
      }
    });
    heldByKey.clear();
    waitingForAccount = false;
    const collapsedIndex = applyCollapsedInPlace(
      entries,
      states,
      collapseAdjacentDuplicates(
        entries.map((href, i) => ({
          href,
          state: states[i],
          wasCurrent: i === index,
        })),
        (entry) => entry.href,
      ),
    );
    if (collapsedIndex !== null) index = collapsedIndex;
    mark = accountId;
    ownedKeys.clear();
    for (const entryState of states) {
      const key = stateEntryKey(entryState);
      if (key !== null) ownedKeys.add(key);
    }
    save();
    const stackChanged =
      collapsedIndex !== null ||
      index !== beforeIndex ||
      entries.some((href, i) => href !== before[i]);
    if (stackChanged) {
      notifyController();
      history.notify({ type: "REPLACE" });
    }
  };
  let stopListening: (() => void) | null = null;
  if (windowId !== null) {
    resolveAccount();
    stopListening = subscribeAccountPreferences(resolveAccount);
  }

  const controller: PersistentHistoryController = {
    getEntries: () => [...entries],
    getEntryKeys: () => states.map(stateEntryKey),
    getIndex: () => index,
    canGoBack: () => index > 0,
    canGoForward: () => index < entries.length - 1,
    prune: (isDead) => {
      const survivors = entries
        .map((href, i) => ({ href, state: states[i], wasCurrent: i === index }))
        .filter((entry) => {
          if (entry.wasCurrent) {
            return true;
          }
          return !isDead(entry.href);
        });

      // Until the account resolves, compare held hrefs. Distinct filters
      // can otherwise collapse into a single `/epics` entry.
      const effectivePruneHref = (entry: PruneSurvivor): string => {
        if (heldByKey.size === 0) return entry.href;
        const key = stateEntryKey(entry.state);
        return (key === null ? undefined : heldByKey.get(key)) ?? entry.href;
      };
      const nextIndex = applyCollapsedInPlace(
        entries,
        states,
        collapseAdjacentDuplicates(survivors, effectivePruneHref),
      );
      if (nextIndex === null) return false;
      index = nextIndex;

      save();
      notifyController();
      return true;
    },
    subscribe: (cb) => {
      controllerSubscribers.add(cb);
      return () => {
        controllerSubscribers.delete(cb);
      };
    },
  };

  const branded = Object.assign(history, {
    [PERSISTENT_HISTORY_CONTROLLER]: controller,
  });
  // Make the brand non-enumerable / non-writable / non-configurable: a shallow
  // clone (`{ ...history }`) must NOT copy it (a copy would carry a controller
  // bound to THIS closure's `entries`/`states`, diverging from the clone's own
  // navigation), and it can't be clobbered. `in` (used by `getHistoryController`)
  // still finds non-enumerable keys, so the guard is unaffected.
  Object.defineProperty(branded, PERSISTENT_HISTORY_CONTROLLER, {
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return branded;
}

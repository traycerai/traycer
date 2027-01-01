import type { PersistedTabStripLayout } from "@/stores/tabs/layout";
import type { TabRef } from "@/stores/tabs/types";
import {
  captureHeaderLocation,
  closedHeaderPlacementSchema,
  type ClosedHeaderPlacement,
} from "./header-layout";
import { create } from "zustand";
import {
  createStore,
  get,
  promisifyRequest,
  set,
  del,
  type UseStore,
} from "idb-keyval";
import { z } from "zod";
import { v4 as uuidv4 } from "uuid";
import { closeTabsWhere } from "@/stores/epics/canvas/actions";
import {
  isWindowOnlyTile,
  parseEpicCanvasState,
} from "@/stores/epics/canvas/migrate-canvas";
import type {
  EpicCanvasState,
  EpicCanvasTileRef,
  EpicViewTab,
} from "@/stores/epics/canvas/types";

import { browserTabId } from "@/lib/browser-tab-identity";
import { landingImagePartition } from "@/lib/composer/landing-image-store";
import { isWebApp } from "@/lib/mobile-app";
import { tabRecoveryKey, persistKey } from "@/lib/persist/keys";
import { appLogger, describeLogError } from "@/lib/logger";

const canvasSchema = z.unknown().transform((value, ctx) => {
  const canvas = parseEpicCanvasState(value);
  if (canvas !== null) return canvas;
  ctx.addIssue({ code: "custom", message: "Invalid recovery canvas" });
  return z.NEVER;
});
const tabSchema = z.object({
  tabId: z.string(),
  epicId: z.string(),
  name: z.string(),
  surfaceMode: z
    .discriminatedUnion("kind", [
      z.object({ kind: z.literal("epic") }),
      z.object({ kind: z.literal("phase-migration"), phaseId: z.string() }),
    ])
    .optional(),
});
const headerSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("epic"),
    tab: tabSchema,
    canvas: canvasSchema,
    index: z.number().int().nonnegative(),
    placement: closedHeaderPlacementSchema.optional().catch(undefined),
  }),
  z.object({
    kind: z.literal("draft"),
    draftId: z.string(),
    hostId: z.string().nullable(),
    index: z.number().int().nonnegative(),
    placement: closedHeaderPlacementSchema.optional().catch(undefined),
  }),
]);
// Only task and draft tab closes are recoverable. Journals written before
// inner-tab closes stopped being recorded still hold `kind: "canvas"` entries;
// they fail this schema, so loading drops them and the next write retires them.
const entrySchema = z.object({
  kind: z.literal("header"),
  id: z.string(),
  items: z.array(headerSchema),
  bulk: z.boolean(),
});
export type ClosedHeaderTab =
  | {
      readonly kind: "epic";
      readonly tab: EpicViewTab;
      readonly canvas: EpicCanvasState;
      readonly index: number;
      readonly placement?: ClosedHeaderPlacement;
    }
  | {
      readonly kind: "draft";
      readonly draftId: string;
      readonly hostId: string | null;
      readonly index: number;
      readonly placement?: ClosedHeaderPlacement;
    };
export interface TabRecoveryEntry {
  readonly kind: "header";
  readonly id: string;
  readonly items: readonly ClosedHeaderTab[];
  readonly bulk: boolean;
}
export const MAX_RECOVERY_ACTIONS = 50;
const MAX_RECOVERY_BYTES = 32 * 1024 * 1024;
interface RecoveryHistoryState {
  readonly entries: readonly TabRecoveryEntry[];
  readonly ready: boolean;
}
export const useTabRecoveryHistory = create<RecoveryHistoryState>(() => ({
  entries: [],
  ready: false,
}));
let bucket: string | null = null;
/** The account `bucket` is of. */
let bucketIdentity: string | null = null;
let generation = 0;
let suppressed = 0;
let batch: {
  readonly items: ClosedHeaderTab[];
  readonly layout: PersistedTabStripLayout;
} | null = null;
let writes: Promise<void> = Promise.resolve();
// Account switches preserve queued writes; a database wipe cancels them.
let resetEpoch = 0;
const pendingEpicPrunes = new Set<string>();
const pendingDraftPrunes = new Set<string>();
// Guarded sends may prune only the unread journal, never later local closes.
const pendingRestoredDraftPrunes = new Set<string>();
let pendingTilePrunes: Array<
  (tile: EpicCanvasTileRef, epicId: string) => boolean
> = [];

interface PendingHistoryWork {
  readonly entries: readonly TabRecoveryEntry[];
  readonly epicPrunes: readonly string[];
  readonly draftPrunes: readonly string[];
  readonly restoredDraftPrunes: readonly string[];
  readonly tilePrunes: typeof pendingTilePrunes;
}
const suspendedHistoryWork = new Map<string, PendingHistoryWork>();
const EMPTY_PENDING_HISTORY_WORK: PendingHistoryWork = {
  entries: [],
  epicPrunes: [],
  draftPrunes: [],
  restoredDraftPrunes: [],
  tilePrunes: [],
};

function applyPendingHistoryWork(
  pending: PendingHistoryWork,
  ready: boolean,
): void {
  pendingEpicPrunes.clear();
  pendingDraftPrunes.clear();
  pendingRestoredDraftPrunes.clear();
  for (const id of pending.epicPrunes) pendingEpicPrunes.add(id);
  for (const id of pending.draftPrunes) pendingDraftPrunes.add(id);
  for (const id of pending.restoredDraftPrunes)
    pendingRestoredDraftPrunes.add(id);
  pendingTilePrunes = [...pending.tilePrunes];
  useTabRecoveryHistory.setState({ entries: pending.entries, ready });
}

function activateRecoveryBucket(
  previous: string | null,
  next: string | null,
): void {
  if (previous === next && next !== null) return;
  if (
    previous !== null &&
    next !== null &&
    !useTabRecoveryHistory.getState().ready
  ) {
    suspendedHistoryWork.set(previous, {
      entries: useTabRecoveryHistory.getState().entries,
      epicPrunes: [...pendingEpicPrunes],
      draftPrunes: [...pendingDraftPrunes],
      restoredDraftPrunes: [...pendingRestoredDraftPrunes],
      tilePrunes: [...pendingTilePrunes],
    });
  }
  if (next === null && previous !== null) suspendedHistoryWork.delete(previous);
  const pending = next === null ? undefined : suspendedHistoryWork.get(next);
  if (next !== null) suspendedHistoryWork.delete(next);
  applyPendingHistoryWork(pending ?? EMPTY_PENDING_HISTORY_WORK, next === null);
}

let recoveryDatabase: UseStore | null = null;
function database(): UseStore {
  if (recoveryDatabase !== null) return recoveryDatabase;
  const connection = createStore(persistKey("tab-recovery"), "history");
  const store: UseStore = (mode, callback) =>
    connection(mode, (objectStore) => {
      const db = objectStore.transaction.db;
      db.onversionchange = () => {
        db.close();
        if (recoveryDatabase !== store) return;
        recoveryDatabase = null;
        // A peer is deleting the shared database. Keep this window's account
        // binding, but forget its journal and cancel pre-wipe async work.
        invalidateRecoveryHistory();
      };
      return callback(objectStore);
    });
  recoveryDatabase = store;
  return recoveryDatabase;
}
function meaningfulEntry(entry: TabRecoveryEntry): TabRecoveryEntry[] {
  return entry.items.length === 0 ? [] : [entry];
}

const entryBytes = new WeakMap<TabRecoveryEntry, number>();
function measuredEntryBytes(entry: TabRecoveryEntry): number {
  const cached = entryBytes.get(entry);
  if (cached !== undefined) return cached;
  const bytes = JSON.stringify(entry).length * 2;
  entryBytes.set(entry, bytes);
  return bytes;
}

function bounded(
  entries: readonly TabRecoveryEntry[],
): readonly TabRecoveryEntry[] {
  let bytes = 0;
  const kept: TabRecoveryEntry[] = [];
  for (const entry of entries
    .flatMap(meaningfulEntry)
    .slice(-MAX_RECOVERY_ACTIONS)
    .toReversed()) {
    bytes += measuredEntryBytes(entry);
    if (bytes > MAX_RECOVERY_BYTES && kept.length > 0) break;
    kept.push(entry);
  }
  return kept.reverse();
}
function queueHistorySnapshot(
  key: string,
  entries: readonly TabRecoveryEntry[],
): void {
  const epoch = resetEpoch;
  writes = writes
    .then(() =>
      epoch === resetEpoch
        ? set(key, { version: 2, entries }, database())
        : undefined,
    )
    .catch((error: unknown) => {
      appLogger.warn("[tab-recovery] history persistence failed", {
        error: describeLogError(error),
      });
    });
}
function replaceEntries(entries: readonly TabRecoveryEntry[]): void {
  const next = bounded(entries);
  const key = bucket;
  if (key !== null && useTabRecoveryHistory.getState().ready)
    queueHistorySnapshot(key, next);
  useTabRecoveryHistory.setState({ entries: next });
}
function applyExistingPendingPrunes(
  entries: readonly TabRecoveryEntry[],
  epicPrunes: ReadonlySet<string>,
  draftPrunes: ReadonlySet<string>,
  tilePrunes: readonly ((tile: EpicCanvasTileRef, epicId: string) => boolean)[],
): readonly TabRecoveryEntry[] {
  return entries.flatMap<TabRecoveryEntry>((entry) => {
    const items = entry.items.flatMap<ClosedHeaderTab>((item) => {
      if (item.kind === "draft")
        return draftPrunes.has(item.draftId) ? [] : [item];
      if (epicPrunes.has(item.tab.epicId)) return [];
      let current = item;
      for (const predicate of tilePrunes) {
        const canvas = current.canvas;
        if (
          !Object.values(canvas.tilesByInstanceId).some(
            (tile) => tile !== undefined && predicate(tile, current.tab.epicId),
          )
        )
          continue;
        const tilesByInstanceId = Object.fromEntries(
          Object.entries(canvas.tilesByInstanceId).filter(
            ([, tile]) =>
              tile !== undefined && !predicate(tile, current.tab.epicId),
          ),
        );
        const cleaned =
          parseEpicCanvasState({ ...canvas, tilesByInstanceId }) ?? canvas;
        if (cleaned !== canvas) current = { ...current, canvas: cleaned };
      }
      return [current];
    });
    if (items.length === 0) return [];
    return [
      items.length === entry.items.length &&
      items.every((item, index) => item === entry.items[index])
        ? entry
        : { ...entry, items },
    ];
  });
}

const HISTORY_READ_RETRY_DELAYS = [100, 300] as const;
async function readRecoveryJournal(
  key: string,
  token: number,
): Promise<unknown> {
  for (let attempt = 0; ; attempt += 1) {
    if (token !== generation) return undefined;
    try {
      // Account switches may return to a bucket whose last write is queued.
      await writes;
      if (token !== generation) return undefined;
      return await get(key, database());
    } catch (error) {
      if (token !== generation) return undefined;
      const delay = HISTORY_READ_RETRY_DELAYS.at(attempt);
      if (delay === undefined) throw error;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
}

/** A version-2 journal's readable entries; anything else restores none. */
function parseRecoveryJournal(raw: unknown): TabRecoveryEntry[] {
  const envelope = z
    .object({
      version: z.literal(2),
      entries: z.array(z.unknown()),
    })
    .safeParse(raw);
  if (!envelope.success) return [];
  return envelope.data.entries.flatMap((value) => {
    const parsed = entrySchema.safeParse(value);
    return parsed.success ? [parsed.data] : [];
  });
}

function sameSet(
  left: ReadonlySet<string>,
  right: ReadonlySet<string>,
): boolean {
  return left.size === right.size && [...left].every((id) => right.has(id));
}

/** No prune was queued or applied since these copies were taken. */
function pendingPrunesUnchanged(
  epicPrunes: ReadonlySet<string>,
  draftPrunes: ReadonlySet<string>,
  restoredPrunes: ReadonlySet<string>,
  tilePrunes: readonly ((tile: EpicCanvasTileRef, epicId: string) => boolean)[],
): boolean {
  return (
    sameSet(epicPrunes, pendingEpicPrunes) &&
    sameSet(draftPrunes, pendingDraftPrunes) &&
    sameSet(restoredPrunes, pendingRestoredDraftPrunes) &&
    tilePrunes.length === pendingTilePrunes.length &&
    tilePrunes.every(
      (predicate, index) => predicate === pendingTilePrunes[index],
    )
  );
}

/**
 * The window this history belongs to: a browser tab of the website, as a
 * window is on desktop. Draft pictures stay in one partition for all browser
 * tabs, so this is not `landingImagePartition`.
 */
export function tabRecoveryWindowId(): string {
  return isWebApp() ? browserTabId() : landingImagePartition();
}

/**
 * Files this window's history under its new id. What is in memory goes along;
 * the journal under the old id stays with the duplicated tab that has that id.
 */
export function moveTabRecoveryHistory(): void {
  if (bucket === null || bucketIdentity === null) return;
  const next = tabRecoveryKey(bucketIdentity, tabRecoveryWindowId());
  if (next === bucket) return;
  bucket = next;
  generation += 1;
  const { entries } = useTabRecoveryHistory.getState();
  applyPendingHistoryWork({ ...EMPTY_PENDING_HISTORY_WORK, entries }, true);
  queueHistorySnapshot(next, entries);
}

/** Deletes the saved histories of one window of `identity`, or of all of them. */
export function deleteTabRecoveryHistories(
  identity: string,
  windowId: string | null,
): Promise<void> {
  const key = tabRecoveryKey(identity, windowId ?? "");
  const epoch = resetEpoch;
  const deletion = writes.then(() =>
    epoch === resetEpoch
      ? database()("readwrite", (store) => {
          store.delete(
            windowId === null ? IDBKeyRange.bound(key, `${key}\uffff`) : key,
          );
          return promisifyRequest(store.transaction);
        })
      : undefined,
  );
  writes = deletion.catch(() => undefined);
  return deletion;
}

export async function configureTabRecoveryHistory(
  identity: string | null,
): Promise<void> {
  const next =
    identity === null ? null : tabRecoveryKey(identity, tabRecoveryWindowId());
  if (bucket === next && useTabRecoveryHistory.getState().ready) return;
  const previous = bucket;
  bucket = next;
  bucketIdentity = identity;
  const token = ++generation;
  // Queue sign-out deletion before publication can synchronously re-admit.
  if (next === null && previous !== null) {
    const epoch = resetEpoch;
    writes = writes
      .then(() =>
        epoch === resetEpoch ? del(previous, database()) : undefined,
      )
      .catch(() => undefined);
  }
  // Pending work belongs to the bucket where it was captured, even if its
  // read is still in flight or storage is unavailable when accounts switch.
  activateRecoveryBucket(previous, next);
  if (next === null) return;
  let restored: TabRecoveryEntry[] = [];
  try {
    restored = parseRecoveryJournal(await readRecoveryJournal(next, token));
  } catch (error) {
    appLogger.warn("[tab-recovery] history restore failed", {
      error: describeLogError(error),
    });
    // Remain unhydrated: neither this call nor subsequent closes may replace
    // an unread journal. Reconfiguration can retry and merge pending changes.
    return;
  }
  if (token !== generation) return;
  const before = useTabRecoveryHistory.getState();
  const restoredPrunes = new Set(pendingRestoredDraftPrunes);
  const epicPrunes = new Set(pendingEpicPrunes);
  const draftPrunes = new Set(pendingDraftPrunes);
  const tilePrunes = [...pendingTilePrunes];
  let entries: readonly TabRecoveryEntry[];
  try {
    const admittedRestored = restored.flatMap<TabRecoveryEntry>((entry) => {
      const items = entry.items.filter(
        (item) => item.kind !== "draft" || !restoredPrunes.has(item.draftId),
      );
      if (items.length === entry.items.length) return [entry];
      return items.length === 0 ? [] : [{ ...entry, items }];
    });
    const merged = bounded([...admittedRestored, ...before.entries]);
    entries = bounded(
      applyExistingPendingPrunes(merged, epicPrunes, draftPrunes, tilePrunes),
    );
  } catch (error) {
    appLogger.warn("[tab-recovery] history restore failed", {
      error: describeLogError(error),
    });
    return;
  }
  const live = useTabRecoveryHistory.getState();
  if (
    token !== generation ||
    bucket !== next ||
    live.entries !== before.entries ||
    live.ready !== before.ready ||
    !pendingPrunesUnchanged(epicPrunes, draftPrunes, restoredPrunes, tilePrunes)
  )
    return;
  // Queue one accepted snapshot before listeners can switch the active bucket.
  queueHistorySnapshot(next, entries);
  pendingEpicPrunes.clear();
  pendingDraftPrunes.clear();
  pendingRestoredDraftPrunes.clear();
  pendingTilePrunes = [];
  useTabRecoveryHistory.setState({ entries, ready: true });
}
export function withoutTabRecovery<T>(run: () => T): T {
  suppressed += 1;
  try {
    return run();
  } finally {
    suppressed -= 1;
  }
}
export function batchHeaderTabRecovery(
  run: () => void,
  layout: PersistedTabStripLayout,
): void {
  if (batch !== null) {
    run();
    return;
  }
  batch = { items: [], layout };
  try {
    run();
  } finally {
    const { items } = batch;
    batch = null;
    if (items.length > 0)
      append({ kind: "header", id: uuidv4(), items, bulk: true });
  }
}
function append(entry: TabRecoveryEntry): void {
  if (suppressed > 0) return;
  const kept = meaningfulEntry(entry);
  if (kept.length === 0) return;
  replaceEntries([...useTabRecoveryHistory.getState().entries, ...kept]);
}
/** The strip ref a closed header tab comes back as. */
export function closedHeaderRef(item: ClosedHeaderTab): TabRef {
  return item.kind === "epic"
    ? { kind: "epic", id: item.tab.tabId }
    : { kind: "draft", id: item.draftId };
}
export function recordClosedHeaderTab(closed: ClosedHeaderTab): void {
  if (suppressed > 0) return;
  const item: ClosedHeaderTab =
    closed.kind === "epic"
      ? { ...closed, canvas: closeTabsWhere(closed.canvas, isWindowOnlyTile) }
      : closed;
  if (batch !== null) {
    batch.items.push({
      ...item,
      ...captureHeaderLocation(batch.layout, closedHeaderRef(item), item.index),
    });
  } else append({ kind: "header", id: uuidv4(), items: [item], bulk: false });
}

export function removeRecoveryEntry(id: string): void {
  replaceEntries(
    useTabRecoveryHistory.getState().entries.filter((entry) => entry.id !== id),
  );
}
export function pruneRecoveryEpics(epicIds: readonly string[]): void {
  const ids = new Set(epicIds);
  if (!useTabRecoveryHistory.getState().ready)
    epicIds.forEach((id) => pendingEpicPrunes.add(id));
  if (
    !recoveryEpicIds(useTabRecoveryHistory.getState().entries).some((id) =>
      ids.has(id),
    )
  )
    return;
  replaceEntries(
    useTabRecoveryHistory
      .getState()
      .entries.flatMap<TabRecoveryEntry>((entry) => {
        const items = entry.items.filter(
          (item) => item.kind !== "epic" || !ids.has(item.tab.epicId),
        );
        if (items.length === entry.items.length) return [entry];
        return items.length === 0 ? [] : [{ ...entry, items }];
      }),
  );
}
export function pruneRecoveryTiles(
  isDeleted: (tile: EpicCanvasTileRef, epicId: string) => boolean,
): void {
  if (!useTabRecoveryHistory.getState().ready)
    pendingTilePrunes.push(isDeleted);
  const affected = useTabRecoveryHistory
    .getState()
    .entries.some((entry) =>
      entry.items.some(
        (item) =>
          item.kind === "epic" &&
          Object.values(item.canvas.tilesByInstanceId).some(
            (tile) => tile !== undefined && isDeleted(tile, item.tab.epicId),
          ),
      ),
    );
  if (!affected) return;
  const clean = (canvas: EpicCanvasState, epicId: string): EpicCanvasState => {
    if (
      !Object.values(canvas.tilesByInstanceId).some(
        (tile) => tile !== undefined && isDeleted(tile, epicId),
      )
    )
      return canvas;
    const tilesByInstanceId = Object.fromEntries(
      Object.entries(canvas.tilesByInstanceId).filter(
        ([, tile]) => tile !== undefined && !isDeleted(tile, epicId),
      ),
    );
    return parseEpicCanvasState({ ...canvas, tilesByInstanceId }) ?? canvas;
  };
  replaceEntries(
    useTabRecoveryHistory.getState().entries.map<TabRecoveryEntry>((entry) => {
      const items = entry.items.map((item) => {
        if (item.kind === "draft") return item;
        const canvas = clean(item.canvas, item.tab.epicId);
        return canvas === item.canvas ? item : { ...item, canvas };
      });
      return items.every((item, index) => item === entry.items[index])
        ? entry
        : { ...entry, items };
    }),
  );
}
export interface GuardedRecoveryDraftPrune {
  readonly draftId: string;
  readonly windowId: string;
  readonly targetBucket: string;
  readonly activeBucket: string | null;
  readonly generation: number;
  readonly unread: boolean;
  readonly items: ReadonlyMap<string, ReadonlySet<ClosedHeaderTab>>;
}

/** Capture the exact local recovery items before the guarded source is consumed. */
export function captureGuardedRecoveryDraftPrune(
  accountId: string,
  windowId: string,
  draftId: string,
): GuardedRecoveryDraftPrune | null {
  if (
    accountId.trim().length === 0 ||
    windowId.trim().length === 0 ||
    draftId.trim().length === 0 ||
    tabRecoveryWindowId() !== windowId
  )
    return null;
  const targetBucket = tabRecoveryKey(accountId, windowId);
  const active = bucket === targetBucket;
  const pending = active ? null : suspendedHistoryWork.get(targetBucket);
  const state = useTabRecoveryHistory.getState();
  const entries = active ? state.entries : (pending?.entries ?? []);
  const items = new Map<string, Set<ClosedHeaderTab>>();
  for (const entry of entries) {
    for (const item of entry.items) {
      if (item.kind !== "draft" || item.draftId !== draftId) continue;
      const held = items.get(entry.id) ?? new Set<ClosedHeaderTab>();
      held.add(item);
      items.set(entry.id, held);
    }
  }
  return {
    draftId,
    windowId,
    targetBucket,
    activeBucket: bucket,
    generation,
    unread: active ? !state.ready : true,
    items,
  };
}

function withoutCapturedRecoveryItems(
  entries: readonly TabRecoveryEntry[],
  captured: ReadonlyMap<string, ReadonlySet<ClosedHeaderTab>>,
): readonly TabRecoveryEntry[] {
  return entries.flatMap<TabRecoveryEntry>((entry) => {
    const held = captured.get(entry.id);
    if (held === undefined) return [entry];
    const items = entry.items.filter((item) => !held.has(item));
    if (items.length === entry.items.length) return [entry];
    return items.length === 0 ? [] : [{ ...entry, items }];
  });
}

/** Apply only the captured items and, if unread, the prior journal on restore. */
export function pruneGuardedRecoveryDraft(
  capture: GuardedRecoveryDraftPrune,
): boolean {
  if (!guardedCaptureCurrent(capture)) return false;
  if (bucket !== capture.targetBucket) {
    const previous =
      suspendedHistoryWork.get(capture.targetBucket) ??
      EMPTY_PENDING_HISTORY_WORK;
    const restored = new Set(previous.restoredDraftPrunes);
    if (capture.unread) restored.add(capture.draftId);
    suspendedHistoryWork.set(capture.targetBucket, {
      ...previous,
      entries: withoutCapturedRecoveryItems(previous.entries, capture.items),
      restoredDraftPrunes: [...restored],
    });
    return guardedCaptureCurrent(capture);
  }
  if (capture.unread === useTabRecoveryHistory.getState().ready) return false;
  const before = useTabRecoveryHistory.getState().entries;
  const filtered = withoutCapturedRecoveryItems(before, capture.items);
  if (entriesChanged(before, filtered)) {
    const result = { accepted: false };
    const accepted = (): boolean => result.accepted;
    useTabRecoveryHistory.setState((state) => {
      if (!guardedCaptureCurrent(capture) || capture.unread === state.ready)
        return state;
      const entries = withoutCapturedRecoveryItems(
        state.entries,
        capture.items,
      );
      const stillChanged = entriesChanged(state.entries, entries);
      if (capture.unread) pendingRestoredDraftPrunes.add(capture.draftId);
      else if (stillChanged)
        queueHistorySnapshot(capture.targetBucket, entries);
      result.accepted = true;
      return stillChanged ? { entries } : state;
    });
    if (!accepted()) return false;
  } else if (capture.unread) {
    if (
      !guardedCaptureCurrent(capture) ||
      useTabRecoveryHistory.getState().ready
    )
      return false;
    pendingRestoredDraftPrunes.add(capture.draftId);
  }
  return (
    guardedCaptureCurrent(capture) &&
    capture.unread !== useTabRecoveryHistory.getState().ready
  );
}

/** The capture still names this generation, bucket and window. */
function guardedCaptureCurrent(capture: GuardedRecoveryDraftPrune): boolean {
  return (
    capture.generation === generation &&
    capture.activeBucket === bucket &&
    capture.windowId === tabRecoveryWindowId()
  );
}

function entriesChanged(
  before: readonly TabRecoveryEntry[],
  after: readonly TabRecoveryEntry[],
): boolean {
  return (
    after.length !== before.length ||
    after.some((entry, index) => entry !== before[index])
  );
}

/** Permanent deletion must not be undone by a later reopen command. */
export function pruneRecoveryDraft(draftId: string): void {
  const { ready, entries } = useTabRecoveryHistory.getState();
  if (!ready) pendingDraftPrunes.add(draftId);
  // A replace writes the whole history to IndexedDB, and a drafts listing
  // calls this once per tombstone: an id no entry holds writes nothing.
  const held = entries.some((entry) =>
    entry.items.some(
      (item) => item.kind === "draft" && item.draftId === draftId,
    ),
  );
  if (!held) return;
  replaceEntries(
    entries.flatMap<TabRecoveryEntry>((entry) => {
      const items = entry.items.filter(
        (item) => item.kind !== "draft" || item.draftId !== draftId,
      );
      if (items.length === entry.items.length) return [entry];
      return items.length === 0 ? [] : [{ ...entry, items }];
    }),
  );
}

export function recoveryEpicIds(
  entries: readonly TabRecoveryEntry[],
): readonly string[] {
  return [
    ...new Set(
      entries.flatMap((entry) =>
        entry.items.flatMap((item) =>
          item.kind === "epic" ? [item.tab.epicId] : [],
        ),
      ),
    ),
  ];
}
/** Keep referenced saved rows locally available while their close action exists. */
export function recoveryDraftIds(): ReadonlySet<string> {
  return new Set(
    useTabRecoveryHistory
      .getState()
      .entries.flatMap((entry) =>
        entry.items.flatMap((item) =>
          item.kind === "draft" ? [item.draftId] : [],
        ),
      ),
  );
}
export function discardRecoveryTab(tabId: string): void {
  replaceEntries(
    useTabRecoveryHistory
      .getState()
      .entries.flatMap<TabRecoveryEntry>((entry) => {
        const items = entry.items.filter(
          (item) => item.kind !== "epic" || item.tab.tabId !== tabId,
        );
        if (items.length === entry.items.length) return [entry];
        return items.length === 0 ? [] : [{ ...entry, items }];
      }),
  );
}

interface RecoveryTile {
  readonly epicId: string;
  readonly tile: EpicCanvasTileRef;
}

function recoveryEntryTiles(entry: TabRecoveryEntry): readonly RecoveryTile[] {
  return entry.items.flatMap((item) =>
    item.kind === "epic"
      ? Object.values(item.canvas.tilesByInstanceId).flatMap((tile) =>
          tile === undefined ? [] : [{ epicId: item.tab.epicId, tile }],
        )
      : [],
  );
}

export function recoveryTiles(): readonly RecoveryTile[] {
  return useTabRecoveryHistory.getState().entries.flatMap(recoveryEntryTiles);
}

/**
 * The unsent new chats that "Reopen closed tab" can still bring back to a
 * window of `identity`. Rejects when a journal cannot be read. This window's
 * closes count as they are at the call: its journal gets them only once it has
 * loaded and the writes before them are through.
 */
export async function closedTabChatDraftIds(
  identity: string,
): Promise<ReadonlySet<string>> {
  const everyWindow = tabRecoveryKey(identity, "");
  const closedHere =
    bucket?.startsWith(everyWindow) === true
      ? useTabRecoveryHistory.getState().entries
      : [];
  const journals = await database()("readonly", (store) =>
    promisifyRequest<unknown[]>(
      store.getAll(IDBKeyRange.bound(everyWindow, `${everyWindow}\uffff`)),
    ),
  );
  return new Set(
    [...closedHere, ...journals.flatMap(parseRecoveryJournal)]
      .flatMap(recoveryEntryTiles)
      .flatMap(({ tile }) => (tile.type === "chat-draft" ? [tile.id] : [])),
  );
}

function invalidateRecoveryHistory(): void {
  suspendedHistoryWork.clear();
  resetEpoch += 1;
  generation += 1;
  applyPendingHistoryWork(EMPTY_PENDING_HISTORY_WORK, true);
}

/** Cancel queued history work and release this renderer before database deletion. */
export async function resetTabRecoveryHistory(): Promise<void> {
  bucket = null;
  invalidateRecoveryHistory();
  await writes;
  const connection = recoveryDatabase;
  recoveryDatabase = null;
  if (connection !== null)
    await connection("readonly", (transaction) => {
      transaction.transaction.db.close();
      return Promise.resolve();
    });
}

export function flushTabRecoveryHistory(): Promise<void> {
  return writes;
}

export function updateRecoveryEntry(entry: TabRecoveryEntry): void {
  replaceEntries(
    useTabRecoveryHistory
      .getState()
      .entries.map((current) => (current.id === entry.id ? entry : current)),
  );
}
export function recoveryHistoryGeneration(): number {
  return generation;
}

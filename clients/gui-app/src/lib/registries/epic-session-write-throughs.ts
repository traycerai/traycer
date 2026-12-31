/**
 * The controller attaches writers per live handle, even for tabs with no
 * mounted surface. Mirror names to open tabs and update titles and home in
 * the caches because `epic.listTasks` refreshes manually.
 *
 * Recheck identity on each write. Detaching cannot recall a notification
 * already in flight when the account changes. Also require a loaded snapshot
 * and an open host transport. A disconnected session could undo a History
 * rename that updated the caches without touching this store. Stay subscribed
 * so the store can flush changes when the session becomes live again.
 */
import type {
  Query,
  QueryCacheNotifyEvent,
  QueryClient,
} from "@tanstack/react-query";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useHostLocalTasksStore } from "@/stores/layout/host-local-tasks-store";
import { isEpicSessionLive } from "@/lib/registries/epic-session-registry";
import { isRealEpicTitle } from "@/lib/display-title";
import {
  cloudEpicTasksQueryKeyMatchesScope,
  epicListPinnedQueryKeyMatchesScope,
  epicTaskContextsQueryKeyMatchesScope,
  epicPinReadingQueryKeyMatchesScope,
  setEpicLocalHomeInCloudTaskCaches,
  updateEpicTitleInCloudTaskCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { setCloudEpicTasksPageLocalHomeForUser } from "@/stores/epics/cloud-epic-tasks-pages-store";
import { hostQueryKeys, isEpicTaskContextsQueryKey } from "@/lib/query-keys";
import { GET_TASK_CONTEXTS_MAX_IDS } from "@traycer/protocol/host/epic/unary-schemas";

export interface EpicSessionWriteThroughSpec {
  readonly epicId: string;
  readonly handle: OpenEpicStoreHandle;
  /** The epic's OPEN tab ids, read at write time so later siblings are seen. */
  readonly readTabIds: () => ReadonlyArray<string>;
  /**
   * The app's Query client, or `null` before the app has installed one. The
   * cache halves are a no-op without it; the tab name needs none.
   */
  readonly queryClient: QueryClient | null;
  /**
   * Whose caches the cache halves write: the cloud-tasks user, which is the
   * request context's id rather than the profile's. `null` writes nothing.
   */
  readonly cacheUserId: string | null;
  /** Whether this attachment is still the one its owner wants writing. */
  readonly isCurrent: () => boolean;
}

export interface EpicSessionWriteThroughs {
  /**
   * Flush synchronously before releasing demand. A subscriber can evict the
   * handle and detach the writers before they see the same title update.
   */
  flush(): void;
  /**
   * Re-apply the session's current title to the epic's tab records. Called
   * when membership changes: a duplicated tab, or one opened in this window
   * for an epic already live here, is seeded from the session at once rather
   * than on the next title change (which may never come).
   */
  refreshTabNames(): void;
  detach(): void;
}

/**
 * The title the session shows: the document's own, else the workspace-context
 * light's. Both are sources of a generated title (the records lane row and
 * `epic.getWorkspaceContext`), so both are observed; the light is also where
 * the host's "Untitled" placeholder arrives, which is why every reader here
 * goes through {@link isRealEpicTitle}.
 */
export function readEpicSessionTitle(handle: OpenEpicStoreHandle): string {
  const state = handle.store.getState();
  const title =
    state.epic.title.length > 0
      ? state.epic.title
      : (state.snapshotMeta?.epicLight?.title ?? "");
  return title.trim();
}

function normalizeGeneratedTitle(title: string): string | null {
  const trimmed = title.trim();
  return trimmed.length > 0 ? trimmed : null;
}

interface AttachedWriter {
  readonly flush: () => void;
  readonly detach: () => void;
}

function mayWrite(spec: EpicSessionWriteThroughSpec): boolean {
  return spec.isCurrent() && isEpicSessionLive(spec.handle);
}

// Renames change the epic. Tabs mirror it, but empty or placeholder names
// must leave demand for a real title intact.
function attachTabNameSync(spec: EpicSessionWriteThroughSpec): AttachedWriter {
  const refresh = (): void => {
    if (!mayWrite(spec)) return;
    const title = readEpicSessionTitle(spec.handle);
    if (!isRealEpicTitle(title)) return;
    const canvas = useEpicCanvasStore.getState();
    for (const tabId of spec.readTabIds()) {
      // `renameTab` is idempotent, but it is also a store write on a store
      // this runs inside a notification of; skip the no-op explicitly.
      if (canvas.tabsById[tabId]?.name === title) continue;
      canvas.renameTab(tabId, title);
    }
  };
  refresh();
  return { flush: refresh, detach: spec.handle.store.subscribe(refresh) };
}

/**
 * Write title changes for this user across hosts. Reapply on late History
 * and task-context results so they cannot restore a pre-generation title.
 */
function attachTitleCacheSync(
  spec: EpicSessionWriteThroughSpec,
  queryClient: QueryClient,
  userId: string,
): AttachedWriter {
  const { epicId, handle } = spec;
  const scope = { hostId: null, userId };
  let lastObservedTitle: string | null = null;
  const currentTitle = (): string | null =>
    normalizeGeneratedTitle(handle.store.getState().epic.title);
  const writeThroughTitle = (title: string): void => {
    updateEpicTitleInCloudTaskCaches(queryClient, scope, epicId, title);
  };
  const syncChangedTitle = (): void => {
    // Gated BEFORE `lastObservedTitle` moves: a title seen while the gate was
    // closed is still unwritten, and the reopening flush has to find it new.
    if (!mayWrite(spec)) return;
    const title = currentTitle();
    if (title === null || title === lastObservedTitle) return;
    lastObservedTitle = title;
    writeThroughTitle(title);
  };
  const syncMatchingQueryUpdate = (event: QueryCacheNotifyEvent): void => {
    if (event.type !== "updated") return;
    // The half that can REVERT: it re-applies over any differing result, so
    // it must never run for a session that is not the fresh party.
    if (!mayWrite(spec)) return;
    const queryKey: unknown = event.query.queryKey;
    if (!Array.isArray(queryKey)) return;
    if (
      !cloudEpicTasksQueryKeyMatchesScope(queryKey, scope) &&
      !epicListPinnedQueryKeyMatchesScope(queryKey, scope) &&
      !epicTaskContextsQueryKeyMatchesScope(queryKey, scope) &&
      !epicPinReadingQueryKeyMatchesScope(queryKey, scope)
    ) {
      return;
    }
    const title = currentTitle();
    if (title !== null) writeThroughTitle(title);
  };

  syncChangedTitle();
  const unsubscribeStore = handle.store.subscribe(syncChangedTitle);
  const unsubscribeQueries = queryClient
    .getQueryCache()
    .subscribe(syncMatchingQueryUpdate);
  return {
    flush: syncChangedTitle,
    detach: () => {
      unsubscribeStore();
      unsubscribeQueries();
    },
  };
}

/**
 * A task id can name a phase of the changed epic. Only a complete, settled
 * answer identifying every requested id as another epic rules that out.
 * Keep invalidating the host-wide list, unbound keys and tagged lookups.
 */
function mayReadEpicHome({ queryKey, state }: Query, epicId: string): boolean {
  if (!hostQueryKeys.matchesMethodOnAnyHost(queryKey, "epic.getTaskContexts"))
    return false;
  if (
    state.fetchStatus !== "idle" ||
    state.status !== "success" ||
    state.isInvalidated ||
    !isEpicTaskContextsQueryKey(queryKey) ||
    queryKey.length !== 5 ||
    typeof queryKey[1] !== "string" ||
    typeof queryKey[4] !== "string"
  )
    return true;

  const params = queryKey[3];
  if (
    !isContextRecord(params) ||
    !Object.hasOwn(params, "taskIds") ||
    Object.keys(params).length !== 1 ||
    !Array.isArray(params.taskIds)
  )
    return true;
  const ids: readonly unknown[] = params.taskIds;
  if (
    ids.length === 0 ||
    ids.length > GET_TASK_CONTEXTS_MAX_IDS ||
    ids.includes(epicId)
  )
    return true;

  return !hasCompleteEpicBatch(ids, state.data);
}

function isContextRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

// Only identity and home membership matter here. The rest of the task payload
// can include large nested objects unrelated to this invalidation.
function hasCompleteEpicBatch(ids: readonly unknown[], data: unknown): boolean {
  if (!isContextRecord(data) || !Object.hasOwn(data, "tasks")) return false;
  const { tasks } = data;
  if (!isContextRecord(tasks) || Object.keys(tasks).length !== ids.length)
    return false;

  const requested = new Set<string>();
  for (const id of ids) {
    if (
      typeof id !== "string" ||
      id.trim().length === 0 ||
      requested.has(id) ||
      !Object.hasOwn(tasks, id)
    )
      return false;
    if (!isMatchingEpic(tasks[id], id)) return false;
    requested.add(id);
  }
  return hasOnlyRequestedMetadata(data, requested);
}

function isMatchingEpic(row: unknown, id: string): boolean {
  return (
    isContextRecord(row) &&
    row.status === "found" &&
    isContextRecord(row.task) &&
    (row.task.phase === undefined || row.task.phase === null) &&
    isContextRecord(row.task.epic) &&
    isContextRecord(row.task.epic.light) &&
    row.task.epic.light.id === id
  );
}

function hasOnlyRequestedMetadata(
  data: Record<string, unknown>,
  requested: ReadonlySet<string>,
): boolean {
  const { localHomedTaskIds, recentAtByTaskId, taskKindByTaskId } = data;
  if (localHomedTaskIds !== undefined) {
    if (!Array.isArray(localHomedTaskIds)) return false;
    for (const id of localHomedTaskIds) {
      if (typeof id !== "string" || !requested.has(id)) return false;
    }
  }
  for (const metadata of [recentAtByTaskId, taskKindByTaskId]) {
    if (metadata === undefined) continue;
    if (!isContextRecord(metadata)) return false;
    for (const id of Object.keys(metadata)) {
      if (!requested.has(id)) return false;
    }
  }
  return true;
}

/**
 * Update History from the session because creation can omit home and
 * promotion can change it without a list refresh. Invalidate task contexts
 * for the tab strip because `localHomedTaskIds` belongs to the whole response.
 */
function attachHomeCacheSync(
  spec: EpicSessionWriteThroughSpec,
  queryClient: QueryClient,
  userId: string,
): AttachedWriter {
  const { epicId, handle } = spec;
  let lastSyncedLocalHome: boolean | null = null;
  const syncHome = (): void => {
    if (!mayWrite(spec)) return;
    const state = handle.store.getState();
    // Require a fresh frame from this open cycle. The initial default proves
    // nothing about home.
    if (!state.hasFreshCloudSyncStatus) return;
    const status = state.durabilityStatus ?? null;
    // Treat omission as cloud only when durability status is negotiated
    // without the newer durability fields. This covers epic.subscribe
    // 1.4–1.5 and epic.status.subscribe 1.0. Otherwise omission leaves
    // the cached home unchanged.
    const omittedByPre16Peer =
      status === null &&
      state.durabilityStatusNegotiated &&
      !state.durabilityLegsNegotiated;
    if (status === "unknown" || (status === null && !omittedByPre16Peer)) {
      return;
    }
    // A blocked promotion can pause locally and orphaned edits can pause a
    // cloud task. Preserve cached home to avoid enabling Pin on a local task.
    if (status === "paused") {
      // A blocked first sync should leave the task in its computer's group.
      useHostLocalTasksStore.getState().endTaskSync(userId, epicId);
      return;
    }
    const localHome = status === "local" || status === "promoting";
    if (localHome === lastSyncedLocalHome) return;
    lastSyncedLocalHome = localHome;
    // Patch this user's caches across hosts. History and tab pinning can
    // read a different host's cached home long after a promotion.
    setEpicLocalHomeInCloudTaskCaches(
      queryClient,
      { hostId: null, userId },
      epicId,
      localHome,
    );
    // Paginated rows live separately. Update them too so a promoted row
    // can offer cloud actions.
    setCloudEpicTasksPageLocalHomeForUser(userId, epicId, localHome);
    void queryClient.invalidateQueries({
      predicate: (query) => mayReadEpicHome(query, epicId),
    });
  };

  syncHome();
  return { flush: syncHome, detach: handle.store.subscribe(syncHome) };
}

export function attachEpicSessionWriteThroughs(
  spec: EpicSessionWriteThroughSpec,
): EpicSessionWriteThroughs {
  const tabNames = attachTabNameSync(spec);
  const writers: AttachedWriter[] = [tabNames];
  const { cacheUserId, queryClient } = spec;
  if (queryClient !== null && cacheUserId !== null) {
    writers.push(attachTitleCacheSync(spec, queryClient, cacheUserId));
    writers.push(attachHomeCacheSync(spec, queryClient, cacheUserId));
  }
  let detached = false;
  return {
    flush: () => {
      if (detached) return;
      for (const writer of writers) writer.flush();
    },
    refreshTabNames: () => {
      if (!detached) tabNames.flush();
    },
    detach: () => {
      if (detached) return;
      detached = true;
      for (const writer of writers) writer.detach();
    },
  };
}

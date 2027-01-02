import {
  useTabRecoveryHistory,
  recoveryEpicIds,
} from "@/lib/tab-recovery/history";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  CURRENT_EPIC_VERSION,
  CURRENT_PHASE_VERSION,
} from "@traycer-clients/shared/epic/epic-version";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isConfirmedAbsentTaskContext,
  type GetTaskContextsResponse,
  type ListTasksCompleteness,
  type ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useShallow } from "zustand/react/shallow";
import {
  useHostClient,
  useHostCompatibility,
  useHostRuntimeClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { buildDialableHostClient } from "@/hooks/host/use-host-client-for";
import { useHostDirectoryList } from "@/hooks/host/use-host-directory-list-query";
import { useHostRowsIncomplete } from "@/hooks/host/use-host-discovery-concluded";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { registerCloudEpicTasksClient } from "@/lib/cloud-epic-tasks-query";
import { epicTabLocalHomeListQueryOptions } from "@/lib/cloud-epic-tasks-query/reconciler-local-home-query";
import { wasEpicCreatedThisSession } from "@/lib/epics/session-created-epics";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { useWindowsBridgeHydrated } from "@/providers/windows-bridge-context";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useComposerRunSettingsStore } from "@/stores/composer/composer-run-settings-store";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import {
  selectHasActiveInitialChatHandoffForEpic,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useRequestContextUserId } from "@/hooks/host/use-request-context-user-id";

/**
 * Probe a frozen set of open and recovery ids with epic.getTaskContexts.
 * The method is optional. Wait for advertised support and successful
 * results from every batch. Only explicit cloud absence can lead to closing
 * a tab, and only after every directory host accounts for local content.
 *
 * Cloud queries cannot see unpromoted tasks or protect orphaned edits.
 * First-page listTasks markers preserve both across relaunches.
 */
const RECONCILE_METHOD = "epic.getTaskContexts" as const;
const LOCAL_HOME_LIST_LIMIT = 100;

/**
 * Reuse results across remounts for 30 seconds. Later mounts can check for
 * remote deletes. Host, user, canvas hydration and recovery readiness
 * distinguish runs.
 */
const EXISTENCE_STALE_TIME_MS = 30_000;

export function EpicTabExistenceReconciler() {
  const seed = usePersistedEpicTabReconcileSeed();
  if (seed === null) return null;
  return <EpicTabReconciliationRun key={seed.identity} seed={seed} />;
}

interface ReconcileSeed {
  readonly identity: string;
  readonly hostId: string;
  readonly userId: string;
  readonly openEpicIds: ReadonlyArray<string>;
}

function usePersistedEpicTabReconcileSeed(): ReconcileSeed | null {
  const client = useHostClient();
  const compatibility = useHostCompatibility();
  const readiness = useReactiveHostReadiness(client);
  const windowsHydrated = useWindowsBridgeHydrated();
  const authStatus = useAuthStore((state) => state.status);
  const authUserId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const canvasHydrationVersion = useEpicCanvasHydrationVersion();
  const visibleEpicIds = useVisibleEpicIds();
  const recoveryReady = useTabRecoveryHistory((state) => state.ready);
  const closedEpicIds = useTabRecoveryHistory(
    useShallow((state) => recoveryEpicIds(state.entries)),
  );
  const openEpicIds = useMemo(
    () => [...new Set([...visibleEpicIds, ...closedEpicIds])],
    [visibleEpicIds, closedEpicIds],
  );
  // Three-valued on purpose (`null` = no handshake yet, `false` = known
  // absent): only `true` may license a run. `compatibility.status` cannot
  // stand in for this - it is a `host.status` probe over the released FLOOR
  // channel and says nothing about an optional method. In practice the
  // manifest is already known by the time the gates below pass, because a
  // `compatible` verdict required a completed handshake with this host.
  const methodSupport = useHostMethodSupport(
    readiness.hostId,
    RECONCILE_METHOD,
  );

  const identity = useMemo(() => {
    if (!windowsHydrated) return null;
    // This deliberately remains a VERIFIED-session gate rather than
    // `admitsLocalPlane`. The reconciler's only effect is destructive:
    // `confirmed-absent` clears run settings and permanently evicts the tab's
    // canvas state. An `unverified` session still supplies its stored
    // RequestContext credential lease to host RPCs; unlike
    // `AuthService.cloudBearer()`, that transport does not withhold it. Thus
    // `epic.getTaskContexts` can reach its cloud `resolution: "absent"` arm
    // and manufacture a destructive verdict before authn has verified the
    // session. Leave restored tabs alone until that account verdict arrives.
    if (authStatus !== "signed-in") return null;
    if (compatibility.status !== "compatible") return null;
    if (readiness.hostId === null) return null;
    if (authUserId === null) return null;
    if (readiness.requestContextUserId !== authUserId) return null;
    if (methodSupport !== true) return null;
    return `${readiness.hostId}:${authUserId}:${canvasHydrationVersion}:recovery=${recoveryReady}`;
  }, [
    authStatus,
    authUserId,
    canvasHydrationVersion,
    compatibility.status,
    methodSupport,
    readiness.hostId,
    readiness.requestContextUserId,
    windowsHydrated,
    recoveryReady,
  ]);

  return useMemo(() => {
    if (identity === null || readiness.hostId === null || authUserId === null) {
      return null;
    }
    if (openEpicIds.length === 0) return null;
    return {
      identity,
      hostId: readiness.hostId,
      userId: authUserId,
      openEpicIds,
    };
  }, [authUserId, identity, openEpicIds, readiness.hostId]);
}

/**
 * Freezes the id set this run probes. Tabs opened or closed after the run
 * starts must not re-key the batch: reconciliation is about the set as it was
 * persisted, and re-keying on every tab gesture would issue one RPC per
 * gesture. Identity changes remount this component (see the `key` above) and
 * that is the only thing that starts a new run.
 */
function EpicTabReconciliationRun(props: { readonly seed: ReconcileSeed }) {
  const [run] = useState<ReconcileSeed>(() => props.seed);

  return <EpicTabExistenceProbe run={run} />;
}

function EpicTabExistenceProbe(props: { readonly run: ReconcileSeed }) {
  const client = useHostClient();
  const hostRuntimeClient = useHostRuntimeClient();
  // The probes below can be built only under a bound credential lease. Read
  // as a value so a lease that binds after mount rebuilds them: the builder's
  // own check reads the spine client, whose identity a binding does not move.
  const requestContextUserId = useRequestContextUserId(hostRuntimeClient);
  const hostDirectory = useHostDirectoryList();
  const rowsIncomplete = useHostRowsIncomplete(hostDirectory.data);
  const completionAppliedRef = useRef(false);
  const openEpicIds = props.run.openEpicIds;
  const requests = useMemo(
    () =>
      chunkEpicIds(openEpicIds, GET_TASK_CONTEXTS_MAX_IDS).map((chunk) => ({
        method: RECONCILE_METHOD,
        params: { taskIds: [...chunk] },
      })),
    [openEpicIds],
  );
  // A fresh combined Set can rerun the effect. completionAppliedRef
  // ensures each run applies only once.
  const confirmedAbsentEpicIds = useHostQueries<
    HostRpcRegistry,
    typeof RECONCILE_METHOD,
    ReadonlySet<string> | null
  >({
    client,
    requests,
    cacheKeyIdentity: props.run.identity,
    // The verified-session gate above is render-time; a batch created under
    // it can still have a retry in flight when the session is demoted, and
    // the retained credential would carry that retry to the cloud `absent`
    // arm this reconciler acts on destructively. Same dispatch-time verdict
    // read as the other `epic.getTaskContexts` readers.
    preflight: cloudVerdictPreflight(RECONCILE_METHOD),
    options: { enabled: true, staleTime: EXISTENCE_STALE_TIME_MS },
    combine: combineConfirmedAbsentEpicIds,
  });

  // First page of host-merged listTasks carries every local-homed epic
  // (prepended, exempt from cursor paging). Used as the durable home-marker
  // source for force-close exemption across app relaunches.
  const localHomeListParams = useMemo(
    () => ({
      limit: LOCAL_HOME_LIST_LIMIT,
      filters: { taskType: "epic" as const },
      extensionPhaseVersion: String(CURRENT_PHASE_VERSION),
      extensionEpicVersion: String(CURRENT_EPIC_VERSION),
    }),
    [],
  );
  const localHomeProbes = useMemo((): ReadonlyArray<LocalHomeProbe> | null => {
    // Directory rows are the complete set of dialable hosts this shell knows.
    // A retained successful value while a refresh is in flight is not a stable
    // set: a newly published host could own the only durable local copy of a
    // cloud-absent epic. This is a destructive path, so wait for a settled
    // directory snapshot instead of treating retained rows as authoritative.
    // Rows that lag the directory, or that a shell only remembers, are not the
    // complete set either.
    if (
      rowsIncomplete ||
      !hostDirectory.isSuccess ||
      hostDirectory.fetchStatus !== "idle"
    ) {
      return null;
    }
    const entriesByHostId = new Map<string, HostDirectoryEntry>();
    for (const entry of hostDirectory.data) {
      // Duplicate or non-dialable rows mean this client cannot establish one
      // unambiguous, pinned request lane for every host. Do not guess.
      if (
        entriesByHostId.has(entry.hostId) ||
        entry.transportDialability !== "dialable"
      ) {
        return null;
      }
      entriesByHostId.set(entry.hostId, entry);
    }
    // The host that supplied the positive cloud absence must itself be part of
    // this authoritative snapshot. Otherwise the directory changed under the
    // run and the all-host protection proof no longer has a defined scope.
    if (!entriesByHostId.has(props.run.hostId)) return null;
    if (requestContextUserId === null) return null;

    const probes: LocalHomeProbe[] = [];
    for (const entry of entriesByHostId.values()) {
      const pinnedClient = buildDialableHostClient(hostRuntimeClient, entry);
      // No credentials, endpoint, or routed requester is an unknown answer,
      // not an empty local-home page. Let a later settled render retry.
      if (pinnedClient === null) return null;
      probes.push({ hostId: entry.hostId, client: pinnedClient });
    }
    return probes;
  }, [
    rowsIncomplete,
    hostDirectory.data,
    hostDirectory.fetchStatus,
    hostDirectory.isSuccess,
    hostRuntimeClient,
    props.run.hostId,
    requestContextUserId,
  ]);

  // The list query reaches its host client through this registry. Register a
  // client explicitly pinned to EACH directory row; the app-wide client is
  // deliberately not a stand-in here, because it follows host selection.
  for (const probe of localHomeProbes ?? []) {
    registerCloudEpicTasksClient(probe.hostId, probe.client);
  }
  // Combine inside useQueries because the returned results array changes
  // on every render and cannot serve as a stable memo dependency.
  const locallyProtectedEpicIds = useQueries({
    queries: (localHomeProbes ?? []).map((probe) => ({
      ...epicTabLocalHomeListQueryOptions({
        hostId: probe.hostId,
        userId: props.run.userId,
        params: localHomeListParams,
        // Reuse the run identity with a separate key for the local list.
        cacheKeyIdentity: props.run.identity,
      }),
      // Asked only once cloud absence names an epic. An empty or still-loading
      // absence set has nothing to exempt, and the apply below still waits
      // for both answers before it closes anything.
      enabled:
        confirmedAbsentEpicIds !== null && confirmedAbsentEpicIds.size > 0,
    })),
    combine: (
      results: ReadonlyArray<UseQueryResult<ListTasksResponse>>,
    ): ReadonlySet<string> | null =>
      combineLocallyProtectedEpicIds(localHomeProbes, results),
  });

  useEffect(() => {
    if (confirmedAbsentEpicIds === null) return;
    if (locallyProtectedEpicIds === null) return;
    if (completionAppliedRef.current) return;
    completionAppliedRef.current = true;
    // Cloud reads can lag creation. Closing a new tab would strand the
    // route on a loading screen. EpicAccessCoordinator handles remote
    // deletes for live sessions.
    const staleEpicIds = closableStaleEpicIds(
      [...confirmedAbsentEpicIds],
      locallyProtectedEpicIds,
      props.run.userId,
    );
    if (staleEpicIds.length > 0) {
      useComposerRunSettingsStore.getState().clearEpicRunSettings(staleEpicIds);
      tabCommandCoordinator.handleEpicAccessLoss(
        staleEpicIds,
        props.run.userId,
      );
    }
  }, [confirmedAbsentEpicIds, locallyProtectedEpicIds, props.run.userId]);

  return null;
}

interface LocalHomeProbe {
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry>;
}

/**
 * Accept only explicit complete local-row markers. A missing, truncated,
 * suppressed or unfamiliar marker can hide a local task, so treating it
 * as complete could destroy its tab. In particular, an unanswerable
 * filter does not establish that no local tasks match.
 */
function localRowsAreComplete(
  localRows: ListTasksCompleteness["localRows"] | undefined,
): boolean {
  return localRows === "none" || localRows === "present";
}

/**
 * A local-home exemption is trustworthy only when EVERY settled directory
 * host returned a complete-enough first page. A missed host, a rejected
 * request (including unsupported `epic.listTasks`), or a truncated page
 * leaves an unprovable hole, so the destructive effect must wait rather than
 * equate that hole with no local epics. An absent marker leaves the exemption
 * unproven.
 */
function combineLocallyProtectedEpicIds(
  probes: ReadonlyArray<LocalHomeProbe> | null,
  results: ReadonlyArray<UseQueryResult<ListTasksResponse>>,
): ReadonlySet<string> | null {
  if (probes === null || results.length !== probes.length) return null;
  const locallyProtected = new Set<string>();
  for (const result of results) {
    if (!result.isSuccess) return null;
    if (!localRowsAreComplete(result.data.completeness?.localRows)) return null;
    for (const epicId of locallyProtectedEpicIdsFromListTasks(result.data)) {
      locallyProtected.add(epicId);
    }
  }
  return locallyProtected;
}

/**
 * Wait for all batches to succeed, including on hosts that might reject
 * with E_HOST_UNSUPPORTED. Unknown rows never qualify. An empty set
 * means there are no confirmed absences.
 */
function combineConfirmedAbsentEpicIds(
  results: Array<UseQueryResult<GetTaskContextsResponse, HostRpcError>>,
): ReadonlySet<string> | null {
  if (results.length === 0) return null;
  const confirmedAbsentEpicIds = new Set<string>();
  for (const result of results) {
    if (!result.isSuccess) return null;
    for (const [taskId, resolution] of Object.entries(result.data.tasks)) {
      if (isConfirmedAbsentTaskContext(resolution)) {
        confirmedAbsentEpicIds.add(taskId);
      }
    }
  }
  return confirmedAbsentEpicIds;
}

function locallyProtectedEpicIdsFromListTasks(
  page: ListTasksResponse,
): ReadonlySet<string> {
  const locallyProtected = new Set<string>();
  for (const task of page.tasks) {
    if (task.home !== "local" && task.preservation !== "orphaned-local-edits") {
      continue;
    }
    const epicId = task.epic?.light?.id;
    if (typeof epicId !== "string" || epicId.length === 0) continue;
    locallyProtected.add(epicId);
  }
  return locallyProtected;
}

function chunkEpicIds(
  epicIds: ReadonlyArray<string>,
  maxPerChunk: number,
): ReadonlyArray<ReadonlyArray<string>> {
  if (epicIds.length === 0) return [];
  return Array.from(
    { length: Math.ceil(epicIds.length / maxPerChunk) },
    (_value, index) =>
      epicIds.slice(index * maxPerChunk, (index + 1) * maxPerChunk),
  );
}

/**
 * Drop epics that must never be force-closed by existence reconciliation. An
 * epic is protected when ANY of these hold:
 *  - it was created from the start page this session (synchronous marker set at
 *    create time);
 *  - it has a live open-epic session in the registry (`peek` reads without
 *    disturbing MRU ordering);
 *  - its page is looking for it or says why it cannot be opened;
 *  - it has an active (non-failed) initial-chat handoff (the GUI-chat flow);
 *  - the host-merged listTasks response tagged it `home: "local"` or
 *    `preservation: "orphaned-local-edits"` (durable across sessions via the
 *    home registry — not session-scoped).
 * All but the last mark an epic this session opened or created, for which a
 * transient absence from the cloud is propagation lag rather than a deletion.
 * The home and preservation markers are durable counterparts for unpromoted
 * and cloud-deleted-but-locally-preserved epics, respectively.
 * Evaluated fresh here, at close time, so a session/handoff that appears after
 * the reconcile RPC resolves still counts.
 */
function closableStaleEpicIds(
  candidateEpicIds: ReadonlyArray<string>,
  locallyProtectedEpicIds: ReadonlySet<string>,
  userId: string,
): ReadonlyArray<string> {
  if (candidateEpicIds.length === 0) return candidateEpicIds;
  const handoffState = useInitialChatHandoffStore.getState();
  const registry = getOpenEpicRegistry();
  return candidateEpicIds.filter(
    (epicId) =>
      !wasEpicCreatedThisSession(epicId) &&
      registry.peek(epicId) === null &&
      !showsWhyItIsNotOpen(epicId) &&
      !selectHasActiveInitialChatHandoffForEpic(handoffState, epicId, userId) &&
      !locallyProtectedEpicIds.has(epicId),
  );
}

/** Its page is up, looking for the task or saying why it cannot be opened. */
function showsWhyItIsNotOpen(epicId: string): boolean {
  const presentation = getEpicSessionController().readPresentation(epicId);
  return presentation?.kind === "failed" && presentation.unserved !== undefined;
}

function useVisibleEpicIds(): ReadonlyArray<string> {
  return useEpicCanvasStore(
    useShallow((state) => {
      const seen = new Set<string>();
      return state.openTabOrder
        .map((tabId) => state.tabsById[tabId])
        .flatMap((tab) => {
          if (
            tab === undefined ||
            tab.surfaceMode?.kind === "phase-migration" ||
            seen.has(tab.epicId)
          ) {
            return [];
          }
          seen.add(tab.epicId);
          return [tab.epicId];
        });
    }),
  );
}

function useEpicCanvasHydrationVersion(): number {
  return useSyncExternalStore(
    subscribeToEpicCanvasHydration,
    getEpicCanvasHydrationVersion,
    getEpicCanvasHydrationVersion,
  );
}

let epicCanvasHydrationVersion = useEpicCanvasStore.persist.hasHydrated()
  ? 1
  : 0;
const epicCanvasHydrationSubscribers = new Set<() => void>();
let unsubscribeEpicCanvasHydration: (() => void) | null = null;

function subscribeToEpicCanvasHydration(callback: () => void): () => void {
  ensureEpicCanvasHydrationSubscription();
  epicCanvasHydrationSubscribers.add(callback);
  return () => {
    epicCanvasHydrationSubscribers.delete(callback);
  };
}

function getEpicCanvasHydrationVersion(): number {
  return epicCanvasHydrationVersion;
}

function ensureEpicCanvasHydrationSubscription(): void {
  if (unsubscribeEpicCanvasHydration !== null) return;
  unsubscribeEpicCanvasHydration = useEpicCanvasStore.persist.onFinishHydration(
    () => {
      epicCanvasHydrationVersion += 1;
      for (const subscriber of epicCanvasHydrationSubscribers) {
        subscriber();
      }
    },
  );
}

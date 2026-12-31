import { useRequesterHost } from "@/hooks/host/use-requester-host-id";
import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import {
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { isTeamComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  replaceEqualDeep,
  useQueries,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import {
  GET_TASK_CONTEXTS_MAX_IDS,
  isFoundTaskContext,
  type GetTaskContextsResponse,
  type TaskContextResolution,
  type TaskContextUnknownReason,
} from "@traycer/protocol/host/epic/unary-schemas";
import { useHostQueries } from "@/hooks/host/use-host-queries";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import {
  useHostNegotiatedMethodVersions,
  type NegotiatedMethodVersion,
} from "@/hooks/host/use-host-negotiated-method-version";
import { cloudVerdictPreflight } from "@/lib/host/cloud-verdict-preflight";
import {
  useHostBinding,
  useHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import {
  useEpicGetTaskContextsForClient,
  type EpicTaskContexts,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import { useHostClientForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { registerCloudEpicTasksClient } from "@/lib/cloud-epic-tasks-query";
import {
  cloudEpicTasksFirstPageQueryOptions,
  LIST_CLOUD_TASKS_REQUEST,
} from "@/lib/cloud-epic-tasks-query/query";
import {
  useLocalHomedOpenEpicHostIds,
  useLocalHomedOpenEpicIds,
} from "@/lib/registries/epic-session-registry";
import { epicPinReadingListQueryOptions } from "@/lib/cloud-epic-tasks-query/reconciler-local-home-query";
import {
  epicPinReadingQueryKeyMatchesScope,
  epicTaskContextsQueryKeyMatchesScope,
} from "@/lib/cloud-epic-tasks-query/cache";
import {
  CURRENT_EPIC_VERSION,
  CURRENT_PHASE_VERSION,
} from "@traycer-clients/shared/epic/epic-version";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

/**
 * The tab strip combines the host's `localHomedTaskIds` with live session
 * reports via {@link overlayLocalHomedPinnedStates}. Without local evidence
 * (including older hosts that omit the field), treat `home` as cloud or
 * unknown. Both local and cloud tasks can have personal History pins.
 */
export type TaskPinnedState = {
  readonly pinned: boolean;
  readonly home: "local" | undefined;
  /**
   * The peer the menu may send a pin to. A local-home write must reach the
   * computer whose `epicHomeVerdict` answers local. In a pool build an open
   * cloud task uses its live session's address. The legacy cloud reading
   * carries null and follows the window.
   */
  readonly hostId: string | null;
  /**
   * A pin value is safe to display or invert only when known. An unresolved
   * task can have `pinned: false` even when its actual pin is set.
   */
  readonly pinnedKnown: boolean;
};

const EMPTY_TASK_PINNED_STATES: ReadonlyMap<string, TaskPinnedState> =
  new Map();
const POOL_PIN_LIST_HOSTS = [POOL_HOST_ID];

/** The pool's viewer-specific History row carries the open task's pin bit. */
export function usePoolTaskPinReading(epicId: string): TaskPinnedState | null {
  const userId = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const binding = useHostBinding();
  const client = resolveNamedHostClient(binding, POOL_HOST_ID);
  const versions = useHostNegotiatedMethodVersions(
    POOL_PIN_LIST_HOSTS,
    "epic.listTasks",
  );
  if (client !== null) {
    registerCloudEpicTasksClient(POOL_HOST_ID, client);
  }
  const { data, status } = useQuery({
    ...cloudEpicTasksFirstPageQueryOptions(
      POOL_HOST_ID,
      userId ?? "",
      LIST_CLOUD_TASKS_REQUEST,
    ),
    enabled: userId !== null && client?.getRequestContextUserId() === userId,
  });
  // The first page may omit the task. Pagination and pin hydration do not
  // provide a complete snapshot of the pinned set from which to infer a bit.
  if (
    userId === null ||
    client?.getRequestContextUserId() !== userId ||
    status === "pending"
  )
    return null;
  const reading = poolTaskPinFromPage(
    epicId,
    versions.get(POOL_HOST_ID) ?? null,
    status === "success" ? data : undefined,
  );
  return (
    reading ?? {
      home: undefined,
      hostId: POOL_HOST_ID,
      pinned: false,
      pinnedKnown: false,
    }
  );
}

/** The window's reading cannot stand in for a task on a different computer. */
export function useComputerTaskPinReading(
  epicId: string,
  hostId: string,
  existingReading: TaskPinnedState | null,
): TaskPinnedState | null {
  const userId = useAuthStore((state) =>
    authorizesCloudCapability(state.status)
      ? (state.contextMetadata?.userId ?? null)
      : null,
  );
  const ids = useMemo(() => [epicId], [epicId]);
  const client = useHostClientForHostId(hostId);
  const context = useEpicGetTaskContextsForClient(client, ids, userId, {
    enabled: userId !== null,
  });
  const host = useRequesterHost(client);
  return host === null
    ? null
    : taskPinFromComputerContext(epicId, host, context, existingReading);
}

function taskPinFromComputerContext(
  epicId: string,
  host: HostDirectoryEntry,
  context: EpicTaskContexts,
  existingReading: TaskPinnedState | null,
): TaskPinnedState | null {
  const { hostId } = host;
  const localReading =
    existingReading?.home === "local" && existingReading.hostId === hostId
      ? existingReading
      : null;
  // The local-home reading is already addressed to the owning host and
  // remains available when the cloud verdict is withdrawn.
  if (localReading?.pinnedKnown === true) return localReading;
  const row = context.tasksById.get(epicId);
  const local = context.localHomedTaskIds.has(epicId);
  const readsViewerPin =
    local || (localReading === null && !isTeamComputer(host));
  const pinned =
    readsViewerPin && row?.listedByPeerId === hostId ? row.pinned : undefined;
  if (pinned === undefined && context.isPending) return null;
  return {
    home: local || localReading !== null ? "local" : undefined,
    hostId,
    pinned: pinned ?? false,
    pinnedKnown: pinned !== undefined,
  };
}

function poolTaskPinFromPage(
  epicId: string,
  version: NegotiatedMethodVersion,
  data: ListTasksResponse | undefined,
): TaskPinnedState | null {
  if (!version) return null;
  const row = data?.tasks.find((task) => task.epic?.light?.id === epicId);
  return typeof row?.pinned === "boolean"
    ? {
        home: undefined,
        hostId: POOL_HOST_ID,
        pinned: row.pinned,
        pinnedKnown: true,
      }
    : null;
}

/** Reads personal History pin state for the exact set of open task tabs. */
export function useEpicTaskPinnedStates(
  epicIds: ReadonlyArray<string>,
): ReadonlyMap<string, TaskPinnedState> {
  const client = useHostClient();
  const queryClient = useQueryClient();
  // The host the batch's query keys name (`useHostQueries` keys on it).
  const { hostId } = useReactiveHostReadiness(client);
  const localHomedEpicIds = useLocalHomedOpenEpicIds(epicIds);
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  // A local user ID cannot authorize epic.getTaskContexts. It can reach
  // account servers and the connection lacks the renderer's verdict.
  // Unverified sessions can still read local_epic.pinnedByUserId through
  // the owning host's local-first list. No cloud pin can be inferred from it.
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const chunks = useMemo(() => taskPinReadingChunks(epicIds), [epicIds]);
  const requests = useMemo(
    () =>
      chunks.map((taskIds) => ({
        method: "epic.getTaskContexts" as const,
        params: { taskIds: [...taskIds] },
      })),
    [chunks],
  );
  // `useQueries` hands `combine` the results in request order, so each
  // result's requested ids are recoverable by index - which is what lets an id
  // the settled batch did NOT answer be told apart from one still in flight.
  const combine = useCallback(
    (results: UseQueryResult<GetTaskContextsResponse, HostRpcError>[]) =>
      combineTaskPinnedStateResults(
        results,
        requests.map((request) => request.params.taskIds),
      ),
    [requests],
  );

  const queried = useHostQueries<
    HostRpcRegistry,
    "epic.getTaskContexts",
    ReadonlyMap<string, TaskPinnedState>
  >({
    client,
    requests,
    cacheKeyIdentity: userId ?? undefined,
    preflight: cloudVerdictPreflight("epic.getTaskContexts"),
    options: {
      enabled: cloudAuthorized && userId !== null && chunks.length > 0,
      staleTime: Infinity,
      // A retry re-asks a WHOLE chunk (up to 50 ids) for the one row that was
      // unanswered, so its response replaces rows that already had an answer.
      // A TRANSIENT `unknown` for one of those must not demote it to "pin
      // state unknown" - the earlier `found` is the better reading. Only a
      // transient reason yields: `confirmed-absent` (the task is gone) and an
      // `unknown` that is an access answer (`denied`,
      // `not-found-or-not-permitted`) are real answers, and a new `found`
      // wins outright.
      structuralSharing: (previous: unknown, incoming: unknown) =>
        replaceEqualDeep(
          previous,
          keepAnsweredOverTransientUnknown(previous, incoming),
        ),
      // A changed task list re-chunks (the chunks are the sorted ids), so a
      // chunk can come back under a new key. Until it answers, the answers
      // this account already received through this host stand in instead of
      // every tab reading as unasked; the fetch still runs and replaces them.
      // Read from the cache: `useQueries` gives a new key a new observer,
      // which is handed no previous data.
      placeholderData: () => cachedTaskContexts(queryClient, hostId, userId),
    },
    combine,
  });

  const localRows = useLocalHomedOpenTaskRows(epicIds, userId);
  const localPinReadings = localRows.pinnedStates;

  return useMemo(
    () =>
      overlayLocalHomedPinnedStates(
        queried,
        localHomedEpicIds,
        localPinReadings,
        localRows.hostIds,
      ),
    [queried, localHomedEpicIds, localPinReadings, localRows.hostIds],
  );
}

/**
 * The task contexts this account received through this host, as one response,
 * newest answer last. Only answers for a chunk's own ids are read out of it
 * ({@link combineTaskPinnedStateResults}).
 */
function cachedTaskContexts(
  queryClient: QueryClient,
  hostId: string | null,
  userId: string | null,
): GetTaskContextsResponse | undefined {
  if (hostId === null || userId === null) return undefined;
  const answered = queryClient
    .getQueryCache()
    .findAll({
      predicate: (query) =>
        epicTaskContextsQueryKeyMatchesScope(query.queryKey, {
          hostId,
          userId,
        }),
    })
    .sort((a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt)
    .flatMap((query) =>
      isTaskContextsResponse(query.state.data) ? [query.state.data] : [],
    );
  if (answered.length === 0) return undefined;
  return {
    tasks: Object.fromEntries(
      answered.flatMap((response) => Object.entries(response.tasks)),
    ),
    localHomedTaskIds: answered.flatMap(
      (response) => response.localHomedTaskIds ?? [],
    ),
  };
}

/** Local rows for open epics, read from the host holding each live session. */
export function useLocalHomedOpenTaskRows(
  epicIds: ReadonlyArray<string>,
  userId: string | null,
) {
  const binding = useHostBinding();
  const localHomedByHost = useLocalHomedOpenEpicHostIds(epicIds);
  // Include open local epic IDs in each host's key. With infinite
  // freshness, a host-only key could keep omitting new epics. Keying on
  // missing answers could loop if a host keeps omitting a row. Retry
  // unanswered reads on menu open.
  const pinReadingPopulations = useMemo(() => {
    const byHost = new Map<string, Array<string>>();
    for (const [epicId, hostId] of localHomedByHost) {
      const population = byHost.get(hostId);
      if (population === undefined) byHost.set(hostId, [epicId]);
      else population.push(epicId);
    }
    return [...byHost.entries()]
      .map(([hostId, population]) => ({ hostId, population }))
      .sort((left, right) => left.hostId.localeCompare(right.hostId));
  }, [localHomedByHost]);
  const pinReadingParams = useMemo(
    () => ({
      limit: LOCAL_HOME_PIN_READING_LIMIT,
      filters: { taskType: "epic" as const },
      extensionPhaseVersion: String(CURRENT_PHASE_VERSION),
      extensionEpicVersion: String(CURRENT_EPIC_VERSION),
    }),
    [],
  );
  // List queries dispatch by host ID. The window's client may differ and
  // all-host registration requires sign-in. Register each available owner
  // during render so an unverified session can dispatch in the same pass.
  // The Map write is idempotent. An effect would run too late.
  for (const { hostId } of pinReadingPopulations) {
    const ownerClient = resolveNamedHostClient(binding, hostId);
    if (ownerClient !== null) {
      registerCloudEpicTasksClient(hostId, ownerClient);
    }
  }
  const combineRows = useCallback(
    (results: UseQueryResult<ListTasksResponse>[]) =>
      combineLocalTaskRows(results, pinReadingPopulations),
    [pinReadingPopulations],
  );
  const localRows = useQueries({
    queries:
      userId === null
        ? []
        : pinReadingPopulations.map(({ hostId, population }) => ({
            ...epicPinReadingListQueryOptions({
              hostId,
              userId,
              params: pinReadingParams,
              // Key by this host's local tasks so other hosts' tab changes
              // leave this population unchanged.
              population,
            }),
            // Local registry rows require no cloud authorization.
            enabled: true,
            staleTime: Infinity,
          })),
    combine: combineRows,
  });

  return {
    tasks: localRows.tasks,
    pinnedStates: localRows.pinnedStates,
    isFetching: localRows.isFetching,
    hasError: localRows.hasError,
    refetchFailed: localRows.refetchFailed,
    hostIds: localHomedByHost,
  };
}

function combineLocalTaskRows(
  results: UseQueryResult<ListTasksResponse>[],
  populations: readonly { readonly hostId: string }[],
) {
  return {
    tasks: results.flatMap((result, index) =>
      (result.data?.tasks ?? []).map((task) => ({
        task,
        hostId: populations[index].hostId,
      })),
    ),
    pinnedStates: combineLocalPinReadings(results),
    isFetching: results.some((result) => result.isFetching),
    hasError: results.some((result) => result.isError),
    refetchFailed: () => {
      for (const result of results) {
        if (result.isError) void result.refetch();
      }
    },
  };
}

/**
 * The limit belongs to the list query key. The host-local History read
 * uses the filters alone and returns local rows without cloud pagination.
 */
const LOCAL_HOME_PIN_READING_LIMIT = 1;

/**
 * Local rows compare the registry's pinnedByUserId with the requester.
 * Ignore cloud rows here because mirrors and orphans can report false
 * without knowing the user's pin.
 */
export function combineLocalPinReadings(
  results: ReadonlyArray<
    Pick<UseQueryResult<ListTasksResponse, unknown>, "data">
  >,
): ReadonlyMap<string, boolean> {
  const readings = new Map<string, boolean>();
  for (const result of results) {
    for (const task of result.data?.tasks ?? []) {
      if (task.home !== "local") continue;
      const epicId = task.epic?.light?.id;
      if (epicId === undefined) continue;
      // The wire field is optional. Map membership means a known value,
      // so omit rows that say nothing.
      if (task.pinned === undefined) continue;
      readings.set(epicId, task.pinned);
    }
  }
  return readings;
}

/**
 * The queried host may miss local tasks owned elsewhere. A live session can
 * supply their home even without a mounted view. Without a session the tab
 * relies on the batch, whose settled misses remain unknown.
 */
export function overlayLocalHomedPinnedStates(
  queried: ReadonlyMap<string, TaskPinnedState>,
  localHomedEpicIds: ReadonlySet<string>,
  localPinReadings: ReadonlyMap<string, boolean>,
  localHomedHostIds: ReadonlyMap<string, string>,
): ReadonlyMap<string, TaskPinnedState> {
  // Identity preserved when there is nothing to overlay, so the common case
  // does not hand consumers a fresh map every render.
  if (localHomedEpicIds.size === 0) return queried;
  const overlaid = new Map(queried);
  for (const epicId of localHomedEpicIds) {
    const resolved = overlaid.get(epicId);
    const localReading = localPinReadings.get(epicId);
    // 1. The session identifies local storage regardless of the host asked.
    // 2. The owner's durable pin wins because the cloud has no local row.
    //    Fall back to the queried value when the list has no reading.
    // 3. If neither answered, pinnedKnown stays false and the menu must
    //    treat the filler as unavailable.
    const pinned = localReading ?? resolved?.pinned ?? false;
    overlaid.set(epicId, {
      pinned,
      home: "local",
      // 4. `hostId` - from the SESSION, the only source that still knows which
      //    machine. Absent when the session has no serving host, which the pin
      //    gate then refuses rather than sending to the window's host.
      hostId: localHomedHostIds.get(epicId) ?? null,
      // `resolved?.pinnedKnown`, not `resolved !== undefined`: the batch now
      // also carries an UNANSWERED entry for an id it settled without
      // resolving, and that entry's `pinned` is filler exactly like ours.
      pinnedKnown: localReading !== undefined || resolved?.pinnedKnown === true,
    });
  }
  return overlaid;
}

function standInSupplies(
  chunk: ReadonlySet<string>,
  resolved: ReadonlyMap<string, TaskPinnedState>,
  epicId: string,
): boolean {
  return chunk.has(epicId) && !resolved.has(epicId);
}

/**
 * Leave misses absent while pending, fetching or using a placeholder. Mark
 * settled misses unknown so the menu stops spinning and retries on open.
 * Infinite freshness can leave misses cached.
 */
export function combineTaskPinnedStateResults(
  results: ReadonlyArray<
    Pick<
      UseQueryResult<GetTaskContextsResponse, HostRpcError>,
      "data" | "status" | "isFetching" | "isPlaceholderData"
    >
  >,
  requestedTaskIds: ReadonlyArray<ReadonlyArray<string>>,
): ReadonlyMap<string, TaskPinnedState> {
  if (results.length === 0) return EMPTY_TASK_PINNED_STATES;
  const pinnedStates = new Map<string, TaskPinnedState>();
  // A stand-in (a re-chunked query's cached answers) fills only ids of its own
  // chunk that no current answer resolved: an id that moved to a chunk which
  // has answered reads that answer.
  const answeredFirst = [
    ...results.flatMap((result, index) =>
      result.isPlaceholderData ? [] : [{ result, index }],
    ),
    ...results.flatMap((result, index) =>
      result.isPlaceholderData ? [{ result, index }] : [],
    ),
  ];
  for (const { result, index } of answeredFirst) {
    if (result.data === undefined) continue;
    const chunk = new Set(requestedTaskIds[index] ?? []);
    // Absent (a pre-`@1.2` host, or one that predates the key) means the host
    // did not answer, so no id is marked local and the pin action keeps
    // exactly its released behaviour. An EMPTY array is a real answer: none.
    const localHomed = result.data.localHomedTaskIds;
    const localHomedSet =
      localHomed === undefined ? null : new Set<string>(localHomed);
    for (const resolution of Object.values(result.data.tasks)) {
      if (!isFoundTaskContext(resolution)) continue;
      const task = resolution.task;
      const epicId = task.epic?.light?.id;
      if (epicId === undefined) continue;
      if (
        result.isPlaceholderData &&
        !standInSupplies(chunk, pinnedStates, epicId)
      )
        continue;
      pinnedStates.set(epicId, {
        pinned: task.pinned ?? false,
        home: localHomedSet?.has(epicId) === true ? "local" : undefined,
        // A live local session can supply the missing host ID in the overlay.
        hostId: null,
        // The host RESOLVED this epic, so `pinned` is its answer. (`?? false`
        // above is the wire's absent-means-not-pinned, not a stand-in for a
        // missing host - a resolved task that omits the field is a real "not
        // pinned".)
        pinnedKnown: true,
      });
    }
  }
  results.forEach((result, index) => {
    // A placeholder can look settled even when the query cannot run.
    // Wait for the real batch before marking missing IDs unanswered.
    if (
      result.isFetching ||
      result.status === "pending" ||
      result.isPlaceholderData
    )
      return;
    for (const taskId of requestedTaskIds[index] ?? []) {
      if (pinnedStates.has(taskId)) continue;
      pinnedStates.set(taskId, {
        // Filler - `pinnedKnown: false` is what says so, and no consumer may
        // read "not pinned" out of it.
        pinned: false,
        home: undefined,
        hostId: null,
        pinnedKnown: false,
      });
    }
  });
  return pinnedStates;
}

function taskContextsResponseAnswers(
  response: GetTaskContextsResponse | undefined,
  epicId: string,
): boolean {
  if (response === undefined) return false;
  return Object.values(response.tasks).some(
    (resolution) =>
      isFoundTaskContext(resolution) &&
      resolution.task.epic?.light?.id === epicId,
  );
}

function taskContextsQueryAsksForChunk(
  queryKey: readonly unknown[],
  chunk: ReadonlyArray<string>,
): boolean {
  const params = queryKey[3];
  if (
    params === null ||
    typeof params !== "object" ||
    !("taskIds" in params) ||
    !Array.isArray(params.taskIds)
  ) {
    return false;
  }
  const taskIds: ReadonlyArray<unknown> = params.taskIds;
  return (
    taskIds.length === chunk.length &&
    taskIds.every((taskId, index) => taskId === chunk[index])
  );
}

/**
 * Whether a cached per-host pin-reading page carries this epic's population,
 * read off the key (`cloudQueryKeys.epicPinReading`: the sorted population sits
 * just before the trailing marker). A host's population holds only the epics
 * that host's live sessions own, so this alone selects the OWNING host's read.
 */
function pinReadingQueryAsksFor(
  queryKey: readonly unknown[],
  epicId: string,
): boolean {
  const population = queryKey[queryKey.length - 2];
  return Array.isArray(population) && population.includes(epicId);
}

/**
 * Retry on menu open so permanently omitted rows never trigger a poll.
 * Revisit only active queries whose cached result lacks this epic's
 * reading. Join in-flight requests and respect disabled queries.
 */
export function useRetryUnansweredTaskPinReading(
  epicIds: ReadonlyArray<string>,
): (epicId: string) => void {
  const queryClient = useQueryClient();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  // The same chunks `useEpicTaskPinnedStates` asks in, for the same ids. Read
  // when a menu opens, not closed over: the chunks change whenever the strip's
  // task list does, and a callback that changed with them would hand every
  // tab new props.
  const chunks = useMemo(() => taskPinReadingChunks(epicIds), [epicIds]);
  const chunksRef = useRef(chunks);
  useLayoutEffect(() => {
    chunksRef.current = chunks;
  }, [chunks]);
  return useCallback(
    (epicId: string) => {
      if (userId === null) return;
      const scope = { hostId: null, userId };
      // Prefer the owner's active local list over a window batch that
      // might spend a cloud request on a task owned elsewhere.
      const asksForPinReading = (query: Query): boolean =>
        epicPinReadingQueryKeyMatchesScope(query.queryKey, scope) &&
        pinReadingQueryAsksFor(query.queryKey, epicId);
      const stripChunk = chunksRef.current.find((chunk) =>
        chunk.includes(epicId),
      );
      const localHomed =
        queryClient
          .getQueryCache()
          .findAll({ type: "active", predicate: asksForPinReading }).length > 0;
      void queryClient.refetchQueries(
        {
          type: "active",
          predicate: localHomed
            ? (query) =>
                asksForPinReading(query) &&
                !combineLocalPinReadings([
                  {
                    data: queryClient.getQueryData<ListTasksResponse>(
                      query.queryKey,
                    ),
                  },
                ]).has(epicId)
            : (query) =>
                stripChunk !== undefined &&
                epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope) &&
                taskContextsQueryAsksForChunk(query.queryKey, stripChunk) &&
                !taskContextsResponseAnswers(
                  queryClient.getQueryData<GetTaskContextsResponse>(
                    query.queryKey,
                  ),
                  epicId,
                ),
        },
        { cancelRefetch: false },
      );
    },
    [queryClient, userId],
  );
}

/**
 * Share exact sorted chunks with the retry predicate. Matching on one
 * ID alone would refetch unrelated title lookups for the same user.
 */
export function taskPinReadingChunks(
  epicIds: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<string>> {
  return chunkTaskIds(
    [...new Set(epicIds)].sort((left, right) => left.localeCompare(right)),
  );
}

/**
 * `unknown` reasons that are an ANSWER about access rather than a failure to
 * answer: the account lost the task, or was never shown it. Keeping an earlier
 * `found` over one of these would leave a live Pin control on a task the
 * account can no longer write, so they replace it like `confirmed-absent`.
 */
const ACCESS_ANSWER_REASONS: ReadonlySet<TaskContextUnknownReason> =
  new Set<TaskContextUnknownReason>(["denied", "not-found-or-not-permitted"]);

export function keepAnsweredOverTransientUnknown(
  previous: unknown,
  incoming: unknown,
): unknown {
  if (!isTaskContextsResponse(previous) || !isTaskContextsResponse(incoming)) {
    return incoming;
  }
  let tasks: Record<string, TaskContextResolution> | null = null;
  for (const [taskId, resolution] of Object.entries(incoming.tasks)) {
    // Typed as possibly absent: a record index is, whatever the record's type
    // says, and `isFoundTaskContext` takes the absence.
    const earlier: TaskContextResolution | undefined = previous.tasks[taskId];
    if (
      resolution.status !== "unknown" ||
      ACCESS_ANSWER_REASONS.has(resolution.reason) ||
      !isFoundTaskContext(earlier)
    ) {
      continue;
    }
    tasks ??= { ...incoming.tasks };
    tasks[taskId] = earlier;
  }
  return tasks === null ? incoming : { ...incoming, tasks };
}

function isTaskContextsResponse(
  value: unknown,
): value is GetTaskContextsResponse {
  return (
    value !== null &&
    typeof value === "object" &&
    "tasks" in value &&
    value.tasks !== null &&
    typeof value.tasks === "object"
  );
}

export function chunkTaskIds(
  ids: ReadonlyArray<string>,
): ReadonlyArray<ReadonlyArray<string>> {
  return Array.from(
    { length: Math.ceil(ids.length / GET_TASK_CONTEXTS_MAX_IDS) },
    (_value, index) =>
      ids.slice(
        index * GET_TASK_CONTEXTS_MAX_IDS,
        (index + 1) * GET_TASK_CONTEXTS_MAX_IDS,
      ),
  );
}

import type { AccountContext } from "@traycer/protocol/common/schemas";
import type { RequestOfMethod } from "@traycer-clients/shared/host-transport/host-messenger";
import type { ResolveArtifactByPathRequest } from "@traycer/protocol/host/epic/unary-schemas";
import type { WorkspaceReadFileRequest } from "@traycer/protocol/host/workspace/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { VersionedRpcRegistry } from "@traycer/protocol/framework";
import type { PlainTerminalScope } from "@traycer/protocol/host/terminal/plain-schemas";

const EPIC_TASK_CONTEXTS_METHOD = "epic.getTaskContexts" as const;
const EPIC_LIST_PINNED_METHOD = "epic.listPinned" as const;

export const hostQueryKeys = {
  base: () => ["host"] as const,
  scope: (hostId: string | null) =>
    hostId === null
      ? hostQueryKeys.base()
      : ([...hostQueryKeys.base(), hostId] as const),
  methodScope: <Method extends string>(hostId: string | null, method: Method) =>
    [...hostQueryKeys.scope(hostId), method] as const,
  /**
   * Whether `queryKey` is a `method` key under ANY host scope - the
   * `predicate` form of `methodScope` for a fact that is not one host's. A
   * key built with a null host has the method at index 1, a host-bound key at
   * index 2; a host id is never a method name, so both slots are tested.
   */
  matchesMethodOnAnyHost: (queryKey: readonly unknown[], method: string) =>
    queryKey[0] === "host" &&
    (queryKey[1] === method || queryKey[2] === method),
  /**
   * Whether `queryKey` reads `method` for the task `epicId`, on any host:
   * the params after the method name the task.
   */
  matchesTaskMethodOnAnyHost: (
    queryKey: readonly unknown[],
    method: string,
    epicId: string,
  ): boolean => {
    if (!hostQueryKeys.matchesMethodOnAnyHost(queryKey, method)) return false;
    const params = queryKey[queryKey.indexOf(method) + 1];
    return (
      typeof params === "object" &&
      params !== null &&
      "epicId" in params &&
      params.epicId === epicId
    );
  },
  method: <
    Registry extends VersionedRpcRegistry,
    Method extends keyof Registry & string,
  >(
    hostId: string | null,
    method: Method,
    params: RequestOfMethod<Registry, Method>,
  ) => [...hostQueryKeys.scope(hostId), method, params] as const,
  browserCatalog: (
    hostId: string | null,
    epicId: string,
    userId: string | null,
  ) =>
    [
      ...hostQueryKeys.method<HostRpcRegistry, "browser.catalog.read">(
        hostId,
        "browser.catalog.read",
        { epicId },
      ),
      userId,
    ] as const,
  simulatorCatalog: (
    hostId: string | null,
    epicId: string,
    userId: string | null,
  ) =>
    [
      ...hostQueryKeys.method<HostRpcRegistry, "simulator.catalog.read">(
        hostId,
        "simulator.catalog.read",
        { epicId },
      ),
      userId,
    ] as const,
  /**
   * One machine's simulator devices and instances, as the palette and the
   * mobile switcher list them across several machines at once.
   *
   * Under the `simulator.instances` METHOD scope, not the host's alone, so the
   * invalidations the simulator mutations already send reach this derived
   * entry by prefix: the instance open's `onSettled`, and the power-off,
   * shutdown, keep-running and simulators-switch `invalidateMethods` all
   * sweep that method, with `simulator.list` - the read's other input - in
   * the same set. Keyed under the host scope alone, the entry outlived every
   * one of them for the 60 s freshness window.
   *
   * `simulatorVerbsV11` is the negotiated gate that DECIDED the cached shape:
   * a `@1.1` host's entry holds `simulator.instances` rows, a `@1.0` host's
   * holds the stand-in minted from its booted devices. In the key, so a
   * renegotiation that moves the gate is a different entry rather than a
   * reinterpretation of this one.
   */
  simulatorInventory: (
    hostId: string,
    epicId: string,
    simulatorVerbsV11: boolean,
  ) =>
    [
      ...hostQueryKeys.methodScope(hostId, "simulator.instances"),
      "inventory",
      epicId,
      simulatorVerbsV11,
    ] as const,
  plainTerminals: (hostId: string, scope: PlainTerminalScope) =>
    hostQueryKeys.method<HostRpcRegistry, "terminal.plain.list">(
      hostId,
      "terminal.plain.list",
      { scope },
    ),
  /**
   * Named alias for the imperative `epic.resolveArtifactByPath` read so the key
   * stays discoverable at the call site. A click resolving an artifact-shaped
   * markdown link fires this via `queryClient.fetchQuery`; keying on
   * `{ epicId, filePath }` dedupes repeated clicks on the same link and reuses
   * the cached id within the stale window. Delegates to the generic `method`
   * builder so the key shape is defined in exactly one place (CL-10).
   */
  resolveArtifactByPath: (
    hostId: string | null,
    params: ResolveArtifactByPathRequest,
  ) =>
    hostQueryKeys.method<HostRpcRegistry, "epic.resolveArtifactByPath">(
      hostId,
      "epic.resolveArtifactByPath",
      params,
    ),
  /**
   * Named alias for the imperative `workspace.readFile` existence probe a
   * relative chat markdown link fires per candidate root - keyed on
   * `{ workspacePath, filePath, maxBytes }` so the probe (small `maxBytes`)
   * and the preview tile's full read (large `maxBytes`) never collide on the
   * same cache slot. Delegates to the generic `method` builder (CL-10).
   */
  readWorkspaceFile: (
    hostId: string | null,
    params: WorkspaceReadFileRequest,
  ) =>
    hostQueryKeys.method<HostRpcRegistry, "workspace.readFile">(
      hostId,
      "workspace.readFile",
      params,
    ),
  /**
   * Named alias for the Traycer-sourced `host.getRateLimitUsage` aperture
   * call (`{ accountContext }`, no `providerId`) - distinct from the
   * per-provider pull's `{ accountContext, providerId }` key. Centralized so
   * the header popover and its tests can't drift on this key's shape.
   */
  traycerRateLimitUsage: (
    hostId: string | null,
    accountContext: AccountContext,
  ) =>
    hostQueryKeys.method<HostRpcRegistry, "host.getRateLimitUsage">(
      hostId,
      "host.getRateLimitUsage",
      { accountContext, profileId: null },
    ),
  /**
   * The Sweep dialog's act-time candidate probe: a composed fetch (un-probed
   * base walk to find the selected Tasks' paths, then a selection-mode
   * `forceRefresh` enrichment of exactly those paths). `epicKey` is the
   * sorted, comma-joined selection, so the same set reuses one slot whatever
   * the click order. Selection-scoped and deliberately OUTSIDE
   * the `worktree.listAllForHost` method scope: the forced probe itself makes
   * the host publish a `worktree.changed` burst, and the client's blanket
   * listing invalidation (refetchType "active") would refetch this very query
   * while the dialog is open - re-probing its own just-settled proof and
   * flashing the candidate list back to "Checking…". External invalidation
   * buys it nothing anyway: `staleTime: 0` already re-proves on every open.
   */
  sweepWorktreeCandidates: (hostId: string | null, epicKey: string) =>
    [
      ...hostQueryKeys.scope(hostId),
      "worktree.sweepCandidates",
      epicKey,
    ] as const,
  sweepWorktreeHolders: (hostId: string | null, worktreePath: string) =>
    [
      ...hostQueryKeys.scope(hostId),
      "worktree.listHolders",
      worktreePath,
    ] as const,
  /**
   * Named alias for `host.usage.summary` (Usage page + epic cost badge).
   * Keyed on the full request (`timezone`/`windowDays`/`epicId`), so the
   * window picker, metric toggle's underlying data, and the epic-scoped
   * badge each land on their own cache slot without hand-building the key.
   */
  usageSummary: (
    hostId: string | null,
    params: RequestOfMethod<HostRpcRegistry, "host.usage.summary">,
  ) =>
    hostQueryKeys.method<HostRpcRegistry, "host.usage.summary">(
      hostId,
      "host.usage.summary",
      params,
    ),
  /**
   * The account auto-mode policy read, for ONE viewer.
   *
   * `useAutoPolicyQuery` passes `cacheKeyIdentity: [viewerUserId]` because the
   * record is ACCOUNT-owned while the key is host-shaped, and without the
   * viewer segment a signed-out user's policy is served synchronously to
   * whoever signs in next. This builder is the write side of that partition:
   * `autoPolicy.set` folds its response into the read cache, and a
   * `setQueriesData` on the bare method scope is a PREFIX match, so it would
   * write the new body into every viewer's entry under this host - re-opening
   * the same leak through the other door, with the saver's prose landing in the
   * previous account's cached policy.
   *
   * Shape mirrors what `useHostQuery` produces (`epicTaskContexts` above is the
   * same arrangement): `["host", hostId, method, params, userId]`, with the
   * `{}` params `AUTO_POLICY_GET_PARAMS` sends. Keep the two in step - nothing
   * type-checks a key against the hook that builds it.
   */
  autoPolicyForViewer: (hostId: string | null, userId: string) =>
    [
      ...hostQueryKeys.method<HostRpcRegistry, "autoPolicy.get">(
        hostId,
        "autoPolicy.get",
        {},
      ),
      userId,
    ] as const,
  /**
   * The account chat auto-archive read, for ONE viewer - the write side of
   * `useChatAutoArchivePolicyQuery`'s viewer partition, for the reason
   * `autoPolicyForViewer` above gives: a write-through on the bare method scope
   * is a prefix match and would land in every viewer's entry under the host.
   *
   * `["host", hostId, method, params, userId]` with the `{}` params
   * `CHAT_AUTO_ARCHIVE_GET_PARAMS` sends. Keep the two in step.
   */
  chatAutoArchiveForViewer: (hostId: string | null, userId: string) =>
    [
      ...hostQueryKeys.method<HostRpcRegistry, "chatAutoArchive.get">(
        hostId,
        "chatAutoArchive.get",
        {},
      ),
      userId,
    ] as const,
  /**
   * One named host's binding as the account peer reads it (`environment.binding.read`),
   * for ONE viewer - the shape `useHostQuery` produces with
   * `cacheKeyIdentity: [viewerUserId]`: `["host", servingHostId, method,
   * { hostId }, userId]`. The binding is the account's view of the host, so
   * the viewer segment keeps one account's answer from serving the next, and
   * a bind's write-through lands in the binder's entry only.
   */
  environmentBindingForViewer: (
    servingHostId: string,
    hostId: string,
    userId: string,
  ) =>
    [
      ...hostQueryKeys.method<HostRpcRegistry, "environment.binding.read">(
        servingHostId,
        "environment.binding.read",
        { hostId },
      ),
      userId,
    ] as const,
  /**
   * Batch task-context title lookup (`epic.getTaskContexts`). Key shape matches
   * what `useHostQuery` / `useHostQueries` produce for that method with
   * `cacheKeyIdentity: userId`: `["host", hostId, method, { taskIds }, userId]`.
   * Callers must pass a sorted `taskIds` array for stable cache identity.
   */
  epicTaskContexts: (
    hostId: string | null,
    userId: string,
    taskIds: readonly string[],
  ) =>
    [
      ...hostQueryKeys.method<
        HostRpcRegistry,
        typeof EPIC_TASK_CONTEXTS_METHOD
      >(hostId, EPIC_TASK_CONTEXTS_METHOD, { taskIds: [...taskIds] }),
      userId,
    ] as const,
};

/**
 * The params slot of the task list's own read of one host's open tasks
 * (`taskListReadKey`): one entry per host and account, whatever tasks it
 * asks about, so its answer is only ever its own latest.
 */
const TASK_LIST_READ_PARAMS = { taskList: true } as const;

/**
 * The task list's read of `hostId`'s open tasks for `userId`. Under the
 * method's scope, so whatever invalidates or patches every task-contexts
 * entry (a home change, a rename) reaches it too.
 */
export function taskListReadKey(hostId: string, userId: string) {
  return [
    ...hostQueryKeys.methodScope(hostId, EPIC_TASK_CONTEXTS_METHOD),
    TASK_LIST_READ_PARAMS,
    userId,
  ] as const;
}

/** Whether `queryKey` is the task list's read of a host (`taskListReadKey`). */
export function isTaskListReadKey(queryKey: readonly unknown[]): boolean {
  const params = queryKey[3];
  return (
    isEpicTaskContextsQueryKey(queryKey) &&
    typeof params === "object" &&
    params !== null &&
    "taskList" in params
  );
}

const CHAT_RECORDS_METHOD = "epic.listChatRecords";

/**
 * Whether `queryKey` is a task's own `epic.listChatRecords` read, on any host:
 * the whole list (no `select`) or its unarchived rows. Another `select` (a
 * title search page, an archive page, rows by id) answers a part of the list,
 * so nothing that stands for the task's list (its refresh after a mutation,
 * the recovery from a lost access) reads or replays it.
 */
export function isPrimaryChatRecordsRead(
  queryKey: readonly unknown[],
): boolean {
  if (!hostQueryKeys.matchesMethodOnAnyHost(queryKey, CHAT_RECORDS_METHOD)) {
    return false;
  }
  const params = queryKey[queryKey[1] === CHAT_RECORDS_METHOD ? 2 : 3];
  if (typeof params !== "object" || params === null) return false;
  if (!("select" in params) || params.select === undefined) return true;
  const select = params.select;
  return (
    typeof select === "object" &&
    select !== null &&
    "kind" in select &&
    select.kind === "unarchived"
  );
}

/** Marks a task chip's own lookup apart from the shared title batches. */
export const TASK_REFERENCE_LOOKUP_TAG = "task-reference";

/** The task a chip's own lookup key reads; `null` for any other key. */
export function taskReferenceLookupTaskId(
  queryKey: readonly unknown[],
): string | null {
  if (
    !isEpicTaskContextsQueryKey(queryKey) ||
    queryKey[5] !== TASK_REFERENCE_LOOKUP_TAG
  ) {
    return null;
  }
  const params = queryKey[3];
  if (params === null || typeof params !== "object" || !("taskIds" in params)) {
    return null;
  }
  const taskIds: unknown = params.taskIds;
  return Array.isArray(taskIds) && typeof taskIds[0] === "string"
    ? taskIds[0]
    : null;
}

/**
 * True for any `epic.getTaskContexts` host query key (any host / user / id set).
 * Used by rename write-through to find batch-title cache entries to patch.
 */
export function isEpicTaskContextsQueryKey(
  queryKey: readonly unknown[],
): boolean {
  return queryKey[0] === "host" && queryKey[2] === EPIC_TASK_CONTEXTS_METHOD;
}

/**
 * True for any host-bound `epic.listPinned` query key:
 * `["host", servingHostId, "epic.listPinned", params, userId]`.
 */
export function isEpicListPinnedQueryKey(
  queryKey: readonly unknown[],
): boolean {
  return queryKey[0] === "host" && queryKey[2] === EPIC_LIST_PINNED_METHOD;
}

/** The same viewer/task inventory may have been read through several hosts. */
export function isBrowserCatalogQueryKey(
  queryKey: readonly unknown[],
  userId: string,
  epicId: string,
): boolean {
  const methodIndex = queryKey[1] === "browser.catalog.read" ? 1 : 2;
  const params = queryKey[methodIndex + 1];
  return (
    queryKey[0] === "host" &&
    queryKey[methodIndex] === "browser.catalog.read" &&
    typeof params === "object" &&
    params !== null &&
    "epicId" in params &&
    params.epicId === epicId &&
    queryKey[methodIndex + 2] === userId
  );
}

/** The same viewer/task simulator catalog may have been read through several hosts. */
export function isSimulatorCatalogQueryKey(
  queryKey: readonly unknown[],
  userId: string,
  epicId: string,
): boolean {
  const methodIndex = queryKey[1] === "simulator.catalog.read" ? 1 : 2;
  const params = queryKey[methodIndex + 1];
  return (
    queryKey[0] === "host" &&
    queryKey[methodIndex] === "simulator.catalog.read" &&
    typeof params === "object" &&
    params !== null &&
    "epicId" in params &&
    params.epicId === epicId &&
    queryKey[methodIndex + 2] === userId
  );
}

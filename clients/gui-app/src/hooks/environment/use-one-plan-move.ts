import {
  checkComputerPlan,
  currentComputerAddress,
  executionFloor,
  placementUnchanged,
  computerMethod,
  type ComputerAddress,
} from "./computer-placement";
import { scopedIdentity } from "./scoped-authn";
import {
  afterPlacement,
  retirePlacementRead,
} from "@/lib/query/placement-read";
import { invalidateListAfterMutation } from "@/lib/list-reads";
import { useCallback, useEffect } from "react";
import {
  queryOptions,
  useQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { EnvironmentCloud } from "@traycer-clients/shared/environment/environment-cloud";
import {
  OnePlanMoveAcceptanceAmbiguousError,
  OnePlanMovePlacedElsewhereError,
  OnePlanMovePlanStaleError,
  readOnePlanMovePlan,
  readOnePlanMoveVerdict,
  type OnePlanMoveIntent,
  type OnePlanMoveVerdict,
  recordOnePlanMoveAcceptance,
  type OnePlanMovePlan,
  type OnePlanMoveTarget,
} from "@traycer-clients/shared/environment/one-plan-move";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { MoveDirection } from "@traycer/protocol/environment/move-plan";
import type {
  EnvironmentMoveExecuteProfileMode,
  EnvironmentMoveExecuteResponse,
  EnvironmentMoveProfileSignInChoice,
} from "@traycer/protocol/host/environment/move-contracts";
import type {
  EnvironmentStatusResponseV14,
  EnvironmentMoveProfileResult,
} from "@traycer/protocol/host/environment-schemas";
import { resolveHostName } from "@/components/settings/host-scope/host-scope-model";
import type { HostScopeStatus } from "@/components/settings/host-scope/host-scope-status";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import { hostOverrideQueryKeys } from "@/lib/query-keys/host-override-keys";
import { refreshComputerPlacementReads } from "@/hooks/environment/environment-host-list-key";
import { hostEnvironmentBindingQueryKey } from "@/hooks/environment/use-host-environment-bindings-query";
import {
  invalidateEnvironmentReads,
  useEnvironmentCloud,
} from "@/hooks/environment/use-environment-cloud";
import { useHostDirectoryEntryForHostId } from "@/hooks/host/use-host-client-for-host-id";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostMethodSupport } from "@/hooks/host/use-host-supports-method";
import { useEnvironmentStatusQuery } from "@/hooks/environment/use-environment-status-lifecycle";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { signInReadMeta } from "@/lib/auth/sign-in-moves";
import { requestFleetRefresh } from "@/lib/host/fleet-refresh";
import { UNNAMED_HOST_LABEL } from "@/lib/host/host-name";
import { noteHostMembershipChanged } from "@/lib/host/local-admission-invalidation";
import { isUnknownOutcomeTransportFailure } from "@/lib/host-error-toast";
import { useHostBinding, type HostRpcRegistry } from "@/lib/host";
import { authQueryKeys, hostQueryKeys } from "@/lib/query-keys";
import { onePlanMoveKeys } from "@/lib/query-keys/one-plan-move-keys";
import { useRunnerHost } from "@/providers/use-runner-host";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type {
  MoveDestination,
  OpenMoveDialogArgs,
} from "@/stores/settings/one-plan-move-store";

const UNNAMED_COMPUTER = "this computer";
/** authn's `hostVersion` for a computer whose version this app has not read. */
const UNKNOWN_HOST_VERSION = "unknown";

/** The route a move takes from where the host is to where it goes; null for no move. */
export function moveDirectionOf(
  from: OpenMoveDialogArgs["from"],
  to: MoveDestination,
): MoveDirection | null {
  switch (from) {
    case "local":
      if (to.kind === "personal") return "local_to_personal";
      return to.kind === "team" ? "local_to_team" : null;
    case "personal":
      if (to.kind === "local") return "personal_to_local";
      if (to.kind === "team") return "personal_to_team";
      return to.environmentId === undefined ? null : "personal_to_personal";
    case "team":
      if (to.kind === "local") return "team_to_local";
      return to.kind === "team" ? "team_to_team" : "team_to_personal";
  }
}

/** The host as the move sheet names it: the registry's name, then the directory label. */
export function useMoveHost(hostId: string): {
  readonly hostName: string;
  readonly hostVersion: string;
  readonly currentTeamId: string | null;
} {
  const entry = useHostDirectoryEntryForHostId(hostId);
  const item =
    useRegisteredHosts().data?.hosts.find((host) => host.hostId === hostId) ??
    null;
  const name = resolveHostName(hostId, entry, item);
  const version = entry?.version ?? null;
  const currentTeamId = item?.owner?.kind === "team" ? item.owner.id : null;
  return {
    hostName: name === UNNAMED_HOST_LABEL ? UNNAMED_COMPUTER : name,
    hostVersion:
      version === null || version.length === 0 ? UNKNOWN_HOST_VERSION : version,
    currentTeamId,
  };
}

/**
 * How the dialog reviews a move:
 * - `live`: the host answers `host.effectiveSettings.read` and runs
 *   `environment.move.execute@1.0`; authn plans from its snapshot.
 * - `stored`: a team computer that cannot answer leaves its team from authn
 *   alone, planned from the team's stored settings.
 * - `legacy`: an older host moving between Local and Personal, on that
 *   route's earlier dialog.
 * - `needs_update`: an older host on any other route.
 * - `waiting`: nothing is known of the host's methods yet.
 * - `unreachable`: the host cannot be reached, and the route needs it.
 */
export type OnePlanMoveMode =
  | "live"
  | "stored"
  | "legacy"
  | "needs_update"
  | "waiting"
  | "unreachable";

export function onePlanMoveMode(input: {
  readonly direction: MoveDirection;
  readonly readsSnapshot: boolean | null;
  readonly executes: boolean | null;
  readonly scopeStatus: HostScopeStatus;
}): OnePlanMoveMode {
  const { direction, readsSnapshot, executes, scopeStatus } = input;
  // A handshake outlives the connection. Only a Team to Local claim
  // can be reviewed from stored settings.
  const away = scopeStatus === "unreachable" || scopeStatus === "vanished";
  if (away && direction === "team_to_local") return "stored";
  if (readsSnapshot === true && executes === true)
    return away ? "unreachable" : "live";
  const known = readsSnapshot !== null && executes !== null;
  if (direction === "team_to_local") return known ? "stored" : "waiting";
  if (known)
    return direction === "local_to_personal" ||
      direction === "personal_to_local"
      ? "legacy"
      : "needs_update";
  return away ? "unreachable" : "waiting";
}

export function useOnePlanMoveMode(
  hostId: string,
  direction: MoveDirection,
  scopeStatus: HostScopeStatus,
): OnePlanMoveMode {
  const readsSnapshot = useHostMethodSupport(
    hostId,
    "host.effectiveSettings.read",
  );
  const executes = useHostMethodSupport(hostId, "environment.move.execute");
  return onePlanMoveMode({ direction, readsSnapshot, executes, scopeStatus });
}

/** The plan authn returned, with the target it was asked for: Confirm sends both back. */
export interface OnePlanMoveReading {
  readonly address?: ComputerAddress;
  readonly plan: OnePlanMovePlan;
  readonly target: OnePlanMoveTarget;
}

interface PlanRead {
  readonly address?: ComputerAddress;
  readonly hostId: string;
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly direction: MoveDirection;
  readonly targetTeamId: string | null;
  readonly source: "live" | "stored";
  readonly isThisHost: boolean;
  readonly opening: number;
  readonly reviewing: boolean;
}

// First start's applying stage waits for its first received snapshot. Older
// hosts can keep reporting that stage after the store has finished the work.
export function setupFinishedApplying(
  status: EnvironmentStatusResponseV14,
): boolean {
  return (
    status.setup?.stage === "applying" &&
    status.setup.state === "running" &&
    status.moveDestination === null &&
    (status.move === null || status.move.state === "done") &&
    status.pendingUploads.length === 0 &&
    status.receivedRevision !== null &&
    status.desiredRevision === status.receivedRevision &&
    status.appliedRevision === status.receivedRevision &&
    status.items.every((item) => item.status !== "pending")
  );
}

function useSourceSetup(args: PlanRead) {
  const { hostId, client, source } = args;
  const supported = useHostMethodSupport(hostId, "environment.status");
  const status = useEnvironmentStatusQuery(hostId, {
    client,
    options: {
      enabled: args.reviewing && source === "live" && supported === true,
      poll: true,
    },
  });
  const liveStatus = status.isEnabled && status.isSuccess ? status.data : null;
  const applying =
    status.isEnabled &&
    (status.isLoading ||
      (liveStatus?.setup?.state === "running" &&
        !setupFinishedApplying(liveStatus)));
  return { liveStatus, applying };
}

/**
 * authn's plan for this move (`move-plan`), from the host's own snapshot
 * (`live`) or from the team's stored settings (`stored`). A live source can
 * still be applying its previous move when this review opens.
 */
export function useOnePlanMovePlanQuery(args: PlanRead) {
  const { hostId, client, direction, targetTeamId, source, isThisHost } = args;
  const { liveStatus, applying } = useSourceSetup(args);
  const cloud = useEnvironmentCloud();
  const viewerId = useCloudChatViewerId();
  const authorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );
  const { address } = args;
  const baseKey = onePlanMoveKeys.plan({
    viewerId,
    hostId,
    direction,
    targetTeamId,
    source,
    isThisHost,
    opening: args.opening,
  });
  const queryKey = address
    ? [
        ...baseKey,
        address.identity.actingEnvironmentId,
        address.binding,
        address.destination?.id,
        address.identity.directory,
      ]
    : baseKey;
  const { refetch: readFacts, entryHash: factsHash } = useHostQuery<
    HostRpcRegistry,
    "environment.previewLocalFacts"
  >({
    client: address && source === "live" ? client : null,
    method: "environment.previewLocalFacts",
    params: {
      environmentId: address?.source.id ?? "",
      subject: { kind: "computer" },
    },
    requiredHostMethodVersion: () => ({
      method: "environment.previewLocalFacts",
      version: { major: 1, minor: 0 },
    }),
    cacheKeyIdentity: queryKey,
    options: { enabled: false, gcTime: 0, retry: false },
  });
  // Only the plan read drives this query. Every retry needs a new snapshot
  // and an invalidation must never independently replace a reviewed snapshot.
  const { refetch: readSnapshot, entryHash } = useHostQuery<
    HostRpcRegistry,
    "host.effectiveSettings.read"
  >({
    client: source === "live" ? client : null,
    method: "host.effectiveSettings.read",
    params: {},
    cacheKeyIdentity: queryKey,
    options: {
      enabled: false,
      gcTime: 0,
      retry: false,
    },
  });
  const planQuery = useQuery(
    // The key names the viewer and the exact host read for this opening.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<OnePlanMoveReading>({
      queryKey,
      meta: signInReadMeta(viewerId, null),
      queryFn: async (context) => {
        if (cloud === null) throw new Error("Sign in to move this computer.");
        const operation = cloud();
        if (address && !currentComputerAddress(address, source === "live"))
          throw new Error("Could not read what this move changes.");
        const snapshot = async () => {
          if (source !== "live") return null;
          const { signal } = context;
          const entry = context.client.getQueryCache().get(entryHash);
          const before = entry?.state.dataUpdateCount ?? 0;
          const result = await readSnapshot();
          signal.throwIfAborted();
          if (result.isError) throw result.error;
          if (
            !result.isSuccess ||
            !entry ||
            entry.state.dataUpdateCount <= before
          )
            throw new Error("Could not read what this move changes.");
          return result.data;
        };
        const sourceSnapshot = await snapshot();
        const liveActivity = async () => {
          if (!address || source === "stored") return {};
          const { binding } = address;
          if (
            !sourceSnapshot ||
            sourceSnapshot.hostId !== binding.hostId ||
            sourceSnapshot.environmentId !== binding.boundEnvironmentId ||
            sourceSnapshot.sharingGeneration !== binding.sharingGeneration ||
            sourceSnapshot.bindingKind !== binding.mode
          )
            throw new OnePlanMovePlacedElsewhereError(
              binding.boundEnvironmentId,
            );
          const entry = context.client.getQueryCache().get(factsHash);
          const before = entry?.state.dataUpdateCount ?? 0;
          const facts = await readFacts();
          context.signal.throwIfAborted();
          if (
            !facts.isSuccess ||
            !entry ||
            entry.state.dataUpdateCount <= before
          )
            throw new Error("Could not read what this move changes.");
          const { activeTurns } = facts.data;
          if (activeTurns === null)
            throw new Error("This computer must be online for this move.");
          if (activeTurns > 0) throw new Error("Still working.");
          return { activeTurns };
        };
        const target: OnePlanMoveTarget = {
          direction,
          targetEnvironmentId: address?.destination?.id ?? null,
          ...(await liveActivity()),
          targetTeamId,
          sourceSnapshot,
          isThisHost,
        };
        if (address && !currentComputerAddress(address, source === "live"))
          throw new Error("Could not read what this move changes.");
        const plan = await readOnePlanMovePlan(operation, hostId, target);
        if (address) checkComputerPlan(address, target, plan);
        return { plan, target, address };
      },
      // A status transition must never retry a failed plan. Its explicit
      // stale/error handlers own the next read.
      enabled: (query) =>
        query.state.status !== "error" &&
        !applying &&
        cloud !== null &&
        viewerId.length > 0 &&
        authorized &&
        (source === "stored" || client !== null),
      staleTime: Number.POSITIVE_INFINITY,
      gcTime: 0,
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
    }),
  );
  const checking = useReviewSnapshot({
    client: source === "live" ? client : null,
    queryKey,
    planQuery,
    status: applying ? null : liveStatus,
  });
  const loading = applying || checking;
  return {
    planQuery,
    loading: planQuery.isPending || loading,
    reviewReady:
      planQuery.isSuccess && planQuery.fetchStatus === "idle" && !loading,
  };
}

function useReviewSnapshot(input: {
  readonly client: HostClient<HostRpcRegistry> | null;
  readonly queryKey: readonly unknown[];
  readonly planQuery: UseQueryResult<OnePlanMoveReading>;
  readonly status: EnvironmentStatusResponseV14 | null;
}): boolean {
  const { client, queryKey, planQuery, status: liveStatus } = input;
  // Sample again after planning and when the source applies another
  // revision. A status poll with identical revisions costs no snapshot.
  const snapshot = planQuery.data?.target.sourceSnapshot;
  const check = useHostQuery<HostRpcRegistry, "host.effectiveSettings.read">({
    client,
    method: "host.effectiveSettings.read",
    params: {},
    cacheKeyIdentity: [
      ...queryKey,
      "review",
      planQuery.data?.plan.planId,
      liveStatus?.sharingGeneration,
      liveStatus?.receivedRevision,
      liveStatus?.appliedRevision,
      liveStatus?.setup?.state,
    ],
    options: {
      enabled:
        liveStatus !== null &&
        !!snapshot &&
        planQuery.isSuccess &&
        !planQuery.isFetching,
      gcTime: 0,
      retry: false,
    },
  });
  const sourceChanged =
    check.isEnabled &&
    check.isSuccess &&
    check.data.snapshotHash !== snapshot?.snapshotHash;
  const reread = planQuery.refetch;
  useEffect(() => {
    if (sourceChanged) void reread({ cancelRefetch: false });
  }, [sourceChanged, reread]);
  return (check.isEnabled && check.isLoading) || sourceChanged;
}

function refreshMoveOverrides(
  queries: QueryClient,
  sourceEnvironmentId: string | null,
  targetEnvironmentId: string | null,
): void {
  for (const id of [sourceEnvironmentId, targetEnvironmentId]) {
    if (id === null) continue;
    const queryKey = hostOverrideQueryKeys.environment(id);
    // Invalidation alone can join a first read started before the commit.
    for (const query of queries.getQueryCache().findAll({ queryKey })) {
      void afterPlacement(query, () =>
        queries.invalidateQueries({ queryKey: query.queryKey, exact: true }),
      );
    }
  }
}

/**
 * A fresh closed verdict can retire a move on its own. Following a commit
 * also needs settled placement.
 */
export function useMoveVerdict(
  move: OnePlanMoveIntent,
  userId: string,
  enabled: boolean,
) {
  const cloud = useEnvironmentCloud();
  const queries = useQueryClient();
  const metadata = useAuthStore((state) => state.contextMetadata);
  const identity = scopedIdentity(metadata);
  const canRead =
    (!metadata?.directory && !metadata?.directoryIncomplete) ||
    (identity !== null &&
      identity.userId === userId &&
      computerMethod(identity, "scoped.host.settle"));
  const receipt = useQuery(
    // The key names the actor, computer and immutable acceptance.
    // eslint-disable-next-line @tanstack/query/exhaustive-deps
    queryOptions<OnePlanMoveVerdict>({
      queryKey: onePlanMoveKeys.verdict(userId, move.hostId, move.acceptanceId),
      meta: signInReadMeta(userId, null),
      enabled: enabled && canRead && cloud !== null,
      queryFn: async () =>
        cloud === null
          ? { kind: "waiting" }
          : readOnePlanMoveVerdict(cloud(), move),
      gcTime: 0,
      retry: false,
      refetchInterval: (query) =>
        query.state.data === undefined || query.state.data.kind === "waiting"
          ? 5000
          : false,
    }),
  );
  const committed =
    receipt.isFetchedAfterMount && receipt.data?.kind === "committed";
  useEffect(() => {
    if (committed)
      refreshMoveOverrides(
        queries,
        move.sourceEnvironmentId,
        move.targetEnvironmentId,
      );
  }, [committed, queries, move.sourceEnvironmentId, move.targetEnvironmentId]);
  return receipt;
}

export interface OnePlanMoveConfirm {
  readonly attemptId: string;
  readonly isCurrent: () => boolean;
  readonly onDispatch: (acceptanceId: string) => boolean;
  readonly reading: OnePlanMoveReading;
  readonly keptRowIds: readonly string[];
  readonly sourceEnvironmentId: string | null;
  readonly profileMode: EnvironmentMoveExecuteProfileMode | null;
  readonly profileSignIns: readonly EnvironmentMoveProfileSignInChoice[];
}

export interface PlacementQueryBaseline {
  readonly dataCount: number;
  readonly errorCount: number;
}

export type PlacementReadFence = ReadonlyMap<string, PlacementQueryBaseline>;

/**
 * What Confirm came to:
 * - `completed`: the plan was applied as reviewed.
 * - `lost`: the host took the move but its answer was lost (a restart or a
 *   relay drop), or answered conflict after the cloud committed it
 *   ({@link COMMITTED_CONFLICT_REASONS}); the progress dialog follows it from
 *   the host.
 * - `stale`: something the plan was read from changed; nothing was applied.
 * - `placed`: the source was refused or a stored claim may have committed.
 *   The dialog reads where the computer is now.
 * - `sign_ins_stale`: a staged Personal sign-in expired; nothing was applied.
 * - `conflict`: the host refused the move, or answered a conflict that does
 *   not say the cloud committed it.
 */
export type OnePlanMoveOutcome =
  | {
      readonly kind: "completed";
      readonly profileResults: readonly EnvironmentMoveProfileResult[];
    }
  | {
      readonly kind: "lost";
      readonly acceptanceId: string;
      readonly commitGeneration: number;
      /**
       * The host answered that the cloud committed the move (a committed
       * conflict reason); false when execute's answer itself was lost, and
       * the move may never have committed.
       */
      readonly commitKnown: boolean;
    }
  | { readonly kind: "stale" }
  | {
      readonly kind: "placed";
      /**
       * Non-null when an ambiguous `commitNow` acceptance requires fresh
       * post-acceptance catalog and host-list answers before deciding
       * placement.
       */
      readonly placementFence: PlacementReadFence | null;
    }
  | {
      readonly kind: "sign_ins_stale";
      readonly staleSignIns: NonNullable<
        EnvironmentMoveExecuteResponse["staleSignIns"]
      >;
    }
  | { readonly kind: "still_working" }
  | { readonly kind: "conflict" };

/**
 * The host's conflict reasons that answer after the cloud committed the move,
 * which this computer then finishes on its own: `owed` (a step the commit
 * promised is still owed and the host runs it again) and `not_followed` (the
 * follow into Personal did not land, and the next status read retries it).
 */
const COMMITTED_CONFLICT_REASONS: ReadonlySet<string> = new Set([
  "owed",
  "not_followed",
]);

interface ConfirmPress {
  readonly cloud: EnvironmentCloud | null;
  /** authn's idempotency key for this press, with the plan hash. */
  readonly attemptId: string;
}

async function confirmPlacement(
  cloud: EnvironmentCloud,
  confirm: OnePlanMoveConfirm,
  address: ComputerAddress,
) {
  const { target, plan } = confirm.reading;
  const live = target.sourceSnapshot !== null;
  if (
    (live && target.activeTurns !== 0) ||
    !currentComputerAddress(address, live) ||
    !(await placementUnchanged(cloud, address)) ||
    !confirm.isCurrent() ||
    !currentComputerAddress(address, live)
  )
    return false;
  checkComputerPlan(address, target, plan);
  return true;
}

function mayExecuteMove(confirm: OnePlanMoveConfirm, cloud: EnvironmentCloud) {
  const { address } = confirm.reading;
  return (
    confirm.isCurrent() &&
    cloud.onOriginSignIn() &&
    (!address || currentComputerAddress(address, true))
  );
}

/**
 * Confirm: records the person's acceptance of exactly the plan the review
 * shows (`move-acceptances`, which authn checks against the plan hash it
 * computes again), then has the host run it (`environment.move.execute`,
 * which commits only authn's stored operations). A team computer's claim
 * from stored settings commits in the acceptance itself. One request per
 * press.
 */
export function useOnePlanMoveConfirmMutation(args: {
  readonly hostId: string;
  readonly hostVersion: string;
  readonly client: HostClient<HostRpcRegistry> | null;
}): UseMutationResult<OnePlanMoveOutcome, Error, OnePlanMoveConfirm> {
  const { hostId, hostVersion, client } = args;
  const queryClient = useQueryClient();
  const source = useEnvironmentCloud();
  const refresh = useRefreshAfterMove();
  return usePressCapturedMutation<
    OnePlanMoveOutcome,
    Error,
    OnePlanMoveConfirm,
    ConfirmPress
  >(
    ({ attemptId }) => ({
      cloud: source === null ? null : source(),
      attemptId,
    }),
    {
      mutationKey: onePlanMoveKeys.confirm(),
      retry: false,
      mutationFn: async (confirm, pressed) => {
        if (pressed.cloud === null)
          throw new Error("Sign in to move this computer.");
        if (!confirm.isCurrent() || !pressed.cloud.onOriginSignIn())
          return { kind: "stale" };
        const { plan, target, address } = confirm.reading;
        const claim =
          target.direction === "team_to_local" &&
          target.sourceSnapshot === null;
        if (
          address &&
          !(await confirmPlacement(pressed.cloud, confirm, address))
        )
          return { kind: "stale" };
        let acceptanceId: string;
        try {
          const acceptance = await recordOnePlanMoveAcceptance(
            pressed.cloud,
            hostId,
            {
              target,
              plan,
              keptRowIds: confirm.keptRowIds,
              attemptId: pressed.attemptId,
              hostVersion,
              profileMode: confirm.profileMode,
              commitNow: claim,
            },
          );
          if (address && acceptance.planHash !== plan.planHash)
            return { kind: "stale" };
          acceptanceId = acceptance.acceptanceId;
        } catch (error) {
          if (error instanceof OnePlanMovePlanStaleError)
            return { kind: "stale" };
          if (error instanceof OnePlanMovePlacedElsewhereError)
            return { kind: "placed", placementFence: null };
          if (claim && error instanceof OnePlanMoveAcceptanceAmbiguousError) {
            return resolveAmbiguousClaimAcceptance({
              cloud: pressed.cloud,
              queryClient,
              hostId,
              plan,
              target,
              sourceEnvironmentId: confirm.sourceEnvironmentId,
              acceptanceId: error.acceptanceId,
              refresh,
            });
          }
          throw error;
        }
        if (claim) return { kind: "completed", profileResults: [] };
        // Acceptance can outlive the account that started it. The host
        // resolves its request context at dispatch, after the cloud await.
        if (!mayExecuteMove(confirm, pressed.cloud)) return { kind: "stale" };
        return executeOnHost(client, confirm, acceptanceId);
      },
      onSettled: (data, _error, confirm) => {
        if (
          data?.kind === "completed" ||
          (data?.kind === "lost" && data.commitKnown)
        )
          refreshMoveOverrides(
            queryClient,
            confirm.sourceEnvironmentId,
            confirm.reading.plan.targetEnvironmentId,
          );
        if (data?.kind === "completed" || data?.kind === "lost")
          refresh(hostId);
      },
    },
  );
}

function isPlacementCacheQuery(query: Query): boolean {
  return (
    hostQueryKeys.matchesMethodOnAnyHost(query.queryKey, "environment.list") ||
    hostQueryKeys.matchesMethodOnAnyHost(
      query.queryKey,
      "environment.host.list",
    )
  );
}

async function resolveAmbiguousClaimAcceptance(input: {
  readonly cloud: EnvironmentCloud;
  readonly queryClient: QueryClient;
  readonly hostId: string;
  readonly plan: OnePlanMovePlan;
  readonly target: OnePlanMoveTarget;
  readonly sourceEnvironmentId: string | null;
  readonly acceptanceId: string | null;
  readonly refresh: (hostId: string) => void;
}): Promise<OnePlanMoveOutcome> {
  const {
    cloud,
    queryClient,
    hostId,
    plan,
    target,
    sourceEnvironmentId,
    acceptanceId,
    refresh,
  } = input;
  if (acceptanceId !== null) {
    try {
      const verdict = await readOnePlanMoveVerdict(cloud, {
        hostId,
        acceptanceId,
        direction: target.direction,
        sourceEnvironmentId,
        targetEnvironmentId: plan.targetEnvironmentId,
        commitGeneration: plan.sharingGeneration + 1,
      });
      if (verdict.kind === "committed") {
        return { kind: "completed", profileResults: [] };
      }
    } catch {
      // Fall through to placement refresh and re-read.
    }
  }
  if (!cloud.onOriginSignIn()) return { kind: "conflict" };
  await Promise.all(
    queryClient
      .getQueryCache()
      .findAll({ predicate: isPlacementCacheQuery })
      .map(retirePlacementRead)
      .filter((drain) => drain !== undefined),
  );
  const placementFence = new Map<string, PlacementQueryBaseline>();
  for (const query of queryClient.getQueryCache().getAll()) {
    if (!isPlacementCacheQuery(query)) continue;
    placementFence.set(query.queryHash, {
      dataCount: query.state.dataUpdateCount,
      errorCount: query.state.errorUpdateCount,
    });
  }
  refresh(hostId);
  return { kind: "placed", placementFence };
}

function executionAnswer(
  answer: EnvironmentMoveExecuteResponse,
  confirm: OnePlanMoveConfirm,
  acceptanceId: string,
): OnePlanMoveOutcome {
  const { target, plan } = confirm.reading;
  if (
    confirm.reading.address &&
    answer.outcome === "completed" &&
    (answer.newEnvironmentId !== target.targetEnvironmentId ||
      answer.newSharingGeneration !== plan.sharingGeneration + 1)
  )
    return {
      kind: "lost",
      acceptanceId,
      commitGeneration: plan.sharingGeneration + 1,
      commitKnown: false,
    };
  switch (answer.outcome) {
    case "completed":
      return {
        kind: "completed",
        profileResults: answer.profileResults ?? [],
      };
    case "plan_stale":
      return { kind: "stale" };
    case "sign-ins-stale":
      return {
        kind: "sign_ins_stale",
        staleSignIns: answer.staleSignIns ?? [],
      };
    case "conflict":
      if (confirm.reading.address && answer.reason === "still_working")
        return { kind: "still_working" };
      return answer.reason !== undefined &&
        COMMITTED_CONFLICT_REASONS.has(answer.reason)
        ? {
            kind: "lost",
            acceptanceId,
            commitGeneration:
              answer.newSharingGeneration ?? plan.sharingGeneration + 1,
            commitKnown: true,
          }
        : { kind: "conflict" };
  }
}

async function executeOnHost(
  client: HostClient<HostRpcRegistry> | null,
  confirm: OnePlanMoveConfirm,
  acceptanceId: string,
): Promise<OnePlanMoveOutcome> {
  const { plan, target } = confirm.reading;
  // Nothing was sent: no computer took a move, so none was committed.
  if (client === null) return { kind: "conflict" };
  if (!confirm.onDispatch(acceptanceId)) return { kind: "stale" };
  try {
    const payload = {
      ...(target.activeTurns === undefined
        ? {}
        : { activeTurns: target.activeTurns }),
      planId: plan.planId,
      planHash: plan.planHash,
      acceptanceId,
      direction: target.direction,
      targetEnvironmentId: plan.targetEnvironmentId,
      targetTeamId: plan.targetTeamId,
      expectedSourceSnapshotHash: plan.sourceSnapshotHash,
      expectedSharingGeneration: plan.sharingGeneration,
      profileMode: confirm.profileMode,
      profileSignIns: [...confirm.profileSignIns],
    };
    const answer = confirm.reading.address
      ? await client.requestWithSignalRequiringHostMethodVersion(
          "environment.move.execute",
          payload,
          undefined,
          executionFloor,
        )
      : await client.request("environment.move.execute", payload);
    return executionAnswer(answer, confirm, acceptanceId);
  } catch (error) {
    if (
      error instanceof HostRpcError &&
      isUnknownOutcomeTransportFailure(error)
    )
      return {
        kind: "lost",
        acceptanceId,
        commitGeneration: plan.sharingGeneration + 1,
        commitKnown: false,
      };
    throw error;
  }
}

/**
 * After a move, every read that names where the host is: its binding, the
 * account's host lists and placements, and its directory entry.
 */
function useRefreshAfterMove(): (hostId: string) => void {
  const queryClient = useQueryClient();
  const binding = useHostBinding();
  const runnerHost = useRunnerHost();
  const userId = useAuthStore((state) => state.contextMetadata?.userId ?? null);
  return useCallback(
    (hostId: string) => {
      noteHostMembershipChanged(hostId);
      void invalidateListAfterMutation(queryClient, {
        queryKey: authQueryKeys.registeredHostsAll(),
      });
      void queryClient.invalidateQueries({
        queryKey: authQueryKeys.hostOwnershipAll(),
      });
      if (userId !== null)
        void queryClient.invalidateQueries({
          queryKey: hostEnvironmentBindingQueryKey(hostId, userId),
        });
      void invalidateEnvironmentReads(queryClient, [
        "host.effectiveSettings.read",
      ]);
      refreshComputerPlacementReads(queryClient, hostId);
      void binding?.directory.refresh();
      requestFleetRefresh(runnerHost);
    },
    [queryClient, binding, runnerHost, userId],
  );
}

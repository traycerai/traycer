import { refreshConnectorUsage } from "@/hooks/bot-connectors/bot-connector-settings-read";
import {
  applyAccountWrite,
  captureAccountWriteLifetime,
  type AccountWriteLifetime,
} from "@/lib/persist/preference-storage";
import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { writeKeyForVariables } from "@/lib/host/write-retry-keys";
import { useCallback, useMemo } from "react";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  useNavigate,
  useRouter,
  useRouterState,
  type UseNavigateResult,
} from "@tanstack/react-router";
import {
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import { toast, type ExternalToast } from "sonner";
import {
  toHostRpcError,
  type HostRpcError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  BatchDeleteItemResult,
  BatchDeleteResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  useMutationStateOf,
  selectMutationVariables,
} from "@/hooks/use-mutation-state-of";
import {
  useHostBinding,
  useHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { activeHostIdOrNull } from "@/lib/host/runtime";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { servingPeerHostIdOf } from "@/lib/host/serving-decision";
import {
  historyRowPeerId,
  type HistoryRowEvidence,
} from "@/lib/history-composition/history-row-peer";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import {
  readSelectionFleetSnapshot,
  routeOwnerGoneWrite,
} from "@/lib/host/owner-gone-write-routing";
import type { SurfacePinFleetView } from "@/stores/host/surface-host-selection-store";
import {
  dispatchHostMutation,
  useHostMutation,
  withHostMutationLifecycleBoundary,
} from "@/hooks/host/use-host-query";
import {
  PressLegs,
  useWritePress,
  writePressTold,
  type WritePress,
} from "@/hooks/use-write-press";
import { usePressCapturedMutation } from "@/hooks/use-press-captured-mutation";
import { SettingsSaveSignInEndedError } from "@/lib/environment/settings-save-follow";
import { withHostMutationErrorBoundary } from "@/lib/query/host-query-error-boundary";
import { epicMutationKeys, hostQueryKeys } from "@/lib/query-keys";
import { invalidateWorktreeListingAndBindingCaches } from "@/hooks/worktree/invalidations";
import { useWorktreeDeleteStreamTransportFactory } from "@/lib/host/use-worktree-delete-stream-transport";
import {
  runWorktreeCleanup,
  worktreeCleanupFailureDetail,
  type WorktreeCleanupOutcome,
} from "@/lib/epics/run-worktree-cleanup";
import {
  OWNER_HOST_UNREACHABLE_NOTICE,
  isOwnerHostUnreachableFailure,
  toastFromOwnerHostWriteError,
} from "@/lib/owner-host-write-error-toast";
import { progressToast } from "@/lib/toast/progress-toast";
import { overMenu } from "@/lib/toast/over-menu";
import {
  batchRefusalAdvice,
  toastHostUnknownOutcome,
} from "@/lib/host-error-toast";
import { LANDING_ROUTE } from "@/lib/routes";
import { navigateToTabIntent } from "@/lib/tab-navigation";
import {
  readEpicTitlesFromCloudTaskCaches,
  removeDeletedEpicsFromCloudTaskCaches,
  type CloudEpicTasksCacheScope,
} from "@/lib/cloud-epic-tasks-query/cache";
import { notifyDraftTargetsGone } from "@/lib/drafts/draft-local-edits";
import { publishDeletedEpicNotification } from "@/lib/epics/deleted-epic-events";
import {
  clearDeletedEpicRunSettings,
  epicIdsLostInWindow,
} from "@/lib/epics/deleted-epic-scope";
import { tabCommandCoordinator } from "@/stores/tabs/tab-command-coordinator";
import { pickNeighborAfterRemovingTabs } from "@/stores/tabs/neighbor";
import { tabResolveIntent } from "@/stores/tabs/registry";
import type { HeaderTab } from "@/stores/tabs/types";
import { getHeaderTabs } from "@/stores/tabs/use-header-tabs";
import {
  reportableErrorToast,
  reportableWarningToast,
} from "@/lib/reportable-error-toast";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";

interface BatchDeleteEpicMutationContext {
  readonly lifetime: AccountWriteLifetime;
  /** The active host: the scope the person deleted from. */
  readonly hostId: string | null;
  readonly userId: string | null;
  readonly epicTitlesById: Readonly<Record<string, string>>;
  /**
   * The progress toast this dispatch put up in `onMutate`. The confirm dialog
   * closes at kickoff, so this toast is what stays in front of the person
   * while the host deletes - on whatever surface they have moved to by then.
   * Per dispatch, because two batches can be in flight at once.
   */
  readonly progressToastId: string;
}

let epicDeleteProgressToastSequence = 0;

function nextEpicDeleteProgressToastId(): string {
  epicDeleteProgressToastSequence += 1;
  return `epic-delete-progress:${epicDeleteProgressToastSequence}`;
}

/**
 * One approved worktree-cleanup candidate. `ownerEpicIds` lets `onSuccess`
 * re-confirm — once the batch result is known — that EVERY owner actually
 * succeeded before removing the worktree, so a partial-failure never deletes a
 * worktree still referenced by a Task that failed to delete.
 */
export interface BatchDeleteWorktreeCandidate {
  readonly worktreePath: string;
  readonly ownerEpicIds: ReadonlyArray<string>;
}

/**
 * Mutation variables. `worktreeCleanup` is `null` when the user approved no
 * worktrees (or none were offered), in which case the flow is identical to
 * before this feature. The wire request carries only `ids`.
 */
export interface BatchDeleteEpicVariables {
  readonly ids: ReadonlyArray<string>;
  /**
   * Whether a Task's row is local-homed right now, asked when the request is
   * built rather than recorded at confirm: a local row can finish promotion
   * to cloud while the person confirms or the mutation starts. Never sent on
   * the wire. Also read when the active host is down: a local-homed Task
   * exists on that machine alone, so no other host can delete it.
   */
  readonly isLocalHomedNow: (epicId: string) => boolean;
  /**
   * The account the selection and the confirm dialog were built under (the
   * host client's request identity then). The request is refused at send when
   * the host client would carry it as anyone else: a delete chosen under one
   * account must never be carried out as another. `null` when there was no
   * signed-in identity to bind to, which no request can match.
   */
  readonly boundUserId: string | null;
  readonly history?: {
    readonly acceptedPeerId: string;
    readonly listPeerId: string;
    readonly acceptedRows: ReadonlyMap<string, HistoryRowEvidence>;
  };
  readonly worktreeCleanup: {
    readonly candidates: ReadonlyArray<BatchDeleteWorktreeCandidate>;
  } | null;
  /** How the outcome names the tasks still there and offers them again. */
  readonly leftBehind?: {
    readonly titleOf: (epicId: string) => string | null;
    /** False when they can't be asked about now, which keeps the toast up. */
    readonly onTryAgain: (epicIds: ReadonlyArray<string>) => boolean;
  };
}

/**
 * Where one `epic.batchDelete` dispatch goes.
 *
 * - `direct`: the active host, every id - what this hook always did, and still
 *   does while the active host can serve, or when no other host is live.
 * - `fallback`: the active host is down and another host is live. That host
 *   deletes the cloud-homed ids from the account; the local-homed ids exist
 *   only on the down host and are refused (`refusedIds`).
 * - `refused`: as `fallback`, but every id is local-homed, so nothing is sent.
 */
export type EpicBatchDeleteRoute =
  | {
      readonly kind: "direct";
      readonly hostId: string | null;
      readonly sentIds: ReadonlyArray<string>;
      readonly refusedIds: ReadonlyArray<string>;
    }
  | {
      readonly kind: "fallback";
      readonly hostId: string;
      readonly sentIds: ReadonlyArray<string>;
      readonly refusedIds: ReadonlyArray<string>;
    }
  | {
      readonly kind: "refused";
      readonly hostId: null;
      readonly sentIds: ReadonlyArray<string>;
      readonly refusedIds: ReadonlyArray<string>;
    };

/**
 * The host one `epic.batchDelete` dispatch is sent to, decided ONCE, when the
 * mutation starts (`onMutate`), and shared by the client choice and every
 * lifecycle callback.
 *
 * - `direct`: the active host - while its session can serve, or when no
 *   other host is live.
 * - `fallback`: the active host is down and `hostId` is a live host that
 *   stands in for it.
 */
export type EpicBatchDeleteDestination =
  | { readonly kind: "direct"; readonly hostId: string | null }
  | { readonly kind: "fallback"; readonly hostId: string };

/**
 * {@link EpicBatchDeleteDestination} for one dispatch. The active host keeps
 * the call while its session can serve; when it cannot, this machine's host is
 * tried first and then any other live host of the account
 * (`routeOwnerGoneWrite`).
 */
export function chooseEpicBatchDeleteDestination(args: {
  readonly activeHostId: string | null;
  readonly fleet: SurfacePinFleetView;
  readonly localHostId: () => string | null;
}): EpicBatchDeleteDestination {
  const { activeHostId } = args;
  if (activeHostId === null) return { kind: "direct", hostId: null };
  const route = routeOwnerGoneWrite({
    ownerHostId: activeHostId,
    fleet: args.fleet,
    preferredHostIds: () => [args.localHostId()],
    // Deleting a cloud-homed Task from the account is what every host's
    // `epic.batchDelete` already does, so no minor is asked of the stand-in.
    fallbackAccepts: () => true,
  });
  return route.fellBack
    ? { kind: "fallback", hostId: route.hostId }
    : { kind: "direct", hostId: activeHostId };
}

/**
 * {@link EpicBatchDeleteRoute} for one dispatch: its destination, with the ids
 * split on each row's home as it is when the request is built. A stand-in is
 * sent only the cloud-homed ids; a local-homed one exists on the down active
 * host alone.
 */
export function splitEpicBatchDelete(
  destination: EpicBatchDeleteDestination,
  ids: ReadonlyArray<string>,
  isLocalHomedNow: (epicId: string) => boolean,
): EpicBatchDeleteRoute {
  if (destination.kind === "direct") {
    return {
      kind: "direct",
      hostId: destination.hostId,
      sentIds: ids,
      refusedIds: [],
    };
  }
  const sentIds = ids.filter((id) => !isLocalHomedNow(id));
  const refusedIds = ids.filter((id) => isLocalHomedNow(id));
  if (sentIds.length === 0) {
    return { kind: "refused", hostId: null, sentIds, refusedIds };
  }
  return { kind: "fallback", hostId: destination.hostId, sentIds, refusedIds };
}

/** {@link splitEpicBatchDelete} over {@link chooseEpicBatchDeleteDestination}. */
export function routeEpicBatchDelete(args: {
  readonly activeHostId: string | null;
  readonly ids: ReadonlyArray<string>;
  readonly isLocalHomedNow: (epicId: string) => boolean;
  readonly fleet: SurfacePinFleetView;
  readonly localHostId: () => string | null;
}): EpicBatchDeleteRoute {
  return splitEpicBatchDelete(
    chooseEpicBatchDeleteDestination(args),
    args.ids,
    args.isLocalHomedNow,
  );
}

/**
 * The answer for a local-homed Task a stand-in host was not asked to delete:
 * it exists only on the active host, which cannot be reached.
 */
export const EPIC_DELETE_HOST_UNREACHABLE_MESSAGE =
  "This task was not deleted because Traycer can't reach the host it is on. Try again once that host is reachable.";

/**
 * The peer used by the request and its lifecycle callbacks. History resolves
 * this when building the request, so a computer that stops serving between
 * confirmation and dispatch lets the pool handle the cloud rows.
 */
const batchDeleteDestinations = new WeakMap<
  BatchDeleteEpicVariables,
  EpicBatchDeleteDestination
>();

/**
 * Each dispatch's route: its destination with the ids split on each row's
 * home, read when the request is built (`client`, the first step of the
 * dispatch) - a row that finished promotion to cloud after the mutation
 * started is sent - and then shared by the payload and the callbacks.
 */
const batchDeleteRoutes = new WeakMap<
  BatchDeleteEpicVariables,
  EpicBatchDeleteRoute
>();
const mixedHistoryPoolIds = new WeakMap<
  BatchDeleteEpicVariables,
  readonly string[]
>();

interface IndeterminateDeleteLeg {
  readonly hostId: string | null;
  readonly error: HostRpcError | null;
}

interface DeleteLegOutcome {
  readonly results: readonly BatchDeleteItemResult[];
  readonly indeterminate: IndeterminateDeleteLeg | null;
}

const indeterminateDeleteLegs = new WeakMap<
  BatchDeleteEpicVariables,
  readonly IndeterminateDeleteLeg[]
>();

/**
 * Each dispatch's press, recorded before its first leg: its worktree cleanup
 * opens on it, and its toasts are said only where it may still be told.
 */
const batchDeletePresses = new WeakMap<BatchDeleteEpicVariables, WritePress>();

/** Whether a dispatch's outcome may be said: always for one that never ran. */
function batchDeleteTold(variables: BatchDeleteEpicVariables): boolean {
  const press = batchDeletePresses.get(variables);
  return press === undefined || writePressTold(press);
}

type DeleteNavigationTarget = HeaderTab | null | undefined;

// Byte-identical with the host's `CLOUD_DELETE_NOT_AUTHORIZED_DETAIL`
// (traycer-internal `epic-batch-delete-resolver.ts`), which answers the same
// refusal per item: the toast dedupes reasons by exact text
// (`epicDeleteFailureDetail`), so a client-refused id and a host-refused one
// read as one reason, not two that fill `MAX_LISTED_DELETE_REASONS`.
const EPIC_DELETE_SIGNED_OUT_MESSAGE =
  "This task was not deleted because Traycer couldn't confirm your sign-in. Try again once you're signed in.";

export const EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE =
  "This task was not deleted because the signed-in account changed after you chose it. Choose it again to delete it.";

export const EPIC_DELETE_SIGN_IN_ENDED_MESSAGE =
  "This task was not deleted because the sign-in ended before it was sent. Choose it again to delete it.";

/**
 * The ids each dispatch did not send, answered "not deleted" with the reason,
 * merged into its answer so the outcome toast counts them.
 */
const epicDeleteRefusedResults = new WeakMap<
  BatchDeleteEpicVariables,
  ReadonlyArray<BatchDeleteItemResult>
>();

/**
 * The route's local-homed ids a stand-in host was not sent, then the ids it
 * would have sent that admission refused, each answered with its reason.
 */
function refusedEpicDeleteResults(
  route: EpicBatchDeleteRoute,
  refusedSentIds: ReadonlyArray<string>,
  refusedSentMessage: string,
): BatchDeleteItemResult[] {
  const refused = (
    taskIds: ReadonlyArray<string>,
    errorMessage: string,
  ): BatchDeleteItemResult[] =>
    taskIds.map((taskId) => ({ taskId, success: false, errorMessage }));
  return [
    ...refused(route.refusedIds, EPIC_DELETE_HOST_UNREACHABLE_MESSAGE),
    ...refused(refusedSentIds, refusedSentMessage),
  ];
}

/**
 * The one `epic.batchDelete` request, admitted at the latest point before it
 * is sent, from live state, over the ids its route sends (a stand-in host is
 * never sent a local-homed id).
 *
 * First, the account: `requestUserId` is the identity the host client will
 * send this request under, read in the same tick it schedules the request
 * (`useHostMutation` builds and sends without an await between). When it is
 * not the account the delete was chosen under (`boundUserId`), nothing is
 * sent and every id the route would send is answered "not deleted". The host
 * acts as whoever the request carries and has no way to tell who confirmed
 * it, so this is the one place a switch between choosing and sending can be
 * caught.
 *
 * Then the verdict. While the session is signed in every one goes.
 * Otherwise only the ids whose row is local-homed now go - deleting those
 * spends nothing on the account - and the rest are answered "not deleted".
 * A same-user demotion to `unverified` keeps the bearer, so this is what stops
 * a cloud delete from going out on it. With nothing admitted no request is
 * sent and `onError` says why.
 *
 * One request carries every admitted id: the cloud bounds it itself, deleting
 * ten Tasks per transaction within the request's time limit and answering the
 * rest "not deleted", so a very large selection can come back partly not
 * deleted and deleting again finishes it.
 */
function admitEpicDeleteRequest(
  variables: BatchDeleteEpicVariables,
  route: EpicBatchDeleteRoute,
  requestUserId: string | null,
): {
  ids: string[];
} {
  if (
    variables.boundUserId === null ||
    requestUserId !== variables.boundUserId
  ) {
    // No identity to send as is a sign-in problem, not an account switch:
    // choosing the tasks again cannot help until someone is signed in.
    epicDeleteRefusedResults.set(
      variables,
      refusedEpicDeleteResults(
        route,
        route.sentIds,
        requestUserId === null
          ? EPIC_DELETE_SIGNED_OUT_MESSAGE
          : EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE,
      ),
    );
    throw new Error(
      "epic.batchDelete: the account changed after the tasks were chosen",
    );
  }
  const signedIn = authorizesCloudCapability(useAuthStore.getState().status);
  let ids = [...route.sentIds];
  if (!signedIn) {
    ids =
      route.hostId === POOL_HOST_ID
        ? []
        : route.sentIds.filter((id) => variables.isLocalHomedNow(id));
  }
  epicDeleteRefusedResults.set(
    variables,
    refusedEpicDeleteResults(
      route,
      route.sentIds.filter((id) => !ids.includes(id)),
      EPIC_DELETE_SIGNED_OUT_MESSAGE,
    ),
  );
  if (ids.length === 0) {
    throw new Error("epic.batchDelete: no task admitted without a sign-in");
  }
  return { ids };
}

/**
 * The failure of the one request when part of the selection was refused
 * before it was sent: for the sign-in, or because its row is local-homed on a
 * host a stand-in was dispatched around (`refusedEpicDeleteResults`).
 *
 * A request that never reached its host deleted nothing, so the sent ids and
 * the refused ones were all not deleted, and one notice gives every reason.
 * Any other failure proves nothing about the ids it carried - the host can
 * commit a purge and then throw - so the refused ids' notice says they were
 * never sent, and the request's failure gets the notice it gets with nothing
 * refused. Two notices under their own ids, so neither replaces the other.
 */
function toastDeleteFailureWithRefusals(
  error: HostRpcError,
  variables: BatchDeleteEpicVariables,
  refused: ReadonlyArray<BatchDeleteItemResult>,
  epicTitlesById: Readonly<Record<string, string>>,
): void {
  const { ids } = variables;
  if (isOwnerHostUnreachableFailure(error)) {
    const refusedIds = new Set(refused.map((result) => result.taskId));
    const sentIds = ids.filter((id) => !refusedIds.has(id));
    toastTasksNotDeleted(
      [
        ...sentIds.map((taskId) => ({
          taskId,
          success: false,
          errorMessage: OWNER_HOST_UNREACHABLE_NOTICE,
        })),
        ...refused,
      ],
      variables,
      epicTitlesById,
    );
    return;
  }
  toastTasksNotDeleted(refused, variables, epicTitlesById);
  toastFromOwnerHostWriteError(error, "Couldn't delete tasks.");
}

/** The notice for tasks known not to be deleted, when none of them was. */
function toastTasksNotDeleted(
  failures: ReadonlyArray<BatchDeleteItemResult>,
  variables: BatchDeleteEpicVariables,
  epicTitlesById: Readonly<Record<string, string>>,
): void {
  const parts = epicDeleteToastParts({
    failures,
    successes: 0,
    total: failures.length,
    deletedIds: [],
    epicTitlesById: withLeftBehindTitles(epicTitlesById, failures, variables),
  });
  emitEpicDeleteToast(
    parts.level,
    parts.message,
    parts.detail,
    tryDeleteAgain(failures, variables),
  );
}

/**
 * What a delete that settled with no result says. Refused before any request,
 * nothing was sent, so it says why.
 */
function toastBatchDeleteFailure(
  error: HostRpcError,
  variables: BatchDeleteEpicVariables,
  refused: ReadonlyArray<BatchDeleteItemResult>,
  epicTitlesById: Readonly<Record<string, string>>,
): void {
  if (refused.length > 0 && refused.length === variables.ids.length) {
    toastTasksNotDeleted(refused, variables, epicTitlesById);
    return;
  }
  if (refused.length > 0 || isOwnerHostUnreachableFailure(error)) {
    toastDeleteFailureWithRefusals(error, variables, refused, epicTitlesById);
    return;
  }
  toastFromOwnerHostWriteError(error, "Couldn't delete tasks.");
}

/**
 * Reads the account `useEpicBatchDelete` would send a delete as, now. It is
 * the same host client, so the account a caller binds a delete to
 * (`BatchDeleteEpicVariables.boundUserId`) is read exactly as
 * `admitEpicDeleteRequest` reads the one it is checked against.
 */
export function useEpicDeleteRequestUserId(): () => string | null {
  const client = useHostClient();
  return useCallback(() => client.getRequestContextUserId(), [client]);
}

function chooseDestinationNow(
  activeHostId: string | null,
): EpicBatchDeleteDestination {
  return chooseEpicBatchDeleteDestination({
    activeHostId,
    fleet: readSelectionFleetSnapshot(),
    localHostId: readLocalHostIdSnapshot,
  });
}

/**
 * Reads where `useEpicBatchDelete` would send a delete now, for a confirmation
 * that says what the computer carrying it out stops.
 */
export function useEpicDeleteDestination(): () => EpicBatchDeleteDestination {
  const client = useHostClient();
  return useCallback(
    () => chooseDestinationNow(client.getActiveHostId()),
    [client],
  );
}

export function useEpicBatchDelete(): UseMutationResult<
  ResponseOfMethod<HostRpcRegistry, "epic.batchDelete">,
  HostRpcError,
  BatchDeleteEpicVariables,
  BatchDeleteEpicMutationContext
> {
  const activeClient = useHostClient();
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const openStreamTransport = useWorktreeDeleteStreamTransportFactory();
  const destinationFor = (
    variables: BatchDeleteEpicVariables,
  ): EpicBatchDeleteDestination => {
    const known = batchDeleteDestinations.get(variables);
    if (known !== undefined) return known;
    const destination = chooseDestinationNow(activeClient.getActiveHostId());
    batchDeleteDestinations.set(variables, destination);
    return destination;
  };
  const routeFor = (
    variables: BatchDeleteEpicVariables,
  ): EpicBatchDeleteRoute => {
    const known = batchDeleteRoutes.get(variables);
    if (known !== undefined) return known;
    const history = variables.history;
    if (history !== undefined) {
      const serving = servingPeerHostIdOf(
        useSelectionAuthorityStore.getState().servingPeer,
      );
      const poolTookOver =
        serving === POOL_HOST_ID && history.acceptedPeerId !== POOL_HOST_ID;
      const computerIds: string[] = [];
      const poolIds: string[] = [];
      const refusedIds: string[] = [];
      for (const id of variables.ids) {
        const peer = historyRowPeerId(
          history.listPeerId,
          history.acceptedPeerId,
          history.acceptedRows.get(id),
          poolTookOver,
        );
        if (peer === POOL_HOST_ID) poolIds.push(id);
        else if (peer === null) refusedIds.push(id);
        else computerIds.push(id);
      }
      let route: EpicBatchDeleteRoute;
      if (computerIds.length > 0) {
        route = {
          kind: "direct",
          hostId: history.acceptedPeerId,
          sentIds: computerIds,
          refusedIds,
        };
        batchDeleteDestinations.set(variables, {
          kind: "direct",
          hostId: route.hostId,
        });
        if (poolIds.length > 0) mixedHistoryPoolIds.set(variables, poolIds);
      } else {
        route =
          poolIds.length > 0
            ? {
                kind: "fallback",
                hostId: POOL_HOST_ID,
                sentIds: poolIds,
                refusedIds,
              }
            : { kind: "refused", hostId: null, sentIds: [], refusedIds };
        batchDeleteDestinations.set(variables, {
          kind: "fallback",
          hostId: POOL_HOST_ID,
        });
      }
      batchDeleteRoutes.set(variables, route);
      return route;
    }
    const destination = destinationFor(variables);
    const route = splitEpicBatchDelete(
      destination,
      variables.ids,
      variables.isLocalHomedNow,
    );
    batchDeleteRoutes.set(variables, route);
    return route;
  };
  const press = useWritePress();
  const activePathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  function dispatchDeleteLeg(
    variables: BatchDeleteEpicVariables,
    route: EpicBatchDeleteRoute,
    write: WritePress,
  ): Promise<BatchDeleteResponse> {
    let client: HostClient<HostRpcRegistry> | null = activeClient;
    if (route.kind !== "direct" || variables.history !== undefined) {
      client =
        route.hostId === null
          ? null
          : resolveNamedHostClient(binding, route.hostId);
    }
    const retryKey = crypto.randomUUID();
    return dispatchHostMutation<
      HostRpcRegistry,
      "epic.batchDelete",
      BatchDeleteEpicVariables
    >(
      {
        client,
        method: "epic.batchDelete",
        mapVariables: () =>
          admitEpicDeleteRequest(
            variables,
            route,
            client?.getRequestContextUserId() ?? null,
          ),
        idempotencyKey: () => retryKey,
        resolveResponse: (response) => {
          const refused = epicDeleteRefusedResults.get(variables) ?? [];
          const results =
            route.hostId === POOL_HOST_ID
              ? response.results.map((item) => ({
                  ...item,
                  home: "cloud" as const,
                }))
              : response.results;
          return Promise.resolve({
            ...response,
            results: [...results, ...refused],
          });
        },
      },
      variables,
      { write, settings: null },
    );
  }

  async function readDeleteLegOutcome(
    variables: BatchDeleteEpicVariables,
    route: EpicBatchDeleteRoute,
    split: boolean,
    write: WritePress,
  ): Promise<DeleteLegOutcome> {
    try {
      const response = await dispatchDeleteLeg(variables, route, write);
      if (!split && route.hostId !== POOL_HOST_ID)
        return { results: response.results, indeterminate: null };
      const expected = new Set([...route.sentIds, ...route.refusedIds]);
      const results = response.results.filter((item) =>
        expected.has(item.taskId),
      );
      const answered = new Set(results.map((item) => item.taskId));
      return {
        results,
        indeterminate: route.sentIds.some((id) => !answered.has(id))
          ? { hostId: route.hostId, error: null }
          : null,
      };
    } catch (cause) {
      return deleteLegFailure(variables, route, split, cause);
    }
  }

  /**
   * A leg whose press's sign-in ended is judged by what it sent, as any leg
   * is: one that may have reached its host is recorded as indeterminate before
   * its failure surfaces, and failing one leg never discards the other's
   * results.
   */
  function deleteLegFailure(
    variables: BatchDeleteEpicVariables,
    route: EpicBatchDeleteRoute,
    split: boolean,
    cause: unknown,
  ): DeleteLegOutcome {
    const refused = epicDeleteRefusedResults.get(variables) ?? [];
    const refusedIds = new Set(refused.map((item) => item.taskId));
    const pendingIds = route.sentIds.filter((id) => !refusedIds.has(id));
    if (pendingIds.length === 0) {
      if (!split) throw cause;
      return { results: refused, indeterminate: null };
    }
    const error = toHostRpcError(cause, "epic.batchDelete");
    if (
      !split &&
      route.hostId !== POOL_HOST_ID &&
      !(error instanceof SettingsSaveSignInEndedError)
    )
      throw error;
    const outcome = hostWriteFailureOutcome(error, route.hostId);
    if (outcome === "unknown") {
      return {
        results: refused,
        indeterminate: { hostId: route.hostId, error },
      };
    }
    if (!split) throw error;
    // An ended press's leg fails as its host's answer, or, unanswered, as
    // never sent.
    const failure =
      error instanceof SettingsSaveSignInEndedError ? error.answer : error;
    let errorMessage = EPIC_DELETE_SIGN_IN_ENDED_MESSAGE;
    if (failure !== null) {
      errorMessage =
        isOwnerHostUnreachableFailure(failure) ||
        (outcome === "not-sent" && failure.code === "RPC_ERROR")
          ? OWNER_HOST_UNREACHABLE_NOTICE
          : (batchRefusalAdvice([failure], "")[0] ?? "Couldn't delete tasks.");
    }
    return {
      results: [
        ...refused,
        ...pendingIds.map((taskId) => ({
          taskId,
          success: false,
          errorMessage,
        })),
      ],
      indeterminate: null,
    };
  }

  async function deleteWithOutcomes(
    variables: BatchDeleteEpicVariables,
    route: EpicBatchDeleteRoute,
    poolIds: readonly string[] | undefined,
    write: WritePress,
  ): Promise<BatchDeleteResponse> {
    const outcomes =
      poolIds === undefined
        ? [await readDeleteLegOutcome(variables, route, false, write)]
        : // Two independent writes: each leg is judged by what it sent.
          await Promise.all([
            readDeleteLegOutcome(variables, route, true, {
              ...write,
              legs: new PressLegs(),
            }),
            readDeleteLegOutcome(
              { ...variables, ids: poolIds },
              {
                kind: "fallback",
                hostId: POOL_HOST_ID,
                sentIds: poolIds,
                refusedIds: [],
              },
              true,
              { ...write, legs: new PressLegs() },
            ),
          ]);
    if (poolIds === undefined && outcomes[0].indeterminate === null) {
      return { results: [...outcomes[0].results] };
    }
    const byId = new Map(
      outcomes.flatMap((outcome) =>
        outcome.results.map((item) => [item.taskId, item] as const),
      ),
    );
    const indeterminate = outcomes.flatMap((outcome) =>
      outcome.indeterminate === null ? [] : [outcome.indeterminate],
    );
    const results = variables.ids.flatMap((taskId) => {
      const result = byId.get(taskId);
      return result === undefined ? [] : [result];
    });
    if (indeterminate.length > 0) {
      indeterminateDeleteLegs.set(variables, indeterminate);
      if (results.length === 0)
        throw (
          indeterminate[0].error ??
          new Error("epic.batchDelete: incomplete response")
        );
    }
    return { results };
  }

  function reportIndeterminateDelete(
    variables: BatchDeleteEpicVariables,
    ctx: BatchDeleteEpicMutationContext | undefined,
  ): boolean {
    const legs = indeterminateDeleteLegs.get(variables);
    if (legs === undefined) return false;
    invalidateBatchDeleteHostScopes(queryClient, [
      ctx?.hostId ?? null,
      activeHostIdOrNull(),
      variables.history?.listPeerId ?? null,
      ...legs.map((leg) => leg.hostId),
    ]);
    if (!batchDeleteTold(variables)) return true;
    for (const index of legs.keys()) {
      overMenu(() =>
        toastHostUnknownOutcome(
          `${ctx?.progressToastId ?? nextEpicDeleteProgressToastId()}:unknown:${index}`,
        ),
      );
    }
    return true;
  }

  return usePressCapturedMutation<
    BatchDeleteResponse,
    HostRpcError,
    BatchDeleteEpicVariables,
    WritePress,
    BatchDeleteEpicMutationContext
  >(press, {
    ...withHostMutationLifecycleBoundary("epic.batchDelete", {
      mutationKey: epicMutationKeys.batchDelete(),
      onMutate: (variables) => {
        const hostId =
          variables.history?.acceptedPeerId ?? activeClient.getActiveHostId();
        if (variables.history === undefined) destinationFor(variables);
        const userId = activeClient.getRequestContextUserId();
        const epicTitlesById = collectDeletedEpicTitles(
          variables.ids,
          getHeaderTabs(),
          queryClient,
          userId === null
            ? null
            : { hostId: variables.history?.listPeerId ?? hostId, userId },
        );
        const progressToastId = nextEpicDeleteProgressToastId();
        overMenu(() =>
          progressToast(
            epicDeleteProgressToastMessage(variables.ids, epicTitlesById),
            { id: progressToastId, duration: Infinity },
          ),
        );
        return {
          lifetime: captureAccountWriteLifetime(),
          hostId,
          userId,
          epicTitlesById,
          progressToastId,
        };
      },
      onSuccess: (data, variables, ctx) => {
        const destination = destinationFor(variables);
        const failures = data.results.filter((r) => !r.success);
        const successes = data.results.length - failures.length;
        if (variables.ids.length === 1 && successes === 1) {
          Analytics.getInstance().track(AnalyticsEvent.TaskDeleted, {
            source: "direct_ui",
            cleanup_worktrees:
              (variables.worktreeCleanup?.candidates.length ?? 0) > 0,
          });
        }
        const deletedIds = settleDeletedEpics({
          queryClient,
          navigate,
          activePathname,
          results: data.results,
          destination,
          windowHostId: ctx.hostId,
          userId: ctx.userId,
          lifetime: ctx.lifetime,
          epicTitlesById: ctx.epicTitlesById,
        });
        reportIndeterminateDelete(variables, ctx);
        const poolIds = mixedHistoryPoolIds.get(variables);
        let cleanupIds = deletedIds;
        if (poolIds !== undefined) {
          invalidateBatchDeleteHostScopes(queryClient, [POOL_HOST_ID]);
          const deletedThroughPool = new Set(poolIds);
          cleanupIds = deletedIds.filter((id) => !deletedThroughPool.has(id));
        }
        const epicToast = withSkippedWorktreeCleanup(
          epicDeleteToastParts({
            failures,
            successes,
            total: data.results.length,
            deletedIds,
            epicTitlesById: withLeftBehindTitles(
              ctx.epicTitlesById,
              failures,
              variables,
            ),
          }),
          skippedWorktreeCleanupCount(
            destination,
            variables.worktreeCleanup,
            cleanupIds,
            successes,
          ),
        );
        const tryAgain = tryDeleteAgain(failures, variables);
        const eligibleWorktreePaths = routedWorktreeCleanupPaths(
          destination,
          variables.worktreeCleanup,
          cleanupIds,
          successes,
        );
        // The outcome toast takes the progress toast's place. Dismiss-then-emit
        // rather than an update by id: Sonner MERGES updates that reuse an id,
        // so the outcome would inherit the progress toast's infinite lifetime
        // and spinner unless every emitter below reset both. Each is said
        // only where the press may still be told, asked when it is said.
        const cleanupHostId =
          variables.history === undefined ? ctx.hostId : destination.hostId;
        const write = batchDeletePresses.get(variables);
        if (
          cleanupHostId === null ||
          eligibleWorktreePaths.length === 0 ||
          write === undefined
        ) {
          toast.dismiss(ctx.progressToastId);
          if (batchDeleteTold(variables)) {
            emitEpicDeleteToast(
              epicToast.level,
              epicToast.message,
              epicToast.detail,
              tryAgain,
            );
          }
        } else {
          // The Task(s) are already deleted; stream the approved worktree
          // removals and report a single combined summary once they settle.
          // Deletion is never blocked or delayed on this cleanup - a slow or
          // failing worktree delete only affects its own toast line. Bind the
          // cleanup to the computer that confirmed the deletion, and to the
          // press: once its sign-in ended no removal opens.
          const hostId = cleanupHostId;
          const progressToastId = ctx.progressToastId;
          // Same toast, next phase: the Task(s) are gone and the approved
          // worktrees are what is still being removed. Only while it is still
          // up: an update by id re-creates a toast the person has closed, and
          // a dismissed progress toast stays dismissed (as the worktree
          // delete bridge keeps it). The summary below is shown either way.
          if (!batchDeleteTold(variables)) {
            toast.dismiss(progressToastId);
          } else if (
            toast.getToasts().some((entry) => entry.id === progressToastId)
          ) {
            progressToast(
              worktreeCleanupProgressToastMessage(eligibleWorktreePaths.length),
              { id: progressToastId, duration: Infinity },
            );
          }
          void runWorktreeCleanup(openStreamTransport(write), {
            hostId,
            paths: eligibleWorktreePaths,
            source: "task_cleanup",
            epicId: undefined,
            stopOwnersPaths: new Set(),
          }).then(
            (outcome) => {
              toast.dismiss(progressToastId);
              if (batchDeleteTold(variables))
                emitTaskDeleteSummaryToast(epicToast, outcome, tryAgain);
              invalidateWorktreeCachesForHost(queryClient, hostId);
            },
            () => {
              // The cleanup reports failures as an outcome and is not
              // expected to reject; if it ever does, the Task deletion still
              // happened, so say so rather than leave the spinner up.
              toast.dismiss(progressToastId);
              if (!batchDeleteTold(variables)) return;
              emitEpicDeleteToast(
                epicToast.level,
                epicToast.message,
                epicToast.detail,
                tryAgain,
              );
            },
          );
        }
      },
      onError: (error, variables, ctx) => {
        // Explicit, never left to the error toast: `toastFromHostError` stays
        // silent for an aborted or recoverable-unauthorized request, and a
        // progress toast nothing dismisses would spin forever.
        if (ctx !== undefined) toast.dismiss(ctx.progressToastId);
        if (reportIndeterminateDelete(variables, ctx)) return;
        // A `refused` route sends nothing, so admission never ran for it.
        const route = batchDeleteRoutes.get(variables);
        const refused =
          epicDeleteRefusedResults.get(variables) ??
          (route?.kind === "refused"
            ? refusedEpicDeleteResults(
                route,
                [],
                EPIC_DELETE_SIGNED_OUT_MESSAGE,
              )
            : []);
        // Refused before any request, nothing was sent, so nothing to
        // refresh. Otherwise refresh the same list scopes as settlement so
        // their retained rows reflect any concurrent list changes.
        const refusedAll =
          refused.length > 0 && refused.length === variables.ids.length;
        if (!refusedAll && ctx !== undefined) {
          invalidateBatchDeleteHostScopes(queryClient, [
            ctx.hostId,
            batchDeleteDestinations.get(variables)?.hostId ?? null,
            activeHostIdOrNull(),
          ]);
        }
        if (!batchDeleteTold(variables)) return;
        overMenu(() =>
          toastBatchDeleteFailure(
            error,
            variables,
            refused,
            ctx?.epicTitlesById ?? {},
          ),
        );
      },
    }),
    mutationFn: (variables, write) =>
      withHostMutationErrorBoundary("epic.batchDelete", async () => {
        batchDeletePresses.set(variables, write);
        const route = routeFor(variables);
        const poolIds = mixedHistoryPoolIds.get(variables);
        indeterminateDeleteLegs.delete(variables);
        return deleteWithOutcomes(variables, route, poolIds, write);
      }),
  });
}

/**
 * Everything this window does once Tasks are deleted, in the scope each
 * deletion had, except tell the person: the run settings, tabs and recovery
 * state of the lost ones, the task lists, the navigation away from an active
 * one, the other windows, and the hosts' cached reads. Returns the ids
 * deleted.
 */
function settleDeletedEpics(input: {
  readonly queryClient: QueryClient;
  readonly navigate: UseNavigateResult<string>;
  readonly activePathname: string;
  readonly results: ReadonlyArray<BatchDeleteItemResult>;
  readonly destination: EpicBatchDeleteDestination;
  /** The active host when the delete started: the scope it was asked from. */
  readonly windowHostId: string | null;
  readonly userId: string | null;
  readonly lifetime: AccountWriteLifetime;
  readonly epicTitlesById: Readonly<Record<string, string>>;
}): ReadonlyArray<string> {
  const { queryClient, userId } = input;
  const enactingHostId = input.destination.hostId;
  const deletedIds = input.results.flatMap((result) =>
    result.success ? [result.taskId] : [],
  );
  if (deletedIds.length > 0) void refreshConnectorUsage(queryClient);
  const { accountWideIds, hostScopedIds } = splitEpicDeleteScopes(
    input.results,
    deletedIds,
    input.destination,
  );
  // Local teardown follows each success's scope, keyed to the host that
  // enacted the delete: a stand-in's local-homed delete removed ITS
  // Task, and this window's same-id Task on the active host is still
  // there (`epicIdsLostInWindow`).
  const scopes = {
    accountWideIds,
    hostScopedIds,
    deletingHostId: enactingHostId,
  };
  const lostIds = epicIdsLostInWindow(scopes, input.windowHostId);
  const navigationTarget = pickNeighborAfterDeletingEpics(
    getHeaderTabs(),
    input.activePathname,
    new Set(lostIds),
  );
  applyAccountWrite(input.lifetime, () => {
    clearDeletedEpicRunSettings(scopes);
    notifyDraftTargetsGone({
      hostId: null,
      includes: ({ epicId }) =>
        epicId !== null && accountWideIds.includes(epicId),
    });
  });
  tabCommandCoordinator.handleEpicAccessLoss(lostIds, userId);
  if (userId !== null) {
    // Tombstone each success in the scope its deletion actually had.
    //
    // A cloud-homed epic is deleted from the ACCOUNT, so every host
    // scope must stop showing it - `hostId: null` is the store's
    // account-wide bucket, which `deletedEpicIdsForScope` unions into
    // every host's read. A local-homed one exists on the machine that
    // held it, and an account-wide tombstone there would hide a row a
    // sibling host can still serve.
    //
    // The split itself is `splitEpicDeleteScopes`.
    // A host-scoped success belongs to the host that deleted it: on a
    // fallback route that is the stand-in, not the down host.
    if (hostScopedIds.length > 0) {
      removeDeletedEpicsFromCloudTaskCaches(
        queryClient,
        { hostId: enactingHostId, userId },
        hostScopedIds,
      );
    }
    if (accountWideIds.length > 0) {
      removeDeletedEpicsFromCloudTaskCaches(
        queryClient,
        { hostId: null, userId },
        accountWideIds,
      );
    }
  }
  if (navigationTarget !== undefined) {
    if (navigationTarget === null) {
      void input.navigate(LANDING_ROUTE);
    } else {
      navigateToTabIntent(
        input.navigate,
        tabResolveIntent(navigationTarget),
        undefined,
      );
    }
  }
  // Other windows tombstone in the same scopes as this one: the
  // host-scoped successes under the enacting host, the rest account-wide.
  if (enactingHostId !== null && userId !== null) {
    publishDeletedEpicNotification({
      hostId: enactingHostId,
      userId,
      epicIds: deletedIds,
      hostScopedEpicIds: hostScopedIds,
      epicTitlesById: input.epicTitlesById,
    });
  }
  // The window's current host too: the selection may have moved while
  // the delete travelled, and that host's lists were read before it.
  invalidateBatchDeleteHostScopes(queryClient, [
    input.windowHostId,
    enactingHostId,
    activeHostIdOrNull(),
  ]);
  return deletedIds;
}

/** Shown when a Task a failed Send created could not be removed again. */
export const DISCARD_CREATED_EPIC_FAILED_COPY =
  "Couldn't remove the empty task this Send created. Delete it from your tasks.";

/** Shown when nothing says whether that Task holds work, so it is left alone. */
export const DISCARD_CREATED_EPIC_UNREAD_COPY =
  "This Send may have left an empty task. Delete it from your tasks if you don't need it.";

interface DiscardCreatedEpicVariables {
  readonly epicId: string;
  /** The host the Task was created on, which alone may hold it yet. */
  readonly hostId: string;
}

interface DiscardCreatedEpicContext {
  readonly lifetime: AccountWriteLifetime;
  readonly windowHostId: string | null;
  readonly userId: string | null;
}

/**
 * Whether an `epic.createChat`, the mutation that starts a Task's first agent
 * from any surface, is in flight or was sent at `since` or later. Its key names
 * no Task, so one in flight counts for every Task.
 */
function agentCreateSince(queryClient: QueryClient, since: number): boolean {
  return queryClient
    .getMutationCache()
    .findAll({ mutationKey: epicMutationKeys.createChat() })
    .some(
      ({ state }) => state.status === "pending" || state.submittedAt >= since,
    );
}

/**
 * Deletes a Task this window has just created, on the host it was created on,
 * when the Send that created it did not go through and the Task still holds no
 * agent: that Send leaves no Task behind. The Task is open while the Send is
 * being set up, so the person may have started an agent in it, and any row
 * keeps it, as does a read that fails, or any agent create this window has in
 * flight around the read: it can land after it, and the delete is
 * unconditional. Answers whether it was deleted.
 *
 * The chat list is that host's own view, which is the whole of the Task only
 * while it has not reached the cloud: call this only for such a Task
 * (`isAttachPromotionPending`).
 *
 * No progress or outcome toast, since the person never asked for the Task;
 * only a Task left behind by a failure is told.
 */
export function useEpicDiscardCreatedIfEmpty(): (
  variables: DiscardCreatedEpicVariables,
) => Promise<boolean> {
  const activeClient = useHostClient();
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // Read when the delete lands, not subscribed: the Send's surface would
  // otherwise re-render on every navigation for a delete it rarely makes.
  const router = useRouter();
  const clientFor = (variables: DiscardCreatedEpicVariables) =>
    resolveNamedHostClient(binding, variables.hostId);
  // `knownRevision: null` holds no list stamp, so the host always answers
  // `snapshot`; `hasDocReplica: false` asks for the doc-resident rows too.
  const readChats = useHostMutation<
    HostRpcRegistry,
    "epic.listChatRecords",
    unknown,
    DiscardCreatedEpicVariables
  >({
    client: clientFor,
    method: "epic.listChatRecords",
    mapVariables: ({ epicId }) => ({
      epicId,
      hasDocReplica: false,
      knownRevision: null,
    }),
    options: null,
  }).mutateAsync;
  const discard = useHostMutation<
    HostRpcRegistry,
    "epic.batchDelete",
    DiscardCreatedEpicContext,
    DiscardCreatedEpicVariables
  >({
    client: clientFor,
    method: "epic.batchDelete",
    mapVariables: (variables) => ({ ids: [variables.epicId] }),
    idempotencyKey: writeKeyForVariables,
    options: {
      mutationKey: epicMutationKeys.discardCreated(),
      onMutate: () => ({
        lifetime: captureAccountWriteLifetime(),
        windowHostId: activeClient.getActiveHostId(),
        userId: activeClient.getRequestContextUserId(),
      }),
      onSuccess: (data, variables, ctx) => {
        const deletedIds = settleDeletedEpics({
          queryClient,
          navigate,
          activePathname: router.state.location.pathname,
          results: data.results,
          destination: { kind: "direct", hostId: variables.hostId },
          windowHostId: ctx.windowHostId,
          userId: ctx.userId,
          lifetime: ctx.lifetime,
          epicTitlesById: {},
        });
        if (!deletedIds.includes(variables.epicId)) {
          toast.error(DISCARD_CREATED_EPIC_FAILED_COPY);
        }
      },
      onError: (error) => {
        toastFromOwnerHostWriteError(error, DISCARD_CREATED_EPIC_FAILED_COPY);
      },
    },
  }).mutateAsync;
  return async (variables) => {
    const userId = activeClient.getRequestContextUserId();
    const readSentAt = Date.now();
    const createBeforeRead = agentCreateSince(queryClient, readSentAt);
    let holdsAgent: boolean;
    try {
      const chats = await readChats(variables);
      holdsAgent = chats.kind !== "snapshot" || chats.chats.length > 0;
    } catch {
      toast.error(DISCARD_CREATED_EPIC_UNREAD_COPY);
      return false;
    }
    // The read is a wait the account can change in, and a delete never
    // crosses accounts.
    if (
      holdsAgent ||
      activeClient.getRequestContextUserId() !== userId ||
      createBeforeRead ||
      agentCreateSince(queryClient, readSentAt)
    ) {
      return false;
    }
    try {
      const { results } = await discard(variables);
      return results.some(
        (row) => row.taskId === variables.epicId && row.success,
      );
    } catch {
      // `discard`'s `onError` told the person.
      return false;
    }
  };
}

/**
 * epicIds with an in-flight `epic.batchDelete`. Deletion runs in the
 * background - the confirm dialog closes at kickoff - so a row whose Task is
 * still being deleted is rendered again with its delete control, and nothing
 * on the wire deduplicates a second `epic.batchDelete` for the same id. This
 * is read from the mutation cache by the shared key rather than off one hook
 * instance, for the reason `usePendingSetPinnedEpicIds` gives: two batches can
 * be in flight at once and each row must track its own.
 */
export function usePendingDeleteEpicIds(): ReadonlySet<string> {
  const pendingVariables = useMutationStateOf(
    {
      mutationKey: epicMutationKeys.batchDelete(),
      status: "pending",
    },
    selectMutationVariables,
  );
  return useMemo(
    () => pendingDeleteEpicIdsFromVariables(pendingVariables),
    [pendingVariables],
  );
}

/** Reads pending deletes at callback time, avoiding a render-time snapshot. */
export function readPendingDeleteEpicIds(
  queryClient: QueryClient,
): ReadonlySet<string> {
  const pendingVariables = queryClient
    .getMutationCache()
    .findAll({
      mutationKey: epicMutationKeys.batchDelete(),
      status: "pending",
    })
    .map((mutation) => mutation.state.variables);
  return pendingDeleteEpicIdsFromVariables(pendingVariables);
}

function pendingDeleteEpicIdsFromVariables(
  pendingVariables: ReadonlyArray<unknown>,
): ReadonlySet<string> {
  return new Set(
    pendingVariables.flatMap((variables) =>
      isBatchDeleteEpicVariables(variables) ? variables.ids : [],
    ),
  );
}

/**
 * Whether this task's `epic.batchDelete` is still in flight. The confirm
 * dialog closes at kickoff, so a row is back on screen while the host deletes
 * the task, and opening it then raced the delete. A row that lists a task
 * reads this to show the delete in progress.
 */
export function useIsEpicDeleteInFlight(epicId: string): boolean {
  return usePendingDeleteEpicIds().has(epicId);
}

/**
 * The same question, asked at the moment of an open rather than rendered:
 * every surface that opens a task from a list refuses one whose delete is in
 * flight. Reads the mutation cache when CALLED, so it costs the list no
 * subscription and cannot answer from a stale render.
 */
export function useEpicDeleteInFlightReader(): (epicId: string) => boolean {
  const queryClient = useQueryClient();
  return useCallback(
    (epicId: string) =>
      queryClient
        .getMutationCache()
        .findAll({
          mutationKey: epicMutationKeys.batchDelete(),
          status: "pending",
        })
        .some((mutation) => {
          const variables: unknown = mutation.state.variables;
          return (
            isBatchDeleteEpicVariables(variables) &&
            variables.ids.includes(epicId)
          );
        }),
    [queryClient],
  );
}

/**
 * Reads the `ids` of a pending delete dispatch. It checks nothing beyond that
 * shape on purpose: the mutation cache has already scoped these variables by
 * `epicMutationKeys.batchDelete()`, and an entry this guard drops reads as
 * SETTLED - the row re-enables mid-flight - which is the direction a pending
 * guard must never fail in.
 */
function isBatchDeleteEpicVariables(
  value: unknown,
): value is { readonly ids: ReadonlyArray<string> } {
  if (value === null || typeof value !== "object") return false;
  return (
    "ids" in value &&
    Array.isArray(value.ids) &&
    value.ids.every((id) => typeof id === "string")
  );
}

export function pickNeighborAfterDeletingEpics(
  tabs: ReadonlyArray<HeaderTab>,
  activePathname: string,
  deletedEpicIds: ReadonlySet<string>,
): DeleteNavigationTarget {
  if (deletedEpicIds.size === 0) return undefined;
  const activeIndex = tabs.findIndex(
    (tab) =>
      tab.kind === "epic" &&
      tab.route === activePathname &&
      deletedEpicIds.has(tab.epicId),
  );
  if (activeIndex === -1) return undefined;
  return pickNeighborAfterRemovingTabs(
    tabs,
    activeIndex,
    (tab) => tab.kind === "epic" && deletedEpicIds.has(tab.epicId),
    isWorkTab,
  );
}

function isWorkTab(tab: HeaderTab): boolean {
  return tab.kind === "epic" || tab.kind === "draft";
}

function collectDeletedEpicTitles(
  epicIds: ReadonlyArray<string>,
  tabs: ReadonlyArray<HeaderTab>,
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope | null,
): Record<string, string> {
  const targetEpicIds = new Set(epicIds);
  if (targetEpicIds.size === 0) return {};
  const titles: Record<string, string> =
    scope === null
      ? {}
      : readEpicTitlesFromCloudTaskCaches(queryClient, scope, epicIds);
  for (const tab of tabs) {
    if (tab.kind !== "epic") continue;
    if (!targetEpicIds.has(tab.epicId)) continue;
    const title = normalizeEpicTitle(tab.name);
    if (title === null) continue;
    titles[tab.epicId] = title;
  }
  return titles;
}

/**
 * What the progress toast says while the host deletes. The in-progress form of
 * {@link deletedEpicSuccessToastMessage}, so the toast reads as one sentence
 * changing tense when the outcome takes its place.
 */
export function epicDeleteProgressToastMessage(
  epicIds: ReadonlyArray<string>,
  epicTitlesById: Readonly<Record<string, string | undefined>>,
): string {
  if (epicIds.length === 1) {
    const title = readEpicTitle(epicTitlesById, epicIds[0]);
    return title === null ? "Deleting task…" : `Deleting task "${title}"…`;
  }
  return `Deleting ${epicIds.length} tasks…`;
}

export function worktreeCleanupProgressToastMessage(
  worktreeCount: number,
): string {
  return `Removing ${worktreeCount} worktree${worktreeCount === 1 ? "" : "s"}…`;
}

export function deletedEpicSuccessToastMessage(
  deletedEpicIds: ReadonlyArray<string>,
  epicTitlesById: Readonly<Record<string, string | undefined>>,
): string {
  if (deletedEpicIds.length === 1) {
    const title = readEpicTitle(epicTitlesById, deletedEpicIds[0]);
    return title === null ? "Task was deleted" : `Task "${title}" was deleted`;
  }
  return `${deletedEpicIds.length} tasks deleted`;
}

function readEpicTitle(
  titlesById: Readonly<Record<string, string | undefined>>,
  epicId: string | undefined,
): string | null {
  if (epicId === undefined) return null;
  const title = titlesById[epicId];
  return title === undefined ? null : normalizeEpicTitle(title);
}

function normalizeEpicTitle(title: string): string | null {
  const trimmed = title.trim();
  return trimmed.length > 0 ? trimmed : null;
}

type EpicDeleteToastLevel = "success" | "warning" | "error";

export interface EpicDeleteToastParts {
  readonly level: EpicDeleteToastLevel;
  readonly message: string;
  /**
   * The host's own reason for the failed rows, or `null` when it sent none.
   *
   * Counting the failures and dropping `errorMessage` was the gap: a batch the
   * host REFUSED - because its local store would not open, or because it could
   * not rule out local state it cannot currently read - is the case where the
   * reason is the whole message, and it rendered as a bare "Couldn't delete
   * task." with nothing to act on. The refusal detail is `${message} ${remedy}`
   * built by `planLocalDeletes`, so the remedy is already in here.
   */
  readonly detail: string | null;
}

// The Task-deletion half of the summary toast, factored so the same message can
// be emitted immediately (no cleanup) or combined with the worktree tally once
// the streamed cleanup settles.
//
// Exported for the same reason its four neighbours are: it is a pure function
// of the response, and the only other way to reach it is to drive the whole
// mutation - host client, router, stream transport - which would put a mock
// scaffold between the assertion and the copy it is asserting.
export function epicDeleteToastParts(args: {
  readonly failures: ReadonlyArray<BatchDeleteItemResult>;
  readonly successes: number;
  readonly total: number;
  readonly deletedIds: ReadonlyArray<string>;
  readonly epicTitlesById: Readonly<Record<string, string>>;
}): EpicDeleteToastParts {
  const { failures, successes, total, deletedIds, epicTitlesById } = args;
  const failureCount = failures.length;
  if (failureCount === 0) {
    return {
      level: "success",
      message: deletedEpicSuccessToastMessage(deletedIds, epicTitlesById),
      detail: null,
    };
  }
  const detail = epicDeleteFailureDetail(failures, epicTitlesById);
  if (successes === 0) {
    return {
      level: "error",
      message:
        failureCount === 1
          ? "Couldn't delete task."
          : `Couldn't delete ${failureCount} tasks.`,
      detail,
    };
  }
  return {
    level: "warning",
    message: `Deleted ${successes} of ${total} tasks`,
    detail,
  };
}

/**
 * The tasks still there, and why, for the toast's description: one part per
 * distinct reason, since a whole-batch refusal (`refuseWholeBatch`) writes the
 * SAME sentence onto every id while a mixed batch's rows can fail for
 * genuinely different ones.
 *
 * Kept out of the report-issue contexts by its callers, exactly as
 * `worktreeCleanupFailureDetail` is: a task's name is the person's own, and the
 * reasons are host-authored operator copy that can name an absolute path on
 * the user's disk.
 */
function epicDeleteFailureDetail(
  failures: ReadonlyArray<BatchDeleteItemResult>,
  epicTitlesById: Readonly<Record<string, string>>,
): string | null {
  const idsByReason = new Map<string, string[]>();
  for (const failure of failures) {
    const reason = failure.errorMessage?.trim() ?? "";
    const ids = idsByReason.get(reason);
    if (ids === undefined) idsByReason.set(reason, [failure.taskId]);
    else ids.push(failure.taskId);
  }
  const reasonCount = [...idsByReason.keys()].filter(
    (reason) => reason !== "",
  ).length;
  const parts =
    reasonCount > MAX_LISTED_DELETE_REASONS
      ? [{ reason: "", ids: failures.map((failure) => failure.taskId) }]
      : [...idsByReason].map(([reason, ids]) => ({ reason, ids }));
  let namesLeft = MAX_NAMED_FAILURES;
  const sentences = parts.flatMap(({ reason, ids }) => {
    const names = ids
      .flatMap((id) => readEpicTitle(epicTitlesById, id) ?? [])
      .slice(0, namesLeft);
    const stillHere = stillHereSentence(
      names,
      ids.length - names.length,
      namesLeft < MAX_NAMED_FAILURES,
    );
    namesLeft -= names.length;
    const why =
      ids.length > 1 ? (DELETE_REASONS_FOR_MANY[reason] ?? reason) : reason;
    const text = [stillHere, why].filter((part) => part !== "").join(" ");
    return text === "" ? [] : [text];
  });
  return sentences.length === 0 ? null : sentences.join(" · ");
}

const taskNames = new Intl.ListFormat("en", { type: "conjunction" });

function stillHereSentence(
  names: ReadonlyArray<string>,
  unnamedCount: number,
  followsNames: boolean,
): string {
  // With no name to give, the count above it already says as much.
  if (names.length === 0 && !followsNames) return "";
  const listed =
    unnamedCount === 0 ? names : [...names, `${unnamedCount} more`];
  const many = names.length + unnamedCount > 1;
  return `${taskNames.format(listed)} ${many ? "are" : "is"} still here.`;
}

/** Up to this many tasks are named; the rest are counted. */
const MAX_NAMED_FAILURES = 3;

/** This app's own reasons, which name one task, worded for several. */
const DELETE_REASONS_FOR_MANY: Readonly<Record<string, string | undefined>> = {
  [EPIC_DELETE_SIGNED_OUT_MESSAGE]:
    "They were not deleted because Traycer couldn't confirm your sign-in. Try again once you're signed in.",
  [EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE]:
    "They were not deleted because the signed-in account changed after you chose them. Choose them again to delete them.",
  [EPIC_DELETE_SIGN_IN_ENDED_MESSAGE]:
    "They were not deleted because the sign-in ended before they were sent. Choose them again to delete them.",
  [EPIC_DELETE_HOST_UNREACHABLE_MESSAGE]:
    "They were not deleted because Traycer can't reach the host they are on. Try again once that host is reachable.",
};

/** The titles, with a name for each failed task the caches had none for. */
function withLeftBehindTitles(
  epicTitlesById: Readonly<Record<string, string>>,
  failures: ReadonlyArray<BatchDeleteItemResult>,
  variables: BatchDeleteEpicVariables,
): Readonly<Record<string, string>> {
  const titles = { ...epicTitlesById };
  for (const { taskId } of failures) {
    if (readEpicTitle(titles, taskId) !== null) continue;
    const title = variables.leftBehind?.titleOf(taskId) ?? null;
    if (title !== null) titles[taskId] = title;
  }
  return titles;
}

/**
 * What the toast's Try again does with the tasks left behind; null when there
 * are none, or when only the account that chose them could be asked and it is
 * no longer the one signed in.
 */
function tryDeleteAgain(
  failures: ReadonlyArray<BatchDeleteItemResult>,
  variables: BatchDeleteEpicVariables,
): (() => boolean) | null {
  const { leftBehind } = variables;
  if (leftBehind === undefined || failures.length === 0) return null;
  const accountChanged = failures.some(
    (failure) => failure.errorMessage === EPIC_DELETE_ACCOUNT_CHANGED_MESSAGE,
  );
  if (accountChanged) return null;
  const ids = failures.map((failure) => failure.taskId);
  return () => leftBehind.onTryAgain(ids);
}

/**
 * Beyond this many DISTINCT reasons the toast names the tasks only - the same
 * judgment `worktreeCleanupFailureDetail` makes, and deliberately a
 * smaller number: these are whole host sentences with a remedy in them, not
 * `<path>: <reason>` fragments, so two already fills a toast.
 */
const MAX_LISTED_DELETE_REASONS = 2;

/**
 * `detail` is the toast's on-screen description - the per-path worktree
 * failure reasons, or `null` when the count line is all there is. It stays out
 * of the report-issue contexts below: those are public and must carry fixed
 * product copy, and a reason names an absolute worktree path.
 */
export function emitEpicDeleteToast(
  level: EpicDeleteToastLevel,
  message: string,
  detail: string | null,
  tryAgain: (() => boolean) | null,
): void {
  overMenu(() => raiseEpicDeleteToast(level, message, detail, tryAgain));
}

function raiseEpicDeleteToast(
  level: EpicDeleteToastLevel,
  message: string,
  detail: string | null,
  tryAgain: (() => boolean) | null,
): void {
  if (level === "success") {
    if (detail === null) {
      toast.success(message);
    } else {
      toast.success(message, { description: detail });
    }
    return;
  }
  const options = failureToastOptions(detail, tryAgain);
  if (level === "warning") {
    reportableWarningToast(message, options, {
      title: "Task deletion incomplete",
      message: null,
      code: null,
      source: "Task deletion",
    });
    return;
  }
  reportableErrorToast(message, options, {
    title: "Could not delete tasks",
    message: null,
    code: null,
    source: "Task deletion",
  });
}

/** A toast that offers the tasks again waits to be answered. */
function failureToastOptions(
  detail: string | null,
  tryAgain: (() => boolean) | null,
): ExternalToast | undefined {
  if (detail === null && tryAgain === null) return undefined;
  return {
    ...(detail === null ? {} : { description: detail }),
    ...(tryAgain === null
      ? {}
      : {
          duration: Infinity,
          action: {
            label: "Try again",
            onClick: (event) => {
              if (!tryAgain()) event.preventDefault();
            },
          },
        }),
  };
}

/**
 * Each success's tombstone scope.
 *
 * `home` is `@1.1`; an older host omits it, and absence keeps the
 * released host-scoped behaviour rather than being read as
 * `"cloud"`. That asymmetry is deliberate: account-wide is the
 * destructive direction, and an old host is exactly the peer that
 * produced no evidence for it.
 *
 * A fallback route is the exception: it sent only the ids whose row
 * was cloud-homed, and a stand-in deletes those from the account
 * whatever its minor, so a success there is account-wide even when
 * an older stand-in omits `home`. A stand-in that does state
 * `home: "local"` is still believed.
 */
function splitEpicDeleteScopes(
  results: ReadonlyArray<BatchDeleteItemResult>,
  deletedIds: ReadonlyArray<string>,
  destination: EpicBatchDeleteDestination,
): {
  readonly accountWideIds: ReadonlyArray<string>;
  readonly hostScopedIds: ReadonlyArray<string>;
} {
  const accountWideIds = results.flatMap((result) =>
    result.success &&
    (result.home === "cloud" ||
      (destination.kind === "fallback" && result.home === undefined))
      ? [result.taskId]
      : [],
  );
  return {
    accountWideIds,
    hostScopedIds: deletedIds.filter((id) => !accountWideIds.includes(id)),
  };
}

/**
 * The approved worktrees are on the active host. When another host stood in
 * for it, that machine is down and nothing there can be removed now.
 */
function routedWorktreeCleanupPaths(
  destination: EpicBatchDeleteDestination,
  cleanup: BatchDeleteEpicVariables["worktreeCleanup"],
  deletedIds: ReadonlyArray<string>,
  successes: number,
): ReadonlyArray<string> {
  if (destination.kind !== "direct") return [];
  return eligibleWorktreeCleanupPaths(cleanup, deletedIds, successes);
}

/**
 * How many approved worktree removals a stand-in route left undone: the
 * worktrees are on the active host, which is down. Zero on a direct route.
 */
function skippedWorktreeCleanupCount(
  destination: EpicBatchDeleteDestination,
  cleanup: BatchDeleteEpicVariables["worktreeCleanup"],
  deletedIds: ReadonlyArray<string>,
  successes: number,
): number {
  if (destination.kind === "direct") return 0;
  return eligibleWorktreeCleanupPaths(cleanup, deletedIds, successes).length;
}

/** Why approved worktree removals were not run, for the toast's detail. */
export const WORKTREE_CLEANUP_SKIPPED_DETAIL =
  "Traycer can't reach the task's host, so its worktrees and their files stay on that computer. Remove them in Settings ▸ Worktrees once that host is reachable.";

/**
 * The Task half of the toast, with the approved worktree removals that were
 * not run: the Task is deleted, but the worktrees the person asked to remove
 * are still on disk, so the toast is a warning that says so. Exported with
 * `epicDeleteToastParts` for the same reason.
 */
export function withSkippedWorktreeCleanup(
  parts: EpicDeleteToastParts,
  skipped: number,
): EpicDeleteToastParts {
  if (skipped === 0) return parts;
  return {
    level: parts.level === "error" ? "error" : "warning",
    message: `${parts.message} · ${skipped} worktree${skipped === 1 ? "" : "s"} not removed`,
    detail: joinToastDetails(parts.detail, WORKTREE_CLEANUP_SKIPPED_DETAIL),
  };
}

/** The active host's scope, and the stand-in's when one took the call. */
function invalidateBatchDeleteHostScopes(
  queryClient: QueryClient,
  hostIds: ReadonlyArray<string | null>,
): void {
  for (const hostId of new Set(hostIds)) {
    if (hostId === null) continue;
    void queryClient.invalidateQueries({
      queryKey: hostQueryKeys.scope(hostId),
    });
  }
}

// A worktree is safe to remove only when EVERY owning Task actually succeeded -
// so a partial batch failure never removes a worktree still referenced by a
// Task that failed to delete. Empty when no cleanup was approved or no Task
// succeeded.
function eligibleWorktreeCleanupPaths(
  cleanup: BatchDeleteEpicVariables["worktreeCleanup"],
  deletedIds: ReadonlyArray<string>,
  successes: number,
): ReadonlyArray<string> {
  if (cleanup === null || successes === 0) return [];
  const deletedSet = new Set(deletedIds);
  return cleanup.candidates
    .filter((candidate) =>
      candidate.ownerEpicIds.every((epicId) => deletedSet.has(epicId)),
    )
    .map((candidate) => candidate.worktreePath);
}

export function worktreeCleanupSummary(
  outcome: WorktreeCleanupOutcome,
): string | null {
  const removed = outcome.removed.length;
  const failed = outcome.failed.length;
  const uncertain = outcome.uncertain.length;
  if (removed === 0 && failed === 0 && uncertain === 0) return null;
  const parts: string[] = [];
  if (removed > 0) {
    parts.push(`${removed} worktree${removed === 1 ? "" : "s"} removed`);
  }
  if (failed > 0) {
    parts.push(
      `${failed} worktree${failed === 1 ? "" : "s"} couldn't be removed`,
    );
  }
  // Distinct from "couldn't be removed": the host owns the cleanup command and
  // is still running it, so claiming a failure here would be a guess. The
  // durable completion notification carries the real counts.
  if (uncertain > 0) {
    parts.push(
      `${uncertain} worktree${uncertain === 1 ? "" : "s"} unconfirmed`,
    );
  }
  return parts.join(", ");
}

/**
 * The combined toast, once the streamed worktree cleanup settles.
 *
 * Exported alongside `epicDeleteToastParts` so the JOIN can be pinned where it
 * happens. Testing `joinToastDetails` directly would prove the function and not
 * its use - which half goes first, and whether both are passed at all, are
 * facts about this caller.
 */
export function emitTaskDeleteSummaryToast(
  epicToast: EpicDeleteToastParts,
  outcome: WorktreeCleanupOutcome,
  tryAgain: (() => boolean) | null,
): void {
  const summary = worktreeCleanupSummary(outcome);
  if (summary === null) {
    emitEpicDeleteToast(
      epicToast.level,
      epicToast.message,
      epicToast.detail,
      tryAgain,
    );
    return;
  }
  // A worktree that couldn't be removed - or whose removal we never saw
  // confirmed - downgrades the combined toast to a warning even when every
  // Task deleted cleanly.
  const level =
    outcome.failed.length > 0 || outcome.uncertain.length > 0
      ? "warning"
      : epicToast.level;
  // BOTH halves, in the order the toast's own message names them. The two can
  // co-occur - a batch where some rows were refused and an approved worktree
  // removal then failed - and dropping either leaves the toast counting a
  // failure it does not explain.
  const detail = joinToastDetails(
    epicToast.detail,
    worktreeCleanupFailureDetail(outcome.failed),
  );
  emitEpicDeleteToast(
    level,
    `${epicToast.message} · ${summary}`,
    detail,
    tryAgain,
  );
}

function joinToastDetails(
  first: string | null,
  second: string | null,
): string | null {
  const parts = [first, second].filter(
    (part): part is string => part !== null && part.length > 0,
  );
  return parts.length === 0 ? null : parts.join(" · ");
}

// Refresh the host-wide worktree list plus the shared binding-backed caches
// after the cleanup lands, so Settings ▸ Worktrees and the folder/worktree
// pickers stop showing the removed worktrees. Shares the Settings delete
// flow's invalidation slice; see the helper for the refetchType rationale.
function invalidateWorktreeCachesForHost(
  queryClient: QueryClient,
  hostId: string,
): void {
  invalidateWorktreeListingAndBindingCaches(queryClient, hostId);
}

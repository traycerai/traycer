import { hostWriteFailureOutcome } from "@/lib/host/host-write-outcome";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { accountWideAnswerer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { useMemo } from "react";
import {
  useQueryClient,
  type Query,
  type QueryClient,
} from "@tanstack/react-query";
import {
  useMutationStateOf,
  selectMutationVariables,
} from "@/hooks/use-mutation-state-of";
import { invalidateEpicListPinned } from "@/hooks/epic/use-epic-list-pinned-query";
import { useHostMutation } from "@/hooks/host/use-host-query";
import {
  useHostBinding,
  useHostClient,
  type HostRpcRegistry,
} from "@/lib/host";
import { resolveNamedHostClient } from "@/lib/host/binding-host-client";
import { useCallback } from "react";
import { toastFromHostError } from "@/lib/host-error-toast";
import { overMenu } from "@/lib/toast/over-menu";
import { toastIndeterminateHostWrite } from "@/lib/owner-host-write-error-toast";
import { isUntoldSaveFailure } from "@/lib/environment/settings-save-follow";
import {
  cloudEpicTasksQueryKeyMatchesScope,
  type CloudEpicTasksCacheScope,
  epicPinReadingQueryKeyMatchesScope,
  epicTaskContextsQueryKeyMatchesScope,
  restartInFlightFirstTaskContextsReads,
  setEpicPinnedInCloudTaskCaches,
  setEpicPinnedInTaskContextsCaches,
} from "@/lib/cloud-epic-tasks-query/cache";
import { epicMutationKeys } from "@/lib/query-keys";
import {
  resetCloudEpicTasksPagesForScope,
  setCloudEpicTasksPagePinned,
} from "@/stores/epics/cloud-epic-tasks-pages-store";
import { historyPinUnavailableTooltip } from "@/components/epics/history-pin-availability";
import { negotiatedSetPinnedServesLocalHome } from "@/lib/epic-pin-admission";
import { readNegotiatedMethodVersion } from "@/lib/host/read-negotiated-method-version";
import { noteHistoryConfirmedWrite } from "@/lib/view-replica/history-replica";
import { notePinnedConfirmedWrite } from "@/lib/view-replica/pinned-replica";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { toast } from "sonner";
import { readHostServingDecision } from "@/lib/host/serving-decision";

/**
 * Check cloud authority again at dispatch. A menu or Undo toast can outlive
 * the session verdict that enabled it, and the host connection carries no
 * renderer verdict. Only {@link isLocalHomePinExempt} permits a local write
 * without spending cloud authority.
 */
export const EPIC_PIN_UNAUTHORIZED_MESSAGE =
  "pin refused: the session holds no cloud verdict";

interface SetEpicPinnedMutationContext {
  readonly hostId: string | null;
  readonly userId: string | null;
}

export interface SetEpicPinnedVariables {
  readonly epicId: string;
  readonly pinned: boolean;
  /**
   * One hook serves several hosts and Undo can outlive the row. Carry the
   * owning host per dispatch, or null to follow the window. Another host
   * could route a local pin to the cloud where the epic has no row.
   * This dispatch hint stays off the wire.
   */
  readonly hostId: string | null;
  /**
   * Reuse the local-home decision that enabled the control so render and
   * dispatch agree. Never send it. The host determines durability from its
   * own epicHomeVerdict.
   */
  readonly isLocalHome: boolean;
}

/**
 * Patch the dispatch host's History pages optimistically because the response
 * confirms the requested bit. The pending row is disabled, so inverting the
 * bit can roll it back. Reconcile uncertain pool writes instead.
 * A pin can move rows across pages. Reset stale cursors and reject in-flight
 * tails by generation before refetching so pagination cannot skip rows.
 */
export function useEpicSetPinned() {
  const followingClient = useHostClient();
  const binding = useHostBinding();
  const queryClient = useQueryClient();
  const clientForVariables = useCallback(
    (variables: SetEpicPinnedVariables) =>
      variables.hostId === null
        ? followingClient
        : resolveNamedHostClient(binding, variables.hostId),
    [binding, followingClient],
  );
  // TVariables defaults to the narrower wire request without the explicit
  // dispatch variables type.
  return useHostMutation<
    HostRpcRegistry,
    "epic.setPinned",
    SetEpicPinnedMutationContext,
    SetEpicPinnedVariables
  >({
    client: clientForVariables,
    method: "epic.setPinned",
    mapVariables: ({ epicId, pinned }) => ({ epicId, pinned }),
    options: {
      mutationKey: epicMutationKeys.setPinned(),
      onMutate: async (
        variables: SetEpicPinnedVariables,
      ): Promise<SetEpicPinnedMutationContext> => {
        // Use the same host for admission, optimistic updates and dispatch.
        const dispatchClient = clientForVariables(variables);
        // Prefer the named ID. The client can report null until its row
        // resolves while dispatch awaits onMutate, leaving the write without
        // a host for the optimistic patch or invalidation.
        const hostId =
          variables.hostId ?? dispatchClient?.getActiveHostId() ?? null;
        // Before the optimistic patch: a refused dispatch reaches `onError`
        // with no context, and the inverse patch must have nothing to undo.
        if (!epicPinDispatchAdmitted(variables, hostId)) {
          throw new Error(EPIC_PIN_UNAUTHORIZED_MESSAGE);
        }
        const userId = dispatchClient?.getRequestContextUserId() ?? null;
        if (userId !== null) {
          await cancelInFlightTaskContextsReads(
            queryClient,
            userId,
            variables.epicId,
          );
        }
        if (hostId !== null && userId !== null) {
          applyPinnedPatch(
            queryClient,
            { hostId, userId },
            variables.epicId,
            variables.pinned,
          );
        }
        return { hostId, userId };
      },
      onSuccess: async (
        _response,
        variables: SetEpicPinnedVariables,
        ctx: SetEpicPinnedMutationContext,
      ) => {
        if (ctx.hostId === null || ctx.userId === null) return;
        const scope = { hostId: ctx.hostId, userId: ctx.userId };
        // A cached History or Pinned page from before this pin would put the
        // old bit back on the next cold open.
        noteHistoryConfirmedWrite(ctx.userId);
        notePinnedConfirmedWrite(ctx.userId);
        // Cancel stale refetches and patch found rows across this user's hosts
        // to avoid reloading whole batches for one pin. A host-keyed copy can
        // stay stale indefinitely. Propagate only the committed bit because
        // another host may already have it and inverse rollback would be wrong
        // there. Pool writes can still refresh the window's computer below.
        await cancelInFlightTaskContextsReads(
          queryClient,
          ctx.userId,
          variables.epicId,
        );
        const accountScope = { hostId: null, userId: ctx.userId };
        setEpicPinnedInTaskContextsCaches(
          queryClient,
          accountScope,
          variables.epicId,
          variables.pinned,
        );
        // Restart first reads separately. They have no data to patch and may
        // still return the old bit if a refetch joins them.
        await restartInFlightFirstTaskContextsReads(
          queryClient,
          (queryKey) =>
            epicTaskContextsQueryKeyMatchesScope(queryKey, accountScope) &&
            taskContextsQueryKeyAsksFor(queryKey, variables.epicId),
        );
        const windowContexts =
          ctx.hostId === POOL_HOST_ID
            ? windowComputerPinContexts(
                followingClient,
                ctx.userId,
                variables.epicId,
              )
            : null;
        if (windowContexts !== null) {
          await queryClient.invalidateQueries(windowContexts.filters);
          // The computer's context cache can still answer with the old bit.
          // Acknowledgment from the writer is stronger evidence for this pin.
          setEpicPinnedInTaskContextsCaches(
            queryClient,
            windowContexts.scope,
            variables.epicId,
            variables.pinned,
          );
        }
        await Promise.all([
          reconcilePinPages(queryClient, scope),
          invalidateEpicListPinned(
            queryClient,
            followingClient.getActiveHostId() ?? ctx.hostId,
          ),
        ]);
      },
      onError: async (error, variables, ctx) => {
        if (error.message === EPIC_PIN_UNAUTHORIZED_MESSAGE) {
          overMenu(() =>
            toast.error(historyPinUnavailableTooltip("unverified-session")),
          );
          return;
        }
        // A pin refused before it was sent, or answered by the host, rolls
        // back below; one that may have reached the pool reconciles here.
        // Either way its toast is said only where its press may be told, and
        // the cache work runs regardless.
        if (
          ctx?.hostId === POOL_HOST_ID &&
          hostWriteFailureOutcome(error, ctx.hostId) === "unknown"
        ) {
          if (!isUntoldSaveFailure(error))
            overMenu(toastIndeterminateHostWrite);
          if (ctx.userId === null) return;
          const scope = { hostId: ctx.hostId, userId: ctx.userId };
          const contexts = windowComputerPinContexts(
            followingClient,
            ctx.userId,
            variables.epicId,
          );
          if (contexts !== null)
            await queryClient.cancelQueries(contexts.filters, { revert: true });
          await Promise.all([
            reconcilePinPages(queryClient, scope),
            invalidateEpicListPinned(
              queryClient,
              followingClient.getActiveHostId() ?? ctx.hostId,
            ),
            contexts === null
              ? null
              : queryClient.invalidateQueries(contexts.filters),
          ]);
          return;
        }
        if (ctx !== undefined && ctx.hostId !== null && ctx.userId !== null) {
          applyPinnedPatch(
            queryClient,
            { hostId: ctx.hostId, userId: ctx.userId },
            variables.epicId,
            !variables.pinned,
          );
        }
        overMenu(() =>
          toastFromHostError(error, "Couldn't update pinned task."),
        );
      },
    },
  });
}

function windowComputerPinContexts(
  client: HostClient<HostRpcRegistry>,
  userId: string,
  epicId: string,
) {
  const serving = readHostServingDecision((id) => client.resolveHostById(id));
  const peer = serving.servingPeer;
  if (
    peer === null ||
    accountWideAnswerer("epic.listTasks", null, serving) !== "computer"
  )
    return null;
  const scope = { hostId: peer.hostId, userId };
  return {
    scope,
    filters: {
      predicate: (query: Query) =>
        epicTaskContextsQueryKeyMatchesScope(query.queryKey, scope) &&
        taskContextsQueryKeyAsksFor(query.queryKey, epicId),
    },
  };
}

export async function reconcilePinPages(
  queryClient: QueryClient,
  scope: CloudEpicTasksCacheScope & { readonly hostId: string },
): Promise<void> {
  const matchesPage = (query: Query): boolean =>
    cloudEpicTasksQueryKeyMatchesScope(query.queryKey, scope) ||
    epicPinReadingQueryKeyMatchesScope(query.queryKey, scope);
  if (scope.hostId === POOL_HOST_ID)
    await queryClient.cancelQueries(
      { predicate: matchesPage },
      { revert: false },
    );
  resetCloudEpicTasksPagesForScope(scope.hostId, scope.userId);
  // Include the owning host's pin readings used by local rows. Discard
  // inactive copies for the next visit and refresh active ones now.
  queryClient.removeQueries({
    type: "inactive",
    predicate: matchesPage,
  });
  await queryClient.invalidateQueries({
    type: "active",
    predicate: matchesPage,
  });
}

/**
 * Exported because the tab strip guards its own two entry points with it - the
 * menu and Undo. Share the live session and negotiation check with onMutate
 * so the UI can skip a refused write before the mutation throws.
 */
export function epicPinDispatchAdmitted(
  variables: SetEpicPinnedVariables,
  followingHostId: string | null,
): boolean {
  // Prefer the named peer so the menu and dispatch check the same host.
  const dispatchHostId = variables.hostId ?? followingHostId;
  if (isLocalHomePinExempt(variables, dispatchHostId)) return true;
  return authorizesCloudCapability(useAuthStore.getState().status);
}

/**
 * Version 1.0 only writes to the cloud, and 1.1 still needs cloud authority
 * for cloud rows. Exempt only local rows on a host supporting 1.1. Recheck
 * at dispatch because the host can roll back before Undo. An unknown host
 * or manifest still requires cloud authority.
 */
function isLocalHomePinExempt(
  variables: SetEpicPinnedVariables,
  hostId: string | null,
): boolean {
  if (!variables.isLocalHome || hostId === null) return false;
  return negotiatedSetPinnedServesLocalHome(
    readNegotiatedMethodVersion(hostId, "epic.setPinned"),
  );
}

/**
 * Cancel stale refetches across hosts because the tab strip can read from
 * a different host than the pin owner. Revert to the pre-fetch data.
 * Without revert, query-core records a cancellation error that History
 * can display indefinitely when no later patch clears it.
 */
async function cancelInFlightTaskContextsReads(
  queryClient: QueryClient,
  userId: string,
  epicId: string,
): Promise<void> {
  await queryClient.cancelQueries(
    {
      fetchStatus: "fetching",
      // Only a REFETCH of a query that already holds data. Cancelling a
      // first fetch would strand it pending and idle - a spinner nothing
      // resolves - and it has no cached bit for a late response to overwrite.
      predicate: (query) =>
        query.state.data !== undefined &&
        epicTaskContextsQueryKeyMatchesScope(query.queryKey, {
          hostId: null,
          userId,
        }) &&
        taskContextsQueryKeyAsksFor(query.queryKey, epicId),
    },
    { revert: true },
  );
}

function taskContextsQueryKeyAsksFor(
  queryKey: readonly unknown[],
  epicId: string,
): boolean {
  const params = queryKey[3];
  return (
    params !== null &&
    typeof params === "object" &&
    "taskIds" in params &&
    Array.isArray(params.taskIds) &&
    params.taskIds.includes(epicId)
  );
}

function applyPinnedPatch(
  queryClient: QueryClient,
  scope: { readonly hostId: string; readonly userId: string },
  epicId: string,
  pinned: boolean,
): void {
  setEpicPinnedInCloudTaskCaches(queryClient, scope, epicId, pinned);
  setCloudEpicTasksPagePinned(scope.hostId, scope.userId, epicId, pinned);
}

/**
 * Read the mutation cache so concurrent rows stay disabled. A shared
 * mutation observer shows only its most recent call.
 */
export function usePendingSetPinnedEpicIds(): ReadonlySet<string> {
  const pendingVariables = useMutationStateOf(
    {
      mutationKey: epicMutationKeys.setPinned(),
      status: "pending",
    },
    selectMutationVariables,
  );

  return useMemo(
    () =>
      new Set(
        pendingVariables.flatMap((variables) =>
          isSetEpicPinnedVariables(variables) ? [variables.epicId] : [],
        ),
      ),
    [pendingVariables],
  );
}

/**
 * In-flight `epic.setPinned` writes on this device, keyed by epic id to the
 * requested `pinned` bit. The Pinned block applies these on top of the read so
 * pin and unpin move a row on the click.
 */
export function usePendingSetPinnedChanges(): ReadonlyMap<string, boolean> {
  const pendingVariables = useMutationStateOf(
    {
      mutationKey: epicMutationKeys.setPinned(),
      status: "pending",
    },
    selectMutationVariables,
  );

  return useMemo(() => {
    const changes = new Map<string, boolean>();
    for (const variables of pendingVariables) {
      if (isSetEpicPinnedVariables(variables)) {
        changes.set(variables.epicId, variables.pinned);
      }
    }
    return changes;
  }, [pendingVariables]);
}

type PendingSetPinnedIdentity = {
  readonly epicId: string;
  readonly pinned: boolean;
};

/**
 * The cache already selects pin writes by key. Require only the fields
 * read by pending indicators. Requiring dispatch metadata like isLocalHome
 * could hide a pending write and re-enable its control mid-flight.
 */
function isSetEpicPinnedVariables(
  value: unknown,
): value is PendingSetPinnedIdentity {
  if (value === null || typeof value !== "object") return false;
  return (
    "epicId" in value &&
    typeof value.epicId === "string" &&
    "pinned" in value &&
    typeof value.pinned === "boolean"
  );
}

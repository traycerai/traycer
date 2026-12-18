import { useRef } from "react";
import {
  useQueryClient,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { toast } from "sonner";
import type {
  ListPinnedTasksResponse,
  ListTaskLight,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  hostRpcServingTierHostId,
  readProcessHostRpcTierPlan,
} from "@traycer-clients/shared/host-client/host-rpc-routing";
import { useCloudChatViewerId } from "@/hooks/chats/use-cloud-chat-queries";
import { invalidateEpicListPinned } from "@/hooks/epic/use-epic-list-pinned-query";
import { reconcilePinPages } from "@/hooks/epic/use-epic-set-pinned-mutation";
import {
  hostQueryEntryKey,
  useHostMutation,
} from "@/hooks/host/use-host-query";
import { usePoolTierHostClient } from "@/hooks/host/use-pool-tier";
import {
  LIST_CLOUD_TASKS_REQUEST,
  readHistoryPagePeerId,
} from "@/lib/cloud-epic-tasks-query/query";
import { useHostClient, type HostRpcRegistry } from "@/lib/host";
import { readAppServingDecision } from "@/lib/host/app-serving-decision";
import { toastFromHostError } from "@/lib/host-error-toast";
import { epicMutationKeys } from "@/lib/query-keys";
import { noteHistoryConfirmedWrite } from "@/lib/view-replica/history-replica";
import {
  LIST_PINNED_TASKS_REQUEST,
  rememberPinnedList,
} from "@/lib/view-replica/pinned-replica";

const REORDER_ERROR_MESSAGE = "Couldn't save the order.";

export interface ReorderPinnedVariables {
  /** Cloud pinned task ids (`home !== "local"`) in the dragged order. */
  readonly taskIds: readonly string[];
  readonly expectedVersion: string;
  /** Full reordered pinned list (cloud + local) written optimistically. */
  readonly optimisticTasks: readonly ListTaskLight[];
}

interface ReorderPinnedMutationContext {
  readonly callerHostId: string | null;
  readonly servingHostId: string | null;
  readonly viewerUserId: string;
  readonly queryKey: QueryKey;
  readonly previousData: ListPinnedTasksResponse | undefined;
}

interface RefreshedVersionRecord {
  readonly viewerUserId: string;
  readonly servingHostId: string | null;
  readonly version: string;
}

/**
 * Saves a reordered list of cloud pinned tasks (`epic.reorderPinned@1.0`).
 *
 * Optimistically updates the captured `epic.listPinned` cache entry on drop.
 * On `{ saved: true }`, adopts the response's `version`, persists the saved
 * copy for cold starts, marks History's replica confirmed, and invalidates
 * History pages so they pick up the new order. On `{ saved: false }`, restores
 * the prior order at once and refetches quietly; a subsequent refusal sent
 * from that refreshed list's `version` surfaces "Couldn't save the order."
 * On transport/host error, restores the prior order and toasts the error.
 */
export function useEpicReorderPinned() {
  const client = usePoolTierHostClient(useHostClient());
  const viewerUserId = useCloudChatViewerId();
  const queryClient = useQueryClient();
  const refreshedRef = useRef<RefreshedVersionRecord | null>(null);
  const refusalSeqRef = useRef(0);

  return useHostMutation<
    HostRpcRegistry,
    "epic.reorderPinned",
    ReorderPinnedMutationContext,
    ReorderPinnedVariables
  >({
    client,
    method: "epic.reorderPinned",
    mapVariables: ({ taskIds, expectedVersion }) => ({
      taskIds: [...taskIds],
      expectedVersion,
    }),
    options: {
      mutationKey: epicMutationKeys.reorderPinned(),
      onMutate: async (
        variables: ReorderPinnedVariables,
      ): Promise<ReorderPinnedMutationContext> => {
        const serving = readAppServingDecision();
        const callerHostId = client.getActiveHostId();
        const servingHostId = hostRpcServingTierHostId(
          "epic.listPinned",
          callerHostId,
          readProcessHostRpcTierPlan(),
          null,
          serving,
          null,
        );
        const queryKey = hostQueryEntryKey<HostRpcRegistry, "epic.listPinned">({
          hostId: callerHostId,
          effectiveHostId: null,
          method: "epic.listPinned",
          params: LIST_PINNED_TASKS_REQUEST,
          cacheKeyIdentity: [viewerUserId],
          serving,
        });
        await queryClient.cancelQueries(
          { queryKey, exact: true },
          { revert: true },
        );
        const previousData =
          queryClient.getQueryData<ListPinnedTasksResponse>(queryKey);
        queryClient.setQueryData<ListPinnedTasksResponse>(queryKey, {
          version: variables.expectedVersion,
          tasks: [...variables.optimisticTasks],
        });
        return {
          callerHostId,
          servingHostId,
          viewerUserId,
          queryKey,
          previousData,
        };
      },
      onSuccess: async (
        response,
        variables: ReorderPinnedVariables,
        ctx: ReorderPinnedMutationContext,
      ) => {
        if (response.saved) {
          refusalSeqRef.current += 1;
          refreshedRef.current = null;
          // Cancel any `epic.listPinned` read started while the reorder was in
          // flight (such as a debounced `historyInvalidation` from an earlier
          // change) so its pre-save response cannot overwrite the saved order.
          await queryClient.cancelQueries(
            { queryKey: ctx.queryKey, exact: true },
            { revert: true },
          );
          const savedPage: ListPinnedTasksResponse = {
            version: response.version,
            tasks: [...variables.optimisticTasks],
          };
          queryClient.setQueryData<ListPinnedTasksResponse>(
            ctx.queryKey,
            savedPage,
          );
          rememberPinnedList({
            accountId: ctx.viewerUserId,
            servingTier: ctx.servingHostId,
            page: savedPage,
            observedAt: Date.now(),
          });
          if (ctx.viewerUserId.length > 0) {
            noteHistoryConfirmedWrite(ctx.viewerUserId);
            const historyHostId =
              readHistoryPagePeerId(
                client,
                ctx.callerHostId,
                LIST_CLOUD_TASKS_REQUEST,
              ) ?? ctx.servingHostId;
            if (historyHostId !== null) {
              await reconcilePinPages(queryClient, {
                hostId: historyHostId,
                userId: ctx.viewerUserId,
              });
            }
          }
          return;
        }

        const kept = refreshedRef.current;
        const refusedAfterRefresh =
          kept !== null &&
          kept.viewerUserId === ctx.viewerUserId &&
          kept.servingHostId === ctx.servingHostId &&
          variables.expectedVersion === kept.version;
        refreshedRef.current = null;
        const seq = refusalSeqRef.current + 1;
        refusalSeqRef.current = seq;
        restorePreviousPinnedList(queryClient, ctx.queryKey, ctx.previousData);
        if (refusedAfterRefresh) {
          toast.error(REORDER_ERROR_MESSAGE);
        }
        await invalidateEpicListPinned(queryClient, ctx.callerHostId);
        if (refusalSeqRef.current !== seq) return;
        const refreshed = readRefreshedPinnedVersion(queryClient, ctx);
        if (refreshed !== null) {
          refreshedRef.current = refreshed;
        }
      },
      onError: (error, _variables, ctx) => {
        if (ctx !== undefined) {
          if (ctx.previousData !== undefined) {
            queryClient.setQueryData<ListPinnedTasksResponse>(
              ctx.queryKey,
              ctx.previousData,
            );
          } else {
            // Restart active observers after clearing the optimistic value so
            // an initial `epic.listPinned` read cancelled in `onMutate` is not
            // left stranded pending/idle.
            void queryClient.resetQueries({
              queryKey: ctx.queryKey,
              exact: true,
            });
          }
        }
        toastFromHostError(error, REORDER_ERROR_MESSAGE);
      },
    },
  });
}

function restorePreviousPinnedList(
  queryClient: QueryClient,
  queryKey: QueryKey,
  previousData: ListPinnedTasksResponse | undefined,
): void {
  if (previousData !== undefined) {
    queryClient.setQueryData<ListPinnedTasksResponse>(queryKey, previousData);
    return;
  }
  queryClient.getQueryCache().find({ queryKey, exact: true })?.reset();
}

function readRefreshedPinnedVersion(
  queryClient: QueryClient,
  ctx: ReorderPinnedMutationContext,
): RefreshedVersionRecord | null {
  const serving = readAppServingDecision();
  const servingHostId = hostRpcServingTierHostId(
    "epic.listPinned",
    ctx.callerHostId,
    readProcessHostRpcTierPlan(),
    null,
    serving,
    null,
  );
  const queryKey = hostQueryEntryKey<HostRpcRegistry, "epic.listPinned">({
    hostId: ctx.callerHostId,
    effectiveHostId: null,
    method: "epic.listPinned",
    params: LIST_PINNED_TASKS_REQUEST,
    cacheKeyIdentity: [ctx.viewerUserId],
    serving,
  });
  const state = queryClient.getQueryState<ListPinnedTasksResponse>(queryKey);
  if (
    state === undefined ||
    state.status !== "success" ||
    state.isInvalidated ||
    state.data === undefined
  ) {
    return null;
  }
  return {
    viewerUserId: ctx.viewerUserId,
    servingHostId,
    version: state.data.version,
  };
}

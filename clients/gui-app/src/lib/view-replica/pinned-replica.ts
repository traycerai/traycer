import {
  listPinnedTasksResponseSchema,
  type ListPinnedTasksRequest,
  type ListPinnedTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  clientUnaryCanonicalVersion,
  viewReplicaRequestScope,
  type ViewReplicaAddress,
} from "@traycer-clients/shared/view-replica/identity";
import { ViewReplicaService } from "@traycer-clients/shared/view-replica/service";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query/query";
import { taskRowScope } from "@/lib/view-replica/history-replica";
import {
  useViewReplicaPaint,
  viewReplicaStore,
} from "@/lib/view-replica/view-replica-store";
import { admitsLocalPlane, type AuthStatus } from "@/stores/auth/auth-store";

const SERVICE = "epic.listPinned";

export const LIST_PINNED_TASKS_REQUEST: ListPinnedTasksRequest = {
  extensionPhaseVersion: LIST_CLOUD_TASKS_REQUEST.extensionPhaseVersion,
  extensionEpicVersion: LIST_CLOUD_TASKS_REQUEST.extensionEpicVersion,
};

/**
 * The account's pinned tasks list in the replica tier.
 *
 * Keeps `{ version }` as the shell and scopes each row by `taskRowScope` so a
 * team's pins drop out of the cached copy when membership in that team is
 * withdrawn. Painting this copy at start lets the Pinned block draw at once
 * with no jump while the live read is in flight.
 */
export const pinnedReplicaService =
  new ViewReplicaService<ListPinnedTasksResponse>({
    service: SERVICE,
    canonicalVersion: clientUnaryCanonicalVersion(SERVICE),
    split: (page) => ({
      shell: { version: page.version },
      rows: page.tasks.map((task) => ({
        scope: taskRowScope(task),
        value: task,
      })),
    }),
    join: (shell, rows) => {
      if (typeof shell !== "object" || shell === null) return null;
      const parsed = listPinnedTasksResponseSchema.safeParse({
        ...shell,
        tasks: rows,
      });
      return parsed.success ? parsed.data : null;
    },
    asJoined: (page) => page,
    asCached: (page) => page,
  });

export function pinnedReplicaAddress(
  accountId: string,
  servingTier: string,
): ViewReplicaAddress {
  return {
    accountId,
    service: SERVICE,
    servingTier,
    requestScope: viewReplicaRequestScope(LIST_PINNED_TASKS_REQUEST),
  };
}

/**
 * The replica's saved pinned list for the signed-in account and serving tier,
 * or `undefined` on a miss. Keyed by the signed-in account so one account's
 * pins never paint for another.
 */
export function usePinnedReplica(
  identity: { readonly status: AuthStatus; readonly userId: string | null },
  servingTier: string | null,
): ListPinnedTasksResponse | undefined {
  const accountId = admitsLocalPlane(identity.status) ? identity.userId : null;
  const page = useViewReplicaPaint(
    pinnedReplicaService,
    accountId === null || servingTier === null
      ? null
      : pinnedReplicaAddress(accountId, servingTier),
  );
  return page ?? undefined;
}

/** Records an answered pinned list or saved reorder for cold-start paint. */
export function rememberPinnedList(input: {
  readonly accountId: string;
  readonly servingTier: string | null;
  readonly page: ListPinnedTasksResponse;
  readonly observedAt: number;
}): void {
  if (input.servingTier === null || input.accountId.length === 0) return;
  const address = pinnedReplicaAddress(input.accountId, input.servingTier);
  viewReplicaStore.write(pinnedReplicaService, address, input.page, {
    observedAt: input.observedAt,
    sourceGeneration: null,
  });
}

/** A pin write was confirmed: older pinned lists must not paint. */
export function notePinnedConfirmedWrite(accountId: string): void {
  viewReplicaStore.noteConfirmedWrite(accountId, SERVICE, {
    at: Date.now(),
    generation: null,
  });
}

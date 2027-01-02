import { directlyGrantedTask } from "@/lib/history-composition/history-row-peer";
import { useMemo } from "react";
import { authorizedHomes } from "@/components/environments/authorized-homes";
import {
  listTasksResponseSchema,
  type ListTaskLight,
  type ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import {
  clientUnaryCanonicalVersion,
  viewReplicaRequestScope,
  type ViewReplicaAddress,
} from "@traycer-clients/shared/view-replica/identity";
import {
  ACCOUNT_ROW_SCOPE,
  organizationRowScope,
  type ViewReplicaRowScope,
} from "@traycer-clients/shared/view-replica/row-scope";
import { ViewReplicaService } from "@traycer-clients/shared/view-replica/service";
import type { ListCloudTasksRequest } from "@/lib/cloud-epic-tasks-query/query";
import {
  useViewReplicaPaint,
  viewReplicaStore,
} from "@/lib/view-replica/view-replica-store";
import {
  admitsLocalPlane,
  useAuthStore,
  type AuthContextMetadata,
  type EpicShareableTeam,
  type AuthStatus,
} from "@/stores/auth/auth-store";

const SERVICE = "epic.listTasks";

/**
 * History's first page in the replica tier.
 *
 * A row's scope is read from its own grant: a task the viewer sees through a
 * team (an `organization` grant) is that team's row, and every other row
 * (their own, shared by name, by link) is the account's. A cached page paints
 * as `cloudPage: "unavailable"`: rows the person had, not the serving tier's
 * current answer. Its cursor is dropped, since a cursor names a position in a
 * listing that has moved on.
 *
 * History's local contribution (local-homed rows, tombstones, completeness)
 * is registered on {@link historyReplicaService} by
 * `HistoryLocalContributionMount`, so no cached History page paints without
 * it.
 */
export const historyReplicaService = new ViewReplicaService<ListTasksResponse>({
  service: SERVICE,
  canonicalVersion: clientUnaryCanonicalVersion(SERVICE),
  split: (page) => {
    const { tasks, ...shell } = page;
    return {
      shell,
      rows: tasks.map((task) => ({ scope: taskRowScope(task), value: task })),
    };
  },
  join: (shell, rows) => {
    if (typeof shell !== "object" || shell === null) return null;
    const parsed = listTasksResponseSchema.safeParse({
      ...shell,
      tasks: rows,
    });
    return parsed.success ? parsed.data : null;
  },
  asJoined: (page) => page,
  asCached: (page, withdrawnScopes) => {
    const completeness = page.completeness;
    return {
      ...page,
      nextCursor: undefined,
      completeness:
        completeness === undefined
          ? undefined
          : {
              ...completeness,
              cloudPage: "unavailable",
              // The counts include rows a withdrawal removed.
              facets:
                withdrawnScopes.length > 0 ? "partial" : completeness.facets,
            },
    };
  },
});

export function taskRowScope(task: ListTaskLight): ViewReplicaRowScope {
  const permission = task.epic?.permission ?? task.phase?.permission ?? null;
  if (
    permission?.accessType === "organization" &&
    permission.organizationId !== undefined &&
    permission.organizationId.length > 0
  ) {
    return organizationRowScope(permission.organizationId);
  }
  return ACCOUNT_ROW_SCOPE;
}

/**
 * The replica address of History's first page, or `null` for a page the
 * replica does not keep. Only the unfiltered listing is kept: it is the page
 * History paints when it opens, one per sort, while a search or filter is a
 * page the person asked for and waits on anyway.
 */
export function historyReplicaAddress(
  accountId: string,
  servingTier: string,
  request: ListCloudTasksRequest,
): ViewReplicaAddress | null {
  if (request.filters !== null) return null;
  return {
    accountId,
    service: SERVICE,
    servingTier,
    requestScope: viewReplicaRequestScope(request),
  };
}

// A previous session can still have a team grant after losing a single
// environment. Check those stamped rows before the live page arrives.
function visibleReplica(
  page: ListTasksResponse | null,
  accountId: string | null,
  metadata: AuthContextMetadata | null,
  teams: readonly EpicShareableTeam[],
) {
  if (!page?.tasks.some((row) => row.taskHome)) return page;
  const directory =
    metadata?.userId === accountId ? metadata.directory : undefined;
  // The offline session snapshot has no directory. Only a fresh directory
  // for the replica's account can establish that a home is missing.
  if (!directory || !accountId) return page;
  const joined = new Set(
    authorizedHomes(directory, teams, accountId).map((home) => home.id),
  );
  const tasks = page.tasks.filter(
    (row) =>
      !row.taskHome ||
      row.home === "local" ||
      directlyGrantedTask(row, accountId) ||
      joined.has(row.taskHome.homeEnvironmentId),
  );
  if (tasks.length === page.tasks.length) return page;
  return {
    ...page,
    tasks,
    completeness: page.completeness && {
      ...page.completeness,
      facets: "partial" as const,
    },
  };
}

/**
 * The replica's History page for this request, for the signed-in account, or
 * `undefined` for a miss. A read of the account's own cached rows: it keys by
 * the signed-in identity, not the host's request context, and dispatches
 * nothing.
 */
export function useHistoryReplicaPage(
  identity: { readonly status: AuthStatus; readonly userId: string | null },
  hostId: string | null,
  request: ListCloudTasksRequest,
): ListTasksResponse | undefined {
  const accountId = admitsLocalPlane(identity.status) ? identity.userId : null;
  const page = useViewReplicaPaint(
    historyReplicaService,
    accountId === null || hostId === null
      ? null
      : historyReplicaAddress(accountId, hostId, request),
  );
  const metadata = useAuthStore((state) => state.contextMetadata);
  const teams = useAuthStore((state) => state.shareableTeams);
  return useMemo(
    () => visibleReplica(page, accountId, metadata, teams) ?? undefined,
    [page, accountId, metadata, teams],
  );
}

/** The page {@link useHistoryReplicaPage} paints, read once from a callback. */
export function readHistoryReplicaPage(
  accountId: string,
  hostId: string,
  request: ListCloudTasksRequest,
): ListTasksResponse | null {
  const address = historyReplicaAddress(accountId, hostId, request);
  if (address === null) return null;
  const hit = viewReplicaStore.read(historyReplicaService, address);
  if (hit === null) return null;
  const page = historyReplicaService.paintableFrom(
    historyReplicaService.admitFirstPaint(hit.page, address),
  );
  const { contextMetadata, shareableTeams } = useAuthStore.getState();
  return visibleReplica(page, accountId, contextMetadata, shareableTeams);
}

/**
 * Records a first page the serving tier settled. A page whose cloud half is
 * still owed (`pending`) or missing (`unavailable`) is not the account's
 * listing and is not kept over the last one that was.
 */
export function rememberHistoryFirstPage(input: {
  readonly accountId: string;
  readonly hostId: string | null;
  readonly request: ListCloudTasksRequest;
  readonly page: ListTasksResponse;
  readonly observedAt: number;
}): void {
  const cloudPage = input.page.completeness?.cloudPage;
  if (cloudPage !== undefined && cloudPage !== "settled") return;
  if (input.hostId === null) return;
  const address = historyReplicaAddress(
    input.accountId,
    input.hostId,
    input.request,
  );
  if (address === null) return;
  viewReplicaStore.write(historyReplicaService, address, input.page, {
    observedAt: input.observedAt,
    sourceGeneration: null,
  });
}

/** A History write (a pin) was confirmed: older pages must not paint. */
export function noteHistoryConfirmedWrite(accountId: string): void {
  viewReplicaStore.noteConfirmedWrite(accountId, SERVICE, {
    at: Date.now(),
    generation: null,
  });
}

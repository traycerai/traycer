import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  hasOrganizationFilters,
  type ListCloudTasksRequest,
} from "@/lib/cloud-epic-tasks-query/query";
import {
  composeHistoryPage,
  type HistoryHostContribution,
} from "@/lib/history-composition/compose-history-page";
import type { HistoryHostContributionState } from "@/lib/history-composition/history-local-contribution";
import {
  historyPageFromAddress,
  type HistoryListedPage,
} from "@/lib/history-composition/history-row-peer";

const ABSENT_HISTORY_CONTRIBUTION: HistoryHostContribution = { kind: "absent" };

interface HistoryProjectionInput {
  readonly replicaPage?: ListTasksResponse;
  readonly hostId: string;
  readonly request: ListCloudTasksRequest;
  readonly contribution: HistoryHostContributionState | undefined;
  readonly contributingPeerId: string | null;
  readonly cursorPage: boolean;
}

function offlineRows(
  page: ListTasksResponse,
  input: HistoryProjectionInput,
): ListTasksResponse {
  const read =
    input.contribution?.kind === "contributed" ? input.contribution.read : null;

  if (
    page.completeness?.cloudPage === "unavailable" &&
    !input.cursorPage &&
    input.request.filters === null
  ) {
    const pending = new Set(
      input.hostId === POOL_HOST_ID
        ? read?.syncPendingTaskIds
        : page.syncPendingTaskIds,
    );
    const tasks =
      input.hostId === POOL_HOST_ID
        ? page.tasks.filter(
            (row) => row.epic?.light && pending.has(row.epic.light.id),
          )
        : page.tasks;
    const known = new Set([
      ...tasks.map((row) => row.epic?.light?.id),
      ...(read?.tombstonedEpicIds ?? []),
    ]);
    const cached =
      input.replicaPage?.tasks.filter((row) => {
        const id = row.epic?.light?.id;
        return (
          id &&
          row.home === "cloud" &&
          row.epic?.permission?.role === "owner" &&
          row.epic.permission.accessType === "direct" &&
          !known.has(id) &&
          pending.has(id)
        );
      }) ?? [];
    return { ...page, tasks: [...tasks, ...cached] };
  }
  return page;
}

export function projectHistoryPage(
  page: ListTasksResponse,
  input: HistoryProjectionInput,
): HistoryListedPage {
  const projected = offlineRows(page, input);
  const listed = historyPageFromAddress(projected, input.hostId);
  if (input.hostId !== POOL_HOST_ID) return listed;
  const { contribution, cursorPage, request } = input;
  const firstPagePlacement = hasOrganizationFilters(request.filters)
    ? "unprovable-filter"
    : "admit";
  return composeHistoryPage({
    page: listed,
    contributingPeerId: input.contributingPeerId,
    contribution:
      contribution === undefined || contribution.kind === "pending"
        ? ABSENT_HISTORY_CONTRIBUTION
        : contribution,
    sort: request.sort,
    query: request.filters?.query,
    placement: cursorPage ? "cursor-page" : firstPagePlacement,
  });
}

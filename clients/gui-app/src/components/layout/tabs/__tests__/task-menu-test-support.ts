/**
 * What the tests of a task's menus stand in for: the reads that go to the
 * network (the task's context, the person's seats, whether the server allows a
 * move) and the organization context they are keyed on.
 */
import { queryOptions, useQuery } from "@tanstack/react-query";
import { vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import {
  hostRpcRegistry,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import {
  isFoundTaskContext,
  type GetTaskContextsResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { OrganizationContextValue } from "@/hooks/organization/organization-context";
import type {
  EpicTaskContexts,
  UseEpicGetTaskContextsOptions,
} from "@/hooks/epic/use-epic-get-task-contexts-query";
import type {
  TaskMoveTeam,
  TaskMoveTeams,
} from "@/hooks/task-move/use-task-move-teams";
import type { HistoryListedTask } from "@/lib/history-composition/history-row-peer";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { organizationViewSource } from "@/__tests__/organization-view-source";

export const ACME: TaskMoveTeam = {
  teamId: "team-acme",
  environmentId: "env-acme",
  name: "Acme",
};
export const NORTH: TaskMoveTeam = {
  teamId: "team-north",
  environmentId: "env-north",
  name: "Northwind",
};

/** The person's seats and the server's answer on moves, as a test sets them. */
export const moveHarness: {
  teams: TaskMoveTeams;
  available: boolean | null;
  /** False, a task's lookup does not run, as with a sleeping computer. */
  computerReachable: boolean;
} = {
  teams: { targets: [], adminOf: new Set(), known: false },
  available: null,
  computerReachable: true,
};

/** Two teams to move to, no Admin seat, and a server that allows the move. */
export function resetMoveHarness(): void {
  moveHarness.teams = {
    targets: [ACME, NORTH],
    adminOf: new Set(),
    known: true,
  };
  moveHarness.available = true;
  moveHarness.computerReachable = true;
}

/** `useEpicGetTaskContexts` over `load`, for a `vi.mock` of its module. */
export function taskContextsHookFrom(
  load: () => Promise<GetTaskContextsResponse>,
) {
  return function useTaskContexts(
    taskIds: readonly string[],
    userId: string | null,
    options: UseEpicGetTaskContextsOptions,
  ): EpicTaskContexts {
    const query = useQuery(
      queryOptions({
        queryKey: hostQueryKeys.epicTaskContexts(
          "host-1",
          userId ?? "unknown-user",
          taskIds,
        ),
        queryFn: load,
        enabled:
          options.enabled && userId !== null && moveHarness.computerReachable,
        retry: false,
      }),
    );
    // The query cache holds the wire response, as the real hook's does, so
    // readers that scan other surfaces' cached batches see the real shape.
    const tasksById = new Map<string, HistoryListedTask>();
    for (const [taskId, resolution] of Object.entries(
      query.data?.tasks ?? {},
    )) {
      if (isFoundTaskContext(resolution))
        tasksById.set(taskId, { ...resolution.task, listedByPeerId: "host-1" });
    }
    return {
      tasksById,
      resolutionsById: new Map(),
      pendingTaskIds: new Set<string>(),
      localHomedTaskIds: new Set(query.data?.localHomedTaskIds ?? []),
      homeAnsweredTaskIds: new Set<string>(),
      ownerEnvironmentAnsweredTaskIds: new Set<string>(),
      taskIdsWithHomeAnswer: new Set(
        Object.entries(query.data?.tasks ?? {}).flatMap(
          ([taskId, resolution]) =>
            resolution.status === "confirmed-absent" ||
            (isFoundTaskContext(resolution) &&
              query.data?.localHomedTaskIds !== undefined)
              ? [taskId]
              : [],
        ),
      ),
      isFetching: query.isFetching,
      isPending: query.isPending,
      error: query.error,
      refetch: () => Promise.resolve(),
      refetchBatches: [],
    };
  };
}

export const organizationClient = new HostClient<HostRpcRegistry>({
  registry: hostRpcRegistry,
  invalidator: { invalidateHostScope: () => undefined },
  messenger: new MockHostMessenger<HostRpcRegistry>({
    registry: hostRpcRegistry,
    requestId: () => "request-1",
    handlers: {},
  }),
});
export const activeHostId = vi
  .spyOn(organizationClient, "getActiveHostId")
  .mockReturnValue("host-1");
vi.spyOn(organizationClient, "getRequestContextUserId").mockReturnValue(
  "user-1",
);

export function organizationFixture(
  view: OrganizationView | undefined,
): OrganizationContextValue {
  return {
    client: organizationClient,
    supported: true,
    hostSupport: true,
    userId: "user-1",
    createsTeamLabels: true,
    ...organizationViewSource(view),
    register: () => () => undefined,
    command: () => Promise.resolve(undefined),
    refresh: () => Promise.resolve(undefined),
    openDialog: vi.fn(),
  };
}

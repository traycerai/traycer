import type { QueryClient } from "@tanstack/react-query";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { LocalHostSnapshot } from "@traycer-clients/shared/platform/runner-host";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { rememberHistoryFirstPage } from "@/lib/view-replica/history-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";

/** The computer a fixture lists tasks from, as `?host=1` and `?viewer=1` make it the app's. */
export const FIXTURE_LOCAL_HOST: LocalHostSnapshot = {
  hostId: "fixture-host-workstation",
  websocketUrl: "ws://127.0.0.1:9/workstation",
  version: "2.0.0",
  pid: 1,
  systemHostName: "workstation-7",
  displayName: "workstation-7",
  availability: "available",
};

const PERSONAL: EnvironmentDescriptorV11 = {
  environmentId: "env-personal",
  ownerKind: "user",
  ownerId: "fixture-user",
  roomId: "room-personal",
  label: "Personal",
  effectiveRole: "owner",
  kind: "personal",
  hostCount: 1,
  providerHandle: null,
};

const TEAM: EnvironmentDescriptorV11 = {
  environmentId: "env-acme",
  ownerKind: "organization",
  ownerId: "org-acme",
  roomId: "room-acme",
  label: "acme",
  effectiveRole: "editor",
  kind: "team",
  hostCount: 2,
  providerHandle: "acme",
};

/** Where a seeded task lists: the viewer's own, a team's by a teammate, or shared by a teammate. */
export type SeededPlacement = "personal" | "team" | "shared";

export interface SeededTask {
  readonly id: string;
  readonly title: string;
  readonly placement: SeededPlacement;
}

/** Tasks the listing answers as factories; every other one is a task. */
const seededFactories = new Set<string>();

/** Answers `ids` as factories in every listing seeded after. */
export function seedFactoryTasks(ids: ReadonlyArray<string>): void {
  for (const id of ids) seededFactories.add(id);
}

const VIEWER_ID = "fixture-user";
const TEAMMATE_ID = "fixture-teammate";

function environmentOf(placement: SeededPlacement): {
  readonly ownerEnvironmentId?: string;
} {
  switch (placement) {
    case "personal":
      return { ownerEnvironmentId: PERSONAL.environmentId };
    case "team":
      return { ownerEnvironmentId: TEAM.environmentId };
    case "shared":
      return {};
  }
}

function listed(task: SeededTask): ListTaskLight {
  const own = task.placement === "personal";
  const creatorId = own ? VIEWER_ID : TEAMMATE_ID;
  return {
    epic: {
      light: {
        id: task.id,
        title: task.title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: creatorId,
        version: "1.0.0",
      },
      permission: {
        role: "editor",
        accessType: "direct",
        userId: creatorId,
        grantedBy: creatorId,
        grantedAt: 0,
      },
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    home: "cloud",
    // A row is placed by its environment first; a shared one names none.
    ...environmentOf(task.placement),
    kind: seededFactories.has(task.id) ? "factory" : "task",
  };
}

/**
 * Answers the task list's two reads without a signed request context: the
 * environment directory (Personal and a team "acme") and the History listing,
 * whose rows name their environment as `tasks` place them. The listing is the
 * replica's page for each of `hostIds`, the serving hosts the list may read it
 * as.
 */
export async function seedListedTasks(input: {
  readonly queryClient: QueryClient;
  readonly accountId: string;
  readonly hostIds: readonly string[];
  readonly tasks: readonly SeededTask[];
  /** Whether the person is in the team "acme" as well as having Personal. */
  readonly includeTeam: boolean;
  /** The team's name in the directory, or `null` for the fixture's "acme". */
  readonly teamLabel: string | null;
}): Promise<void> {
  input.queryClient.setQueryData(
    [
      ...hostQueryKeys.method(
        ENVIRONMENT_CLOUD_QUERY_SCOPE,
        "environment.list",
        {},
      ),
      input.accountId,
      [],
    ],
    {
      environments: input.includeTeam
        ? [
            PERSONAL,
            input.teamLabel === null
              ? TEAM
              : { ...TEAM, label: input.teamLabel },
          ]
        : [PERSONAL],
    },
  );
  const page: ListTasksResponse = {
    tasks: input.tasks.map(listed),
    hasMore: false,
  };
  // Reads miss until the account's replica is warmed, as the app does at sign-in.
  await viewReplicaStore.warm(input.accountId);
  for (const hostId of input.hostIds) {
    rememberHistoryFirstPage({
      accountId: input.accountId,
      hostId,
      request: LIST_CLOUD_TASKS_REQUEST,
      page,
      observedAt: Date.now(),
    });
  }
}

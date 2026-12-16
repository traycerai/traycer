import type { QueryClient } from "@tanstack/react-query";
import type {
  ListTaskLight,
  ListTasksResponse,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { EnvironmentDescriptorV11 } from "@traycer/protocol/host/environment/contracts";
import { LIST_CLOUD_TASKS_REQUEST } from "@/lib/cloud-epic-tasks-query";
import { hostQueryKeys } from "@/lib/query-keys";
import { ENVIRONMENT_CLOUD_QUERY_SCOPE } from "@/hooks/environment/use-environment-cloud";
import { rememberHistoryFirstPage } from "@/lib/view-replica/history-replica";
import { viewReplicaStore } from "@/lib/view-replica/view-replica-store";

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

function listed(
  id: string,
  title: string,
  ownerEnvironmentId: string,
): ListTaskLight {
  return {
    epic: {
      light: {
        id,
        title,
        initialUserPrompt: "",
        ticketCount: 0,
        specCount: 0,
        storyCount: 0,
        reviewCount: 0,
        status: "draft",
        createdAt: 0,
        updatedAt: 0,
        createdBy: "fixture-user",
        version: "1.0.0",
      },
      permission: {
        role: "editor",
        accessType: "direct",
        userId: "fixture-user",
        grantedBy: "fixture-user",
        grantedAt: 0,
      },
      repos: [],
      workspaces: [],
      roomInfo: null,
    },
    pinned: false,
    home: "cloud",
    ownerEnvironmentId,
    kind: "task",
  };
}

/**
 * Answers the task list's two reads without a signed request context: the
 * environment directory (Personal and a team "acme") and the History listing,
 * whose rows name their owning environment. The listing is the replica's page
 * for each of `hostIds`, the serving hosts the list may read it as.
 */
export async function seedPersonalTasks(input: {
  readonly queryClient: QueryClient;
  readonly accountId: string;
  readonly hostIds: readonly string[];
  readonly tasks: readonly (readonly [id: string, title: string])[];
  readonly teamTaskIds: readonly string[];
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
      environments: [
        PERSONAL,
        input.teamLabel === null ? TEAM : { ...TEAM, label: input.teamLabel },
      ],
    },
  );
  const page: ListTasksResponse = {
    tasks: input.tasks.map(([id, title]) =>
      listed(
        id,
        title,
        input.teamTaskIds.includes(id)
          ? TEAM.environmentId
          : PERSONAL.environmentId,
      ),
    ),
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

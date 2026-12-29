import { useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ListEpicCollaboratorsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  startingSandboxHostIds,
  subscribeSandboxStarts,
} from "@/components/host/sandbox-starts";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import { useHostOptions } from "@/components/settings/host-scope/use-host-options";
import { useRegisteredHosts } from "@/hooks/auth/use-registered-hosts-query";
import {
  readCloudChatViewerId,
  useCloudChatHasCloudAuthorization,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  selectEpicNodeHostIds,
  useEpicNodeHostIds,
} from "@/hooks/epic/use-epic-node-host-ids";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  canReadCachedCollaborators,
  epicCollaboratorsQueryKey,
} from "@/hooks/epics/epic-collaborators-query-key";
import {
  projectCollaborators,
  useEpicCollaboratorsQuery,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useSandboxRows } from "@/hooks/sandboxes/use-sandbox-list-query";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { lastUsedBotHostId } from "@/lib/bots-in-tasks/last-used-bot-host";
import { useOlderTraycerHostIds } from "@/lib/bots-in-tasks/older-computer";
import {
  NEW_TASK,
  readAccountFacts,
  sandboxListState,
  unfinishedStageHostIds,
  viewerIdOf,
  type AccountFacts,
  type TaskFacts,
} from "@/lib/composer/new-bot-account-facts";
import {
  newBotHost,
  type NewBotHostAnswer,
  type NewBotTaskTeam,
} from "@/lib/composer/new-bot-host";
import { useHostBinding } from "@/lib/host";
import { owningTeamIdOf } from "@/lib/sandboxes/task-sandbox-scope";
import { queryClient } from "@/lib/query-client";
import {
  getEpicSessionHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import { useStagedSandboxStore } from "@/stores/composer/staged-sandbox-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/** {@link newBotHost} for the open task, as its sources change. */
export function useNewBotHost(
  epicId: string,
  stagedAhead: boolean,
): NewBotHostAnswer {
  const account = useAccountFacts();
  const { viewerId } = account;
  const lastUsedHostId = useMaybeEpicStore(
    (state) => lastUsedBotHostId(state, viewerId),
    null,
  );
  const chatsRead = useMaybeEpicStore(
    (state) => state.chatRecordListAuthoritative || state.chatRecordListFailed,
    true,
  );
  const taskHostIds = useEpicNodeHostIds();
  const team = useTaskTeam(epicId);
  return useMemo(
    () =>
      newBotHost({
        ...account,
        lastUsedHostId,
        chatsRead,
        taskHostIds,
        team,
        stagedAhead,
      }),
    [account, lastUsedHostId, chatsRead, taskHostIds, team, stagedAhead],
  );
}

/** {@link newBotHost} for the first bot of a new task. */
export function useNewTaskHost(stagedAhead: boolean): NewBotHostAnswer {
  const account = useAccountFacts();
  return useMemo(
    () => newBotHost({ ...account, ...NEW_TASK, stagedAhead }),
    [account, stagedAhead],
  );
}

function useAccountFacts(): AccountFacts {
  const { hosts } = useHostOptions();
  const auth = useHostBinding()?.auth ?? null;
  const viewerId = useAuthStore(viewerIdOf);
  const registry = useRegisteredHosts();
  const servingHostId = useEffectiveHostId();
  const leases = useSelectionAuthorityStore((state) => state.leases);
  const returnWatchHostIds = useSelectionAuthorityStore(
    (state) => state.returnWatchHostIds,
  );
  const localHostId = useReactiveLocalHostId();
  const thisComputerStarting =
    useHostReadinessController().startPageAwaitingHost;
  const sandboxRows = useSandboxRows();
  const sandboxList = sandboxListState(hosts, {
    hasData: sandboxRows.data !== undefined,
    isError: sandboxRows.isError,
    isPending: sandboxRows.isLoading,
  });
  const stagedHostIds = useStagedSandboxStore(
    useShallow((state) => unfinishedStageHostIds(state.bySurface)),
  );
  const startingHostIds = useSyncExternalStore(subscribeSandboxStarts, () =>
    startingSandboxHostIds(auth).join("\n"),
  );
  const hostIds = useMemo(() => hosts.map(({ hostId }) => hostId), [hosts]);
  const olderHostIds = useOlderTraycerHostIds(hostIds);
  const ownersRead = registry.data !== undefined || !registry.isLoading;
  return useMemo(
    () => ({
      hosts,
      viewerId,
      ownersRead,
      servingHostId,
      leases,
      returnWatchHostIds,
      localHostId,
      thisComputerStarting,
      sandboxList,
      unfinishedSandboxHostIds: new Set([
        ...stagedHostIds,
        ...startingHostIds.split("\n"),
      ]),
      olderHostIds,
    }),
    [
      hosts,
      viewerId,
      ownersRead,
      servingHostId,
      leases,
      returnWatchHostIds,
      localHostId,
      thisComputerStarting,
      sandboxList,
      stagedHostIds,
      startingHostIds,
      olderHostIds,
    ],
  );
}

/** {@link useNewBotHost} now, for a press and for a caller outside React. */
export function readNewBotHost(
  epicId: string,
  stagedAhead: boolean,
): NewBotHostAnswer {
  const account = readAccountFacts();
  return newBotHost({
    ...account,
    ...readTaskChats(epicId, account.viewerId),
    team: readTaskTeam(epicId),
    stagedAhead,
  });
}

function readTaskChats(
  epicId: string,
  viewerId: string | null,
): Omit<TaskFacts, "team"> {
  const task = getOpenEpicRegistry().peek(epicId)?.store.getState();
  if (task === undefined)
    return { lastUsedHostId: null, chatsRead: true, taskHostIds: new Set() };
  return {
    lastUsedHostId: lastUsedBotHostId(task, viewerId),
    chatsRead: task.chatRecordListAuthoritative || task.chatRecordListFailed,
    taskHostIds: new Set(selectEpicNodeHostIds(task)),
  };
}

const TEAM_PENDING: NewBotTaskTeam = { kind: "pending" };
const TEAM_UNKNOWN: NewBotTaskTeam = { kind: "unknown" };

function teamOf(view: EpicCollaboratorsView): NewBotTaskTeam {
  return { kind: "read", teamId: owningTeamIdOf(view) };
}

function useTaskTeam(epicId: string): NewBotTaskTeam {
  const client = useEpicSessionHostClient();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const { data, isLoading } = useEpicCollaboratorsQuery(epicId, {
    client,
    enabled: cloudAuthorized,
    poll: false,
    staleTime: undefined,
  });
  return useMemo(() => {
    if (data !== undefined) return teamOf(data);
    return isLoading ? TEAM_PENDING : TEAM_UNKNOWN;
  }, [data, isLoading]);
}

function readTaskTeam(epicId: string): NewBotTaskTeam {
  const sessionHostId = getEpicSessionHostId(epicId);
  if (
    sessionHostId === null ||
    !authorizesCloudCapability(useAuthStore.getState().status)
  )
    return TEAM_UNKNOWN;
  const state = queryClient.getQueryState<ListEpicCollaboratorsResponse>(
    epicCollaboratorsQueryKey(sessionHostId, epicId, readCloudChatViewerId()),
  );
  if (state?.data !== undefined && canReadCachedCollaborators(state.error))
    return teamOf(projectCollaborators(state.data.collaborators));
  // As the hook reads it: a list nobody is asking for will not answer.
  return state?.status === "pending" && state.fetchStatus === "fetching"
    ? TEAM_PENDING
    : TEAM_UNKNOWN;
}

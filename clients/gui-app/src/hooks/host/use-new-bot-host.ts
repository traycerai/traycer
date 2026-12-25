import { useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import type { ListEpicCollaboratorsResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  startingSandboxHostIds,
  subscribeSandboxStarts,
  type SandboxStartAuth,
} from "@/components/host/sandbox-starts";
import { useHostReadinessController } from "@/components/layout/host-readiness-controller-context";
import { hostChoiceOwner } from "@/components/settings/host-scope/host-choice-consequence";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxSummariesPending,
  sandboxSummariesUnread,
  type SandboxListOutcome,
} from "@/components/settings/host-scope/host-scope-status";
import { readHostOptions } from "@/components/settings/host-scope/read-host-options";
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
import {
  hostNeedsUpdateToStart,
  useOlderTraycerHostIds,
} from "@/lib/bots-in-tasks/older-computer";
import {
  newBotHost,
  type NewBotHostAnswer,
  type NewBotHostFacts,
  type NewBotTaskTeam,
} from "@/lib/composer/new-bot-host";
import { useHostBinding } from "@/lib/host";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { getRunnerHostSnapshot } from "@/lib/host/runner-host-snapshot";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { readThisComputerStarting } from "@/lib/host/this-computer-starting";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import {
  getEpicSessionHostId,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  authorizesCloudCapability,
  useAuthStore,
  type AuthState,
} from "@/stores/auth/auth-store";
import {
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";

/** {@link newBotHost} for the open task, as its sources change. */
export function useNewBotHost(
  epicId: string,
  stagedAhead: boolean,
): NewBotHostAnswer {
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
  const lastUsedHostId = useMaybeEpicStore(
    (state) => lastUsedBotHostId(state, viewerId),
    null,
  );
  const chatsRead = useMaybeEpicStore(
    (state) => state.chatRecordListAuthoritative || state.chatRecordListFailed,
    true,
  );
  const taskHostIds = useEpicNodeHostIds();
  const team = useTaskTeam(epicId, hosts);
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
    () =>
      newBotHost({
        hosts,
        viewerId,
        ownersRead,
        servingHostId,
        leases,
        returnWatchHostIds,
        localHostId,
        thisComputerStarting,
        lastUsedHostId,
        chatsRead,
        taskHostIds,
        team,
        sandboxList,
        unfinishedSandboxHostIds: new Set([
          ...stagedHostIds,
          ...startingHostIds.split("\n"),
        ]),
        olderHostIds,
        stagedAhead,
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
      lastUsedHostId,
      chatsRead,
      taskHostIds,
      team,
      sandboxList,
      stagedHostIds,
      startingHostIds,
      olderHostIds,
      stagedAhead,
    ],
  );
}

/** {@link useNewBotHost} now, for a press and for a caller outside React. */
export function readNewBotHost(
  epicId: string,
  stagedAhead: boolean,
): NewBotHostAnswer {
  const binding = getHostBindingSnapshot();
  const runnerHost = getRunnerHostSnapshot();
  const hosts =
    runnerHost === null
      ? []
      : readHostOptions({
          binding,
          queryClient,
          runnerHost,
          nowMs: Date.now(),
        });
  const auth = binding?.auth ?? null;
  const viewerId = viewerIdOf(useAuthStore.getState());
  const authority = useSelectionAuthorityStore.getState();
  return newBotHost({
    hosts,
    viewerId,
    servingHostId: servingComputerHostIdOf(authority),
    leases: authority.leases,
    returnWatchHostIds: authority.returnWatchHostIds,
    localHostId: readLocalHostIdSnapshot(),
    thisComputerStarting: readThisComputerStarting(),
    ...readTaskChats(epicId, viewerId),
    team: readTaskTeam(epicId, hosts),
    ...readAccountLists(auth, hosts),
    unfinishedSandboxHostIds: new Set([
      ...unfinishedStageHostIds(useStagedSandboxStore.getState().bySurface),
      ...startingSandboxHostIds(auth),
    ]),
    olderHostIds: new Set(
      hosts.map(({ hostId }) => hostId).filter(hostNeedsUpdateToStart),
    ),
    stagedAhead,
  });
}

function readTaskChats(
  epicId: string,
  viewerId: string | null,
): Pick<NewBotHostFacts, "lastUsedHostId" | "chatsRead" | "taskHostIds"> {
  const task = getOpenEpicRegistry().peek(epicId)?.store.getState();
  if (task === undefined)
    return { lastUsedHostId: null, chatsRead: true, taskHostIds: new Set() };
  return {
    lastUsedHostId: lastUsedBotHostId(task, viewerId),
    chatsRead: task.chatRecordListAuthoritative || task.chatRecordListFailed,
    taskHostIds: new Set(selectEpicNodeHostIds(task)),
  };
}

function readAccountLists(
  auth: SandboxStartAuth | null,
  hosts: readonly HostScopeOption[],
): Pick<NewBotHostFacts, "ownersRead" | "sandboxList"> {
  if (auth === null)
    return {
      ownersRead: true,
      sandboxList: sandboxListState(hosts, {
        hasData: false,
        isError: false,
        isPending: false,
      }),
    };
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  const registry = queryClient.getQueryState<RegisteredHostList | null>(
    authQueryKeys.registeredHosts(auth, userId),
  );
  const sandboxes = queryClient.getQueryState<SandboxListResponse | null>(
    sandboxQueryKeys.list(auth, userId),
  );
  return {
    ownersRead:
      registry?.data !== undefined || registry?.fetchStatus !== "fetching",
    sandboxList: sandboxListState(hosts, {
      hasData: sandboxes?.data !== undefined,
      isError: sandboxes?.status === "error",
      isPending: sandboxes?.fetchStatus === "fetching",
    }),
  };
}

function viewerIdOf(state: AuthState): string | null {
  return state.profile?.userId ?? state.contextMetadata?.userId ?? null;
}

function sandboxListState(
  hosts: readonly HostScopeOption[],
  outcome: SandboxListOutcome,
): "read" | "pending" | "failed" {
  if (sandboxSummariesPending(hosts, outcome)) return "pending";
  return sandboxSummariesUnread(hosts, outcome) ? "failed" : "read";
}

/** Sandboxes a composer of this window created and has not been handed yet. */
function unfinishedStageHostIds(
  bySurface: Readonly<Partial<Record<string, StagedSandbox>>>,
): readonly string[] {
  return Object.values(bySurface).flatMap((stage) =>
    stage !== undefined &&
    stage.createdHostId !== null &&
    createdSandboxUnfinished(stage)
      ? [stage.createdHostId]
      : [],
  );
}

/** Created here, and not awake with its settings yet. */
export function createdSandboxUnfinished(stage: StagedSandbox): boolean {
  return (
    stage.target.kind === "new" &&
    stage.createdHostId !== null &&
    stage.phase !== "handoff" &&
    stage.handedOffSandboxId !== stage.createdSandboxId
  );
}

function anyTeamHost(hosts: readonly HostScopeOption[]): boolean {
  return hosts.some((host) => hostChoiceOwner(host).kind === "team");
}

const TEAM_PENDING: NewBotTaskTeam = { kind: "pending" };
const TEAM_UNKNOWN: NewBotTaskTeam = { kind: "unknown" };

function teamOf(view: EpicCollaboratorsView): NewBotTaskTeam {
  return { kind: "read", teamId: view.ownerTeam?.teamId ?? null };
}

/** Asked only while the account can reach a team's host at all. */
function useTaskTeam(
  epicId: string,
  hosts: readonly HostScopeOption[],
): NewBotTaskTeam {
  const client = useEpicSessionHostClient();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const asks = cloudAuthorized && anyTeamHost(hosts);
  const { data, isLoading } = useEpicCollaboratorsQuery(epicId, {
    client,
    enabled: asks,
    poll: false,
    staleTime: undefined,
  });
  return useMemo(() => {
    if (data !== undefined) return teamOf(data);
    return asks && isLoading ? TEAM_PENDING : TEAM_UNKNOWN;
  }, [asks, data, isLoading]);
}

function readTaskTeam(
  epicId: string,
  hosts: readonly HostScopeOption[],
): NewBotTaskTeam {
  const sessionHostId = getEpicSessionHostId(epicId);
  if (
    sessionHostId === null ||
    !authorizesCloudCapability(useAuthStore.getState().status) ||
    !anyTeamHost(hosts)
  )
    return TEAM_UNKNOWN;
  const state = queryClient.getQueryState<ListEpicCollaboratorsResponse>(
    epicCollaboratorsQueryKey(sessionHostId, epicId, readCloudChatViewerId()),
  );
  if (state?.data !== undefined && canReadCachedCollaborators(state.error))
    return teamOf(projectCollaborators(state.data.collaborators));
  return state?.status === "error" ? TEAM_UNKNOWN : TEAM_PENDING;
}

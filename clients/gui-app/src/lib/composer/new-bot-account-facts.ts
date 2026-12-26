import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import {
  startingSandboxHostIds,
  type SandboxStartAuth,
} from "@/components/host/sandbox-starts";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import {
  sandboxSummariesPending,
  sandboxSummariesUnread,
  type SandboxListOutcome,
} from "@/components/settings/host-scope/host-scope-status";
import { readHostOptions } from "@/components/settings/host-scope/read-host-options";
import { hostNeedsUpdateToStart } from "@/lib/host/older-host";
import {
  newBotHost,
  type NewBotHostAnswer,
  type NewBotHostFacts,
} from "@/lib/composer/new-bot-host";
import { readLocalHostIdSnapshot } from "@/lib/host/local-host-id-snapshot";
import { getRunnerHostSnapshot } from "@/lib/host/runner-host-snapshot";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { readThisComputerStarting } from "@/lib/host/this-computer-starting";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { useAuthStore, type AuthState } from "@/stores/auth/auth-store";
import {
  useStagedSandboxStore,
  type StagedSandbox,
} from "@/stores/composer/staged-sandbox-store";
import {
  servingComputerHostIdOf,
  useSelectionAuthorityStore,
} from "@/stores/host/selection-authority-store";

export type TaskFacts = Pick<
  NewBotHostFacts,
  "lastUsedHostId" | "chatsRead" | "taskHostIds" | "team"
>;
export type AccountFacts = Omit<
  NewBotHostFacts,
  keyof TaskFacts | "stagedAhead"
>;

/** A new task has no chats, and no team yet. */
export const NEW_TASK: TaskFacts = {
  lastUsedHostId: null,
  chatsRead: true,
  taskHostIds: new Set(),
  team: null,
};

/** `newBotHost` for the first bot of a new task, now. */
export function readNewTaskHost(stagedAhead: boolean): NewBotHostAnswer {
  return newBotHost({ ...readAccountFacts(), ...NEW_TASK, stagedAhead });
}

export function readAccountFacts(): AccountFacts {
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
  const authority = useSelectionAuthorityStore.getState();
  return {
    hosts,
    viewerId: viewerIdOf(useAuthStore.getState()),
    servingHostId: servingComputerHostIdOf(authority),
    leases: authority.leases,
    returnWatchHostIds: authority.returnWatchHostIds,
    localHostId: readLocalHostIdSnapshot(),
    thisComputerStarting: readThisComputerStarting(),
    ...readAccountLists(auth, hosts),
    unfinishedSandboxHostIds: new Set([
      ...unfinishedStageHostIds(useStagedSandboxStore.getState().bySurface),
      ...startingSandboxHostIds(auth),
    ]),
    olderHostIds: new Set(
      hosts.map(({ hostId }) => hostId).filter(hostNeedsUpdateToStart),
    ),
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

export function viewerIdOf(state: AuthState): string | null {
  return state.profile?.userId ?? state.contextMetadata?.userId ?? null;
}

export function sandboxListState(
  hosts: readonly HostScopeOption[],
  outcome: SandboxListOutcome,
): "read" | "pending" | "failed" {
  if (sandboxSummariesPending(hosts, outcome)) return "pending";
  return sandboxSummariesUnread(hosts, outcome) ? "failed" : "read";
}

/** Sandboxes a composer of this window created and has not been handed yet. */
export function unfinishedStageHostIds(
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

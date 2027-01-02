import type { QueryClient } from "@tanstack/react-query";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import { HOST_NOT_SERVICE_RUN_CODE } from "@traycer-clients/shared/platform/host-service-notices";
import type {
  HostControllerStatus,
  HostInstalledRecord,
  IRunnerHost,
  MutationKind,
} from "@traycer-clients/shared/platform/runner-host";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import {
  buildHostScopeOptions,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { readLocalHostSnapshot } from "@/components/settings/panels/host-settings-panel-hooks";
import { deriveStatus } from "@/components/settings/panels/host-settings-panel-model";
import type { RegisteredHostList } from "@traycer-clients/shared/host-client/remote-fetcher";
import { hostControllerStatusQueryOptions } from "@/hooks/runner/use-runner-host-controller-status-query";
import { settledEnsureFailure } from "@/lib/host/host-ensure-failure";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { resolveDesktopPlatform } from "@/lib/windows/desktop-capabilities";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { signedInTeams } from "@/lib/sandboxes/sandbox-payer";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/**
 * Whether a mutation lane's KIND brings the local host UP - the sense M5's
 * row means by "setting up or starting". `deregister`, `uninstallHost` and
 * `removeTraycer` are TEARDOWN lanes: they are just as busy, but crediting
 * them with "setting up" tells the person watching the row the opposite of
 * what is happening to their machine.
 *
 * Exhaustive over `MutationKind` (not an exclude-list) so a new lane kind
 * fails to compile here naming its missing arm, rather than silently
 * defaulting to one reading or the other.
 */
function mutationBringsHostUp(kind: MutationKind): boolean {
  switch (kind) {
    case "ensure":
    case "apply":
    case "activate":
    case "install":
    case "register":
    case "respawn":
    case "recoverIfDown":
    case "freePortAndRestart":
      return true;
    // `refreshService` rewrites the service definition only; the host is
    // neither brought up nor taken down.
    case "refreshService":
    case "deregister":
    case "uninstallHost":
    case "removeTraycer":
    case "stopHost":
      return false;
  }
}

/** What the host controller's lane says of this machine's row. */
export function localHostLaneFacts(status: HostControllerStatus | undefined): {
  readonly localHostSettingUp: boolean;
  readonly localHostTerminalRunNote: string | null;
} {
  const kind = status?.mutation?.kind ?? null;
  // The row's second line once an ensure has been refused over a host a
  // person started in a terminal that does not answer: main's own words, read
  // where "setting up" is, and gone once that host answers (main clears it).
  const failure = settledEnsureFailure(status, false);
  return {
    localHostSettingUp: kind !== null && mutationBringsHostUp(kind),
    localHostTerminalRunNote:
      failure?.code === HOST_NOT_SERVICE_RUN_CODE ? failure.message : null,
  };
}

/** The rows `useHostOptions` shows, built now from the current sources. */
export function readHostOptions(input: {
  readonly binding: HostRuntimeBinding<HostRpcRegistry> | null;
  readonly queryClient: QueryClient;
  readonly runnerHost: IRunnerHost;
  readonly nowMs: number;
}): readonly HostScopeOption[] {
  const { binding, queryClient, runnerHost, nowMs } = input;
  if (binding === null) return [];
  const userId = useAuthStore.getState().contextMetadata?.userId ?? null;
  const { attached, effectiveHostId, leases } =
    useSelectionAuthorityStore.getState();
  const directory = binding.directory.snapshot();
  const registry = queryClient.getQueryData<RegisteredHostList | null>(
    authQueryKeys.registeredHosts(binding.auth, userId),
  );
  const listKey = sandboxQueryKeys.list(binding.auth, userId);
  const sandboxes = queryClient.getQueryData<SandboxListResponse | null>(
    listKey,
  );
  const management = runnerHost.hostManagement;
  const installed =
    management === null
      ? undefined
      : queryClient.getQueryData<HostInstalledRecord | null>(
          runnerQueryKeys.hostInstalledRecord(management),
        );
  return buildHostScopeOptions({
    directory,
    registry: registry?.hosts ?? [],
    localHostId:
      directory.find((entry) => entry.kind === "local")?.hostId ??
      binding.directory.getLocalEntry()?.hostId ??
      null,
    activeHostId: effectiveHostId,
    localService: deriveStatus(readLocalHostSnapshot(runnerHost), installed),
    localPlatform: resolveDesktopPlatform(runnerHost),
    hasLiveSession: hasReadyRemoteSession,
    leases,
    authorityAttached: attached,
    ...localHostLaneFacts(
      queryClient.getQueryData(
        hostControllerStatusQueryOptions(management).queryKey,
      ),
    ),
    sandboxes: sandboxes?.sandboxes ?? null,
    sandboxListFailed: queryClient.getQueryState(listKey)?.status === "error",
    teams: signedInTeams(useAuthStore.getState()),
    nowMs,
  });
}

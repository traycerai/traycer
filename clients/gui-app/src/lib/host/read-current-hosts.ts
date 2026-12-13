import type { QueryClient } from "@tanstack/react-query";
import type { HostListResponse } from "@traycer/protocol/host/host-status";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { SandboxListResponse } from "@traycer/protocol/host/sandbox-control";
import type { EnvironmentListResponseV11 } from "@traycer/protocol/host/environment/contracts";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote/index";
import {
  buildHostScopeOptions,
  type BuildHostScopeOptionsInput,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import { environmentListKey } from "@/hooks/environment/use-environment-list-query";
import { getHostBindingSnapshot } from "@/lib/host/runtime";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys, sandboxQueryKeys } from "@/lib/query-keys";
import type { HostRuntimeBinding } from "@/providers/host-runtime-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

/** Rebuild the viewer's rows at dispatch without subscribing every link to the fleet. */
export function readCurrentHosts(): readonly HostScopeOption[] {
  const binding = getHostBindingSnapshot();
  if (binding === null) return [];
  return readHostRows(queryClient, binding, {
    localService: undefined,
    localPlatform: null,
    localHostSettingUp: false,
    localHostTerminalRunNote: null,
    nowMs: Date.now(),
  });
}

export function readHostRows(
  client: QueryClient,
  binding: HostRuntimeBinding<HostRpcRegistry>,
  local: Pick<
    BuildHostScopeOptionsInput,
    | "localService"
    | "localPlatform"
    | "localHostSettingUp"
    | "localHostTerminalRunNote"
    | "nowMs"
  >,
): readonly HostScopeOption[] {
  const { contextMetadata, shareableTeams, profile } = useAuthStore.getState();
  const userId = contextMetadata?.userId ?? null;
  const { attached, effectiveHostId, leases, fleetMembership } =
    useSelectionAuthorityStore.getState();
  const directory = binding.directory.snapshot();
  const registry = client.getQueryData<HostListResponse>(
    authQueryKeys.registeredHosts(binding.auth, userId),
  );
  const sandboxes = client.getQueryData<SandboxListResponse>(
    sandboxQueryKeys.list(binding.auth, userId),
  );
  const list =
    userId === null
      ? undefined
      : client.getQueryState<EnvironmentListResponseV11>(
          environmentListKey(userId, shareableTeams),
        );
  return buildHostScopeOptions({
    ...local,
    directory,
    registry: registry?.hosts ?? [],
    localHostId:
      directory.find((entry) => entry.kind === "local")?.hostId ??
      binding.directory.getLocalEntry()?.hostId ??
      null,
    activeHostId: effectiveHostId,
    hasLiveSession: hasReadyRemoteSession,
    leases,
    authorityAttached: attached,
    fleetMembership,
    accountId: profile?.userId,
    sandboxes: sandboxes?.sandboxes ?? null,
    environments:
      list?.status === "success" ? list.data?.environments : undefined,
  });
}

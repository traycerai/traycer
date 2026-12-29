import { use, useCallback, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  HostReadFailure,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  findHostOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { useSettingsEnvironmentDefaultHost } from "@/components/settings/settings-default-host";
import {
  TeamReadFailed,
  TeamReadRetry,
} from "@/components/settings/environment/team-read-failed";
import { HostIdentityCard } from "@/components/settings/host-scope/host-identity-card";
import { hostRowHealth } from "@/components/settings/host-scope/host-health";
import { hostScopeNeedsUpdate } from "@/components/settings/host-scope/host-scope-status";
import { HostUpdateRequiredSlot } from "@/components/settings/host-scope/host-update-required-slot";
import { SettingsPanelShell } from "@/components/settings/settings-panel-shell";
import { SettingsSectionContext } from "@/components/settings/settings-section-context";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { queryKeys } from "@/lib/query-keys";
import { useQueryEntrySubscribe } from "@/lib/query/use-query-entry-subscribe";
import { isHostTransportFailure } from "@/lib/host-error-toast";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

function statusQueryKey(hostId: string) {
  return queryKeys.hostMethod<HostRpcRegistry, "environment.status">(
    hostId,
    "environment.status",
    {},
  );
}

function useHostAwaitingUpdate(
  hosts: readonly HostScopeOption[],
  hostId: string | null,
  nowMs: number,
): HostScopeOption | null {
  // An old host cannot answer environment.status. If no computer serves
  // the window yet, use the update card's host for this row only. As on that
  // card, the version alone decides: a host below the floor is never dialed,
  // so no lease calls it incompatible and its service still reads online.
  const windowHostId = useSelectionAuthorityStore(
    (state) => state.effectiveHostId ?? state.targetHostId,
  );
  if (use(SettingsSectionContext) !== "host") return null;
  const host = findHostOption(hosts, hostId ?? windowHostId);
  if (host === null || !hostScopeNeedsUpdate(host)) return null;
  return {
    ...host,
    health: hostRowHealth({
      demotion: "needs-update",
      health: host.health,
      item: host.item,
      nowMs,
    }),
  };
}

/** No configuration is known yet: never mount a configuration's editors. */
export function UnresolvedEnvironmentPage(): ReactNode {
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const queryClient = useQueryClient();
  const { hostId, isOwnComputer } = useSettingsEnvironmentDefaultHost(
    scope,
    scope.activeHostId,
  );
  const awaitedHost = isOwnComputer
    ? findHostOption(scope.hosts, hostId)
    : scope.host;
  const awaitedScope =
    awaitedHost === scope.host && hostId === scope.hostId
      ? scope
      : {
          ...scope,
          host: awaitedHost,
          hostId: awaitedHost?.hostId ?? null,
          hostLabel: awaitedHost?.name ?? scope.hostLabel,
          isViewingActive: hostId !== null && hostId === scope.activeHostId,
        };
  const subscribe = useQueryEntrySubscribe(
    hostId === null ? null : statusQueryKey(hostId),
  );
  const readFailure = useCallback((): HostRpcError | null => {
    if (hostId === null) return null;
    const state = queryClient.getQueryState<unknown, HostRpcError>(
      statusQueryKey(hostId),
    );
    return state?.status === "error" && state.fetchStatus === "idle"
      ? state.error
      : null;
  }, [queryClient, hostId]);
  const failure = useSyncExternalStore(subscribe, readFailure);
  const retry = (): void => {
    if (hostId === null) return;
    if (failure !== null && isHostTransportFailure(failure)) {
      redialHostForRetry(hostId);
    }
    void queryClient.invalidateQueries({ queryKey: statusQueryKey(hostId) });
  };
  const updateHost = useHostAwaitingUpdate(scope.hosts, hostId, scope.nowMs);
  if (updateHost !== null) {
    return (
      <SettingsPanelShell title="Hosts">
        <HostIdentityCard
          host={updateHost}
          displayName={updateHost.name}
          version={updateHost.version}
          nameAction={null}
          nameInput={null}
          busy={false}
          busySessionCount={null}
          busyBreakdown={null}
          actions={null}
          healthAction={<HostUpdateRequiredSlot host={updateHost} />}
          embedded
        >
          {null}
        </HostIdentityCard>
      </SettingsPanelShell>
    );
  }
  if (scope.host === null && scope.listsFailed) {
    return (
      <HostScopeGate scope={scope} skeleton={null}>
        {null}
      </HostScopeGate>
    );
  }
  if (failure !== null) {
    return (
      <HostReadFailure
        scope={awaitedScope}
        error={failure}
        form="notice"
        retry={<TeamReadRetry onRetry={retry} />}
      >
        <TeamReadFailed
          message="Couldn't read these settings."
          onRetry={retry}
        />
      </HostReadFailure>
    );
  }
  return <SettingsPageLoading testId="environment-source-loading" />;
}

import {
  use,
  useCallback,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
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
  type SettingsHostScope,
  type HostScope,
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
import {
  currentViewerGeneration,
  subscribeViewerGeneration,
} from "@/stores/auth/viewer-generation";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { useHostReadRefusal } from "@/components/settings/host-scope/use-host-read-refusal";
import { SingleHostSettingsPanel } from "@/components/settings/panels/host-settings-panel";
import { useHostsPageTabSelection } from "@/components/settings/panels/host-overview-tab-state";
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

function useStatusFailure(hostId: string | null) {
  const queryClient = useQueryClient();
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
  return { failure, retry };
}

/** No configuration is known yet: never mount a configuration's editors. */
export function UnresolvedEnvironmentPage(): ReactNode {
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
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
  const { failure, retry } = useStatusFailure(hostId);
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
  if (
    isOwnComputer &&
    awaitedHost !== null &&
    use(SettingsSectionContext) === "host"
  ) {
    return <UnresolvedOwnHost host={awaitedHost} scope={awaitedScope} />;
  }
  return <SettingsPageLoading testId="environment-source-loading" />;
}

// The service can confirm an outage without knowing the environment. Hold
// only the identity through startup, never a client or another host's controls.
function UnresolvedOwnHost({
  host,
  scope,
}: {
  readonly host: HostScopeOption;
  readonly scope: HostScope;
}): ReactNode {
  const viewer = useSyncExternalStore(
    subscribeViewerGeneration,
    currentViewerGeneration,
  );
  const pending = useSettingsHostScopeStore(
    (state) => state.pendingHostId !== null || state.editing !== null,
  );
  const refusal = useHostReadRefusal(host.hostId);
  const owner = JSON.stringify([viewer, host.hostId]);
  const [held, setHeld] = useState<string | null>(null);
  const down =
    !host.connectable &&
    (host.health.state === "not-installed" || host.health.state === "stopped");
  if (
    pending ||
    scope.listsFailed ||
    refusal.refused ||
    refusal.outdated ||
    (!down && held !== owner)
  ) {
    if (held !== null) setHeld(null);
    return <SettingsPageLoading testId="environment-source-loading" />;
  }
  if (held !== owner) setHeld(owner);
  const row = { ...host, connectable: false };
  const recovery: SettingsHostScope = {
    ...scope,
    host: row,
    hosts: [row],
    readHostAtDispatch: () => null,
    status: down ? "unreachable" : "connecting",
    client: null,
    shownFromRow: true,
    ...(down ? { localRecovery: true } : {}),
    waitingPersonalHost: false,
    accountListsAnswered: !scope.isLoading,
  };
  return <LocalHostRecovery key={owner} scope={recovery} />;
}

function LocalHostRecovery({
  scope,
}: {
  readonly scope: SettingsHostScope;
}): ReactNode {
  const { tab, selectTab, scopePending } = useHostsPageTabSelection(scope);
  return scopePending ? null : (
    <SingleHostSettingsPanel scope={scope} tab={tab} onSelectTab={selectTab} />
  );
}

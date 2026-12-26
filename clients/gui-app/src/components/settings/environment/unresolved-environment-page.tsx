import { useCallback, useSyncExternalStore, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  HostReadFailure,
  HostScopeGate,
} from "@/components/settings/host-scope/host-scope-gate";
import { findHostOption } from "@/components/settings/host-scope/host-scope-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
} from "@/components/settings/host-scope/use-host-scope";
import { useSettingsEnvironmentDefaultHost } from "@/components/settings/settings-default-host";
import {
  TeamReadFailed,
  TeamReadRetry,
} from "@/components/settings/environment/team-read-failed";
import { SettingsPageLoading } from "@/components/settings/settings-page-loading";
import type { HostRpcRegistry } from "@/lib/host";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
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

/** No configuration is known yet: never mount a configuration's editors. */
export function UnresolvedEnvironmentPage(): ReactNode {
  const scope = useHostScopeFor(WINDOW_HOST_SELECTION);
  const queryClient = useQueryClient();
  const { hostId, isOwnComputer } = useSettingsEnvironmentDefaultHost(
    scope,
    scope.activeHostId,
    false,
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

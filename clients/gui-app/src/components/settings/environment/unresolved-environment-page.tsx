import { use, useCallback, useSyncExternalStore, type ReactNode } from "react";
import {
  useHostReadinessController,
  type DefaultHostReadinessPresentation,
} from "@/components/layout/host-readiness-controller-context";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { useRunnerHostRemovalStateQuery } from "@/hooks/runner/use-runner-host-removal-state-query";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { useRunnerHost } from "@/providers/use-runner-host";
import { useQueryClient } from "@tanstack/react-query";
import {
  HostReadFailure,
  HostScopeGate,
  HostScopeNotice,
} from "@/components/settings/host-scope/host-scope-gate";
import {
  findHostOption,
  type HostScopeOption,
} from "@/components/settings/host-scope/host-scope-model";
import {
  useHostScopeFor,
  WINDOW_HOST_SELECTION,
  type HostScope,
} from "@/components/settings/host-scope/use-host-scope";
import { useSettingsEnvironmentDefaultHost } from "@/components/settings/settings-default-host";
import {
  TeamReadFailed,
  TeamReadRetry,
} from "@/components/settings/environment/team-read-failed";
import { defaultPickHostId } from "@/components/settings/environment/environment-picker-model";
import { useHostsRunningPersonal } from "@/components/settings/environment/use-hosts-running-configuration";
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

/** The wait for a default pick, or the failed read that holds it up. */
function DefaultPickWait(props: {
  readonly scope: HostScope;
  readonly hostId: string | null;
  readonly listFailed: boolean;
}): ReactNode {
  const { scope } = props;
  const needsPersonalHosts =
    defaultPickHostId(scope.hosts, props.hostId) === null;
  const personalHosts = useHostsRunningPersonal(needsPersonalHosts);
  if (props.listFailed) {
    return (
      <HostScopeGate scope={scope} skeleton={null}>
        {null}
      </HostScopeGate>
    );
  }
  if (needsPersonalHosts && personalHosts.state === "failed") {
    return (
      <TeamReadFailed
        message="Couldn't read these settings."
        onRetry={personalHosts.retry}
      />
    );
  }
  return <SettingsPageLoading testId="environment-source-loading" />;
}

/** No configuration is known yet: never mount a configuration's editors. */
export function UnresolvedEnvironmentPage(): ReactNode {
  const { defaultHostPresentation: host } = useHostReadinessController();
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
  const listFailed = scope.host === null && scope.listsFailed;
  const waiting = (
    <DefaultPickWait scope={scope} hostId={hostId} listFailed={listFailed} />
  );
  if (!isOwnComputer || host.localHostState !== "unavailable") return waiting;
  return (
    <OwnComputerWait host={host} hostId={hostId} listFailed={listFailed}>
      {waiting}
    </OwnComputerWait>
  );
}

function OwnComputerWait(props: {
  readonly host: DefaultHostReadinessPresentation;
  readonly hostId: string | null;
  readonly children: ReactNode;
  readonly listFailed: boolean;
}): ReactNode {
  const { host, hostId } = props;
  const runner = useRunnerHost();
  const localId = useReactiveLocalHostId();
  // Failover can turn off the window's removal read while Settings still
  // waits for this computer. Only re-enable the controller's shared query
  // for the machine the desktop identifies as its own.
  const managed =
    runner.hasLocalHost &&
    runner.hostManagement !== null &&
    (host.canManageHost || (localId !== null && hostId === localId));
  const removal = useRunnerHostRemovalStateQuery({
    enabled: managed && !host.canManageHost,
  });
  if (!managed) return props.children;

  const action = recoveryAction(host, removal.isLoading);
  if (action === null) return props.children;
  const removedTitle = removal.data?.removalIncomplete
    ? "Removing Traycer from this computer didn't finish"
    : "You removed Traycer from this computer";
  const card = (
    <HostScopeNotice
      tone="idle"
      title={
        host.removed ? removedTitle : "Traycer isn't running on this computer"
      }
      detail={action.detail}
      testId="settings-start-traycer"
      action={
        <Button
          type="button"
          size="sm"
          disabled={action.busy}
          aria-busy={action.busy}
          onClick={host.removed ? host.reinstall : host.retryProvisioning}
        >
          {action.label}
          {action.busy ? (
            <AgentSpinningDots
              className={undefined}
              testId="settings-start-traycer-pending"
              variant={undefined}
            />
          ) : null}
        </Button>
      }
    />
  );
  if (!props.listFailed) return card;
  return (
    <div className="flex flex-col gap-3">
      {props.children}
      {card}
    </div>
  );
}

const RECOVERY_LABELS = {
  start: "Start Traycer",
  retry: "Try again",
  reinstall: "Reinstall Traycer",
} as const;

function recoveryAction(
  host: DefaultHostReadinessPresentation,
  checkingRemoval: boolean,
) {
  if (host.provisioning || host.recoveryInFlight !== null) {
    return {
      label: RECOVERY_LABELS[host.recoveryInFlight ?? "start"],
      detail: null,
      busy: true,
    };
  }
  if (host.removed) {
    return { label: RECOVERY_LABELS.reinstall, detail: null, busy: false };
  }
  const failure = host.ensureFailure ?? host.provisioningError;
  if (failure !== null) {
    return {
      label: RECOVERY_LABELS.retry,
      detail: failure.message,
      busy: false,
    };
  }
  if (host.stage === "loading" || checkingRemoval) return null;
  return { label: RECOVERY_LABELS.start, detail: null, busy: false };
}

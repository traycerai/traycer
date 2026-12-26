import { createContext, useContext, useEffect, useMemo } from "react";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import type { HostScopeOption } from "@/components/settings/host-scope/host-scope-model";
import { useEffectiveHostId } from "@/hooks/host/use-effective-host-id";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

interface SettingsPageHost {
  readonly hostId: string | null;
  readonly followsServing?: true;
}

export interface SettingsEnvironmentDefaultHost {
  readonly hostId: string | null;
  readonly isOwnComputer: boolean;
}

export interface SettingsEnvironmentHostList {
  readonly hosts: readonly Pick<
    HostScopeOption,
    "hostId" | "isLocalMachine" | "registered" | "sandbox"
  >[];
  readonly isLoading: boolean;
  readonly listsFailed: boolean;
}

export const SettingsDefaultHost = createContext<SettingsPageHost | null>(null);

/**
 * The page's host is the computer that serves the app, for as long as
 * Settings is open: when the app moves to another computer, or to Traycer
 * cloud, the page stays and reads the one that serves now.
 */
export function useOpenSettingsHost(): SettingsPageHost {
  const hostId = useEffectiveHostId();
  const parent = useContext(SettingsDefaultHost);
  const local = useMemo(
    (): SettingsPageHost => ({ hostId, followsServing: true }),
    [hostId],
  );
  return parent ?? local;
}

export function useSettingsDefaultHostId(
  effectiveHostId: string | null,
): string | null {
  const page = useContext(SettingsDefaultHost);
  return page === null ? effectiveHostId : page.hostId;
}

function isOwnEnvironmentTarget(input: {
  readonly list: SettingsEnvironmentHostList;
  readonly targetHostId: string | null;
  readonly leases: readonly HostLeaseSnapshot[];
  readonly departedHostIds: readonly string[];
  readonly registeredTargetHostId: string | null;
  readonly localHostTakingDown: boolean;
}): boolean {
  const { list, targetHostId } = input;
  if (targetHostId === null) return false;
  const target =
    list.hosts.find((host) => host.hostId === targetHostId) ?? null;
  if (target !== null) {
    return target.isLocalMachine && target.sandbox === null;
  }
  if (input.localHostTakingDown) return false;
  if (list.isLoading || list.listsFailed) return true;
  if (input.registeredTargetHostId === targetHostId) return false;
  const lease =
    input.leases.find((entry) => entry.hostId === targetHostId) ?? null;
  if (lease === null) return false;
  if (lease.status !== "dead") return true;
  return (
    lease.dead.reason !== "removed" &&
    input.departedHostIds.includes(targetHostId)
  );
}

/**
 * The computer the unpicked Environment default belongs to. On a desktop with
 * its own local host, that own computer stays the Environment default across
 * restarts and failover — including the live-row gap before a new computer's
 * registration reaches the host list — while an actual removal or foreign
 * retained identity falls back cleanly.
 */
export function useSettingsEnvironmentDefaultHost(
  list: SettingsEnvironmentHostList,
  fallbackHostId: string | null,
  localHostTakingDown: boolean,
): SettingsEnvironmentDefaultHost {
  const page = useContext(SettingsDefaultHost);
  const targetHostId = useSelectionAuthorityStore(
    (state) => state.targetHostId,
  );
  const leases = useSelectionAuthorityStore((state) => state.leases);
  const departedHostIds = useSelectionAuthorityStore(
    (state) => state.departedHostIds,
  );
  const registeredTargetHostId = useSelectionAuthorityStore(
    (state) => state.registeredTargetHostId,
  );
  const registeredOwnHostId =
    targetHostId !== null &&
    list.hosts.some(
      (host) =>
        host.hostId === targetHostId &&
        host.isLocalMachine &&
        host.sandbox === null &&
        host.registered,
    )
      ? targetHostId
      : null;
  useEffect(() => {
    if (registeredOwnHostId !== null) {
      useSelectionAuthorityStore
        .getState()
        .noteRegisteredTargetHost(registeredOwnHostId);
    }
  }, [registeredOwnHostId]);
  if (page !== null && page.followsServing !== true) {
    return { hostId: page.hostId, isOwnComputer: false };
  }
  if (
    targetHostId !== null &&
    isOwnEnvironmentTarget({
      list,
      targetHostId,
      leases,
      departedHostIds,
      registeredTargetHostId,
      localHostTakingDown,
    })
  ) {
    return { hostId: targetHostId, isOwnComputer: true };
  }
  return {
    hostId: page === null ? fallbackHostId : page.hostId,
    isOwnComputer: false,
  };
}

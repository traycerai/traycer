import { createContext, useContext, useMemo } from "react";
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

/**
 * The computer the unpicked Environment default belongs to. On a desktop with
 * its own local host (`targetHostId` listed as `isLocalMachine`), that own
 * computer stays the Environment default across restarts and failover while
 * another computer or Traycer cloud serves the app.
 */
export function useSettingsEnvironmentDefaultHost(
  hosts: readonly Pick<HostScopeOption, "hostId" | "isLocalMachine">[],
  fallbackHostId: string | null,
): SettingsEnvironmentDefaultHost {
  const page = useContext(SettingsDefaultHost);
  const targetHostId = useSelectionAuthorityStore(
    (state) => state.targetHostId,
  );
  if (page !== null && page.followsServing !== true) {
    return { hostId: page.hostId, isOwnComputer: false };
  }
  if (
    targetHostId !== null &&
    hosts.some((host) => host.hostId === targetHostId && host.isLocalMachine)
  ) {
    return { hostId: targetHostId, isOwnComputer: true };
  }
  return {
    hostId: page === null ? fallbackHostId : page.hostId,
    isOwnComputer: false,
  };
}

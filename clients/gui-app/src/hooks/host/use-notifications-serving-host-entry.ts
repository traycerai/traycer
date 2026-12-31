import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useAddressableHostId } from "@/hooks/host/use-addressable-host-id";
import { useReactiveLocalHostEntry } from "@/hooks/host/use-reactive-local-host-entry";
import { useRunnerHostOrNull } from "@/providers/use-runner-host";
import { canServePersonalNotifications } from "@/lib/notifications/notification-computer";

/**
 * The bell stays on this computer even while another computer serves a tab.
 * Only relay-only shells use the bound computer. A booting local computer
 * must never be replaced by the active tab's host.
 *
 * A team computer cannot serve personal notifications. Keep that case
 * distinct from a missing computer so the pool can serve the bell even
 * when the team computer serves the rest of the app.
 */
export function useNotificationsServingHost() {
  const localEntry = useReactiveLocalHostEntry();
  const runnerHost = useRunnerHostOrNull();
  const boundHostId = useAddressableHostId();
  const takesFallback =
    localEntry === null && runnerHost !== null && !runnerHost.hasLocalHost;
  const boundEntry = useHostDirectoryEntry(takesFallback ? boundHostId : null);
  const computer = localEntry ?? (takesFallback ? boundEntry : null);
  const cloudOnly = !canServePersonalNotifications(computer);
  return {
    computer,
    entry: cloudOnly ? null : computer,
    cloudOnly,
    local: localEntry !== null,
  };
}

export function useNotificationsServingHostEntry(): HostDirectoryEntry | null {
  return useNotificationsServingHost().entry;
}

// Both directory hooks tolerate an absent runtime in ordinary chrome.
export function useNotificationsServingHostId(): string | null {
  return useNotificationsServingHostEntry()?.hostId ?? null;
}

// A team computer still carries agent activity for the app.
export function useActivityServingHostId(): string | null {
  return useNotificationsServingHost().computer?.hostId ?? null;
}

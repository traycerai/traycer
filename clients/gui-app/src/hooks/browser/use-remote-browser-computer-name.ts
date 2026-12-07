import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isTeamComputer } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { useReactiveLocalHostId } from "@/hooks/host/use-reactive-local-host-id";
import { hostNameFromLabel, UNNAMED_HOST_LABEL } from "@/lib/host/host-name";

function readTeamDisplayName(entry: RemoteHostDirectoryEntry): string | null {
  const rawTeamName =
    entry.owner?.kind === "team"
      ? entry.owner.name
      : (entry.sandbox?.ownerTeamName ?? null);
  if (rawTeamName === null) return null;
  const trimmed = rawTeamName.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatTeamComputerName(
  baseName: string | null,
  teamName: string | null,
  isSandbox: boolean,
): string {
  if (baseName === null) {
    const fallbackKind = isSandbox ? "Team sandbox" : "Team computer";
    return teamName === null ? fallbackKind : `${fallbackKind} (${teamName})`;
  }
  const kindLabel = isSandbox ? "Team sandbox" : "Team";
  return teamName === null
    ? `${baseName} (${kindLabel})`
    : `${baseName} (${kindLabel} · ${teamName})`;
}

export function formatRemoteBrowserComputerName(
  entry: HostDirectoryEntry | null,
  hostId: string,
  localHostId: string | null,
): string | null {
  if (hostId === localHostId) return null;
  const label = hostNameFromLabel(entry?.label ?? null, hostId);
  const baseName = label === UNNAMED_HOST_LABEL ? null : label;
  if (entry === null || !isRemoteHostDirectoryEntry(entry)) {
    return baseName;
  }
  const teamOwned = isTeamComputer(entry);
  const isSandbox = entry.sandbox !== null;
  if (!teamOwned && !isSandbox) {
    return baseName;
  }
  if (teamOwned) {
    return formatTeamComputerName(
      baseName,
      readTeamDisplayName(entry),
      isSandbox,
    );
  }
  return baseName === null ? "Sandbox" : `${baseName} (Sandbox)`;
}

/**
 * The display name and kind of `hostId` when it refers to another computer
 * than this one, distinguishing sandboxes and team computers from personal
 * computers, or `null` for local tabs and unnamed personal computers.
 */
export function useRemoteBrowserComputerName(hostId: string): string | null {
  const localHostId = useReactiveLocalHostId();
  const entry = useHostDirectoryEntry(hostId);
  return formatRemoteBrowserComputerName(entry, hostId, localHostId);
}

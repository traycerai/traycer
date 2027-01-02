import type {
  HostConnectivity,
  HostListItem,
} from "@traycer/protocol/host/host-status";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { hostListItemToDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";

const RELAY_BASE_URL = "wss://relay.example.test/attach";
// Old enough that an `offline` row is past the relay-fuse recovery window.
const STALE_LAST_SEEN = "2026-07-03T11:59:50.000Z";

/**
 * A computer the account lists, as the real registry mapper projects it:
 * `connectable` reads online, `offline` reads unreachable with
 * `unavailability: "offline"`.
 */
export function listedComputerEntry(
  hostId: string,
  displayName: string,
  connectivity: Extract<HostConnectivity, "connectable" | "offline">,
): HostDirectoryEntry {
  return hostListItemToDirectoryEntry(
    {
      hostId,
      displayName,
      platform: "Ubuntu",
      kind: "personal",
      publicKey: `pk-${hostId}`,
      createdAt: "2026-07-01T12:00:00.000Z",
      status: {
        connectivity,
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: "1.4.2",
        lastSeenAt: STALE_LAST_SEEN,
      },
      updatePolicy: "manual",
    },
    RELAY_BASE_URL,
  );
}

function sandboxEntryIn(
  entry: HostDirectoryEntry,
  state: "stopped" | "stopping",
): HostDirectoryEntry {
  return {
    ...entry,
    sandbox: {
      state,
      frozen: false,
      profile: null,
      ownerTeamName: null,
      ownerTeamId: null,
    },
  } as HostDirectoryEntry;
}

/** The same listed computer, as a sandbox someone stopped. */
export function stoppedSandboxEntry(
  entry: HostDirectoryEntry,
): HostDirectoryEntry {
  return sandboxEntryIn(entry, "stopped");
}

/** The same listed computer, as a sandbox that is stopping. */
export function stoppingSandboxEntry(
  entry: HostDirectoryEntry,
): HostDirectoryEntry {
  return sandboxEntryIn(entry, "stopping");
}

export const registeredHost: HostListItem = {
  hostId: "team-host",
  displayName: "Team host",
  platform: "macOS",
  kind: "personal",
  publicKey: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
  updatePolicy: "manual",
  status: {
    connectivity: "connectable",
    viewerReachability: "ok",
    clientCloud: "ok",
    updateState: "current",
    appVersion: "1.5.0",
    lastSeenAt: null,
  },
};

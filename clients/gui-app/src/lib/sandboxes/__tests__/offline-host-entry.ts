import { MINIMUM_HOST_VERSION } from "@traycer/protocol/host/minimum-host-version";
import {
  hostListItemToDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";

/** The directory's affirmative `offline` for a sandbox's host. */
export function offlineHostEntry(hostId: string): RemoteHostDirectoryEntry {
  return hostListItemToDirectoryEntry(
    {
      hostId,
      displayName: "review-box",
      platform: "linux",
      kind: "sandbox",
      publicKey: "pk",
      createdAt: "2026-01-01T00:00:00Z",
      updatePolicy: "manual",
      status: {
        connectivity: "offline",
        viewerReachability: "unknown",
        clientCloud: "ok",
        updateState: "current",
        appVersion: MINIMUM_HOST_VERSION,
        lastSeenAt: "2026-01-01T00:00:00Z",
      },
    },
    "wss://relay.example.test",
  );
}

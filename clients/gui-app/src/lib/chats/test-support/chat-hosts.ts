import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  localEntry,
  remoteEntry,
  sandboxFacts,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

/** Every kind of host a chat can live on, as the directory lists them. */
export const CHAT_HOST_KINDS = [
  "this computer",
  "another computer",
  "a personal sandbox",
  "a team's computer",
  "a team's sandbox",
] as const;

export type ChatHostKind = (typeof CHAT_HOST_KINDS)[number];

/** The chat's host as the directory lists it, running or away. */
export function chatHostEntry(
  kind: ChatHostKind,
  hostId: string,
  running: boolean,
): HostDirectoryEntry {
  const state = running ? "awake" : "suspended";
  switch (kind) {
    case "this computer":
      return { ...localEntry, hostId };
    case "another computer":
      return remoteEntry(hostId, null);
    case "a personal sandbox":
      return remoteEntry(hostId, { ...sandboxFacts(null), state });
    case "a team's computer":
      return {
        ...remoteEntry(hostId, null),
        owner: { kind: "team", id: "team-1", name: "Alpha" },
      };
    case "a team's sandbox":
      return remoteEntry(hostId, { ...sandboxFacts("team-1"), state });
  }
}

/** A directory that found its hosts and lists only `entry`. */
export function directoryOf(entry: HostDirectoryEntry): HostDirectoryService {
  return Object.assign({} as HostDirectoryService, {
    findById: (hostId: string) => (hostId === entry.hostId ? entry : null),
    onChange: () => ({ dispose: () => undefined }),
    hasConcludedDiscovery: () => true,
    awaitsFirstListing: () => false,
    hasFailedDiscovery: () => false,
    refreshAfterJoinedMiss: () => undefined,
  } satisfies Pick<
    HostDirectoryService,
    | "findById"
    | "onChange"
    | "hasConcludedDiscovery"
    | "awaitsFirstListing"
    | "hasFailedDiscovery"
    | "refreshAfterJoinedMiss"
  >);
}

/**
 * Publishes the lease of `entry`'s host for this test: ready while it runs,
 * dead while it is away.
 */
export function publishChatHostLease(
  entry: HostDirectoryEntry,
  running: boolean,
): void {
  const { hostId } = entry;
  const local = entry.kind === "local";
  const authority = mountTestSelectionAuthority({
    hosts: [
      {
        hostId,
        kind: local ? "local" : "remote",
        teamOwned: false,
        route: "relay",
      },
    ],
    localHostId: local ? hostId : null,
    readyComputers: running ? [hostId] : [],
  });
  if (!running) authority.goCold(hostId);
}

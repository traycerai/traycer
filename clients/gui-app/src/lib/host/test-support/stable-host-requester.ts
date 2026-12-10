import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { HostRpcRegistry } from "@traycer/protocol/host";

const requesters = new WeakMap<
  HostClient<HostRpcRegistry>,
  Map<string | null, HostClient<HostRpcRegistry>>
>();
const entryRequesters = new WeakMap<
  HostClient<HostRpcRegistry>,
  WeakMap<HostDirectoryEntry, HostClient<HostRpcRegistry>>
>();

/** Match the runtime hook's stable requester identity for a given spine and host. */
export function stableTestHostRequester(
  spine: HostClient<HostRpcRegistry>,
  hostId: string | null,
): HostClient<HostRpcRegistry> {
  let byHost = requesters.get(spine);
  if (byHost === undefined) {
    byHost = new Map();
    requesters.set(spine, byHost);
  }
  let requester = byHost.get(hostId);
  if (requester === undefined) {
    requester = spine.createRequesterForHostId(hostId);
    byHost.set(hostId, requester);
  }
  return requester;
}

/** Match the host-specific hook's memoization of a concrete directory entry. */
export function stableTestHostRequesterForEntry(
  spine: HostClient<HostRpcRegistry>,
  entry: HostDirectoryEntry,
): HostClient<HostRpcRegistry> {
  let byEntry = entryRequesters.get(spine);
  if (byEntry === undefined) {
    byEntry = new WeakMap();
    entryRequesters.set(spine, byEntry);
  }
  let requester = byEntry.get(entry);
  if (requester === undefined) {
    requester = spine.createRequester(entry);
    byEntry.set(entry, requester);
  }
  return requester;
}

import { useCallback, useSyncExternalStore } from "react";
import {
  isPoolHostDirectoryEntry,
  POOL_HOST_ID,
  type HostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { readProcessHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import {
  isRemoteHostDirectoryEntry,
  type RemoteHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import type { HostLeaseSnapshot } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import {
  hasReadyRemoteSession,
  subscribeRemoteSessionReadiness,
} from "@traycer-clients/shared/host-transport/remote";
import { useHostBinding } from "@/lib/host";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { useListedSandboxStatesStore } from "@/stores/sandboxes/listed-sandbox-states-store";

export type ChatOwnerPoolState =
  | "legacy"
  | "offline"
  | "connecting"
  | "ready"
  | "holding";

/** A host the server starts and stops, which therefore has a state there. */
type StartedHostEntry = RemoteHostDirectoryEntry & {
  readonly sandbox: NonNullable<RemoteHostDirectoryEntry["sandbox"]>;
};

export function isStartedHostEntry(
  entry: HostDirectoryEntry | null,
): entry is StartedHostEntry {
  return (
    entry !== null &&
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox !== null
  );
}

interface OwnerHostFacts {
  readonly entry: HostDirectoryEntry | null;
  readonly lease: HostLeaseSnapshot | null;
  readonly discovered: boolean;
  readonly poolOpen: boolean;
}

function ownerPoolState(facts: OwnerHostFacts): ChatOwnerPoolState {
  const { entry, lease, discovered, poolOpen } = facts;
  if (entry !== null && isPoolHostDirectoryEntry(entry)) return "legacy";
  if (isStartedHostEntry(entry)) {
    const listed = useListedSandboxStatesStore.getState().byHostId;
    return startedHostPoolState(facts, {
      state: listed?.[entry.hostId] ?? entry.sandbox.state,
      hasSession: hasReadyRemoteSession(entry.hostId),
    });
  }
  // The directory and lease arrive independently. A retained lease does not
  // settle discovery, and a tile already reading the pool can hold its view.
  if (!discovered) return "holding";
  if (lease?.status === "dead" || entry === null) return "offline";
  if (lease?.status === "ready") return "ready";
  if (poolOpen && lease?.status === "connecting") return "connecting";
  return "holding";
}

/**
 * A host the server starts and stops. With a session it serves its chats in
 * every state. Without one only an awake one may still come: a dead lease can
 * be left over from its sleep.
 */
function startedHostPoolState(
  { lease, poolOpen }: OwnerHostFacts,
  host: {
    readonly state: HostSandboxState | null;
    readonly hasSession: boolean;
  },
): ChatOwnerPoolState {
  if (host.hasSession) return "ready";
  if (host.state !== "awake" || lease?.status === "dead") return "offline";
  return poolOpen ? "connecting" : "holding";
}

function eligibleOwnerHost(hostId: string | null): string | null {
  return readProcessHostRpcTierPlan().pool === null ? null : hostId;
}

function discoverySucceeded(directory: HostDirectoryService | null): boolean {
  return (
    directory !== null &&
    directory.hasConcludedDiscovery() &&
    !directory.hasFailedDiscovery()
  );
}

/** Calls `listener` on a change to what {@link readChatOwnerPoolState} reads. */
export function subscribeChatOwnerPoolState(
  directory: HostDirectoryService | null,
  listener: () => void,
): () => void {
  const stopListeningToAuthority =
    useSelectionAuthorityStore.subscribe(listener);
  const stopListeningToSessions = subscribeRemoteSessionReadiness(listener);
  const stopListeningToSandboxes =
    useListedSandboxStatesStore.subscribe(listener);
  const directorySubscription = directory?.onChange(listener);
  return () => {
    directorySubscription?.dispose();
    stopListeningToSandboxes();
    stopListeningToSessions();
    stopListeningToAuthority();
  };
}

/**
 * The owner's lease, and the state of a host the server starts and stops, can
 * move a published chat without a witness update.
 */
export function useChatOwnerPoolState(
  hostId: string | null,
): ChatOwnerPoolState {
  const eligible = eligibleOwnerHost(hostId);
  const directory = useHostBinding()?.directory ?? null;
  const subscribe = useCallback(
    (listener: () => void) =>
      eligible === null
        ? () => undefined
        : subscribeChatOwnerPoolState(directory, listener),
    [eligible, directory],
  );
  const read = () => readChatOwnerPoolState(eligible, directory);
  return useSyncExternalStore(subscribe, read, read);
}

/** Palette items read the same verdict when invoked, since they hold no row component. */
export function readChatOwnerPoolState(
  hostId: string | null,
  directory: HostDirectoryService | null,
): ChatOwnerPoolState {
  const eligible = eligibleOwnerHost(hostId);
  if (eligible === null) return "legacy";
  return ownerPoolState({
    entry: directory?.findById(eligible) ?? null,
    lease:
      useSelectionAuthorityStore
        .getState()
        .leases.find((lease) => lease.hostId === eligible) ?? null,
    discovered: discoverySucceeded(directory),
    poolOpen: hasReadyRemoteSession(POOL_HOST_ID),
  });
}

import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import { isSandboxAsleep } from "@traycer-clients/shared/host-client/sandbox-control";
import { hasReadyRemoteSession } from "@traycer-clients/shared/host-transport/remote";
import type { SurfacePinFleetView } from "@traycer-clients/shared/host-selection/surface-pin-deposed";
import type { HostSandboxState } from "@traycer/protocol/host/host-status";
import {
  useEndedSandboxesStore,
  useListedSandboxStatesStore,
} from "@/stores/sandboxes/listed-sandbox-states-store";

function readDirectorySandboxState(hostId: string): HostSandboxState | null {
  const entry = readHostDirectoryEntry(hostId);
  return entry !== null &&
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox !== null
    ? entry.sandbox.state
    : null;
}

function readKnownSandboxState(hostId: string): HostSandboxState | null {
  const listed = useListedSandboxStatesStore.getState().byHostId?.[hostId];
  return listed ?? readDirectorySandboxState(hostId);
}

export function isSandboxWaitingToStart(hostId: string): boolean {
  const state = readKnownSandboxState(hostId);
  return (
    state === "creating" ||
    state === "resuming" ||
    state === "starting" ||
    isSandboxAsleep(state)
  );
}

function isKnownSandboxHost(hostId: string): boolean {
  if (useListedSandboxStatesStore.getState().byHostId?.[hostId] !== undefined) {
    return true;
  }
  const entry = readHostDirectoryEntry(hostId);
  return (
    entry !== null &&
    isRemoteHostDirectoryEntry(entry) &&
    entry.sandbox !== null
  );
}

/**
 * Whether `hostId` is a sandbox that is asleep or gone, or on its way there,
 * and no session with it is up. Its lease alone can read `connecting` for as
 * long as it sleeps, and after its end.
 */
export function isSandboxAway(
  hostId: string,
  fleet: SurfacePinFleetView,
): boolean {
  if (isSandboxEnded(hostId)) return true;
  const state = readKnownSandboxState(hostId);
  if (state === null || !awayState(state)) return false;
  if (isSandboxConnected(hostId)) return false;
  const lease = fleet.leases.find((candidate) => candidate.hostId === hostId);
  return lease?.status !== "ready" && lease?.status !== "degraded";
}

/**
 * Whether `hostId` is a sandbox that is asleep (suspended, stopped or released,
 * or on its way there) with no session up, so waking it brings it back.
 */
export function isSandboxSleeping(
  hostId: string | null,
  fleet: SurfacePinFleetView,
): boolean {
  if (hostId === null || isSandboxEnded(hostId)) return false;
  const state = readKnownSandboxState(hostId);
  if (!isSandboxAsleep(state) || isSandboxConnected(hostId)) return false;
  const lease = fleet.leases.find((candidate) => candidate.hostId === hostId);
  return lease?.status !== "ready" && lease?.status !== "degraded";
}

/**
 * Whether `hostId` is a listed sandbox with a session up. It can be back
 * before the list or its lease says so.
 */
export function isSandboxConnected(hostId: string): boolean {
  return (
    !isSandboxEnded(hostId) &&
    isKnownSandboxHost(hostId) &&
    hasReadyRemoteSession(hostId)
  );
}

function awayState(state: HostSandboxState): boolean {
  switch (state) {
    case "suspending":
    case "suspended":
    case "stopping":
    case "stopped":
    case "destroying":
    case "destroyed":
    case "failed":
    case "released":
      return true;
    case "creating":
    case "resuming":
    case "starting":
    case "awake":
      return false;
  }
}

/** Whether a task's hosts say `hostId` was a sandbox that is destroyed. */
export function isSandboxEnded(hostId: string): boolean {
  return useEndedSandboxesStore.getState().hostIds.has(hostId);
}

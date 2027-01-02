import { subscribeRemoteSessionReadiness } from "@traycer-clients/shared/host-transport/remote/index";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { isHostKeyRowAdmitted } from "@traycer-clients/shared/host-client/host-key-pin";
import { isRemoteHostDirectoryEntry } from "@traycer-clients/shared/host-client/remote-fetcher";
import type { SandboxSummary } from "@traycer/protocol/host/sandbox-control";
import type { HostDirectoryService } from "@/lib/host/host-directory-service";
import { probeDirectoryPaced } from "@/lib/host/paced-directory-refresh";
import { waitingSends } from "@/lib/host/send-interest";
import {
  dialableHostEndpoint,
  dialableHostEndpointFor,
} from "@/lib/host/transport-key";
import type { StartTiming } from "./new-sandbox-start";
import { capturePendingSandboxSendReservation } from "./pending-sandbox-send-ownership";
import {
  sandboxTimingNow,
  type SandboxCreateTiming,
} from "./sandbox-delivery-timing";

function route(entry: HostDirectoryEntry | null) {
  if (
    !entry ||
    !isRemoteHostDirectoryEntry(entry) ||
    entry.sandbox?.frozen ||
    entry.relayFuseGrace ||
    !isHostKeyRowAdmitted(entry.hostId, entry.publicKey, entry.pqPublicKey)
  )
    return null;
  if (
    entry.remoteStatus.connectivity === "connectable" &&
    entry.transportDialability === "dialable" &&
    dialableHostEndpoint(entry)
  )
    return "online";
  // A ready session overrides offline, but never an incompatible version or missing endpoint.
  if (
    entry.remoteStatus.connectivity === "offline" &&
    !dialableHostEndpoint(entry) &&
    dialableHostEndpointFor(entry, true)
  )
    return "offline";
  return null;
}

export interface WaitingHost {
  observe(row: SandboxSummary | null | undefined, now: number): void;
  connected(): boolean;
  takeMidpoint(): boolean;
  dispose(): void;
}

export function watchWaitingHost(input: {
  directory: HostDirectoryService;
  userId: string;
  hostId: string;
  sandboxId: string;
  press: SandboxCreateTiming;
  timing: StartTiming;
  current: () => boolean;
}): WaitingHost | undefined {
  const { directory, userId, hostId, sandboxId, press, timing } = input;
  const reserved = capturePendingSandboxSendReservation(press.pendingId);
  if (!reserved) return;
  const sends = waitingSends(directory);
  let active = true;
  let creating = false;
  let attempts = 0;
  let attached = false;
  let split = false;
  const currentRoute = () =>
    active &&
    reserved() &&
    input.current() &&
    sends.wants(press.pendingId, userId, hostId) &&
    directory.hasCurrentListing(userId)
      ? route(directory.findById(hostId))
      : null;
  const mark = () => {
    if (
      timing.waitingUsableFromSendMs === null &&
      press.reached.has("handed") &&
      currentRoute() === "offline"
    )
      timing.waitingUsableFromSendMs = Math.round(
        sandboxTimingNow() - press.startedAt,
      );
  };
  const stop = sends.subscribe(mark);
  const stopReadiness = subscribeRemoteSessionReadiness(mark);
  const change = directory.onChange(mark);
  // Rotation can confirm exactly the same rows without a directory change.
  const refresh = directory.onRefreshStateChange(mark);
  mark();
  const connected = () => creating && attached && currentRoute() === "online";
  return {
    observe(row: SandboxSummary | null | undefined, now: number) {
      creating =
        row?.id === sandboxId &&
        row.hostId === hostId &&
        row.state === "creating" &&
        !row.capacityWait &&
        !row.rateLimit &&
        !row.frozen;
      if (!creating || attempts >= 2 || currentRoute() !== "offline") return;
      if (
        probeDirectoryPaced(directory, now, (entries, published) => {
          // A native fleet can publish this very answer before the read returns.
          const live = currentRoute();
          if (
            !creating ||
            (live !== "offline" && !(published && live === "online")) ||
            route(entries.find((entry) => entry.hostId === hostId) ?? null) !==
              "online"
          )
            return false;
          attached = true;
          return true;
        })
      )
        attempts++;
    },
    connected,
    takeMidpoint() {
      if (split || !connected()) return false;
      split = true;
      return true;
    },
    dispose() {
      active = false;
      stop();
      stopReadiness();
      change.dispose();
      refresh.dispose();
    },
  };
}

import type { HostFleetEntry } from "@traycer-clients/shared/host-selection/selection-authority-contract";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";

/** What a computer's lease reads: usable, not yet dialed, or known to be down. */
export type FleetComputerState = "ready" | "connecting" | "offline";

function remoteComputer(hostId: string): HostFleetEntry {
  return { hostId, kind: "remote", teamOwned: false, route: "relay" };
}

function teamComputer(hostId: string): HostFleetEntry {
  return { hostId, kind: "remote", teamOwned: true, route: "relay" };
}

function cloudSandbox(hostId: string): HostFleetEntry {
  return { hostId, kind: "sandbox", teamOwned: false, route: "relay" };
}

/**
 * The selection authority for a chat write's gate, driven by the real engine:
 * who serves the app, and each computer's lease.
 *
 * While Traycer cloud serves, at most one computer can read `ready`, and only
 * as the engine reaches it: a local computer that has just returned, which the
 * cloud keeps serving through until its return is damped. That is the stand-in
 * a write for a computer that went offline can be sent to.
 */
export function mountWriteGateFleet(args: {
  readonly servedBy: "cloud" | { readonly computer: string };
  readonly computers: Readonly<Record<string, FleetComputerState>>;
  readonly teamComputers?: Readonly<Record<string, FleetComputerState>>;
  readonly sandboxes?: Readonly<Record<string, FleetComputerState>>;
}): void {
  const teamStates = args.teamComputers ?? {};
  const sandboxStates = args.sandboxes ?? {};
  const unwatched: ReadonlyArray<HostFleetEntry> = [
    ...Object.keys(teamStates).map(teamComputer),
    ...Object.keys(sandboxStates).map(cloudSandbox),
  ];
  const unwatchedState = (hostId: string): FleetComputerState | undefined =>
    teamStates[hostId] ?? sandboxStates[hostId];
  const unwatchedIds = unwatched.map((entry) => entry.hostId);
  const unwatchedReady = unwatchedIds.filter(
    (hostId) => unwatchedState(hostId) === "ready",
  );
  const unwatchedOffline = unwatchedIds.filter(
    (hostId) => unwatchedState(hostId) === "offline",
  );
  const ids = Object.keys(args.computers);
  const stateOf = (hostId: string): FleetComputerState | undefined =>
    args.computers[hostId];
  const readyIds = ids.filter((hostId) => stateOf(hostId) === "ready");
  const offlineIds = ids.filter((hostId) => stateOf(hostId) === "offline");

  if (args.servedBy !== "cloud") {
    const { computer } = args.servedBy;
    if (!readyIds.includes(computer)) {
      throw new Error(`The serving computer ${computer} must be ready`);
    }
    const authority = mountTestSelectionAuthority({
      hosts: [
        { ...remoteComputer(computer), kind: "local" },
        ...ids.filter((id) => id !== computer).map(remoteComputer),
        ...unwatched,
      ],
      localHostId: computer,
      readyComputers: [...readyIds, ...unwatchedReady],
    });
    for (const hostId of [...offlineIds, ...unwatchedOffline]) {
      authority.goCold(hostId);
    }
    return;
  }

  if (readyIds.length > 1) {
    throw new Error("Only one computer can be ready while the cloud serves");
  }
  const authority = mountTestSelectionAuthority({
    hosts: offlineIds.map(remoteComputer),
    readyComputers: offlineIds,
  });
  for (const hostId of offlineIds) authority.goCold(hostId);
  const returning: string | null = readyIds.length === 0 ? null : readyIds[0];
  const others = ids.filter((hostId) => hostId !== returning);
  authority.publishFleet(
    [
      ...(returning === null
        ? []
        : [{ ...remoteComputer(returning), kind: "local" as const }]),
      ...others.map(remoteComputer),
      ...unwatched,
    ],
    returning,
  );
  if (returning !== null) authority.connectComputer(returning);
  for (const hostId of unwatchedReady) authority.connectComputer(hostId);
  for (const hostId of unwatchedOffline) authority.goCold(hostId);
}

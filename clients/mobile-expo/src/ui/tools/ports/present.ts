import type {
  HeldPortForwardLease,
  OwnedPortForward,
} from "@traycer/protocol/host/port-forward";
import { formatByteSize } from "@/lib/format-byte-size";

type Machine = (hostId: string) => string;

function connections(open: number): string {
  return open === 1 ? "1 connection" : `${open} connections`;
}

export interface OwnedForwardFacts {
  readonly state: string;
  readonly tone: "success" | "notice" | "accent" | "muted";
  /** Lines under the name, in reading order. */
  readonly lines: readonly string[];
  readonly action: "Stop" | "Clear";
}

/** What a forward this computer owns says of itself. */
export function describeOwned(
  forward: OwnedPortForward,
  hostId: string,
  machine: Machine,
): OwnedForwardFacts {
  const { listen, target, counters, state, stateReason } = forward;
  const route = `${machine(listen.hostId)}:${listen.boundPort ?? listen.requestedPort} → ${machine(target.hostId)}:${target.port}`;
  switch (state) {
    case "active":
      return {
        state: "Forwarding",
        tone: "success",
        lines: [
          `${direction(forward, hostId, machine)} · ${connections(counters.openConnections)}`,
          `${route} · ${formatByteSize(counters.bytesIn)} in · ${formatByteSize(counters.bytesOut)} out`,
        ],
        action: "Stop",
      };
    case "interrupted":
      return {
        state: "Interrupted",
        tone: "notice",
        lines: [stateReason ?? "interrupted", route],
        action: "Clear",
      };
    case "binding":
      return {
        state: "Starting",
        tone: "accent",
        lines: ["Nothing is listening yet", route],
        action: "Stop",
      };
    case "stopped":
      return {
        state: "Stopped",
        tone: "muted",
        lines: [stateReason ?? "stopped", route],
        action: "Clear",
      };
  }
}

function direction(
  { listen, target }: OwnedPortForward,
  hostId: string,
  machine: Machine,
): string {
  if (listen.hostId === hostId)
    return target.hostId === hostId
      ? "On this host"
      : `To ${machine(target.hostId)}`;
  return target.hostId === hostId
    ? `From ${machine(listen.hostId)}`
    : `From ${machine(listen.hostId)} to ${machine(target.hostId)}`;
}

/** What a port held here for another computer says of itself. */
export function describeHeld(
  lease: HeldPortForwardLease,
  machine: Machine,
): string {
  const owner = machine(lease.ownerHostId);
  return `${lease.role === "listen" ? "To" : "From"} ${owner} · ${connections(lease.openConnections)}`;
}

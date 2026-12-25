import type {
  HeldPortForwardLease,
  OwnedPortForward,
} from "@traycer/protocol/host/port-forward";
import { describe, expect, it } from "vitest";
import { describeHeld, describeOwned } from "../present";

const machine = (hostId: string) => hostId.toUpperCase();

function forward(patch: Partial<OwnedPortForward>): OwnedPortForward {
  return {
    forwardId: "forward-1",
    epicId: "task-1",
    ownerAgentId: "agent-1",
    description: "dev server",
    target: { hostId: "a", port: 3000 },
    listen: { hostId: "b", requestedPort: 3000, boundPort: 3001 },
    state: "active",
    stateReason: null,
    createdAtMs: 0,
    counters: {
      openConnections: 1,
      totalConnections: 4,
      bytesIn: 2048,
      bytesOut: 12,
    },
    recentEvents: [],
    ...patch,
  };
}

const route = "B:3001 → A:3000";
const traffic = `${route} · 2.0 KiB in · 12 B out`;
const unbound = { hostId: "b", requestedPort: 3000, boundPort: null };

describe("describeOwned", () => {
  it.each<[Partial<OwnedPortForward>, string, object]>([
    [
      {},
      "a",
      {
        state: "Forwarding",
        tone: "success",
        lines: ["From B · 1 connection", traffic],
        action: "Stop",
      },
    ],
    [{}, "b", { lines: ["To A · 1 connection", traffic] }],
    [{}, "c", { lines: ["From B to A · 1 connection", traffic] }],
    [
      { target: { hostId: "b", port: 3000 } },
      "b",
      {
        lines: [
          "On this host · 1 connection",
          "B:3001 → B:3000 · 2.0 KiB in · 12 B out",
        ],
      },
    ],
    [
      { state: "interrupted", stateReason: "host left" },
      "a",
      {
        state: "Interrupted",
        tone: "notice",
        lines: ["host left", route],
        action: "Clear",
      },
    ],
    [
      { state: "binding", listen: unbound },
      "a",
      {
        state: "Starting",
        tone: "accent",
        lines: ["Nothing is listening yet", "B:3000 → A:3000"],
        action: "Stop",
      },
    ],
    [
      { state: "stopped" },
      "a",
      {
        state: "Stopped",
        tone: "muted",
        lines: ["stopped", route],
        action: "Clear",
      },
    ],
  ])("%o seen from %s", (patch, hostId, expected) => {
    expect(describeOwned(forward(patch), hostId, machine)).toMatchObject(
      expected,
    );
  });
});

describe("describeHeld", () => {
  it.each<[HeldPortForwardLease["role"], number, string]>([
    ["listen", 1, "To A · 1 connection"],
    ["target", 0, "From A · 0 connections"],
  ])("%s with %i open", (role, openConnections, line) => {
    const lease: HeldPortForwardLease = {
      leaseId: "lease-1",
      forwardId: "forward-1",
      epicId: "task-1",
      ownerHostId: "a",
      role,
      port: 3000,
      description: "dev server",
      createdAtMs: 0,
      openConnections,
    };
    expect(describeHeld(lease, machine)).toBe(line);
  });
});

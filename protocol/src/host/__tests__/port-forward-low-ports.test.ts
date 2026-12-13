import { describe, expect, it } from "vitest";
import {
  type ChatPortForward,
  type OwnedPortForward,
  type HeldPortForwardLease,
  hostPortForwardAcquireLeaseUpgradeV10ToV11,
  hostPortForwardAcquireLeaseV10,
  hostPortForwardAcquireLeaseV11,
  legacyChatPortForwardSchema,
  portForwardListForHostUpgradeV10ToV11,
  portForwardListForHostV10,
  portForwardListForHostV11,
  projectPortForwardListForHostBeforeLowPorts,
  withholdLowPortChatForwards,
} from "@traycer/protocol/host/port-forward";
import {
  PORT_FORWARD_LOW_PORT_REQUIRED_HOST_VERSION,
  hostRpcRegistry,
} from "@traycer/protocol/host/registry";

const LEASE_REQUEST = {
  epicId: "epic-1",
  leaseId: "lease-1",
  forwardId: "forward-1",
  ownerIncarnation: "incarnation-1",
  role: "listen" as const,
  port: 8080,
  description: "web",
};

const HELD_ANSWER = {
  outcome: "held" as const,
  port: 8080,
  keptRequestedPort: true,
};

const OWNED: OwnedPortForward = {
  forwardId: "forward-1",
  epicId: "epic-1",
  ownerAgentId: "agent-1",
  description: "web",
  target: { hostId: "host-b", port: 8080 },
  listen: { hostId: "host-a", requestedPort: 8080, boundPort: 8080 },
  state: "active",
  stateReason: null,
  createdAtMs: 10,
  counters: {
    openConnections: 0,
    totalConnections: 0,
    bytesIn: 0,
    bytesOut: 0,
  },
  recentEvents: [],
};

const HELD: HeldPortForwardLease = {
  leaseId: "lease-1",
  forwardId: "forward-1",
  epicId: "epic-1",
  ownerHostId: "host-a",
  role: "target",
  port: 8080,
  description: "web",
  createdAtMs: 10,
  openConnections: 0,
};

const CHAT_ROW: ChatPortForward = {
  forwardId: "forward-1",
  description: "web",
  target: { hostId: "host-b", port: 8080 },
  listen: { hostId: "host-a", requestedPort: 8080, boundPort: 8080 },
  state: "active",
  stateReason: null,
  createdAtMs: 10,
  recentEvents: [],
};

function owned(
  target: number,
  requested: number,
  bound: number | null,
): OwnedPortForward {
  return {
    ...OWNED,
    target: { ...OWNED.target, port: target },
    listen: { ...OWNED.listen, requestedPort: requested, boundPort: bound },
  };
}

function chatRow(
  target: number,
  requested: number,
  bound: number | null,
): ChatPortForward {
  return {
    ...CHAT_ROW,
    target: { ...CHAT_ROW.target, port: target },
    listen: { ...CHAT_ROW.listen, requestedPort: requested, boundPort: bound },
  };
}

describe("acquireLease port bounds", () => {
  it.each([1, 1023, 1024, 65_535])("@1.1 accepts port %i", (port) => {
    expect(
      hostPortForwardAcquireLeaseV11.requestSchema.safeParse({
        ...LEASE_REQUEST,
        port,
      }).success,
    ).toBe(true);
    expect(
      hostPortForwardAcquireLeaseV11.responseSchema.safeParse({
        ...HELD_ANSWER,
        port,
      }).success,
    ).toBe(true);
  });

  it.each([0, 65_536, 1.5])("@1.1 rejects port %s", (port) => {
    expect(
      hostPortForwardAcquireLeaseV11.requestSchema.safeParse({
        ...LEASE_REQUEST,
        port,
      }).success,
    ).toBe(false);
    expect(
      hostPortForwardAcquireLeaseV11.responseSchema.safeParse({
        ...HELD_ANSWER,
        port,
      }).success,
    ).toBe(false);
  });

  it.each([
    [1, false],
    [1023, false],
    [1024, true],
    [65_535, true],
  ])("@1.0 on port %i accepts: %s", (port, accepted) => {
    expect(
      hostPortForwardAcquireLeaseV10.requestSchema.safeParse({
        ...LEASE_REQUEST,
        port,
      }).success,
    ).toBe(accepted);
    expect(
      hostPortForwardAcquireLeaseV10.responseSchema.safeParse({
        ...HELD_ANSWER,
        port,
      }).success,
    ).toBe(accepted);
  });
});

describe("listForHost low ports", () => {
  it("@1.1 accepts an owned forward on port 80 and a held lease on port 22", () => {
    expect(
      portForwardListForHostV11.responseSchema.safeParse({
        owned: [owned(80, 8080, 8080)],
        held: [],
      }).success,
    ).toBe(true);
    expect(
      portForwardListForHostV11.responseSchema.safeParse({
        owned: [],
        held: [{ ...HELD, port: 22 }],
      }).success,
    ).toBe(true);
  });

  it("@1.0 rejects each of them", () => {
    expect(
      portForwardListForHostV10.responseSchema.safeParse({
        owned: [owned(80, 8080, 8080)],
        held: [],
      }).success,
    ).toBe(false);
    expect(
      portForwardListForHostV10.responseSchema.safeParse({
        owned: [],
        held: [{ ...HELD, port: 22 }],
      }).success,
    ).toBe(false);
  });
});

describe("projectPortForwardListForHostBeforeLowPorts", () => {
  it.each([
    ["target port", owned(80, 8080, 8080)],
    ["requested port", owned(8080, 80, 8080)],
    ["bound port", owned(8080, 8080, 80)],
  ])("drops an owned forward whose %s is below 1024", (_field, forward) => {
    expect(
      projectPortForwardListForHostBeforeLowPorts({
        owned: [forward],
        held: [],
      }).owned,
    ).toEqual([]);
  });

  it("keeps an owned forward with a null bound port and high ports", () => {
    const forward = owned(8080, 9090, null);

    expect(
      projectPortForwardListForHostBeforeLowPorts({
        owned: [forward],
        held: [],
      }).owned,
    ).toEqual([forward]);
  });

  it("drops held leases below 1024 and keeps the rest", () => {
    const high = { ...HELD, leaseId: "lease-high", port: 1024 };

    expect(
      projectPortForwardListForHostBeforeLowPorts({
        owned: [],
        held: [{ ...HELD, leaseId: "lease-low", port: 1023 }, high],
      }).held,
    ).toEqual([high]);
  });

  it("always yields a response a 1.0 reader parses", () => {
    const projected = projectPortForwardListForHostBeforeLowPorts({
      owned: [
        owned(80, 8080, 8080),
        owned(8080, 22, null),
        owned(8080, 8081, 443),
        owned(8080, 8081, null),
        owned(1024, 1024, 1024),
      ],
      held: [
        { ...HELD, leaseId: "lease-a", port: 22 },
        { ...HELD, leaseId: "lease-b", port: 3000 },
      ],
    });

    expect(projected.owned).toHaveLength(2);
    expect(projected.held).toHaveLength(1);
    expect(
      portForwardListForHostV10.responseSchema.safeParse(projected).success,
    ).toBe(true);
  });
});

describe("withholdLowPortChatForwards", () => {
  it.each([
    ["target port", chatRow(80, 8080, 8080)],
    ["requested port", chatRow(8080, 80, 8080)],
    ["bound port", chatRow(8080, 8080, 80)],
  ])("drops a row whose %s is below 1024", (_field, row) => {
    expect(withholdLowPortChatForwards([row])).toEqual([]);
  });

  it("keeps rows on high ports, a null bound port included, in a form a legacy reader parses", () => {
    const kept = [chatRow(8080, 9090, null), chatRow(1024, 1024, 1024)];
    const withheld = withholdLowPortChatForwards([
      chatRow(80, 8080, 8080),
      ...kept,
    ]);

    expect(withheld).toEqual(kept);
    for (const row of withheld) {
      expect(legacyChatPortForwardSchema.safeParse(row).success).toBe(true);
    }
  });
});

describe("registry", () => {
  const acquire = hostRpcRegistry["host.portForward.acquireLease"][1];
  const list = hostRpcRegistry["portForward.listForHost"][1];

  it("binds minor 1 to the V11 contract and gates response growth", () => {
    expect(acquire.latestMinor).toBe(1);
    expect(acquire.versions[1].contract).toBe(hostPortForwardAcquireLeaseV11);
    expect(acquire.versions[1].responseGrowthProjectionGated).toBe(true);
    expect(list.latestMinor).toBe(1);
    expect(list.versions[1].contract).toBe(portForwardListForHostV11);
    expect(list.versions[1].responseGrowthProjectionGated).toBe(true);
  });

  it("upgrades a 1.0 request and response unchanged", () => {
    expect(
      hostPortForwardAcquireLeaseUpgradeV10ToV11.upgradeRequest(LEASE_REQUEST),
    ).toEqual(LEASE_REQUEST);
    expect(
      hostPortForwardAcquireLeaseUpgradeV10ToV11.upgradeResponse(HELD_ANSWER),
    ).toEqual(HELD_ANSWER);
    const listRequest = {};
    const listResponse = { owned: [OWNED], held: [HELD] };
    expect(
      portForwardListForHostUpgradeV10ToV11.upgradeRequest(listRequest),
    ).toEqual(listRequest);
    expect(
      portForwardListForHostUpgradeV10ToV11.upgradeResponse(listResponse),
    ).toEqual(listResponse);
  });

  it("floors low ports on acquireLease@1.1", () => {
    expect(PORT_FORWARD_LOW_PORT_REQUIRED_HOST_VERSION).toEqual({
      method: "host.portForward.acquireLease",
      version: hostPortForwardAcquireLeaseV11.schemaVersion,
    });
  });
});

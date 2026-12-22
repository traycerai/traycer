import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { prepareRequestPayload } from "@traycer/protocol/host-transport/remote/rpc-codec";
import { HostRpcError } from "@traycer/protocol/host-transport/remote/rpc-types";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  PORT_FORWARD_MAX_PORT,
  PORT_FORWARD_MIN_PORT,
  heldPortForwardLeaseSchema,
  hostPortForwardAcquireLeaseV10,
  hostPortForwardAcquireLeaseV11,
  ownedPortForwardSchema,
  portForwardListForHostV10,
  portForwardListForHostV11,
  portForwardPortSchema,
  projectPortForwardListForHostResponseToV10,
  type OwnedPortForward,
} from "@traycer/protocol/host/port-forward";

const ACCEPTED_ON_11 = [1, 80, 443, 1023, 1024, 65_535];
const REFUSED_ON_11 = [0, 65_536, 80.5, -1];
const LOW_PORTS = [1, 80, 443, 1023];
const HIGH_PORTS = [1024, 65_535];

function outcomes(
  schema: { safeParse(value: unknown): { success: boolean } },
  build: (port: number) => unknown,
  ports: number[],
): boolean[] {
  return ports.map((port) => schema.safeParse(build(port)).success);
}

const acquireRequest = (port: number) => ({
  epicId: "epic-1",
  leaseId: "lease-1",
  forwardId: "forward-1",
  ownerIncarnation: "incarnation-1",
  role: "target",
  port,
  description: "a forward",
});

const heldResponse = (port: number) => ({
  outcome: "held",
  port,
  keptRequestedPort: true,
});

function owned(
  overrides: Partial<{
    forwardId: string;
    targetPort: number;
    requestedPort: number;
    boundPort: number | null;
  }>,
): OwnedPortForward {
  return ownedPortForwardSchema.parse({
    forwardId: overrides.forwardId ?? "forward-ok",
    epicId: "epic-1",
    ownerAgentId: "agent-1",
    description: "a forward",
    target: { hostId: "host-b", port: overrides.targetPort ?? 8080 },
    listen: {
      hostId: "host-a",
      requestedPort: overrides.requestedPort ?? 8080,
      boundPort: overrides.boundPort === undefined ? 8080 : overrides.boundPort,
    },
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
  });
}

function held(port: number) {
  return heldPortForwardLeaseSchema.parse({
    leaseId: `lease-${port}`,
    forwardId: "forward-1",
    epicId: "epic-1",
    ownerHostId: "host-a",
    role: "target",
    port,
    description: "a lease",
    createdAtMs: 10,
    openConnections: 0,
  });
}

describe("port forward contracts: ports below 1024", () => {
  it("sets PORT_FORWARD_MIN_PORT to 1 and accepts 1, 80, 443 and 1023 while refusing 0 and 65536", () => {
    expect(PORT_FORWARD_MIN_PORT).toBe(1);
    expect(PORT_FORWARD_MAX_PORT).toBe(65_535);
    expect(
      outcomes(portForwardPortSchema, (port) => port, ACCEPTED_ON_11),
    ).toEqual([true, true, true, true, true, true]);
    expect(
      outcomes(portForwardPortSchema, (port) => port, REFUSED_ON_11),
    ).toEqual([false, false, false, false]);
  });

  it("acquireLease request carries ports 1-65535 on 1.1 and 1024-65535 on 1.0", () => {
    const v11 = hostPortForwardAcquireLeaseV11.requestSchema;
    const v10 = hostPortForwardAcquireLeaseV10.requestSchema;
    expect(outcomes(v11, acquireRequest, ACCEPTED_ON_11)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(outcomes(v11, acquireRequest, REFUSED_ON_11)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(outcomes(v10, acquireRequest, LOW_PORTS)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(outcomes(v10, acquireRequest, HIGH_PORTS)).toEqual([true, true]);
  });

  it("acquireLease answer carries ports 1-65535 on 1.1 and 1024-65535 on 1.0", () => {
    const v11 = hostPortForwardAcquireLeaseV11.responseSchema;
    const v10 = hostPortForwardAcquireLeaseV10.responseSchema;
    expect(outcomes(v11, heldResponse, ACCEPTED_ON_11)).toEqual([
      true,
      true,
      true,
      true,
      true,
      true,
    ]);
    expect(outcomes(v11, heldResponse, REFUSED_ON_11)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(outcomes(v10, heldResponse, LOW_PORTS)).toEqual([
      false,
      false,
      false,
      false,
    ]);
    expect(outcomes(v10, heldResponse, HIGH_PORTS)).toEqual([true, true]);
  });

  it("listForHost answer carries held leases on ports 1-65535 on 1.1 and 1024-65535 on 1.0", () => {
    const heldList = (port: number) => ({
      owned: [],
      held: [{ ...held(8080), port }],
    });
    const v11 = portForwardListForHostV11.responseSchema;
    const v10 = portForwardListForHostV10.responseSchema;
    expect(
      outcomes(v11, heldList, [...ACCEPTED_ON_11, ...REFUSED_ON_11]),
    ).toEqual([true, true, true, true, true, true, false, false, false, false]);
    expect(outcomes(v10, heldList, [...LOW_PORTS, ...HIGH_PORTS])).toEqual([
      false,
      false,
      false,
      false,
      true,
      true,
    ]);
  });

  it("listForHost answer carries owned rows whose target, requested or bound port is below 1024 on 1.1 only", () => {
    const rowWith =
      (field: "target" | "requested" | "bound") => (port: number) => ({
        owned: [
          {
            ...owned({}),
            target: {
              hostId: "host-b",
              port: field === "target" ? port : 8080,
            },
            listen: {
              hostId: "host-a",
              requestedPort: field === "requested" ? port : 8080,
              boundPort: field === "bound" ? port : 8080,
            },
          },
        ],
        held: [],
      });
    for (const field of ["target", "requested", "bound"] as const) {
      expect(
        outcomes(
          portForwardListForHostV11.responseSchema,
          rowWith(field),
          [80, 1024],
        ),
      ).toEqual([true, true]);
      expect(
        outcomes(
          portForwardListForHostV10.responseSchema,
          rowWith(field),
          [80, 1024],
        ),
      ).toEqual([false, true]);
    }
  });
});

describe("a 1.1 owner asking a 1.0 peer for a low port", () => {
  const registry = hostRpcRegistry["host.portForward.acquireLease"];
  const prepare = (port: number) =>
    prepareRequestPayload(
      registry,
      { major: 1, minor: 1 },
      { major: 1, minor: 0 },
      acquireRequest(port),
      "req-1",
      "host.portForward.acquireLease",
    );

  it("is refused before sending", () => {
    let thrown: unknown;
    try {
      prepare(80);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(HostRpcError);
    expect(thrown).toMatchObject({ code: "DOWNGRADE_UNSUPPORTED" });
  });

  it("prepares a port from 1024 on 1.0 unchanged", () => {
    expect(prepare(8080)).toEqual({
      onWireVersion: { major: 1, minor: 0 },
      onWirePayload: acquireRequest(8080),
    });
  });
});

describe("projectPortForwardListForHostResponseToV10", () => {
  it("leaves out every row with a port below 1024 and the result parses on 1.0", () => {
    const keep = owned({ forwardId: "keep" });
    const response = {
      owned: [
        keep,
        owned({ forwardId: "low-target", targetPort: 80 }),
        owned({
          forwardId: "low-target-high-bound",
          targetPort: 80,
          requestedPort: 80,
          boundPort: 52_143,
        }),
        owned({ forwardId: "low-requested", requestedPort: 443 }),
        owned({ forwardId: "low-bound", boundPort: 1023 }),
        owned({ forwardId: "unbound", boundPort: null }),
      ],
      held: [held(80), held(8080)],
    };
    const projected = projectPortForwardListForHostResponseToV10(response);

    expect(projected.owned.map((row) => row.forwardId)).toEqual([
      "keep",
      "unbound",
    ]);
    expect(projected.held.map((lease) => lease.port)).toEqual([8080]);
    expect(
      portForwardListForHostV10.responseSchema.safeParse(projected).success,
    ).toBe(true);
    expect(
      portForwardListForHostV10.responseSchema.safeParse(response).success,
    ).toBe(false);
  });
});

describe("registry validation of the low-port minors", () => {
  const lines = {
    "host.portForward.acquireLease":
      hostRpcRegistry["host.portForward.acquireLease"],
    "portForward.listForHost": hostRpcRegistry["portForward.listForHost"],
  };

  it("passes with the growth gated on 1.1", () => {
    expect(() => validateVersionedRpcRegistry(lines)).not.toThrow();
  });

  it.each([
    "host.portForward.acquireLease",
    "portForward.listForHost",
  ] as const)("throws for %s once 1.1 is no longer gated", (method) => {
    const line = lines[method];
    const { responseGrowthProjectionGated: _gated, ...ungated } =
      line[1].versions[1];
    const variant = {
      ...lines,
      [method]: {
        ...line,
        1: { ...line[1], versions: { ...line[1].versions, 1: ungated } },
      },
    };
    expect(() => validateVersionedRpcRegistry(variant)).toThrow(
      `Minor 1.1 for method '${method}' response`,
    );
  });
});

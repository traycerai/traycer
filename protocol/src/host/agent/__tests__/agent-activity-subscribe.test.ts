import { describe, expect, it } from "vitest";
import {
  agentActivitySubscribeClientFrameSchema,
  agentActivitySubscribeServerFrameSchema,
  agentActivitySubscribeV10,
  agentActivitySubscribeV11,
  agentActivitySubscribeV12,
  agentActivitySubscribeV13,
  agentActivitySubscribeV14,
  agentActivitySubscribeV15,
} from "@traycer/protocol/host/agent/activity";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/registry";

describe("agent.activity.subscribe@1.1", () => {
  it("accepts a full replacement state from either host-selected plane", () => {
    for (const servedBy of ["local", "cloud"] as const) {
      expect(
        agentActivitySubscribeServerFrameSchema.parse({
          kind: "state",
          servedBy,
          byEpic: {
            "epic-1": { working: ["agent-1"], turn: ["agent-1"] },
          },
          cloudSyncStatus: servedBy === "cloud" ? "connected" : null,
          hasBinaryPayload: false,
        }),
      ).toEqual({
        kind: "state",
        servedBy,
        byEpic: {
          "epic-1": { working: ["agent-1"], turn: ["agent-1"] },
        },
        cloudSyncStatus: servedBy === "cloud" ? "connected" : null,
        hasBinaryPayload: false,
      });
    }
    expect(
      agentActivitySubscribeServerFrameSchema.parse({
        kind: "pong",
        hasBinaryPayload: false,
      }),
    ).toEqual({ kind: "pong", hasBinaryPayload: false });
  });

  // A `1.0` host never writes the key. The `1.1` client must read that as NO
  // CLAIM, never as "connected" - inventing a healthy cloud link for a host
  // that cannot make the claim is the lie the field exists to end.
  it("defaults an absent cloudSyncStatus (1.0 host) to null, never connected", () => {
    expect(
      agentActivitySubscribeServerFrameSchema.parse({
        kind: "state",
        servedBy: "cloud",
        byEpic: {},
        hasBinaryPayload: false,
      }),
    ).toEqual({
      kind: "state",
      servedBy: "cloud",
      byEpic: {},
      cloudSyncStatus: null,
      hasBinaryPayload: false,
    });
  });

  it("accepts every cloud-link status and rejects an unknown one", () => {
    for (const cloudSyncStatus of [
      "connected",
      "reconnecting",
      "disconnected",
    ] as const) {
      expect(
        agentActivitySubscribeServerFrameSchema.safeParse({
          kind: "state",
          servedBy: "cloud",
          byEpic: {},
          cloudSyncStatus,
          hasBinaryPayload: false,
        }).success,
      ).toBe(true);
    }
    expect(
      agentActivitySubscribeServerFrameSchema.safeParse({
        kind: "state",
        servedBy: "cloud",
        byEpic: {},
        cloudSyncStatus: "blind",
        hasBinaryPayload: false,
      }).success,
    ).toBe(false);
  });

  it("rejects malformed buckets and binary activity frames", () => {
    expect(
      agentActivitySubscribeServerFrameSchema.safeParse({
        kind: "state",
        servedBy: "local",
        byEpic: { "epic-1": { working: "agent-1", turn: [] } },
        hasBinaryPayload: false,
      }).success,
    ).toBe(false);
    expect(
      agentActivitySubscribeServerFrameSchema.safeParse({
        kind: "state",
        servedBy: "cloud",
        byEpic: {},
        hasBinaryPayload: true,
      }).success,
    ).toBe(false);
  });

  it("registers 1.0 through 1.5 densely with 1.5 as the latest minor", () => {
    expect(
      agentActivitySubscribeClientFrameSchema.parse({
        kind: "ping",
        hasBinaryPayload: false,
      }),
    ).toEqual({ kind: "ping", hasBinaryPayload: false });
    const entry = hostStreamRpcRegistry["agent.activity.subscribe"];
    expect(entry[1].latestMinor).toBe(5);
    expect(entry[1].versions[0].contract).toBe(agentActivitySubscribeV10);
    expect(entry[1].versions[1].contract).toBe(agentActivitySubscribeV11);
    expect(entry[1].versions[2].contract).toBe(agentActivitySubscribeV12);
    expect(entry[1].versions[3].contract).toBe(agentActivitySubscribeV13);
    expect(entry[1].versions[4].contract).toBe(agentActivitySubscribeV14);
    expect(entry[1].versions[5].contract).toBe(agentActivitySubscribeV15);
  });

  // `1.3` grows nothing on the wire - it exists only so the host can tell
  // which readers understand a `servedBy: "local"` frame's stamp as a real
  // link status (see `agentActivitySubscribeCarriesLocalLinkStamp` on the
  // host). Its three schemas must be 1.2's, by reference.
  it("1.3 is wire-identical to 1.2: same schemaVersion.major, same schemas by reference", () => {
    expect(agentActivitySubscribeV13.schemaVersion).toEqual({
      major: 1,
      minor: 3,
    });
    expect(agentActivitySubscribeV13.openRequestSchema).toBe(
      agentActivitySubscribeV12.openRequestSchema,
    );
    expect(agentActivitySubscribeV13.serverFrameSchema).toBe(
      agentActivitySubscribeV12.serverFrameSchema,
    );
    expect(agentActivitySubscribeV13.clientFrameSchema).toBe(
      agentActivitySubscribeV12.clientFrameSchema,
    );
  });

  // The 1.3 contract itself, asserted through the parser rather than the
  // reference equality above: a `servedBy: "local"` frame MAY carry a real
  // link status. A later cross-field restriction (local implies null) would
  // keep every reference check green while breaking the merged plane's
  // "own agents authoritative, fleet unknown" frame.
  it("1.3 accepts a local frame stamped with a real link status", () => {
    const frame = {
      kind: "state",
      servedBy: "local",
      byEpic: {},
      cloudSyncStatus: "disconnected",
      hasBinaryPayload: false,
    };
    expect(agentActivitySubscribeV13.serverFrameSchema.parse(frame)).toEqual(
      frame,
    );
    expect(
      hostStreamRpcRegistry[
        "agent.activity.subscribe"
      ][1].versions[3].contract.serverFrameSchema.parse(frame),
    ).toEqual(frame);
  });

  // Read the schema OFF THE REGISTRY, not the imported symbol: a later edit
  // re-pointing `1.0` at a laxer schema must fail here, not only in the
  // protocol-compat CI gate.
  it("keeps the released 1.0 serverFrame free of cloudSyncStatus (strips it on parse)", () => {
    const v10 =
      hostStreamRpcRegistry["agent.activity.subscribe"][1].versions[0].contract
        .serverFrameSchema;
    const parsed = v10.parse({
      kind: "state",
      servedBy: "cloud",
      byEpic: { "epic-1": { working: ["agent-1"], turn: [] } },
      cloudSyncStatus: "reconnecting",
      hasBinaryPayload: false,
    });
    expect(parsed).toEqual({
      kind: "state",
      servedBy: "cloud",
      byEpic: { "epic-1": { working: ["agent-1"], turn: [] } },
      hasBinaryPayload: false,
    });
    expect(Object.hasOwn(parsed, "cloudSyncStatus")).toBe(false);
  });

  it("1.5 adds when each working agent's run started, and 1.4 drops only that", () => {
    const bucket = {
      working: ["agent-1"],
      turn: ["agent-1"],
      awaitingReplies: ["agent-1"],
      doing: { "agent-1": "Running tests" },
    };
    const frame = {
      kind: "state",
      servedBy: "local",
      byEpic: { "epic-1": { ...bucket, since: { "agent-1": 1000 } } },
      cloudSyncStatus: null,
      hasBinaryPayload: false,
    };
    expect(agentActivitySubscribeV15.serverFrameSchema.parse(frame)).toEqual(
      frame,
    );
    expect(agentActivitySubscribeV14.serverFrameSchema.parse(frame)).toEqual({
      ...frame,
      byEpic: { "epic-1": bucket },
    });
  });
});

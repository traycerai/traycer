import { describe, expect, it } from "vitest";
import {
  BULK_QOS_BODY_THRESHOLD_BYTES,
  encodeMuxMessageBody,
} from "@traycer/protocol/host-transport/chunking";
import { hostStreamRpcRegistry } from "@traycer/protocol/host/index";
import {
  AGENT_ACTIVITY_AWARENESS_FIELD,
  AGENT_ACTIVITY_HOST_ID_AWARENESS_FIELD,
  HOST_RUNTIME_STATUS_AWARENESS_FIELD,
  MAX_NOTIFICATIONS_STATE_VECTOR_BASE64_CHARS,
  MAX_NOTIFICATIONS_STATE_VECTOR_BYTES,
  notificationsSubscribeClientFrameSchema,
  notificationsSubscribeServerFrameSchema,
  notificationsSubscribeServerFrameSchemaV10,
  notificationsSubscribeServerFrameSchemaV11,
  notificationsSubscribeV10,
  readHostRuntimeStatusAwareness,
} from "@traycer/protocol/host/notifications/subscribe";

/**
 * `notifications.subscribe@1.0` / `@1.1` frame fixtures.
 *
 * Covers every frame kind the contract declares, including the binary-bearing
 * frames (`hasBinaryPayload: true`) that ride a paired binary payload and the
 * pure-text frames (`pong`, `ping`) whose `hasBinaryPayload` is pinned to the
 * `false` literal.
 */

describe("notifications.subscribe@1.0 server frames", () => {
  it("parses a binary-bearing snapshot frame with a semver schemaVersion", () => {
    const parsed = notificationsSubscribeServerFrameSchemaV10.parse({
      kind: "snapshot",
      meta: {
        schemaVersion: "1.0.0",
      },
      hasBinaryPayload: true,
    });

    expect(parsed.kind).toBe("snapshot");
    if (parsed.kind === "snapshot") {
      expect(parsed.meta.schemaVersion).toBe("1.0.0");
      expect(parsed.hasBinaryPayload).toBe(true);
    }
  });

  it("parses a binary-bearing update frame", () => {
    const update = notificationsSubscribeServerFrameSchemaV10.parse({
      kind: "update",
      hasBinaryPayload: true,
    });
    expect(update.kind).toBe("update");
    expect(update.hasBinaryPayload).toBe(true);
  });

  it("parses a text-only pong frame", () => {
    const parsed = notificationsSubscribeServerFrameSchema.parse({
      kind: "pong",
      hasBinaryPayload: false,
    });

    expect(parsed.kind).toBe("pong");
    expect(parsed.hasBinaryPayload).toBe(false);
  });

  it("rejects a pong frame that claims a binary payload", () => {
    expect(() =>
      notificationsSubscribeServerFrameSchemaV10.parse({
        kind: "pong",
        hasBinaryPayload: true,
      }),
    ).toThrow();
  });

  it("rejects a snapshot frame that is missing the meta envelope", () => {
    expect(() =>
      notificationsSubscribeServerFrameSchemaV10.parse({
        kind: "snapshot",
        hasBinaryPayload: true,
      }),
    ).toThrow();
  });

  it("rejects a snapshot frame with a numeric schemaVersion", () => {
    expect(() =>
      notificationsSubscribeServerFrameSchemaV10.parse({
        kind: "snapshot",
        meta: {
          schemaVersion: 1,
        },
        hasBinaryPayload: true,
      }),
    ).toThrow();
  });
});

describe("notifications.subscribe@1.0 client frames", () => {
  it("parses a binary-bearing applyUpdate frame", () => {
    const applyUpdate = notificationsSubscribeClientFrameSchema.parse({
      kind: "applyUpdate",
      hasBinaryPayload: true,
    });
    expect(applyUpdate.kind).toBe("applyUpdate");
    expect(applyUpdate.hasBinaryPayload).toBe(true);
  });

  it("parses a text-only ping frame", () => {
    const parsed = notificationsSubscribeClientFrameSchema.parse({
      kind: "ping",
      hasBinaryPayload: false,
    });

    expect(parsed.kind).toBe("ping");
    expect(parsed.hasBinaryPayload).toBe(false);
  });
});

describe("notifications.subscribe@1.0 open request", () => {
  it("accepts an empty object", () => {
    const parsed = notificationsSubscribeV10.openRequestSchema.parse({});
    expect(parsed).toEqual({});
  });
});

describe("notifications.subscribe@1.1 awareness frame", () => {
  it("parses a binary-bearing awareness frame", () => {
    const parsed = notificationsSubscribeServerFrameSchemaV11.parse({
      kind: "awareness",
      hasBinaryPayload: true,
    });

    expect(parsed.kind).toBe("awareness");
    expect(parsed.hasBinaryPayload).toBe(true);
  });

  it("rejects an awareness frame that claims no binary payload", () => {
    expect(() =>
      notificationsSubscribeServerFrameSchemaV11.parse({
        kind: "awareness",
        hasBinaryPayload: false,
      }),
    ).toThrow();
  });

  it("keeps the @1.0 union frozen against the new frame kind", () => {
    expect(() =>
      notificationsSubscribeServerFrameSchemaV10.parse({
        kind: "awareness",
        hasBinaryPayload: true,
      }),
    ).toThrow();
  });

  it("still parses every @1.0 frame kind", () => {
    expect(
      notificationsSubscribeServerFrameSchemaV11.parse({
        kind: "snapshot",
        meta: { schemaVersion: "1.0.0" },
        hasBinaryPayload: true,
      }).kind,
    ).toBe("snapshot");
    expect(
      notificationsSubscribeServerFrameSchemaV11.parse({
        kind: "update",
        hasBinaryPayload: true,
      }).kind,
    ).toBe("update");
    expect(
      notificationsSubscribeServerFrameSchemaV11.parse({
        kind: "pong",
        hasBinaryPayload: false,
      }).kind,
    ).toBe("pong");
  });

  it("adds no client frame - the GUI only reads activity", () => {
    expect(() =>
      notificationsSubscribeClientFrameSchema.parse({
        kind: "awareness",
        hasBinaryPayload: true,
      }),
    ).toThrow();
  });
});

describe("agent-activity awareness fields", () => {
  it("pins the frozen field names writer and reader share", () => {
    expect(AGENT_ACTIVITY_AWARENESS_FIELD).toBe("agentActivityByEpic");
    expect(AGENT_ACTIVITY_HOST_ID_AWARENESS_FIELD).toBe("agentActivityHostId");
  });
});

describe("readHostRuntimeStatusAwareness", () => {
  it("returns the parsed value for a well-formed entry", () => {
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: true,
        busySessionCount: 2,
        updateProgress: null,
      },
    };
    expect(readHostRuntimeStatusAwareness(entry)).toEqual({
      busy: true,
      busySessionCount: 2,
      updateProgress: null,
    });
  });

  it("returns the parsed value including a populated updateProgress arm", () => {
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: false,
        busySessionCount: 0,
        updateProgress: { state: "updating", error: null },
      },
    };
    expect(readHostRuntimeStatusAwareness(entry)?.updateProgress).toEqual({
      state: "updating",
      error: null,
    });
  });

  it("returns null when the field is absent — absence is not zero", () => {
    expect(readHostRuntimeStatusAwareness({})).toBeNull();
  });

  it("returns null for a malformed field (wrong types)", () => {
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: "yes",
        busySessionCount: 2,
        updateProgress: null,
      },
    };
    expect(readHostRuntimeStatusAwareness(entry)).toBeNull();
  });

  it("returns null for a malformed field (negative session count)", () => {
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: false,
        busySessionCount: -1,
        updateProgress: null,
      },
    };
    expect(readHostRuntimeStatusAwareness(entry)).toBeNull();
  });

  it("returns null for a non-object entry", () => {
    expect(readHostRuntimeStatusAwareness(null)).toBeNull();
    expect(readHostRuntimeStatusAwareness(undefined)).toBeNull();
    expect(readHostRuntimeStatusAwareness("not-an-object")).toBeNull();
    expect(readHostRuntimeStatusAwareness(42)).toBeNull();
  });

  it("tolerates an unrecognised field a newer host adds to the payload — deliberately non-strict", () => {
    // Unlike the GET /hosts DTO, awareness entries from old and new hosts
    // coexist in one room indefinitely, so a field a newer host adds must be
    // dropped rather than blanking out the rest of the entry — a `.strict()`
    // parse here would erase a newer host's busy count on every older client.
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
        someNewerHostField: "unexpected",
      },
    };
    expect(readHostRuntimeStatusAwareness(entry)).toEqual({
      busy: false,
      busySessionCount: 0,
      updateProgress: null,
    });
  });

  it("tolerates an unrecognised sibling key alongside the field", () => {
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: false,
        busySessionCount: 0,
        updateProgress: null,
      },
      someOtherAwarenessField: "unrelated",
    };
    expect(readHostRuntimeStatusAwareness(entry)).toEqual({
      busy: false,
      busySessionCount: 0,
      updateProgress: null,
    });
  });

  it("still parses an entry that omits busyBreakdown — the key is additive", () => {
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: true,
        busySessionCount: 2,
        updateProgress: null,
      },
    };
    expect(readHostRuntimeStatusAwareness(entry)).toEqual({
      busy: true,
      busySessionCount: 2,
      updateProgress: null,
    });
  });

  it("round-trips a populated busyBreakdown", () => {
    const breakdown = {
      workingAgents: 2,
      activeTerminalAgents: 1,
      busyTerminals: 0,
    };
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: true,
        busySessionCount: 3,
        updateProgress: null,
        busyBreakdown: breakdown,
      },
    };
    expect(readHostRuntimeStatusAwareness(entry)).toEqual({
      busy: true,
      busySessionCount: 3,
      updateProgress: null,
      busyBreakdown: breakdown,
    });
  });

  it("round-trips busyBreakdown: null", () => {
    const entry = {
      [HOST_RUNTIME_STATUS_AWARENESS_FIELD]: {
        busy: true,
        busySessionCount: 2,
        updateProgress: null,
        busyBreakdown: null,
      },
    };
    expect(readHostRuntimeStatusAwareness(entry)).toEqual({
      busy: true,
      busySessionCount: 2,
      updateProgress: null,
      busyBreakdown: null,
    });
  });
});

describe("notifications.subscribe@1.2 delta reattach", () => {
  const vector = "AQEB";
  const line = hostStreamRpcRegistry["notifications.subscribe"][1];
  const latest = line.versions[line.latestMinor].contract;
  // Every installed minor, as the transport negotiates them.
  const minors = [
    { minor: 0, contract: line.versions[0].contract, carriesVector: false },
    { minor: 1, contract: line.versions[1].contract, carriesVector: false },
    { minor: 2, contract: line.versions[2].contract, carriesVector: true },
  ];

  it("carries the offered and the host vector only on the minor that negotiates them", () => {
    for (const { minor, contract, carriesVector } of minors) {
      const label = `@1.${minor}`;
      expect(
        contract.openRequestSchema.parse({ stateVectorBase64: vector }),
        `${label} open request`,
      ).toStrictEqual(carriesVector ? { stateVectorBase64: vector } : {});
      expect(
        contract.openRequestSchema.parse({}),
        `${label} cold open request`,
      ).toStrictEqual({});
      const snapshot = contract.serverFrameSchema.parse({
        kind: "snapshot",
        meta: { schemaVersion: "1.0.0", hostStateVectorBase64: vector },
        hasBinaryPayload: true,
      });
      expect(
        snapshot.kind === "snapshot" && snapshot.meta,
        `${label} diff snapshot`,
      ).toStrictEqual(
        carriesVector
          ? { schemaVersion: "1.0.0", hostStateVectorBase64: vector }
          : { schemaVersion: "1.0.0" },
      );
    }
  });

  it("bounds the offered and the host vector at the exported cap", () => {
    const atCap = "A".repeat(MAX_NOTIFICATIONS_STATE_VECTOR_BASE64_CHARS);
    const over = `${atCap}AAAA`;
    const snapshotWith = (hostStateVectorBase64: string) => ({
      kind: "snapshot",
      meta: { schemaVersion: "1.0.0", hostStateVectorBase64 },
      hasBinaryPayload: true,
    });
    const open = latest.openRequestSchema;
    const frame = latest.serverFrameSchema;
    expect(open.safeParse({ stateVectorBase64: atCap }).success).toBe(true);
    expect(open.safeParse({ stateVectorBase64: over }).success).toBe(false);
    expect(frame.safeParse(snapshotWith(atCap)).success).toBe(true);
    expect(frame.safeParse(snapshotWith(over)).success).toBe(false);
  });

  it("sizes the cap so the whole latest subscribe request still rides below the bulk lane", () => {
    expect(MAX_NOTIFICATIONS_STATE_VECTOR_BASE64_CHARS).toBe(
      4 * Math.ceil(MAX_NOTIFICATIONS_STATE_VECTOR_BYTES / 3),
    );
    const requestBodyBytes = (chars: number): number =>
      encodeMuxMessageBody(
        {
          method: "notifications.subscribe",
          schemaVersion: latest.schemaVersion,
          params: { stateVectorBase64: "A".repeat(chars) },
        },
        null,
      ).length;
    // The largest base64 string that fits, and the next group that does not.
    expect(
      requestBodyBytes(MAX_NOTIFICATIONS_STATE_VECTOR_BASE64_CHARS),
    ).toBeLessThanOrEqual(BULK_QOS_BODY_THRESHOLD_BYTES);
    expect(
      requestBodyBytes(MAX_NOTIFICATIONS_STATE_VECTOR_BASE64_CHARS + 4),
    ).toBeGreaterThan(BULK_QOS_BODY_THRESHOLD_BYTES);
  });
});

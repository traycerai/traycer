import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  HOST_DOOR_REASONS,
  hostRecoveryObservationSchema,
  readDoorReason,
} from "@traycer/protocol/framework/door-reason";
import {
  hostStreamFatalErrorFrameSchema,
  hostStreamOpenAckFrameSchema,
} from "@traycer/protocol/framework/stream-ws-protocol";
import {
  fatalErrorDetailsSchema,
  hostFatalErrorFrameSchema,
  hostFrameSchema,
  hostResponseErrorSchema,
  hostResponseFrameSchema,
} from "@traycer/protocol/framework/ws-protocol";
import {
  fatalPayloadSchema,
  sessionOpenPayloadSchema,
} from "@traycer/protocol/host-transport/mux";

const FATAL_DETAILS = {
  code: "UNAUTHORIZED",
  reason: "refused at the door",
  incompatibleMethods: null,
  upgradeGuidance: null,
};

const KNOWN_REASON = "not_admitted";

const RESPONSE_ERROR = {
  code: "UNAUTHORIZED",
  message: "refused at the door",
};

function fatalErrorFrame(doorReason: string | undefined) {
  return {
    kind: "fatalError" as const,
    details:
      doorReason === undefined
        ? FATAL_DETAILS
        : { ...FATAL_DETAILS, doorReason },
  };
}

function responseFrame(doorReason: string | undefined) {
  return {
    kind: "response" as const,
    requestId: "req-1",
    method: "host.status",
    schemaVersion: { major: 1, minor: 0 },
    result: null,
    error:
      doorReason === undefined
        ? RESPONSE_ERROR
        : { ...RESPONSE_ERROR, doorReason },
  };
}

function relayFatal(doorReason: string) {
  return { details: { ...FATAL_DETAILS, doorReason } };
}

function rpcFatalDoorReason(doorReason: string): string | undefined {
  const parsed = hostFrameSchema.safeParse(fatalErrorFrame(doorReason));
  expect(parsed.success).toBe(true);
  if (!parsed.success || parsed.data.kind !== "fatalError") {
    throw new Error("hostFrameSchema did not parse a fatalError frame");
  }
  return parsed.data.details.doorReason;
}

function streamFatalDoorReason(doorReason: string): string | undefined {
  const parsed = hostStreamFatalErrorFrameSchema.safeParse(
    fatalErrorFrame(doorReason),
  );
  expect(parsed.success).toBe(true);
  if (!parsed.success) {
    throw new Error("hostStreamFatalErrorFrameSchema rejected the frame");
  }
  return parsed.data.details.doorReason;
}

function relayFatalDoorReason(doorReason: string): string | undefined {
  const parsed = fatalPayloadSchema.safeParse(relayFatal(doorReason));
  expect(parsed.success).toBe(true);
  if (!parsed.success) {
    throw new Error("fatalPayloadSchema rejected the payload");
  }
  return parsed.data.details.doorReason;
}

function responseErrorDoorReason(doorReason: string): string | undefined {
  const parsed = hostFrameSchema.safeParse(responseFrame(doorReason));
  expect(parsed.success).toBe(true);
  if (
    !parsed.success ||
    parsed.data.kind !== "response" ||
    parsed.data.error === null
  ) {
    throw new Error("hostFrameSchema did not parse a response error");
  }
  return parsed.data.error.doorReason;
}

describe("doorReason", () => {
  it.each([
    {
      name: "a /stream fatalError frame keeps doorReason",
      read: streamFatalDoorReason,
    },
    {
      name: "a relay FATAL payload keeps doorReason",
      read: relayFatalDoorReason,
    },
    {
      name: "an /rpc response error keeps doorReason",
      read: responseErrorDoorReason,
    },
  ])("$name", ({ read }) => {
    expect(read(KNOWN_REASON)).toBe(KNOWN_REASON);
  });

  it("pins HOST_DOOR_REASONS to the closed list, in order", () => {
    expect(HOST_DOOR_REASONS).toEqual([
      "keys_unavailable",
      "clock_skew",
      "token_expired",
      "not_admitted",
      "enrolment_broken",
      "membership_removed",
      "session_revoked",
      "host_claimed",
      "owner_sign_in",
      "registering",
      "not_provisioned",
      "local_record_stalled",
    ]);
  });

  it.each(HOST_DOOR_REASONS)(
    "readDoorReason narrows %s from an /rpc fatalError frame",
    (reason) => {
      expect(readDoorReason(rpcFatalDoorReason(reason))).toBe(reason);
    },
  );

  it("reads an unknown doorReason on a relay FATAL payload as unrecognised", () => {
    expect(readDoorReason(relayFatalDoorReason("some_future_reason"))).toBe(
      "unrecognised",
    );
  });

  it("leaves a missing doorReason absent on a /stream fatalError frame", () => {
    const parsed = hostStreamFatalErrorFrameSchema.safeParse(
      fatalErrorFrame(undefined),
    );
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.details).not.toHaveProperty("doorReason");
      expect(readDoorReason(parsed.data.details.doorReason)).toBe("absent");
    }
  });

  it("rejects an empty doorReason on the relay FATAL payload", () => {
    expect(fatalPayloadSchema.safeParse(relayFatal("")).success).toBe(false);
  });

  it("rejects an empty doorReason on an /rpc response error", () => {
    expect(hostFrameSchema.safeParse(responseFrame("")).success).toBe(false);
  });

  it("strips doorReason when an older fatalError frame schema parses it", () => {
    const olderFatalFrameSchema = hostFatalErrorFrameSchema.extend({
      details: fatalErrorDetailsSchema.omit({ doorReason: true }),
    });
    const parsed = olderFatalFrameSchema.parse(fatalErrorFrame(KNOWN_REASON));
    expect(parsed.details).toEqual(FATAL_DETAILS);
  });

  it("strips doorReason when an older response frame schema parses it", () => {
    const olderResponseFrameSchema = hostResponseFrameSchema.extend({
      error: hostResponseErrorSchema.omit({ doorReason: true }).nullable(),
    });
    const parsed = olderResponseFrameSchema.parse(responseFrame(KNOWN_REASON));
    expect(parsed.error).toMatchObject(RESPONSE_ERROR);
    expect(parsed.error).not.toHaveProperty("doorReason");
  });
});

describe("host recovery observations on fatal frames", () => {
  it("control: keeps legacy fatal frames valid when recovery is absent on all three planes", () => {
    expect(
      hostFatalErrorFrameSchema.safeParse(fatalErrorFrame(undefined)).success,
    ).toBe(true);
    expect(
      hostStreamFatalErrorFrameSchema.safeParse(fatalErrorFrame(undefined))
        .success,
    ).toBe(true);
    expect(
      fatalPayloadSchema.safeParse({ details: FATAL_DETAILS }).success,
    ).toBe(true);
  });

  it("carries a local recovery observation through /rpc, /stream and relay FATAL", () => {
    const recovery = { reason: "personal_recovery_live" } as const;
    const details = { ...FATAL_DETAILS, recovery };
    expect(
      hostFrameSchema.parse({ kind: "fatalError", details }),
    ).toMatchObject({ details: { recovery } });
    expect(
      hostStreamFatalErrorFrameSchema.parse({ kind: "fatalError", details }),
    ).toMatchObject({ details: { recovery } });
    expect(fatalPayloadSchema.parse({ details })).toMatchObject({
      details: { recovery },
    });
    expect(
      hostResponseErrorSchema.parse({ ...RESPONSE_ERROR, recovery }),
    ).toMatchObject({ recovery });
  });

  it.each([
    "personal_recovery_pending",
    "personal_recovery_live",
    "registration_superseded",
  ] as const)(
    "keeps %s personal and rejects team or continuity claims",
    (reason) => {
      expect(hostRecoveryObservationSchema.safeParse({ reason }).success).toBe(
        true,
      );
      expect(
        hostRecoveryObservationSchema.safeParse({
          reason,
          workContinuity: true,
        }).success,
      ).toBe(false);
      expect(
        hostRecoveryObservationSchema.safeParse({ reason, teamId: "team-1" })
          .success,
      ).toBe(false);
    },
  );

  it("allows continuity only on team pending and sign-in, never team live", () => {
    for (const reason of [
      "team_recovery_pending",
      "team_recovery_sign_in",
    ] as const) {
      expect(
        hostRecoveryObservationSchema.safeParse({
          reason,
          workContinuity: true,
        }).success,
      ).toBe(true);
    }
    expect(
      hostRecoveryObservationSchema.safeParse({ reason: "team_recovery_live" })
        .success,
    ).toBe(true);
    expect(
      hostRecoveryObservationSchema.safeParse({
        reason: "team_recovery_live",
        workContinuity: true,
      }).success,
    ).toBe(false);
  });

  it("bounds recovery_unconfirmed process identity and requires a positive safe sequence", () => {
    const valid = {
      reason: "recovery_unconfirmed",
      processId: "proc-1",
      failureSequence: 1,
    } as const;
    expect(hostRecoveryObservationSchema.parse(valid)).toEqual(valid);
    for (const invalid of [
      { ...valid, processId: "" },
      { ...valid, processId: "p".repeat(65) },
      { ...valid, failureSequence: 0 },
      { ...valid, failureSequence: -1 },
      { ...valid, failureSequence: 1.5 },
      { ...valid, failureSequence: Number.MAX_SAFE_INTEGER + 1 },
      { ...valid, command: "run" },
      { ...valid, accountId: "account-1" },
      { ...valid, key: "secret" },
    ]) {
      expect(hostRecoveryObservationSchema.safeParse(invalid).success).toBe(
        false,
      );
    }
  });

  it("accepts a team pending open acknowledgement only with team-unavailable", () => {
    const frame = {
      kind: "openAck",
      manifest: {},
      recovery: { reason: "team_recovery_pending" },
    } as const;
    expect(
      hostStreamOpenAckFrameSchema.safeParse({
        ...frame,
        hostCredentialState: "team-unavailable",
      }).success,
    ).toBe(true);
    expect(
      hostStreamOpenAckFrameSchema.safeParse({
        ...frame,
        hostCredentialState: "missing",
      }).success,
    ).toBe(false);
  });
});

// The session OPEN shape `client-identity.test.ts` already parses.
// `mux-payloads.test.ts` has no OPEN fixture, and that one is not exported.
const sessionOpenBase = {
  muxVersion: 1,
  bearer: "b",
  manifest: {
    rpc: { "host.status": { major: 1, minor: 0 } },
    optionalRpc: {},
    stream: {},
  },
  resume: null,
};

describe("session OPEN authz.namedUserId", () => {
  it("keeps namedUserId on a session OPEN", () => {
    const parsed = sessionOpenPayloadSchema.safeParse({
      ...sessionOpenBase,
      authz: { v: 1, grant: "grant-1", namedUserId: "user-1" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.authz).toEqual({
        v: 1,
        grant: "grant-1",
        namedUserId: "user-1",
      });
    }
  });

  it("leaves namedUserId absent when a session OPEN omits it", () => {
    const parsed = sessionOpenPayloadSchema.safeParse({
      ...sessionOpenBase,
      authz: { v: 1, grant: "grant-1" },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.authz).toEqual({ v: 1, grant: "grant-1" });
      expect(parsed.data.authz).not.toHaveProperty("namedUserId");
    }
  });

  it("refuses a session OPEN with an empty namedUserId", () => {
    expect(
      sessionOpenPayloadSchema.safeParse({
        ...sessionOpenBase,
        authz: { v: 1, grant: "grant-1", namedUserId: "" },
      }).success,
    ).toBe(false);
  });

  it("strips namedUserId when an older OPEN schema parses it", () => {
    expect(sessionOpenPayloadSchema instanceof z.ZodObject).toBe(true);
    if (!(sessionOpenPayloadSchema instanceof z.ZodObject)) {
      return;
    }
    const authzField: unknown = sessionOpenPayloadSchema.shape.authz;
    expect(authzField instanceof z.ZodNullable).toBe(true);
    if (!(authzField instanceof z.ZodNullable)) {
      return;
    }
    const slot: unknown = authzField.unwrap();
    expect(slot instanceof z.ZodObject).toBe(true);
    if (!(slot instanceof z.ZodObject)) {
      return;
    }
    const olderOpen = sessionOpenPayloadSchema.extend({
      authz: slot.omit({ namedUserId: true }).nullable(),
    });
    const parsed = olderOpen.parse({
      ...sessionOpenBase,
      authz: { v: 1, grant: "grant-1", namedUserId: "user-1" },
    });
    expect(parsed.authz).toEqual({ v: 1, grant: "grant-1" });
  });
});

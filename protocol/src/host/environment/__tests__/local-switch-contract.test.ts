import { describe, expect, it } from "vitest";
import { upgradeResponseToVersion } from "@traycer/protocol/framework/versioned-rpc";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  environmentHostReadV11,
  environmentHostReadV12,
} from "@traycer/protocol/host/environment/contracts";
import {
  environmentLocalSwitchV10,
  environmentMoveStopV13,
} from "@traycer/protocol/host/environment/move-contracts";
import { environmentLocalSwitchSchema } from "@traycer/protocol/host/environment-schemas";

const OPERATION_ID = "523e4567-e89b-42d3-a456-426614174000";

const LOCAL_SWITCH = {
  localOperationId: OPERATION_ID,
  state: "cleanup_pending",
  failure: null,
} as const;

const STATUS_V13 = hostRpcRegistry[
  "environment.status"
][1].versions[3].contract.responseSchema.parse({
  principal: { kind: "team", teamName: "acme" },
  reachability: "connected",
  bindingGeneration: 2,
  desiredRevision: 5,
  receivedRevision: 5,
  appliedRevision: 4,
  receiptAgeMs: 1200,
  items: [],
  pendingUploads: [],
  setup: { stage: "applying", state: "running" },
  remoteAccess: "on",
});

const HOST_READ_V11 = environmentHostReadV11.responseSchema.parse({
  hostId: "host-1",
  environment: {
    environmentId: "env_01J0000000000000000000001",
    ownerKind: "user",
    ownerId: "user-1",
    roomId: "b".repeat(64),
    label: "Personal",
  },
  explicit: true,
  enrolledByUserId: "user-1",
  canUnbind: false,
  sharingGeneration: 4,
});

const SWITCH_REQUEST = {
  choices: [{ kind: "variable", key: "TOKEN", choice: "keep_locally" }],
  localOperationId: OPERATION_ID,
  sharingGeneration: 0,
};

describe("environment.status@1.4 localSwitch", () => {
  it("upgrades a @1.3 answer with no switch", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["environment.status"],
      { major: 1, minor: 3 },
      { major: 1, minor: 4 },
      STATUS_V13,
    );
    expect(upgraded).toEqual({ ...STATUS_V13, localSwitch: null });
  });

  it("parses a @1.4 answer carrying an open switch", () => {
    const parsed = hostRpcRegistry[
      "environment.status"
    ][1].versions[4].contract.responseSchema.parse({
      ...STATUS_V13,
      localSwitch: LOCAL_SWITCH,
    });
    expect(parsed.localSwitch).toEqual(LOCAL_SWITCH);
  });
});

describe("environment.host.read@1.2 Switch to Local", () => {
  it("upgrades a @1.1 answer to no switch and no offer", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["environment.host.read"],
      { major: 1, minor: 1 },
      { major: 1, minor: 2 },
      HOST_READ_V11,
    );
    expect(upgraded).toEqual({
      ...HOST_READ_V11,
      canSwitchToLocal: false,
      localSwitch: null,
    });
  });

  it("is read by a @1.1 reader with the new fields stripped, not rejected", () => {
    const v12 = environmentHostReadV12.responseSchema.parse({
      ...HOST_READ_V11,
      canSwitchToLocal: true,
      localSwitch: LOCAL_SWITCH,
    });
    const stripped = environmentHostReadV11.responseSchema.parse(v12);
    expect(stripped).toEqual(HOST_READ_V11);
  });
});

describe("environment.local.switch@1.0", () => {
  it("requires a uuid operation id and a non-negative sharing generation", () => {
    const schema = environmentLocalSwitchV10.requestSchema;
    expect(schema.safeParse(SWITCH_REQUEST).success).toBe(true);
    expect(
      schema.safeParse({ ...SWITCH_REQUEST, localOperationId: "op-1" }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...SWITCH_REQUEST, sharingGeneration: -1 }).success,
    ).toBe(false);
    expect(
      schema.safeParse({ ...SWITCH_REQUEST, sharingGeneration: undefined })
        .success,
    ).toBe(false);
  });

  it("keeps the choices of environment.move.stop@1.2", () => {
    const {
      localOperationId: _id,
      sharingGeneration: _gen,
      ...stopRequest
    } = SWITCH_REQUEST;
    expect(
      environmentMoveStopV13.requestSchema.safeParse(stopRequest).success,
    ).toBe(true);
    expect(
      environmentLocalSwitchV10.requestSchema.safeParse({
        ...SWITCH_REQUEST,
        choices: [{ kind: "variable", key: "TOKEN", choice: "burn" }],
      }).success,
    ).toBe(false);
    expect(
      environmentLocalSwitchV10.requestSchema.parse({
        ...SWITCH_REQUEST,
        choices: [],
      }).profileSignIns,
    ).toEqual([]);
  });
});

describe("localSwitch state and failure", () => {
  it("accepts each state and rejects an unknown one", () => {
    for (const state of ["fencing", "cleanup_pending", "local", "failed"]) {
      expect(
        environmentLocalSwitchSchema.safeParse({ ...LOCAL_SWITCH, state })
          .success,
      ).toBe(true);
    }
    expect(
      environmentLocalSwitchSchema.safeParse({
        ...LOCAL_SWITCH,
        state: "switching",
      }).success,
    ).toBe(false);
  });

  it("accepts each failure and rejects an unknown one", () => {
    for (const failure of [
      "operation_stale",
      "sharing_generation_stale",
      "cleanup_unconfirmed",
    ]) {
      expect(
        environmentLocalSwitchSchema.safeParse({
          ...LOCAL_SWITCH,
          state: "failed",
          failure,
        }).success,
      ).toBe(true);
    }
    expect(
      environmentLocalSwitchSchema.safeParse({
        ...LOCAL_SWITCH,
        state: "failed",
        failure: "timeout",
      }).success,
    ).toBe(false);
  });
});

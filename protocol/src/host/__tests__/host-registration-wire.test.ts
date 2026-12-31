import { describe, expect, it } from "vitest";
import {
  hostListResponseSchema,
  hostListItemSchemaV10,
  hostListItemSchemaV11,
  hostListItemSchemaV12,
  hostListItemSchemaV13,
} from "../host-status";
import {
  hostInventorySubscribeServerFrameSchemaV10,
  hostInventorySubscribeServerFrameSchemaV11,
  hostInventorySubscribeServerFrameSchemaV12,
  hostInventorySubscribeServerFrameSchemaV13,
} from "../host-inventory";
import {
  registrationRevisionSchema,
  signedHostRegistrationSchema,
  hostTakeoverBindingSchema,
} from "../../framework/host-registration";
import { HOST_LIST_ITEM_GOLDEN_FIXTURE } from "../__fixtures__/host-status-golden-fixture";

const MAX_REVISION = "9223372036854775807";
const LARGE_REVISION = "9007199254740993";
const INVALID_REVISIONS = [
  "",
  "00",
  "01",
  "9223372036854775808",
  "18446744073709551615",
  "not-a-number",
  null,
  0,
] as const;

function frame(hosts: readonly object[]) {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    hosts,
    fetchedAtMs: 1_000,
    stale: false,
  };
}

describe("host registration revision wire contract", () => {
  it("accepts absent, zero, the signed-bigint maximum and exact values above the JS safe range", () => {
    expect(registrationRevisionSchema.parse("0")).toBe("0");
    expect(registrationRevisionSchema.parse(MAX_REVISION)).toBe(MAX_REVISION);
    expect(registrationRevisionSchema.parse(LARGE_REVISION)).toBe(
      LARGE_REVISION,
    );
    expect(signedHostRegistrationSchema.parse({})).toEqual({});
    expect(
      signedHostRegistrationSchema.parse({ registrationRevision: "0" }),
    ).toEqual({ registrationRevision: "0" });
    expect(
      signedHostRegistrationSchema.parse({
        registrationRevision: MAX_REVISION,
      }),
    ).toEqual({ registrationRevision: MAX_REVISION });
    expect(
      signedHostRegistrationSchema.parse({
        registrationRevision: LARGE_REVISION,
      }),
    ).toEqual({ registrationRevision: LARGE_REVISION });
  });

  it("requires the bound takeover intent and does not treat a refreshed login as a binding", () => {
    const binding = {
      hostId: "host-1",
      registrationRevision: LARGE_REVISION,
      intentId: "intent-1",
    };
    expect(hostTakeoverBindingSchema.parse(binding)).toEqual(binding);
    expect(
      hostTakeoverBindingSchema.safeParse({
        registrationRevision: LARGE_REVISION,
        iat: 1_800_000_000,
      }).success,
    ).toBe(false);
    expect(
      hostTakeoverBindingSchema.safeParse({
        ...binding,
        iat: 1_800_000_000,
      }).success,
    ).toBe(false);
  });

  it.each(INVALID_REVISIONS)(
    "rejects malformed direct and signed revision %j",
    (registrationRevision) => {
      expect(
        hostListResponseSchema.safeParse({
          hosts: [{ ...HOST_LIST_ITEM_GOLDEN_FIXTURE, registrationRevision }],
        }).success,
      ).toBe(false);
      expect(
        signedHostRegistrationSchema.safeParse({ registrationRevision })
          .success,
      ).toBe(false);
    },
  );

  it("reads opted-in direct rows with exact revisions and omits the field when not requested", () => {
    for (const registrationRevision of ["0", MAX_REVISION, LARGE_REVISION]) {
      const row = { ...HOST_LIST_ITEM_GOLDEN_FIXTURE, registrationRevision };
      expect(hostListResponseSchema.parse({ hosts: [row] }).hosts[0]).toEqual(
        row,
      );
    }
    expect(
      hostListResponseSchema.parse({ hosts: [HOST_LIST_ITEM_GOLDEN_FIXTURE] })
        .hosts[0],
    ).toEqual(HOST_LIST_ITEM_GOLDEN_FIXTURE);
  });

  it("control: keeps every frozen 1.0–1.3 row decoder free of registrationRevision", () => {
    const frozen = [
      hostListItemSchemaV10,
      hostListItemSchemaV11,
      hostListItemSchemaV12,
      hostListItemSchemaV13,
    ];
    for (const schema of frozen) {
      expect(schema.safeParse(HOST_LIST_ITEM_GOLDEN_FIXTURE).success).toBe(
        true,
      );
      expect(
        schema.safeParse({
          ...HOST_LIST_ITEM_GOLDEN_FIXTURE,
          registrationRevision: "0",
        }).success,
      ).toBe(false);
    }
  });

  it("control: keeps K in frozen 1.3 and rejects a revision-bearing 1.3 inventory frame", () => {
    const row = { ...HOST_LIST_ITEM_GOLDEN_FIXTURE, pqPublicKey: "pq-k" };
    expect(hostListItemSchemaV13.parse(row)).toEqual(row);
    expect(
      hostInventorySubscribeServerFrameSchemaV13.parse(frame([row])),
    ).toMatchObject({ hosts: [{ pqPublicKey: "pq-k" }] });
    expect(
      hostInventorySubscribeServerFrameSchemaV13.safeParse(
        frame([{ ...row, registrationRevision: LARGE_REVISION }]),
      ).success,
    ).toBe(false);
  });

  it("rejects a numbered inventory row on each frozen 1.0–1.3 frame schema", () => {
    const frozen = [
      hostInventorySubscribeServerFrameSchemaV10,
      hostInventorySubscribeServerFrameSchemaV11,
      hostInventorySubscribeServerFrameSchemaV12,
      hostInventorySubscribeServerFrameSchemaV13,
    ];
    for (const schema of frozen) {
      expect(
        schema.safeParse(
          frame([
            { ...HOST_LIST_ITEM_GOLDEN_FIXTURE, registrationRevision: "0" },
          ]),
        ).success,
      ).toBe(false);
    }
  });

  it("bounds the takeover host id at the registration limit", () => {
    const binding = {
      hostId: "h".repeat(128),
      registrationRevision: LARGE_REVISION,
      intentId: "intent-1",
    };
    expect(hostTakeoverBindingSchema.parse(binding)).toEqual(binding);
    expect(
      hostTakeoverBindingSchema.safeParse({
        ...binding,
        hostId: binding.hostId + "h",
      }).success,
    ).toBe(false);
  });
});

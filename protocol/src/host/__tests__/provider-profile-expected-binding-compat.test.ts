import { describe, expect, it } from "vitest";
import {
  downgradeRequestAcrossMajors,
  upgradeRequestToVersion,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  providersSetEnabledRequestSchemaV22,
  providersSetEnabledRequestSchemaV23,
  providersSetProfileEnabledRequestSchema,
  providersSetProfileEnabledRequestSchemaV11,
} from "@traycer/protocol/host/provider-schemas";

// providers.setEnabled@2.3 and providers.setProfileEnabled@1.1 each add one
// optional top-level `expectedLocalBindingVersion`, a positive safe integer.
// A request that omits it is the predecessor's request.

const RENAME = {
  providerId: "claude-code",
  enabled: true,
  profileAction: {
    type: "rename",
    profileId: "local-work",
    label: "Renamed",
    environmentProfileId: null,
  },
} as const;
const REMOVE = {
  providerId: "claude-code",
  enabled: true,
  profileAction: { type: "remove", profileId: "local-work" },
} as const;
const TOGGLE = {
  providerId: "claude-code",
  profileId: "local-work",
  enabled: false,
} as const;

const INVALID_VERSIONS = [
  0,
  -1,
  1.5,
  Number.NaN,
  Number.MAX_SAFE_INTEGER + 1,
  null,
  "unknown",
  "7",
];

describe("expectedLocalBindingVersion on the profile writes", () => {
  it("opens setEnabled 2.3 and setProfileEnabled 1.1 over their predecessors", () => {
    const setEnabled = hostRpcRegistry["providers.setEnabled"][2];
    const setProfileEnabled = hostRpcRegistry["providers.setProfileEnabled"][1];
    expect(setEnabled.latestMinor).toBe(3);
    expect(setEnabled.versions[3].contract.schemaVersion).toEqual({
      major: 2,
      minor: 3,
    });
    expect(setProfileEnabled.latestMinor).toBe(1);
    expect(setProfileEnabled.versions[1].contract.schemaVersion).toEqual({
      major: 1,
      minor: 1,
    });
  });

  it.each([RENAME, REMOVE])(
    "carries a positive safe integer on a setEnabled profile action",
    (request) => {
      for (const version of [1, 42, Number.MAX_SAFE_INTEGER]) {
        expect(
          providersSetEnabledRequestSchemaV23.parse({
            ...request,
            expectedLocalBindingVersion: version,
          }).expectedLocalBindingVersion,
        ).toBe(version);
      }
    },
  );

  it("carries a positive safe integer on a profile toggle", () => {
    expect(
      providersSetProfileEnabledRequestSchemaV11.parse({
        ...TOGGLE,
        expectedLocalBindingVersion: 7,
      }),
    ).toEqual({ ...TOGGLE, expectedLocalBindingVersion: 7 });
  });

  it("parses a predecessor request with the field absent, not null", () => {
    expect(providersSetEnabledRequestSchemaV23.parse(RENAME)).toEqual(RENAME);
    expect(
      providersSetEnabledRequestSchemaV23.parse(REMOVE),
    ).not.toHaveProperty("expectedLocalBindingVersion");
    expect(providersSetProfileEnabledRequestSchemaV11.parse(TOGGLE)).toEqual(
      TOGGLE,
    );
    expect(
      providersSetProfileEnabledRequestSchemaV11.parse(TOGGLE),
    ).not.toHaveProperty("expectedLocalBindingVersion");
  });

  it.each(INVALID_VERSIONS)(
    "rejects %s as an expected binding version on both requests",
    (version) => {
      expect(
        providersSetEnabledRequestSchemaV23.safeParse({
          ...REMOVE,
          expectedLocalBindingVersion: version,
        }).success,
      ).toBe(false);
      expect(
        providersSetProfileEnabledRequestSchemaV11.safeParse({
          ...TOGGLE,
          expectedLocalBindingVersion: version,
        }).success,
      ).toBe(false);
    },
  );

  it("upgrades a setEnabled 2.2 request without adding the field", () => {
    const upgraded = upgradeRequestToVersion(
      hostRpcRegistry["providers.setEnabled"],
      { major: 2, minor: 2 },
      { major: 2, minor: 3 },
      providersSetEnabledRequestSchemaV22.parse(RENAME),
    );
    expect(upgraded).toEqual(RENAME);
    expect(upgraded).not.toHaveProperty("expectedLocalBindingVersion");
  });

  it("is dropped by the predecessor schemas, so a caller must require the new floor first", () => {
    const guarded = { ...REMOVE, expectedLocalBindingVersion: 3 };
    expect(
      providersSetEnabledRequestSchemaV22.parse(guarded),
    ).not.toHaveProperty("expectedLocalBindingVersion");
    expect(
      providersSetProfileEnabledRequestSchema.parse({
        ...TOGGLE,
        expectedLocalBindingVersion: 3,
      }),
    ).toEqual(TOGGLE);
  });

  it("refuses to downgrade a guarded setEnabled request to major 1", () => {
    const refused = downgradeRequestAcrossMajors(
      hostRpcRegistry["providers.setEnabled"],
      2,
      1,
      { ...REMOVE, expectedLocalBindingVersion: 3 },
    );
    expect(refused).toMatchObject({
      ok: false,
      error: { code: "DOWNGRADE_UNSUPPORTED" },
    });
  });
});

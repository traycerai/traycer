import { describe, expect, it } from "vitest";
import {
  downgradeRequestAcrossMajors,
  upgradeRequestToVersion,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  providersListResponseSchema,
  providersListResponseSchemaV1018Preimage,
  providersSetEnabledRequestSchemaV22,
  providersSetEnabledRequestSchemaV23,
  providersSetProfileEnabledRequestSchema,
  providersSetProfileEnabledRequestSchemaV11,
} from "@traycer/protocol/host/provider-schemas";

// providers.setEnabled@2.3 and providers.setProfileEnabled@1.1 each add two
// optional top-level fields that travel together: `expectedLocalBindingVersion`
// and `expectedLocalMaterialRevision`, each a positive safe integer. Both are
// present or both are absent. A request that omits both is the predecessor's
// request. providers.list@10.19 lists `materialRevision` on `onHostOnly`
// entries only; the frozen 10.18 reader never sees it.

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
const PAIR = {
  expectedLocalBindingVersion: 3,
  expectedLocalMaterialRevision: 5,
} as const;

const INVALID_NUMBERS = [
  0,
  -1,
  1.5,
  Number.NaN,
  Number.MAX_SAFE_INTEGER + 1,
  null,
  "unknown",
  "7",
];

const setEnabled = (extra: object) =>
  providersSetEnabledRequestSchemaV23.safeParse({ ...REMOVE, ...extra });
const toggle = (extra: object) =>
  providersSetProfileEnabledRequestSchemaV11.safeParse({ ...TOGGLE, ...extra });

describe("the guarded profile writes", () => {
  it("opens setEnabled 2.3, setProfileEnabled 1.1 and providers.list 10.19", () => {
    const setEnabledLine = hostRpcRegistry["providers.setEnabled"][2];
    const toggleLine = hostRpcRegistry["providers.setProfileEnabled"][1];
    expect(setEnabledLine.latestMinor).toBe(3);
    expect(setEnabledLine.versions[3].contract.schemaVersion).toEqual({
      major: 2,
      minor: 3,
    });
    expect(toggleLine.latestMinor).toBe(1);
    expect(toggleLine.versions[1].contract.schemaVersion).toEqual({
      major: 1,
      minor: 1,
    });
    expect(hostRpcRegistry["providers.list"][10].latestMinor).toBe(19);
  });

  it.each([RENAME, REMOVE])(
    "carries a valid pair on a setEnabled profile action",
    (request) => {
      for (const [binding, revision] of [
        [1, 1],
        [42, 7],
        [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      ]) {
        expect(
          providersSetEnabledRequestSchemaV23.parse({
            ...request,
            expectedLocalBindingVersion: binding,
            expectedLocalMaterialRevision: revision,
          }),
        ).toMatchObject({
          expectedLocalBindingVersion: binding,
          expectedLocalMaterialRevision: revision,
        });
      }
    },
  );

  it("carries a valid pair on a profile toggle", () => {
    expect(
      providersSetProfileEnabledRequestSchemaV11.parse({ ...TOGGLE, ...PAIR }),
    ).toEqual({ ...TOGGLE, ...PAIR });
  });

  it("parses a predecessor request with both fields absent, not null", () => {
    for (const parsed of [
      providersSetEnabledRequestSchemaV23.parse(RENAME),
      providersSetEnabledRequestSchemaV23.parse(REMOVE),
      providersSetProfileEnabledRequestSchemaV11.parse(TOGGLE),
    ]) {
      expect(parsed).not.toHaveProperty("expectedLocalBindingVersion");
      expect(parsed).not.toHaveProperty("expectedLocalMaterialRevision");
    }
    expect(providersSetEnabledRequestSchemaV23.parse(RENAME)).toEqual(RENAME);
    expect(providersSetProfileEnabledRequestSchemaV11.parse(TOGGLE)).toEqual(
      TOGGLE,
    );
  });

  it.each([
    [
      "a binding version with no material revision",
      { expectedLocalBindingVersion: 3 },
    ],
    [
      "a material revision with no binding version",
      { expectedLocalMaterialRevision: 5 },
    ],
  ] as const)("rejects %s on both requests", (_name, half) => {
    expect(setEnabled(half).success).toBe(false);
    expect(toggle(half).success).toBe(false);
  });

  it.each(INVALID_NUMBERS)(
    "rejects %s as either half of the pair on both requests",
    (value) => {
      for (const bad of [
        { ...PAIR, expectedLocalBindingVersion: value },
        { ...PAIR, expectedLocalMaterialRevision: value },
      ]) {
        expect(setEnabled(bad).success).toBe(false);
        expect(toggle(bad).success).toBe(false);
      }
    },
  );

  it("upgrades a setEnabled 2.2 request without adding either field", () => {
    const upgraded = upgradeRequestToVersion(
      hostRpcRegistry["providers.setEnabled"],
      { major: 2, minor: 2 },
      { major: 2, minor: 3 },
      providersSetEnabledRequestSchemaV22.parse(RENAME),
    );
    expect(upgraded).toEqual(RENAME);
    expect(upgraded).not.toHaveProperty("expectedLocalBindingVersion");
    expect(upgraded).not.toHaveProperty("expectedLocalMaterialRevision");
  });

  it("is dropped by the predecessor schemas, so a caller must require the new floor first", () => {
    expect(
      providersSetEnabledRequestSchemaV22.parse({ ...REMOVE, ...PAIR }),
    ).toEqual(providersSetEnabledRequestSchemaV22.parse(REMOVE));
    expect(
      providersSetProfileEnabledRequestSchema.parse({ ...TOGGLE, ...PAIR }),
    ).toEqual(TOGGLE);
  });

  it("refuses to downgrade a guarded setEnabled request to major 1", () => {
    expect(
      downgradeRequestAcrossMajors(
        hostRpcRegistry["providers.setEnabled"],
        2,
        1,
        { ...REMOVE, ...PAIR },
      ),
    ).toMatchObject({ ok: false, error: { code: "DOWNGRADE_UNSUPPORTED" } });
  });
});

describe("providers.list materialRevision on onHostOnly entries", () => {
  const entry = { providerId: "claude-code", profileId: "local-work" };
  const listWith = (onHostOnlyEntry: object) => ({
    providers: [],
    native: null,
    onHostOnly: [onHostOnlyEntry],
  });

  it("parses a positive safe integer at 10.19", () => {
    for (const materialRevision of [1, 9, Number.MAX_SAFE_INTEGER]) {
      expect(
        providersListResponseSchema.parse(
          listWith({ ...entry, materialRevision }),
        ).onHostOnly,
      ).toEqual([{ ...entry, materialRevision }]);
    }
  });

  it("parses an entry without one, and synthesizes none", () => {
    const parsed = providersListResponseSchema.parse(listWith(entry));
    expect(parsed.onHostOnly?.[0]).not.toHaveProperty("materialRevision");
  });

  it.each(INVALID_NUMBERS)(
    "never exposes %s as a material revision",
    (materialRevision) => {
      const parsed = providersListResponseSchema.safeParse(
        listWith({ ...entry, materialRevision }),
      );
      expect(parsed.success).toBe(false);
    },
  );

  it("strips it at the frozen 10.18 line, and invents none there", () => {
    const frozen = providersListResponseSchemaV1018Preimage.parse(
      listWith({ ...entry, materialRevision: 4 }),
    );
    expect(frozen.onHostOnly).toEqual([entry]);
    const upgraded =
      hostRpcRegistry[
        "providers.list"
      ][10].versions[19].upgradeFromPreviousVersion.upgradeResponse(frozen);
    expect(upgraded.onHostOnly).toEqual([entry]);
  });
});

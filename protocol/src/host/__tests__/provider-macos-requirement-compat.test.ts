import { describe, expect, it } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  providerCliStateSchema,
  providerMutationCliStateSchemaV21,
  providersListResponseSchema,
  providersListResponseSchemaV1018Preimage,
  providersListResponseSchemaV1019Preimage,
  providersUsePackVersionResponseSchema,
} from "@traycer/protocol/host/provider-schemas";

/**
 * `macosRequirement` on `providers.list` and the `macos-ineligible` refusal on
 * `providers.usePackVersion@1.2` (with `@2.1` mutation echo still stripped).
 */

function providerState(providerId: string) {
  return {
    providerId,
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" as const },
    candidates: [],
    auth: {
      status: "unknown" as const,
      badgeText: null,
      label: null,
      detail: null,
    },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    profiles: [],
  };
}

const REQUIREMENT = {
  runningMacos: "13.6",
  managed: { requiredMacos: "14.0" },
  launch: { requiredMacos: "14.0" },
  refusedVersions: [
    { version: "2.0.0", requiredMacos: "15.0" },
    { version: "3.0.0", requiredMacos: "16.0" },
  ],
};

const MACOS_INELIGIBLE = {
  ok: false,
  code: "macos-ineligible",
  requiredMacos: "15.0",
  runningMacos: "14.2",
} as const;

describe("providers.list carries macosRequirement", () => {
  it("parses the live state with the field, without it, and degrades a malformed value to null", () => {
    const withField = providerCliStateSchema.parse({
      ...providerState("antigravity"),
      macosRequirement: REQUIREMENT,
    });
    expect(withField.macosRequirement).toEqual(REQUIREMENT);

    const without = providerCliStateSchema.parse(providerState("antigravity"));
    // Absent from an older host: never read as a block. The key is either
    // absent or null, and is never a populated object.
    expect(
      without.macosRequirement === undefined ||
        without.macosRequirement === null,
    ).toBe(true);

    const explicitNull = providerCliStateSchema.parse({
      ...providerState("antigravity"),
      macosRequirement: null,
    });
    expect(explicitNull.macosRequirement).toBeNull();

    const malformed = providerCliStateSchema.parse({
      ...providerState("antigravity"),
      macosRequirement: { runningMacos: 13, managed: "14.0" },
    });
    // A malformed value must not take the row down with it.
    expect(malformed.providerId).toBe("antigravity");
    expect(malformed.macosRequirement).toBeNull();

    const badVersions = providerCliStateSchema.parse({
      ...providerState("antigravity"),
      macosRequirement: { ...REQUIREMENT, refusedVersions: "2.0.0" },
    });
    // Only the list degrades, to []; the rest of the requirement survives.
    expect(badVersions.macosRequirement).toEqual({
      ...REQUIREMENT,
      refusedVersions: [],
    });
  });

  it("keeps the frozen mutation echo from ever carrying macosRequirement", () => {
    const echo = providerMutationCliStateSchemaV21.parse({
      ...providerState("antigravity"),
      macosRequirement: REQUIREMENT,
    });
    expect(echo).not.toHaveProperty("macosRequirement");
  });

  it("binds 10.18 and 10.19 to their own preimages and 10.20 to the live response", () => {
    const line = hostRpcRegistry["providers.list"][10];
    const frozen = [
      [18, providersListResponseSchemaV1018Preimage],
      [19, providersListResponseSchemaV1019Preimage],
    ] as const;
    for (const [minor, schema] of frozen) {
      expect(line.versions[minor].contract.responseSchema, `10.${minor}`).toBe(
        schema,
      );
    }
    expect(line.versions[20].contract.responseSchema).toBe(
      providersListResponseSchema,
    );
  });
});

describe("providers.usePackVersion@1.2 carries the macos-ineligible arm", () => {
  it("installs 1.2 as the canonical line and accepts macos-ineligible", () => {
    const entry = hostRpcRegistry["providers.usePackVersion"][1];
    expect(entry.latestMinor).toBe(2);
    expect(entry.versions[2].contract.schemaVersion).toEqual({
      major: 1,
      minor: 2,
    });
    expect(
      providersUsePackVersionResponseSchema.parse({ result: MACOS_INELIGIBLE })
        .result,
    ).toEqual(MACOS_INELIGIBLE);
  });

  it("bounds both versions to the major.minor[.patch] digit form", () => {
    for (const bad of [
      "",
      "14",
      "14.x",
      "fourteen.0",
      "14.0.0.0",
      "14.0 ",
      "<b>14.0</b>",
      "1".repeat(20) + "." + "2".repeat(20),
    ]) {
      expect(
        providersUsePackVersionResponseSchema.safeParse({
          result: { ...MACOS_INELIGIBLE, requiredMacos: bad },
        }).success,
        `requiredMacos ${JSON.stringify(bad)}`,
      ).toBe(false);
      expect(
        providersUsePackVersionResponseSchema.safeParse({
          result: { ...MACOS_INELIGIBLE, runningMacos: bad },
        }).success,
        `runningMacos ${JSON.stringify(bad)}`,
      ).toBe(false);
    }
    for (const good of ["14.0", "13.6.1"]) {
      expect(
        providersUsePackVersionResponseSchema.safeParse({
          result: { ...MACOS_INELIGIBLE, requiredMacos: good },
        }).success,
      ).toBe(true);
    }
  });
});

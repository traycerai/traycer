import { describe, expect, it } from "vitest";
import {
  providersEnsurePackRequestSchema,
  providersEnsurePackResponseSchema,
  providersListResponseSchema,
  providersListResponseSchemaV1016Preimage,
  providersListResponseSchemaV1017Preimage,
} from "@traycer/protocol/host/provider-schemas";
import {
  ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS,
  PROVIDERS_ADD_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  PROVIDERS_ENSURE_PACK_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  PROVIDERS_LIST_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  PROVIDERS_REMOVE_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  PROVIDERS_SET_SELECTION_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
  hostRpcRegistry,
  providersAddCustomPathV21,
  providersAddCustomPathV22,
  providersEnsurePackV10,
  providersEnsurePackV11,
  providersListV1015,
  providersListV1016,
  providersListV1017,
  providersRemoveCustomPathV21,
  providersRemoveCustomPathV22,
  providersSetSelectionV23,
  providersSetSelectionV24,
} from "@traycer/protocol/host/registry";

describe("ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS", () => {
  it("pins all five required host method floors for the negotiated agy CLI picker", () => {
    expect(ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS).toEqual([
      PROVIDERS_LIST_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
      PROVIDERS_SET_SELECTION_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
      PROVIDERS_ADD_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
      PROVIDERS_REMOVE_CUSTOM_PATH_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
      PROVIDERS_ENSURE_PACK_ANTIGRAVITY_CLI_REQUIRED_HOST_VERSION,
    ]);
    expect(ANTIGRAVITY_CLI_PICKER_REQUIRED_HOST_VERSIONS).toEqual([
      { method: "providers.list", version: { major: 10, minor: 17 } },
      { method: "providers.setSelection", version: { major: 2, minor: 4 } },
      { method: "providers.addCustomPath", version: { major: 2, minor: 2 } },
      { method: "providers.removeCustomPath", version: { major: 2, minor: 2 } },
      { method: "providers.ensurePack", version: { major: 1, minor: 1 } },
    ]);
  });
});

describe("providers.list@10.17", () => {
  it("registers 10.17 below the 10.18 head and upgrades cleanly from 10.16", () => {
    const line = hostRpcRegistry["providers.list"][10];
    expect(line.latestMinor).toBe(18);
    expect(providersListV1017.schemaVersion).toEqual({
      major: 10,
      minor: 17,
    });
    expect(providersListV1017.responseSchema).toBe(
      providersListResponseSchemaV1017Preimage,
    );

    const request = { forceAuthRefresh: false, native: null };
    const upgradedReq =
      line.versions[17].upgradeFromPreviousVersion.upgradeRequest(
        providersListV1016.requestSchema.parse(request),
      );
    expect(upgradedReq).toEqual(request);

    const response = providersListV1016.responseSchema.parse({ providers: [] });
    expect(
      line.versions[17].upgradeFromPreviousVersion.upgradeResponse(response),
    ).toEqual(response);
  });
});

describe("providers.setSelection@2.4, addCustomPath@2.2, removeCustomPath@2.2", () => {
  it("registers 2.4 as the latest minor for providers.setSelection and upgrades from 2.3", () => {
    const line = hostRpcRegistry["providers.setSelection"][2];
    expect(line.latestMinor).toBe(4);
    expect(providersSetSelectionV24.schemaVersion).toEqual({
      major: 2,
      minor: 4,
    });

    const req = providersSetSelectionV23.requestSchema.parse({
      providerId: "antigravity",
      selection: { kind: "custom", path: "/usr/local/bin/agy" },
    });
    expect(
      line.versions[4].upgradeFromPreviousVersion.upgradeRequest(req),
    ).toEqual(req);
  });

  it("registers 2.2 as the latest minor for providers.addCustomPath and upgrades from 2.1", () => {
    const line = hostRpcRegistry["providers.addCustomPath"][2];
    expect(line.latestMinor).toBe(2);
    expect(providersAddCustomPathV22.schemaVersion).toEqual({
      major: 2,
      minor: 2,
    });

    const req = providersAddCustomPathV21.requestSchema.parse({
      providerId: "antigravity",
      path: "/usr/local/bin/agy",
    });
    expect(
      line.versions[2].upgradeFromPreviousVersion.upgradeRequest(req),
    ).toEqual(req);
    expect(line.downgradePathsFromLatest[1].from).toEqual({
      major: 2,
      minor: 2,
    });
  });

  it("registers 2.2 as the latest minor for providers.removeCustomPath and upgrades from 2.1", () => {
    const line = hostRpcRegistry["providers.removeCustomPath"][2];
    expect(line.latestMinor).toBe(2);
    expect(providersRemoveCustomPathV22.schemaVersion).toEqual({
      major: 2,
      minor: 2,
    });

    const req = providersRemoveCustomPathV21.requestSchema.parse({
      providerId: "antigravity",
      path: "/usr/local/bin/agy",
    });
    expect(
      line.versions[2].upgradeFromPreviousVersion.upgradeRequest(req),
    ).toEqual(req);
    expect(line.downgradePathsFromLatest[1].from).toEqual({
      major: 2,
      minor: 2,
    });
  });
});

describe("providers.ensurePack@1.1", () => {
  it("preserves @1.0 schema identity while adding optional pack on @1.1", () => {
    const line = hostRpcRegistry["providers.ensurePack"][1];
    expect(line.latestMinor).toBe(1);

    // @1.0 identity preserved verbatim.
    expect(providersEnsurePackV10.schemaVersion).toEqual({
      major: 1,
      minor: 0,
    });
    expect(providersEnsurePackV10.requestSchema).toBe(
      providersEnsurePackRequestSchema,
    );
    expect(providersEnsurePackV10.responseSchema).toBe(
      providersEnsurePackResponseSchema,
    );
    expect(
      Object.hasOwn(
        providersEnsurePackV10.requestSchema.parse({
          providerId: "antigravity",
          pack: "antigravity-cli",
        }),
        "pack",
      ),
    ).toBe(false);

    // @1.1 keeps optional `pack` and rejects empty `pack`.
    expect(providersEnsurePackV11.schemaVersion).toEqual({
      major: 1,
      minor: 1,
    });
    expect(
      providersEnsurePackV11.requestSchema.parse({
        providerId: "antigravity",
        pack: "antigravity-cli",
      }),
    ).toEqual({
      providerId: "antigravity",
      pack: "antigravity-cli",
    });
    expect(
      providersEnsurePackV11.requestSchema.parse({
        providerId: "antigravity",
      }),
    ).toEqual({
      providerId: "antigravity",
    });
    expect(
      providersEnsurePackV11.requestSchema.safeParse({
        providerId: "antigravity",
        pack: "",
      }).success,
    ).toBe(false);

    // @1.0 -> @1.1 upgrade preserves request and response.
    const v10Request = providersEnsurePackV10.requestSchema.parse({
      providerId: "antigravity",
    });
    expect(
      line.versions[1].upgradeFromPreviousVersion.upgradeRequest(v10Request),
    ).toEqual({ providerId: "antigravity" });

    const v10Response = providersEnsurePackV10.responseSchema.parse({
      managedInstallState: { status: "absent" },
    });
    expect(
      line.versions[1].upgradeFromPreviousVersion.upgradeResponse(v10Response),
    ).toEqual({ managedInstallState: { status: "absent" } });
  });
});

describe("antigravityCliPicker row flag", () => {
  it.each([true, false])(
    "keeps %s on the live list and strips it from the frozen line below",
    (antigravityCliPicker) => {
      const response = {
        providers: [
          {
            providerId: "antigravity",
            enabled: true,
            disabledBy: null,
            selected: { kind: "bundled" },
            candidates: [],
            auth: {
              status: "unknown",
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
            antigravityCliPicker,
          },
        ],
        native: null,
      };

      expect(
        providersListResponseSchema.parse(response).providers[0]
          .antigravityCliPicker,
      ).toBe(antigravityCliPicker);
      expect(
        providersListResponseSchemaV1016Preimage.parse(response).providers[0],
      ).not.toHaveProperty("antigravityCliPicker");
    },
  );
});

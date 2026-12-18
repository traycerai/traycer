import { describe, expect, it } from "vitest";
import {
  providersEnsurePackRequestSchemaV11,
  providersEnsurePackResponseSchema,
  providersListResponseSchema,
} from "@traycer/protocol/host/provider-schemas";
import {
  hostRpcRegistry,
  providersAddCustomPathV22,
  providersEnsurePackV11,
  providersRemoveCustomPathV22,
  providersSetSelectionV24,
} from "@traycer/protocol/host/registry";

describe("antigravity CLI picker contracts", () => {
  it("registers the surviving lines for selection, custom paths, and ensurePack", () => {
    expect(hostRpcRegistry["providers.list"][10].latestMinor).toBe(20);
    expect(hostRpcRegistry["providers.setSelection"][2].latestMinor).toBe(4);
    expect(providersSetSelectionV24.schemaVersion).toEqual({
      major: 2,
      minor: 4,
    });
    expect(hostRpcRegistry["providers.addCustomPath"][2].latestMinor).toBe(2);
    expect(providersAddCustomPathV22.schemaVersion).toEqual({
      major: 2,
      minor: 2,
    });
    expect(hostRpcRegistry["providers.removeCustomPath"][2].latestMinor).toBe(
      2,
    );
    expect(providersRemoveCustomPathV22.schemaVersion).toEqual({
      major: 2,
      minor: 2,
    });
  });

  it("validates providers.ensurePack@1.1 optional pack field", () => {
    const line = hostRpcRegistry["providers.ensurePack"][1];
    expect(line.latestMinor).toBe(1);
    expect(providersEnsurePackV11.schemaVersion).toEqual({
      major: 1,
      minor: 1,
    });
    expect(providersEnsurePackV11.requestSchema).toBe(
      providersEnsurePackRequestSchemaV11,
    );
    expect(providersEnsurePackV11.responseSchema).toBe(
      providersEnsurePackResponseSchema,
    );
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
  });
});

describe("antigravityCliPicker row flag", () => {
  it.each([true, false])(
    "keeps %s on providers.list response schema",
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
    },
  );
});

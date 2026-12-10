import { describe, expect, it } from "vitest";
import {
  ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION,
  ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION,
  hostRpcRegistry,
} from "@traycer/protocol/host";
import {
  harnessIdOfProvider,
  providerIdOfHarness,
} from "@traycer/protocol/host/environment/item-identity";
import {
  settingsSaveBaseAddress,
  settingsSaveItemEdit,
  type SettingsSave,
  type SettingsSaveBase,
} from "@traycer/protocol/host/environment/settings-save-mapping";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import {
  providersListRequestSchema,
  providersListRequestSchemaV1016,
  providersListResponseSchema,
  providersListResponseSchemaV1015Preimage,
  providersNativeMutateRequestSchemaV15,
  providersNativeMutateRequestSchemaV16,
  stripAntigravityNativeCapabilitiesForPreV1016,
} from "@traycer/protocol/host/provider-schemas";
import {
  providersListUpgradeV1015ToV1016,
  providersListV1015,
  providersListV1016,
  providersNativeMutateUpgradeV15ToV16,
  providersNativeMutateV15,
  providersNativeMutateV16,
} from "@traycer/protocol/host/registry";

function sampleProviderState(input: {
  readonly providerId: "antigravity" | "claude-code";
  readonly supportedTabs: readonly (
    | "general"
    | "env"
    | "usage"
    | "mcp"
    | "plugins"
    | "skills"
  )[];
}) {
  return {
    providerId: input.providerId,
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
    availabilityPending: false,
    nativeCapabilities: {
      ...DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
      supportedTabs: [...input.supportedTabs],
      mcp: input.supportedTabs.includes("mcp")
        ? {
            transports: ["stdio", "http"],
            authTypes: ["none", "header"],
            authActions: [],
            actionScopes: {
              list: ["global"],
              add: ["global"],
              update: [],
              remove: ["global"],
              toggleServer: ["global"],
              toggleTool: [],
              discover: ["global"],
              auth: [],
            },
            addServer: "patch",
            removeServer: "patch",
            updateServer: "none",
            perToolBacking: "none",
            statusSource: "probe",
            toolsSource: "probe",
            schemasSource: "probe",
            instructionsSource: "probe",
            traycerSessionsOnlyEnforcement: false,
            stdioDegradeNotice: false,
            oauthDegradesToConfigOnly: false,
          }
        : null,
    },
    profiles: [],
  };
}

describe("Antigravity required host method floors", () => {
  it("pins providers.list@10.16 and providers.nativeMutate@1.6 in registry contracts", () => {
    expect(ANTIGRAVITY_NATIVE_LIST_REQUIRED_HOST_VERSION).toEqual({
      method: "providers.list",
      version: { major: 10, minor: 16 },
    });
    expect(ANTIGRAVITY_NATIVE_MUTATE_REQUIRED_HOST_VERSION).toEqual({
      method: "providers.nativeMutate",
      version: { major: 1, minor: 6 },
    });
    expect(providersListV1015.schemaVersion).toEqual({ major: 10, minor: 15 });
    expect(providersListV1016.schemaVersion).toEqual({ major: 10, minor: 16 });
    expect(providersNativeMutateV15.schemaVersion).toEqual({
      major: 1,
      minor: 5,
    });
    expect(providersNativeMutateV16.schemaVersion).toEqual({
      major: 1,
      minor: 6,
    });
  });
});

describe("providers.list V1016 / V1015 Antigravity account and readOnly schemas", () => {
  it("accepts native.account on 10.16 request arms while stripping it on 10.15", () => {
    const queries = [
      {
        kind: "mcp" as const,
        providerId: "antigravity" as const,
        scope: "global" as const,
        workspaceRoot: null,
        account: { kind: "managed" as const, profileId: "ag-prof-1" },
      },
      {
        kind: "plugins" as const,
        providerId: "antigravity" as const,
        scope: "global" as const,
        workspaceRoot: null,
        account: { kind: "terminal" as const },
      },
      {
        kind: "pluginIcon" as const,
        providerId: "antigravity" as const,
        scope: "global" as const,
        workspaceRoot: null,
        pluginId: "demo-plugin",
        theme: "light" as const,
        account: { kind: "managed" as const, profileId: "ag-prof-1" },
      },
      {
        kind: "skills" as const,
        providerId: "antigravity" as const,
        scope: "global" as const,
        workspaceRoot: null,
        account: null,
      },
    ];

    for (const nativeQuery of queries) {
      const parsed1016 = providersListRequestSchemaV1016.parse({
        native: nativeQuery,
      });
      expect(parsed1016.native).toEqual(nativeQuery);

      const parsed1015 = providersListRequestSchema.parse({
        native: nativeQuery,
      });
      expect(parsed1015.native).not.toBeNull();
      expect("account" in (parsed1015.native ?? {})).toBe(false);
    }

    expect(
      providersListRequestSchemaV1016.safeParse({
        native: {
          kind: "mcp",
          providerId: "antigravity",
          scope: "global",
          workspaceRoot: null,
          account: { kind: "managed", profileId: "" },
        },
      }).success,
    ).toBe(false);

    expect(
      providersListUpgradeV1015ToV1016.upgradeRequest({
        native: {
          kind: "skills",
          providerId: "antigravity",
          scope: "global",
          workspaceRoot: null,
        },
      }),
    ).toEqual({
      native: {
        kind: "skills",
        providerId: "antigravity",
        scope: "global",
        workspaceRoot: null,
      },
    });
  });

  it("carries skills.readOnly on 10.16 response, strips it on 10.15 preimage, and resets Antigravity capabilities only", () => {
    const response1016 = {
      providers: [
        sampleProviderState({
          providerId: "antigravity",
          supportedTabs: [
            "general",
            "env",
            "usage",
            "mcp",
            "plugins",
            "skills",
          ],
        }),
        sampleProviderState({
          providerId: "claude-code",
          supportedTabs: ["general", "env", "usage", "mcp"],
        }),
      ],
      native: {
        ok: true as const,
        kind: "skills" as const,
        skills: [
          {
            name: "legacy-skill",
            description: "Read-only skill",
            path: "/tmp/ag/config/skills/legacy-skill",
            source: "provider" as const,
          },
        ],
        readOnly: true,
      },
    };

    const parsed1016 = providersListResponseSchema.parse(response1016);
    expect(parsed1016.native).toEqual(response1016.native);

    const parsed1015 =
      providersListResponseSchemaV1015Preimage.parse(response1016);
    expect(parsed1015.native).toMatchObject({
      ok: true,
      kind: "skills",
    });
    expect("readOnly" in (parsed1015.native ?? {})).toBe(false);

    const stripped = parsed1016.providers.map((row) =>
      stripAntigravityNativeCapabilitiesForPreV1016(row),
    );
    expect(stripped[0]?.nativeCapabilities).toEqual(
      DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    );
    expect(stripped[1]?.nativeCapabilities.supportedTabs).toContain("mcp");
  });

  it("keeps skills.readOnly through the registered 10.16 to 10.18 response upgrades", () => {
    const versions = hostRpcRegistry["providers.list"][10].versions;
    const upgradeFrom1016 = (readOnly: boolean | undefined) => {
      const response1016 = versions[16].contract.responseSchema.parse({
        providers: [],
        native: {
          ok: true,
          kind: "skills",
          skills: [],
          ...(readOnly === undefined ? {} : { readOnly }),
        },
      });
      const response1017 =
        versions[17].upgradeFromPreviousVersion.upgradeResponse(response1016);
      return providersListResponseSchema.parse(
        versions[18].upgradeFromPreviousVersion.upgradeResponse(response1017),
      ).native;
    };
    expect(upgradeFrom1016(true)).toMatchObject({ readOnly: true });
    expect(upgradeFrom1016(undefined)).not.toHaveProperty("readOnly");
  });
});

describe("providers.nativeMutate V16 / V15 Antigravity account selector", () => {
  it("accepts account selector on 1.6 while stripping on 1.5 and upgrading 1.5->1.6 with account: null", () => {
    const mutation = {
      kind: "mcp" as const,
      scope: "global" as const,
      workspaceRoot: null,
      mutation: {
        action: "remove" as const,
        name: "docs",
      },
    };

    const parsed16Managed = providersNativeMutateRequestSchemaV16.parse({
      providerId: "antigravity",
      account: { kind: "managed", profileId: "ag-prof-2" },
      mutation,
      executableWriteGrant: null,
      expectedEnvironmentId: null,
    });
    expect(parsed16Managed.account).toEqual({
      kind: "managed",
      profileId: "ag-prof-2",
    });

    const parsed16Terminal = providersNativeMutateRequestSchemaV16.parse({
      providerId: "antigravity",
      account: { kind: "terminal" },
      mutation,
      executableWriteGrant: null,
      expectedEnvironmentId: null,
    });
    expect(parsed16Terminal.account).toEqual({ kind: "terminal" });

    expect(
      providersNativeMutateRequestSchemaV16.safeParse({
        providerId: "antigravity",
        account: { kind: "managed", profileId: "" },
        mutation,
        executableWriteGrant: null,
        expectedEnvironmentId: null,
      }).success,
    ).toBe(false);

    const parsed15 = providersNativeMutateRequestSchemaV15.parse({
      providerId: "antigravity",
      account: { kind: "managed", profileId: "ag-prof-2" },
      mutation,
      executableWriteGrant: null,
      expectedEnvironmentId: null,
    });
    expect("account" in parsed15).toBe(false);

    const upgraded = providersNativeMutateUpgradeV15ToV16.upgradeRequest({
      providerId: "antigravity",
      mutation,
      executableWriteGrant: null,
      expectedEnvironmentId: null,
    });
    expect(upgraded.account).toBeNull();
  });
});

describe("settings-save-mapping Antigravity environment MCP isolation", () => {
  it("maps antigravity harness identity in item-identity while keeping Antigravity native MCP edits local-only in settings-save-mapping", () => {
    expect(harnessIdOfProvider("antigravity")).toBe("antigravity");
    expect(providerIdOfHarness("antigravity")).toBe("antigravity");

    const base: SettingsSaveBase = {
      rows: [
        {
          os: null,
          value: {
            definition: {
              transport: "stdio",
              command: "npx",
              args: ["-y", "docs"],
            },
            toolToggles: {},
          },
        },
      ],
      hostOs: "linux",
    };

    const agRemoveSave: SettingsSave = {
      method: "providers.nativeMutate",
      request: {
        providerId: "antigravity",
        mutation: {
          kind: "mcp",
          scope: "global",
          workspaceRoot: null,
          mutation: { action: "remove", name: "docs" },
        },
        executableWriteGrant: null,
        expectedEnvironmentId: null,
      },
    };
    const agToggleToolSave: SettingsSave = {
      method: "providers.nativeMutate",
      request: {
        providerId: "antigravity",
        mutation: {
          kind: "mcp",
          scope: "global",
          workspaceRoot: null,
          mutation: {
            action: "toggleTool",
            serverName: "docs",
            toolName: "search",
            enabled: false,
          },
        },
        executableWriteGrant: null,
        expectedEnvironmentId: null,
      },
    };
    const claudeRemoveSave: SettingsSave = {
      method: "providers.nativeMutate",
      request: {
        providerId: "claude-code",
        mutation: {
          kind: "mcp",
          scope: "global",
          workspaceRoot: null,
          mutation: { action: "remove", name: "docs" },
        },
        executableWriteGrant: null,
        expectedEnvironmentId: null,
      },
    };

    expect(settingsSaveBaseAddress(agRemoveSave)).toBeNull();
    expect(settingsSaveItemEdit(agRemoveSave, base)).toEqual({
      kind: "local_only",
    });
    expect(settingsSaveBaseAddress(agToggleToolSave)).toBeNull();
    expect(settingsSaveItemEdit(agToggleToolSave, base)).toEqual({
      kind: "local_only",
    });

    // Control: another global provider still addresses and deletes the environment MCP item.
    expect(settingsSaveBaseAddress(claudeRemoveSave)).toEqual({
      kind: "mcp_server",
      key: "docs",
    });
    expect(settingsSaveItemEdit(claudeRemoveSave, base)).toEqual({
      kind: "proposal",
      edit: {
        kind: "mcp_server",
        key: "docs",
        os: null,
        operation: "delete",
        value: null,
        canonicalValue: null,
      },
    });
  });
});

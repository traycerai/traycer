import { describe, expect, it } from "vitest";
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
  providersListRequestSchemaV1016,
  providersListResponseSchema,
  providersNativeMutateRequestSchemaV16,
} from "@traycer/protocol/host/provider-schemas";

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

describe("providers.list Antigravity account and readOnly schemas", () => {
  it("accepts native.account on surviving providers.list request arms", () => {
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
      const parsed = providersListRequestSchemaV1016.parse({
        native: nativeQuery,
      });
      expect(parsed.native).toEqual(nativeQuery);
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
  });

  it("carries skills.readOnly and Antigravity nativeCapabilities on providersListResponseSchema", () => {
    const response = {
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

    const parsed = providersListResponseSchema.parse(response);
    expect(parsed.native).toEqual(response.native);
    expect(parsed.providers[1]?.nativeCapabilities.supportedTabs).toContain(
      "mcp",
    );
  });
});

describe("providers.nativeMutate@1.6 Antigravity account selector", () => {
  it("accepts managed and terminal account selectors and rejects empty profileId", () => {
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

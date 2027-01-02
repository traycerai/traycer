import { describe, expect, it, vi } from "vitest";
import { toCanonicalJsonSchema } from "@traycer/protocol/framework/json-schema-fingerprint";
import { providerMcpServerSchema } from "@traycer/protocol/host/provider-native-schemas";
import {
  isRpcErrorCode,
  validateVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import {
  downgradeResponseAcrossMajors,
  upgradeRequestToVersion,
  upgradeResponseToVersion,
} from "@traycer/protocol/framework/versioned-rpc";
import {
  hostEffectiveSettingsReadV10,
  hostEffectiveSettingsSnapshotSchemaV10,
  computeEffectiveSettingsSnapshotHash,
  type HostEffectiveDeclarativeSettings,
} from "@traycer/protocol/host/environment/effective-settings-contracts";
import {
  MOVE_PLAN_STALE_ERROR_CODE,
  environmentMoveExecuteV10,
} from "@traycer/protocol/host/environment/move-contracts";
import {
  environmentHostListUpgradeV12ToV13,
  environmentHostListV12,
  environmentHostListV13,
} from "@traycer/protocol/host/environment/contracts";
import { harnessIdOfProvider } from "@traycer/protocol/host/environment/item-identity";
import { PROVIDER_ID_VALUES } from "@traycer/protocol/host/provider-ids";
import {
  HARNESS_PACK_ID,
  PACK_HARNESS_IDS,
  PROVIDER_PACK_ID,
  PROVIDERS_WITHOUT_BUNDLED_BINARY,
  PROVIDERS_WITHOUT_BUNDLED_BINARY_VALUES,
  harnessIdsForPack,
  packIdForHarness,
  packIdForProvider,
  packIdForProviderInEnvironment,
  packsForProvider,
  providerIdsForPack,
} from "@traycer/protocol/host/provider-pack-map";
import {
  modelProviderEntrySchema,
  modelProviderEntrySchemaV10,
  modelProviderOriginSchema,
} from "@traycer/protocol/host/provider-native-contracts";
import {
  downgradeProviderCliStateToV10,
  providerCliStateSchemaV10,
  providersListRequestSchemaV1023,
  providersListRequestSchemaV1024,
  providersListResponseSchema,
  providersListResponseSchemaV1020Preimage,
  type ProviderCliState,
} from "@traycer/protocol/host/provider-schemas";
import {
  hostRpcRegistry,
  providersListModelProvidersV10,
  providersListModelProvidersV11,
  providersListV1020,
  providersListV1021,
  providersListV1023,
  providersListV1024,
  providersListV1025,
} from "@traycer/protocol/host/registry";
import { RELEASED_FLOOR_METHOD_NAMES } from "@traycer/protocol/host/released-floor";

const SHA256_A = "a".repeat(64);
const SHA256_B = "b".repeat(64);

function makeDeclarativeFixture(): HostEffectiveDeclarativeSettings {
  return {
    providerAccounts: [
      { harnessId: "claude", label: "a@example.com", profileId: "p-1" },
      {
        harnessId: "codex",
        label: "b@example.com",
        profileId: "p-2",
        shared: true,
      },
    ],
    providerEnabled: { claude: true, codex: true },
    cliSelections: {
      claude: {
        selection: "custom",
        path: "/usr/local/bin/claude",
        pinnedVersion: null,
        customPaths: ["/opt/bin/claude-a", "/opt/bin/claude-b"],
      },
    },
    providerOptions: {
      claude: {
        nativeSubagents: false,
        nativeMemory: true,
        claudeArtifacts: true,
        claudeAgentLaunchNativeMemory: true,
        claudeAgentLaunchLeanSkills: true,
        claudeSessionNameTemplate: "{{epic}}",
        catalogProbeTimeoutSeconds: 30,
      },
    },
    autoJudge: { claude: "provider" },
    variables: { FOO: "bar" },
    providerEnvOverrides: { claude: { API_BASE: "https://example.test" } },
    shell: { path: "/bin/zsh", args: ["-l"] },
    mcpServers: [
      {
        scope: "environment",
        name: "linear",
        mcpServerId: "mcp-1",
        transport: "http",
        url: "https://mcp.linear.app",
        enabledByHarness: { claude: true, codex: true },
      },
      {
        scope: "machine_only",
        harnessId: "claude",
        name: "local-mcp",
        transport: "stdio",
        command: "node",
        enabled: true,
      },
    ],
    skills: [
      {
        scope: "environment",
        skillKey: "review",
        name: "Review",
        enabledByHarness: { claude: true, codex: true },
      },
      {
        scope: "machine_only",
        harnessId: "codex",
        name: "local-skill",
        enabled: true,
        origin: "folder",
      },
    ],
    modelProviders: [
      {
        harnessId: "opencode",
        modelProviderId: "anthropic",
        origin: "traycer_cloud",
        hidden: false,
      },
      {
        harnessId: "opencode",
        modelProviderId: "openrouter",
        origin: "local_native",
        hidden: true,
      },
    ],
  };
}

function makeProviderState(
  overrides: Partial<ProviderCliState>,
): ProviderCliState {
  return {
    providerId: "claude-code",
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
    availabilityPending: false,
    profiles: [],
    nativeCapabilities: {
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    ...overrides,
  };
}

describe("provider-pack-map", () => {
  it("covers every providerId in PROVIDER_ID_VALUES exhaustively and aligns HARNESS_PACK_ID", () => {
    expect(Object.keys(PROVIDER_PACK_ID).sort()).toEqual(
      [...PROVIDER_ID_VALUES].sort(),
    );
    for (const providerId of PROVIDER_ID_VALUES) {
      const expected = PROVIDER_PACK_ID[providerId];
      const harnessId = harnessIdOfProvider(providerId);
      expect(packIdForProvider(providerId)).toBe(expected);
      expect(HARNESS_PACK_ID[harnessId]).toBe(expected);
      expect(packIdForHarness(harnessId)).toBe(expected);
      if (PROVIDERS_WITHOUT_BUNDLED_BINARY.has(providerId)) {
        expect(expected).toBeNull();
        expect(packsForProvider(providerId)).toEqual([]);
        expect(
          packIdForProviderInEnvironment(providerId, "personal"),
        ).toBeNull();
        expect(packIdForProviderInEnvironment(providerId, "team")).toBeNull();
      } else {
        expect(typeof expected).toBe("string");
        expect(packsForProvider(providerId)).toContain(expected);
      }
    }
    expect(packIdForHarness("non-existent-harness")).toBeNull();
  });

  it("maps Amp to its managed pack and the remaining no-bundle providers to null", () => {
    expect([...PROVIDERS_WITHOUT_BUNDLED_BINARY_VALUES].sort()).toEqual([
      "commandcode",
      "cursor",
      "hermes",
    ]);
    expect(PROVIDERS_WITHOUT_BUNDLED_BINARY.size).toBe(3);
    for (const id of PROVIDERS_WITHOUT_BUNDLED_BINARY_VALUES) {
      expect(PROVIDER_PACK_ID[id]).toBeNull();
    }
    expect(PROVIDER_PACK_ID.amp).toBe("amp");
    expect(packsForProvider("amp")).toEqual(["amp"]);
  });

  it("maps shared opencode / opencode2 pack helpers, claude-code -> claude, and antigravity personal vs team packs", () => {
    const expectedOpenCodeProviders = [
      "opencode",
      "traycer",
      "openrouter",
      "huggingface",
    ];
    for (const packId of ["opencode", "opencode2"] as const) {
      expect(providerIdsForPack(packId)).toEqual(expectedOpenCodeProviders);
      expect(harnessIdsForPack(packId)).toEqual(expectedOpenCodeProviders);
      expect(PACK_HARNESS_IDS[packId]).toEqual(expectedOpenCodeProviders);
    }
    expect(providerIdsForPack("unknown-pack")).toEqual([]);
    expect(harnessIdsForPack("unknown-pack")).toEqual([]);

    expect(PROVIDER_PACK_ID["claude-code"]).toBe("claude");
    expect(HARNESS_PACK_ID.claude).toBe("claude");
    expect(packIdForHarness("claude")).toBe("claude");
    expect(providerIdsForPack("claude")).toEqual(["claude-code"]);
    expect(harnessIdsForPack("claude")).toEqual(["claude"]);

    expect(PROVIDER_PACK_ID.antigravity).toBe("antigravity-cli");
    expect(packIdForProviderInEnvironment("antigravity", "personal")).toBe(
      "antigravity-cli",
    );
    expect(packIdForProviderInEnvironment("antigravity", "team")).toBe(
      "antigravity",
    );
    expect(packsForProvider("antigravity")).toEqual([
      "antigravity",
      "antigravity-cli",
    ]);
    expect(harnessIdsForPack("antigravity")).toEqual(["antigravity"]);
    expect(harnessIdsForPack("antigravity-cli")).toEqual(["antigravity"]);
  });
});

describe("host.effectiveSettings.read", () => {
  it("is registered at 1.2 with unsupported degrade and stays off RELEASED_FLOOR_METHOD_NAMES", () => {
    const method = "host.effectiveSettings.read";
    expect(() =>
      validateVersionedRpcRegistry({
        [method]: hostRpcRegistry[method],
      }),
    ).not.toThrow();
    expect(RELEASED_FLOOR_METHOD_NAMES).toEqual(["host.status"]);
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);

    const entry = hostRpcRegistry[method];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(2);
    expect(entry[1].versions[0].contract).toBe(hostEffectiveSettingsReadV10);
    expect(entry[1].versions[0].upgradeFromPreviousVersion).toBeNull();
  });

  it("parses snapshot bindings and hashes declarative settings with normalized array ordering and telemetry exclusion", () => {
    expect(hostEffectiveSettingsReadV10.requestSchema.parse({})).toEqual({});

    const baseDeclarative = makeDeclarativeFixture();
    const reorderedDeclarative: HostEffectiveDeclarativeSettings = {
      ...baseDeclarative,
      providerAccounts: [...(baseDeclarative.providerAccounts ?? [])].reverse(),
      cliSelections: {
        claude: {
          ...baseDeclarative.cliSelections.claude,
          customPaths: [
            ...(baseDeclarative.cliSelections.claude.customPaths ?? []),
          ].reverse(),
        },
      },
      mcpServers: [...baseDeclarative.mcpServers].reverse(),
      skills: [...baseDeclarative.skills].reverse(),
      modelProviders: [...baseDeclarative.modelProviders].reverse(),
    };

    const baseHash = computeEffectiveSettingsSnapshotHash(baseDeclarative);
    const reorderedHash =
      computeEffectiveSettingsSnapshotHash(reorderedDeclarative);
    expect(baseHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(reorderedHash).toBe(baseHash);

    const parsedSnapshot = hostEffectiveSettingsSnapshotSchemaV10.parse({
      hostId: "host-1",
      hostOs: "linux",
      bindingKind: "team",
      environmentId: "env-team-1",
      teamId: "team-1",
      sharingGeneration: 4,
      environmentRevision: "rev-10",
      overrideRevision: "ovr-3",
      snapshotHash: baseHash,
      declarative: baseDeclarative,
      telemetry: {
        detectedVersions: { claude: "2.1.0" },
        detectedPathVersions: { "/usr/local/bin/claude": "2.1.0" },
        accountLabels: { claude: "a@example.com" },
        probedAt: 1_700_000_000_000,
        probeTimestamps: { claude: 1_700_000_000_000 },
      },
    });
    expect(parsedSnapshot.snapshotHash).toBe(baseHash);

    const entry = hostRpcRegistry["host.effectiveSettings.read"];
    const current = {
      ...parsedSnapshot,
      telemetry: {
        ...parsedSnapshot.telemetry,
        nativeMcpServers: { claude: { docs: false } },
        unmanagedHarnessIds: ["claude"],
      },
    };
    expect(entry[1].versions[1].contract.responseSchema.parse(current)).toEqual(
      current,
    );
    const witnessed = {
      ...current,
      telemetry: { ...current.telemetry, openCodeKeyWitness: "a".repeat(64) },
    };
    expect(
      entry[1].versions[2].contract.responseSchema.parse(witnessed),
    ).toEqual(witnessed);
    expect(
      entry[1].versions[1].contract.responseSchema.parse(witnessed),
    ).toEqual(current);
    const legacy = hostEffectiveSettingsReadV10.responseSchema.parse(current);
    expect(legacy).toEqual(parsedSnapshot);
    expect(
      upgradeResponseToVersion(
        entry,
        { major: 1, minor: 0 },
        { major: 1, minor: 1 },
        legacy,
      ),
    ).toEqual(parsedSnapshot);

    const mutDeclarativeHash = computeEffectiveSettingsSnapshotHash({
      ...baseDeclarative,
      variables: { FOO: "baz" },
    });
    expect(mutDeclarativeHash).not.toBe(baseHash);

    expect(
      hostEffectiveSettingsSnapshotSchemaV10.safeParse({
        ...parsedSnapshot,
        snapshotHash: "bad-hash",
      }).success,
    ).toBe(false);

    // Normalizes omitted mcpServerId and explicit mcpServerId: null identically
    const withNullMcpId = computeEffectiveSettingsSnapshotHash({
      ...baseDeclarative,
      mcpServers: [
        {
          scope: "environment",
          name: "custom-http",
          mcpServerId: null,
          transport: "http",
          url: "https://mcp.example",
          enabledByHarness: { claude: true },
        },
      ],
    });
    const withOmittedMcpId = computeEffectiveSettingsSnapshotHash({
      ...baseDeclarative,
      mcpServers: [
        {
          scope: "environment",
          name: "custom-http",
          transport: "http",
          url: "https://mcp.example",
          enabledByHarness: { claude: true },
        },
      ],
    });
    expect(withOmittedMcpId).toBe(withNullMcpId);
  });

  it("hashes declarative settings deterministically under reversed arrays, accented names, mixed case, equal keys, ordered args, and hostile localeCompare", () => {
    const forwardDeclarative: HostEffectiveDeclarativeSettings = {
      ...makeDeclarativeFixture(),
      providerAccounts: [
        {
          harnessId: "claude",
          label: "z@example.com",
          profileId: "prof-1",
          shared: false,
        },
        {
          harnessId: "claude",
          label: "z@example.com",
          profileId: "prof-1",
          shared: true,
        },
        {
          harnessId: "claude",
          label: "ä@example.com",
          profileId: null,
          shared: false,
        },
        {
          harnessId: "claude",
          label: "Alpha@example.com",
          profileId: "prof-2",
        },
        {
          harnessId: "claude",
          label: "alpha@example.com",
          profileId: "prof-2",
        },
      ],
      mcpServers: [
        {
          scope: "environment",
          name: "z-server",
          mcpServerId: "mcp-1",
          transport: "http",
          url: "https://z.example",
          enabledByHarness: { claude: true },
        },
        {
          scope: "environment",
          name: "ä-server",
          mcpServerId: "mcp-2",
          transport: "stdio",
          command: "npx",
          args: ["--alpha", "--beta"],
          enabledByHarness: { claude: true },
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "dup-mcp",
          transport: "http",
          url: "http://127.0.0.1:4100",
          enabled: false,
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "dup-mcp",
          transport: "http",
          url: "http://127.0.0.1:4200",
          enabled: true,
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "MixedCase",
          transport: "stdio",
          command: "node",
          args: ["a.js", "b.js"],
          enabled: true,
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "mixedCase",
          transport: "stdio",
          command: "node",
          args: ["a.js", "b.js"],
          enabled: true,
        },
      ],
      skills: [
        {
          scope: "environment",
          skillKey: "z-skill",
          name: "Zeta",
          enabledByHarness: { claude: true },
        },
        {
          scope: "environment",
          skillKey: "ä-skill",
          name: "Älpha",
          enabledByHarness: { claude: true },
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "dup-skill",
          enabled: false,
          origin: "added",
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "dup-skill",
          enabled: true,
          origin: "folder",
        },
      ],
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "z-provider",
          origin: "traycer_cloud",
          hidden: false,
        },
        {
          harnessId: "opencode",
          modelProviderId: "ä-provider",
          origin: "traycer_cloud",
          hidden: false,
        },
        {
          harnessId: "opencode",
          modelProviderId: "dup-provider",
          origin: "local_native",
          hidden: false,
          sourceKind: "api_key",
        },
        {
          harnessId: "opencode",
          modelProviderId: "dup-provider",
          origin: "local_native",
          hidden: true,
          sourceKind: "env",
        },
      ],
      shell: { path: "/bin/zsh", args: ["-l", "-i"] },
    };

    const reversedDeclarative: HostEffectiveDeclarativeSettings = {
      ...forwardDeclarative,
      providerAccounts: [
        ...(forwardDeclarative.providerAccounts ?? []),
      ].reverse(),
      mcpServers: [...forwardDeclarative.mcpServers].reverse(),
      skills: [...forwardDeclarative.skills].reverse(),
      modelProviders: [...forwardDeclarative.modelProviders].reverse(),
    };

    const baselineHash =
      computeEffectiveSettingsSnapshotHash(forwardDeclarative);

    const localeSpy = vi
      .spyOn(String.prototype, "localeCompare")
      .mockImplementation(function hostileLocaleCompare(
        this: string,
        that: string,
      ): number {
        throw new Error(`Unexpected localeCompare(${this}, ${that})`);
      });
    try {
      expect(computeEffectiveSettingsSnapshotHash(forwardDeclarative)).toBe(
        baselineHash,
      );
      expect(computeEffectiveSettingsSnapshotHash(reversedDeclarative)).toBe(
        baselineHash,
      );
    } finally {
      localeSpy.mockRestore();
    }

    // Ordered args in shell and stdio MCP servers remain order-sensitive
    const reorderedShellArgsHash = computeEffectiveSettingsSnapshotHash({
      ...forwardDeclarative,
      shell: { path: "/bin/zsh", args: ["-i", "-l"] },
    });
    expect(reorderedShellArgsHash).not.toBe(baselineHash);

    const reorderedMcpArgsHash = computeEffectiveSettingsSnapshotHash({
      ...forwardDeclarative,
      mcpServers: forwardDeclarative.mcpServers.map((entry) =>
        entry.scope === "environment" && entry.name === "ä-server"
          ? { ...entry, args: ["--beta", "--alpha"] }
          : entry,
      ),
    });
    expect(reorderedMcpArgsHash).not.toBe(baselineHash);
  });
});

describe("environment.move.execute@1.1 and legacy move RPCs", () => {
  it("registers environment.move.execute@1.1 off the released floor and keeps legacy move RPCs registered", () => {
    const method = "environment.move.execute";
    expect(() =>
      validateVersionedRpcRegistry({
        [method]: hostRpcRegistry[method],
      }),
    ).not.toThrow();
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
    const entry = hostRpcRegistry[method];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(1);
    expect(entry[1].versions[0].contract).toBe(environmentMoveExecuteV10);
    expect(entry[1].versions[1].contract.schemaVersion).toEqual({
      major: 1,
      minor: 1,
    });

    expect(MOVE_PLAN_STALE_ERROR_CODE).toBe("E_MOVE_PLAN_STALE");
    expect(isRpcErrorCode(MOVE_PLAN_STALE_ERROR_CODE)).toBe(true);

    // Legacy move RPCs remain registered at their expected versions
    expect(hostRpcRegistry["environment.move.plan"][1].latestMinor).toBe(2);
    expect(hostRpcRegistry["environment.move.plan"][2].latestMinor).toBe(0);
    expect(hostRpcRegistry["environment.move.accept"][1].latestMinor).toBe(0);
    expect(hostRpcRegistry["environment.move.stage"][1].latestMinor).toBe(0);
    expect(hostRpcRegistry["environment.move.start"][1].latestMinor).toBe(0);
    expect(hostRpcRegistry["environment.move.stopPreview"][1].latestMinor).toBe(
      3,
    );
    expect(hostRpcRegistry["environment.move.stop"][1].latestMinor).toBe(3);
  });

  it("strips any client-supplied operations key on request parse and parses profileMode, profileSignIns, and sign-ins-stale", () => {
    const request = {
      planId: "plan-1",
      planHash: SHA256_A,
      acceptanceId: "acc-1",
      direction: "personal_to_local",
      targetEnvironmentId: null,
      targetTeamId: null,
      expectedSourceSnapshotHash: SHA256_B,
      expectedSharingGeneration: 2,
      profileMode: "keep-personal",
      profileSignIns: [
        {
          providerId: "claude-code",
          profileId: "prof-1",
          signIn: { kind: "signed-in", admissionId: "adm-1" },
        },
        {
          providerId: "codex",
          profileId: "prof-2",
          signIn: { kind: "untouched" },
        },
      ],
      keepComputerKeys: true,
      delegatedPersonalCredential: null,
      operations: [{ op: "bind_host_to_environment" }],
    };
    const parsedRequest =
      environmentMoveExecuteV10.requestSchema.parse(request);
    const parsedV11Request =
      hostRpcRegistry[
        "environment.move.execute"
      ][1].versions[1].contract.requestSchema.parse(request);

    expect(parsedV11Request).toEqual(parsedRequest);
    const sibling = {
      ...parsedRequest,
      direction: "personal_to_personal",
      targetTeamId: null,
      targetEnvironmentId: "env-sibling",
    };
    const current =
      hostRpcRegistry["environment.move.execute"][1].versions[1].contract
        .requestSchema;
    expect(
      environmentMoveExecuteV10.requestSchema.safeParse(sibling).success,
    ).toBe(false);
    expect(current.parse(sibling)).toEqual(sibling);
    expect(current.parse({ ...sibling, activeTurns: 0 })).toHaveProperty(
      "activeTurns",
      0,
    );
    expect(current.safeParse({ ...sibling, activeTurns: -1 }).success).toBe(
      false,
    );
    expect(
      environmentMoveExecuteV10.requestSchema.parse({
        ...request,
        activeTurns: 2,
      }),
    ).not.toHaveProperty("activeTurns");
    expect(
      current.safeParse({ ...sibling, targetEnvironmentId: null }).success,
    ).toBe(false);
    expect("operations" in parsedRequest).toBe(false);
    expect(parsedRequest.profileMode).toBe("keep-personal");
    expect(parsedRequest.profileSignIns).toHaveLength(2);

    const signOutRequest = environmentMoveExecuteV10.requestSchema.parse({
      planId: "plan-2",
      planHash: SHA256_A,
      acceptanceId: "acc-2",
      direction: "team_to_personal",
      targetEnvironmentId: "env-personal",
      targetTeamId: null,
      expectedSourceSnapshotHash: null,
      expectedSharingGeneration: 1,
      profileMode: "sign-out",
    });
    expect(signOutRequest.profileMode).toBe("sign-out");

    // Rejects non-64-hex planHash and expectedSourceSnapshotHash
    expect(
      environmentMoveExecuteV10.requestSchema.safeParse({
        planId: "plan-bad-1",
        planHash: "not-a-64-hex-sha256",
        acceptanceId: "acc-1",
        direction: "personal_to_local",
        targetEnvironmentId: null,
        targetTeamId: null,
        expectedSourceSnapshotHash: null,
        expectedSharingGeneration: 1,
      }).success,
    ).toBe(false);
    expect(
      environmentMoveExecuteV10.requestSchema.safeParse({
        planId: "plan-bad-2",
        planHash: SHA256_A,
        acceptanceId: "acc-1",
        direction: "personal_to_local",
        targetEnvironmentId: null,
        targetTeamId: null,
        expectedSourceSnapshotHash: "ABCD",
        expectedSharingGeneration: 1,
      }).success,
    ).toBe(false);

    const staleSignInResponse = environmentMoveExecuteV10.responseSchema.parse({
      outcome: "sign-ins-stale",
      reason: "admission expired",
      newEnvironmentId: "env-personal",
      staleSignIns: [
        {
          providerId: "claude-code",
          profileId: "prof-1",
          admissionId: "adm-1",
        },
      ],
      profileResults: null,
    });
    expect(staleSignInResponse.outcome).toBe("sign-ins-stale");
    expect(staleSignInResponse.staleSignIns).toHaveLength(1);

    for (const outcome of ["completed", "plan_stale", "conflict"] as const) {
      expect(
        environmentMoveExecuteV10.responseSchema.parse({
          outcome,
          newEnvironmentId: outcome === "completed" ? "env-1" : null,
          newSharingGeneration: 3,
          profileResults: [
            {
              providerId: "claude-code",
              profileId: "prof-1",
              signIn: "installed",
            },
          ],
        }).outcome,
      ).toBe(outcome);
    }
  });
});

describe("providers.list@10.21 provenance", () => {
  it("parses scalar and per-option provenance on @10.21 while preserving enabled, autoJudge, and hiddenModelProviders types", () => {
    const line = hostRpcRegistry["providers.list"][10];
    expect(line.latestMinor).toBe(26);
    expect(line.versions[21].contract).toBe(providersListV1021);
    expect(line.versions[21].upgradeFromPreviousVersion?.from).toEqual({
      major: 10,
      minor: 20,
    });

    const scalarRow = makeProviderState({
      enabled: false,
      autoJudge: "provider",
      hiddenModelProviders: ["openrouter"],
      provenance: {
        enabled: "environment",
        selected: "host_override",
        autoJudge: "environment",
        options: "environment",
        envOverrides: { FOO: "environment" },
        hiddenModelProviders: { openrouter: "local" },
      },
    });
    const perOptionRow = makeProviderState({
      provenance: {
        options: {
          nativeSubagents: "host_override",
          nativeMemory: "environment",
          claudeArtifacts: "local",
          claudeAgentLaunchNativeMemory: "default",
          claudeAgentLaunchLeanSkills: "default",
          claudeSessionNameTemplate: "environment",
          catalogProbeTimeoutSeconds: "host_override",
        },
      },
    });

    const parsed = providersListV1021.responseSchema.parse({
      providers: [scalarRow, perOptionRow],
      native: null,
    });
    expect(parsed.providers[0].enabled).toBe(false);
    expect(parsed.providers[0].autoJudge).toBe("provider");
    expect(parsed.providers[0].hiddenModelProviders).toEqual(["openrouter"]);
    expect(parsed.providers[0].provenance).toEqual(scalarRow.provenance);
    expect(parsed.providers[1].provenance).toEqual(perOptionRow.provenance);
  });

  it("strips provenance on @10.20, downgradeProviderCliStateToV10, and downgradeResponseAcrossMajors without dropping rows", () => {
    const rowWithProvenance = makeProviderState({
      autoJudge: "provider",
      hiddenModelProviders: ["openrouter"],
      provenance: {
        enabled: "environment",
        selected: "local",
        autoJudge: "host_override",
        options: { nativeSubagents: "environment" },
        envOverrides: { KEY_A: "local" },
        hiddenModelProviders: { openrouter: "environment" },
      },
    });
    const payload = providersListResponseSchema.parse({
      providers: [rowWithProvenance],
      native: null,
    });

    expect(
      providersListV1021.responseSchema.parse(payload).providers[0].provenance,
    ).toEqual(rowWithProvenance.provenance);
    const parsedV1020 = providersListV1020.responseSchema.parse(payload);
    expect(parsedV1020.providers).toHaveLength(1);
    expect("provenance" in parsedV1020.providers[0]).toBe(false);
    expect(
      "provenance" in
        providersListResponseSchemaV1020Preimage.parse(payload).providers[0],
    ).toBe(false);

    const downgradedV10Row = downgradeProviderCliStateToV10(
      payload.providers[0],
    );
    expect(downgradedV10Row).not.toBeNull();
    if (downgradedV10Row !== null) {
      expect("provenance" in downgradedV10Row).toBe(false);
      expect(
        providerCliStateSchemaV10.safeParse(downgradedV10Row).success,
      ).toBe(true);
    }

    const downgradedMajor1 = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.list"],
      10,
      1,
      payload,
    );
    expect(downgradedMajor1.ok).toBe(true);
    if (downgradedMajor1.ok) {
      expect(downgradedMajor1.value.providers).toHaveLength(1);
      expect("provenance" in downgradedMajor1.value.providers[0]).toBe(false);
    }

    const downgradedMajor9 = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.list"],
      10,
      9,
      payload,
    );
    expect(downgradedMajor9.ok).toBe(true);
    if (downgradedMajor9.ok) {
      expect(downgradedMajor9.value.providers).toHaveLength(1);
      expect("provenance" in downgradedMajor9.value.providers[0]).toBe(false);
    }
  });
});

it("preserves the 10.24 selectors and responses across the arrival bridge", () => {
  const line = hostRpcRegistry["providers.list"][10];
  const { contract, upgradeFromPreviousVersion: bridge } = line.versions[25];
  expect(contract.requestSchema).toBe(providersListV1024.requestSchema);
  const request = providersListV1024.requestSchema.parse({
    native: {
      kind: "mcp",
      providerId: "antigravity",
      scope: "global",
      workspaceRoot: null,
      account: null,
    },
  });
  expect(bridge.upgradeRequest(request)).toEqual(request);
  const response = providersListV1024.responseSchema.parse({
    providers: [],
    native: null,
  });
  const upgraded = bridge.upgradeResponse(response);
  expect(upgraded).toEqual(response);
  expect(contract.responseSchema.parse(upgraded)).toEqual(response);
});

it("adds only the optional discovery ID to the frozen MCP server rows", () => {
  const options = { io: "input", unrepresentable: "any" } as const;
  // 10.24 added a selector and retained the exact 10.23 response.
  expect(
    toCanonicalJsonSchema(providersListV1024.responseSchema, options),
  ).toEqual(toCanonicalJsonSchema(providersListV1023.responseSchema, options));
  const expected = toCanonicalJsonSchema(providersListV1024.responseSchema, {
    ...options,
    override: ({ zodSchema, jsonSchema }) => {
      if (zodSchema._zod !== providerMcpServerSchema._zod) return;
      jsonSchema.properties = {
        ...jsonSchema.properties,
        discoveryId: { anyOf: [{ type: "string" }, { type: "null" }] },
      };
    },
  });
  expect(
    toCanonicalJsonSchema(providersListV1025.responseSchema, options),
  ).toEqual(expected);
});

describe("providers.list@10.24 waiting profile request", () => {
  it("accepts a nonempty waitingProfileId beside onlyProvider from 10.24", () => {
    const line = hostRpcRegistry["providers.list"][10];
    expect(line.latestMinor).toBe(26);
    expect(line.versions[23].contract).toBe(providersListV1023);
    expect(line.versions[24].contract).toBe(providersListV1024);
    expect(providersListV1024.requestSchema).toBe(
      providersListRequestSchemaV1024,
    );

    const request = {
      native: null,
      onlyProvider: "codex",
      waitingProfileId: "profile-1",
    };
    expect(providersListRequestSchemaV1024.parse(request)).toEqual(request);
    expect(
      providersListRequestSchemaV1024.safeParse({
        ...request,
        waitingProfileId: "",
      }).success,
    ).toBe(false);

    expect(providersListRequestSchemaV1023.parse(request)).toEqual({
      native: null,
      onlyProvider: "codex",
    });
    expect(providersListRequestSchemaV1024.parse({ native: null })).toEqual({
      native: null,
    });
  });
});

describe("providers.listModelProviders@1.1", () => {
  it("registers @1.1 off the released floor, parses origin on @1.1, strips on @1.0, and upgrades 1.0 -> 1.1", () => {
    const method = "providers.listModelProviders";
    expect(() =>
      validateVersionedRpcRegistry({
        [method]: hostRpcRegistry[method],
      }),
    ).not.toThrow();
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
    const entry = hostRpcRegistry[method];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(1);
    expect(entry[1].versions[0].contract).toBe(providersListModelProvidersV10);
    expect(entry[1].versions[1].contract).toBe(providersListModelProvidersV11);

    expect(modelProviderOriginSchema.parse("traycer_cloud")).toBe(
      "traycer_cloud",
    );
    expect(modelProviderOriginSchema.parse("local_native")).toBe(
      "local_native",
    );

    const v11Payload = {
      result: {
        ok: true as const,
        providers: [
          {
            id: "anthropic",
            name: "Anthropic",
            source: "api" as const,
            hasStoredCredential: true,
            canDisconnect: true,
            connected: true,
            methods: [],
            configDeclaredCustom: false,
            custom: null,
            origin: "traycer_cloud" as const,
          },
          {
            id: "ollama",
            name: "Ollama",
            source: "config" as const,
            hasStoredCredential: false,
            canDisconnect: false,
            connected: true,
            methods: [],
            configDeclaredCustom: false,
            custom: null,
            origin: "local_native" as const,
          },
        ],
      },
    };

    const parsedV11 =
      providersListModelProvidersV11.responseSchema.parse(v11Payload);
    expect(parsedV11.result.ok).toBe(true);
    if (parsedV11.result.ok) {
      expect(parsedV11.result.providers[0].origin).toBe("traycer_cloud");
      expect(parsedV11.result.providers[1].origin).toBe("local_native");
    }

    expect(
      modelProviderEntrySchema.safeParse({
        ...v11Payload.result.providers[0],
        origin: "unknown_origin",
      }).success,
    ).toBe(false);

    const parsedV10 =
      providersListModelProvidersV10.responseSchema.parse(v11Payload);
    expect(parsedV10.result.ok).toBe(true);
    if (parsedV10.result.ok) {
      expect("origin" in parsedV10.result.providers[0]).toBe(false);
      expect(
        "origin" in
          modelProviderEntrySchemaV10.parse(v11Payload.result.providers[0]),
      ).toBe(false);
    }

    const upgraded = upgradeResponseToVersion(
      entry,
      { major: 1, minor: 0 },
      { major: 1, minor: 1 },
      parsedV10,
    );
    expect(upgraded).toEqual(parsedV10);
    expect(
      providersListModelProvidersV11.responseSchema.parse(upgraded),
    ).toEqual(parsedV10);
  });
});

describe("environment.host.list@1.3", () => {
  const INVENTORY_FIELDS = [
    "appVersion",
    "desiredVersion",
    "updatePolicy",
    "updatesExternallyManaged",
    "sandboxState",
    "overrideCount",
    "latestAvailableVersion",
  ] as const;

  const baseHostV12 = {
    hostId: "host-1",
    hostLabel: "studio",
    hostPlatform: "darwin-arm64",
    enrolledByUserId: "user-1",
    kind: "personal" as const,
    boundAt: 1_700_000_000_000,
    reachable: true,
    lastReportedAt: 1_700_000_000_100,
    applied: [],
    hasLocalRow: false,
  };

  it("registers @1.3 off the released floor, parses all 7 optional inventory fields, and strips them on @1.2", () => {
    const method = "environment.host.list";
    expect(() =>
      validateVersionedRpcRegistry({
        [method]: hostRpcRegistry[method],
      }),
    ).not.toThrow();
    expect(RELEASED_FLOOR_METHOD_NAMES).not.toContain(method);
    const entry = hostRpcRegistry[method];
    expect(entry.degrade).toEqual({ kind: "unsupported" });
    expect(entry[1].latestMinor).toBe(3);
    expect(entry[1].versions[2].contract).toBe(environmentHostListV12);
    expect(entry[1].versions[3].contract).toBe(environmentHostListV13);
    expect(entry[1].versions[3].upgradeFromPreviousVersion).toBe(
      environmentHostListUpgradeV12ToV13,
    );

    const v13Payload = {
      hosts: [
        {
          ...baseHostV12,
          appVersion: "1.6.0",
          desiredVersion: "1.6.1",
          updatePolicy: "auto" as const,
          updatesExternallyManaged: false,
          sandboxState: "running",
          overrideCount: 3,
          latestAvailableVersion: "1.6.2",
        },
      ],
    };

    const parsedV13 = environmentHostListV13.responseSchema.parse(v13Payload);
    expect(parsedV13).toEqual(v13Payload);

    const parsedV12 = environmentHostListV12.responseSchema.parse(v13Payload);
    for (const field of INVENTORY_FIELDS) {
      expect(Object.hasOwn(parsedV12.hosts[0], field)).toBe(false);
    }

    for (const badHost of [
      { ...v13Payload.hosts[0], updatePolicy: "nightly" },
      { ...v13Payload.hosts[0], overrideCount: -1 },
    ]) {
      expect(
        environmentHostListV13.responseSchema.safeParse({ hosts: [badHost] })
          .success,
      ).toBe(false);
    }
  });

  it("upgrades @1.2 responses via environmentHostListUpgradeV12ToV13 without inventing inventory fields", () => {
    const v12Response = environmentHostListV12.responseSchema.parse({
      hosts: [baseHostV12],
    });
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["environment.host.list"],
      { major: 1, minor: 2 },
      { major: 1, minor: 3 },
      v12Response,
    );
    expect(upgraded).toEqual(v12Response);
    for (const field of INVENTORY_FIELDS) {
      expect(Object.hasOwn(upgraded.hosts[0], field)).toBe(false);
    }
    expect(
      upgradeRequestToVersion(
        hostRpcRegistry["environment.host.list"],
        { major: 1, minor: 2 },
        { major: 1, minor: 3 },
        { environmentId: "env-1" },
      ),
    ).toEqual({ environmentId: "env-1" });
  });
});

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import {
  canonicalJsonSha256,
  canonicalJsonStringify,
  sha256Utf8Hex,
} from "@traycer/protocol/environment/canonical-sha256";
import {
  computeMovePlan,
  computeMovePlanHash,
  keepMoveRowOperation,
  isLaunchSensitiveEnvName,
  MOVE_DIRECTIONS,
  moveOperationSchema,
  movePlanSchema,
  type MoveCloudEnvironmentSnapshot,
  type MovePlan,
  type MoveDirection,
  type MovePlanContext,
  type MoveSkills,
  type MoveStoredTeamSource,
} from "@traycer/protocol/environment/move-plan";
import {
  computeEffectiveSettingsSnapshotHash,
  hostEffectiveDeclarativeSettingsSchema,
  type HostEffectiveDeclarativeSettings,
  type HostEffectiveSettingsSnapshot,
  type HostEffectiveTelemetry,
} from "@traycer/protocol/host/environment/effective-settings-contracts";
import { AMBIENT_AUTH_PROVIDER_IDS } from "@traycer/protocol/host/provider-ids";

function makeDeclarative(
  overrides: Partial<HostEffectiveDeclarativeSettings>,
): HostEffectiveDeclarativeSettings {
  return {
    providerAccounts: [],
    providerEnabled: {},
    cliSelections: {},
    providerOptions: {},
    autoJudge: {},
    variables: {},
    providerEnvOverrides: {},
    shell: null,
    mcpServers: [],
    skills: [],
    modelProviders: [],
    ...overrides,
  };
}

function makeTelemetry(
  overrides: Partial<HostEffectiveTelemetry>,
): HostEffectiveTelemetry {
  return {
    detectedVersions: {},
    detectedPathVersions: {},
    accountLabels: {},
    probedAt: null,
    probeTimestamps: {},
    ...overrides,
  };
}

function makeHostSnapshot(
  declarativeOverrides: Partial<HostEffectiveDeclarativeSettings>,
  telemetryOverrides: Partial<HostEffectiveTelemetry>,
  meta: {
    readonly hostId: string;
    readonly hostOs: HostEffectiveSettingsSnapshot["hostOs"];
    readonly bindingKind: HostEffectiveSettingsSnapshot["bindingKind"];
    readonly environmentId: string | null;
    readonly teamId: string | null;
    readonly sharingGeneration: number;
  },
): HostEffectiveSettingsSnapshot {
  const declarative = makeDeclarative(declarativeOverrides);
  return {
    hostId: meta.hostId,
    hostOs: meta.hostOs,
    bindingKind: meta.bindingKind,
    environmentId: meta.environmentId,
    teamId: meta.teamId,
    sharingGeneration: meta.sharingGeneration,
    environmentRevision: meta.environmentId !== null ? "env-rev-1" : null,
    overrideRevision: meta.environmentId !== null ? "ovr-rev-1" : null,
    snapshotHash: computeEffectiveSettingsSnapshotHash(declarative),
    declarative,
    telemetry: makeTelemetry(telemetryOverrides),
  };
}

function makeCloudSnapshot(
  overrides: Partial<MoveCloudEnvironmentSnapshot>,
): MoveCloudEnvironmentSnapshot {
  return {
    kind: "personal",
    environmentId: "env-personal",
    label: "Personal",
    teamId: null,
    revision: "rev-1",
    hostCount: 0,
    items: [],
    ...overrides,
  };
}

function makeContext(overrides: Partial<MovePlanContext>): MovePlanContext {
  return {
    direction: "local_to_personal",
    hostId: "host-1",
    hostName: "Workstation",
    sourceHostOs: "linux",
    sourceEnvironmentId: null,
    sourceEnvironmentLabel: null,
    sourceTeamId: null,
    skills: { before: [], after: [] },
    ...overrides,
  };
}

function parsePlan(plan: MovePlan): MovePlan {
  return movePlanSchema.parse(plan);
}

describe("canonical-sha256 & browser safety", () => {
  it("matches node:crypto sha256 across empty, ASCII, padding-boundary, and multi-byte UTF-8 inputs", () => {
    const inputs = [
      "",
      "abc",
      "a".repeat(55),
      "a".repeat(56),
      "a".repeat(64),
      "a".repeat(120),
      "café ☕ 🚀 日本語 — surrogate pairs: 𐍈 𝄞",
    ];
    for (const input of inputs) {
      const expected = createHash("sha256").update(input, "utf8").digest("hex");
      expect(sha256Utf8Hex(input)).toBe(expected);
    }
    expect(sha256Utf8Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("canonicalizes nested JSON keys deterministically and matches node:crypto sha256", () => {
    const objA = {
      z: 1,
      a: {
        d: "café ☕",
        b: [3, undefined, { y: true, x: -0 }],
        omitted: undefined,
      },
      m: null,
    };
    const objB = {
      m: null,
      a: {
        omitted: undefined,
        b: [3, undefined, { x: 0, y: true }],
        d: "café ☕",
      },
      z: 1,
    };

    const canonicalA = canonicalJsonStringify(objA);
    const canonicalB = canonicalJsonStringify(objB);
    expect(canonicalA).toBe(canonicalB);
    expect(canonicalA).toBe(
      '{"a":{"b":[3,null,{"x":0,"y":true}],"d":"café ☕"},"m":null,"z":1}',
    );

    const expectedDigest = createHash("sha256")
      .update(canonicalA, "utf8")
      .digest("hex");
    expect(canonicalJsonSha256(objA)).toBe(expectedDigest);
    expect(canonicalJsonSha256(objB)).toBe(expectedDigest);
    expect(() => canonicalJsonStringify(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJsonStringify(Number.POSITIVE_INFINITY)).toThrow(
      TypeError,
    );
  });

  it("rejects Node built-ins and require calls in browser-shared environment modules", () => {
    const moduleUrls = [
      new URL("../canonical-sha256.ts", import.meta.url),
      new URL("../move-plan.ts", import.meta.url),
      new URL(
        "../../host/environment/effective-settings-contracts.ts",
        import.meta.url,
      ),
    ];

    const collectModuleSpecifiers = (
      fileName: string,
      source: string,
    ): string[] => {
      const sourceFile = ts.createSourceFile(
        fileName,
        source,
        ts.ScriptTarget.Latest,
        true,
      );
      const specifiers: string[] = [];
      const visit = (node: ts.Node): void => {
        if (
          ts.isImportDeclaration(node) &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specifiers.push(node.moduleSpecifier.text);
        } else if (
          ts.isExportDeclaration(node) &&
          node.moduleSpecifier !== undefined &&
          ts.isStringLiteral(node.moduleSpecifier)
        ) {
          specifiers.push(node.moduleSpecifier.text);
        } else if (ts.isCallExpression(node)) {
          const firstArg = node.arguments[0];
          if (
            node.expression.kind === ts.SyntaxKind.ImportKeyword &&
            firstArg !== undefined &&
            ts.isStringLiteralLike(firstArg)
          ) {
            specifiers.push(firstArg.text);
          } else if (
            ts.isIdentifier(node.expression) &&
            node.expression.text === "require"
          ) {
            specifiers.push(
              firstArg !== undefined && ts.isStringLiteralLike(firstArg)
                ? `require:${firstArg.text}`
                : "require:<dynamic>",
            );
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(sourceFile);
      return specifiers;
    };

    for (const url of moduleUrls) {
      const source = readFileSync(url, "utf8");
      const specifiers = collectModuleSpecifiers(url.pathname, source);
      expect(
        specifiers.filter((s) => s.startsWith("node:") || isBuiltin(s)),
      ).toEqual([]);
      expect(specifiers.some((s) => s.startsWith("require:"))).toBe(false);
    }
  });
});

describe("computeMovePlan — skills", () => {
  const lost = { key: "store:lost", name: "Lost" };
  const same = { key: "builtin:same", name: "Same" };
  const gained = { key: "store:gained", name: "Gained" };

  function planFor(
    direction: MoveDirection,
    skills: MoveSkills,
    reported: HostEffectiveDeclarativeSettings["skills"],
  ): MovePlan {
    return parsePlan(
      computeMovePlan(
        makeDeclarative({ skills: reported }),
        direction.endsWith("_to_local")
          ? null
          : makeCloudSnapshot({
              kind: direction.endsWith("_to_team") ? "team" : "personal",
              label: "Destination",
            }),
        makeContext({
          direction,
          skills,
          sourceEnvironmentId: direction.startsWith("local_")
            ? null
            : "env-source",
          sourceTeamId: direction.startsWith("team_") ? "team-a" : null,
        }),
      ),
    );
  }

  it.each([
    ["local_to_personal", "replaced", "Not in Destination"],
    ["local_to_team", "replaced", "Not in Destination"],
    ["personal_to_local", "depart", null],
    ["personal_to_team", "replaced", "Not in Destination"],
    ["team_to_local", "depart", null],
    ["team_to_team", "replaced", "Not in Destination"],
    ["team_to_personal", "replaced", "Not in Destination"],
  ] as const)(
    "names on %s exactly the skill lost, as %s, and the skill gained",
    (direction, category, after) => {
      const plan = planFor(
        direction,
        { before: [lost, same], after: [same, gained] },
        [],
      );

      const row = {
        settingKind: "skill",
        harnessId: null,
        os: null,
        beforeDetail: null,
        afterDetail: null,
      };
      expect(plan.rows.filter((r) => r.settingKind === "skill")).toEqual([
        {
          ...row,
          id: `${category}:skill:store:lost`,
          category,
          key: "skill:store:lost",
          keys: ["skill:store:lost"],
          label: "Lost",
          before: "On",
          after,
        },
        {
          ...row,
          id: "gain:skill:store:gained",
          category: "gain",
          key: "skill:store:gained",
          keys: ["skill:store:gained"],
          label: "Gained",
          before: null,
          after: "On",
        },
      ]);
      expect(plan.summary.gainCount).toBe(1);
    },
  );

  it("gives the same plan for the two lists in any order", () => {
    // Two of the same name on each side, so that the key has to order them.
    const before = [
      { key: "store:b", name: "beta" },
      { key: "store:a2", name: "alpha" },
      { key: "store:a1", name: "alpha" },
    ];
    const after = [
      { key: "store:d", name: "delta" },
      { key: "store:c2", name: "gamma" },
      { key: "store:c1", name: "gamma" },
    ];

    const plan = planFor("personal_to_team", { before, after }, []);
    const reversed = planFor(
      "personal_to_team",
      { before: [...before].reverse(), after: [...after].reverse() },
      [],
    );

    expect(reversed.planHash).toBe(plan.planHash);
    expect(
      plan.rows.filter((r) => r.settingKind === "skill").map((r) => r.key),
    ).toEqual([
      "skill:store:a1",
      "skill:store:a2",
      "skill:store:b",
      "skill:store:d",
      "skill:store:c1",
      "skill:store:c2",
    ]);
  });

  it.each(MOVE_DIRECTIONS)(
    "takes no row or operation on %s from the skills the computer reports",
    (direction) => {
      const skills = { before: [], after: [] };
      const silent = planFor(direction, skills, []);
      const reporting = planFor(direction, skills, [
        {
          scope: "environment",
          skillKey: "store:reported",
          name: "reported",
          enabledByHarness: { claude: true },
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "in-a-folder",
          enabled: true,
          origin: "folder",
        },
      ]);

      expect(reporting.rows).toEqual(silent.rows);
      expect(reporting.operations).toEqual(silent.operations);
    },
  );

  it.each([
    {
      write: "skill_provider_toggle",
      accepted: "variable",
      operation: {
        op: "put_environment_item",
        environmentId: "env-personal",
        key: "claude:builtin:review",
        os: "any",
        value: { enabled: false },
        requiresExecutableWrite: false,
      },
    },
    {
      write: "host_skill",
      accepted: "host_mcp_server",
      operation: {
        op: "put_host_override",
        environmentId: "env-personal",
        hostId: "host-1",
        key: "claude:local-skill",
        value: { enabled: true, origin: "folder" },
        requiresExecutableWrite: false,
      },
    },
  ])("refuses a $write write", ({ write, accepted, operation }) => {
    expect(
      moveOperationSchema.safeParse({ ...operation, kind: accepted }).success,
    ).toBe(true);
    expect(
      moveOperationSchema.safeParse({ ...operation, kind: write }).success,
    ).toBe(false);
  });
});

describe("computeMovePlan — local_to_personal", () => {
  it("handles first move (hostCount: 0): moves local settings, projects shell to sourceHostOs, omits unset shell, keeps installed CLI paths, and keeps machine-only items", () => {
    const source = makeHostSnapshot(
      {
        providerAccounts: [
          {
            harnessId: "claude",
            label: "alice@example.com",
            profileId: "prof-1",
          },
        ],
        providerEnabled: {
          claude: true,
          codex: true,
          antigravity: true,
          opencode: true,
          traycer: false,
        },
        cliSelections: {
          claude: {
            selection: "bundled",
            path: null,
            pinnedVersion: "1.2.3",
          },
          codex: {
            selection: "custom",
            path: "/usr/local/bin/codex",
            pinnedVersion: null,
          },
          opencode: {
            selection: "path",
            path: "/usr/bin/opencode",
            pinnedVersion: null,
          },
        },
        autoJudge: {
          claude: "provider",
        },
        providerOptions: {
          claude: {
            nativeSubagents: false,
            nativeMemory: false,
            claudeArtifacts: true,
            claudeAgentLaunchNativeMemory: true,
            claudeAgentLaunchLeanSkills: true,
            claudeSessionNameTemplate: "{{epic}}",
            catalogProbeTimeoutSeconds: 45,
          },
        },
        variables: {
          FOO: "bar",
          NODE_OPTIONS: "--max-old-space-size=4096",
        },
        providerEnvOverrides: {
          claude: {
            CUSTOM_FLAG: "1",
          },
        },
        shell: {
          path: "/bin/zsh",
          args: ["-l"],
        },
        mcpServers: [
          {
            scope: "environment",
            name: "linear",
            mcpServerId: "mcp-1",
            transport: "http",
            url: "https://mcp.linear.app",
            enabledByHarness: { claude: true, codex: false, opencode: true },
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "local-fs",
            transport: "stdio",
            command: "npx",
            args: ["-y", "fs-mcp"],
            enabled: true,
          },
        ],
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "anthropic",
            origin: "traycer_cloud",
            hidden: true,
          },
          {
            harnessId: "opencode",
            modelProviderId: "ollama",
            origin: "local_native",
            hidden: false,
          },
        ],
      },
      {
        detectedPathVersions: {
          "/usr/local/bin/codex": "0.9.1",
        },
      },
      {
        hostId: "host-1",
        hostOs: "linux",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        sharingGeneration: 0,
      },
    );

    const dest = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      label: "Personal",
      hostCount: 0,
      items: [],
    });

    const plan = parsePlan(
      computeMovePlan(
        source,
        dest,
        makeContext({
          direction: "local_to_personal",
          sourceHostOs: "linux",
        }),
      ),
    );

    expect(plan.firstMoveToPersonal).toBe(true);
    expect(plan.summary.hasRemoteAccessChange).toBe(false);
    expect(plan.rows.some((r) => r.category === "remote_access")).toBe(false);

    // Accounts move
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "move",
        settingKind: "provider_account",
        key: "acct:claude",
      }),
    );
    expect(plan.operations).toContainEqual({
      op: "stage_provider_account",
      environmentId: "env-personal",
      harnessId: "claude",
      label: "alice@example.com",
      profileId: "prof-1",
    });

    // Variables move with launch-sensitive classification
    expect(isLaunchSensitiveEnvName("NODE_OPTIONS")).toBe(true);
    expect(isLaunchSensitiveEnvName("FOO")).toBe(false);
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "variable",
      key: "FOO",
      os: "any",
      value: { value: "bar" },
      requiresExecutableWrite: false,
    });
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "variable",
      key: "NODE_OPTIONS",
      os: "any",
      value: { value: "--max-old-space-size=4096" },
      requiresExecutableWrite: true,
    });

    // Shell written to os: sourceHostOs (NOT "any")
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "move",
        settingKind: "shell",
        key: "shell",
        os: "linux",
      }),
    );
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "shell",
      key: "shell",
      os: "linux",
      value: { path: "/bin/zsh", args: ["-l"] },
      requiresExecutableWrite: true,
    });

    // Installed CLI selections stay on this host; bundled pins move as pack_policy.
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        settingKind: "cli",
        key: "cli:codex",
        before: "/usr/local/bin/codex",
        after: "/usr/local/bin/codex",
        beforeDetail: "0.9.1",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        settingKind: "cli",
        key: "cli:opencode",
        before: "/usr/bin/opencode",
        after: "/usr/bin/opencode",
      }),
    );
    expect(plan.operations).toContainEqual({
      op: "put_host_override",
      environmentId: "env-personal",
      hostId: "host-1",
      kind: "cli_path",
      key: "codex",
      value: { selection: "custom", path: "/usr/local/bin/codex" },
      requiresExecutableWrite: true,
    });
    expect(plan.operations).toContainEqual({
      op: "put_host_override",
      environmentId: "env-personal",
      hostId: "host-1",
      kind: "cli_path",
      key: "opencode",
      value: { selection: "path", path: "/usr/bin/opencode" },
      requiresExecutableWrite: true,
    });
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "move",
        settingKind: "cli",
        key: "cli:claude",
        before: "Managed · 1.2.3",
        after: "Managed · 1.2.3",
      }),
    );
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "pack_policy",
      key: "claude",
      os: "any",
      value: { pinnedVersion: "1.2.3", autoDownload: true },
      requiresExecutableWrite: false,
    });
    expect(
      plan.operations.filter(
        (op) => op.op === "put_environment_item" && op.kind === "pack_policy",
      ),
    ).toHaveLength(1);

    // provider_enabled (`pon`), provider_auto_judge (`perm`), provider_options (`poptions`), provider_env (`penv`)
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "move",
        settingKind: "provider_enabled",
        key: "pon:opencode",
      }),
    );
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "provider_enabled",
      key: "opencode",
      os: "any",
      value: { enabled: true },
      requiresExecutableWrite: false,
    });
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "provider_auto_judge",
      key: "claude",
      os: "any",
      value: { autoJudge: "provider" },
      requiresExecutableWrite: false,
    });
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "provider_options",
      key: "claude",
      os: "any",
      value: {
        nativeSubagents: false,
        nativeMemory: false,
        claudeArtifacts: true,
        claudeAgentLaunchNativeMemory: true,
        claudeAgentLaunchLeanSkills: true,
        claudeSessionNameTemplate: "{{epic}}",
        catalogProbeTimeoutSeconds: 45,
      },
      requiresExecutableWrite: false,
    });
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "env_override",
      key: "claude:CUSTOM_FLAG",
      os: "any",
      value: { value: "1" },
      requiresExecutableWrite: false,
    });

    // Shared MCP (`mcp_server` + `offFor`)
    expect(
      plan.rows.filter((row) => row.settingKind === "connector"),
    ).toMatchObject([
      {
        category: "move",
        label: "linear · Off for Codex",
        before: "Off for Codex",
        after: "Off for Codex",
      },
    ]);
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "mcp_server",
      key: "linear",
      os: "any",
      value: {
        mcpServerId: "mcp-1",
        transport: "http",
        url: "https://mcp.linear.app",
        toolToggles: {},
        offFor: ["codex"],
      },
      requiresExecutableWrite: true,
    });

    // traycer_cloud model provider moves + hidden config
    expect(plan.operations).toContainEqual({
      op: "stage_model_provider_key",
      environmentId: "env-personal",
      harnessId: "opencode",
      modelProviderId: "anthropic",
    });
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "model_provider_config",
      key: "opencode:anthropic",
      os: "any",
      value: { hidden: true },
      requiresExecutableWrite: false,
    });

    // Machine-only xconn / xmprov stay
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        settingKind: "machine_connector",
        key: "xconn:claude::local-fs",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        settingKind: "machine_model_provider",
        key: "xmprov:opencode::ollama",
      }),
    );
    expect(plan.operations).toContainEqual({
      op: "put_host_override",
      environmentId: "env-personal",
      hostId: "host-1",
      kind: "host_mcp_server",
      key: "claude:local-fs",
      value: {
        transport: "stdio",
        command: "npx",
        args: ["-y", "fs-mcp"],
        enabled: true,
      },
      requiresExecutableWrite: true,
    });
    expect(plan.operations).toContainEqual({
      op: "bind_host_to_environment",
      hostId: "host-1",
      targetKind: "personal",
      targetEnvironmentId: "env-personal",
      targetTeamId: null,
      credentialHandoff: "existing_personal",
    });
  });

  it("omits unset shell completely on first move and treats pre-existing 0-host Personal pin as replaced", () => {
    const source = makeDeclarative({
      providerEnabled: { claude: true },
      cliSelections: {
        claude: { selection: "bundled", path: null, pinnedVersion: "1.2.3" },
      },
      shell: null,
    });
    const destWithPin = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      hostCount: 0,
      items: [
        {
          kind: "pack_policy",
          key: "claude",
          os: "any",
          value: { pinnedVersion: "2.0.0", autoDownload: true },
        },
      ],
    });

    const plan = parsePlan(
      computeMovePlan(
        source,
        destWithPin,
        makeContext({ direction: "local_to_personal", sourceHostOs: "macos" }),
      ),
    );

    expect(plan.firstMoveToPersonal).toBe(true);
    expect(plan.rows.some((r) => r.settingKind === "shell")).toBe(false);
    expect(
      plan.rows.some(
        (r) =>
          r.before === "null" || r.after === "null" || r.label.includes("null"),
      ),
    ).toBe(false);
    expect(
      plan.operations.some(
        (op) => op.op === "put_environment_item" && op.kind === "shell",
      ),
    ).toBe(false);

    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        settingKind: "cli",
        key: "cli:claude",
        before: "Managed · 1.2.3",
        after: "Managed · 2.0.0",
      }),
    );
    expect(
      plan.operations.some(
        (op) => op.op === "put_environment_item" && op.kind === "pack_policy",
      ),
    ).toBe(false);
  });

  it("handles later move (hostCount >= 1): Personal values win, missing items still move, pin/autoJudge/provider_enabled do not overwrite Personal, gains and same appear", () => {
    const source = makeDeclarative({
      providerEnabled: {
        claude: false,
        codex: true,
        traycer: true,
      },
      cliSelections: {
        claude: { selection: "bundled", path: null, pinnedVersion: "1.1.0" },
        codex: { selection: "bundled", path: null, pinnedVersion: "1.5.0" },
      },
      autoJudge: {
        codex: "provider",
      },
      providerOptions: {
        codex: {
          nativeSubagents: false,
          catalogProbeTimeoutSeconds: 60,
        },
      },
      variables: {
        SHARED_SAME: "1",
        SHARED_DIFF: "local",
        LOCAL_ONLY: "extra",
      },
    });
    const dest = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      hostCount: 2,
      items: [
        {
          kind: "pack_policy",
          key: "codex",
          os: "any",
          value: { pinnedVersion: "2.0.0", autoDownload: true },
        },
        {
          kind: "variable",
          key: "SHARED_SAME",
          os: "any",
          value: { value: "1" },
        },
        {
          kind: "variable",
          key: "SHARED_DIFF",
          os: "any",
          value: { value: "personal" },
        },
        {
          kind: "variable",
          key: "PERSONAL_ONLY",
          os: "any",
          value: { value: "from-personal" },
        },
      ],
    });

    const plan = parsePlan(
      computeMovePlan(
        source,
        dest,
        makeContext({ direction: "local_to_personal" }),
      ),
    );

    expect(plan.firstMoveToPersonal).toBe(false);

    // Personal's values win (replaced)
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "var:SHARED_DIFF",
        before: "local",
        after: "personal",
      }),
    );
    // Identical items appear as same
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "same",
        key: "var:SHARED_SAME",
        before: "1",
        after: "1",
      }),
    );
    // Items only in Personal appear as gain
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "gain",
        key: "var:PERSONAL_ONLY",
        before: null,
        after: "from-personal",
      }),
    );
    // Missing items still move
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "move",
        key: "var:LOCAL_ONLY",
        before: "extra",
        after: "extra",
      }),
    );
    expect(plan.operations).toContainEqual({
      op: "put_environment_item",
      environmentId: "env-personal",
      kind: "variable",
      key: "LOCAL_ONLY",
      os: "any",
      value: { value: "extra" },
      requiresExecutableWrite: false,
    });

    // Pinned Managed version, autoJudge, and provider_enabled do NOT overwrite Personal
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "cli:codex",
        before: "Managed · 1.5.0",
        after: "Managed · 2.0.0",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "perm:codex",
        before: "Codex's classifier",
        after: "Traycer's judge",
      }),
    );
    // Personal has no switch for either provider, so the local modes still apply.
    expect(
      plan.rows.filter((row) => row.settingKind === "provider_enabled"),
    ).toEqual([]);

    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "same",
        key: "poptions:codex",
        before: "Subagents Off · Catalog timeout 60s",
        after: "Subagents Off · Catalog timeout 60s",
      }),
    );

    const movedKinds = plan.operations
      .filter((op) => op.op === "put_environment_item")
      .map((op) => op.kind);
    expect(movedKinds).not.toContain("pack_policy");
    expect(movedKinds).not.toContain("provider_auto_judge");
    expect(movedKinds).not.toContain("provider_options");
    expect(movedKinds).not.toContain("provider_enabled");
  });
});

describe("computeMovePlan — remaining 6 directed routes", () => {
  it("personal_to_local: separates retained local settings from departing connectors and cloud API keys", () => {
    const source = makeDeclarative({
      providerAccounts: [{ harnessId: "claude", label: "a@example.com" }],
      providerEnabled: { claude: true, codex: true, opencode: true },
      cliSelections: {
        claude: {
          selection: "bundled",
          path: "/stale/local/claude",
          pinnedVersion: "1.2.3",
          line: 1,
          customPaths: ["/stale/custom/claude"],
        },
        codex: {
          selection: "custom",
          path: "/opt/bin/codex",
          pinnedVersion: "0.9.0",
          customPaths: ["/opt/bin/other"],
        },
      },
      autoJudge: { claude: "provider" },
      providerOptions: { claude: { nativeSubagents: false } },
      variables: { VAR_A: "val-a" },
      providerEnvOverrides: { claude: { API_BASE: "https://api.example" } },
      shell: { path: "/bin/bash", args: [] },
      mcpServers: [
        {
          scope: "environment",
          name: "github",
          mcpServerId: "mcp-gh",
          transport: "http",
          url: "https://mcp.github.com",
          enabledByHarness: { claude: true, codex: false },
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "local-mcp",
          sourceLabel: "native_config",
          transport: "stdio",
          command: "node",
          enabled: true,
        },
        {
          scope: "machine_only",
          harnessId: "codex",
          name: "local-mcp",
          sourceLabel: "host_override",
          transport: "stdio",
          command: "node",
          enabled: false,
        },
      ],
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "openai",
          origin: "traycer_cloud",
          hidden: false,
          sourceKind: "api_key",
        },
        {
          harnessId: "opencode",
          modelProviderId: "native-api-key",
          origin: "local_native",
          hidden: false,
          sourceKind: "api_key",
        },
        {
          harnessId: "opencode",
          modelProviderId: "native-hidden-only",
          origin: "local_native",
          hidden: true,
        },
      ],
    });

    const plan = parsePlan(
      computeMovePlan(
        source,
        null,
        makeContext({
          direction: "personal_to_local",
          sourceEnvironmentId: "env-personal",
          sourceEnvironmentLabel: "Personal",
          isThisHost: true,
        }),
      ),
    );

    expect(plan.rows.map((r) => `${r.category}:${r.key}`)).toEqual([
      "keep:acct:claude",
      "keep:var:VAR_A",
      "keep:shell",
      "depart:conn:github",
      "keep:xconn:claude::local-mcp",
      "depart:xconn:codex::local-mcp",
      "keep:cli:claude",
      "keep:perm:claude",
      "keep:poptions:claude",
      "keep:penv:claude::API_BASE",
      "keep:cli:codex",
      "keep:xmprov:opencode::native-api-key",
      "keep:xmprov:opencode::native-hidden-only",
      "depart:mprov:opencode::openai",
    ]);
    expect(plan.rows.find((row) => row.key === "conn:github")).toMatchObject({
      before: "Off for Codex",
      after: null,
    });
    expect(
      plan.rows.find((row) => row.key === "xconn:codex::local-mcp"),
    ).toMatchObject({
      category: "depart",
      label: "local-mcp · Off",
      before: "Off",
      after: null,
    });
    expect(
      plan.rows.find((row) => row.key === "xconn:claude::local-mcp"),
    ).toMatchObject({
      category: "keep",
      label: "local-mcp",
      before: "On",
      after: "On",
    });
    expect(
      plan.rows.find((row) => row.key === "mprov:opencode::openai"),
    ).toMatchObject({
      category: "depart",
      before: "Shown",
      after: null,
    });
    expect(
      plan.rows.find(
        (row) => row.key === "xmprov:opencode::native-hidden-only",
      ),
    ).toMatchObject({
      category: "keep",
      label: "native-hidden-only · Hidden",
    });
    expect(plan.operations).toContainEqual({
      op: "delete_all_host_overrides",
      environmentId: "env-personal",
      hostId: "host-1",
    });

    const materializeOp = plan.operations.find(
      (op) => op.op === "materialize_local_settings",
    );
    expect(materializeOp).toBeDefined();
    if (materializeOp?.op === "materialize_local_settings") {
      expect(materializeOp.clearStaleCliPaths).toBe(true);
      expect(materializeOp.declarative.cliSelections.claude).toEqual({
        selection: "bundled",
        path: null,
        pinnedVersion: "1.2.3",
        line: 1,
        customPaths: [],
      });
      expect(materializeOp.declarative.cliSelections.codex).toEqual({
        selection: "custom",
        path: "/opt/bin/codex",
        pinnedVersion: null,
        customPaths: ["/opt/bin/other", "/opt/bin/codex"],
      });
    }

    expect(plan.operations).toContainEqual({
      op: "unbind_host_to_local",
      hostId: "host-1",
      fromKind: "personal",
      fromEnvironmentId: "env-personal",
      fromTeamId: null,
      keepLocal: true,
    });

    const otherHostPlan = parsePlan(
      computeMovePlan(
        source,
        null,
        makeContext({
          direction: "personal_to_local",
          sourceEnvironmentId: "env-personal",
          isThisHost: false,
        }),
      ),
    );
    expect(otherHostPlan.operations).toContainEqual(
      expect.objectContaining({
        op: "unbind_host_to_local",
        keepLocal: false,
      }),
    );
  });

  it("shows a lost host connector even when the provider itself is disabled", () => {
    const plan = computeMovePlan(
      makeDeclarative({
        providerEnabled: { codex: false },
        mcpServers: [
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "manual",
            transport: "stdio",
            command: "tool",
            enabled: true,
            sourceLabel: "host_override",
          },
        ],
      }),
      null,
      makeContext({
        direction: "personal_to_local",
        sourceEnvironmentId: "env-personal",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "xconn:codex::manual",
        category: "depart",
        before: "On",
        after: null,
      }),
    );
  });

  it("uses the native switch on Personal return and leaves it unknown when only import origin is available", () => {
    const snapshot = makeHostSnapshot(
      {
        providerEnabled: { codex: true },
        mcpServers: [
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "edited-native",
            sourceLabel: "host_override",
            transport: "stdio",
            command: "edited",
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "deleted-import",
            sourceLabel: "host_override",
            transport: "stdio",
            command: "deleted",
            enabled: true,
          },
          {
            scope: "environment",
            name: "shared-imported",
            transport: "stdio",
            command: "shared",
            enabledByHarness: { codex: true },
          },
          {
            scope: "machine_only",
            harnessId: "codex",
            name: "shared-imported",
            sourceLabel: "host_override",
            transport: "stdio",
            command: "native-backed",
            enabled: true,
          },
        ],
      },
      {
        nativeMcpServers: {
          codex: {
            "edited-native": false,
            "native-on": true,
            "shared-imported": false,
          },
        },
      },
      {
        hostId: "host-1",
        hostOs: "linux",
        bindingKind: "personal",
        environmentId: "env-personal",
        teamId: null,
        sharingGeneration: 1,
      },
    );
    const context = makeContext({
      direction: "personal_to_local",
      sourceEnvironmentId: "env-personal",
      providerConnectorKeys: new Set([
        "codex:deleted-import",
        "codex:shared-imported",
      ]),
    });
    const plan = parsePlan(computeMovePlan(snapshot, null, context));
    expect(
      plan.rows.map(({ id, label, before, after }) => [
        id,
        label,
        before,
        after,
      ]),
    ).toEqual([
      ["depart:xconn:codex::deleted-import", "deleted-import", "On", null],
      ["keep:xconn:codex::edited-native", "edited-native · Off", "On", "Off"],
      ["keep:xconn:codex::native-on", "native-on", "On", "On"],
      [
        "keep:xconn:codex::shared-imported",
        "shared-imported · Off",
        "On",
        "Off",
      ],
    ]);
    const empty = computeMovePlan(
      {
        ...snapshot,
        telemetry: makeTelemetry({ nativeMcpServers: { codex: {} } }),
      },
      null,
      context,
    );
    expect(empty.rows.map((row) => row.id)).toEqual([
      "depart:xconn:codex::deleted-import",
      "depart:xconn:codex::edited-native",
      "depart:conn:shared-imported",
      "depart:xconn:codex::shared-imported",
    ]);
    for (const missing of [{}, { nativeMcpServers: { claude: {} } }]) {
      const fallback = computeMovePlan(
        { ...snapshot, telemetry: makeTelemetry(missing) },
        null,
        context,
      );
      expect(
        fallback.rows.find((row) => row.key === "xconn:codex::deleted-import"),
      ).toMatchObject({
        category: "keep",
        before: null,
        after: null,
      });
      expect(
        fallback.rows.filter((row) => row.key.endsWith("shared-imported")),
      ).toEqual([
        expect.objectContaining({
          id: "keep:xconn:codex::shared-imported",
          before: null,
          after: null,
        }),
      ]);
    }
  });

  it("names only active providers losing an enabled shared connector when another keeps it", () => {
    const declarative = makeDeclarative({
      providerEnabled: {
        claude: true,
        codex: true,
        kiro: false,
        opencode: true,
      },
      mcpServers: [
        ...["docs", "both", "duplicate", "shared-only"].map((name) => ({
          scope: "environment" as const,
          name,
          transport: "stdio" as const,
          command: name,
          enabledByHarness: {
            claude: true,
            codex: true,
            kiro: true,
            opencode: false,
          },
        })),
        {
          scope: "machine_only",
          harnessId: "codex",
          name: "duplicate",
          sourceLabel: "host_override",
          transport: "stdio",
          command: "manual-copy",
          enabled: true,
        },
      ],
    });
    const nativeMcpServers = {
      claude: { docs: false, both: true, duplicate: true },
      codex: { both: true },
    };
    for (const direction of ["personal_to_local", "team_to_local"] as const) {
      const team = direction === "team_to_local";
      const plan = parsePlan(
        computeMovePlan(
          makeHostSnapshot(
            declarative,
            { nativeMcpServers },
            {
              hostId: "host-1",
              hostOs: "linux",
              bindingKind: team ? "team" : "personal",
              environmentId: team ? "env-team" : "env-personal",
              teamId: team ? "team-a" : null,
              sharingGeneration: 1,
            },
          ),
          null,
          makeContext({
            direction,
            sourceEnvironmentId: team ? "env-team" : "env-personal",
            sourceTeamId: team ? "team-a" : null,
          }),
        ),
      );
      const connectorRows = plan.rows.filter(
        (row) =>
          row.settingKind === "connector" ||
          row.settingKind === "machine_connector",
      );
      expect(
        connectorRows.map(({ id, before, after }) => [id, before, after]),
      ).toEqual([
        ["depart:xconn:codex::docs", "On", null],
        ["depart:xconn:codex::duplicate", "On", null],
        ["depart:conn:shared-only", "Off for OpenCode", null],
        ...(team
          ? []
          : [
              ["keep:xconn:claude::both", "On", "On"],
              ["keep:xconn:claude::docs", "On", "Off"],
              ["keep:xconn:claude::duplicate", "On", "On"],
              ["keep:xconn:codex::both", "On", "On"],
            ]),
      ]);
    }
  });

  it.each([
    {
      sharedEnabled: false,
      hostEnabled: false,
      hasNativeCopy: true,
      before: "Off",
    },
    {
      sharedEnabled: false,
      hostEnabled: true,
      hasNativeCopy: true,
      before: "On",
    },
    {
      sharedEnabled: true,
      hostEnabled: false,
      hasNativeCopy: true,
      before: "On",
    },
    {
      sharedEnabled: true,
      hostEnabled: true,
      hasNativeCopy: true,
      before: "On",
    },
    {
      sharedEnabled: false,
      hostEnabled: false,
      hasNativeCopy: false,
      before: "Off",
    },
    {
      sharedEnabled: false,
      hostEnabled: true,
      hasNativeCopy: false,
      before: "On",
    },
    {
      sharedEnabled: true,
      hostEnabled: false,
      hasNativeCopy: false,
      before: "Off",
    },
    {
      sharedEnabled: true,
      hostEnabled: true,
      hasNativeCopy: false,
      before: "On",
    },
  ])(
    "reviews shared $sharedEnabled and host $hostEnabled with Claude native copy $hasNativeCopy",
    ({ sharedEnabled, hostEnabled, hasNativeCopy, before: codexState }) => {
      for (const direction of ["personal_to_local", "team_to_local"] as const) {
        const team = direction === "team_to_local";
        const environmentId = team ? "env-team" : "env-personal";
        const teamId = team ? "team-a" : null;
        const source = makeHostSnapshot(
          {
            providerEnabled: { claude: true, codex: true },
            mcpServers: [
              {
                scope: "environment",
                name: "docs",
                transport: "stdio",
                command: "fixture",
                enabledByHarness: { claude: true, codex: sharedEnabled },
              },
              {
                scope: "machine_only",
                harnessId: "codex",
                name: "docs",
                sourceLabel: "host_override",
                transport: "stdio",
                command: "fixture-host",
                enabled: hostEnabled,
              },
            ],
          },
          {
            nativeMcpServers: {
              claude: hasNativeCopy ? { docs: true } : {},
              codex: {},
            },
          },
          {
            hostId: "host-1",
            hostOs: "linux",
            bindingKind: team ? "team" : "personal",
            environmentId,
            teamId,
            sharingGeneration: 1,
          },
        );
        const plan = parsePlan(
          computeMovePlan(
            source,
            null,
            makeContext({
              direction,
              sourceEnvironmentId: environmentId,
              sourceTeamId: teamId,
            }),
          ),
        );
        const departures = plan.rows.filter(
          (row) =>
            row.category === "depart" &&
            (row.settingKind === "connector" ||
              row.settingKind === "machine_connector"),
        );
        expect(
          departures.map(({ key, before }) => [key, before]),
          direction,
        ).toEqual([
          ...(hasNativeCopy
            ? []
            : [["conn:docs", sharedEnabled ? "On" : "Off for Codex"]]),
          ["xconn:codex::docs", codexState],
        ]);
      }
    },
  );

  it("uses active native names to suppress shared connectors and never keeps connectors on Team departure", () => {
    const snapshot = makeHostSnapshot(
      {
        providerEnabled: { claude: true, codex: false },
        mcpServers: [
          {
            scope: "environment",
            name: "active-native-name",
            transport: "stdio",
            command: "shared",
            enabledByHarness: { claude: true },
          },
          {
            scope: "environment",
            name: "disabled-native-name",
            transport: "stdio",
            command: "shared",
            enabledByHarness: { codex: true },
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "manual",
            sourceLabel: "host_override",
            transport: "stdio",
            command: "manual",
            enabled: true,
          },
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "deleted-import",
            sourceLabel: "host_override",
            transport: "stdio",
            command: "deleted",
            enabled: false,
          },
        ],
      },
      {
        nativeMcpServers: {
          claude: { "active-native-name": false },
          codex: { "disabled-native-name": true },
        },
      },
      {
        hostId: "host-1",
        hostOs: "linux",
        bindingKind: "team",
        environmentId: "env-team",
        teamId: "team-a",
        sharingGeneration: 1,
      },
    );
    const teamToLocal = parsePlan(
      computeMovePlan(
        snapshot,
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: "env-team",
          sourceTeamId: "team-a",
        }),
      ),
    );
    expect(
      teamToLocal.rows
        .filter(
          (row) =>
            row.settingKind === "connector" ||
            row.settingKind === "machine_connector",
        )
        .map((row) => row.id),
    ).toEqual([
      "depart:xconn:claude::deleted-import",
      "depart:conn:disabled-native-name",
      "depart:xconn:claude::manual",
    ]);
  });

  it("personal_to_local: keeps explicitly saved Managed paths and a selected custom path outside a full list", () => {
    const unmarked = makeDeclarative({
      cliSelections: {
        claude: {
          selection: "bundled",
          path: null,
          pinnedVersion: null,
          customPaths: ["/opt/claude-a", "/opt/claude-b"],
        },
        codex: {
          selection: "custom",
          path: "/opt/selected",
          pinnedVersion: null,
          customPaths: Array.from(
            { length: 32 },
            (_, i) => `/opt/codex-${String(i)}`,
          ),
        },
      },
    });
    const source = hostEffectiveDeclarativeSettingsSchema.parse({
      ...unmarked,
      cliSelections: {
        ...unmarked.cliSelections,
        claude: {
          ...unmarked.cliSelections.claude,
          customPathsSource: "host_override",
        },
      },
    });
    const plan = parsePlan(
      computeMovePlan(
        source,
        null,
        makeContext({
          direction: "personal_to_local",
          sourceEnvironmentId: "env-personal",
        }),
      ),
    );
    expect(plan.sourceSnapshotHash).not.toBe(
      computeEffectiveSettingsSnapshotHash(unmarked),
    );
    const materialize = plan.operations.find(
      (op) => op.op === "materialize_local_settings",
    );
    expect(materialize?.declarative.cliSelections).toEqual(
      unmarked.cliSelections,
    );
  });

  it("local_to_team: emits remote_access, never moves local items into team, keeps machine-only overrides, binds with team_enrolled_key", () => {
    const source = makeDeclarative({
      providerEnabled: { claude: true, opencode: true },
      variables: { LOCAL_VAR: "local-only" },
      shell: { path: "/bin/zsh", args: [] },
      mcpServers: [
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "local-mcp",
          transport: "http",
          url: "http://127.0.0.1:9999",
          enabled: true,
        },
      ],
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "ollama",
          origin: "local_native",
          hidden: false,
        },
      ],
    });
    const team = makeCloudSnapshot({
      kind: "team",
      environmentId: "env-team",
      label: "Acme Team",
      teamId: "team-1",
      hostCount: 3,
      items: [
        {
          kind: "provider_enabled",
          key: "opencode",
          os: "any",
          value: { enabled: true },
        },
        {
          kind: "variable",
          key: "TEAM_VAR",
          os: "any",
          value: { value: "team-val" },
        },
      ],
    });

    const plan = parsePlan(
      computeMovePlan(
        source,
        team,
        makeContext({ direction: "local_to_team" }),
      ),
    );

    expect(plan.summary.hasRemoteAccessChange).toBe(true);
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "remote_access",
        before: "Your devices",
        after: "Members of Acme Team",
      }),
    );
    expect(plan.rows.some((r) => r.category === "move")).toBe(false);
    expect(
      plan.operations.some(
        (op) =>
          op.op === "put_environment_item" ||
          op.op === "stage_environment_skill" ||
          op.op === "stage_model_provider_key" ||
          op.op === "stage_provider_account",
      ),
    ).toBe(false);
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "var:LOCAL_VAR",
        after: "Not in Acme Team",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "gain",
        key: "var:TEAM_VAR",
        after: "team-val",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        key: "xconn:claude::local-mcp",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        key: "xmprov:opencode::ollama",
      }),
    );
    expect(plan.operations).toContainEqual(
      expect.objectContaining({
        op: "put_host_override",
        environmentId: "env-team",
        kind: "host_mcp_server",
        key: "claude:local-mcp",
      }),
    );
    expect(plan.operations).toContainEqual({
      op: "bind_host_to_environment",
      hostId: "host-1",
      targetKind: "team",
      targetEnvironmentId: "env-team",
      targetTeamId: "team-1",
      credentialHandoff: "team_enrolled_key",
    });
  });

  it("personal_to_team: compares against populated and 0-host teams and projects dest[sourceHostOs] over any while ignoring other OS items", () => {
    const source = makeDeclarative({
      providerEnabled: { claude: true },
      variables: {
        PERSONAL_ONLY: "p1",
        SHARED_VAR: "from-linux",
      },
      shell: { path: "/bin/bash", args: [] },
    });

    const zeroHostTeam = makeCloudSnapshot({
      kind: "team",
      environmentId: "env-team-0",
      label: "New Team",
      teamId: "team-0",
      hostCount: 0,
      items: [
        {
          kind: "variable",
          key: "SHARED_VAR",
          os: "any",
          value: { value: "any-val" },
        },
        {
          kind: "variable",
          key: "SHARED_VAR",
          os: "linux",
          value: { value: "from-linux" },
        },
        {
          kind: "variable",
          key: "MAC_ONLY_VAR",
          os: "macos",
          value: { value: "mac-val" },
        },
        {
          kind: "shell",
          key: "shell",
          os: "any",
          value: { path: "/bin/sh", args: [] },
        },
        {
          kind: "shell",
          key: "shell",
          os: "linux",
          value: { path: "/bin/zsh", args: ["-l"] },
        },
        {
          kind: "shell",
          key: "shell",
          os: "macos",
          value: { path: "/opt/homebrew/bin/fish", args: [] },
        },
        {
          kind: "variable",
          key: "TEAM_GAIN",
          os: "any",
          value: { value: "gain-val" },
        },
      ],
    });

    const zeroTeamPlan = parsePlan(
      computeMovePlan(
        source,
        zeroHostTeam,
        makeContext({
          direction: "personal_to_team",
          sourceHostOs: "linux",
          sourceEnvironmentId: "env-personal",
          sourceEnvironmentLabel: "Personal",
        }),
      ),
    );

    expect(zeroTeamPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "same",
        key: "var:SHARED_VAR",
        before: "from-linux",
        after: "from-linux",
      }),
    );
    expect(zeroTeamPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "shell",
        before: "/bin/bash",
        after: "/bin/zsh -l",
      }),
    );
    expect(zeroTeamPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "var:PERSONAL_ONLY",
        after: "Not in New Team",
      }),
    );
    expect(zeroTeamPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "gain",
        key: "var:TEAM_GAIN",
        after: "gain-val",
      }),
    );
    // Ignores os: "macos" completely on linux host
    expect(zeroTeamPlan.rows.some((r) => r.key === "var:MAC_ONLY_VAR")).toBe(
      false,
    );
    expect(zeroTeamPlan.operations).toContainEqual({
      op: "delete_all_host_overrides",
      environmentId: "env-personal",
      hostId: "host-1",
    });
    expect(zeroTeamPlan.operations).toContainEqual({
      op: "bind_host_to_environment",
      hostId: "host-1",
      targetKind: "team",
      targetEnvironmentId: "env-team-0",
      targetTeamId: "team-0",
      credentialHandoff: "team_enrolled_key",
    });

    // Populated team comparison
    const populatedTeam = makeCloudSnapshot({
      kind: "team",
      environmentId: "env-team-pop",
      label: "Pop Team",
      teamId: "team-pop",
      hostCount: 4,
      items: [
        {
          kind: "variable",
          key: "SHARED_VAR",
          os: "any",
          value: { value: "team-override" },
        },
        {
          kind: "variable",
          key: "EXTRA_TEAM_VAR",
          os: "any",
          value: { value: "yes" },
        },
      ],
    });
    const popPlan = parsePlan(
      computeMovePlan(
        source,
        populatedTeam,
        makeContext({
          direction: "personal_to_team",
          sourceHostOs: "linux",
          sourceEnvironmentId: "env-personal",
        }),
      ),
    );
    expect(popPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "var:SHARED_VAR",
        before: "from-linux",
        after: "team-override",
      }),
    );
    expect(popPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "gain",
        key: "var:EXTRA_TEAM_VAR",
        after: "yes",
      }),
    );
  });

  it("team_to_local: supports online departure and offline departure with and without storedSourceTeamSnapshot", () => {
    const onlineSource = makeDeclarative({
      providerAccounts: [{ harnessId: "claude", label: "team-bot@acme.dev" }],
      providerEnabled: { claude: true },
      variables: { TEAM_TOKEN_URL: "https://team.internal" },
      shell: { path: "/bin/zsh", args: ["-l"] },
      mcpServers: [
        {
          scope: "environment",
          name: "sentry",
          transport: "http",
          url: "https://mcp.sentry.io",
          enabledByHarness: { claude: true },
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "host-only",
          sourceLabel: "host_override",
          transport: "stdio",
          command: "/usr/local/bin/host-only-mcp",
          args: [],
          enabled: false,
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "native-only",
          sourceLabel: "native_config",
          transport: "stdio",
          command: "/usr/local/bin/native-only-mcp",
          args: [],
          enabled: true,
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "imported-from-provider",
          sourceLabel: "host_override",
          transport: "stdio",
          command: "/usr/local/bin/imported-mcp",
          args: [],
          enabled: true,
        },
      ],
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "anthropic",
          origin: "traycer_cloud",
          hidden: false,
        },
      ],
    });

    const onlinePlan = parsePlan(
      computeMovePlan(
        onlineSource,
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: "env-team",
          sourceEnvironmentLabel: "Acme",
          sourceTeamId: "team-1",
          isThisHost: true,
          providerConnectorKeys: new Set(["claude:imported-from-provider"]),
        }),
      ),
    );
    expect(onlinePlan.summary.offlineWipePending).toBe(false);
    expect(onlinePlan.sourceSnapshotHash).toMatch(/^[0-9a-f]{64}$/u);
    expect(onlinePlan.rows).toContainEqual(
      expect.objectContaining({
        category: "remote_access",
        before: "Members of Acme",
        after: "Your devices",
      }),
    );
    expect(onlinePlan.rows.filter((r) => r.category === "depart").length).toBe(
      6,
    );
    expect(onlinePlan.rows).toContainEqual(
      expect.objectContaining({
        category: "depart",
        settingKind: "machine_connector",
        key: "xconn:claude::host-only",
        label: "Claude Code · host-only",
        before: "Off",
        after: null,
      }),
    );
    expect(
      onlinePlan.rows.some((r) => r.key === "xconn:claude::native-only"),
    ).toBe(false);
    expect(
      onlinePlan.rows.some(
        (r) => r.key === "xconn:claude::imported-from-provider",
      ),
    ).toBe(false);
    expect(onlinePlan.operations).toEqual([
      {
        op: "delete_all_host_overrides",
        environmentId: "env-team",
        hostId: "host-1",
      },
      {
        op: "clear_team_environment",
        teamId: "team-1",
        environmentId: "env-team",
        hostId: "host-1",
        offline: false,
      },
      {
        op: "unbind_host_to_local",
        hostId: "host-1",
        fromKind: "team",
        fromEnvironmentId: "env-team",
        fromTeamId: "team-1",
        keepLocal: true,
      },
    ]);

    // Offline clean departure WITH storedSourceTeamSnapshot
    const offlineWithStored = parsePlan(
      computeMovePlan(
        null,
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: null,
          sourceEnvironmentLabel: "Acme",
          sourceTeamId: null,
          sourceOnline: false,
          storedSourceTeamSnapshot: {
            environment: makeCloudSnapshot({
              kind: "team",
              environmentId: "env-team-stored",
              label: "Acme",
              teamId: "team-stored",
              hostCount: 2,
              items: [
                {
                  kind: "variable",
                  key: "ORG_ENV",
                  os: "linux",
                  value: { value: "prod" },
                },
                {
                  kind: "shell",
                  key: "shell",
                  os: "any",
                  value: { path: "/bin/sh", args: [] },
                },
              ],
            }),
            hostOverrides: [
              {
                kind: "host_mcp_server",
                key: "claude:host-only",
                value: {
                  transport: "http",
                  url: "http://127.0.0.1:4000",
                  enabled: false,
                },
              },
              {
                kind: "host_mcp_server",
                key: "claude:imported-from-provider",
                value: {
                  transport: "stdio",
                  command: "/usr/local/bin/imported-mcp",
                  enabled: true,
                },
              },
            ],
          },
          providerConnectorKeys: new Set(["claude:imported-from-provider"]),
        }),
      ),
    );
    expect(offlineWithStored.summary.offlineWipePending).toBe(true);
    expect(offlineWithStored.sourceSnapshotHash).toBeNull();
    expect(offlineWithStored.sourceEnvironmentId).toBe("env-team-stored");
    expect(offlineWithStored.rows).toContainEqual(
      expect.objectContaining({
        category: "depart",
        key: "var:ORG_ENV",
        before: "prod",
      }),
    );
    expect(
      offlineWithStored.rows.some(
        (r) => r.key === "xconn:claude::imported-from-provider",
      ),
    ).toBe(false);
    expect(offlineWithStored.rows).toContainEqual(
      expect.objectContaining({
        category: "depart",
        key: "xconn:claude::host-only",
        label: "Claude Code · host-only",
        before: "Off",
      }),
    );
    expect(offlineWithStored.operations).toContainEqual({
      op: "clear_team_environment",
      teamId: "team-stored",
      environmentId: "env-team-stored",
      hostId: "host-1",
      offline: true,
    });

    // Offline clean departure WITHOUT storedSourceTeamSnapshot
    const offlineBare = parsePlan(
      computeMovePlan(
        null,
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: "env-team",
          sourceEnvironmentLabel: "Acme",
          sourceTeamId: "team-1",
          storedSourceTeamSnapshot: null,
        }),
      ),
    );
    expect(offlineBare.summary.offlineWipePending).toBe(true);
    expect(
      offlineBare.rows.filter((r) => r.category === "depart"),
    ).toHaveLength(0);
    expect(offlineBare.operations).toContainEqual({
      op: "clear_team_environment",
      teamId: "team-1",
      environmentId: "env-team",
      hostId: "host-1",
      offline: true,
    });

    // Online team_to_local respects DEFAULT_ENABLED_HARNESS_IDS when providerEnabled is empty
    const defaultEnabledTeamPlan = parsePlan(
      computeMovePlan(
        makeDeclarative({
          providerEnabled: {},
          cliSelections: {
            claude: {
              selection: "bundled",
              path: null,
              pinnedVersion: "1.9.0",
            },
          },
          autoJudge: { claude: "provider" },
        }),
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: "env-team",
          sourceTeamId: "team-1",
        }),
      ),
    );
    expect(defaultEnabledTeamPlan.rows.map((r) => r.key)).toContain(
      "cli:claude",
    );
    expect(defaultEnabledTeamPlan.rows.map((r) => r.key)).toContain(
      "perm:claude",
    );

    // Missing sourceTeamId / sourceEnvironmentId on team_* routes throws instead of hashing sentinels
    const dummyDest = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      hostCount: 1,
    });
    expect(() =>
      computeMovePlan(
        null,
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: null,
          sourceTeamId: "team-1",
        }),
      ),
    ).toThrow(/sourceEnvironmentId and sourceTeamId/u);
    expect(() =>
      computeMovePlan(
        makeDeclarative({}),
        dummyDest,
        makeContext({
          direction: "team_to_personal",
          sourceEnvironmentId: "env-team",
          sourceTeamId: null,
        }),
      ),
    ).toThrow(/sourceEnvironmentId and sourceTeamId/u);
    expect(() =>
      computeMovePlan(
        makeDeclarative({}),
        makeCloudSnapshot({
          kind: "team",
          environmentId: "env-team-b",
          teamId: "team-b",
        }),
        makeContext({
          direction: "team_to_team",
          sourceEnvironmentId: null,
          sourceTeamId: null,
        }),
      ),
    ).toThrow(/sourceEnvironmentId and sourceTeamId/u);
  });

  it("team_to_local: only fills missing source IDs from the same stored binding", () => {
    const context = makeContext({
      direction: "team_to_local",
      sourceOnline: false,
      storedSourceTeamSnapshot: {
        environment: makeCloudSnapshot({
          kind: "team",
          environmentId: "env-a",
          teamId: "team-a",
          label: "Team A",
        }),
        hostOverrides: [],
      },
    });
    const plan = computeMovePlan(null, null, context);
    expect(
      computeMovePlan(null, null, { ...context, sourceEnvironmentId: "env-a" }),
    ).toEqual(plan);
    for (const conflict of [
      { sourceEnvironmentId: "env-b" },
      { sourceTeamId: "team-b" },
    ]) {
      expect(() =>
        computeMovePlan(null, null, { ...context, ...conflict }),
      ).toThrow(/must match the stored team binding/u);
    }
  });

  it("team_to_team: transitions remote access without stay leakage from Team A and clears source team", () => {
    const source = makeDeclarative({
      providerEnabled: { claude: true },
      mcpServers: [
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "team-a-host-override",
          transport: "stdio",
          command: "echo",
          enabled: true,
        },
      ],
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "ollama",
          origin: "local_native",
          hidden: false,
        },
      ],
    });
    const teamB = makeCloudSnapshot({
      kind: "team",
      environmentId: "env-team-b",
      label: "Team B",
      teamId: "team-b",
      hostCount: 1,
    });

    const plan = parsePlan(
      computeMovePlan(
        source,
        teamB,
        makeContext({
          direction: "team_to_team",
          sourceEnvironmentId: "env-team-a",
          sourceEnvironmentLabel: "Team A",
          sourceTeamId: "team-a",
        }),
      ),
    );

    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "remote_access",
        before: "Members of Team A",
        after: "Members of Team B",
      }),
    );
    expect(plan.rows.some((r) => r.category === "stay")).toBe(false);
    expect(plan.operations.some((op) => op.op === "put_host_override")).toBe(
      false,
    );
    expect(plan.operations).toContainEqual({
      op: "clear_team_environment",
      teamId: "team-a",
      environmentId: "env-team-a",
      hostId: "host-1",
      offline: false,
    });
    expect(plan.operations).toContainEqual({
      op: "bind_host_to_environment",
      hostId: "host-1",
      targetKind: "team",
      targetEnvironmentId: "env-team-b",
      targetTeamId: "team-b",
      credentialHandoff: "team_enrolled_key",
    });
  });

  it("team_to_personal: sets delegated_personal when isThisHost is true and await_local_sign_in when false", () => {
    const source = makeDeclarative({
      providerEnabled: { claude: true },
    });
    const personal = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      label: "Personal",
      hostCount: 1,
    });

    const thisHostPlan = parsePlan(
      computeMovePlan(
        source,
        personal,
        makeContext({
          direction: "team_to_personal",
          sourceEnvironmentId: "env-team",
          sourceEnvironmentLabel: "Acme",
          sourceTeamId: "team-1",
          isThisHost: true,
        }),
      ),
    );
    expect(thisHostPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "remote_access",
        before: "Members of Acme",
        after: "Your devices",
      }),
    );
    expect(thisHostPlan.operations).toContainEqual({
      op: "bind_host_to_environment",
      hostId: "host-1",
      targetKind: "personal",
      targetEnvironmentId: "env-personal",
      targetTeamId: null,
      credentialHandoff: "delegated_personal",
    });

    const remoteHostPlan = parsePlan(
      computeMovePlan(
        source,
        personal,
        makeContext({
          direction: "team_to_personal",
          sourceEnvironmentId: "env-team",
          sourceEnvironmentLabel: "Acme",
          sourceTeamId: "team-1",
          isThisHost: false,
        }),
      ),
    );
    expect(remoteHostPlan.operations).toContainEqual({
      op: "bind_host_to_environment",
      hostId: "host-1",
      targetKind: "personal",
      targetEnvironmentId: "env-personal",
      targetTeamId: null,
      credentialHandoff: "await_local_sign_in",
    });
  });
});

describe("computeMovePlan — suppression, xmprov reconciliation, and determinism", () => {
  it("distinguishes one shell argument containing a space from two arguments", () => {
    const destination = makeCloudSnapshot({
      items: [
        {
          kind: "shell",
          key: "shell",
          os: "linux",
          value: { path: "/bin/test-shell", args: ["a", "b"] },
        },
      ],
    });
    const changed = parsePlan(
      computeMovePlan(
        makeDeclarative({ shell: { path: "/bin/test-shell", args: ["a b"] } }),
        destination,
        makeContext({}),
      ),
    ).rows.filter((row) => row.settingKind === "shell");
    expect(changed).toMatchObject([
      {
        category: "replaced",
        key: "shell",
        before: '/bin/test-shell "a b"',
        after: "/bin/test-shell a b",
      },
    ]);
    const equal = parsePlan(
      computeMovePlan(
        makeDeclarative({
          shell: { path: "/bin/test-shell", args: ["a", "b"] },
        }),
        destination,
        makeContext({}),
      ),
    ).rows.filter((row) => row.settingKind === "shell");
    expect(equal).toMatchObject([{ category: "same", key: "shell" }]);
  });

  it("distinguishes two provider accounts from one comma-separated account label", () => {
    const dest = makeCloudSnapshot({
      hostCount: 1,
      items: [
        {
          kind: "managed_profile",
          key: "claude:11111111-1111-4111-8111-111111111111",
          os: "any",
          value: {
            harnessId: "claude",
            name: "Build, Release",
            accountIdentity: null,
            color: null,
            enabled: true,
            needsLink: false,
          },
        },
      ],
    });
    const accountRow = (labels: string[]) =>
      computeMovePlan(
        makeDeclarative({
          providerAccounts: labels.map((label) => ({
            harnessId: "claude",
            label,
          })),
        }),
        dest,
        makeContext({}),
      ).rows.find((row) => row.key === "acct:claude");

    expect(accountRow(["Release", "Build"])).toMatchObject({
      category: "replaced",
      before: '"Build", "Release"',
      after: '"Build, Release"',
    });
    expect(accountRow(["Build, Release"])).toMatchObject({
      category: "same",
      label: "Claude Code · Build, Release",
      before: "Build, Release",
      after: "Build, Release",
    });
  });

  it("shows all known source switches erased with a shared connector", () => {
    const enabledByHarness = { claude: true, codex: false, antigravity: false };
    const plan = computeMovePlan(
      makeDeclarative({
        providerEnabled: { antigravity: false },
        mcpServers: [
          {
            scope: "environment",
            name: "docs",
            transport: "stdio",
            command: "docs",
            enabledByHarness,
          },
          {
            scope: "environment",
            name: "unknown",
            transport: "stdio",
            command: "old",
            enabledByHarness: {},
          },
        ],
      }),
      makeCloudSnapshot({
        kind: "team",
        environmentId: "env-team",
        teamId: "team-a",
        label: "Team A",
      }),
      makeContext({
        direction: "personal_to_team",
        sourceEnvironmentId: "env-personal",
      }),
    );
    expect(
      parsePlan(plan).rows.find((row) => row.key === "conn:unknown"),
    ).toMatchObject({
      category: "replaced",
      before: null,
      keys: ["conn:unknown"],
    });
    expect(plan.rows.find((row) => row.key === "conn:docs")).toMatchObject({
      category: "replaced",
      before: "Off for Codex, Antigravity",
      after: "Not in Team A",
    });
  });

  it("uses destination enablement for an all-off connector gain", () => {
    const plan = parsePlan(
      computeMovePlan(
        makeDeclarative({
          providerEnabled: { claude: false, antigravity: false },
        }),
        makeCloudSnapshot({
          items: [
            {
              kind: "mcp_server",
              key: "all-off-connector",
              os: "any",
              value: {
                transport: "stdio",
                command: "connector",
                offFor: ["claude", "codex"],
              },
            },
            {
              kind: "provider_enabled",
              key: "claude",
              os: "any",
              value: { enabled: true },
            },
          ],
        }),
        makeContext({}),
      ),
    );

    expect(
      plan.rows.filter((row) => row.settingKind === "connector"),
    ).toMatchObject([
      {
        category: "gain",
        key: "conn:all-off-connector",
        keys: [
          "conn:claude::all-off-connector",
          "conn:codex::all-off-connector",
        ],
        after: "Off",
      },
    ]);
  });

  it("groups mixed connector states and leaves unknown Pi switches out of the comparison", () => {
    const plan = parsePlan(
      computeMovePlan(
        makeDeclarative({
          providerEnabled: { antigravity: false, pi: true },
          mcpServers: [
            {
              scope: "environment",
              name: "grouped-connector",
              transport: "stdio",
              command: "connector",
              enabledByHarness: { claude: true, codex: false },
            },
            {
              scope: "environment",
              name: "first-off-connector",
              transport: "stdio",
              command: "connector",
              enabledByHarness: { claude: false, codex: true },
            },
          ],
        }),
        makeCloudSnapshot({
          items: [
            {
              kind: "mcp_server",
              key: "grouped-connector",
              os: "any",
              value: {
                transport: "stdio",
                command: "connector",
                args: [],
                offFor: ["codex", "pi"],
              },
            },
            {
              kind: "mcp_server",
              key: "first-off-connector",
              os: "any",
              value: {
                transport: "stdio",
                command: "connector",
                args: [],
                offFor: ["claude"],
              },
            },
          ],
        }),
        makeContext({}),
      ),
    );
    expect(
      plan.rows.filter((row) => row.settingKind === "connector"),
    ).toMatchObject([
      {
        category: "same",
        key: "conn:first-off-connector",
        before: "Off for Claude Code",
        after: "Off for Claude Code",
      },
      {
        category: "same",
        key: "conn:grouped-connector",
        before: "Off for Codex",
        after: "Off for Codex",
      },
    ]);
  });

  it("keeps the machine connector but suppresses shared settings for a destination-disabled provider", () => {
    const source = makeDeclarative({
      providerAccounts: [
        { harnessId: "opencode", label: "oc@example.com" },
        { harnessId: "claude", label: "cl@example.com" },
      ],
      providerEnabled: {
        claude: true,
        opencode: true,
      },
      cliSelections: {
        opencode: { selection: "bundled", path: null, pinnedVersion: "0.4.0" },
      },
      autoJudge: {
        opencode: "provider",
      },
      providerOptions: {
        opencode: { nativeSubagents: false },
      },
      providerEnvOverrides: {
        opencode: { OPENCODE_VAR: "abc" },
      },
      mcpServers: [
        {
          scope: "environment",
          name: "shared-mcp",
          transport: "http",
          url: "https://mcp.example",
          enabledByHarness: { claude: true, opencode: false },
        },
        {
          scope: "machine_only",
          harnessId: "opencode",
          name: "oc-local-mcp",
          transport: "http",
          url: "http://127.0.0.1:8080",
          enabled: true,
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
          modelProviderId: "ollama",
          origin: "local_native",
          hidden: false,
        },
      ],
    });

    const dest = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      hostCount: 1,
      items: [
        {
          kind: "provider_enabled",
          key: "opencode",
          os: "any",
          value: { enabled: false },
        },
      ],
    });

    const plan = parsePlan(
      computeMovePlan(
        source,
        dest,
        makeContext({ direction: "local_to_personal" }),
      ),
    );

    const opencodeRows = plan.rows.filter((r) => r.harnessId === "opencode");
    expect(opencodeRows.map((r) => r.key)).toEqual([
      "pon:opencode",
      "xconn:opencode::oc-local-mcp",
    ]);
    expect(opencodeRows[0]?.category).toBe("replaced");

    for (const prefix of [
      "acct:opencode",
      "cli:opencode",
      "perm:opencode",
      "poptions:opencode",
      "penv:opencode::",
      "mprov:opencode::",
      "xmprov:opencode::",
    ]) {
      expect(plan.rows.some((r) => r.key.startsWith(prefix))).toBe(false);
    }
    expect(plan.operations).toContainEqual(
      expect.objectContaining({
        op: "put_host_override",
        kind: "host_mcp_server",
        key: "opencode:oc-local-mcp",
      }),
    );

    const connRow = plan.rows.find((r) => r.key === "conn:shared-mcp");
    expect(connRow).toBeDefined();
    expect(connRow?.keys).not.toContain("conn:opencode::shared-mcp");
    expect(connRow?.keys).toContain("conn:claude::shared-mcp");

    expect(
      plan.operations.some(
        (op) =>
          ("harnessId" in op && op.harnessId === "opencode") ||
          (op.op === "put_environment_item" &&
            op.kind === "provider_enabled" &&
            op.key === "opencode") ||
          (op.op === "put_environment_item" && op.key.startsWith("opencode:")),
      ),
    ).toBe(false);
    const mcpOp = plan.operations.find(
      (op) =>
        op.op === "put_environment_item" &&
        op.kind === "mcp_server" &&
        op.key === "shared-mcp",
    );
    if (
      mcpOp?.op !== "put_environment_item" ||
      typeof mcpOp.value !== "object" ||
      mcpOp.value === null ||
      Array.isArray(mcpOp.value)
    ) {
      throw new Error("Expected a shared-mcp write with an object payload");
    }
    expect("offFor" in mcpOp.value).toBe(false);
  });

  it("reconciles xmprov round-trip collision into a single mprov row without duplicate xmprov", () => {
    const sourceMatching = makeDeclarative({
      providerEnabled: { opencode: true },
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "openrouter",
          origin: "local_native",
          hidden: false,
        },
        {
          harnessId: "opencode",
          modelProviderId: "local-only",
          origin: "local_native",
          hidden: true,
        },
      ],
    });
    const destMatching = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      hostCount: 1,
      modelProviderKeys: [
        { harnessId: "opencode", modelProviderId: "openrouter" },
      ],
    });

    const samePlan = parsePlan(
      computeMovePlan(
        sourceMatching,
        destMatching,
        makeContext({ direction: "local_to_personal" }),
      ),
    );
    const openrouterSameRows = samePlan.rows.filter((r) =>
      r.key.includes("openrouter"),
    );
    expect(openrouterSameRows).toHaveLength(1);
    expect(openrouterSameRows[0]).toMatchObject({
      category: "same",
      settingKind: "model_provider",
      key: "mprov:opencode::openrouter",
      before: "Shown",
      after: "Shown",
    });
    expect(
      samePlan.rows.some((r) => r.key === "xmprov:opencode::openrouter"),
    ).toBe(false);
    expect(samePlan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        settingKind: "machine_model_provider",
        key: "xmprov:opencode::local-only",
      }),
    );

    // Differing visibility produces a single replaced mprov row
    const destHidden = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      hostCount: 1,
      items: [
        {
          kind: "model_provider_config",
          key: "opencode:openrouter",
          os: "any",
          value: { hidden: true },
        },
      ],
    });
    const diffPlan = parsePlan(
      computeMovePlan(
        sourceMatching,
        destHidden,
        makeContext({ direction: "local_to_personal" }),
      ),
    );
    const openrouterDiffRows = diffPlan.rows.filter((r) =>
      r.key.includes("openrouter"),
    );
    expect(openrouterDiffRows).toHaveLength(1);
    expect(openrouterDiffRows[0]).toMatchObject({
      category: "replaced",
      settingKind: "model_provider",
      key: "mprov:opencode::openrouter",
      before: "Shown",
      after: "Hidden",
    });
  });

  it("keeps planHash and sourceSnapshotHash invariant across telemetry mutations and changes planHash when declarative settings mutate", () => {
    const declarative = {
      providerEnabled: { claude: true },
      cliSelections: {
        claude: {
          selection: "custom" as const,
          path: "/usr/local/bin/claude",
          pinnedVersion: null,
        },
      },
      variables: { A: "1" },
    };
    const meta = {
      hostId: "host-1",
      hostOs: "macos" as const,
      bindingKind: "local" as const,
      environmentId: null,
      teamId: null,
      sharingGeneration: 0,
    };

    const snapA = makeHostSnapshot(
      declarative,
      {
        detectedVersions: { claude: "2.0.0" },
        detectedPathVersions: { "/usr/local/bin/claude": "2.0.0" },
        accountLabels: { claude: "old@example.com" },
        probedAt: 1_000,
        probeTimestamps: { claude: 1_000 },
      },
      meta,
    );
    const snapB = makeHostSnapshot(
      declarative,
      {
        detectedVersions: { claude: "2.1.0" },
        detectedPathVersions: { "/usr/local/bin/claude": "2.1.0" },
        accountLabels: { claude: "new@example.com" },
        probedAt: 9_999,
        probeTimestamps: { claude: 9_999 },
      },
      meta,
    );
    const snapChanged = makeHostSnapshot(
      { ...declarative, variables: { A: "2" } },
      snapA.telemetry,
      meta,
    );

    const dest = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      hostCount: 0,
    });
    const ctx = makeContext({
      direction: "local_to_personal",
      sourceHostOs: "macos",
    });

    const planA = parsePlan(computeMovePlan(snapA, dest, ctx));
    const planB = parsePlan(computeMovePlan(snapB, dest, ctx));
    const planChanged = parsePlan(computeMovePlan(snapChanged, dest, ctx));

    expect(planA.rows.find((r) => r.key === "cli:claude")?.beforeDetail).toBe(
      "2.0.0",
    );
    expect(planB.rows.find((r) => r.key === "cli:claude")?.beforeDetail).toBe(
      "2.1.0",
    );
    expect(planA.sourceSnapshotHash).toBe(planB.sourceSnapshotHash);
    expect(planA.planHash).toBe(planB.planHash);

    expect(planChanged.sourceSnapshotHash).not.toBe(planA.sourceSnapshotHash);
    expect(planChanged.planHash).not.toBe(planA.planHash);
  });

  it("preserves gained accounts, gained shared connectors, stay overrides (xconn/xmprov), and xmprov collision reconciliation when all destination harnesses flip Off -> On", () => {
    const source = makeDeclarative({
      providerEnabled: {
        claude: false,
        codex: false,
        antigravity: false,
        opencode: false,
      },
      cliSelections: {
        opencode: {
          selection: "custom",
          path: "/opt/bin/opencode",
          pinnedVersion: null,
        },
      },
      providerEnvOverrides: {
        opencode: { OC_VAR: "1" },
      },
      mcpServers: [
        {
          scope: "machine_only",
          harnessId: "opencode",
          name: "oc-mcp",
          transport: "http",
          url: "http://127.0.0.1:9000",
          enabled: true,
        },
      ],
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "ollama",
          origin: "local_native",
          hidden: false,
        },
        {
          harnessId: "opencode",
          modelProviderId: "openrouter",
          origin: "local_native",
          hidden: false,
        },
        {
          harnessId: "opencode",
          modelProviderId: "groq",
          origin: "local_native",
          hidden: true,
        },
      ],
    });

    const destTeam = makeCloudSnapshot({
      kind: "team",
      environmentId: "env-team",
      label: "Acme",
      teamId: "team-1",
      hostCount: 3,
      providerKeys: [{ harnessId: "opencode", label: "team-oc-key" }],
      modelProviderKeys: [
        { harnessId: "opencode", modelProviderId: "openrouter" },
        { harnessId: "opencode", modelProviderId: "groq" },
      ],
      items: [
        {
          kind: "provider_enabled",
          key: "claude",
          os: "any",
          value: { enabled: true },
        },
        {
          kind: "provider_enabled",
          key: "codex",
          os: "any",
          value: { enabled: false },
        },
        {
          kind: "provider_enabled",
          key: "antigravity",
          os: "any",
          value: { enabled: false },
        },
        {
          kind: "provider_enabled",
          key: "opencode",
          os: "any",
          value: { enabled: true },
        },
        {
          kind: "mcp_server",
          key: "linear",
          os: "any",
          value: { transport: "http", url: "https://mcp.linear.app" },
        },
      ],
    });

    const plan = parsePlan(
      computeMovePlan(
        source,
        destTeam,
        makeContext({ direction: "local_to_team" }),
      ),
    );

    // Both active destination harnesses flipped Off -> On
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "pon:claude",
        before: "Off",
        after: "On",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "pon:opencode",
        before: "Off",
        after: "On",
      }),
    );

    // Gained account on Off -> On harness is NOT suppressed
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "gain",
        key: "acct:opencode",
        after: "team-oc-key",
      }),
    );

    // Gained shared connectors are NOT dropped when 100% of active dest harnesses flipped Off -> On
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "gain",
        key: "conn:linear",
        keys: ["conn:claude::linear", "conn:opencode::linear"],
        after: "On",
      }),
    );

    // Machine-only stay rows + put_host_override operations are preserved on Off -> On
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        key: "xconn:opencode::oc-mcp",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "stay",
        key: "xmprov:opencode::ollama",
      }),
    );
    expect(
      plan.operations.filter((op) => op.op === "put_host_override"),
    ).toHaveLength(2);

    // Colliding xmprov entries reconcile into mprov same/replaced without duplicate xmprov
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "same",
        key: "mprov:opencode::openrouter",
        before: "Shown",
        after: "Shown",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        key: "mprov:opencode::groq",
        before: "Hidden",
        after: "Shown",
      }),
    );
    expect(
      plan.rows.some(
        (r) =>
          r.key === "xmprov:opencode::openrouter" ||
          r.key === "xmprov:opencode::groq",
      ),
    ).toBe(false);

    // Installed CLI selection remains host-local across Off -> On.
    expect(plan.rows.some((r) => r.key === "cli:opencode")).toBe(true);
    expect(
      plan.rows.find((r) => r.key === "penv:opencode::OC_VAR"),
    ).toMatchObject({
      category: "replaced",
      before: "1",
      after: "Not in Acme",
    });
    expect(plan.choosableRowIds).not.toContain(
      "replaced:penv:opencode::OC_VAR",
    );
  });

  it("compares normalized same-name connector definitions across UUIDs, reports safe changed-settings text without leaking URLs/args/headers or overwriting, rejects unknown definitions as unequal, and preserves toggle-only grouping", () => {
    const SECRET_SRC_TOKEN = "SECRET_SRC_QUERY_TOKEN_991";
    const SECRET_DEST_TOKEN = "SECRET_DEST_QUERY_TOKEN_992";
    const SECRET_HEADER_ARG = "Authorization: Bearer SECRET_BEARER_993";

    const source = makeDeclarative({
      providerEnabled: {
        claude: true,
        codex: true,
        antigravity: true,
        opencode: true,
      },
      mcpServers: [
        {
          scope: "environment",
          name: "same-http",
          mcpServerId: "11111111-1111-4111-8111-111111111111",
          transport: "http",
          url: "https://docs.example.test/mcp",
          enabledByHarness: {
            claude: true,
            codex: false,
            antigravity: true,
            opencode: false,
          },
          toolToggles: {
            claude: { search: true, write: false },
            codex: {},
          },
        },
        {
          scope: "environment",
          name: "same-stdio",
          mcpServerId: "11111111-1111-4111-8111-111111111112",
          transport: "stdio",
          command: "/usr/local/bin/fs-mcp",
          enabledByHarness: { claude: true, codex: true, antigravity: true },
        },
        {
          scope: "environment",
          name: "diff-url",
          mcpServerId: "11111111-1111-4111-8111-111111111113",
          transport: "http",
          url: `https://v1.docs.example.test/mcp?token=${SECRET_SRC_TOKEN}`,
          enabledByHarness: { claude: true, codex: true, antigravity: true },
        },
        {
          scope: "environment",
          name: "diff-args",
          mcpServerId: "11111111-1111-4111-8111-111111111114",
          transport: "stdio",
          command: "/usr/local/bin/remote-mcp",
          args: ["--header", SECRET_HEADER_ARG, "--mode", "a"],
          enabledByHarness: { claude: true, codex: true, antigravity: true },
        },
        {
          scope: "environment",
          name: "diff-tools",
          mcpServerId: "11111111-1111-4111-8111-111111111115",
          transport: "http",
          url: "https://tools.example.test/mcp",
          enabledByHarness: { claude: true, codex: true, antigravity: true },
          toolToggles: { claude: { dangerous_exec: true } },
        },
        {
          scope: "environment",
          name: "missing-def",
          mcpServerId: "11111111-1111-4111-8111-111111111116",
          transport: "http",
          url: "https://known.example.test/mcp",
          enabledByHarness: { claude: true, codex: true, antigravity: true },
        },
        {
          scope: "environment",
          name: "toggle-all",
          mcpServerId: "11111111-1111-4111-8111-111111111117",
          transport: "http",
          url: "https://toggle-all.example.test/mcp",
          enabledByHarness: { claude: true, codex: true, antigravity: true },
        },
        {
          scope: "environment",
          name: "toggle-codex",
          mcpServerId: "11111111-1111-4111-8111-111111111118",
          transport: "http",
          url: "https://toggle-codex.example.test/mcp",
          enabledByHarness: { claude: true, codex: true, antigravity: true },
        },
      ],
    });

    const dest = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      label: "Personal",
      hostCount: 0,
      items: [
        {
          kind: "provider_enabled",
          key: "opencode",
          os: "any",
          value: { enabled: false },
        },
        {
          kind: "mcp_server",
          key: "same-http",
          os: "any",
          value: {
            mcpServerId: "22222222-2222-4222-8222-222222222221",
            transport: "http",
            url: "https://docs.example.test/mcp",
            toolToggles: { claude: { write: false, search: true } },
            offFor: ["codex"],
          },
        },
        {
          kind: "mcp_server",
          key: "same-stdio",
          os: "any",
          value: {
            mcpServerId: "22222222-2222-4222-8222-222222222222",
            transport: "stdio",
            command: "/usr/local/bin/fs-mcp",
            args: [],
            toolToggles: {},
          },
        },
        {
          kind: "mcp_server",
          key: "diff-url",
          os: "any",
          value: {
            mcpServerId: "22222222-2222-4222-8222-222222222223",
            transport: "http",
            url: `https://v2.docs.example.test/mcp?token=${SECRET_DEST_TOKEN}`,
            toolToggles: {},
          },
        },
        {
          kind: "mcp_server",
          key: "diff-args",
          os: "any",
          value: {
            mcpServerId: "22222222-2222-4222-8222-222222222224",
            transport: "stdio",
            command: "/usr/local/bin/remote-mcp",
            args: ["--mode", "a", "--header", SECRET_HEADER_ARG],
            toolToggles: {},
          },
        },
        {
          kind: "mcp_server",
          key: "diff-tools",
          os: "any",
          value: {
            mcpServerId: "22222222-2222-4222-8222-222222222225",
            transport: "http",
            url: "https://tools.example.test/mcp",
            toolToggles: { claude: { dangerous_exec: false } },
          },
        },
        {
          kind: "mcp_server",
          key: "missing-def",
          os: "any",
          value: {
            mcpServerId: "22222222-2222-4222-8222-222222222226",
            toolToggles: {},
          },
        },
        {
          kind: "mcp_server",
          key: "toggle-all",
          os: "any",
          value: {
            mcpServerId: "22222222-2222-4222-8222-222222222227",
            transport: "http",
            url: "https://toggle-all.example.test/mcp",
            toolToggles: {},
            offFor: ["claude", "codex", "antigravity"],
          },
        },
        {
          kind: "mcp_server",
          key: "toggle-codex",
          os: "any",
          value: {
            mcpServerId: "22222222-2222-4222-8222-222222222228",
            transport: "http",
            url: "https://toggle-codex.example.test/mcp",
            toolToggles: {},
            offFor: ["codex"],
          },
        },
      ],
    });

    const rawPlan = computeMovePlan(
      source,
      dest,
      makeContext({ direction: "local_to_personal" }),
    );
    const plan = parsePlan(rawPlan);

    // Equal config with different UUIDs and ignored disabled-harness offFor -> same
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "same",
        settingKind: "connector",
        key: "conn:same-http",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "same",
        settingKind: "connector",
        key: "conn:same-stdio",
      }),
    );

    // Changed URL / args / toolToggles / missing definition -> safe replaced text, never same
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        settingKind: "connector",
        key: "conn:diff-url",
        before: "On · Current HTTP URL",
        after: "On · Personal HTTP URL",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        settingKind: "connector",
        key: "conn:diff-args",
        before: "On · Current args",
        after: "On · Personal args",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        settingKind: "connector",
        key: "conn:diff-tools",
        before: "On · Current tool toggles",
        after: "On · Personal tool toggles",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        settingKind: "connector",
        key: "conn:missing-def",
        before: "On · Current settings",
        after: "On · Personal settings",
      }),
    );

    // Toggle-only grouping remains preserved
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        settingKind: "connector",
        key: "conn:toggle-all",
        before: "On",
        after: "Off",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        settingKind: "connector",
        key: "conn:codex::toggle-codex",
        harnessId: "codex",
        label: "Codex · toggle-codex",
        before: "On",
        after: "Off",
      }),
    );
    // Zero raw URLs, args, headers, tool names, or secret tokens in rows, and zero mcp_server overwrite ops
    const serializedRows = canonicalJsonStringify([rawPlan.rows, plan.rows]);
    expect(serializedRows).not.toContain(SECRET_SRC_TOKEN);
    expect(serializedRows).not.toContain(SECRET_DEST_TOKEN);
    expect(serializedRows).not.toContain(SECRET_HEADER_ARG);
    expect(serializedRows).not.toContain("example.test");
    expect(serializedRows).not.toContain("remote-mcp");
    expect(serializedRows).not.toContain("dangerous_exec");
    expect(
      plan.operations.some(
        (op) => op.op === "put_environment_item" && op.kind === "mcp_server",
      ),
    ).toBe(false);
  });

  it("orders rows, operations, and planHash by code units and deterministic tie-breakers across z/ä and permuted inputs with hostile localeCompare", () => {
    const forwardDeclarative = makeDeclarative({
      providerEnabled: { claude: true, codex: true, opencode: true },
      providerAccounts: [
        {
          harnessId: "claude",
          label: "z@example.com",
          profileId: "prof-z",
        },
        {
          harnessId: "claude",
          label: "ä@example.com",
          profileId: "prof-ae",
        },
        {
          harnessId: "claude",
          label: "shared-label",
          profileId: "prof-2",
        },
        {
          harnessId: "claude",
          label: "shared-label",
          profileId: "prof-1",
        },
      ],
      shell: { path: "/bin/zsh", args: ["-z", "-a"] },
      mcpServers: [
        {
          scope: "environment",
          name: "ä-conn",
          transport: "http",
          url: "https://ae.example.test",
          enabledByHarness: { claude: true, codex: true },
        },
        {
          scope: "environment",
          name: "z-conn",
          transport: "stdio",
          command: "npx",
          args: ["--z", "--a"],
          enabledByHarness: { claude: true, codex: true },
        },
        {
          scope: "machine_only",
          harnessId: "codex",
          name: "same-name",
          transport: "http",
          url: "http://127.0.0.1:5002",
          enabled: true,
        },
        {
          scope: "machine_only",
          harnessId: "claude",
          name: "same-name",
          transport: "http",
          url: "http://127.0.0.1:5001",
          enabled: true,
        },
        {
          scope: "environment",
          name: "same-name",
          transport: "http",
          url: "https://env.example.test",
          enabledByHarness: { claude: true, codex: true },
        },
      ],
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "ä-mp",
          origin: "traycer_cloud",
          hidden: false,
        },
        {
          harnessId: "opencode",
          modelProviderId: "z-mp",
          origin: "traycer_cloud",
          hidden: false,
        },
      ],
    });

    const permutedDeclarative = makeDeclarative({
      ...forwardDeclarative,
      providerAccounts: [
        ...(forwardDeclarative.providerAccounts ?? []),
      ].reverse(),
      mcpServers: [...forwardDeclarative.mcpServers].reverse(),
      modelProviders: [...forwardDeclarative.modelProviders].reverse(),
    });

    const emptyPersonal = makeCloudSnapshot({
      kind: "personal",
      environmentId: "env-personal",
      label: "Personal",
      hostCount: 0,
    });

    const localeSpy = vi
      .spyOn(String.prototype, "localeCompare")
      .mockImplementation(function hostileLocaleCompare(
        this: string,
        that: string,
      ): number {
        return this < that ? 1 : this > that ? -1 : 0;
      });

    try {
      // Cloud move (`local_to_personal`): `z` (0x7a) < `ä` (0xe4), account stage ops permutation-invariant
      const l2pA = parsePlan(
        computeMovePlan(
          forwardDeclarative,
          emptyPersonal,
          makeContext({ direction: "local_to_personal" }),
        ),
      );
      const l2pB = parsePlan(
        computeMovePlan(
          permutedDeclarative,
          emptyPersonal,
          makeContext({ direction: "local_to_personal" }),
        ),
      );

      expect(l2pA.planHash).toBe(l2pB.planHash);
      expect(l2pA.rows).toEqual(l2pB.rows);
      expect(l2pA.operations).toEqual(l2pB.operations);

      const stagedAccounts = l2pA.operations.filter(
        (op) => op.op === "stage_provider_account",
      );
      expect(
        stagedAccounts.map((op) =>
          op.op === "stage_provider_account"
            ? `${op.label}:${op.profileId ?? ""}`
            : "",
        ),
      ).toEqual([
        "shared-label:prof-1",
        "shared-label:prof-2",
        "z@example.com:prof-z",
        "ä@example.com:prof-ae",
      ]);

      const xconnKeys = l2pA.rows
        .filter((r) => r.settingKind === "machine_connector")
        .map((r) => r.key);
      expect(xconnKeys).toEqual([
        "xconn:claude::same-name",
        "xconn:codex::same-name",
      ]);

      const connKeys = l2pA.rows
        .filter((r) => r.settingKind === "connector")
        .map((r) => r.key);
      expect(connKeys).toEqual([
        "conn:same-name",
        "conn:z-conn",
        "conn:ä-conn",
      ]);

      // Argument order and operation phase order remain preserved
      const shellOp = l2pA.operations.find(
        (op) => op.op === "put_environment_item" && op.kind === "shell",
      );
      expect(shellOp).toMatchObject({
        value: { path: "/bin/zsh", args: ["-z", "-a"] },
      });
      const zConnOp = l2pA.operations.find(
        (op) =>
          op.op === "put_environment_item" &&
          op.kind === "mcp_server" &&
          op.key === "z-conn",
      );
      expect(zConnOp).toMatchObject({
        value: expect.objectContaining({ args: ["--z", "--a"] }),
      });
      expect(l2pA.operations.at(-1)?.op).toBe("bind_host_to_environment");

      // Personal -> Local (`personal_to_local`): rows, ops, and planHash are permutation-invariant
      const p2lA = parsePlan(
        computeMovePlan(
          forwardDeclarative,
          null,
          makeContext({
            direction: "personal_to_local",
            sourceEnvironmentId: "env-personal",
            isThisHost: true,
          }),
        ),
      );
      const p2lB = parsePlan(
        computeMovePlan(
          permutedDeclarative,
          null,
          makeContext({
            direction: "personal_to_local",
            sourceEnvironmentId: "env-personal",
            isThisHost: true,
          }),
        ),
      );

      expect(p2lA.planHash).toBe(p2lB.planHash);
      expect(p2lA.rows).toEqual(p2lB.rows);
      expect(p2lA.operations).toEqual(p2lB.operations);
      expect(p2lA.operations.map((op) => op.op)).toEqual([
        "delete_all_host_overrides",
        "materialize_local_settings",
        "unbind_host_to_local",
      ]);

      expect(
        p2lA.rows
          .filter((r) => r.settingKind === "provider_account")
          .map((r) => r.id),
      ).toEqual([
        "keep:acct:claude:prof-1",
        "keep:acct:claude:prof-2",
        "keep:acct:claude:prof-z",
        "keep:acct:claude:prof-ae",
      ]);
      expect(
        p2lA.rows
          .filter(
            (r) =>
              r.settingKind === "connector" ||
              r.settingKind === "machine_connector",
          )
          .map((r) => r.key),
      ).toEqual([
        "conn:same-name",
        "xconn:claude::same-name",
        "xconn:codex::same-name",
        "conn:z-conn",
        "conn:ä-conn",
      ]);
      expect(
        p2lA.rows
          .filter((r) => r.settingKind === "model_provider")
          .map((r) => r.key),
      ).toEqual(["mprov:opencode::z-mp", "mprov:opencode::ä-mp"]);
    } finally {
      localeSpy.mockRestore();
    }
  });

  it("reads only own properties of sourceDeclarative.variables so prototype keys like constructor serialize cleanly", () => {
    const destOnlyCtor = makeCloudSnapshot({
      kind: "team",
      environmentId: "env-team",
      label: "Acme",
      teamId: "team-1",
      hostCount: 1,
      items: [
        {
          kind: "variable",
          key: "constructor",
          os: "any",
          value: { value: "dest-ctor" },
        },
      ],
    });

    const gainPlan = parsePlan(
      computeMovePlan(
        makeDeclarative({ variables: {} }),
        destOnlyCtor,
        makeContext({ direction: "local_to_team" }),
      ),
    );
    expect(gainPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "gain",
        settingKind: "variable",
        key: "var:constructor",
        before: null,
        after: "dest-ctor",
      }),
    );
    expect(() => canonicalJsonStringify(gainPlan)).not.toThrow();

    // Matching own empty string `""` for `constructor` => `same`
    const destEmptyCtor = makeCloudSnapshot({
      kind: "team",
      environmentId: "env-team",
      label: "Acme",
      teamId: "team-1",
      hostCount: 1,
      items: [
        {
          kind: "variable",
          key: "constructor",
          os: "any",
          value: { value: "" },
        },
      ],
    });
    const ownEmptySource: Record<string, string> = {};
    Object.defineProperty(ownEmptySource, "constructor", {
      value: "",
      enumerable: true,
      configurable: true,
      writable: true,
    });
    const samePlan = parsePlan(
      computeMovePlan(
        makeDeclarative({ variables: ownEmptySource }),
        destEmptyCtor,
        makeContext({ direction: "local_to_team" }),
      ),
    );
    expect(samePlan.rows).toContainEqual(
      expect.objectContaining({
        category: "same",
        settingKind: "variable",
        key: "var:constructor",
        before: "",
        after: "",
      }),
    );
    expect(() => canonicalJsonStringify(samePlan)).not.toThrow();

    // Differing own string (`""` vs `"dest-ctor"`) for `constructor` => `replaced`
    const replacedPlan = parsePlan(
      computeMovePlan(
        makeDeclarative({ variables: ownEmptySource }),
        destOnlyCtor,
        makeContext({ direction: "local_to_team" }),
      ),
    );
    expect(replacedPlan.rows).toContainEqual(
      expect.objectContaining({
        category: "replaced",
        settingKind: "variable",
        key: "var:constructor",
        before: "",
        after: "dest-ctor",
      }),
    );
    expect(() => canonicalJsonStringify(replacedPlan)).not.toThrow();
  });
});

describe("computeMovePlan — Claude Code env override key forms", () => {
  const envOverrideItem = (
    key: string,
    os: "any" | "linux" | "macos",
    revision: string | null,
    value: string,
  ): MoveCloudEnvironmentSnapshot["items"][number] => ({
    kind: "env_override",
    key,
    os,
    value: { value },
    ...(revision !== null ? { revision } : {}),
  });

  const laterMoveToPersonal = (
    source: HostEffectiveDeclarativeSettings,
    items: MoveCloudEnvironmentSnapshot["items"],
  ): MovePlan =>
    parsePlan(
      computeMovePlan(
        source,
        makeCloudSnapshot({ hostCount: 2, items }),
        makeContext({ direction: "local_to_personal" }),
      ),
    );

  it("projects a legacy claude-code:X row onto the claude harness without a claude-code harness or an Off to On row", () => {
    const plan = laterMoveToPersonal(
      makeDeclarative({ providerEnabled: { claude: true } }),
      [envOverrideItem("claude-code:DEST_ONLY", "any", null, "d")],
    );

    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        category: "gain",
        key: "penv:claude::DEST_ONLY",
        harnessId: "claude",
        after: "d",
      }),
    );
    expect(plan.rows.filter((r) => r.harnessId === "claude-code")).toEqual([]);
    expect(
      plan.rows.filter((r) => r.settingKind === "provider_enabled"),
    ).toEqual([]);
  });

  it("chooses between claude:X and claude-code:X rows by own OS, then revision, then claude:", () => {
    const plan = laterMoveToPersonal(
      makeDeclarative({ providerEnabled: { claude: true } }),
      [
        envOverrideItem("claude:OS_VAR", "any", "9", "canonical-any"),
        envOverrideItem("claude-code:OS_VAR", "linux", "1", "legacy-linux"),
        envOverrideItem("claude:OTHER_OS", "macos", "9", "canonical-macos"),
        envOverrideItem("claude-code:OTHER_OS", "any", "1", "legacy-any"),
        envOverrideItem("claude:REV_VAR", "any", "2", "canonical-older"),
        envOverrideItem("claude-code:REV_VAR", "any", "10", "legacy-newer"),
        envOverrideItem("claude-code:TIE_VAR", "any", "4", "legacy"),
        envOverrideItem("claude:TIE_VAR", "any", "4", "canonical"),
      ],
    );

    const gains = Object.fromEntries(
      plan.rows
        .filter(
          (r) => r.category === "gain" && r.settingKind === "provider_env",
        )
        .map((r) => [r.key, r.after]),
    );
    expect(gains).toEqual({
      "penv:claude::OS_VAR": "legacy-linux",
      "penv:claude::OTHER_OS": "legacy-any",
      "penv:claude::REV_VAR": "legacy-newer",
      "penv:claude::TIE_VAR": "canonical",
    });
  });

  it("plans every moved variable as claude:NAME and lets claude beat a legacy claude-code entry of the same name", () => {
    const plan = laterMoveToPersonal(
      makeDeclarative({
        providerEnabled: { claude: true },
        providerEnvOverrides: {
          "claude-code": { LEGACY_SRC: "legacy-only", BOTH: "legacy" },
          claude: { NEW_SRC: "canonical-only", BOTH: "canonical" },
        },
      }),
      [],
    );

    const puts = plan.operations.flatMap((op) =>
      op.op === "put_environment_item" && op.kind === "env_override"
        ? [{ key: op.key, os: op.os, value: op.value }]
        : [],
    );
    expect(puts).toHaveLength(3);
    expect(puts).toContainEqual({
      key: "claude:BOTH",
      os: "any",
      value: { value: "canonical" },
    });
    expect(puts).toContainEqual({
      key: "claude:LEGACY_SRC",
      os: "any",
      value: { value: "legacy-only" },
    });
    expect(puts).toContainEqual({
      key: "claude:NEW_SRC",
      os: "any",
      value: { value: "canonical-only" },
    });
    expect(plan.rows.filter((r) => r.harnessId === "claude-code")).toEqual([]);
  });

  it("lets a stored host override beat environment rows of either form, even ones with a higher revision", () => {
    const plan = parsePlan(
      computeMovePlan(
        null,
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: null,
          sourceEnvironmentLabel: "Acme",
          sourceTeamId: null,
          sourceOnline: false,
          storedSourceTeamSnapshot: {
            environment: makeCloudSnapshot({
              kind: "team",
              environmentId: "env-team-stored",
              label: "Acme",
              teamId: "team-stored",
              hostCount: 2,
              items: [
                envOverrideItem(
                  "claude:LEGACY_HOST",
                  "any",
                  "99",
                  "env-canonical",
                ),
                envOverrideItem(
                  "claude-code:LEGACY_HOST",
                  "linux",
                  "50",
                  "env-legacy",
                ),
                envOverrideItem(
                  "claude:CANONICAL_HOST",
                  "any",
                  "5",
                  "env-canonical",
                ),
                envOverrideItem(
                  "claude-code:CANONICAL_HOST",
                  "linux",
                  "70",
                  "env-legacy",
                ),
                envOverrideItem("claude:ENV_ONLY", "any", "2", "env-canonical"),
                envOverrideItem(
                  "claude-code:ENV_ONLY",
                  "any",
                  "10",
                  "env-legacy",
                ),
              ],
            }),
            hostOverrides: [
              {
                kind: "host_env_override",
                key: "claude-code:LEGACY_HOST",
                value: { value: "host-legacy-key" },
              },
              {
                kind: "host_env_override",
                key: "claude:CANONICAL_HOST",
                value: { value: "host-canonical-key" },
              },
            ],
          },
        }),
      ),
    );

    const departing = Object.fromEntries(
      plan.rows
        .filter(
          (r) => r.category === "depart" && r.settingKind === "provider_env",
        )
        .map((r) => [r.key, r.before]),
    );
    expect(departing).toEqual({
      "penv:claude::LEGACY_HOST": "host-legacy-key",
      "penv:claude::CANONICAL_HOST": "host-canonical-key",
      "penv:claude::ENV_ONLY": "env-legacy",
    });
  });

  it("personal_to_local: merges a legacy claude-code map beneath claude and leaves no claude-code entry behind", () => {
    const plan = parsePlan(
      computeMovePlan(
        makeDeclarative({
          providerEnabled: { claude: true },
          providerEnvOverrides: {
            "claude-code": { LEGACY_ONLY: "legacy-only", BOTH: "legacy" },
            claude: { BOTH: "canonical", CANONICAL_ONLY: "canonical-only" },
          },
        }),
        null,
        makeContext({
          direction: "personal_to_local",
          sourceEnvironmentId: "env-personal",
          isThisHost: true,
        }),
      ),
    );

    const materialize = plan.operations.find(
      (op) => op.op === "materialize_local_settings",
    );
    expect(materialize?.op).toBe("materialize_local_settings");
    if (materialize?.op === "materialize_local_settings") {
      expect(materialize.declarative.providerEnvOverrides).toEqual({
        claude: {
          LEGACY_ONLY: "legacy-only",
          BOTH: "canonical",
          CANONICAL_ONLY: "canonical-only",
        },
      });
    }
    expect(
      plan.rows
        .filter((r) => r.settingKind === "provider_env")
        .map((r) => `${r.key}=${r.before}`),
    ).toEqual([
      "penv:claude::BOTH=canonical",
      "penv:claude::CANONICAL_ONLY=canonical-only",
      "penv:claude::LEGACY_ONLY=legacy-only",
    ]);
  });
});

describe("move choices for host-local settings", () => {
  it("offers a keep operation only for a replaced Personal variable or provider environment value", () => {
    const source = makeDeclarative({
      variables: { SHARED: "" },
      providerEnvOverrides: {
        "claude-code": { TOKEN: "Unset", CLEARED: null, REPLACED: null },
      },
    });
    const destination = makeCloudSnapshot({
      kind: "personal",
      items: [
        {
          kind: "variable",
          key: "SHARED",
          os: "any",
          value: { value: "personal" },
        },
        {
          kind: "env_override",
          key: "claude:TOKEN",
          os: "any",
          value: { value: "personal-token" },
        },
        {
          kind: "env_override",
          key: "claude:REPLACED",
          os: "linux",
          value: { value: "" },
        },
      ],
    });
    const plan = parsePlan(
      computeMovePlan(source, destination, makeContext({})),
    );
    const variable = "replaced:var:SHARED";
    const providerEnv = "replaced:penv:claude::TOKEN";
    expect(plan.choosableRowIds).toEqual([variable, providerEnv]);
    expect(keepMoveRowOperation(plan, source, variable)).toMatchObject({
      kind: "variable",
      key: "SHARED",
      value: { value: "" },
    });
    expect(keepMoveRowOperation(plan, source, providerEnv)).toMatchObject({
      kind: "env_override",
      key: "claude:TOKEN",
      value: { value: "Unset" },
    });
    expect(
      keepMoveRowOperation(plan, source, "replaced:var:UNKNOWN"),
    ).toBeNull();
    expect(
      plan.rows.find((row) => row.key === "penv:claude::REPLACED"),
    ).toMatchObject({
      category: "replaced",
      before: "Unset",
      after: "",
    });
    expect(
      plan.rows.find((row) => row.key === "penv:claude::CLEARED"),
    ).toMatchObject({
      category: "stay",
      before: "Unset",
      after: "Unset",
    });
  });
});

describe("released managed plans and CLI edge cases", () => {
  it("keeps the managed-only plan hash from the released planner", () => {
    const source = makeDeclarative({
      providerEnabled: { claude: true, codex: true },
      cliSelections: {
        claude: { selection: "bundled", path: null, pinnedVersion: null },
        codex: { selection: "bundled", path: null, pinnedVersion: null },
      },
    });
    const plan = parsePlan(
      computeMovePlan(
        source,
        makeCloudSnapshot({ hostCount: 1 }),
        makeContext({}),
      ),
    );

    expect(plan.planHash).toBe(
      "ea4427835b933032257da0634a9f6c2f9255aecb2f110a349e5322bb5b22011d",
    );
  });

  it("keeps only the selected installed CLI for a disabled provider on a move to a team", () => {
    const plan = parsePlan(
      computeMovePlan(
        makeDeclarative({
          cliSelections: {
            antigravity: {
              selection: "custom",
              path: "/opt/agy/bin/agy",
              pinnedVersion: null,
            },
            hermes: { selection: "path", path: null, pinnedVersion: null },
            claude: {
              selection: "bundled",
              path: null,
              pinnedVersion: null,
              customPaths: ["/opt/claude/custom-a", "/opt/claude/custom-b"],
            },
            cursor: {
              selection: "custom",
              path: "/opt/cursor/custom",
              pinnedVersion: null,
              customPaths: ["/opt/cursor/other"],
            },
          },
        }),
        makeCloudSnapshot({
          kind: "team",
          label: "Team",
          teamId: "team-a",
          environmentId: "env-team",
          items: [
            {
              kind: "provider_enabled",
              key: "cursor",
              os: "any",
              value: { enabled: false },
            },
          ],
        }),
        makeContext({ direction: "local_to_team" }),
      ),
    );
    expect(
      plan.rows.find((row) => row.key === "cli:antigravity"),
    ).toMatchObject({
      category: "replaced",
      before: "/opt/agy/bin/agy",
      after: "Managed",
    });
    expect(plan.rows.find((row) => row.key === "cli:cursor")).toMatchObject({
      category: "stay",
      after: "/opt/cursor/custom",
    });
    expect(
      plan.operations.filter((op) => op.op === "put_host_override"),
    ).toEqual([
      expect.objectContaining({
        kind: "cli_path",
        key: "cursor",
        value: {
          selection: "custom",
          path: "/opt/cursor/custom",
        },
      }),
    ]);
    expect(plan.operations).not.toContainEqual(
      expect.objectContaining({
        op: "put_environment_item",
        kind: "provider_enabled",
        key: "cursor",
      }),
    );
  });

  it.each([
    ["local_to_team", "team", "env-team", "team-a"],
    ["personal_to_team", "team", "env-team", "team-a"],
    ["team_to_team", "team", "env-team-dest", "team-b"],
    ["team_to_personal", "personal", "env-personal", null],
    ["local_to_personal", "personal", "env-personal", null],
  ] as const)(
    "%s carries custom CLI paths only where the direction allows them",
    (direction, kind, environmentId, teamId) => {
      const savedPaths = ["/opt/claude/custom-a", "/opt/claude/custom-b"];
      const destination = makeCloudSnapshot({
        kind,
        label: kind === "team" ? "Team B" : "Personal",
        environmentId,
        teamId,
        hostCount: 1,
      });
      const context = makeContext({
        direction,
        sourceEnvironmentId:
          direction === "team_to_team" || direction === "team_to_personal"
            ? "env-team-source"
            : direction === "personal_to_team"
              ? "env-personal-source"
              : null,
        sourceTeamId:
          direction === "team_to_team" || direction === "team_to_personal"
            ? "team-a"
            : null,
      });
      const makePlan = (selection: "bundled" | "custom") =>
        parsePlan(
          computeMovePlan(
            makeDeclarative({
              cliSelections: {
                claude: {
                  selection,
                  path: selection === "custom" ? savedPaths[0] : null,
                  pinnedVersion: null,
                  customPaths: savedPaths,
                },
              },
            }),
            destination,
            context,
          ),
        );
      const cliOperations = (selection: "bundled" | "custom") =>
        makePlan(selection).operations.filter(
          (operation) =>
            operation.op === "put_host_override" &&
            operation.kind === "cli_path",
        );

      if (direction === "local_to_personal") {
        expect(cliOperations("bundled")).toEqual([
          expect.objectContaining({
            key: "claude",
            value: { selection: "inherit", customPaths: savedPaths },
          }),
        ]);
        expect(cliOperations("custom")).toEqual([
          expect.objectContaining({
            key: "claude",
            value: {
              selection: "custom",
              path: savedPaths[0],
              customPaths: savedPaths,
            },
          }),
        ]);
      } else {
        expect(cliOperations("bundled")).toEqual([]);
        expect(cliOperations("custom")).toEqual([
          expect.objectContaining({
            key: "claude",
            value: { selection: "custom", path: savedPaths[0] },
          }),
        ]);
      }
    },
  );
});

describe("choice hashing, toggled providers, and unmanaged CLI telemetry", () => {
  it("shows one managed replacement for Antigravity on PATH when an older host reports no managed build", () => {
    const source = makeHostSnapshot(
      {
        providerEnabled: { antigravity: true },
        cliSelections: {
          antigravity: { selection: "path", path: null, pinnedVersion: null },
        },
      },
      { unmanagedHarnessIds: ["antigravity"] },
      {
        hostId: "host-1",
        hostOs: "linux",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        sharingGeneration: 0,
      },
    );
    const plan = parsePlan(
      computeMovePlan(
        source,
        makeCloudSnapshot({ kind: "team", label: "Team", teamId: "team-a" }),
        makeContext({ direction: "local_to_team", sourceHostOs: "linux" }),
      ),
    );
    const cliRows = plan.rows.filter((row) => row.key === "cli:antigravity");
    expect(cliRows).toEqual([
      expect.objectContaining({
        category: "replaced",
        before: "PATH",
        after: "Managed",
      }),
    ]);
    expect(
      plan.operations.some(
        (operation) =>
          operation.op === "put_host_override" &&
          operation.kind === "cli_path" &&
          operation.key === "antigravity",
      ),
    ).toBe(false);
  });

  it("hashes offered choices while leaving an empty choice list hash-stable", () => {
    const source = makeDeclarative({ variables: { SHARED: "local" } });
    const destination = makeCloudSnapshot({
      items: [
        {
          kind: "variable",
          key: "SHARED",
          os: "any",
          value: { value: "personal" },
        },
      ],
    });
    const withChoice = parsePlan(
      computeMovePlan(
        source,
        destination,
        makeContext({ direction: "local_to_personal" }),
      ),
    );
    expect(withChoice.choosableRowIds).toEqual(["replaced:var:SHARED"]);
    const { choosableRowIds: _choices, ...withoutChoiceField } = withChoice;
    expect(computeMovePlanHash(withoutChoiceField)).not.toBe(
      withChoice.planHash,
    );

    const noChoice = parsePlan(
      computeMovePlan(
        makeDeclarative({ variables: { SAME: "v" } }),
        makeCloudSnapshot({
          items: [
            { kind: "variable", key: "SAME", os: "any", value: { value: "v" } },
          ],
        }),
        makeContext({ direction: "local_to_personal" }),
      ),
    );
    expect(noChoice.choosableRowIds).toEqual([]);
    const { choosableRowIds: _empty, ...legacy } = noChoice;
    expect(computeMovePlanHash(legacy)).toBe(noChoice.planHash);
  });

  it.each([true, false])(
    "shows variable conflicts with destination enabled=%s, suppressing other children",
    (enabled) => {
      const source = makeDeclarative({
        providerEnabled: { claude: !enabled },
        cliSelections: {
          claude: { selection: "bundled", path: null, pinnedVersion: null },
        },
        autoJudge: { claude: "provider" },
        providerOptions: { claude: { nativeMemory: false } },
        providerEnvOverrides: { claude: { TOKEN: "local" } },
      });
      const destination = (kind: "personal" | "team") =>
        makeCloudSnapshot({
          kind,
          label: kind === "personal" ? "Personal" : "Team",
          teamId: kind === "team" ? "team-a" : null,
          items: [
            {
              kind: "provider_enabled",
              key: "claude",
              os: "any",
              value: { enabled },
            },
            {
              kind: "env_override",
              key: "claude:TOKEN",
              os: "any",
              value: { value: "cloud" },
            },
          ],
        });
      const personal = parsePlan(
        computeMovePlan(
          source,
          destination("personal"),
          makeContext({ direction: "local_to_personal" }),
        ),
      );
      expect(
        personal.rows.find((row) => row.key === "penv:claude::TOKEN"),
      ).toMatchObject({
        category: "replaced",
        before: "local",
        after: "cloud",
      });
      expect(personal.choosableRowIds).toContain("replaced:penv:claude::TOKEN");
      expect(
        personal.rows
          .filter((row) => row.category === "replaced")
          .map((row) => row.key),
      ).toEqual(["pon:claude", "penv:claude::TOKEN"]);

      const team = parsePlan(
        computeMovePlan(
          source,
          destination("team"),
          makeContext({ direction: "local_to_team" }),
        ),
      );
      expect(
        team.rows.find((row) => row.key === "penv:claude::TOKEN"),
      ).toMatchObject({ category: "replaced" });
      expect(team.choosableRowIds).toEqual([]);
    },
  );

  it("leaves Amp on its default PATH without a managed build, and retains custom paths", () => {
    const snapshot = makeHostSnapshot(
      {
        cliSelections: {
          amp: { selection: "path", path: null, pinnedVersion: null },
        },
      },
      {},
      {
        hostId: "host-1",
        hostOs: "windows",
        bindingKind: "local",
        environmentId: null,
        teamId: null,
        sharingGeneration: 0,
      },
    );
    const dest = makeCloudSnapshot({});
    const context = makeContext({ sourceHostOs: "windows" });
    const source = {
      ...snapshot,
      telemetry: { ...snapshot.telemetry, unmanagedHarnessIds: ["amp"] },
    };
    const plan = parsePlan(computeMovePlan(source, dest, context));
    expect(plan.rows.find((row) => row.key === "cli:amp")).toMatchObject({
      category: "same",
      before: "PATH",
      after: "PATH",
    });
    expect(
      plan.operations.some(
        (op) => op.op === "put_host_override" && op.kind === "cli_path",
      ),
    ).toBe(false);
    const legacy = computeMovePlan(snapshot, dest, context);
    expect(legacy.operations).toContainEqual(
      expect.objectContaining({
        op: "put_host_override",
        kind: "cli_path",
        key: "amp",
      }),
    );
    const customPaths = ["C:/local/amp.exe", "C:/other/amp.exe"];
    const custom = makeHostSnapshot(
      {
        cliSelections: {
          amp: {
            selection: "custom",
            path: "C:/local/amp.exe",
            pinnedVersion: null,
            customPaths,
          },
        },
      },
      source.telemetry,
      { ...source, teamId: null },
    );
    expect(computeMovePlan(custom, dest, context).operations).toContainEqual(
      expect.objectContaining({
        op: "put_host_override",
        kind: "cli_path",
        key: "amp",
        value: { selection: "custom", path: "C:/local/amp.exe", customPaths },
      }),
    );
  });

  it.each(["personal", "team"] as const)(
    "shows the manual Team connector lost on a move to %s",
    (kind) => {
      const source = makeDeclarative({
        mcpServers: [
          {
            scope: "machine_only",
            harnessId: "claude",
            name: "manual-local",
            sourceLabel: "host_override",
            transport: "stdio",
            command: "/usr/local/bin/manual-mcp",
            args: [],
            enabled: true,
          },
        ],
      });
      const plan = parsePlan(
        computeMovePlan(
          source,
          makeCloudSnapshot({
            kind,
            label: kind === "team" ? "Design" : "Personal",
            teamId: kind === "team" ? "team-design" : null,
          }),
          makeContext({
            direction: kind === "team" ? "team_to_team" : "team_to_personal",
            sourceEnvironmentId: "env-team-source",
            sourceTeamId: "team-source",
          }),
        ),
      );
      expect(
        plan.rows.find((row) => row.key === "xconn:claude::manual-local"),
      ).toMatchObject({
        category: "replaced",
        label: "Claude Code · manual-local",
        before: "On",
        after: kind === "team" ? "Not in Design" : "Not in Personal",
      });
      expect(plan.choosableRowIds).toEqual([]);
      expect(plan.operations.some((op) => op.op === "put_host_override")).toBe(
        false,
      );
    },
  );
});

describe("provider variables lost when the destination turns on a provider", () => {
  const source = makeDeclarative({
    providerEnabled: { claude: false },
    providerEnvOverrides: { claude: { TEAM_ONLY: "configured" } },
  });

  it("shows a source-only value lost when a provider turns on for Team without offering a keep choice", () => {
    const plan = parsePlan(
      computeMovePlan(
        source,
        makeCloudSnapshot({
          kind: "team",
          label: "Team",
          teamId: "team-a",
          items: [
            {
              kind: "provider_enabled",
              key: "claude",
              os: "any",
              value: { enabled: true },
            },
          ],
        }),
        makeContext({ direction: "local_to_team" }),
      ),
    );
    expect(
      plan.rows.find((row) => row.key === "penv:claude::TEAM_ONLY"),
    ).toMatchObject({
      category: "replaced",
      before: "configured",
      after: "Not in Team",
    });
    expect(plan.choosableRowIds).toEqual([]);
  });

  it("shows a source-only value lost from Team to Personal without offering a keep choice", () => {
    const plan = parsePlan(
      computeMovePlan(
        source,
        makeCloudSnapshot({ kind: "personal", label: "Personal" }),
        makeContext({
          direction: "team_to_personal",
          sourceEnvironmentId: "env-team-source",
          sourceEnvironmentLabel: "Team",
          sourceTeamId: "team-a",
        }),
      ),
    );
    expect(
      plan.rows.find((row) => row.key === "penv:claude::TEAM_ONLY"),
    ).toMatchObject({
      category: "replaced",
      before: "configured",
      after: "Not in Personal",
    });
    expect(plan.choosableRowIds).toEqual([]);
  });
});

describe("Team boundary CLI and provider defaults", () => {
  it("lists lost CLI selections, pin and provider variables on Team → Local", () => {
    const source = makeHostSnapshot(
      {
        providerEnabled: {
          claude: true,
          codex: true,
          cursor: true,
          opencode: false,
          amp: false,
          antigravity: false,
        },
        cliSelections: {
          amp: { selection: "path", path: null, pinnedVersion: null },
          antigravity: {
            selection: "bundled",
            path: null,
            pinnedVersion: null,
            customPaths: ["/opt/saved"],
          },
          claude: { selection: "path", path: null, pinnedVersion: null },
          cursor: {
            selection: "custom",
            path: "/opt/cursor/bin/cursor",
            pinnedVersion: null,
            customPaths: ["/opt/cursor/bin/cursor"],
          },
          opencode: {
            selection: "bundled",
            path: null,
            pinnedVersion: null,
            line: 2,
          },
          codex: {
            selection: "bundled",
            path: null,
            pinnedVersion: "1.4.0",
          },
        },
        providerEnvOverrides: {
          claude: { CLEARED: null, TEAM_ONLY: "actual-value" },
        },
      },
      { unmanagedHarnessIds: ["amp"] },
      {
        hostId: "host-1",
        hostOs: "linux",
        bindingKind: "team",
        environmentId: "env-team",
        teamId: "team-a",
        sharingGeneration: 1,
      },
    );
    const plan = parsePlan(
      computeMovePlan(
        source,
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: "env-team",
          sourceTeamId: "team-a",
        }),
      ),
    );
    expect(plan.rows.some((row) => row.key === "cli:amp")).toBe(false);
    expect(plan.rows.some((row) => row.key === "cli:antigravity")).toBe(false);
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "cli:claude",
        category: "depart",
        before: "PATH",
        after: null,
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "cli:cursor",
        category: "depart",
        before: "/opt/cursor/bin/cursor",
        after: null,
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "cli:opencode",
        category: "depart",
        before: "Managed · 2.x",
        after: null,
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "cli:codex",
        category: "depart",
        before: "Managed · 1.4.0",
        after: null,
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "penv:claude::CLEARED",
        category: "depart",
        before: "Unset",
        after: null,
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "penv:claude::TEAM_ONLY",
        category: "depart",
        before: "actual-value",
        after: null,
      }),
    );
  });

  it("predicts provider switches from keys and sign-ins across team boundaries", () => {
    const source = makeDeclarative({
      providerEnabled: {
        cursor: false,
        kilocode: true,
        opencode: true,
        amp: true,
        kiro: true,
        traycer: true,
        droid: true,
      },
      providerAccounts: [
        { harnessId: "amp", label: "own", shared: false },
        { harnessId: "kiro", label: "shared", shared: true },
        { harnessId: "traycer", label: "own", shared: false },
      ],
      providerEnvOverrides: { opencode: { OPENAI_API_KEY: "source" } },
      cliSelections: {
        opencode: {
          selection: "bundled",
          path: null,
          pinnedVersion: null,
          line: 1,
        },
      },
    });
    const routes = [
      ["local_to_team", null, null],
      ["personal_to_team", "env-personal", null],
      ["team_to_personal", "env-team", "team-a"],
      ["team_to_team", "env-team", "team-a"],
    ] as const;
    for (const [direction, sourceEnvironmentId, sourceTeamId] of routes) {
      const personal = direction === "team_to_personal";
      const plan = parsePlan(
        computeMovePlan(
          source,
          makeCloudSnapshot({
            kind: personal ? "personal" : "team",
            teamId: personal ? null : "team-dest",
            environmentId: "env-dest",
            items: [
              {
                kind: "provider_options",
                key: "cursor",
                os: "any",
                value: { nativeSubagents: false },
              },
              {
                kind: "env_override",
                key: "cursor:NEW",
                os: "any",
                value: { value: "destination" },
              },
              {
                kind: "provider_enabled",
                key: "droid",
                os: "any",
                value: { enabled: false },
              },
            ],
            providerKeys: [
              { harnessId: "cursor", label: "cursor-key" },
              { harnessId: "opencode" },
              { harnessId: "droid" },
            ],
          }),
          makeContext({ direction, sourceEnvironmentId, sourceTeamId }),
        ),
      );
      const row = (key: string) => plan.rows.find((r) => r.key === key);
      expect(row("pon:kilocode")).toMatchObject({
        category: "replaced",
        before: "On",
        after:
          direction === "personal_to_team"
            ? "On only if signed in on this computer"
            : "Off",
      });
      expect(row("pon:cursor")).toMatchObject({
        category: "replaced",
        before: "Off",
        after: "On",
      });
      expect(row("acct:cursor")).toMatchObject({
        category: "gain",
        after: "cursor-key",
      });
      expect(row("poptions:cursor")).toMatchObject({ category: "gain" });
      expect(row("penv:cursor::NEW")).toMatchObject({ category: "gain" });
      for (const id of ["amp", "kiro", "opencode", "traycer", "droid"])
        expect(row(`pon:${id}`)).toMatchObject({
          category: "replaced",
          before: "On",
          after: "Off",
        });
      expect(plan.rows.filter((r) => r.key === "cli:opencode")).toMatchObject([
        { category: "replaced", before: "Managed · 1.x", after: "Managed" },
      ]);
    }
  });

  it("retains local modes on a later Personal join and shows a newly supplied stored key", () => {
    const source = makeDeclarative({
      providerEnabled: { opencode: true, cursor: false },
    });
    const plan = computeMovePlan(
      source,
      makeCloudSnapshot({
        hostCount: 2,
        providerKeys: [{ harnessId: "cursor" }],
      }),
      makeContext({}),
    );
    expect(plan.rows.some((row) => row.key === "pon:opencode")).toBe(false);
    expect(plan.rows.find((row) => row.key === "pon:cursor")).toMatchObject({
      before: "Off",
      after: "On",
    });
  });

  it("drops only an OpenCode env-backed key when the provider turns on, retaining config/native controls and honoring a replacement key", () => {
    const source = makeDeclarative({
      providerEnabled: { opencode: false },
      providerEnvOverrides: {
        opencode: { OPENAI_API_KEY: "configured-openai-key" },
      },
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "openai",
          origin: "local_native",
          sourceKind: "env",
          hidden: false,
        },
        {
          harnessId: "opencode",
          modelProviderId: "anthropic",
          origin: "local_native",
          sourceKind: "config",
          hidden: false,
        },
        {
          harnessId: "opencode",
          modelProviderId: "native",
          origin: "local_native",
          hidden: false,
        },
      ],
    });
    const team = (
      items: MoveCloudEnvironmentSnapshot["items"],
    ): MoveCloudEnvironmentSnapshot =>
      makeCloudSnapshot({
        kind: "team",
        teamId: "team-a",
        label: "Destination",
        items: [
          {
            kind: "provider_enabled",
            key: "opencode",
            os: "any",
            value: { enabled: true },
          },
          ...items,
        ],
      });
    const plan = parsePlan(
      computeMovePlan(
        source,
        team([]),
        makeContext({ direction: "local_to_team" }),
      ),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "penv:opencode::OPENAI_API_KEY",
        category: "replaced",
        before: "configured-openai-key",
        after: "Not in Destination",
      }),
    );
    expect(plan.rows.some((row) => row.key === "xmprov:opencode::openai")).toBe(
      false,
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "xmprov:opencode::anthropic",
        category: "stay",
      }),
    );
    expect(plan.rows).toContainEqual(
      expect.objectContaining({
        key: "xmprov:opencode::native",
        category: "stay",
      }),
    );

    const replacedKey = parsePlan(
      computeMovePlan(
        source,
        team([
          {
            kind: "env_override",
            key: "opencode:OPENAI_API_KEY",
            os: "any",
            value: { value: "team-openai-key" },
          },
        ]),
        makeContext({ direction: "local_to_team" }),
      ),
    );
    expect(replacedKey.rows).toContainEqual(
      expect.objectContaining({
        key: "penv:opencode::OPENAI_API_KEY",
        category: "replaced",
        before: "configured-openai-key",
        after: "team-openai-key",
      }),
    );
    expect(replacedKey.rows).toContainEqual(
      expect.objectContaining({
        key: "xmprov:opencode::openai",
        category: "stay",
      }),
    );
  });

  it("lists lost clears with and without a destination value", () => {
    const source = makeDeclarative({
      providerEnvOverrides: { claude: { CLEARED: null, REPLACED: null } },
    });
    const destination = makeCloudSnapshot({
      kind: "team",
      label: "Team",
      teamId: "team-a",
      items: [
        {
          kind: "env_override",
          key: "claude:REPLACED",
          os: "any",
          value: { value: "team-value" },
        },
      ],
    });
    const plan = computeMovePlan(
      source,
      destination,
      makeContext({ direction: "local_to_team" }),
    );
    expect(
      plan.rows.filter((r) => r.settingKind === "provider_env"),
    ).toMatchObject([
      {
        key: "penv:claude::CLEARED",
        category: "replaced",
        before: "Unset",
        after: "Not in Team",
      },
      {
        key: "penv:claude::REPLACED",
        category: "replaced",
        before: "Unset",
        after: "team-value",
      },
    ]);
  });

  it("matches mixed-case OpenAI key names only on Windows for env-backed OpenCode retention", () => {
    const source = makeDeclarative({
      providerEnabled: { opencode: false },
      providerEnvOverrides: { opencode: { OPENAI_API_KEY: "configured-key" } },
      modelProviders: [
        {
          harnessId: "opencode",
          modelProviderId: "openai",
          origin: "local_native",
          sourceKind: "env",
          hidden: false,
        },
      ],
    });
    const destination = makeCloudSnapshot({
      kind: "team",
      teamId: "team-a",
      items: [
        {
          kind: "provider_enabled",
          key: "opencode",
          os: "any",
          value: { enabled: true },
        },
        {
          kind: "env_override",
          key: "opencode:openai_api_key",
          os: "any",
          value: { value: "replacement-key" },
        },
      ],
    });
    const plan = (sourceHostOs: "linux" | "windows"): MovePlan =>
      parsePlan(
        computeMovePlan(
          source,
          destination,
          makeContext({ direction: "local_to_team", sourceHostOs }),
        ),
      );
    expect(plan("windows").rows).toContainEqual(
      expect.objectContaining({
        key: "xmprov:opencode::openai",
        category: "stay",
      }),
    );
    expect(
      plan("linux").rows.some((row) => row.key === "xmprov:opencode::openai"),
    ).toBe(false);
  });
});

describe("provider state changes across all Team boundaries", () => {
  const cases = (
    [
      "local_to_team",
      "personal_to_team",
      "team_to_team",
      "team_to_personal",
      "team_to_local",
    ] as const
  ).flatMap((direction) =>
    [false, true].flatMap((sourceOn) =>
      (direction === "team_to_local" ? [false] : [false, true]).map(
        (destinationOn) => ({
          direction,
          sourceOn,
          destinationOn,
        }),
      ),
    ),
  );

  it.each(cases)(
    "$direction source=$sourceOn destination=$destinationOn has one row per difference",
    ({ direction, sourceOn, destinationOn }) => {
      const declarative = makeDeclarative({
        providerEnabled: {
          kilocode: sourceOn,
          claude: sourceOn,
          opencode: sourceOn,
          kiro: false,
        },
        providerAccounts: [
          { harnessId: "kilocode", label: "source-account", shared: false },
        ],
        cliSelections: {
          claude: { selection: "path", path: null, pinnedVersion: null },
          opencode: {
            selection: "bundled",
            path: null,
            pinnedVersion: null,
            line: 2,
          },
          kilocode: {
            selection: "custom",
            path: "/opt/kilocode",
            pinnedVersion: null,
          },
        },
        providerOptions: { kilocode: { nativeSubagents: false } },
        autoJudge: { kilocode: "provider" },
        variables: { MATRIX_GLOBAL: "source" },
        providerEnvOverrides: {
          kiro: { OFF_ONLY: "old" },
          kilocode: { MATRIX_TOKEN: "source-token", CLEARED: null },
        },
        shell: { path: "/bin/zsh", args: ["-l"] },
        mcpServers: [
          {
            scope: "machine_only",
            harnessId: "kilocode",
            name: "manual",
            sourceLabel: "host_override",
            transport: "stdio",
            command: "manual",
            enabled: false,
          },
          {
            scope: "environment",
            name: "matrix-shared",
            transport: "stdio",
            command: "shared-tool",
            enabledByHarness: { kilocode: true },
          },
        ],
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "matrix-cloud",
            origin: "traycer_cloud",
            hidden: false,
          },
        ],
      });
      const meta = {
        hostId: "host-matrix",
        hostOs: "linux" as const,
        bindingKind:
          direction === "local_to_team"
            ? ("local" as const)
            : direction === "personal_to_team"
              ? ("personal" as const)
              : ("team" as const),
        environmentId:
          direction === "local_to_team"
            ? null
            : direction === "personal_to_team"
              ? "env-personal"
              : "env-team",
        teamId: direction.startsWith("team_") ? "team-source" : null,
        sharingGeneration: 1,
      };
      const source = makeHostSnapshot(declarative, {}, meta);
      const toLocal = direction === "team_to_local";
      const personalDestination = direction === "team_to_personal";
      const destination = toLocal
        ? null
        : makeCloudSnapshot({
            kind: personalDestination ? "personal" : "team",
            environmentId: "env-destination",
            teamId: personalDestination ? null : "team-destination",
            items: ["kilocode", "opencode", "claude"].map((key) => ({
              kind: "provider_enabled" as const,
              key,
              os: "any" as const,
              value: { enabled: destinationOn },
            })),
          });
      const plan = parsePlan(
        computeMovePlan(
          source,
          destination,
          makeContext({
            direction,
            sourceEnvironmentId: meta.environmentId,
            sourceTeamId: meta.teamId,
            hostId: meta.hostId,
            skills: {
              before: [{ key: "store:review", name: "Review" }],
              after: [],
            },
          }),
        ),
      );

      // Start with the settings in use. Clearing empties the local store,
      // then only the destination defaults and the planned host writes apply.
      const before = new Map<string, unknown>([
        ["pon:kilocode", sourceOn],
        ["pon:claude", sourceOn],
        ["pon:opencode", sourceOn],
        ["cli:kilocode", "/opt/kilocode"],
        ["cli:claude", "PATH"],
        ["cli:opencode", 2],
        ["poptions:kilocode", declarative.providerOptions.kilocode],
        ["perm:kilocode", declarative.autoJudge.kilocode],
        ["penv:kiro::OFF_ONLY", "old"],
        ["penv:kilocode::MATRIX_TOKEN", "source-token"],
        ["penv:kilocode::CLEARED", null],
        ["var:MATRIX_GLOBAL", "source"],
        ["shell", declarative.shell],
        [
          toLocal ? "acct:kilocode:source-account" : "acct:kilocode",
          "source-account",
        ],
        ["conn:matrix-shared", true],
        ["xconn:kilocode::manual", false],
        ["mprov:opencode::matrix-cloud", true],
        ["skill:store:review", true],
      ]);
      const after = new Map<string, unknown>([
        ["pon:kilocode", destinationOn],
        ["pon:claude", toLocal || destinationOn],
        ["pon:opencode", !toLocal && destinationOn],
      ]);
      for (const op of plan.operations) {
        if (op.op !== "put_host_override") continue;
        if (!op.value || typeof op.value !== "object")
          throw new Error("Missing host value");
        if (op.kind === "cli_path" && "path" in op.value)
          after.set(`cli:${op.key}`, op.value.path);
        else if (op.kind === "host_mcp_server" && "enabled" in op.value)
          after.set(`xconn:${op.key.replace(":", "::")}`, op.value.enabled);
        else throw new Error("Unexpected host write");
      }
      const changed = [...before]
        .filter(([key, value]) => after.get(key) !== value)
        .map(([key]) => key);
      const rows = plan.rows.filter((row) => row.category !== "remote_access");
      expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
      expect(
        rows
          .filter((row) => row.category !== "stay" && row.category !== "same")
          .map((row) => row.key)
          .sort(),
      ).toEqual(changed.sort());
      expect(
        rows
          .filter((row) => row.category === "stay" || row.category === "same")
          .map((row) => row.key)
          .sort(),
      ).toEqual(
        [...before]
          .filter(
            ([key, value]) =>
              !key.startsWith("pon:") && after.get(key) === value,
          )
          .map(([key]) => key)
          .sort(),
      );
    },
  );

  it("uses defaults after clearing even when a profile is listed", () => {
    const source = makeHostSnapshot(
      {
        providerEnabled: { kilocode: true, amp: true, kiro: true },
        providerAccounts: [
          {
            harnessId: "amp",
            label: "profile",
            profileId: "amp-profile",
            shared: false,
          },
          {
            harnessId: "kiro",
            label: "profile",
            profileId: "kiro-profile",
            shared: true,
          },
        ],
      },
      {},
      {
        hostId: "host-signin",
        hostOs: "linux",
        bindingKind: "team",
        environmentId: "env-team",
        teamId: "team-a",
        sharingGeneration: 1,
      },
    );
    const plan = parsePlan(
      computeMovePlan(
        source,
        null,
        makeContext({
          direction: "team_to_local",
          sourceEnvironmentId: "env-team",
          sourceTeamId: "team-a",
        }),
      ),
    );
    const toTeam = computeMovePlan(
      source,
      makeCloudSnapshot({
        kind: "team",
        teamId: "elsewhere",
        environmentId: "next",
      }),
      makeContext({
        direction: "team_to_team",
        sourceEnvironmentId: "env-team",
        sourceTeamId: "team-a",
      }),
    );
    expect(
      toTeam.rows
        .filter((row) => row.settingKind === "provider_enabled")
        .map((row) => row.key)
        .sort(),
    ).toEqual(["pon:amp", "pon:kilocode", "pon:kiro"]);
    for (const id of ["amp", "kilocode", "kiro"])
      expect(plan.rows).toContainEqual(
        expect.objectContaining({
          key: `pon:${id}`,
          category: "depart",
          before: "On",
          after: null,
        }),
      );
  });
});

it("reviews stored and Personal Cursor keys without persisting key telemetry", () => {
  const source = makeDeclarative({ providerEnabled: { cursor: false } });
  const makeSource = (telemetry: Partial<HostEffectiveTelemetry>) =>
    makeHostSnapshot(source, telemetry, {
      hostId: "host-1",
      hostOs: "linux",
      bindingKind: "personal",
      environmentId: "env-personal",
      teamId: null,
      sharingGeneration: 1,
    });
  const context = makeContext({
    direction: "personal_to_team",
    sourceEnvironmentId: "env-personal",
  });
  const destinationWithoutKey = makeCloudSnapshot({
    kind: "team",
    label: "Team",
    environmentId: "env-team",
    teamId: "team-a",
  });
  const oldHost = parsePlan(
    computeMovePlan(makeSource({}), destinationWithoutKey, context),
  );
  const storedComputerKey = parsePlan(
    computeMovePlan(
      makeSource({ storedKeyHarnessIds: ["cursor"] }),
      destinationWithoutKey,
      context,
    ),
  );
  const personalKeyWithoutTeamKey = parsePlan(
    computeMovePlan(
      makeSource({ personalKeyHarnessIds: ["cursor"] }),
      destinationWithoutKey,
      context,
    ),
  );
  const teamWithKey = makeCloudSnapshot({
    kind: "team",
    label: "Team",
    environmentId: "env-team",
    teamId: "team-a",
    providerKeys: [{ harnessId: "cursor" }],
  });
  const personalKey = parsePlan(
    computeMovePlan(
      makeSource({ personalKeyHarnessIds: ["cursor"] }),
      teamWithKey,
      context,
    ),
  );
  const storedWithTeamKey = parsePlan(
    computeMovePlan(
      makeSource({ storedKeyHarnessIds: ["cursor"] }),
      teamWithKey,
      context,
    ),
  );

  expect(oldHost.rows.some((row) => row.key === "acct:cursor")).toBe(false);
  expect(
    storedWithTeamKey.rows.filter((row) => row.key === "acct:cursor"),
  ).toEqual([
    expect.objectContaining({
      category: "replaced",
      before: "API key on this computer",
      after: "API key",
    }),
  ]);
  const telemetryAccountRows = storedComputerKey.rows.filter(
    (row) => row.key === "acct:cursor",
  );
  expect(telemetryAccountRows).toHaveLength(1);
  expect(telemetryAccountRows[0]).toMatchObject({
    category: "replaced",
    settingKind: "provider_account",
    before: "API key on this computer",
    after: "Not in Team",
  });
  expect(personalKey.rows.filter((row) => row.key === "acct:cursor")).toEqual([
    expect.objectContaining({
      category: "replaced",
      settingKind: "provider_account",
      before: "API key from Personal",
      after: "API key",
    }),
  ]);
  expect(
    personalKeyWithoutTeamKey.rows.filter((row) => row.key === "acct:cursor"),
  ).toEqual([
    expect.objectContaining({
      category: "replaced",
      settingKind: "provider_account",
      before: "API key",
      after: "Not in Team",
    }),
  ]);
  for (const plan of [
    storedComputerKey,
    storedWithTeamKey,
    personalKey,
    personalKeyWithoutTeamKey,
  ]) {
    expect(plan.operations).toEqual(oldHost.operations);
    expect(plan.sourceSnapshotHash).toBe(oldHost.sourceSnapshotHash);
  }
});

it("shows when a Personal provider needs this computer's sign-in to stay on in a team", () => {
  const switches = (
    enabled: boolean,
    destination: Partial<MoveCloudEnvironmentSnapshot>,
  ) => {
    const plan = parsePlan(
      computeMovePlan(
        makeDeclarative({
          providerEnabled: Object.fromEntries(
            AMBIENT_AUTH_PROVIDER_IDS.map((id) => [id, enabled]),
          ),
        }),
        makeCloudSnapshot({
          kind: "team",
          label: "Team",
          environmentId: "env-team",
          teamId: "team-a",
          ...destination,
        }),
        makeContext({
          direction: "personal_to_team",
          sourceEnvironmentId: "env-personal",
        }),
      ),
    );
    return plan.rows.filter((row) => row.settingKind === "provider_enabled");
  };

  const undecided = switches(true, {});
  for (const id of AMBIENT_AUTH_PROVIDER_IDS) {
    expect(undecided.filter((row) => row.key === `pon:${id}`)).toMatchObject([
      {
        category: "replaced",
        before: "On",
        after: "On only if signed in on this computer",
      },
    ]);
  }
  expect(switches(false, {})).toEqual([]);
  expect(
    switches(true, {
      providerKeys: [{ harnessId: "cursor" }, { harnessId: "openrouter" }],
      items: [
        {
          kind: "provider_enabled",
          key: "kilocode",
          os: "any",
          value: { enabled: true },
        },
        {
          kind: "provider_enabled",
          key: "huggingface",
          os: "any",
          value: { enabled: false },
        },
      ],
    }),
  ).toMatchObject([
    {
      key: "pon:huggingface",
      category: "replaced",
      before: "On",
      after: "Off",
    },
  ]);
});

it("combines options outside the cleared store with explicit destination options", () => {
  const retained = {
    claudeSessionNameTemplate: "fixture",
    catalogProbeTimeoutSeconds: 90,
  };
  const source = makeHostSnapshot(
    {
      providerEnabled: { claude: true },
      providerOptions: { claude: { ...retained, nativeMemory: false } },
    },
    { retainedProviderOptions: { claude: retained } },
    {
      hostId: "host-1",
      hostOs: "linux",
      bindingKind: "team",
      environmentId: "env-team",
      teamId: "team",
      sharingGeneration: 1,
    },
  );
  const binding = { sourceEnvironmentId: "env-team", sourceTeamId: "team" };
  const plan = parsePlan(
    computeMovePlan(
      source,
      makeCloudSnapshot({
        items: [
          {
            kind: "provider_options",
            key: "claude",
            os: "any",
            value: { catalogProbeTimeoutSeconds: 120 },
          },
        ],
      }),
      makeContext({ ...binding, direction: "team_to_personal" }),
    ),
  );
  expect(plan.rows.find((row) => row.key === "poptions:claude")).toMatchObject({
    category: "replaced",
    after: "Session template fixture · Catalog timeout 120s",
  });
  const local = parsePlan(
    computeMovePlan(
      source,
      null,
      makeContext({ ...binding, direction: "team_to_local" }),
    ),
  );
  expect(local.rows.find((row) => row.key === "poptions:claude")).toMatchObject(
    { category: "depart", before: "Memory Off" },
  );
});

it("lists lost global masks when joining a team", () => {
  const source = makeHostSnapshot(
    {},
    {
      maskedVariableNames: ["MASK", "EMPTY"],
    },
    {
      hostId: "host-1",
      hostOs: "linux",
      bindingKind: "personal",
      environmentId: "env-personal",
      teamId: null,
      sharingGeneration: 1,
    },
  );
  const destination = makeCloudSnapshot({
    kind: "team",
    label: "Team",
    teamId: "team-mask",
    items: [
      {
        kind: "variable",
        key: "MASK",
        os: "any",
        value: { value: "team-value" },
      },
    ],
  });
  const context = makeContext({
    direction: "personal_to_team",
    sourceEnvironmentId: "env-personal",
  });
  const plan = parsePlan(computeMovePlan(source, destination, context));
  expect(plan.rows.find((row) => row.key === "var:MASK")).toMatchObject({
    category: "replaced",
    before: "Unset",
    after: "team-value",
  });
  expect(plan.rows.find((row) => row.key === "var:EMPTY")).toMatchObject({
    before: "Unset",
    after: "Not in Team",
  });
  const legacy = computeMovePlan(source.declarative, destination, context);
  expect(plan.operations).toEqual(legacy.operations);
  expect(plan.sourceSnapshotHash).toEqual(legacy.sourceSnapshotHash);
});

it("distinguishes clearing a native OpenCode visibility preference from keeping it", () => {
  const source = makeDeclarative({
    providerEnabled: { opencode: true },
    modelProviders: [
      {
        harnessId: "opencode",
        modelProviderId: "fixture",
        origin: "local_native",
        sourceKind: "config",
        hidden: true,
      },
    ],
  });
  const teamDestination = makeCloudSnapshot({
    kind: "team",
    label: "Team",
    teamId: "team-opencode",
    items: [
      {
        kind: "provider_enabled",
        key: "opencode",
        os: "any",
        value: { enabled: true },
      },
    ],
  });
  const toTeam = parsePlan(
    computeMovePlan(
      source,
      teamDestination,
      makeContext({
        direction: "personal_to_team",
        sourceEnvironmentId: "env-personal",
      }),
    ),
  );
  expect(toTeam.rows).toContainEqual(
    expect.objectContaining({
      key: "xmprov:opencode::fixture",
      category: "replaced",
      settingKind: "machine_model_provider",
      before: "Hidden",
      after: "Shown",
    }),
  );

  const toPersonal = parsePlan(
    computeMovePlan(
      source,
      makeCloudSnapshot({
        kind: "personal",
        hostCount: 2,
        modelProviderKeys: [
          {
            harnessId: "opencode",
            modelProviderId: "fixture",
            sourceKind: "api_key",
          },
        ],
      }),
      makeContext({ direction: "local_to_personal" }),
    ),
  );
  expect(toPersonal.rows).toContainEqual(
    expect.objectContaining({
      key: "mprov:opencode::fixture",
      category: "same",
      before: "Hidden",
      after: "Hidden",
    }),
  );

  const teamSource = makeHostSnapshot(
    source,
    {},
    {
      hostId: "host-hidden-provider",
      hostOs: "linux",
      bindingKind: "team",
      environmentId: "env-team-hidden",
      teamId: "team-opencode",
      sharingGeneration: 1,
    },
  );
  const toLocal = parsePlan(
    computeMovePlan(
      teamSource,
      null,
      makeContext({
        direction: "team_to_local",
        sourceEnvironmentId: "env-team-hidden",
        sourceTeamId: "team-opencode",
      }),
    ),
  );
  expect(toLocal.rows).toContainEqual(
    expect.objectContaining({
      key: "xmprov:opencode::fixture",
      category: "depart",
      before: "Hidden",
      after: null,
    }),
  );
});

it("keeps hidden OpenCode env providers hidden when Personal has a key and an empty key override", () => {
  const source = makeDeclarative({
    providerEnabled: { opencode: true },
    providerEnvOverrides: { opencode: { OPENAI_API_KEY: "fixture-key" } },
    modelProviders: [
      {
        harnessId: "opencode",
        modelProviderId: "openai",
        origin: "local_native",
        sourceKind: "env",
        hidden: true,
      },
    ],
  });
  const personal = (items: MoveCloudEnvironmentSnapshot["items"]) =>
    makeCloudSnapshot({
      hostCount: 2,
      modelProviderKeys: [
        {
          harnessId: "opencode",
          modelProviderId: "openai",
          sourceKind: "api_key",
        },
      ],
      items: [
        {
          kind: "env_override",
          key: "opencode:OPENAI_API_KEY",
          os: "any",
          value: { value: "" },
        },
        ...items,
      ],
    });
  const context = makeContext({ direction: "local_to_personal" });

  const implicit = parsePlan(computeMovePlan(source, personal([]), context));
  expect(implicit.rows).toContainEqual(
    expect.objectContaining({
      key: "mprov:opencode::openai",
      category: "same",
      before: "Hidden",
      after: "Hidden",
    }),
  );

  const explicit = parsePlan(
    computeMovePlan(
      source,
      personal([
        {
          kind: "model_provider_config",
          key: "opencode:openai",
          os: "any",
          value: { hidden: false },
        },
      ]),
      context,
    ),
  );
  expect(explicit.rows).toContainEqual(
    expect.objectContaining({
      key: "mprov:opencode::openai",
      category: "replaced",
      before: "Hidden",
      after: "Shown",
    }),
  );
});

it("retains local CLI options on an existing Personal and writes all options on the first move", () => {
  const options = {
    nativeSubagents: false,
    claudeSessionNameTemplate: "fixture-template",
    catalogProbeTimeoutSeconds: 90,
  };
  const source = makeDeclarative({
    providerEnabled: { claude: true },
    providerOptions: { claude: options },
  });
  const existingPersonal = makeCloudSnapshot({
    hostCount: 2,
    items: [
      {
        kind: "provider_options",
        key: "claude",
        os: "any",
        value: { nativeSubagents: true },
      },
    ],
  });
  const existing = parsePlan(
    computeMovePlan(source, existingPersonal, makeContext({})),
  );
  expect(
    existing.rows.find((row) => row.key === "poptions:claude"),
  ).toMatchObject({
    category: "replaced",
    before:
      "Subagents Off · Session template fixture-template · Catalog timeout 90s",
    after:
      "Subagents On · Session template fixture-template · Catalog timeout 90s",
  });

  const firstMove = parsePlan(
    computeMovePlan(
      source,
      makeCloudSnapshot({ hostCount: 0 }),
      makeContext({}),
    ),
  );
  expect(firstMove.operations).toContainEqual(
    expect.objectContaining({
      op: "put_environment_item",
      kind: "provider_options",
      key: "claude",
      value: options,
    }),
  );
});

it.each(["local_to_personal", "team_to_personal"] as const)(
  "offers the computer value against any applicable Personal mask on %s",
  (direction) => {
    const fromTeam = direction === "team_to_personal";
    const environmentId = fromTeam ? "env-mask-team" : null;
    const teamId = fromTeam ? "team-mask" : null;
    const source = makeHostSnapshot(
      {
        variables: {
          ANY_MASK: "any-source",
          LINUX_MASK: "linux-source",
          OTHER_OS: "other-source",
        },
      },
      { maskedVariableNames: ["BOTH", "SOURCE_ONLY"] },
      {
        hostId: "host-1",
        hostOs: "linux",
        bindingKind: fromTeam ? "team" : "local",
        environmentId,
        teamId,
        sharingGeneration: 1,
      },
    );
    const personal = makeCloudSnapshot({
      hostCount: 2,
      items: [
        {
          kind: "variable",
          key: "ANY_MASK",
          os: "any",
          value: { value: null },
        },
        {
          kind: "variable",
          key: "LINUX_MASK",
          os: "any",
          value: { value: "fallback" },
        },
        {
          kind: "variable",
          key: "LINUX_MASK",
          os: "linux",
          value: { value: null },
        },
        {
          kind: "variable",
          key: "OTHER_OS",
          os: "macos",
          value: { value: null },
        },
        { kind: "variable", key: "BOTH", os: "any", value: { value: null } },
        {
          kind: "variable",
          key: "SOURCE_ONLY",
          os: "any",
          value: { value: "personal" },
        },
      ],
    });
    const plan = parsePlan(
      computeMovePlan(
        source,
        personal,
        makeContext({
          direction,
          sourceEnvironmentId: environmentId,
          sourceTeamId: teamId,
        }),
      ),
    );
    for (const [key, before] of [
      ["var:ANY_MASK", "any-source"],
      ["var:LINUX_MASK", "linux-source"],
    ]) {
      expect(plan.rows.find((row) => row.key === key)).toMatchObject({
        category: "replaced",
        before,
        after: null,
        afterDetail: "Unset",
      });
    }
    expect(plan.rows.find((row) => row.key === "var:BOTH")).toMatchObject({
      category: "same",
      before: "Unset",
      after: "Unset",
    });
    expect(
      plan.rows.find((row) => row.key === "var:SOURCE_ONLY"),
    ).toMatchObject({
      category: "replaced",
      before: "Unset",
      after: "personal",
    });
    expect(plan.choosableRowIds).toEqual([
      "replaced:var:ANY_MASK",
      "replaced:var:LINUX_MASK",
    ]);
    expect(
      plan.operations.flatMap((op) =>
        op.op === "put_environment_item" && op.kind === "variable"
          ? [op.key]
          : [],
      ),
    ).toEqual(fromTeam ? [] : ["OTHER_OS"]);
  },
);

it("shows the Team mask without offering a host choice", () => {
  const plan = computeMovePlan(
    makeDeclarative({ variables: { MASK: "local" } }),
    makeCloudSnapshot({
      kind: "team",
      teamId: "team-mask",
      items: [
        { kind: "variable", key: "MASK", os: "any", value: { value: null } },
      ],
    }),
    makeContext({ direction: "local_to_team" }),
  );
  expect(plan.choosableRowIds).toEqual([]);
  expect(plan.rows.find((row) => row.key === "var:MASK")).toMatchObject({
    category: "replaced",
    after: null,
    afterDetail: "Unset",
  });
});

it("offers the usual choice for empty provider strings on either side", () => {
  const envSource = makeDeclarative({
    providerEnabled: { claude: true },
    providerEnvOverrides: {
      claude: { EMPTY: "", NONEMPTY: "fixture-value" },
    },
  });
  const envPlan = parsePlan(
    computeMovePlan(
      envSource,
      makeCloudSnapshot({
        hostCount: 2,
        items: [
          {
            kind: "env_override",
            key: "claude:EMPTY",
            os: "any",
            value: { value: "cloud-value" },
          },
          {
            kind: "env_override",
            key: "claude:NONEMPTY",
            os: "any",
            value: { value: "" },
          },
        ],
      }),
      makeContext({ direction: "local_to_personal" }),
    ),
  );
  expect(
    envPlan.rows.find((row) => row.key === "penv:claude::EMPTY"),
  ).toMatchObject({
    category: "replaced",
    before: "",
    after: "cloud-value",
  });
  expect(
    envPlan.rows.find((row) => row.key === "penv:claude::NONEMPTY"),
  ).toMatchObject({
    category: "replaced",
    before: "fixture-value",
    after: "",
  });
  expect(envPlan.choosableRowIds).toEqual([
    "replaced:penv:claude::EMPTY",
    "replaced:penv:claude::NONEMPTY",
  ]);
  expect(
    envPlan.operations.some(
      (op) => op.op === "put_environment_item" && op.kind === "env_override",
    ),
  ).toBe(false);
});

it.each([
  "local_to_personal",
  "personal_to_team",
  "team_to_personal",
  "team_to_team",
] as const)(
  "separates OpenCode key consent from visibility on %s",
  (direction) => {
    const team = direction.endsWith("team");
    const fromTeam = direction.startsWith("team");
    const source = makeHostSnapshot(
      {
        providerEnabled: { opencode: true },
        modelProviders: [
          {
            harnessId: "opencode",
            modelProviderId: "openai",
            origin: "local_native",
            sourceKind: "api_key",
            hidden: false,
          },
        ],
      },
      { openCodeKeyWitness: "a".repeat(64) },
      {
        hostId: "host-1",
        hostOs: "linux",
        bindingKind: fromTeam
          ? "team"
          : direction.startsWith("personal")
            ? "personal"
            : "local",
        environmentId: direction.startsWith("local") ? null : "env-old",
        teamId: fromTeam ? "11111111-1111-4111-8111-111111111111" : null,
        sharingGeneration: 1,
      },
    );
    const dest = makeCloudSnapshot({
      kind: team ? "team" : "personal",
      label: team ? "Studio" : "Personal",
      teamId: team ? "22222222-2222-4222-8222-222222222222" : null,
      modelProviderKeys: [
        {
          harnessId: "opencode",
          modelProviderId: "openai",
          sourceKind: "api_key",
        },
      ],
    });
    const ctx = makeContext({
      direction,
      sourceEnvironmentId: source.environmentId,
      sourceTeamId: source.teamId,
    });
    const review = parsePlan(computeMovePlan(source, dest, ctx));
    expect(
      review.rows.filter((r) => r.settingKind === "model_provider"),
    ).toMatchObject([
      {
        category: "replaced",
        label: "OpenAI key in OpenCode",
        after: team ? "Studio's key" : "Personal's key",
      },
    ]);
    expect(review.choosableRowIds).toEqual([
      "replaced:model-key:opencode::openai",
    ]);
    const old = computeMovePlan(
      { ...source, telemetry: makeTelemetry({}) },
      dest,
      ctx,
    );
    expect(old.choosableRowIds).toEqual([]);
    expect(
      old.rows.find((r) => r.settingKind === "model_provider")?.afterDetail,
    ).toContain("Update this computer");
    expect(review.operations).toEqual(old.operations);
    const edited = computeMovePlan(
      {
        ...source,
        telemetry: makeTelemetry({ openCodeKeyWitness: "b".repeat(64) }),
      },
      dest,
      ctx,
    );
    expect(edited.planHash).not.toEqual(review.planHash);
    expect(edited.sourceSnapshotHash).not.toEqual(review.sourceSnapshotHash);
  },
);

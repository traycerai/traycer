import { describe, expect, it } from "vitest";

import {
  DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  downgradeProviderCliStateToV10,
  providerCliStateSchema,
  providerCliStateSchemaV10,
  providerMutationCliStateSchemaV20,
  providersClearApiKeyRequestSchema,
  providersClearApiKeyResponseSchemaV20,
  providersDeleteEnvOverrideRequestSchema,
  providersDeleteEnvOverrideResponseSchemaV20,
  providersListRequestSchemaV1016,
  providersListResponseSchema,
  providersSetApiKeyRequestSchema,
  providersSetApiKeyResponseSchemaV20,
  providersSetEnabledRequestSchemaV22,
  providersSetEnabledResponseSchema,
  providersMcpAuthRequestSchema,
  providersMcpAuthResponseSchema,
  providersAwaitMcpAuthRequestSchema,
  providersAwaitMcpAuthResponseSchema,
  providersNativeMutateRequestSchema,
  providersNativeMutateResponseSchemaV15,
  providersSetEnvOverrideRequestSchemaV21,
  providersSetEnvOverrideResponseSchemaV20,
  providersStartLoginRequestSchemaV18,
  providersStartLoginResponseSchemaV17,
  providersAwaitLoginRequestSchema,
  providersAwaitLoginResponseSchema,
  providersCancelLoginRequestSchema,
  providersCancelLoginResponseSchema,
  providerIdSchemaV70,
} from "@traycer/protocol/host/provider-schemas";
import {
  hostRpcRegistry,
  providersCancelLoginUpgradeV10ToV11,
  providersCancelLoginUpgradeV11ToV12,
} from "@traycer/protocol/host/registry";
import {
  nativeAuthActionSchema,
  nativeAuthPollContextSchema,
  nativeAuthResultSchema,
  nativeListQuerySchema,
  nativeMutationSchema,
  providerMcpToolSchema,
  providerNativeCapabilitiesSchema,
  providerNativeErrorCodeSchema,
  providerNativeScopeSchema,
} from "@traycer/protocol/host/provider-native-schemas";
import {
  providerIdSchema,
  providerIdSchemaV20,
} from "@traycer/protocol/host/provider-ids";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  assertParseAgainstTagSchema,
  buildHostV115MutationV20Fixtures,
  gitShow,
  HOST_V115_MUTATION_V20_SCHEMAS_PATH,
  HOST_V115_MUTATION_V20_TAG,
  hostV115TagObjectsAvailable,
  importTaggedProviderSchemas,
} from "../../../scripts/snapshot-host-v1.1.5-mutation-v20-fixtures";
import { releasedMethodNames } from "./__fixtures__/released-method-names";
import { hostV115MutationV20Fixtures } from "./__fixtures__/host-v1.1.5-mutation-v20";

type MutationV20StatePayload = {
  readonly state: unknown;
};

type MutationV20Schema = {
  parse: (value: unknown) => MutationV20StatePayload;
  safeParse: (value: unknown) => { success: boolean };
};

/**
 * Live schema map for the ten host-v1.1.5 mutation@2.0 surfaces. Method names
 * and fixture values come from the tag-derived fixture; this map only binds
 * those names to the current protocol schemas under test.
 */
const MUTATION_V20_RESPONSE_SCHEMA_BY_METHOD: Record<
  string,
  { schema: MutationV20Schema; nullableState: boolean }
> = {
  "providers.setApiKey": {
    schema: providersSetApiKeyResponseSchemaV20,
    nullableState: false,
  },
  "providers.clearApiKey": {
    schema: providersClearApiKeyResponseSchemaV20,
    nullableState: false,
  },
  "providers.setEnvOverride": {
    schema: providersSetEnvOverrideResponseSchemaV20,
    nullableState: false,
  },
  "providers.deleteEnvOverride": {
    schema: providersDeleteEnvOverrideResponseSchemaV20,
    nullableState: false,
  },
};

const MUTATION_V20_REQUEST_PARSER_BY_METHOD: Record<
  string,
  { parse: (value: unknown) => unknown }
> = {
  "providers.setApiKey": providersSetApiKeyRequestSchema,
  "providers.clearApiKey": providersClearApiKeyRequestSchema,
  "providers.setEnvOverride": providersSetEnvOverrideRequestSchemaV21,
  "providers.deleteEnvOverride": providersDeleteEnvOverrideRequestSchema,
};

/**
 * Tag-derived minimal state for a provider id. Values come from
 * `__fixtures__/host-v1.1.5-mutation-v20.ts` (generated from
 * `git show host-v1.1.5:protocol/src/host/provider-schemas.ts`).
 */
function baseState(providerId: string) {
  const fromTag =
    hostV115MutationV20Fixtures.minimalStatesByProviderId[
      providerId as keyof typeof hostV115MutationV20Fixtures.minimalStatesByProviderId
    ];
  if (fromTag === undefined) {
    throw new Error(
      `No tag-derived state for providerId=${providerId}; regenerate host-v1.1.5-mutation-v20 fixtures`,
    );
  }
  // Materialize a mutable plain object for test spreads (fixture is `as const`).
  return structuredClone(fromTag);
}

const sampleMcpCapabilities = {
  transports: ["stdio", "http"] as const,
  authTypes: ["none", "oauth"] as const,
  authActions: ["login", "logout"] as const,
  actionScopes: {
    list: ["global", "project"] as const,
    add: ["global"] as const,
    update: ["global"] as const,
    remove: ["global"] as const,
    toggleServer: ["global", "project"] as const,
    toggleTool: ["global", "project"] as const,
    discover: ["global"] as const,
    auth: ["global"] as const,
  },
  addServer: "cli" as const,
  removeServer: "cli" as const,
  updateServer: "patch" as const,
  perToolBacking: "store" as const,
  statusSource: "native" as const,
  toolsSource: "native" as const,
  schemasSource: "probe" as const,
  instructionsSource: "probe" as const,
  traycerSessionsOnlyEnforcement: true,
  stdioDegradeNotice: false,
  oauthDegradesToConfigOnly: true,
};

describe("nativeCapabilities on ProviderCliState", () => {
  it("parses latest state with nativeCapabilities action→scope table", () => {
    const state = providerCliStateSchema.parse({
      ...baseState("codex"),
      nativeCapabilities: {
        supportedTabs: ["general", "env", "usage", "mcp"],
        mcp: sampleMcpCapabilities,
        plugins: null,
        skills: {
          actionScopes: {
            list: ["global"],
            add: ["global"],
            create: [],
            import: [],
            remove: [],
          },
        },
        modelProviders: null,
      },
    });
    expect(state.nativeCapabilities.mcp?.perToolBacking).toBe("store");
    expect(state.nativeCapabilities.mcp?.actionScopes.toggleTool).toEqual([
      "global",
      "project",
    ]);
  });

  it("defaults nativeCapabilities via .catch for old-host wire shapes", () => {
    const state = providerCliStateSchema.parse(baseState("cursor"));
    expect(state.nativeCapabilities).toEqual(
      DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
    );
  });

  it("encodes V1 degraded per-tool and store-backed branches", () => {
    expect(
      providerNativeCapabilitiesSchema.parse({
        supportedTabs: ["general", "mcp"],
        mcp: {
          ...sampleMcpCapabilities,
          perToolBacking: "degraded-server-level",
          stdioDegradeNotice: true,
        },
        plugins: null,
        skills: null,
        modelProviders: null,
      }).mcp?.perToolBacking,
    ).toBe("degraded-server-level");
  });
});

describe("providers mutation@2.0 strips nativeCapabilities", () => {
  it("strips nativeCapabilities on surviving mutation@2.0 echo responses", () => {
    const latestMutation = {
      state: providerCliStateSchema.parse({
        ...baseState("cursor"),
        nativeCapabilities: {
          supportedTabs: ["general", "mcp"],
          mcp: sampleMcpCapabilities,
          plugins: null,
          skills: null,
          modelProviders: null,
        },
      }),
    };
    expect(latestMutation.state).toHaveProperty("nativeCapabilities");
    const asV20 = providersSetApiKeyResponseSchemaV20.parse(latestMutation);
    expect(asV20.state).not.toHaveProperty("nativeCapabilities");
    expect(asV20.state.providerId).toBe("cursor");
  });
});

describe("carrier envelopes (object-preserving, no unions)", () => {
  it("accepts native list query on live providers.list", () => {
    const query = nativeListQuerySchema.parse({
      kind: "mcp",
      providerId: "claude-code",
      scope: "global",
      workspaceRoot: null,
    });
    expect(query.kind).toBe("mcp");
    expect(
      providersListRequestSchemaV1016.parse({
        native: query,
      }).native?.kind,
    ).toBe("mcp");
  });

  // Native mutations live on `providers.nativeMutate@1.6` now; setEnabled@2.2+
  // requires `enabled` and carries no `native` field.
  it("keeps setEnabled@2.2+ at its shape: enabled required, no native", () => {
    expect(
      providersSetEnabledRequestSchemaV22.safeParse({
        providerId: "claude-code",
        enabled: true,
      }).success,
    ).toBe(true);
    expect(
      providersSetEnabledRequestSchemaV22.safeParse({
        providerId: "claude-code",
      }).success,
    ).toBe(false);
    expect(
      providersSetEnabledRequestSchemaV22.safeParse({
        providerId: "claude-code",
        enabled: null,
      }).success,
    ).toBe(false);
    expect(
      providersSetEnabledRequestSchemaV22.parse({
        providerId: "claude-code",
        enabled: true,
        native: {
          kind: "mcp",
          scope: "global",
          workspaceRoot: null,
          mutation: { action: "remove", name: "playwright" },
        },
      }),
    ).not.toHaveProperty("native");
    expect(
      providersSetEnabledResponseSchema.parse({
        state: providerCliStateSchema.parse(baseState("cursor")),
        native: { ok: true, kind: "mcp", servers: [] },
      }),
    ).not.toHaveProperty("native");
  });

  it("models full NativeAuthAction set and result variants", () => {
    expect(
      nativeAuthActionSchema.parse({
        action: "submitCode",
        scope: "global",
        workspaceRoot: null,
        serverName: "linear",
        code: "123456",
      }).action,
    ).toBe("submitCode");
    expect(
      nativeAuthActionSchema.parse({
        action: "forceReauth",
        scope: "project",
        workspaceRoot: "/repo",
        serverName: "github",
      }).action,
    ).toBe("forceReauth");
    for (const kind of [
      "authorizationUrl",
      "pendingInstruction",
      "pending",
      "done",
      "unsupported",
      "error",
    ] as const) {
      const payload =
        kind === "authorizationUrl"
          ? { kind, authorizationUrl: "https://example.com" }
          : kind === "pendingInstruction"
            ? { kind, instruction: "check log" }
            : kind === "unsupported"
              ? { kind, reason: null }
              : kind === "error"
                ? { kind, code: "unsupported_action", detail: null }
                : { kind };
      expect(nativeAuthResultSchema.parse(payload).kind).toBe(kind);
    }
  });

  // Companion guard: the login carriers must not grow an `mcpAuth` field.
  it("keeps the login family carriers free of mcpAuth", () => {
    expect(
      providersCancelLoginUpgradeV10ToV11.upgradeRequest({
        providerId: "claude-code",
      }),
    ).not.toHaveProperty("mcpAuth");
    expect(
      providersCancelLoginUpgradeV11ToV12.upgradeRequest({
        providerId: "claude-code",
        profileId: null,
      }),
    ).not.toHaveProperty("mcpAuth");
    expect(
      providersStartLoginRequestSchemaV18.parse({
        providerId: "droid",
        mcpAuth: {
          action: "login",
          scope: "global",
          workspaceRoot: null,
          serverName: "linear",
        },
      }),
    ).not.toHaveProperty("mcpAuth");
    expect(
      providersStartLoginResponseSchemaV17.parse({
        url: null,
        started: false,
        profileId: null,
        userCode: "ABCD-1234",
        failure: null,
        acceptsCode: null,
        mcpAuth: { kind: "done" },
      }),
    ).not.toHaveProperty("mcpAuth");
    expect(
      providersAwaitLoginRequestSchema.parse({
        providerId: "droid",
        mcpAuth: { scope: "global", workspaceRoot: null, serverName: "linear" },
      }),
    ).not.toHaveProperty("mcpAuth");
    expect(
      providersAwaitLoginResponseSchema.parse({
        state: null,
        mcpAuth: { kind: "pending" },
      }),
    ).not.toHaveProperty("mcpAuth");
    expect(
      providersCancelLoginRequestSchema.parse({
        providerId: "droid",
        mcpAuth: { scope: "global", workspaceRoot: null, serverName: "linear" },
      }),
    ).not.toHaveProperty("mcpAuth");
    expect(
      providersCancelLoginResponseSchema.parse({
        cancelled: true,
        mcpAuth: { kind: "done" },
      }),
    ).not.toHaveProperty("mcpAuth");
  });

  it("carries the native payloads on the dedicated optional methods", () => {
    expect(
      providersMcpAuthRequestSchema.parse({
        providerId: "droid",
        action: {
          action: "login",
          scope: "global",
          workspaceRoot: null,
          serverName: "linear",
        },
      }).action.action,
    ).toBe("login");
    expect(
      providersMcpAuthResponseSchema.parse({
        result: {
          kind: "authorizationUrl",
          authorizationUrl: "https://example.com/oauth",
        },
      }).result.kind,
    ).toBe("authorizationUrl");
    expect(
      providersAwaitMcpAuthRequestSchema.parse({
        providerId: "droid",
        context: { scope: "global", workspaceRoot: null, serverName: "linear" },
      }).context.serverName,
    ).toBe("linear");
    expect(
      providersAwaitMcpAuthResponseSchema.parse({ result: { kind: "pending" } })
        .result.kind,
    ).toBe("pending");
    expect(
      providersNativeMutateRequestSchema.parse({
        providerId: "claude-code",
        executableWriteGrant: null,
        mutation: {
          kind: "mcp",
          scope: "global",
          workspaceRoot: null,
          mutation: { action: "remove", name: "playwright" },
        },
      }).mutation.kind,
    ).toBe("mcp");
    expect(
      providersNativeMutateResponseSchemaV15.parse({
        result: { ok: true, kind: "mcp", servers: [] },
      }).result,
    ).toEqual({
      ok: true,
      kind: "mcp",
      servers: [],
      notices: [],
      coverage: null,
    });
  });

  // `result` is deliberately REQUIRED on these methods: they exist only to
  // serve native actions, so "no payload" is not a reachable success state.
  it("requires a result on every dedicated native response", () => {
    expect(providersMcpAuthResponseSchema.safeParse({}).success).toBe(false);
    expect(providersAwaitMcpAuthResponseSchema.safeParse({}).success).toBe(
      false,
    );
    expect(providersNativeMutateResponseSchemaV15.safeParse({}).success).toBe(
      false,
    );
  });

  it("wire scope is global|project only", () => {
    expect(providerNativeScopeSchema.safeParse("global").success).toBe(true);
    expect(providerNativeScopeSchema.safeParse("project").success).toBe(true);
    expect(providerNativeScopeSchema.safeParse("cwd").success).toBe(false);
  });

  it("rejects invalid scope/workspaceRoot on every nested native context", () => {
    const invalidCombos = [
      { scope: "project" as const, workspaceRoot: null },
      { scope: "project" as const, workspaceRoot: "" },
      { scope: "global" as const, workspaceRoot: "/repo" },
    ];
    const validGlobal = { scope: "global" as const, workspaceRoot: null };
    const validProject = {
      scope: "project" as const,
      workspaceRoot: "/repo",
    };

    for (const combo of invalidCombos) {
      expect(
        nativeListQuerySchema.safeParse({
          kind: "mcp",
          providerId: "claude-code",
          ...combo,
        }).success,
      ).toBe(false);
      expect(
        nativeMutationSchema.safeParse({
          kind: "mcp",
          ...combo,
          mutation: { action: "remove", name: "x" },
        }).success,
      ).toBe(false);
      expect(
        nativeAuthActionSchema.safeParse({
          action: "login",
          ...combo,
          serverName: "linear",
        }).success,
      ).toBe(false);
      expect(
        nativeAuthPollContextSchema.safeParse({
          ...combo,
          serverName: "linear",
        }).success,
      ).toBe(false);
    }

    expect(
      nativeListQuerySchema.safeParse({
        kind: "mcp",
        providerId: "claude-code",
        ...validGlobal,
      }).success,
    ).toBe(true);
    expect(
      nativeListQuerySchema.safeParse({
        kind: "mcpDiscover",
        providerId: "claude-code",
        ...validProject,
        serverName: "s",
        forceRefresh: false,
      }).success,
    ).toBe(true);
    expect(
      nativeMutationSchema.safeParse({
        kind: "plugins",
        ...validProject,
        mutation: { action: "remove", id: "p" },
      }).success,
    ).toBe(true);
    expect(
      nativeAuthActionSchema.safeParse({
        action: "submitCode",
        ...validGlobal,
        serverName: "linear",
        code: "123",
      }).success,
    ).toBe(true);
    expect(
      nativeAuthPollContextSchema.safeParse({
        ...validProject,
        serverName: "linear",
      }).success,
    ).toBe(true);
  });

  it("accepts write transport with secrets and read transport with masks", () => {
    const mutation = nativeMutationSchema.parse({
      kind: "mcp",
      scope: "global",
      workspaceRoot: null,
      mutation: {
        action: "add",
        name: "playwright",
        transport: {
          type: "stdio",
          command: "npx",
          args: ["@playwright/mcp"],
          env: [{ name: "TOKEN", value: "secret" }],
        },
      },
    });
    expect(mutation.kind).toBe("mcp");
    if (mutation.kind !== "mcp" || mutation.mutation.action !== "add") {
      throw new Error("expected mcp add");
    }
    expect(mutation.mutation.transport.type).toBe("stdio");

    const result = providersNativeMutateResponseSchemaV15.parse({
      result: {
        ok: true,
        kind: "mcp",
        servers: [
          {
            name: "playwright",
            enabled: true,
            transport: {
              type: "stdio",
              command: "npx",
              env: [{ name: "TOKEN", hasValue: true }],
            },
            status: "unknown",
            statusSource: "none",
            statusDetail: null,
            tools: [],
            discoveryPending: false,
            instructions: null,
            configOnly: false,
            stdioDegraded: false,
          },
        ],
      },
    });
    expect(result.result.ok).toBe(true);
  });

  it("requires inputSchema to be a JSON-Schema object or null", () => {
    expect(
      providerMcpToolSchema.safeParse({
        name: "t",
        description: null,
        inputSchema: { type: "object", properties: {} },
        enabled: true,
        readOnly: false,
      }).success,
    ).toBe(true);
    expect(
      providerMcpToolSchema.safeParse({
        name: "t",
        description: null,
        inputSchema: null,
        enabled: true,
        readOnly: false,
      }).success,
    ).toBe(true);
    expect(
      providerMcpToolSchema.safeParse({
        name: "t",
        description: null,
        inputSchema: "not-an-object",
        enabled: true,
        readOnly: false,
      }).success,
    ).toBe(false);
    // denySources defaults to [] when omitted (older hosts / other providers).
    const withDefault = providerMcpToolSchema.parse({
      name: "t",
      description: null,
      inputSchema: null,
      enabled: true,
      readOnly: false,
    });
    expect(withDefault.denySources).toEqual([]);
    const withSources = providerMcpToolSchema.parse({
      name: "t",
      description: null,
      inputSchema: null,
      enabled: false,
      readOnly: true,
      denySources: ["user", "local"],
    });
    expect(withSources.denySources).toEqual(["user", "local"]);
  });

  it("enumerates native error codes", () => {
    for (const code of [
      "duplicate_name",
      "unsupported_scope",
      "unsupported_action",
      "no_change_detected",
      "external_drift",
      "store_version_unsupported",
      "rollback_failed",
      "config_unreadable",
      "server_not_found",
      "change_shadowed",
    ] as const) {
      expect(providerNativeErrorCodeSchema.parse(code)).toBe(code);
    }
  });
});

describe("B1: mutation@2.0 is amp-inclusive (host-v1.1.5 oracle)", () => {
  const fixtures = hostV115MutationV20Fixtures;
  // host-v1.1.5 shipped `providers.setTerminalAgentArgs`; terminal agents
  // were retired in 2.0 and the method left the registry, so the live
  // schemas below have nothing to compare it against.
  // Methods whose @2.0 line was swept at the epoch-5 cut (`providers.setEnabled`,
  // `providers.setSelection`, `providers.addCustomPath`, `providers.removeCustomPath`,
  // `providers.awaitLogin`) now start at newer minors; the four surviving @2.0
  // mutation methods are compared against the host-v1.1.5 oracle below.
  const retired = new Set([
    "providers.setTerminalAgentArgs",
    "providers.setEnabled",
    "providers.setSelection",
    "providers.addCustomPath",
    "providers.removeCustomPath",
    "providers.awaitLogin",
  ]);
  const responseMethods = fixtures.mutationResponseMethods.filter(
    (method) => !retired.has(method),
  );
  const requestMethods = fixtures.mutationRequestMethods.filter(
    (method) => !retired.has(method),
  );
  // Everything below that reads the tag itself needs this clone to actually
  // have the host-v1.1.5 objects. `actions/checkout` fetches no tags, so the
  // `@traycer/protocol` leg of `test.yml` fetches the one tag explicitly to
  // keep these two live in CI — skipping them there would have left generator
  // drift uncaught, since `guarded-files-tripwire` only stops the checked-in
  // fixture being hand-edited. The skip remains for local clones without the
  // tag, so a shallow checkout reports "no evidence" rather than a failure.
  const traycerRoot = resolve(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../",
  );
  const tagReachable = hostV115TagObjectsAvailable(traycerRoot);

  it.skipIf(!tagReachable)(
    "regenerate-and-compare: checked-in fixture equals live generator output",
    async () => {
      // Catches ANY hand-edit to the checked-in fixture (not just
      // enum/provenance fields): re-run the full generator against
      // host-v1.1.5 and deep-equal.
      const regenerated = await buildHostV115MutationV20Fixtures(traycerRoot);
      // Strip `as const` readonly by JSON round-trip for stable deep equality.
      expect(JSON.parse(JSON.stringify(fixtures))).toEqual(
        JSON.parse(JSON.stringify(regenerated)),
      );
      // Cross-check: every tag-derived mutation provider id remains valid in
      // the live schema. The live enum is allowed to grow beyond the tag's
      // snapshot (e.g. Devin/Pi post-date host-v1.1.5) since
      // `providerMutationCliStateSchemaV20` deliberately tracks it - it must
      // never shrink or rename what the tag already proved accepted.
      for (const providerId of fixtures.mutationProviderIds) {
        expect(providerIdSchema.options).toContain(providerId);
      }
      // list@2.0 is frozen, so its tag-derived set must equal the frozen enum
      // exactly - unlike the mutation set above, it must never grow.
      expect([...fixtures.listV20ProviderIds]).toEqual([
        ...providerIdSchemaV20.options,
      ]);
      expect(fixtures.mutationProviderIds).toContain("amp");
      expect(fixtures.listV20ProviderIds).not.toContain("amp");
    },
    30_000,
  );

  it.skipIf(!tagReachable)(
    "tag-derived schemas reject deliberately invalid samples",
    async () => {
      // Generation-time guarantee: samples must parse against host-v1.1.5
      // schemas. A wrong field type fails the tag-era parser (not the current
      // branch).
      const taggedSource = gitShow(
        traycerRoot,
        `${HOST_V115_MUTATION_V20_TAG}:${HOST_V115_MUTATION_V20_SCHEMAS_PATH}`,
      );
      const tagSchemas = await importTaggedProviderSchemas(taggedSource);
      expect(() =>
        assertParseAgainstTagSchema(
          "providersSetApiKeyRequestSchema[bad]",
          tagSchemas.providersSetApiKeyRequestSchema,
          { providerId: "amp", apiKey: 123 },
        ),
      ).toThrow(/Tag-schema validation failed/);
      expect(() =>
        assertParseAgainstTagSchema(
          "providerCliStateSchema[bad-enabled]",
          tagSchemas.providerCliStateSchema,
          { ...baseState("amp"), enabled: "yes" },
        ),
      ).toThrow(/Tag-schema validation failed/);
    },
    30_000,
  );

  it("covers all four surviving @2.0 request samples with amp", () => {
    expect(requestMethods).toHaveLength(4);
    for (const method of requestMethods) {
      const sample =
        fixtures.requestSamplesByMethod[
          method as keyof typeof fixtures.requestSamplesByMethod
        ];
      const parser = MUTATION_V20_REQUEST_PARSER_BY_METHOD[method];
      expect(sample, method).toBeDefined();
      expect(parser, method).toBeDefined();
      const parsed = parser.parse(sample) as { providerId: string };
      expect(parsed.providerId).toBe("amp");
    }
  });

  it("accepts amp on all four surviving state-returning @2.0 mutation responses", () => {
    const ampState = providerMutationCliStateSchemaV20.parse(baseState("amp"));
    expect(ampState.providerId).toBe("amp");
    expect(responseMethods).toHaveLength(4);
    for (const method of responseMethods) {
      const entry = MUTATION_V20_RESPONSE_SCHEMA_BY_METHOD[method];
      expect(entry, method).toBeDefined();
      const parsed = entry.schema.parse({ state: ampState });
      expect((parsed.state as { providerId: string } | null)?.providerId).toBe(
        "amp",
      );
      if (entry.nullableState) {
        const nullParsed = entry.schema.parse({ state: null });
        expect(nullParsed.state).toBeNull();
      }
    }
  });

  it("amp-accept matrix: every tag-derived provider × all four surviving @2.0 responses", () => {
    // The tag-derived set is a snapshot of what host-v1.1.5 shipped, so it
    // may be a strict subset of the live enum (which has since grown, e.g.
    // Devin/Pi) - it must never be empty or contain an id the live schema
    // doesn't recognize.
    expect(fixtures.mutationProviderIds.length).toBeGreaterThan(0);
    for (const providerId of fixtures.mutationProviderIds) {
      expect(providerIdSchema.options).toContain(providerId);
      const state = providerMutationCliStateSchemaV20.parse(
        baseState(providerId),
      );
      for (const method of responseMethods) {
        const entry = MUTATION_V20_RESPONSE_SCHEMA_BY_METHOD[method];
        expect(
          entry.schema.safeParse({ state }).success,
          `${method} rejects ${providerId}`,
        ).toBe(true);
      }
    }
  });

  it("@2.1-only fields strip for @2.0 callers via non-strict parse", () => {
    const latest = providerCliStateSchema.parse({
      ...baseState("amp"),
      nativeCapabilities: {
        supportedTabs: ["general", "mcp"],
        mcp: sampleMcpCapabilities,
        plugins: null,
        skills: null,
        modelProviders: null,
      },
    });
    const asMutationV20 = providerMutationCliStateSchemaV20.parse(latest);
    expect(asMutationV20).not.toHaveProperty("nativeCapabilities");
    expect(asMutationV20.providerId).toBe("amp");
    for (const method of responseMethods) {
      const entry = MUTATION_V20_RESPONSE_SCHEMA_BY_METHOD[method];
      const parsed = entry.schema.parse({ state: latest });
      expect(parsed.state).not.toBeNull();
      expect(parsed.state).not.toHaveProperty("nativeCapabilities");
      expect((parsed.state as { providerId: string }).providerId).toBe("amp");
    }
  });
});

describe("registry method-name fold", () => {
  // This used to assert the native surface added NO method names at all,
  // because a new name was once handshake-fatal against a released peer, so
  // every native payload folded onto an existing carrier. The optional
  // capability channel lifted that constraint, and folding turned out to be
  // the more dangerous option - it grew four ALREADY-RELEASED wire shapes.
  //
  // The invariant that replaces it: a native method may exist, but only off
  // the released floor and only with a degrade story, which is exactly what
  // keeps it non-fatal for a peer that lacks it.
  it("keeps every native method off the released floor with a degrade story", () => {
    const nativeMethods = [
      "providers.mcpAuth",
      "providers.awaitMcpAuth",
      "providers.nativeMutate",
    ] as const;
    for (const method of nativeMethods) {
      const entry = hostRpcRegistry[method];
      expect(entry).toBeDefined();
      // On the floor => a peer that lacks it fails the WHOLE handshake.
      expect(releasedMethodNames).not.toContain(method);
      // No degrade story => `checkOptionalUnary` raises a blocking finding.
      expect(entry.degrade).toEqual({ kind: "unsupported" });
    }
  });

  // The list/discover surface rides `providers.list` at an unreleased line
  // starting past the epoch-5 floor, which is additive rather than a change
  // to an earlier line.
  it("carries native list/discover on providers.list past major 6", () => {
    const listMajors = Object.keys(hostRpcRegistry["providers.list"])
      .filter((key) => /^\d+$/.test(key))
      .map(Number);
    expect(Math.max(...listMajors)).toBeGreaterThan(6);
  });

  it("retains every released-floor method name", () => {
    // The released floor is `host.status` alone; every other method,
    // including those that landed after the epoch-4 floor (e.g.
    // host.notifications.*), rides the optional channel and legitimately grows
    // hostRpcRegistry beyond it. A subset check (every floor name still
    // present) is the invariant, not exact-set equality.
    const names = Object.keys(hostRpcRegistry);
    for (const method of releasedMethodNames) {
      expect(names).toContain(method);
    }
    expect(releasedMethodNames).toEqual(["host.status"]);
  });
});

const FULLY_POPULATED_PROFILE_FOR_V10 = {
  profileId: "profile-1",
  kind: "managed" as const,
  authType: "oauth" as const,
  label: "Work",
  auth: {
    status: "authenticated" as const,
    badgeText: "OK",
    label: "Signed in",
    detail: null,
  },
  identity: { email: "a@example.com", tier: "pro", accountUuid: "uuid-1" },
  usageUpdatedAt: 1_700_000_000_000,
  rateLimitStatus: "near_limit" as const,
  rateLimitLimitedScopes: [
    { family: "sonnet", severity: "near_limit" as const },
  ],
  duplicateOfProfileId: "profile-0",
  ambientDriftNotice: {
    previousEmail: "old@example.com",
    changedAt: 1_699_999_999_999,
  },
  accentColor: "#ef4444" as const,
  reusedTombstone: { label: "Old", accentColor: "#f97316" as const },
};

function fullyPopulatedV10BaseProviderState(providerId: string) {
  return {
    providerId,
    enabled: true,
    disabledBy: { userId: "u1", handle: "hardik", at: 1_700_000_000_000 },
    selected: { kind: "custom" as const, path: "/usr/local/bin/foo" },
    candidates: [
      {
        kind: "bundled" as const,
        path: "/bundled/foo",
        version: "1.0.0",
        available: true,
        versionPending: false,
      },
      {
        kind: "path" as const,
        path: "/usr/bin/foo",
        version: null,
        available: false,
        versionPending: true,
      },
    ],
    authPending: false,
    checkedAt: 1_700_000_000_000,
    apiKey: { supported: true, configured: true, source: "stored" as const },
    terminalAgentArgs: "--verbose",
    envOverrides: [
      { key: "FOO", value: "bar" },
      { key: "BAZ", value: null },
    ],
    loginCapability: {
      oauthArgs: ["login"],
      token: { vars: ["API_KEY"] },
      codePaste: {},
      terminalLogin: {},
    },
    availabilityPending: false,
    profiles: [FULLY_POPULATED_PROFILE_FOR_V10],
    managedInstallState: {
      status: "error" as const,
      reason: "network" as const,
      message: "registry unreachable",
      retryAtMs: 1_700_000_000_000,
    },
    versionVisibility: { differingSessionCount: 2 },
    advisory: { kind: "yank-rollback" as const, detail: "channel yanked" },
    cliBinaryResolved: true,
    auth: {
      status: "authenticated" as const,
      badgeText: "Signed in",
      label: "Provider label",
      detail: null,
    },
    nativeCapabilities: DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
  };
}

describe("downgradeProviderCliStateToV10 strips every later-than-v1.0 field", () => {
  const laterThanV10 = Object.keys(providerCliStateSchema.shape).filter(
    (key) => !(key in providerCliStateSchemaV10.shape),
  );

  const everyLaterFieldPresent = () =>
    providerCliStateSchema.parse({
      ...fullyPopulatedV10BaseProviderState("claude-code"),
      packId: "pack-claude-code",
      managedVersions: {
        autoDownload: true,
        pinnedVersion: null,
        updateAvailable: null,
        sharedWithProviders: ["codex"],
        totalSizeBytes: null,
        available: [],
      },
      managedVersionsUnavailable: { reason: "network" },
      nextRunBinary: {
        kind: "managed",
        path: "/managed/claude-code/1.2.3/bin",
        version: "1.2.3",
      },
      cliBinaryResolved: false,
      antigravityCliPicker: true,
      antigravityCli: { path: "/usr/local/bin/agy", version: "1.5.23" },
      autoJudge: "traycer",
      nativeSubagents: true,
      managedLines: [
        {
          line: 1,
          candidate: {
            kind: "bundled",
            path: "",
            version: null,
            available: false,
            versionPending: false,
          },
          packId: null,
          managedInstallState: null,
          managedVersions: null,
          managedVersionsUnavailable: null,
        },
      ],
      macosRequirement: {
        runningMacos: "13.6",
        managed: { requiredMacos: "14.0" },
        launch: { requiredMacos: "14.0" },
        refusedVersions: [{ version: "2.0.0", requiredMacos: "15.0" }],
      },
      chatsFollow: true,
      nativeMemory: false,
      nativeMemorySupported: true,
      hiddenModelProviders: ["openrouter"],
    });

  it("has a non-empty obligation set, so nothing below can pass vacuously", () => {
    expect(laterThanV10.length).toBeGreaterThan(0);
  });

  it("the fixture carries every one of them - else the strip check is hollow", () => {
    const live = everyLaterFieldPresent();
    expect(laterThanV10.filter((key) => key in live).sort()).toEqual(
      [...laterThanV10].sort(),
    );
    expect(live.macosRequirement).toEqual({
      runningMacos: "13.6",
      managed: { requiredMacos: "14.0" },
      launch: { requiredMacos: "14.0" },
      refusedVersions: [{ version: "2.0.0", requiredMacos: "15.0" }],
    });
  });

  it("downgrades without vanishing, and none of them survive", () => {
    const downgraded = downgradeProviderCliStateToV10(everyLaterFieldPresent());
    expect(downgraded).not.toBeNull();
    for (const key of laterThanV10) {
      expect(downgraded).not.toHaveProperty(key);
    }
    expect(providerCliStateSchemaV10.safeParse(downgraded).success).toBe(true);
  });

  it("every live provider id is either in providerIdSchemaV70 or a stated post-v7.0 id", () => {
    const POST_V70_PROVIDER_IDS = [
      "reasonix",
      "antigravity",
      "commandcode",
    ] as const;
    expect(providerIdSchemaV70.options).toContain("huggingface");
    expect([...providerIdSchema.options].sort()).toEqual(
      [...providerIdSchemaV70.options, ...POST_V70_PROVIDER_IDS].sort(),
    );
    for (const id of POST_V70_PROVIDER_IDS) {
      expect(providerIdSchemaV70.options).not.toContain(id);
    }
  });
});

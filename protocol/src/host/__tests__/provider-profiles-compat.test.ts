import { describe, expect, it } from "vitest";
import { validateVersionedRpcRegistry } from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  downgradeProviderCliStateToV10,
  providerCliStateSchema,
  providerCliStateSchemaV10,
  providerMutationCliStateSchemaV20,
  providerProfileActionSchema,
  providersAwaitLoginRequestSchema,
  providersAwaitLoginResponseSchema,
  providersAwaitLoginResponseSchemaV21,
  providersSetEnabledRequestSchemaV22,
  providersStartLoginResponseSchemaV12,
  providersStartLoginResponseSchemaV13,
} from "@traycer/protocol/host/provider-schemas";
import { chatRunSettingsSchema } from "@traycer/protocol/persistence/epic/foundation";
import {
  grokChatSessionAnchorSchema,
  claudeChatSessionAnchorSchema,
} from "@traycer/protocol/persistence/epic/senders";
import { claudeTuiAgentSchema } from "@traycer/protocol/persistence/epic/tui-agents";

/**
 * Multi-profile protocol ticket coverage: every additive field parses old
 * (pre-profile) persisted shapes with `profileId`/`labelSnapshot`/
 * `accountUuid` defaulting to null, and every downgrade bridge that targets a
 * frozen/strict pre-profile wire shape strips the new fields instead of
 * failing the parse.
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
  };
}

const sessionWorkspaceSnapshot = {
  workspaceKind: "session-snapshot" as const,
  primaryWorkspace: "/repo",
};

describe("hostRpcRegistry provider profile lines", () => {
  it("passes schema compatibility for the providers.startLogin / providers.setEnabled lines", () => {
    expect(() =>
      validateVersionedRpcRegistry({
        "providers.startLogin": hostRpcRegistry["providers.startLogin"],
        "providers.setEnabled": hostRpcRegistry["providers.setEnabled"],
      }),
    ).not.toThrow();
  });
});

describe("legacy (pre-profile) persisted artifacts parse with profile defaults", () => {
  it("chatRunSettingsSchema defaults profileId to null", () => {
    const legacy = {
      harnessId: "claude",
      model: "claude-opus-4",
      permissionMode: "supervised",
      reasoningEffort: null,
      agentMode: "regular",
    };
    const parsed = chatRunSettingsSchema.parse(legacy);
    expect(parsed.profileId).toBeNull();
  });

  it("baseTuiAgentFields (via claudeTuiAgentSchema) defaults profileId to null", () => {
    const legacy = {
      harnessId: "claude",
      id: "agent-1",
      parentId: null,
      title: "",
      isTitleEditedByUser: false,
      createdAt: 0,
      updatedAt: 0,
      hostId: "host-1",
      userId: "user-1",
      workspaceFolders: [],
      model: null,
      agentMode: "regular",
      harnessSessionId: "session-1",
    };
    const parsed = claudeTuiAgentSchema.parse(legacy);
    expect(parsed.profileId).toBeNull();
  });

  it("chatSessionAnchorSchema variants default profileId/labelSnapshot/accountUuid to null", () => {
    const legacyClaudeAnchor = {
      harnessId: "claude",
      hostId: "host-1",
      sessionId: "session-1",
      sessionWorkspaceSnapshot,
      claudeMessageUuid: "uuid-1",
      createdAt: 0,
    };
    const parsedClaude =
      claudeChatSessionAnchorSchema.parse(legacyClaudeAnchor);
    expect(parsedClaude.profileId).toBeNull();
    expect(parsedClaude.labelSnapshot).toBeNull();
    expect(parsedClaude.accountUuid).toBeNull();

    // Grok has no discriminating field beyond the shared shape - covers the
    // eight ACP-style anchors that share this exact structure.
    const legacyGrokAnchor = {
      harnessId: "grok",
      hostId: "host-1",
      sessionId: "session-1",
      sessionWorkspaceSnapshot,
      createdAt: 0,
    };
    const parsedGrok = grokChatSessionAnchorSchema.parse(legacyGrokAnchor);
    expect(parsedGrok.profileId).toBeNull();
    expect(parsedGrok.labelSnapshot).toBeNull();
    expect(parsedGrok.accountUuid).toBeNull();
  });
});

describe("ProviderCliState.profiles[] downgrade to v1.0", () => {
  it("strips profiles (and availabilityPending) before the strict v1.0 parse", () => {
    const state = providerCliStateSchema.parse({
      ...providerState("claude-code"),
      profiles: [
        {
          profileId: "profile-1",
          kind: "managed" as const,
          authType: "oauth" as const,
          label: "Work",
          auth: {
            status: "authenticated" as const,
            badgeText: null,
            label: null,
            detail: null,
          },
          identity: {
            email: "work@example.com",
            tier: "max",
            accountUuid: "uuid-1",
          },
          usageUpdatedAt: 1735689600000,
          duplicateOfProfileId: "profile-0",
          ambientDriftNotice: {
            previousEmail: "alice@example.com",
            changedAt: 1735689600000,
          },
        },
      ],
    });
    expect(state.profiles).toHaveLength(1);

    const downgraded = downgradeProviderCliStateToV10(state);
    expect(downgraded).not.toBeNull();
    // `providerCliStateSchemaV10` is a strict object - re-parsing the
    // downgraded value proves no profile/identity data survived (a strict
    // parse would reject any leftover unknown key).
    expect(providerCliStateSchemaV10.safeParse(downgraded).success).toBe(true);
    expect(downgraded).not.toHaveProperty("profiles");
    expect(JSON.stringify(downgraded)).not.toContain("alice@example.com");
  });

  it("still downgrades a provider with no profiles[] (old host build)", () => {
    const state = providerCliStateSchema.parse(providerState("codex"));
    const downgraded = downgradeProviderCliStateToV10(state);
    expect(downgraded).not.toBeNull();
    expect(downgraded).not.toHaveProperty("profiles");
  });

  it("defaults duplicateOfProfileId and ambientDriftNotice to null when omitted", () => {
    const state = providerCliStateSchema.parse({
      ...providerState("claude-code"),
      profiles: [
        {
          profileId: "profile-1",
          kind: "ambient" as const,
          authType: "oauth" as const,
          label: "Terminal account",
          auth: {
            status: "authenticated" as const,
            badgeText: null,
            label: null,
            detail: null,
          },
          identity: null,
          usageUpdatedAt: null,
          // duplicateOfProfileId / ambientDriftNotice deliberately omitted -
          // covers a host build that predates these two fields.
        },
      ],
    });
    expect(state.profiles[0].duplicateOfProfileId).toBeNull();
    expect(state.profiles[0].ambientDriftNotice).toBeNull();
    // Same old-host guard as the two fields above: a build that predates
    // rateLimitLimitedScopes yields null (profile-level fallback in the GUI).
    expect(state.profiles[0].rateLimitLimitedScopes).toBeNull();
  });

  it("degrades a malformed rateLimitLimitedScopes to null without dropping the profile", () => {
    const state = providerCliStateSchema.parse({
      ...providerState("claude-code"),
      profiles: [
        {
          profileId: "profile-1",
          kind: "managed" as const,
          authType: "oauth" as const,
          label: "Work",
          auth: {
            status: "authenticated" as const,
            badgeText: null,
            label: null,
            detail: null,
          },
          identity: null,
          usageUpdatedAt: null,
          // A newer host's severity vocabulary grew a value this client's
          // frozen enum doesn't know - the whole field must degrade to null
          // (profile-level fallback) instead of wiping the profile via the
          // array-level `.catch([])` on `profiles`.
          rateLimitLimitedScopes: [{ family: "Fable", severity: "soft_limit" }],
        },
      ],
    });
    expect(state.profiles).toHaveLength(1);
    expect(state.profiles[0].rateLimitLimitedScopes).toBeNull();
  });

  it("degrades an out-of-palette reusedTombstone.accentColor to null without dropping the profile or the profiles array", () => {
    const state = providerCliStateSchema.parse({
      ...providerState("claude-code"),
      profiles: [
        {
          profileId: "profile-1",
          kind: "managed" as const,
          authType: "oauth" as const,
          label: "Work",
          auth: {
            status: "authenticated" as const,
            badgeText: null,
            label: null,
            detail: null,
          },
          identity: null,
          usageUpdatedAt: null,
          // A newer host's palette grew a color this client's frozen enum
          // doesn't know about - the array-level `.catch([])` on `profiles`
          // would otherwise silently wipe every profile for this provider.
          reusedTombstone: { label: "Old Work", accentColor: "#ffffff" },
        },
      ],
    });
    expect(state.profiles).toHaveLength(1);
    expect(state.profiles[0].reusedTombstone).toEqual({
      label: "Old Work",
      accentColor: null,
    });
  });
});

const stateWithProfile = providerCliStateSchema.parse({
  ...providerState("claude-code"),
  profiles: [
    {
      profileId: "profile-1",
      kind: "managed" as const,
      authType: "oauth" as const,
      label: "Work",
      auth: {
        status: "authenticated" as const,
        badgeText: null,
        label: null,
        detail: null,
      },
      identity: {
        email: "work@example.com",
        tier: "max",
        accountUuid: "uuid-1",
      },
      usageUpdatedAt: 1735689600000,
      duplicateOfProfileId: "profile-0",
      ambientDriftNotice: {
        previousEmail: "alice@example.com",
        changedAt: 1735689600000,
      },
    },
  ],
});

describe("provider.* mutation major-2 lines predate profiles[]", () => {
  it("providerMutationCliStateSchemaV20 drops an unmodeled profiles key on parse", () => {
    const parsed = providerMutationCliStateSchemaV20.parse(stateWithProfile);
    expect(parsed).not.toHaveProperty("profiles");
  });
});

describe("providers.startLogin pending / pack fallback decoding", () => {
  it("the v1.3 schema parses a body without pending/pack to null", () => {
    const parsed = providersStartLoginResponseSchemaV13.parse({
      url: null,
      started: true,
      profileId: null,
      userCode: null,
      failure: null,
    });
    expect(parsed.pending).toBeNull();
    expect(parsed.pack).toBeNull();
  });

  it("maps an unknown pending value to null rather than failing the parse", () => {
    const parsed = providersStartLoginResponseSchemaV13.parse({
      url: null,
      started: false,
      profileId: null,
      userCode: null,
      failure: null,
      // A future host's `pending` vocabulary grew a value this build has
      // never heard of - it reads as "not started", not as a parse failure.
      pending: "a-future-pending-kind",
      pack: null,
    });
    expect(parsed.pending).toBeNull();
  });

  it("maps an unknown pack.reason to 'unknown' rather than failing the parse", () => {
    const parsed = providersStartLoginResponseSchemaV13.parse({
      url: null,
      started: false,
      profileId: null,
      userCode: null,
      failure: null,
      pending: "pack_preparing",
      pack: {
        percent: 10,
        // Same degrade-not-fail contract as `pending`: an install-error
        // reason this build has never heard of is still a failed install.
        reason: "a-future-error-reason",
        retryAtMs: null,
      },
    });
    expect(parsed.pack).toEqual({
      percent: 10,
      reason: "unknown",
      retryAtMs: null,
    });
  });

  it("the v1.2 schema drops pending and pack from a v1.3 body", () => {
    const v13Body = providersStartLoginResponseSchemaV13.parse({
      url: null,
      started: false,
      profileId: null,
      userCode: null,
      failure: null,
      pending: "starting",
      pack: null,
    });
    const parsedAsV12 = providersStartLoginResponseSchemaV12.parse(v13Body);
    expect(parsedAsV12).not.toHaveProperty("pending");
    expect(parsedAsV12).not.toHaveProperty("pack");
    expect(parsedAsV12).toEqual({
      url: null,
      started: false,
      profileId: null,
      userCode: null,
      failure: null,
    });
  });
});

describe("providers.awaitLogin wire compatibility", () => {
  const refusal = {
    reason: "Your current account is not eligible for Antigravity.",
    actionUrl: "https://accounts.google.com/signin/continue?sarp=1",
  };

  it("parses a 2.2 response with a refusal", () => {
    const parsed = providersAwaitLoginResponseSchema.parse({
      state: null,
      refusal,
    });
    expect(parsed.refusal).toEqual(refusal);
    expect(parsed.state).toBeNull();
  });

  it("accepts a refusal that offers no action link", () => {
    const parsed = providersAwaitLoginResponseSchema.parse({
      state: null,
      refusal: { reason: "No.", actionUrl: null },
    });
    expect(parsed.refusal).toEqual({ reason: "No.", actionUrl: null });
  });

  it("defaults refusal to null when the response omits it", () => {
    const parsed = providersAwaitLoginResponseSchema.parse({ state: null });
    expect(parsed.refusal).toBeNull();
    expect(parsed.existingProfileId).toBeNull();
    expect(parsed.codeRejected).toBe(false);
  });

  it("rejects a refusal without a reason", () => {
    expect(
      providersAwaitLoginResponseSchema.safeParse({
        state: null,
        refusal: { actionUrl: null },
      }).success,
    ).toBe(false);
  });

  it("keeps the frozen 2.1 response schema free of refusal", () => {
    const parsed = providersAwaitLoginResponseSchemaV21.parse({
      state: null,
      refusal,
    });
    expect(parsed).not.toHaveProperty("refusal");
    expect(parsed.state).toBeNull();
  });

  it("wires 2.7 to the live schema", () => {
    const line = hostRpcRegistry["providers.awaitLogin"][2];
    expect(line.latestMinor).toBe(7);
    expect(line.versions[7].contract.requestSchema).toBe(
      providersAwaitLoginRequestSchema,
    );
    expect(line.versions[7].contract.responseSchema).toBe(
      providersAwaitLoginResponseSchema,
    );
    const waiting = {
      state: null,
      existingProfileId: null,
      codeRejected: false,
      refusal: null,
      installation: {
        kind: "waiting-for-readers",
        admissionId: "admission-opaque-1",
        count: 2,
      },
      profileOutcome: { kind: "signed-in", profileId: "row-1" },
    };
    const parsed = line.versions[7].contract.responseSchema.parse(waiting);
    expect(parsed.installation).toEqual({
      kind: "waiting-for-readers",
      admissionId: "admission-opaque-1",
      count: 2,
    });
    expect(parsed.profileOutcome).toEqual({
      kind: "signed-in",
      profileId: "row-1",
    });
  });
});

describe("providers.setEnabled profileAction validation", () => {
  it("accepts recolor only with a palette accent color", () => {
    expect(
      providerProfileActionSchema.safeParse({
        type: "recolor",
        profileId: "profile-1",
        accentColor: "#14b8a6",
      }).success,
    ).toBe(true);
    expect(
      providerProfileActionSchema.safeParse({
        type: "recolor",
        profileId: "profile-1",
        accentColor: "#ffffff",
      }).success,
    ).toBe(false);
  });

  it("accepts acknowledgeAmbientDrift with no profileId on providers.setEnabled@2.2+", () => {
    expect(
      providersSetEnabledRequestSchemaV22.safeParse({
        providerId: "claude-code",
        enabled: true,
        profileAction: { type: "acknowledgeAmbientDrift" },
      }).success,
    ).toBe(true);
    expect(
      providerProfileActionSchema.safeParse({
        type: "acknowledgeAmbientDrift",
      }).success,
    ).toBe(true);
  });
});

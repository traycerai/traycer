import { describe, expect, it } from "vitest";
import {
  downgradeRequestAcrossMajors,
  downgradeResponseAcrossMajors,
  upgradeRequestToVersion,
  upgradeResponseToVersion,
  validateVersionedRpcRegistry,
} from "@traycer/protocol/framework/index";
import { hostRpcRegistry } from "@traycer/protocol/host/index";
import {
  downgradeProviderCliStateToV10,
  providersListResponseSchema,
  providerCliStateSchema,
  providerCliStateSchemaV10,
  providerCliStateSchemaV20,
  providerCliStateSchemaV30,
  providerMutationCliStateSchemaV20,
  providerProfileActionSchema,
  providersAwaitLoginRequestSchema,
  providersAwaitLoginRequestSchemaV23,
  providersAwaitLoginResponseSchema,
  providersAwaitLoginResponseSchemaV21,
  providersAwaitLoginResponseSchemaV23,
  providersAwaitLoginResponseSchemaV24,
  providersAwaitLoginResponseSchemaV25,
  providersListResponseSchemaV20,
  providersListResponseSchemaV30,
  providersSetEnabledRequestSchemaV21,
  providersStartLoginResponseSchemaV12,
  providersStartLoginResponseSchemaV13,
} from "@traycer/protocol/host/provider-schemas";
// Construction is structural-only. The full schema-compatibility pass over
// these lines is the explicit `validateVersionedRpcRegistry` below, which holds
// `providers.startLogin@1.1` / `providers.setEnabled@2.1` and their bridges.
import {
  providersAwaitLoginDowngradeV22ToV10,
  providersSetEnabledDowngradeV2ToV1,
} from "@traycer/protocol/host/registry";
import { prepareTuiLaunchRequestSchema } from "@traycer/protocol/host/agent/tui/unary-schemas";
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

function latestProvidersListResponse(input: unknown) {
  return {
    ...providersListResponseSchema.parse(input),
    shownCopy: null,
    shownRows: null,
  };
}

const sessionWorkspaceSnapshot = {
  workspaceKind: "session-snapshot" as const,
  primaryWorkspace: "/repo",
};

describe("hostRpcRegistry provider profile lines", () => {
  it("passes schema compatibility for the providers.startLogin@1.1 / providers.setEnabled@2.1 lines", () => {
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

  it("prepareTuiLaunchRequestSchema defaults profileId to null", () => {
    const legacy = {
      harnessId: "codex",
      epicId: "epic-1",
      model: null,
      agentMode: "regular",
      tuiAgentId: "agent-1",
      harnessSessionId: null,
    };
    const parsed = prepareTuiLaunchRequestSchema.parse(legacy);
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

describe("providers.list latest -> v2.0 downgrade strips profiles[]", () => {
  it("providerCliStateSchemaV20 drops an unmodeled profiles key on parse", () => {
    // Regression guard for the leak this frozen schema used to have: it was
    // defined via `.extend()` on the live (growing) schema, so it silently
    // inherited `profiles` instead of staying pinned to what v2.0 shipped.
    const parsed = providerCliStateSchemaV20.parse(stateWithProfile);
    expect(parsed).not.toHaveProperty("profiles");
  });

  it("downgradeProviderCliStateListToV20 never leaks profile identity to a v2.0 caller", () => {
    // Latest major carries profiles[]; the path from latest → v2.0 must strip
    // them. The major is spelled out because `downgradeResponseAcrossMajors`
    // resolves it at the type level, so it cannot be read off the registry at
    // runtime - it has to be bumped by hand every time a new major opens
    // (v5.0, v6.0, v7.0 and v8.0 were each frozen by a release; v9.0 is the
    // newest line and is not released yet). The latest major also carries
    // `nativeCapabilities` and `native`, which this downgrade strips alongside
    // `profiles`.
    const downgraded = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.list"],
      10,
      2,
      latestProvidersListResponse({
        providers: [stateWithProfile],
        native: null,
        shownCopy: null,

        shownRows: null,
      }),
    );
    expect(downgraded.ok).toBe(true);
    if (!downgraded.ok) return;
    expect(downgraded.value.providers[0]).not.toHaveProperty("profiles");
    // Belt-and-suspenders: prove the email itself (both the live identity
    // and the ambient-drift notice's previous email) is gone from the wire
    // value, not just hidden behind the schema's field list.
    const serialized = JSON.stringify(downgraded.value);
    expect(serialized).not.toContain("work@example.com");
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("profile-0");
  });
});

describe("providers.list v3.0 line predates profiles[]", () => {
  it("providerCliStateSchemaV30 drops an unmodeled profiles key on parse", () => {
    // The v3.0 line shipped without profiles - the frozen shape must stay
    // pinned to what released v3.0 hosts actually send, not inherit the
    // field the live shape grew mid-line.
    const parsed = providerCliStateSchemaV30.parse(stateWithProfile);
    expect(parsed).not.toHaveProperty("profiles");
  });

  it("upgrades a pre-profiles v3.0 response to v4.0 with profiles: []", () => {
    // Released-host crash regression: a v3.0 host (e.g. host 1.1.6) sends
    // providers without any `profiles` key. The 3.0 -> 4.0 upgrade must hand
    // the caller providers matching the live contract - `profiles: []`, never
    // undefined (the GUI reads `provider.profiles.some(...)` unconditionally).
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["providers.list"],
      { major: 3, minor: 0 },
      { major: 4, minor: 0 },
      providersListResponseSchemaV30.parse({
        providers: [providerState("amp")],
      }),
    );
    expect(upgraded.providers[0].profiles).toEqual([]);
  });

  it("upgrades a v2.0 response to v4.0 with profiles: [] along the chain", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["providers.list"],
      { major: 2, minor: 0 },
      { major: 4, minor: 0 },
      providersListResponseSchemaV20.parse({
        providers: [providerState("codex")],
      }),
    );
    expect(upgraded.providers[0].profiles).toEqual([]);
  });

  it("latest -> v3.0 downgrade never leaks profile identity to a v3.0 caller", () => {
    const downgraded = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.list"],
      10,
      3,
      latestProvidersListResponse({
        providers: [stateWithProfile],
        native: null,
        shownCopy: null,

        shownRows: null,
      }),
    );
    expect(downgraded.ok).toBe(true);
    if (!downgraded.ok) return;
    expect(downgraded.value.providers[0]).not.toHaveProperty("profiles");
    const serialized = JSON.stringify(downgraded.value);
    expect(serialized).not.toContain("work@example.com");
    expect(serialized).not.toContain("alice@example.com");
    expect(serialized).not.toContain("profile-0");
  });
});

describe("provider.* mutation major-2 lines predate profiles[]", () => {
  it("providerMutationCliStateSchemaV20 drops an unmodeled profiles key on parse", () => {
    // The released 2.0 mutation responses reused the live state and silently
    // gained `profiles` - the frozen shape must stay pinned to what released
    // 2.0 hosts actually send (and what host-side projection onto 2.0 may
    // put on the wire).
    const parsed = providerMutationCliStateSchemaV20.parse(stateWithProfile);
    expect(parsed).not.toHaveProperty("profiles");
  });

  it("upgrades a released 2.0 setSelection response to 2.1 with profiles: []", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["providers.setSelection"],
      { major: 2, minor: 0 },
      { major: 2, minor: 1 },
      {
        state: providerMutationCliStateSchemaV20.parse(
          providerState("claude-code"),
        ),
      },
    );
    expect(upgraded.state.profiles).toEqual([]);
  });

  it("upgrades a 1.0 setEnabled response to the 2.1 canonical along the chain", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["providers.setEnabled"],
      { major: 1, minor: 0 },
      { major: 2, minor: 1 },
      {
        state: providerCliStateSchemaV10.parse(providerState("codex")),
      },
    );
    expect(upgraded.state.profiles).toEqual([]);
    expect(upgraded.state.availabilityPending).toBe(false);
  });

  it("upgrades a released 2.0 awaitLogin response to 2.1 with profiles and existingProfileId defaults", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["providers.awaitLogin"],
      { major: 2, minor: 0 },
      { major: 2, minor: 1 },
      {
        state: providerMutationCliStateSchemaV20.parse(
          providerState("claude-code"),
        ),
      },
    );
    expect(upgraded.state?.profiles).toEqual([]);
    expect(upgraded.existingProfileId).toBeNull();

    const upgradedNull = upgradeResponseToVersion(
      hostRpcRegistry["providers.awaitLogin"],
      { major: 2, minor: 0 },
      { major: 2, minor: 1 },
      { state: null },
    );
    expect(upgradedNull.state).toBeNull();
    expect(upgradedNull.existingProfileId).toBeNull();
  });

  it("upgrades a released 2.0 awaitLogin request to 2.1 with profileId: null and mcpAuth: null", () => {
    const upgraded = upgradeRequestToVersion(
      hostRpcRegistry["providers.awaitLogin"],
      { major: 2, minor: 0 },
      { major: 2, minor: 1 },
      { providerId: "claude-code" },
    );
    expect(upgraded).toEqual({
      providerId: "claude-code",
      profileId: null,
    });
  });

  it("2.1 -> 1.0 downgrade still strips profiles and profile identity", () => {
    const downgraded = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.setSelection"],
      2,
      1,
      { state: stateWithProfile },
    );
    expect(downgraded.ok).toBe(true);
    if (!downgraded.ok) return;
    expect(downgraded.value.state).not.toHaveProperty("profiles");
    expect(JSON.stringify(downgraded.value)).not.toContain("work@example.com");
  });
});

describe("providers.startLogin@1.2 (device-code userCode / failure)", () => {
  it("upgrades a v1.1 response to v1.2 with userCode and failure defaulted to null", () => {
    const upgradedResponse = upgradeResponseToVersion(
      hostRpcRegistry["providers.startLogin"],
      { major: 1, minor: 1 },
      { major: 1, minor: 2 },
      { url: null, started: true, profileId: "profile-1" },
    );
    expect(upgradedResponse).toEqual({
      url: null,
      started: true,
      profileId: "profile-1",
      userCode: null,
      failure: null,
    });
  });
});

describe("providers.startLogin@1.3 (pending / pack)", () => {
  it("upgrades a v1.2 response to v1.3 with pending and pack defaulted to null", () => {
    const upgradedResponse = upgradeResponseToVersion(
      hostRpcRegistry["providers.startLogin"],
      { major: 1, minor: 2 },
      { major: 1, minor: 3 },
      {
        url: null,
        started: true,
        profileId: "profile-1",
        userCode: null,
        failure: null,
      },
    );
    expect(upgradedResponse).toEqual({
      url: null,
      started: true,
      profileId: "profile-1",
      userCode: null,
      failure: null,
      pending: null,
      pack: null,
    });
  });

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

describe("providers.startLogin@1.1 (create profile / re-login to a profile)", () => {
  it("upgrades a v1.0 request/response to v1.1 with profile fields defaulted to null", () => {
    const upgradedRequest = upgradeRequestToVersion(
      hostRpcRegistry["providers.startLogin"],
      { major: 1, minor: 0 },
      { major: 1, minor: 1 },
      { providerId: "claude-code" },
    );
    expect(upgradedRequest).toEqual({
      providerId: "claude-code",
      profileId: null,
      createProfile: null,
    });

    const upgradedResponse = upgradeResponseToVersion(
      hostRpcRegistry["providers.startLogin"],
      { major: 1, minor: 0 },
      { major: 1, minor: 1 },
      { url: null, started: true },
    );
    expect(upgradedResponse).toEqual({
      url: null,
      started: true,
      profileId: null,
    });
  });
});

describe("providers.awaitLogin v2->v1 downgrade strips profileId", () => {
  it("drops profileId before the strict v1.0 request parse", () => {
    const downgraded = providersAwaitLoginDowngradeV22ToV10.downgradeRequest({
      providerId: "claude-code",
      profileId: "profile-1",
    });
    expect(downgraded).toEqual({
      ok: true,
      value: { providerId: "claude-code" },
    });
  });

  it("round-trips through the registry (major 2 -> major 1)", () => {
    const downgraded = downgradeRequestAcrossMajors(
      hostRpcRegistry["providers.awaitLogin"],
      2,
      1,
      { providerId: "codex", profileId: "profile-1" },
    );
    expect(downgraded).toEqual({ ok: true, value: { providerId: "codex" } });
  });
});

describe("providers.awaitLogin wire compatibility", () => {
  const refusal = {
    reason: "Your current account is not eligible for Antigravity.",
    actionUrl: "https://accounts.google.com/signin/continue?sarp=1",
  };

  it("upgrades a 2.1 response to 2.2 with refusal: null, keeping the rest", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["providers.awaitLogin"],
      { major: 2, minor: 1 },
      { major: 2, minor: 2 },
      { state: null, existingProfileId: "profile-1", codeRejected: true },
    );
    expect(upgraded).toEqual({
      state: null,
      existingProfileId: "profile-1",
      codeRejected: true,
      refusal: null,
    });
  });

  it("upgrades a 2.0 response across both minors to 2.2 with refusal: null", () => {
    const upgraded = upgradeResponseToVersion(
      hostRpcRegistry["providers.awaitLogin"],
      { major: 2, minor: 0 },
      { major: 2, minor: 2 },
      { state: null },
    );
    expect(upgraded.state).toBeNull();
    expect(upgraded.existingProfileId).toBeNull();
    expect(upgraded.codeRejected).toBe(false);
    expect(upgraded.refusal).toBeNull();
  });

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

  it("wires 2.1 to 2.5 to frozen schemas and 2.6 to the live schema", () => {
    const line = hostRpcRegistry["providers.awaitLogin"][2];
    expect(line.latestMinor).toBe(6);
    expect(line.versions[3].contract.requestSchema).toBe(
      providersAwaitLoginRequestSchemaV23,
    );
    expect(line.versions[3].contract.responseSchema).toBe(
      providersAwaitLoginResponseSchemaV23,
    );
    expect(line.versions[4].contract.requestSchema).toBe(
      providersAwaitLoginRequestSchemaV23,
    );
    expect(line.versions[4].contract.responseSchema).toBe(
      providersAwaitLoginResponseSchemaV24,
    );
    expect(line.versions[5].contract.requestSchema).toBe(
      providersAwaitLoginRequestSchema,
    );
    expect(line.versions[5].contract.responseSchema).toBe(
      providersAwaitLoginResponseSchemaV25,
    );
    expect(line.versions[6].contract.responseSchema).toBe(
      providersAwaitLoginResponseSchema,
    );
    expect(
      line.versions[1].contract.responseSchema.parse({ state: null, refusal }),
    ).not.toHaveProperty("refusal");
    expect(
      line.versions[2].contract.responseSchema.parse({ state: null, refusal })
        .refusal,
    ).toEqual(refusal);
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
    };
    const frozen = line.versions[2].contract.responseSchema.parse(waiting);
    expect(frozen.state).toBeNull();
    expect(frozen).not.toHaveProperty("installation");
    expect(
      line.versions[3].contract.responseSchema.parse(waiting).installation,
    ).toEqual({
      kind: "waiting-for-readers",
      admissionId: "admission-opaque-1",
      count: 2,
    });
    expect(
      line.versions[3].contract.responseSchema.parse({
        ...waiting,
        profileOutcome: { kind: "signed-in", profileId: "row-1" },
      }),
    ).not.toHaveProperty("profileOutcome");
    expect(
      line.versions[4].contract.responseSchema.parse({
        ...waiting,
        profileOutcome: { kind: "signed-in", profileId: "row-1" },
      }).profileOutcome,
    ).toEqual({ kind: "signed-in", profileId: "row-1" });
    expect(
      providersAwaitLoginResponseSchemaV23.parse({ state: null }),
    ).not.toHaveProperty("profileOutcome");
  });

  it("upgrades the frozen 2.2 request and response into frozen 2.3 wait fields", () => {
    const upgradedRequest = upgradeRequestToVersion(
      hostRpcRegistry["providers.awaitLogin"],
      { major: 2, minor: 2 },
      { major: 2, minor: 3 },
      { providerId: "codex", profileId: "profile-1" },
    );
    expect(upgradedRequest).toEqual({
      providerId: "codex",
      profileId: "profile-1",
      lastSeenReaderCount: null,
    });
    const upgradedResponse = upgradeResponseToVersion(
      hostRpcRegistry["providers.awaitLogin"],
      { major: 2, minor: 2 },
      { major: 2, minor: 3 },
      {
        state: null,
        existingProfileId: null,
        codeRejected: false,
        refusal: null,
      },
    );
    expect(upgradedResponse).toMatchObject({
      state: null,
      refusal: null,
      installation: null,
    });
  });

  it("downgrades a 2.2 response carrying a refusal to the v1.0 shape", () => {
    const downgraded = providersAwaitLoginDowngradeV22ToV10.downgradeResponse({
      state: null,
      existingProfileId: null,
      codeRejected: false,
      refusal,
    });
    expect(downgraded).toEqual({ ok: true, value: { state: null } });
  });

  it("downgrades a refused 2.2 response through the registry (major 2 -> major 1)", () => {
    const downgraded = downgradeResponseAcrossMajors(
      hostRpcRegistry["providers.awaitLogin"],
      2,
      1,
      {
        state: null,
        existingProfileId: null,
        codeRejected: false,
        refusal,
      },
    );
    expect(downgraded).toEqual({ ok: true, value: { state: null } });
  });
});

describe("providers.setEnabled@2.1 (profile rename/remove/recolor)", () => {
  it("upgrades a v2.0 request to v2.1 with profileAction/native defaulted to null", () => {
    const upgraded = upgradeRequestToVersion(
      hostRpcRegistry["providers.setEnabled"],
      { major: 2, minor: 0 },
      { major: 2, minor: 1 },
      { providerId: "claude-code", enabled: true },
    );
    expect(upgraded).toEqual({
      providerId: "claude-code",
      enabled: true,
      profileAction: null,
    });
  });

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

  it("drops profileAction before the strict v1.0 request parse", () => {
    const rename = providersSetEnabledDowngradeV2ToV1.downgradeRequest({
      providerId: "claude-code",
      enabled: true,
      profileAction: { type: "rename", profileId: "profile-1", label: "Work" },
    });
    expect(rename).toEqual({
      ok: true,
      value: { providerId: "claude-code", enabled: true },
    });

    const remove = providersSetEnabledDowngradeV2ToV1.downgradeRequest({
      providerId: "claude-code",
      enabled: true,
      profileAction: { type: "remove", profileId: "profile-1" },
    });
    expect(remove).toEqual({
      ok: true,
      value: { providerId: "claude-code", enabled: true },
    });

    const recolor = providersSetEnabledDowngradeV2ToV1.downgradeRequest({
      providerId: "claude-code",
      enabled: true,
      profileAction: {
        type: "recolor",
        profileId: "profile-1",
        accentColor: "#14b8a6",
      },
    });
    expect(recolor).toEqual({
      ok: true,
      value: { providerId: "claude-code", enabled: true },
    });
  });

  it("round-trips a plain (no profileAction) v1.0 request through the full major 2 -> major 1 downgrade", () => {
    const downgraded = downgradeRequestAcrossMajors(
      hostRpcRegistry["providers.setEnabled"],
      2,
      1,
      {
        providerId: "codex",
        enabled: false,
        profileAction: null,
      },
    );
    expect(downgraded).toEqual({
      ok: true,
      value: { providerId: "codex", enabled: false },
    });
  });
});

describe("acknowledgeAmbientDrift profileAction (rides the unreleased @2.1)", () => {
  // No frozen-@2.1 rejection case and no @2.1->@2.2 upgrade case here on
  // purpose: `acknowledgeAmbientDrift` widened the SAME unreleased `@2.1`
  // union the other profileActions ride (the released surface, host-v1.0.0,
  // negotiates `providers.setEnabled@2.0`), so there is no older @2.x peer
  // schema to freeze against - the @2.0/@1.0 cases above already cover every
  // released-peer path.
  it("the @2.1 request schema accepts acknowledgeAmbientDrift with no profileId", () => {
    expect(
      providersSetEnabledRequestSchemaV21.safeParse({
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

  it("drops profileAction (acknowledgeAmbientDrift included) before the strict v1.0 request parse, same as rename/remove/recolor", () => {
    const downgraded = providersSetEnabledDowngradeV2ToV1.downgradeRequest({
      providerId: "claude-code",
      enabled: true,
      profileAction: { type: "acknowledgeAmbientDrift" },
    });
    expect(downgraded).toEqual({
      ok: true,
      value: { providerId: "claude-code", enabled: true },
    });
  });

  it("round-trips an acknowledgeAmbientDrift request through the full major 2 -> major 1 downgrade", () => {
    const downgraded = downgradeRequestAcrossMajors(
      hostRpcRegistry["providers.setEnabled"],
      2,
      1,
      {
        providerId: "codex",
        enabled: true,
        profileAction: { type: "acknowledgeAmbientDrift" },
      },
    );
    expect(downgraded).toEqual({
      ok: true,
      value: { providerId: "codex", enabled: true },
    });
  });
});

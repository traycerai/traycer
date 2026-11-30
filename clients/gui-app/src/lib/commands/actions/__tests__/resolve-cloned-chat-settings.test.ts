import { beforeEach, describe, expect, it } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  hostRpcRegistry,
  type GuiHarnessOption,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { guiHarnessOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ProviderCliState,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { resolveClonedChatSettings } from "../resolve-cloned-chat-settings";

const BASE_SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet-4.5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const AMBIENT_PROFILE_BINDING: NonNullable<ChatRunSettings["profileBinding"]> =
  {
    kind: "key",
    key: {
      providerId: "claude-code",
      accountId: "acct-9",
      organizationId: null,
    },
  };

function profile(
  profileId: string,
  kind: "ambient" | "managed",
  label: string,
  account:
    | string
    | null
    | {
        readonly accountUuid: string | null;
        readonly enabled: boolean;
        readonly displayEmail: string | null;
      },
): ProviderProfile {
  const accountUuid =
    typeof account === "object" && account !== null
      ? account.accountUuid
      : account;
  const enabled =
    typeof account === "object" && account !== null ? account.enabled : true;
  const displayEmail =
    typeof account === "object" && account !== null
      ? account.displayEmail
      : null;
  return {
    profileId,
    enabled,
    kind,
    authType: "oauth",
    label,
    auth: {
      status: "authenticated",
      badgeText: null,
      label: null,
      detail: null,
    },
    identity:
      accountUuid === null
        ? null
        : { email: displayEmail, tier: null, accountUuid },
    ...(accountUuid === null
      ? {}
      : {
          credentialIdentity: {
            kind: "spend-scoped" as const,
            spendScopeKey: {
              providerId: "claude-code",
              accountId: accountUuid,
              organizationId: null,
            },
            provenance: "synthetic-test",
          },
        }),
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    accentColor: null,
    ambientDriftNotice: null,
  };
}

function provenProfile(
  hostId: string,
  profileId: string,
  registrationGen: number | null,
  overrides: Partial<ProviderProfile> | undefined,
): ProviderProfile {
  return {
    ...profile(profileId, "managed", "Work", null),
    environmentProfileId: "canonical-profile",
    environmentRecordProvenance: {
      hostId,
      environmentId: "environment-shared",
      providerId: "claude-code",
      profileId: "canonical-profile",
      joiningFence: 9,
      registrationGen,
    },
    ...overrides,
  };
}

function legacyAccountProfile(
  profileId: string,
  accountUuid: string,
): ProviderProfile {
  return profile(profileId, "managed", "Work", {
    accountUuid,
    enabled: true,
    displayEmail: "shared@example.test",
  });
}

function claudeState(profiles: ProviderProfile[]): ProviderCliState {
  return {
    providerId: "claude-code",
    enabled: true,
    disabledBy: null,
    selected: { kind: "bundled" },
    candidates: [],
    auth: {
      status: "authenticated",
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
      supportedTabs: ["general", "env", "usage"],
      mcp: null,
      plugins: null,
      skills: null,
      modelProviders: null,
    },
    managedInstallState: null,
    versionVisibility: null,
    advisory: null,
    profiles,
  };
}

/**
 * Record the target host's negotiated catalog line so it can PROVE it knows
 * `auto`.
 *
 * The clamp now takes two proofs - the target ROW's constraint and the target
 * HOST's line - because an unconstrained row on a pre-`auto` host says nothing
 * about the wire. Without this the registry answers `null`, which reads as
 * "cannot spell it" and demotes, which is the safe direction and exactly what
 * the sibling cases below assert.
 */
function targetHostKnowsAutoMode(): void {
  recordNegotiatedHostManifest(mockLocalHostEntry.hostId, {
    "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
  });
}

function currentProviderListPeer(hostId: string): void {
  providerListPeer(hostId, 14);
}

function legacyProviderListPeer(hostId: string): void {
  providerListPeer(hostId, 13);
}

function providerListPeer(hostId: string, minor: 13 | 14): void {
  recordNegotiatedHostManifest(hostId, {
    "providers.list": { major: 10, minor },
  });
}

function harnessOption(overrides: Partial<GuiHarnessOption>): GuiHarnessOption {
  return guiHarnessOptionSchema.parse({
    id: "claude",
    label: "Claude Code",
    available: true,
    error: null,
    modes: ["gui"],
    requiresApiKey: false,
    ...overrides,
  });
}

// `harnesses: null` means no `agent.gui.listHarnesses` handler is registered
// at all, so a call to it REJECTS - the same "absent handler" convention
// `profiles: null` already uses for `providers.list` below. Every existing
// call site passes `[]` because its `sourceSettings.permissionMode` is
// "supervised", not "auto" - `permissionModeForTarget` short-circuits before
// ever requesting the catalog, so the harnesses fixture is inert there.
function buildClient(
  profiles: ProviderProfile[] | null,
  harnesses: ReadonlyArray<GuiHarnessOption> | null,
): HostClient<HostRpcRegistry> {
  return buildClientWithProviderState(
    profiles === null ? null : claudeState(profiles),
    harnesses,
    undefined,
    undefined,
  );
}

function buildCloneClient(
  profiles: ProviderProfile[],
  hostId: string,
  gatewayCustody: boolean,
  profilesByRead: ReadonlyArray<ProviderProfile[]> | undefined,
): HostClient<HostRpcRegistry> {
  return buildClientWithProviderState(
    claudeState(profiles),
    [],
    {
      hostId,
      gatewayCustody,
    },
    profilesByRead?.map((readProfiles) => claudeState(readProfiles)),
  );
}

function buildClientWithProviderState(
  providerState: ProviderCliState | null,
  harnesses: ReadonlyArray<GuiHarnessOption> | null,
  binding:
    | { readonly hostId: string; readonly gatewayCustody: boolean }
    | undefined,
  providerStatesByRead: ReadonlyArray<ProviderCliState> | undefined,
): HostClient<HostRpcRegistry> {
  const hostId = binding?.hostId ?? mockLocalHostEntry.hostId;
  const gatewayCustody = binding?.gatewayCustody === true;
  const hostEntry = { ...mockLocalHostEntry, hostId };
  let providerListReadIndex = 0;
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: (requestedHostId) =>
      requestedHostId === hostId ? hostEntry : null,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        ...(providerState === null
          ? {}
          : {
              "providers.list": () => {
                const responseState =
                  providerStatesByRead?.[providerListReadIndex] ??
                  providerState;
                providerListReadIndex += 1;
                return {
                  providers: [responseState],
                  native: null,
                  ...(gatewayCustody
                    ? { credentialsManagedInAccount: true }
                    : {}),
                };
              },
            }),
        ...(harnesses === null
          ? {}
          : {
              // A fresh array: the response type is mutable, the fixture is
              // readonly, and vitest would never have said so.
              "agent.gui.listHarnesses": () => ({ harnesses: [...harnesses] }),
            }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(hostEntry);
}

describe("resolveClonedChatSettings", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
  });

  it("passes through Terminal selection without an account catalog", async () => {
    const ambientKey = {
      providerId: "claude-code",
      accountId: "acct-9",
      organizationId: null,
    } as const;
    const sourceSettings = {
      ...BASE_SETTINGS,
      profileBinding: { kind: "key" as const, key: ambientKey },
    };
    const targetClient = buildClient(null, []);
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: null,
      targetClient,
      explicitTargetProfileId: null,
    });
    expect(result).toEqual({
      status: "ready",
      settings: { ...sourceSettings, profileBinding: undefined },
      fallenBackToAmbient: false,
    });
  });

  it("keeps the enabled ambient OpenCode selection for a profileless clone", async () => {
    const sourceSettings: ChatRunSettings = {
      ...BASE_SETTINGS,
      harnessId: "opencode",
      profileId: null,
    };
    const targetClient = buildClientWithProviderState(
      {
        ...claudeState([profile("ambient", "ambient", "OpenCode", null)]),
        providerId: "opencode",
      },
      [],
      undefined,
      undefined,
    );
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: null,
      targetClient,
      explicitTargetProfileId: null,
    });

    if (result.status === "ready") {
      expect(result.settings).toBe(sourceSettings);
    }
    expect(result).toEqual({
      status: "ready",
      settings: sourceSettings,
      fallenBackToAmbient: false,
    });
  });

  it("matches legacy profiles by account key when their display emails differ", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const sourceClient = buildClient(
      [
        profile("source-work-uuid", "managed", "Work", {
          accountUuid: "acct-1",
          enabled: true,
          displayEmail: "old-address@example.test",
        }),
      ],
      [],
    );
    const targetClient = buildClient(
      [
        profile("ambient", "ambient", "Terminal account", "acct-9"),
        profile("target-work-uuid", "managed", "Work", {
          accountUuid: "acct-1",
          enabled: true,
          displayEmail: "new-address@example.test",
        }),
      ],
      [],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-work-uuid",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "acct-1",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it.each([
    {
      direction: "computer to sandbox",
      sourceCustody: false,
      targetCustody: true,
    },
    {
      direction: "sandbox to computer",
      sourceCustody: true,
      targetCustody: false,
    },
    {
      direction: "sandbox to sandbox",
      sourceCustody: true,
      targetCustody: true,
    },
  ])(
    "inherits the exact environment record for current peers: $direction",
    async ({ sourceCustody, targetCustody }) => {
      const sourceHostId = "00000000-0000-4000-8000-000000000101";
      const targetHostId = "00000000-0000-4000-8000-000000000102";
      currentProviderListPeer(sourceHostId);
      currentProviderListPeer(targetHostId);
      const sourceSettings = { ...BASE_SETTINGS, profileId: "source-profile" };
      const result = await resolveClonedChatSettings({
        sourceSettings,
        sourceClient: buildCloneClient(
          [
            provenProfile(
              sourceHostId,
              "source-profile",
              sourceCustody ? 2 : null,
              undefined,
            ),
          ],
          sourceHostId,
          sourceCustody,
          undefined,
        ),
        targetClient: buildCloneClient(
          [
            provenProfile(
              targetHostId,
              "target-profile",
              targetCustody ? 2 : null,
              undefined,
            ),
          ],
          targetHostId,
          targetCustody,
          undefined,
        ),
        explicitTargetProfileId: null,
      });

      expect(result).toEqual({
        status: "ready",
        settings: {
          ...sourceSettings,
          profileId: targetCustody ? "canonical-profile" : "target-profile",
          profileBinding: undefined,
        },
        fallenBackToAmbient: false,
      });
    },
  );

  it("uses exact source and destination proofs for a sandbox source with no recorded manifest", async () => {
    const sourceHostId = "00000000-0000-4000-8000-000000000129";
    const targetHostId = "00000000-0000-4000-8000-000000000130";
    currentProviderListPeer(targetHostId);
    const sourceSettings = {
      ...BASE_SETTINGS,
      profileId: "source-profile",
      profileBinding: AMBIENT_PROFILE_BINDING,
    };
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: buildCloneClient(
        [provenProfile(sourceHostId, "source-profile", 2, undefined)],
        sourceHostId,
        true,
        undefined,
      ),
      targetClient: buildCloneClient(
        [provenProfile(targetHostId, "destination-profile", null, undefined)],
        targetHostId,
        false,
        undefined,
      ),
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "destination-profile",
        profileBinding: undefined,
      },
      fallenBackToAmbient: false,
    });
  });

  it.each([
    {
      reason: "a stale source profile proof",
      sourceProfile: (hostId: string) =>
        provenProfile(hostId, "source-profile", 2, {
          environmentProfileId: "replaced-profile",
        }),
      destinationProfiles: (hostId: string) => [
        provenProfile(hostId, "target-profile", 2, undefined),
      ],
      expectedReason: "source-unidentified",
    },
    {
      reason: "a proof naming the wrong source host",
      sourceProfile: () =>
        provenProfile(
          "00000000-0000-4000-8000-000000000199",
          "source-profile",
          2,
          undefined,
        ),
      destinationProfiles: (hostId: string) => [
        provenProfile(hostId, "target-profile", 2, undefined),
      ],
      expectedReason: "source-unidentified",
    },
    {
      reason: "an absent destination record",
      sourceProfile: (hostId: string) =>
        provenProfile(hostId, "source-profile", 2, undefined),
      destinationProfiles: () => [],
      expectedReason: "not-on-destination",
    },
    {
      reason: "a signed-out destination record",
      sourceProfile: (hostId: string) =>
        provenProfile(hostId, "source-profile", 2, undefined),
      destinationProfiles: (hostId: string) => [
        provenProfile(hostId, "target-profile", 2, {
          personNotice: "needs-sign-in",
        }),
      ],
      expectedReason: "matching-profile-disabled",
    },
  ])(
    "requires profile selection for $reason",
    async ({ sourceProfile, destinationProfiles, expectedReason }) => {
      const sourceHostId = "00000000-0000-4000-8000-000000000111";
      const targetHostId = "00000000-0000-4000-8000-000000000112";
      currentProviderListPeer(sourceHostId);
      currentProviderListPeer(targetHostId);
      const targetProfiles = destinationProfiles(targetHostId);
      const result = await resolveClonedChatSettings({
        sourceSettings: { ...BASE_SETTINGS, profileId: "source-profile" },
        sourceClient: buildCloneClient(
          [sourceProfile(sourceHostId)],
          sourceHostId,
          true,
          undefined,
        ),
        targetClient: buildCloneClient(
          targetProfiles,
          targetHostId,
          true,
          undefined,
        ),
        explicitTargetProfileId: null,
      });

      expect(result).toEqual({
        status: "profile-selection-required",
        providerId: "claude-code",
        reason: expectedReason,
        matchedProfileId:
          expectedReason === "matching-profile-disabled"
            ? (targetProfiles[0]?.profileId ?? null)
            : null,
        targetProfiles,
      });
    },
  );

  it("uses the legacy account key when the source is 10.13 and the target is 10.14", async () => {
    const sourceHostId = "00000000-0000-4000-8000-000000000121";
    const targetHostId = "00000000-0000-4000-8000-000000000122";
    legacyProviderListPeer(sourceHostId);
    currentProviderListPeer(targetHostId);
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-profile" };
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: buildCloneClient(
        [legacyAccountProfile("source-profile", "legacy-shared-account")],
        sourceHostId,
        true,
        undefined,
      ),
      targetClient: buildCloneClient(
        [legacyAccountProfile("target-profile", "legacy-shared-account")],
        targetHostId,
        false,
        undefined,
      ),
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-profile",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "legacy-shared-account",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it("uses the legacy account key when the source is 10.14 and the target is 10.13", async () => {
    const sourceHostId = "00000000-0000-4000-8000-000000000123";
    const targetHostId = "00000000-0000-4000-8000-000000000124";
    currentProviderListPeer(sourceHostId);
    legacyProviderListPeer(targetHostId);
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-profile" };
    const sourceWithCurrentProof = {
      ...legacyAccountProfile("source-profile", "legacy-shared-account"),
      ...provenProfile(sourceHostId, "source-profile", 2, undefined),
    };
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: buildCloneClient(
        [sourceWithCurrentProof],
        sourceHostId,
        true,
        undefined,
      ),
      targetClient: buildCloneClient(
        [legacyAccountProfile("target-profile", "legacy-shared-account")],
        targetHostId,
        false,
        undefined,
      ),
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-profile",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "legacy-shared-account",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it("matches the exact legacy key for two 10.13 peers without selecting a sibling", async () => {
    const sourceHostId = "00000000-0000-4000-8000-000000000125";
    const targetHostId = "00000000-0000-4000-8000-000000000126";
    legacyProviderListPeer(sourceHostId);
    legacyProviderListPeer(targetHostId);
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-profile" };
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: buildCloneClient(
        [legacyAccountProfile("source-profile", "legacy-shared-account")],
        sourceHostId,
        false,
        undefined,
      ),
      targetClient: buildCloneClient(
        [
          legacyAccountProfile("sibling-profile", "different-account"),
          legacyAccountProfile("exact-profile", "legacy-shared-account"),
        ],
        targetHostId,
        false,
        undefined,
      ),
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "exact-profile",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "legacy-shared-account",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it("refuses when a target's fresh catalog withdraws the matching proof", async () => {
    const sourceHostId = "00000000-0000-4000-8000-000000000127";
    const targetHostId = "00000000-0000-4000-8000-000000000128";
    currentProviderListPeer(sourceHostId);
    currentProviderListPeer(targetHostId);
    const targetFirstRead = [
      provenProfile(targetHostId, "target-profile", 2, undefined),
    ];
    const result = await resolveClonedChatSettings({
      sourceSettings: { ...BASE_SETTINGS, profileId: "source-profile" },
      sourceClient: buildCloneClient(
        [provenProfile(sourceHostId, "source-profile", 2, undefined)],
        sourceHostId,
        false,
        undefined,
      ),
      targetClient: buildCloneClient(targetFirstRead, targetHostId, true, [
        targetFirstRead,
        [],
      ]),
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "profile-selection-required",
      providerId: "claude-code",
      reason: "not-on-destination",
      matchedProfileId: null,
      targetProfiles: [],
    });
  });

  it("keeps a named clone on Terminal when its exact key matches the enabled destination Terminal account", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const sourceClient = buildClient(
      [profile("source-work-uuid", "managed", "Work", "acct-9")],
      [],
    );
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [],
    );

    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: null,
        profileBinding: undefined,
      },
      fallenBackToAmbient: false,
    });
  });

  it("requires profile selection when the identity match on the target is disabled", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const sourceClient = buildClient(
      [profile("source-work-uuid", "managed", "Work", "acct-1")],
      [],
    );
    const targetProfiles = [
      profile("ambient", "ambient", "Terminal account", "acct-9"),
      profile("target-work-uuid", "managed", "Work", {
        accountUuid: "acct-1",
        enabled: false,
        displayEmail: null,
      }),
    ];
    const targetClient = buildClient(targetProfiles, []);
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "profile-selection-required",
      providerId: "claude-code",
      reason: "matching-profile-disabled",
      matchedProfileId: "target-work-uuid",
      targetProfiles,
    });
  });

  it("returns ready for an explicitly selected enabled target profile", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const targetProfiles = [
      profile("ambient", "ambient", "Terminal account", "acct-9"),
      profile("target-work-uuid", "managed", "Work", "acct-1"),
    ];
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: null,
      targetClient: buildClient(targetProfiles, []),
      explicitTargetProfileId: { profileId: "target-work-uuid" },
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-work-uuid",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "acct-1",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it("reports when an explicitly selected profile disappeared from the target", async () => {
    const targetProfiles = [
      profile("ambient", "ambient", "Terminal account", "acct-9"),
      profile("target-work-uuid", "managed", "Work", "acct-1"),
    ];
    const result = await resolveClonedChatSettings({
      sourceSettings: { ...BASE_SETTINGS, profileId: "source-work-uuid" },
      sourceClient: null,
      targetClient: buildClient(targetProfiles, []),
      explicitTargetProfileId: { profileId: "vanished-profile" },
    });

    expect(result).toEqual({
      status: "profile-selection-required",
      providerId: "claude-code",
      reason: "explicit-profile-missing",
      matchedProfileId: "vanished-profile",
      targetProfiles,
    });
  });

  it("requires profile selection when a legacy source is unreachable", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const targetClient = buildClient(
      [
        profile("ambient", "ambient", "Terminal account", "acct-9"),
        profile("target-work-uuid", "managed", "Work", "acct-1"),
      ],
      [],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: null,
      targetClient,
      explicitTargetProfileId: null,
    });
    expect(result).toEqual({
      status: "profile-selection-required",
      providerId: "claude-code",
      reason: "source-unidentified",
      matchedProfileId: null,
      targetProfiles: [
        profile("ambient", "ambient", "Terminal account", "acct-9"),
        profile("target-work-uuid", "managed", "Work", "acct-1"),
      ],
    });
  });

  // What a released host sends: `epic.getChatRunSettings@4.1` is frozen
  // without the binding, so the decode below is what drops one a peer leaked.
  function settingsFromReleasedHost(profileId: string): ChatRunSettings {
    const { contract } =
      hostRpcRegistry["epic.getChatRunSettings"][4].versions[1];
    const { settings } = contract.responseSchema.parse({
      settings: {
        ...BASE_SETTINGS,
        profileId,
        profileBinding: AMBIENT_PROFILE_BINDING,
      },
    });
    if (settings === null) throw new Error("expected the chat's settings");
    return settings;
  }

  it("resolves from the source profile when a released host's settings arrive without a binding, whatever binding leaked onto them", async () => {
    const sourceSettings = settingsFromReleasedHost("source-work-uuid");
    expect(Object.hasOwn(sourceSettings, "profileBinding")).toBe(false);
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: buildClient(
        [profile("source-work-uuid", "managed", "Work", "acct-1")],
        [],
      ),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-work-uuid", "managed", "Work", "acct-1"),
        ],
        [],
      ),
      explicitTargetProfileId: null,
    });

    // The leaked key names acct-9, which would have selected the ambient row.
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-work-uuid",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "acct-1",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it("requires an explicit choice when a released host's source profile carries no account identity", async () => {
    const sourceSettings = settingsFromReleasedHost("source-work-uuid");
    const targetProfiles = [
      profile("ambient", "ambient", "Terminal account", "acct-9"),
      profile("target-work-uuid", "managed", "Work", "acct-1"),
    ];
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: buildClient(
        [profile("source-work-uuid", "managed", "Work", null)],
        [],
      ),
      targetClient: buildClient(targetProfiles, []),
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "profile-selection-required",
      providerId: "claude-code",
      reason: "source-unidentified",
      matchedProfileId: null,
      targetProfiles,
    });
  });

  it("does not live-query a legacy source once it is explicitly marked unidentified", async () => {
    const sourceSettings = {
      ...BASE_SETTINGS,
      profileId: "source-work-uuid",
      profileBinding: { kind: "source-unidentified" as const },
    };
    const sourceMessenger = new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "source-unidentified",
      handlers: {
        "providers.list": () => ({
          providers: [
            claudeState([
              profile("source-work-uuid", "managed", "Work", "acct-1"),
            ]),
          ],
          native: null,
        }),
      },
    });
    const sourceSpine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: sourceMessenger,
    });
    sourceSpine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient: sourceSpine.createRequester(mockLocalHostEntry),
      targetClient: buildClient(
        [profile("target-work", "managed", "Work", "acct-1")],
        [],
      ),
      explicitTargetProfileId: null,
    });

    expect(result).toMatchObject({
      status: "profile-selection-required",
      reason: "source-unidentified",
    });
    expect(sourceMessenger.calls).toHaveLength(0);
  });

  it("requires selection when another account has the same display email", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const sourceClient = buildClient(
      [
        profile("source-work-uuid", "managed", "Work", {
          accountUuid: "acct-1",
          enabled: true,
          displayEmail: "shared-address@example.test",
        }),
      ],
      [],
    );
    const targetProfiles = [
      profile("destination-work", "managed", "Work", {
        accountUuid: "acct-9",
        enabled: true,
        displayEmail: "shared-address@example.test",
      }),
    ];
    const targetClient = buildClient(targetProfiles, []);
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });
    expect(result).toEqual({
      status: "profile-selection-required",
      providerId: "claude-code",
      reason: "not-on-destination",
      matchedProfileId: null,
      targetProfiles,
    });
  });

  it("requires profile selection when no eligible Terminal fallback exists", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const sourceClient = buildClient(
      [profile("source-work-uuid", "managed", "Work", null)],
      [],
    );
    const targetClient = buildClient(
      [profile("target-work-uuid", "managed", "Work", "acct-1")],
      [],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });
    expect(result).toEqual({
      status: "profile-selection-required",
      providerId: "claude-code",
      reason: "source-unidentified",
      matchedProfileId: null,
      targetProfiles: [
        profile("target-work-uuid", "managed", "Work", "acct-1"),
      ],
    });
  });

  it("distinguishes target catalog transport failure from an empty catalog", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    // The source may be unavailable; the target catalog failure is the
    // recovery state this regression distinguishes from an honest empty list.
    const sourceClient = buildClient(null, []);
    const targetClient = buildClient(null, []);
    const result = await resolveClonedChatSettings({
      sourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });
    expect(result).toEqual({
      status: "catalog-unavailable",
      providerId: "claude-code",
    });
  });
});

// JOB 3: `permissionModeForTarget` runs before the profile
// remap, clamping `auto` against the TARGET's own harness catalog rather than
// letting it ride through to a create the target host would refuse outright.
describe("resolveClonedChatSettings clamps auto against the target catalog", () => {
  // The negotiated-manifest registry is module-level state, so a
  // `targetHostKnowsAutoMode()` call earlier in this describe block would
  // otherwise leak into every later test that never calls it itself - a
  // false pass hiding behind an untested reliance on execution order. Mirrors
  // the sibling `describe`'s own `beforeEach` above.
  beforeEach(() => {
    resetNegotiatedManifests();
  });

  const autoSourceSettings: ChatRunSettings = {
    ...BASE_SETTINGS,
    permissionMode: "auto",
    profileBinding: AMBIENT_PROFILE_BINDING,
  };
  const autoTerminalSettings: ChatRunSettings = {
    ...autoSourceSettings,
    profileBinding: undefined,
  };

  // The defect: an `auto` source chat cloned onto a host with no `auto`
  // harness used to carry the mode through verbatim, and the target's own
  // `epic.createChat` would reject the whole clone rather than accept a mode
  // it cannot honor.
  it("demotes auto to auto_accept_edits when the target catalog offers no auto harness anywhere", async () => {
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [
        harnessOption({
          id: "claude",
          supportedPermissionModes: ["supervised", "auto_accept_edits"],
        }),
      ],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...autoTerminalSettings,
        permissionMode: "auto_accept_edits",
      },
      fallenBackToAmbient: false,
    });
  });

  // The question is about ONE row - the one `settings.harnessId` names. This
  // case used to hold a MIXED catalog (claude without `auto`, codex with it)
  // and assert that `auto` survived, on the reading that "at least one target
  // harness supports it". That reading was wrong, and it was wrong in the
  // direction the whole function exists to prevent: the clone runs `claude`,
  // the host judges the tuple against `claude` alone, and the create it would
  // have produced fails on the target for exactly the mode this clamp is
  // supposed to have already settled. The sibling case below covers the mixed
  // catalog under the correct assertion; this one keeps the POSITIVE path
  // honest by letting the target row itself offer `auto`.
  it("keeps auto when the target row named by settings.harnessId supports it", async () => {
    targetHostKnowsAutoMode();
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [
        harnessOption({
          id: "claude",
          supportedPermissionModes: ["supervised", "auto", "full_access"],
        }),
        harnessOption({
          id: "codex",
          supportedPermissionModes: ["supervised", "auto_accept_edits"],
        }),
      ],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
  });

  // A failed read is not evidence of anything - the sibling `providers.list`
  // failure one field over is likewise surfaced as the retryable
  // `catalog-unavailable`, never treated as proof the target has no profiles.
  // Guessing "no auto" from a transient `agent.gui.listHarnesses` failure
  // would silently demote a durable setting on a blip the user could have
  // just retried past.
  it("keeps auto when the target harness-catalog read rejects, rather than guessing at a demotion", async () => {
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      null,
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
  });

  // THE REGRESSION under test: `permissionModeForTarget` used to
  // read the target row with a bare `targetRow.supportedPermissionModes
  // .includes("auto")`. An EMPTY array is a harness that answered and
  // declared no constraint (the host's own
  // `HarnessRuntime.assertAdapterPermissionModeSupported` short-circuits on
  // it), so a bare `.includes` read it as "no auto here" and silently
  // demoted a mode the target would have accepted. The fix routes through
  // `harnessHonorsPermissionMode`, which treats `[]` like `null`.
  it("keeps auto when the target row named by settings.harnessId declares an empty supportedPermissionModes", async () => {
    targetHostKnowsAutoMode();
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [harnessOption({ id: "claude", supportedPermissionModes: [] })],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
  });

  // FIX 2: the sibling of the case above, WITHOUT
  // `targetHostKnowsAutoMode()`. The row is exactly as unconstrained - an
  // empty `supportedPermissionModes` `harnessHonorsPermissionMode` treats
  // identically either way - so the only thing that differs is the target
  // HOST's own negotiated line, which this test leaves unrecorded (the
  // `beforeEach` above resets it). A pre-`auto` host serves unconstrained
  // rows like any other, so before this fix the clone would have kept `auto`
  // on a machine whose wire cannot carry it; the safe direction is to demote,
  // exactly as the "no target catalog anywhere" case at the top of this
  // describe block does.
  it("demotes auto when the target row declares an empty supportedPermissionModes but no manifest proves the target host knows auto", async () => {
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [harnessOption({ id: "claude", supportedPermissionModes: [] })],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...autoTerminalSettings,
        permissionMode: "auto_accept_edits",
      },
      fallenBackToAmbient: false,
    });
  });

  // JOB 2: the sibling of the case above, under the MIXED
  // catalog that used to be asserted the other way. `settings.harnessId` is
  // `claude`, and the target's `claude` row offers no `auto` - the presence
  // of `codex`'s `auto` elsewhere in the catalog is not evidence about the
  // row this chat will actually run on. `assertPermissionModeSupported` on
  // the host judges the tuple `(harnessId: "claude", permissionMode: "auto")`
  // against the `claude` row alone, so surviving this clamp on the strength
  // of `codex`'s row would still fail the create on the target - the exact
  // failure this function exists to pre-empt.
  it("demotes auto when settings.harnessId's own row lacks it, even though another target harness offers it", async () => {
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [
        harnessOption({
          id: "claude",
          supportedPermissionModes: ["supervised", "auto_accept_edits"],
        }),
        harnessOption({
          id: "codex",
          supportedPermissionModes: ["supervised", "auto"],
        }),
      ],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: {
        ...autoTerminalSettings,
        permissionMode: "auto_accept_edits",
      },
      fallenBackToAmbient: false,
    });
  });

  // The target catalog has no row at all for `settings.harnessId`. No row is
  // not positive evidence about the MODE - clamping here would rewrite a
  // durable setting on the way to a create that fails for the honest,
  // different reason that the target lacks the harness entirely. Settings
  // must pass through unchanged so the create's own error names that reason.
  it("leaves settings unchanged when the target catalog has no row for settings.harnessId at all", async () => {
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [
        harnessOption({
          id: "codex",
          supportedPermissionModes: ["supervised", "auto"],
        }),
      ],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
  });

  // The early return: a non-`auto` source mode has nothing to clamp, and
  // reading the target's catalog for it would be a wasted round trip on every
  // ordinary (non-Auto-mode) clone.
  it("does not touch a non-auto mode, and never requests the target's harness catalog for it", async () => {
    const requestedMethods: string[] = [];
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-1",
        handlers: {
          "providers.list": () => ({
            providers: [
              claudeState([
                profile("ambient", "ambient", "Terminal account", "acct-9"),
              ]),
            ],
            native: null,
          }),
          "agent.gui.listHarnesses": () => {
            requestedMethods.push("agent.gui.listHarnesses");
            return { harnesses: [] };
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const targetClient = spine.createRequester(mockLocalHostEntry);
    const supervisedSourceSettings: ChatRunSettings = {
      ...BASE_SETTINGS,
      permissionMode: "supervised",
      profileBinding: AMBIENT_PROFILE_BINDING,
    };

    const result = await resolveClonedChatSettings({
      sourceSettings: supervisedSourceSettings,
      sourceClient: buildClient([], []),
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: { ...supervisedSourceSettings, profileBinding: undefined },
      fallenBackToAmbient: false,
    });
    expect(requestedMethods).toEqual([]);
  });
});

// FIX 1: the demotion chain used to be applied ONE step and unchecked -
// `auto` became `auto_accept_edits` on a `["full_access"]` row and went to
// `epic.createChat` as a tuple that host refuses outright. Now every rung of
// `demotionChain()` is checked against the target row in turn, and only when
// NONE fit does the clone refuse with `permission-mode-unsupported` instead
// of sending an unsupported tuple.
describe("resolveClonedChatSettings refuses when no rung of the demotion chain fits, and never widens past auto", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
  });

  const autoSourceSettings: ChatRunSettings = {
    ...BASE_SETTINGS,
    permissionMode: "auto",
    profileBinding: AMBIENT_PROFILE_BINDING,
  };
  const autoTerminalSettings: ChatRunSettings = {
    ...autoSourceSettings,
    profileBinding: undefined,
  };

  // 1a: neither `auto` nor its fallback `auto_accept_edits` fits the target
  // row - the refusal, with both attempted modes named in the order tried.
  it("refuses with permission-mode-unsupported when the target row supports neither auto nor its fallback", async () => {
    targetHostKnowsAutoMode();
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [
        harnessOption({
          id: "claude",
          supportedPermissionModes: ["full_access"],
        }),
      ],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "permission-mode-unsupported",
      harnessId: "claude",
      attemptedModes: ["auto", "auto_accept_edits"],
    });
  });

  // 1c: the FIRST rung (auto itself) already fits, so the walk must return
  // the settings object it was HANDED rather than a freshly-spread copy -
  // the `candidate === settings.permissionMode ? settings : ...` branch this
  // pins is what makes every untouched clone reference-stable.
  it("drops a Terminal binding while retaining auto when the target supports it", async () => {
    targetHostKnowsAutoMode();
    const sourceClient = buildClient([], []);
    const targetClient = buildClient(
      [profile("ambient", "ambient", "Terminal account", "acct-9")],
      [
        harnessOption({
          id: "claude",
          supportedPermissionModes: ["auto", "full_access"],
        }),
      ],
    );
    const result = await resolveClonedChatSettings({
      sourceSettings: autoSourceSettings,
      sourceClient,
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.settings).toEqual(autoTerminalSettings);
  });

  // 1d: a non-`auto` source mode must never enter this clamp at all, even
  // against a target row that would reject it outright - pins that the fix
  // did not accidentally widen the walk to every mode. Mirrors the sibling
  // early-return case above, but names the rejecting row explicitly and
  // proves the catalog was never even consulted.
  it("never widens the clamp to a non-auto mode, even against a target row that would reject it", async () => {
    const requestedMethods: string[] = [];
    const spine = new HostClient<HostRpcRegistry>({
      registry: hostRpcRegistry,
      invalidator: { invalidateHostScope: () => {} },
      findHostById: (hostId) =>
        hostId === mockLocalHostEntry.hostId ? mockLocalHostEntry : null,
      messenger: new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-1",
        handlers: {
          "providers.list": () => ({
            providers: [
              claudeState([
                profile("ambient", "ambient", "Terminal account", "acct-9"),
              ]),
            ],
            native: null,
          }),
          "agent.gui.listHarnesses": () => {
            requestedMethods.push("agent.gui.listHarnesses");
            return {
              harnesses: [
                harnessOption({
                  id: "claude",
                  supportedPermissionModes: ["full_access"],
                }),
              ],
            };
          },
        },
      }),
    });
    spine.setRequestContext(
      createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
    );
    const targetClient = spine.createRequester(mockLocalHostEntry);
    const supervisedSourceSettings: ChatRunSettings = {
      ...BASE_SETTINGS,
      permissionMode: "supervised",
      profileBinding: AMBIENT_PROFILE_BINDING,
    };

    const result = await resolveClonedChatSettings({
      sourceSettings: supervisedSourceSettings,
      sourceClient: buildClient([], []),
      targetClient,
      explicitTargetProfileId: null,
    });

    expect(result).toEqual({
      status: "ready",
      settings: { ...supervisedSourceSettings, profileBinding: undefined },
      fallenBackToAmbient: false,
    });
    expect(requestedMethods).toEqual([]);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  hostRpcRegistry,
  type GuiHarnessOption,
  type HostRpcRegistry,
} from "@traycer/protocol/host/index";
import { guiHarnessOptionSchema } from "@traycer/protocol/host/agent/gui/unary-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type {
  ProviderCliState,
  ProviderLocalSignIn,
  ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import type { RemovedProviderProfile } from "@/components/providers/provider-profile-model";
import {
  CLONE_SETTINGS_READ_BUDGET_MS,
  cloneReadDeadline,
  createCloneSettingsReader,
  type CloneReadDeadline,
} from "../clone-settings-read";
import { createAppQueryClient } from "@/lib/query-client";
import {
  resolveClonedChatSettings,
  startCloneTargetReads,
} from "../resolve-cloned-chat-settings";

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

/** One provider as `providers.list` answers it: its CLI state, and its
 *  Terminal login where the line reports that beside the rows. */
type ListedProviderState = ProviderCliState & {
  readonly localSignIn?: ProviderLocalSignIn;
};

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

/** The source computer's negotiated catalog line knows `auto`. */
function sourceHostKnowsAutoMode(): void {
  recordNegotiatedHostManifest(SOURCE_HOST_ID, {
    "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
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
// `profiles: null` already uses for `providers.list` below.
function buildClient(
  profiles: ProviderProfile[] | null,
  harnesses: ReadonlyArray<GuiHarnessOption> | null,
): HostClient<HostRpcRegistry> {
  return buildClientWithProviderState(
    profiles === null ? null : claudeState(profiles),
    harnesses,
  );
}

function buildClientWithProviderState(
  providerState: ListedProviderState | null,
  harnesses: ReadonlyArray<GuiHarnessOption> | null,
): HostClient<HostRpcRegistry> {
  return buildClientWithRemovedProfiles(providerState, harnesses, undefined);
}

/** The list envelope's `removedProfiles`; `undefined` is a host that sends none. */
function buildClientWithRemovedProfiles(
  providerState: ListedProviderState | null,
  harnesses: ReadonlyArray<GuiHarnessOption> | null,
  removedProfiles: RemovedProviderProfile[] | undefined,
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: findTestHost,
    messenger: new MockHostMessenger<HostRpcRegistry>({
      registry: hostRpcRegistry,
      requestId: () => "req-1",
      handlers: {
        ...(providerState === null
          ? {}
          : {
              "providers.list": () => ({
                providers: [providerState],
                native: null,
                ...(removedProfiles === undefined ? {} : { removedProfiles }),
              }),
            }),
        ...(harnesses === null
          ? {}
          : {
              // A fresh array: the response type is mutable, the fixture is
              // readonly, and vitest would never have said so.
              // An empty fixture is a catalog with a Claude row that runs every
              // mode; a catalog without the harness is spelled by listing a
              // different one.
              "agent.gui.listHarnesses": () => ({
                harnesses:
                  harnesses.length === 0
                    ? [harnessOption({ supportedPermissionModes: [] })]
                    : [...harnesses],
              }),
            }),
      },
    }),
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

const NEVER_ENDS = new AbortController().signal;
const NO_DEADLINE: CloneReadDeadline = {
  signal: NEVER_ENDS,
  expiresAt: Infinity,
};

/** A source computer this window holds no manifest for unless a case records one. */
const SOURCE_HOST_ID = "source-host";

function findTestHost(hostId: string) {
  if (hostId === mockLocalHostEntry.hostId) return mockLocalHostEntry;
  if (hostId === SOURCE_HOST_ID)
    return { ...mockLocalHostEntry, hostId: SOURCE_HOST_ID };
  return null;
}

interface ResolveInput {
  readonly sourceSettings: ChatRunSettings;
  readonly sourceClient: HostClient<HostRpcRegistry> | null;
  readonly targetClient: HostClient<HostRpcRegistry> | null;
  /** The account the target itself remembers for the harness, `null` for none;
   *  `{ profileId: null }` is its Terminal sign-in. */
  readonly targetRememberedProfile: {
    readonly profileId: string | null;
  } | null;
}

function resolveWith(
  input: ResolveInput,
  live: boolean,
  sourceReadDeadline: CloneReadDeadline,
) {
  const readCloneHostSettings = createCloneSettingsReader(
    createAppQueryClient(),
    AUTHENTICATED_USER_FIXTURE_ID,
    NEVER_ENDS,
  );
  return resolveClonedChatSettings({
    tuple: { settings: input.sourceSettings, live },
    sourceHostId: SOURCE_HOST_ID,
    sourceClient:
      input.sourceClient?.createRequesterForHostId(SOURCE_HOST_ID) ?? null,
    sourceReadDeadline,
    targetHostId: mockLocalHostEntry.hostId,
    targetReads: startCloneTargetReads({
      client: input.targetClient,
      hostId: mockLocalHostEntry.hostId,
      readCloneHostSettings,
      cancel: NEVER_ENDS,
    }),
    readCloneHostSettings,
    targetRememberedProfile: input.targetRememberedProfile,
    cancel: NEVER_ENDS,
  });
}

/** A tuple the source computer answered during the clone. */
function resolve(input: ResolveInput) {
  return resolveWith(input, true, NO_DEADLINE);
}

/** A tuple from a session, a cached answer or a frozen document. */
function resolveStale(input: ResolveInput) {
  return resolveWith(input, false, NO_DEADLINE);
}

/** The source's tuple on the target's Terminal sign-in, with the notice. */
function onTerminalSignIn(sourceSettings: ChatRunSettings) {
  return {
    status: "ready",
    settings: { ...sourceSettings, profileId: null, profileBinding: undefined },
    fallenBackToAmbient: true,
  };
}

/** The same landing without the notice: the source's account is not known. */
function quietlyOnTerminal(sourceSettings: ChatRunSettings) {
  return {
    status: "ready",
    settings: { ...sourceSettings, profileId: null, profileBinding: undefined },
    fallenBackToAmbient: false,
  };
}

function clientForMessenger(
  messenger: MockHostMessenger<HostRpcRegistry>,
): HostClient<HostRpcRegistry> {
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: { invalidateHostScope: () => {} },
    findHostById: findTestHost,
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "tok-1" }),
  );
  return spine.createRequester(mockLocalHostEntry);
}

const WORK_ACCOUNT_KEY = {
  kind: "key" as const,
  key: {
    providerId: "claude-code",
    accountId: "acct-1",
    organizationId: null,
  },
};

describe("resolveClonedChatSettings account", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
  });

  it("passes through Terminal selection without an account catalog", async () => {
    const sourceSettings = {
      ...BASE_SETTINGS,
      profileBinding: AMBIENT_PROFILE_BINDING,
    };
    const result = await resolve({
      sourceSettings,
      sourceClient: null,
      targetClient: buildClient(null, []),
      targetRememberedProfile: null,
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
      [harnessOption({ id: "opencode", supportedPermissionModes: [] })],
    );
    const result = await resolve({
      sourceSettings,
      sourceClient: null,
      targetClient,
      targetRememberedProfile: null,
    });
    expect(result).toEqual({
      status: "ready",
      settings: sourceSettings,
      fallenBackToAmbient: false,
    });
  });

  it("keeps the source's account when the target holds the same account, whatever display email each lists", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(
        [
          profile("source-work-uuid", "managed", "Work", {
            accountUuid: "acct-1",
            enabled: true,
            displayEmail: "old-address@example.test",
          }),
        ],
        [],
      ),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-work-uuid", "managed", "Work", {
            accountUuid: "acct-1",
            enabled: true,
            displayEmail: "new-address@example.test",
          }),
          profile("target-other", "managed", "Other", "acct-2"),
        ],
        [],
      ),
      // A matched account outranks the last-used one.
      targetRememberedProfile: { profileId: "target-other" },
    });
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-work-uuid",
        profileBinding: WORK_ACCOUNT_KEY,
      },
      fallenBackToAmbient: false,
    });
  });

  it("keeps a named clone on Terminal when its exact key matches the enabled destination Terminal account", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(
        [profile("source-work-uuid", "managed", "Work", "acct-9")],
        [],
      ),
      targetClient: buildClient(
        [profile("ambient", "ambient", "Terminal account", "acct-9")],
        [],
      ),
      targetRememberedProfile: null,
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

  it("falls to the last-used account the target lists enabled, without the notice, when the source's account is not there", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(
        [profile("source-work-uuid", "managed", "Work", "acct-1")],
        [],
      ),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-other", "managed", "Other", "acct-2"),
        ],
        [],
      ),
      targetRememberedProfile: { profileId: "target-other" },
    });
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-other",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "acct-2",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it("falls to the last-used account when the source computer cannot be reached to name its account", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: null,
      targetClient: buildClient(
        [profile("target-work-uuid", "managed", "Work", "acct-1")],
        [],
      ),
      targetRememberedProfile: { profileId: "target-work-uuid" },
    });
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-work-uuid",
        profileBinding: WORK_ACCOUNT_KEY,
      },
      fallenBackToAmbient: false,
    });
  });

  it("falls to Terminal with the notice when the matching account is disabled and no last-used account is listed enabled", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(
        [profile("source-work-uuid", "managed", "Work", "acct-1")],
        [],
      ),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-work-uuid", "managed", "Work", {
            accountUuid: "acct-1",
            enabled: false,
            displayEmail: null,
          }),
        ],
        [],
      ),
      // Listed, but disabled: not a place to land.
      targetRememberedProfile: { profileId: "target-work-uuid" },
    });
    expect(result).toEqual(onTerminalSignIn(sourceSettings));
  });

  it("lands on the target's first enabled managed account, without the notice, when another account only shares the display email and Terminal is off", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(
        [
          profile("source-work-uuid", "managed", "Work", {
            accountUuid: "acct-1",
            enabled: true,
            displayEmail: "shared-address@example.test",
          }),
        ],
        [],
      ),
      targetClient: buildClient(
        [
          profile("destination-work", "managed", "Work", {
            accountUuid: "acct-9",
            enabled: true,
            displayEmail: "shared-address@example.test",
          }),
        ],
        [],
      ),
      targetRememberedProfile: null,
    });
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "destination-work",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "acct-9",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it("takes the target's remembered account as it stands, silently, when the target cannot list its accounts", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(null, []),
      targetClient: buildClient(null, []),
      targetRememberedProfile: { profileId: "target-work-uuid" },
    });
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-work-uuid",
        profileBinding: undefined,
      },
      fallenBackToAmbient: false,
    });
  });

  it("lands on Terminal, silently, when the target cannot be addressed and remembers no account", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: null,
      targetClient: null,
      targetRememberedProfile: null,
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

  it("lands on the remembered account, silently, when the source's account is not on the target and Terminal is off", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: null,
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", {
            accountUuid: "acct-9",
            enabled: false,
            displayEmail: null,
          }),
          profile("target-first", "managed", "First", "acct-2"),
          profile("target-remembered", "managed", "Remembered", "acct-3"),
        ],
        [],
      ),
      targetRememberedProfile: { profileId: "target-remembered" },
    });
    expect(result).toMatchObject({
      settings: { profileId: "target-remembered" },
      fallenBackToAmbient: false,
    });
  });

  it("lands on the first enabled managed account, silently, when Terminal is off and the remembered account is gone", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "source-work-uuid" };
    const result = await resolve({
      sourceSettings,
      sourceClient: null,
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", {
            accountUuid: "acct-9",
            enabled: false,
            displayEmail: null,
          }),
          profile("target-off", "managed", "Off", {
            accountUuid: "acct-2",
            enabled: false,
            displayEmail: null,
          }),
          profile("target-first", "managed", "First", "acct-3"),
          profile("target-second", "managed", "Second", "acct-4"),
        ],
        [],
      ),
      targetRememberedProfile: { profileId: "target-removed" },
    });
    expect(result).toMatchObject({
      settings: { profileId: "target-first" },
      fallenBackToAmbient: false,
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
    const result = await resolve({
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
      targetRememberedProfile: null,
    });
    // The leaked key names acct-9, which would have selected the ambient row.
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-work-uuid",
        profileBinding: WORK_ACCOUNT_KEY,
      },
      fallenBackToAmbient: false,
    });
  });

  it("falls to Terminal, without a notice, when a released host's source profile carries no account identity", async () => {
    const sourceSettings = settingsFromReleasedHost("source-work-uuid");
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(
        [profile("source-work-uuid", "managed", "Work", null)],
        [],
      ),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-work-uuid", "managed", "Work", "acct-1"),
        ],
        [],
      ),
      targetRememberedProfile: null,
    });
    expect(result).toEqual(quietlyOnTerminal(sourceSettings));
  });

  it("resolves a pin the source lists only as an alias of a moved account, and takes that account's key", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "F" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(
        [{ ...profile("R", "managed", "Work", "acct-1"), aliases: ["F"] }],
        [],
      ),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-work-uuid", "managed", "Work", "acct-1"),
        ],
        [],
      ),
      targetRememberedProfile: null,
    });
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: "target-work-uuid",
        profileBinding: WORK_ACCOUNT_KEY,
      },
      fallenBackToAmbient: false,
    });
  });

  it("leaves the source unidentified, so the clone falls to Terminal without a notice, when two source rows list the pin as an alias", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "F" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClient(
        [
          { ...profile("R1", "managed", "Work", "acct-1"), aliases: ["F"] },
          { ...profile("R2", "managed", "Other", "acct-2"), aliases: ["F"] },
        ],
        [],
      ),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-work-uuid", "managed", "Work", "acct-1"),
        ],
        [],
      ),
      targetRememberedProfile: null,
    });
    expect(result).toEqual(quietlyOnTerminal(sourceSettings));
  });

  it("leaves the source unidentified, so the clone falls to Terminal without a notice, when the pin is listed only by a removed account", async () => {
    const sourceSettings = { ...BASE_SETTINGS, profileId: "F" };
    const result = await resolve({
      sourceSettings,
      sourceClient: buildClientWithRemovedProfiles(
        claudeState([profile("other", "managed", "Other", "acct-1")]),
        [],
        [{ providerId: "claude-code", profileId: "R-gone", aliases: ["F"] }],
      ),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-work-uuid", "managed", "Work", "acct-1"),
        ],
        [],
      ),
      targetRememberedProfile: null,
    });
    expect(result).toEqual(quietlyOnTerminal(sourceSettings));
  });

  it("does not live-query a source whose settings mark it unidentified, and gives no notice for the Terminal landing", async () => {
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
    const result = await resolve({
      sourceSettings,
      sourceClient: clientForMessenger(sourceMessenger),
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          profile("target-work", "managed", "Work", "acct-1"),
        ],
        [],
      ),
      targetRememberedProfile: null,
    });
    expect(result).toEqual(quietlyOnTerminal(sourceSettings));
    expect(sourceMessenger.calls).toHaveLength(0);
  });

  describe("a target that lists the source's account twice, a disabled copy first", () => {
    const namedSource: ChatRunSettings = {
      ...BASE_SETTINGS,
      profileId: "source-work-uuid",
      profileBinding: WORK_ACCOUNT_KEY,
    };
    const disabledWork = profile("work-off", "managed", "Work", {
      accountUuid: "acct-1",
      enabled: false,
      displayEmail: null,
    });
    const enabledWork = profile("work-on", "managed", "Work", "acct-1");
    const landedOnEnabledWork = {
      status: "ready",
      settings: {
        ...namedSource,
        profileId: "work-on",
        profileBinding: WORK_ACCOUNT_KEY,
      },
      fallenBackToAmbient: false,
    };

    it("takes the enabled copy, not the account the target remembers", async () => {
      const result = await resolve({
        sourceSettings: namedSource,
        sourceClient: null,
        targetClient: buildClient(
          [
            disabledWork,
            enabledWork,
            profile("personal", "managed", "Personal", "acct-2"),
          ],
          [],
        ),
        targetRememberedProfile: { profileId: "personal" },
      });
      expect(result).toEqual(landedOnEnabledWork);
    });

    it("takes the enabled copy, with no notice, though Terminal is the fallback", async () => {
      const result = await resolve({
        sourceSettings: namedSource,
        sourceClient: null,
        targetClient: buildClient(
          [
            profile("ambient", "ambient", "Terminal account", "acct-9"),
            disabledWork,
            enabledWork,
          ],
          [],
        ),
        targetRememberedProfile: null,
      });
      expect(result).toEqual(landedOnEnabledWork);
    });
  });

  describe("a current providers.list with no Terminal row", () => {
    const namedAbsentSource: ChatRunSettings = {
      ...BASE_SETTINGS,
      profileId: "source-work-uuid",
      profileBinding: WORK_ACCOUNT_KEY,
    };

    function foldedTarget(
      localSignIn: ProviderLocalSignIn | undefined,
    ): HostClient<HostRpcRegistry> {
      const state = {
        ...claudeState([
          profile("other", "managed", "Other", "acct-2"),
          {
            ...profile("work", "managed", "Work", "acct-3"),
            terminalOnThisComputer: true,
          },
        ]),
        ...(localSignIn === undefined ? {} : { localSignIn }),
      };
      return buildClientWithProviderState(state, []);
    }

    it("lands the remembered Terminal on Terminal when the login is reported beside the rows, not on the first managed account", async () => {
      const result = await resolve({
        sourceSettings: namedAbsentSource,
        sourceClient: null,
        targetClient: foldedTarget({ status: "signed-in", needsSignIn: false }),
        targetRememberedProfile: { profileId: null },
      });
      expect(result).toEqual(onTerminalSignIn(namedAbsentSource));
    });

    it("lands the remembered Terminal on Terminal when the login is folded into the managed row that is the same account", async () => {
      const result = await resolve({
        sourceSettings: namedAbsentSource,
        sourceClient: null,
        targetClient: foldedTarget(undefined),
        targetRememberedProfile: { profileId: null },
      });
      expect(result).toEqual(onTerminalSignIn(namedAbsentSource));
    });

    it("does not count a disabled login as Terminal: it lands on the first enabled managed account", async () => {
      const result = await resolve({
        sourceSettings: namedAbsentSource,
        sourceClient: null,
        targetClient: buildClientWithProviderState(
          {
            ...claudeState([profile("other", "managed", "Other", "acct-2")]),
            localSignIn: { status: "disabled", needsSignIn: false },
          },
          [],
        ),
        targetRememberedProfile: { profileId: null },
      });
      expect(result).toMatchObject({
        settings: { profileId: "other" },
        fallenBackToAmbient: false,
      });
    });
  });

  describe("when the Terminal landing is reported", () => {
    it("is not, for a harness whose accounts this window cannot model", async () => {
      const sourceSettings: ChatRunSettings = {
        ...BASE_SETTINGS,
        harnessId: "traycer",
        profileId: "source-work-uuid",
        profileBinding: WORK_ACCOUNT_KEY,
      };
      const result = await resolve({
        sourceSettings,
        sourceClient: null,
        targetClient: buildClient(
          [profile("ambient", "ambient", "Terminal account", "acct-9")],
          [harnessOption({ id: "traycer", supportedPermissionModes: [] })],
        ),
        targetRememberedProfile: null,
      });
      expect(result).toEqual(quietlyOnTerminal(sourceSettings));
    });

    it("is, when the source's account is known and the target's list does not run it", async () => {
      const sourceSettings: ChatRunSettings = {
        ...BASE_SETTINGS,
        profileId: "source-work-uuid",
        profileBinding: WORK_ACCOUNT_KEY,
      };
      const result = await resolve({
        sourceSettings,
        sourceClient: null,
        targetClient: buildClient(
          [profile("ambient", "ambient", "Terminal account", "acct-9")],
          [],
        ),
        targetRememberedProfile: null,
      });
      expect(result).toEqual(onTerminalSignIn(sourceSettings));
    });
  });

  describe("when the source computer never answers its account list", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("waits no longer than the source read budget, then falls to the last-used account", async () => {
      const sourceSettings = {
        ...BASE_SETTINGS,
        profileId: "source-work-uuid",
      };
      const sourceClient = clientForMessenger(
        new MockHostMessenger<HostRpcRegistry>({
          registry: hostRpcRegistry,
          requestId: () => "source-silent",
          handlers: {
            "providers.list": () =>
              new Promise<never>(() => {
                // Never answers.
              }),
          },
        }),
      );
      let settled = false;
      const pending = resolveWith(
        {
          sourceSettings,
          sourceClient,
          targetClient: buildClient(
            [profile("target-other", "managed", "Other", "acct-2")],
            [],
          ),
          targetRememberedProfile: { profileId: "target-other" },
        },
        true,
        cloneReadDeadline(new AbortController().signal),
      ).then((result) => {
        settled = true;
        return result;
      });

      await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const result = await pending;

      expect(result).toMatchObject({
        status: "ready",
        settings: { profileId: "target-other" },
        fallenBackToAmbient: false,
      });
    });
  });
});

describe("resolveClonedChatSettings last-used account that moved", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
  });

  const namedSource: ChatRunSettings = {
    ...BASE_SETTINGS,
    profileId: "source-work-uuid",
    profileBinding: {
      kind: "key",
      key: {
        providerId: "claude-code",
        accountId: "acct-1",
        organizationId: null,
      },
    },
  };

  it("lands on the enabled target row that lists the remembered id as an alias, under the row's current id, without the notice", async () => {
    const result = await resolve({
      sourceSettings: namedSource,
      sourceClient: null,
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal", "acct-9"),
          profile("other", "managed", "Other", "acct-3"),
          { ...profile("R", "managed", "Moved", "acct-2"), aliases: ["F"] },
        ],
        [],
      ),
      targetRememberedProfile: { profileId: "F" },
    });
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...namedSource,
        profileId: "R",
        profileBinding: {
          kind: "key",
          key: {
            providerId: "claude-code",
            accountId: "acct-2",
            organizationId: null,
          },
        },
      },
      fallenBackToAmbient: false,
    });
  });

  it("falls to Terminal with the notice when two target rows list the remembered id as an alias", async () => {
    const result = await resolve({
      sourceSettings: namedSource,
      sourceClient: null,
      targetClient: buildClient(
        [
          profile("ambient", "ambient", "Terminal account", "acct-9"),
          { ...profile("R1", "managed", "One", "acct-2"), aliases: ["F"] },
          { ...profile("R2", "managed", "Two", "acct-3"), aliases: ["F"] },
        ],
        [],
      ),
      targetRememberedProfile: { profileId: "F" },
    });
    expect(result).toEqual(onTerminalSignIn(namedSource));
  });
});

describe("resolveClonedChatSettings when the target is slow to answer", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  function silentTarget(
    method: "agent.gui.listHarnesses" | "providers.list",
  ): HostClient<HostRpcRegistry> {
    return clientForMessenger(
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "req-silent",
        handlers: {
          [method]: () =>
            new Promise<never>(() => {
              // Never answers.
            }),
        },
      }),
    );
  }

  it("keeps the mode once the budget passes when the target's harness catalog never answers", async () => {
    const sourceSettings: ChatRunSettings = {
      ...BASE_SETTINGS,
      permissionMode: "auto",
    };
    let settled = false;
    const pending = resolve({
      sourceSettings,
      sourceClient: null,
      targetClient: silentTarget("agent.gui.listHarnesses"),
      targetRememberedProfile: null,
    }).then((result) => {
      settled = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toEqual({
      status: "ready",
      settings: sourceSettings,
      fallenBackToAmbient: false,
    });
  });

  it("takes the target's remembered choice, silently, once the budget passes when the target's account list never answers", async () => {
    const sourceSettings: ChatRunSettings = {
      ...BASE_SETTINGS,
      profileId: "source-work-uuid",
      profileBinding: {
        kind: "key",
        key: {
          providerId: "claude-code",
          accountId: "acct-1",
          organizationId: null,
        },
      },
    };
    let settled = false;
    const pending = resolve({
      sourceSettings,
      sourceClient: null,
      targetClient: silentTarget("providers.list"),
      targetRememberedProfile: null,
    }).then((result) => {
      settled = true;
      return result;
    });

    await vi.advanceTimersByTimeAsync(CLONE_SETTINGS_READ_BUDGET_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(await pending).toEqual({
      status: "ready",
      settings: {
        ...sourceSettings,
        profileId: null,
        profileBinding: undefined,
      },
      fallenBackToAmbient: false,
    });
  });
});

describe("resolveClonedChatSettings while account reads are held", () => {
  beforeEach(() => {
    resetNegotiatedManifests();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("keeps Terminal without waiting for the target's account list", async () => {
    const targetClient = clientForMessenger(
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "terminal-held",
        handlers: {
          "agent.gui.listHarnesses": () => ({
            harnesses: [harnessOption({ supportedPermissionModes: [] })],
          }),
          "providers.list": () => new Promise<never>(() => {}),
        },
      }),
    );
    expect(
      await resolve({
        sourceSettings: BASE_SETTINGS,
        sourceClient: null,
        targetClient,
        targetRememberedProfile: null,
      }),
    ).toEqual({
      status: "ready",
      settings: BASE_SETTINGS,
      fallenBackToAmbient: false,
    });
  });

  it("starts both account reads alongside the catalog and returns defaults for a missing harness without waiting for them", async () => {
    const sourceReached = Promise.withResolvers<void>();
    const targetReached = Promise.withResolvers<void>();
    const catalog = Promise.withResolvers<{ harnesses: GuiHarnessOption[] }>();
    const sourceClient = clientForMessenger(
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "held-source",
        handlers: {
          "providers.list": () => {
            sourceReached.resolve();
            return new Promise<never>(() => {});
          },
        },
      }),
    );
    const targetClient = clientForMessenger(
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "held-target",
        handlers: {
          "agent.gui.listHarnesses": () => catalog.promise,
          "providers.list": () => {
            targetReached.resolve();
            return new Promise<never>(() => {});
          },
        },
      }),
    );
    const pending = resolve({
      sourceSettings: { ...BASE_SETTINGS, profileId: "source-work-uuid" },
      sourceClient,
      targetClient,
      targetRememberedProfile: null,
    });
    await Promise.all([sourceReached.promise, targetReached.promise]);
    catalog.resolve({
      harnesses: [harnessOption({ id: "codex", supportedPermissionModes: [] })],
    });
    expect(await pending).toEqual({
      status: "ready",
      settings: null,
      fallenBackToAmbient: false,
    });
  });

  it("refuses an unsupported permission mode before either account list answers", async () => {
    const sourceClient = clientForMessenger(
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "held-source",
        handlers: { "providers.list": () => new Promise<never>(() => {}) },
      }),
    );
    const targetClient = clientForMessenger(
      new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "held-target",
        handlers: {
          "agent.gui.listHarnesses": () => ({
            harnesses: [
              harnessOption({ supportedPermissionModes: ["full_access"] }),
            ],
          }),
          "providers.list": () => new Promise<never>(() => {}),
        },
      }),
    );
    expect(
      await resolve({
        sourceSettings: { ...BASE_SETTINGS, profileId: "source-work-uuid" },
        sourceClient,
        targetClient,
        targetRememberedProfile: null,
      }),
    ).toEqual({
      status: "permission-mode-unsupported",
      harnessId: "claude",
      attemptedModes: ["supervised"],
    });
  });
});

describe("resolveClonedChatSettings permission mode", () => {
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

  function resolveAgainst(
    sourceSettings: ChatRunSettings,
    harnesses: ReadonlyArray<GuiHarnessOption> | null,
  ) {
    return resolve({
      sourceSettings,
      sourceClient: null,
      targetClient: buildClient(
        [profile("ambient", "ambient", "Terminal account", "acct-9")],
        harnesses,
      ),
      targetRememberedProfile: null,
    });
  }

  it("keeps auto when the target row named by settings.harnessId supports it", async () => {
    targetHostKnowsAutoMode();
    const result = await resolveAgainst(autoSourceSettings, [
      harnessOption({
        id: "claude",
        supportedPermissionModes: ["supervised", "auto", "full_access"],
      }),
      harnessOption({
        id: "codex",
        supportedPermissionModes: ["supervised", "auto_accept_edits"],
      }),
    ]);
    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
  });

  it("demotes auto to auto_accept_edits when the target runs no auto", async () => {
    const result = await resolveAgainst(autoSourceSettings, [
      harnessOption({
        id: "claude",
        supportedPermissionModes: ["supervised", "auto_accept_edits"],
      }),
    ]);
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...autoTerminalSettings,
        permissionMode: "auto_accept_edits",
      },
      fallenBackToAmbient: false,
    });
  });

  it("demotes auto when settings.harnessId's own row lacks it, even though another target harness offers it", async () => {
    const result = await resolveAgainst(autoSourceSettings, [
      harnessOption({
        id: "claude",
        supportedPermissionModes: ["supervised", "auto_accept_edits"],
      }),
      harnessOption({
        id: "codex",
        supportedPermissionModes: ["supervised", "auto"],
      }),
    ]);
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...autoTerminalSettings,
        permissionMode: "auto_accept_edits",
      },
      fallenBackToAmbient: false,
    });
  });

  it("keeps auto on an unconstrained row when the target host is proven to know auto", async () => {
    targetHostKnowsAutoMode();
    const result = await resolveAgainst(autoSourceSettings, [
      harnessOption({ id: "claude", supportedPermissionModes: [] }),
    ]);
    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
  });

  it("demotes auto on an unconstrained row when no manifest proves the target host knows auto", async () => {
    const result = await resolveAgainst(autoSourceSettings, [
      harnessOption({ id: "claude", supportedPermissionModes: [] }),
    ]);
    expect(result).toEqual({
      status: "ready",
      settings: {
        ...autoTerminalSettings,
        permissionMode: "auto_accept_edits",
      },
      fallenBackToAmbient: false,
    });
  });

  it("runs full_access as auto on a target row that only runs auto", async () => {
    targetHostKnowsAutoMode();
    const result = await resolveAgainst(
      { ...autoSourceSettings, permissionMode: "full_access" },
      [harnessOption({ id: "claude", supportedPermissionModes: ["auto"] })],
    );
    expect(result).toEqual({
      status: "ready",
      settings: { ...autoTerminalSettings, permissionMode: "auto" },
      fallenBackToAmbient: false,
    });
  });

  it("refuses auto on a target row that only runs full_access, and never raises it", async () => {
    targetHostKnowsAutoMode();
    const result = await resolveAgainst(autoSourceSettings, [
      harnessOption({
        id: "claude",
        supportedPermissionModes: ["full_access"],
      }),
    ]);
    expect(result).toEqual({
      status: "permission-mode-unsupported",
      harnessId: "claude",
      attemptedModes: ["auto"],
    });
  });

  it("refuses a pre-auto target that runs neither the source's mode nor any below it, naming each mode tried", async () => {
    const result = await resolveAgainst(autoSourceSettings, [
      harnessOption({
        id: "claude",
        supportedPermissionModes: ["full_access"],
      }),
    ]);
    expect(result).toEqual({
      status: "permission-mode-unsupported",
      harnessId: "claude",
      attemptedModes: ["auto", "auto_accept_edits", "supervised"],
    });
  });

  it("keeps a stored supervised, unchanged, from a source that ran it as auto onto a target that knows auto", async () => {
    sourceHostKnowsAutoMode();
    targetHostKnowsAutoMode();
    const supervised: ChatRunSettings = {
      ...BASE_SETTINGS,
      permissionMode: "supervised",
    };
    const result = await resolveAgainst(supervised, [
      harnessOption({
        id: "claude",
        supportedPermissionModes: ["auto", "full_access"],
      }),
    ]);
    expect(result).toEqual({
      status: "ready",
      settings: supervised,
      fallenBackToAmbient: false,
    });
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.settings).toBe(supervised);
  });

  it("refuses a stored supervised from a source that ran it as itself onto a target that would run it as auto, and never widens it", async () => {
    targetHostKnowsAutoMode();
    const result = await resolveAgainst(
      { ...BASE_SETTINGS, permissionMode: "supervised" },
      [
        harnessOption({
          id: "claude",
          supportedPermissionModes: ["auto", "full_access"],
        }),
      ],
    );
    expect(result).toEqual({
      status: "permission-mode-unsupported",
      harnessId: "claude",
      attemptedModes: ["supervised"],
    });
  });

  it("keeps a stored supervised, unchanged, from a pre-auto source onto a pre-auto target that runs it", async () => {
    const supervised: ChatRunSettings = {
      ...BASE_SETTINGS,
      permissionMode: "supervised",
    };
    const result = await resolveAgainst(supervised, [
      harnessOption({
        id: "claude",
        supportedPermissionModes: ["supervised", "full_access"],
      }),
    ]);
    expect(result).toEqual({
      status: "ready",
      settings: supervised,
      fallenBackToAmbient: false,
    });
    if (result.status !== "ready") throw new Error("expected ready");
    expect(result.settings).toBe(supervised);
  });

  it("keeps the mode when the target harness-catalog read rejects, rather than guessing at a demotion", async () => {
    const result = await resolveAgainst(autoSourceSettings, null);
    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
  });

  it("sends no settings when the target's catalog answers without the tuple's harness, rather than a tuple it cannot run", async () => {
    const result = await resolveAgainst(autoSourceSettings, [
      harnessOption({
        id: "codex",
        supportedPermissionModes: ["supervised", "auto"],
      }),
    ]);
    expect(result).toEqual({
      status: "ready",
      settings: null,
      fallenBackToAmbient: false,
    });
  });

  it("keeps the mode when the target cannot be addressed", async () => {
    const result = await resolve({
      sourceSettings: autoSourceSettings,
      sourceClient: null,
      targetClient: null,
      targetRememberedProfile: null,
    });
    expect(result).toEqual({
      status: "ready",
      settings: autoTerminalSettings,
      fallenBackToAmbient: false,
    });
  });

  describe("for a stale tuple, whose mode may have been narrowed since", () => {
    const staleFullAccess: ChatRunSettings = {
      ...BASE_SETTINGS,
      model: "kept-model",
      permissionMode: "full_access",
    };

    function resolveStaleAgainst(
      sourceSettings: ChatRunSettings,
      harnesses: ReadonlyArray<GuiHarnessOption> | null,
    ) {
      return resolveStale({
        sourceSettings,
        sourceClient: null,
        targetClient: buildClient(
          [profile("ambient", "ambient", "Terminal account", "acct-9")],
          harnesses,
        ),
        targetRememberedProfile: null,
      });
    }

    it("does not carry Full access: the clone takes the least permissive mode the target runs, with harness and model carried", async () => {
      targetHostKnowsAutoMode();
      const result = await resolveStaleAgainst(staleFullAccess, [
        harnessOption({
          id: "claude",
          supportedPermissionModes: ["auto", "full_access"],
        }),
      ]);
      expect(result).toEqual({
        status: "ready",
        settings: { ...staleFullAccess, permissionMode: "auto" },
        fallenBackToAmbient: false,
      });
    });

    it("takes the least permissive mode on a pre-auto target too, unchanged when the stored mode is that one", async () => {
      const staleSupervised: ChatRunSettings = {
        ...BASE_SETTINGS,
        permissionMode: "supervised",
      };
      const result = await resolveStaleAgainst(staleSupervised, [
        harnessOption({
          id: "claude",
          supportedPermissionModes: ["supervised", "full_access"],
        }),
      ]);
      expect(result).toEqual({
        status: "ready",
        settings: staleSupervised,
        fallenBackToAmbient: false,
      });
    });

    it("refuses when even the least permissive mode the target runs is above what the source ran", async () => {
      targetHostKnowsAutoMode();
      const result = await resolveStaleAgainst(
        { ...BASE_SETTINGS, permissionMode: "supervised" },
        [
          harnessOption({
            id: "claude",
            supportedPermissionModes: ["auto", "full_access"],
          }),
        ],
      );
      expect(result).toEqual({
        status: "permission-mode-unsupported",
        harnessId: "claude",
        attemptedModes: ["supervised"],
      });
    });

    it("takes the least permissive mode when the target's catalog could not be read, never the stored Full access", async () => {
      const result = await resolveStaleAgainst(staleFullAccess, null);
      expect(result).toEqual({
        status: "ready",
        settings: { ...staleFullAccess, permissionMode: "supervised" },
        fallenBackToAmbient: false,
      });
    });
  });
});

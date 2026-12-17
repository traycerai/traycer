/** Fixtures and queries shared by the team Providers page suites. */
import { fireEvent, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { HostDispatchAdmission } from "@/hooks/host/use-host-query";
import type { CachedProviderProfilesReader } from "@/hooks/providers/use-cached-providers-list";
import { removedProfilesForProvider } from "@/components/providers/provider-profile-model";
import type { EnvironmentConfigurationItem } from "@traycer/protocol/host/environment/configuration-contracts";
import type {
  ProviderAuth,
  ProviderCliState,
  ProviderProfile,
  ProviderProfilePersonNotice,
  ProvidersListResponse,
} from "@traycer/protocol/host/provider-schemas";
import type { EnvironmentProviderComputer } from "@/components/settings/environment/use-environment-provider-computers";
import type { HostRpcRegistry } from "@/lib/host";
import type { SettingsSectionId } from "@/lib/settings-sections";
import { setSystemTabModalApi } from "@/stores/tabs/system-tab-modal-bridge";
import { configurationItem } from "./team-configuration-test-support";
import { DEFAULT_PROVIDER_NATIVE_CAPABILITIES } from "@traycer/protocol/host/provider-native-schemas";
import {
  RETIRED_PROVIDER_VARIABLES,
  RETIRED_SECRET_ROW_FIELDS,
} from "@traycer/protocol/host/released-wire-rows";
import {
  negotiateMethodsOn,
  providerState,
  reachableHost,
} from "./mcp-skills-test-support";

export const profile = (enabled: boolean, revision: number) =>
  configurationItem({
    kind: "managed_profile",
    key: "claude:prof-1",
    value: {
      name: "Work",
      color: null,
      harnessId: "claude",
      accountIdentity: "ada@example.com",
      needsLink: false,
      enabled,
    },
    revision,
  });

export function teamProviderProfile(input: {
  readonly profileId: string;
  readonly label: string;
  readonly authStatus: ProviderAuth["status"];
  readonly personNotice: ProviderProfilePersonNotice | null;
  readonly apiKeyConfigured: boolean;
}): ProviderProfile {
  return {
    profileId: input.profileId,
    kind: "managed",
    authType: "oauth",
    label: input.label,
    auth: {
      status: input.authStatus,
      badgeText: null,
      label: null,
      detail: null,
    },
    identity: null,
    usageUpdatedAt: null,
    rateLimitStatus: "unknown",
    rateLimitLimitedScopes: null,
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
    accentColor: null,
    enabled: true,
    personNotice: input.personNotice,
    otherNames: [],
    ...(input.apiKeyConfigured
      ? { apiKey: { supported: false, configured: true } }
      : {}),
  };
}

export const envOverride = (value: string, revision: number) =>
  configurationItem({
    kind: "env_override",
    key: "claude:ANTHROPIC_BASE_URL",
    os: "any",
    value: { value },
    revision,
  });

export const pack = (pinnedVersion: string | null, revision: number) =>
  configurationItem({
    kind: "pack_policy",
    key: "claude-pack",
    value: { pinnedVersion, autoDownload: true },
    revision,
  });

const environments = {
  environments: [
    {
      environmentId: "env-a",
      ownerKind: "organization" as const,
      ownerId: "team-a",
      roomId: "room-a",
      label: "Acme",
      effectiveRole: "editor" as const,
      kind: "team" as const,
      hostCount: 0,
      providerHandle: "handle-a",
    },
  ],
};

/** A `providers.list` row whose Env override only reaches Traycer's own
 *  native config (MCP setup), never the provider's conversations. Cursor's
 *  `envOverrideScope` is `native-config-only`. */
export function cursorProviderListRow(): ProviderCliState {
  return {
    providerId: "cursor",
    enabled: true,
    disabledBy: null,
    nativeCapabilities: {
      ...DEFAULT_PROVIDER_NATIVE_CAPABILITIES,
      envOverrideScope: "native-config-only",
    },
    selected: { kind: "bundled" },
    candidates: [],
    auth: { status: "unknown", badgeText: null, label: null, detail: null },
    authPending: false,
    checkedAt: null,
    apiKey: { supported: false, configured: false, source: null },
    terminalAgentArgs: "",
    envOverrides: [],
    loginCapability: null,
    availabilityPending: false,
    profiles: [],
  };
}

export function cursorProviderWithTeamRecordKey(): ProviderCliState {
  return {
    ...cursorProviderListRow(),
    apiKey: {
      supported: true,
      configured: true,
      source: "stored",
      recordEnvironmentId: "env-a",
    },
  };
}

export function claudeLoginProviderRow(): ProviderCliState {
  return {
    ...providerState("claude-code", null),
    candidates: [
      {
        kind: "bundled",
        path: "/opt/traycer/bin/claude",
        version: "1.0.0",
        available: true,
        versionPending: false,
      },
    ],
    loginCapability: {
      oauthArgs: ["login"],
      token: null,
      codePaste: null,
      terminalLogin: null,
      remoteSafe: null,
      selfOpensBrowser: null,
    },
  };
}

export function teamProviderEnvironmentStatus() {
  return {
    principal: { kind: "team" as const, teamName: "Acme" },
    reachability: "connected" as const,
    bindingGeneration: 1,
    desiredRevision: null,
    receivedRevision: null,
    appliedRevision: null,
    receiptAgeMs: 0,
    items: [],
    pendingUploads: [],
    setup: null,
    remoteAccess: "on" as const,
    consent: null,
    planes: { records: "moved", broker: "moved", room: "moved" } as const,
    returnedFromTeam: null,
    stoppedAt: null,
    acceptedUploads: [],
    move: null,
    stopResults: null,
  };
}

export const cursorProfile = (name: string, revision: number) =>
  configurationItem({
    kind: "managed_profile",
    key: `cursor:${name}`,
    value: {
      name,
      color: null,
      harnessId: "cursor",
      accountIdentity: null,
      needsLink: false,
      enabled: true,
    },
    revision,
  });

export const cursorKey = {
  secretId: "secret-cursor",
  name: "CURSOR_API_KEY",
  kind: "provider" as const,
  protocol: "https",
  destinations: [],
  ...RETIRED_SECRET_ROW_FIELDS,
  providerVariables: [...RETIRED_PROVIDER_VARIABLES],
  currentVersionId: "v1",
  revoked: false,
  updatedAt: 1,
  variables: [],
};

export function publishSettingsApi(
  setSection: (section: SettingsSectionId) => void,
): void {
  setSystemTabModalApi({
    active: null,
    openSettings: () => undefined,
    openHistory: () => undefined,
    close: () => undefined,
    setSection,
    isOverlayActive: () => true,
  });
}

export function railButton(name: string): HTMLElement {
  const rail = screen.getByRole("navigation", { name: "Providers" });
  return within(rail).getByRole("button", { name: new RegExp(`^${name}`) });
}

/** Name and subtitle are sibling spans, so `textContent` has no space between them. */
export function railPieces(name: string): {
  title: string;
  subtitle: string | null;
} {
  const spans = [
    ...railButton(name).querySelectorAll<HTMLElement>(":scope > span"),
  ];
  const title = accessibleName(spans[0]);
  const subtitle =
    spans.length < 2
      ? null
      : (spans[1]?.textContent ?? "").replace(/\s+/g, " ").trim();
  return { title, subtitle };
}

/**
 * The name a role query uses. An `aria-hidden` icon's SVG title is in
 * `textContent` and is not part of the name.
 */
export function accessibleName(element: HTMLElement): string {
  const clone = element.cloneNode(true);
  if (!(clone instanceof HTMLElement)) return "";
  for (const hidden of clone.querySelectorAll("[aria-hidden='true']")) {
    hidden.remove();
  }
  return clone.textContent.replace(/\s+/g, " ").trim();
}

export function teamProfile(input: {
  readonly key: string;
  readonly name: string;
  readonly revision: number;
  readonly enabled: boolean;
  readonly accountIdentity: string | null;
  readonly color?: string | null;
}): EnvironmentConfigurationItem {
  return configurationItem({
    kind: "managed_profile",
    key: input.key,
    revision: input.revision,
    value: {
      name: input.name,
      color: input.color ?? null,
      harnessId: "claude",
      accountIdentity: input.accountIdentity,
      needsLink: false,
      enabled: input.enabled,
    },
  });
}

export function profileTriggerName(
  profileName: string,
  disabled: boolean,
): string {
  return disabled
    ? `Claude Code profile: ${profileName}, Disabled`
    : `Claude Code profile: ${profileName}`;
}

export function openProfileMenu(accessibleName: string): void {
  const trigger = screen.getByRole("button", { name: accessibleName });
  fireEvent.pointerDown(trigger);
  fireEvent.click(trigger);
}

export function profileRowSwitch(profileName: string): HTMLElement {
  return within(
    screen.getByRole("group", { name: `${profileName} profile controls` }),
  ).getByRole("switch", { name: `Allow agents to use ${profileName}` });
}

export async function openProfileEditor(): Promise<HTMLElement> {
  await userEvent.click(
    screen.getByRole("button", { name: /^Manage(?: profile)?$/ }),
  );
  return screen.findByRole("dialog", { name: "Edit profile" });
}

export function handlers(items: () => EnvironmentConfigurationItem[]) {
  return {
    "environment.configuration.items": () => ({ items: items() }),
    "environment.list": () => environments,
    "environment.host.list": () => ({ hosts: [] }),
    "environment.plans.list": () => ({ plans: [] }),
    "environment.secrets.list": () => ({ secrets: [], removed: [] }),
    "environment.members": () => ({
      members: [],
      nextCursor: null,
      legacyRoleNoticeSeenAt: null,
      legacyMembers: [],
    }),
  } as const;
}

export function providerComputer(
  hostId: string,
  name: string,
  list: ProvidersListResponse,
): EnvironmentProviderComputer {
  const queryClient = new QueryClient();
  const queryKey = ["provider-computer-test", hostId];
  const queryFn = (): Promise<ProvidersListResponse> => Promise.resolve(list);
  queryClient.setQueryData(queryKey, list);
  const query = new QueryObserver<ProvidersListResponse, HostRpcError>(
    queryClient,
    { queryKey, queryFn },
  ).getCurrentResult();
  return {
    hostId,
    name,
    offline: false,
    list,
    query,
    authorizeWrite: (): Promise<HostDispatchAdmission> =>
      Promise.resolve({
        signal: new AbortController().signal,
        release: () => {},
      }),
    profilesReader: (providerId): CachedProviderProfilesReader => ({
      listedProfiles: () => ({
        profiles:
          list.providers.find((provider) => provider.providerId === providerId)
            ?.profiles ?? [],
        removedProfiles: removedProfilesForProvider(list, providerId),
        readFailed: false,
        profileRecordsEnvironmentId: list.profileRecordsEnvironmentId,
      }),
      rereadList: async () => {},
    }),
  };
}

/**
 * What a host that runs Claude answers `providers.list`: a login that can
 * start, and the "Work" account only when this host reports it.
 */
export function personalClaudeProvidersList(
  reportsWorkProfile: boolean,
): ProvidersListResponse {
  return {
    native: null,
    offersSignIns: true,
    providers: [
      {
        ...claudeLoginProviderRow(),
        cliBinaryResolved: true,
        loginCapability: {
          oauthArgs: ["login"],
          token: null,
          codePaste: null,
          terminalLogin: null,
          remoteSafe: {},
          selfOpensBrowser: null,
        },
        profiles: reportsWorkProfile
          ? [
              teamProviderProfile({
                profileId: "prof-1",
                label: "Work",
                authStatus: "authenticated",
                personNotice: null,
                apiKeyConfigured: false,
              }),
            ]
          : [],
      },
    ],
  };
}

/**
 * A Personal Providers page whose Claude login can start on each host named.
 * Every host also gets the handshake that admits the sign-in methods, since a
 * host answers only what it negotiated.
 */
export function personalClaudeSignInHandlers(
  hosts: readonly { readonly hostId: string; readonly hostLabel: string }[],
  login: MockHandlerMap<HostRpcRegistry>,
): MockHandlerMap<HostRpcRegistry> {
  for (const { hostId } of hosts) {
    negotiateMethodsOn(hostId, {
      "providers.list": { major: 10, minor: 20 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 5 },
    });
  }
  return {
    ...handlers(() => [profile(true, 4)]),
    "environment.host.list": () => ({
      hosts: hosts.map((host) => ({ ...reachableHost, ...host })),
    }),
    "providers.list": () => personalClaudeProvidersList(true),
    ...login,
  };
}

import {
  installProvidersPanelHooks,
  render,
  selectTab,
  providersChangedMock,
  type ProvidersListEnvelope,
  providerMocks,
  cloud,
  hostScopeMocks,
  environmentPage,
  openCodeCandidates,
  providerState,
  providerStateWithAuth,
  fullTabs,
  cursorTabs,
  profile,
  codePasteReauthProviderState,
  uncoveredLocalSignInProviderState,
  signedInLocalSignInProviderState,
  openProfilesTab,
  railProviderRow,
  openProviderLink,
} from "./providers-settings-panel-fixture";
import type { ReactNode } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProviderAuth,
  type ProviderCliCandidate,
  type ProviderMutationCliStateV21,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import {
  pinProfile,
  removedEntry,
} from "@/components/providers/__tests__/profile-pin-fixtures";
import {
  HostRpcError,
  HostTransportFailureError,
  RetryableTransportError,
  type ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type {
  MockHandlerMap,
  MockHostMessenger,
} from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type { EnvironmentHostReadResponseV11 } from "@traycer/protocol/host/environment/contracts";
import type { EnvironmentStatusResponseV14 } from "@traycer/protocol/host/environment-schemas";
import {
  buildEnvironmentClient,
  environmentStatusFixture,
} from "@/lib/environment/__tests__/environment-test-support";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { agentGuiListHarnessesV91 } from "@traycer/protocol/host/agent/gui/contracts";
import type { HostRpcRegistry } from "@/lib/host";
import { hostQueryKeys, providersMutationKeys } from "@/lib/query-keys";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import { HOST_RESTARTING_FATAL_CODE } from "@traycer/protocol/framework/ws-protocol";
import {
  PROVIDER_SETTINGS_UNREADABLE_COPY,
  PROVIDER_SETTINGS_UNREADABLE_MESSAGE_PREFIX,
} from "@/lib/providers/provider-settings-unreadable-error";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { PersonalPageContext } from "@/components/settings/personal/personal-page-context";
import { PaneSurfaceActivityContext } from "@/components/epic-tabs/pane-visibility-context";
import { PortalConcealmentProvider } from "@/components/ui/portal-concealment-context";
import {
  act,
  fireEvent,
  render as rtlRender,
  screen,
  waitFor,
  waitForElementToBeRemoved,
  within,
} from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { ProvidersChangedStreamMount } from "@/providers/providers-changed-stream-mount";
import { TooltipProvider } from "@/components/ui/tooltip";
import { tooltipTextNear } from "@/components/ui/__tests__/tooltip-probe";
import { toast } from "sonner";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import {
  useEnvironmentPick,
  useSettingsEnvironmentPickStore,
} from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";
import { carryViewedHostIntoSettingsScope } from "@/components/settings/host-scope/carry-viewed-host-into-settings";
import { useSettingsHostEntry } from "@/components/settings/host-scope/use-settings-host-entry";
import {
  ConfigurationSourceContext,
  type ConfigurationSource,
} from "@/components/settings/environment/configuration-source";

function PendingAwaitLoginMutation(props: {
  readonly hostId: string;
}): ReactNode {
  const mutation = useMutation<void, Error, void, { readonly hostId: string }>({
    mutationKey: providersMutationKeys.awaitLogin(),
    mutationFn: () => new Promise<void>(() => undefined),
    onMutate: () => ({ hostId: props.hostId }),
  });
  return (
    <button type="button" onClick={() => mutation.mutate()}>
      Start pending await login
    </button>
  );
}

interface AccountEnablementPageOptions {
  readonly hostId: string;
  readonly providerEnabled: boolean;
  readonly profile: ProviderProfile;
  readonly additionalProfiles: readonly ProviderProfile[];
  readonly offersSignIns: boolean | undefined;
  readonly providersListMinor: number;
  readonly statusVersion: {
    readonly major: number;
    readonly minor: number;
  } | null;
  readonly status: () => Promise<EnvironmentStatusResponseV14>;
  readonly binding: () => Promise<EnvironmentHostReadResponseV11>;
}

function accountProfile(
  profileId: string,
  label: string,
  enabled: boolean,
  aliases: readonly string[] | undefined,
): ProviderProfile {
  const base = profile({
    profileId,
    kind: "managed",
    label,
    email: "work@example.test",
    tier: "Pro",
    authStatus: "authenticated",
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
  });
  return aliases === undefined
    ? { ...base, enabled }
    : {
        ...base,
        enabled,
        environmentProfileId: profileId,
        aliases: [...aliases],
      };
}

function accountEnablementBinding(
  hostId: string,
  environmentId: string,
): EnvironmentHostReadResponseV11 {
  return {
    hostId,
    environment: {
      environmentId,
      ownerKind: "user",
      ownerId: "test-owner",
      roomId: "test-room",
      label: "Personal",
    },
    explicit: false,
    enrolledByUserId: null,
    canUnbind: false,
    sharingGeneration: null,
  };
}

function renderAccountEnablementPage(options: AccountEnablementPageOptions) {
  let listCalls = 0;
  const provider = providerState({
    providerId: "claude-code",
    selected: { kind: "bundled" },
    candidates: [],
    envOverrides: [],
    nativeCapabilities: fullTabs,
    profiles: [options.profile, ...options.additionalProfiles],
  });
  const scopedProvider = options.providerEnabled
    ? provider
    : { ...provider, enabled: false };
  const { client, messenger } = buildEnvironmentClient({
    hostId: options.hostId,
    handlers: {
      "providers.list": () => {
        listCalls += 1;
        return {
          providers: [scopedProvider],
          native: null,
          ...(options.providersListMinor >= 14
            ? { profileRecordsEnvironmentId: "record-environment" }
            : {}),
          ...(options.offersSignIns === undefined
            ? {}
            : { offersSignIns: options.offersSignIns }),
        };
      },
      "environment.status": options.status,
      "environment.host.read": options.binding,
      "environment.readNow": () => ({ applied: true }),
      "providers.setProfileEnabled": (request) => ({
        profileId: request.profileId,
        enabled: request.enabled,
      }),
    },
  });
  providerMocks.liveList = true;
  providerMocks.liveClient = client;
  providerMocks.accountBinding = {
    hostClient: client,
    auth: {
      setProfileRecordEnabled: providerMocks.setProfileRecordEnabled,
      getIdentityGeneration: () => 1,
      onVoiceCallStandingChange: () => ({ dispose: () => undefined }),
      chosenSignIn: () => ({
        identityGeneration: 1,
        accountGeneration: 0,
        sessionFamily: null,
        userId: "user-1",
      }),
      signInCurrent: () => true,
      isIdentityCurrent: () => true,
      environmentCloud: () => ({ onOriginSignIn: () => true }),
    },
  };
  hostScopeMocks.hostId = options.hostId;
  hostScopeMocks.client = { getActiveHostId: () => options.hostId };
  useSettingsEnvironmentPickStore.setState({
    pick: { kind: "local", hostId: options.hostId, hostName: "dev-box" },
  });
  recordNegotiatedHostManifest(
    options.hostId,
    options.statusVersion === null
      ? {
          "providers.list": { major: 10, minor: options.providersListMinor },
          "providers.setProfileEnabled": { major: 1, minor: 0 },
          "environment.host.read": { major: 1, minor: 1 },
        }
      : {
          "providers.list": { major: 10, minor: options.providersListMinor },
          "providers.setProfileEnabled": { major: 1, minor: 0 },
          "environment.status": options.statusVersion,
          "environment.host.read": { major: 1, minor: 1 },
        },
  );
  const pageQueryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  rtlRender(
    <QueryClientProvider client={pageQueryClient}>
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return {
    messenger,
    listCalls: () => listCalls,
  };
}

function expectNoProviderLoginRequests(
  calls: readonly { readonly method: string }[],
): void {
  expect(
    calls.filter((call) => call.method === "providers.startLogin"),
  ).toHaveLength(0);
  expect(
    calls.filter((call) => call.method === "providers.awaitLogin"),
  ).toHaveLength(0);
  expect(
    calls.filter((call) => call.method === "providers.cancelLogin"),
  ).toHaveLength(0);
}

function expectProfileEnablementToast(message: string): void {
  expect(vi.mocked(toast.error).mock.calls.map((call) => call[0])).toContain(
    message,
  );
}

/** Codex with two accounts, Side first and Work second. */
function listCodexProfiles(
  removed: ReadonlyArray<{
    readonly providerId: string;
    readonly profileId: string;
    readonly aliases: readonly string[];
  }>,
): void {
  providerMocks.listResult.data = {
    providers: [
      providerState({
        providerId: "codex",
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        nativeCapabilities: fullTabs,
        profiles: [
          pinProfile({
            profileId: "side-row",
            label: "Side",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
            aliases: [],
            personNotice: null,
            terminalOnThisComputer: false,
            otherNames: [],
          }),
          pinProfile({
            profileId: "work-row",
            label: "Work",
            kind: "managed",
            enabled: true,
            authStatus: "authenticated",
            aliases: ["alias-work"],
            personNotice: null,
            terminalOnThisComputer: false,
            otherNames: [],
          }),
        ],
      }),
    ],
    removedProfiles: [...removed],
  };
}

function focusCodexProfiles(input: {
  readonly profileId: string;
  readonly removed: ReadonlyArray<{
    readonly providerId: string;
    readonly profileId: string;
    readonly aliases: readonly string[];
  }>;
}): void {
  listCodexProfiles(input.removed);
  openProviderLink("host-a", {
    harnessId: "codex",
    profileId: input.profileId,
    startSignIn: false,
  });
  render(
    <TooltipProvider>
      <ProvidersSettingsPanel />
    </TooltipProvider>,
  );
  openProfilesTab();
}

function currentProfileLabel(): string | null {
  return screen
    .getByRole("menuitem", { current: true })
    .getAttribute("aria-label");
}
describe("<ProvidersSettingsPanel />", () => {
  installProvidersPanelHooks();

  it.each([true, false])(
    "uses the managed local sign-in badge to decide whether Settings shows the ambient row (%s)",
    (savedRowMatchesTerminal) => {
      providerMocks.listResult.data = {
        providers: [
          providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            profiles: [
              pinProfile({
                profileId: "ambient",
                label: "Terminal account",
                kind: "ambient",
                enabled: true,
                authStatus: "authenticated",
                aliases: [],
                personNotice: null,
                terminalOnThisComputer: true,
                otherNames: [],
              }),
              pinProfile({
                profileId: "work-row",
                label: "Work",
                kind: "managed",
                enabled: true,
                authStatus: "authenticated",
                aliases: [],
                personNotice: null,
                terminalOnThisComputer: savedRowMatchesTerminal,
                otherNames: [],
              }),
            ],
          }),
        ],
      };

      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      openProfilesTab();

      expect(screen.getAllByText("Work").length).toBeGreaterThan(0);
      const ambientRow = screen.queryByRole("menuitem", {
        name: /^Local sign-in on dev-box$/,
      });
      if (savedRowMatchesTerminal) {
        expect(ambientRow).toBeNull();
      } else {
        expect(ambientRow).not.toBeNull();
      }
    },
  );

  it("routes the picker trigger and row switches for a last-enabled record through the person's session", async () => {
    const recordProfile = accountProfile("record-profile", "Work", true, []);
    const fixture = renderAccountEnablementPage({
      hostId: "record-settings-host",
      providerEnabled: true,
      profile: recordProfile,
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding(
            "record-settings-host",
            "different-host-binding",
          ),
        ),
    });
    const triggerButton = await screen.findByRole("button", {
      name: "Claude Code profile: Work",
    });
    const triggerContainer = triggerButton.parentElement;
    if (triggerContainer === null) {
      throw new Error(
        "Expected the profile picker to contain its trigger switch.",
      );
    }
    const triggerSwitch = within(triggerContainer).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    const rowSwitch = within(
      screen.getByRole("group", { name: "Work profile controls" }),
    ).getByRole("switch", { name: "Allow agents to use Work" });
    expect(triggerSwitch).toHaveProperty("disabled", false);
    expect(triggerSwitch.getAttribute("aria-disabled")).toBeNull();

    fireEvent.click(triggerSwitch);
    await waitFor(() =>
      expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledTimes(1),
    );
    await waitFor(() => expect(fixture.listCalls()).toBe(2));
    expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "record-environment" }),
      "claude",
      { profileId: "record-profile", enabled: false },
      expect.any(AbortSignal),
    );

    expect(rowSwitch).toHaveProperty("disabled", false);
    expect(rowSwitch.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(rowSwitch);
    await waitFor(() =>
      expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(fixture.listCalls()).toBe(3));
    expect(providerMocks.setProfileEnabledMutate).not.toHaveBeenCalled();
    expect(
      fixture.messenger.calls.filter(
        (call) => call.method === "providers.setProfileEnabled",
      ),
    ).toHaveLength(0);
  });

  it("routes the Manage switch for a record through the person's session", async () => {
    const fixture = renderAccountEnablementPage({
      hostId: "record-manage-host",
      providerEnabled: true,
      profile: accountProfile("record-profile", "Work", true, []),
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding("record-manage-host", "record-environment"),
        ),
    });
    await screen.findByRole("button", { name: "Manage profile" });
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
    const manageSwitch = within(dialog).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    expect(manageSwitch).toHaveProperty("disabled", false);
    expect(manageSwitch.getAttribute("aria-disabled")).toBeNull();
    fireEvent.click(manageSwitch);

    await waitFor(() =>
      expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledWith(
        expect.objectContaining({ environmentId: "record-environment" }),
        "claude",
        { profileId: "record-profile", enabled: false },
        expect.any(AbortSignal),
      ),
    );
    await waitFor(() => expect(fixture.listCalls()).toBe(2));
    expect(providerMocks.setProfileEnabledMutate).not.toHaveBeenCalled();
  });

  it("has the computer read a record's new colour before listing it again", async () => {
    const fixture = renderAccountEnablementPage({
      hostId: "record-colour-host",
      providerEnabled: true,
      profile: accountProfile("record-profile", "Work", true, []),
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding("record-colour-host", "record-environment"),
        ),
    });
    await screen.findByRole("button", { name: "Manage profile" });
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit profile" });
    const accentColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
    fireEvent.click(
      within(dialog).getByRole("button", { name: `Use color ${accentColor}` }),
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );

    await waitFor(() => expect(fixture.listCalls()).toBe(2));
    expect(
      fixture.messenger.calls
        .filter(
          (call) =>
            call.method === "providers.list" ||
            call.method === "environment.readNow",
        )
        .map((call) => call.method),
    ).toEqual(["providers.list", "environment.readNow", "providers.list"]);
    expect(providerMocks.setProfileRecordColor).toHaveBeenCalledWith(
      expect.objectContaining({ environmentId: "record-environment" }),
      "claude",
      { profileId: "record-profile", color: accentColor },
      expect.any(AbortSignal),
    );
  });

  it("keeps a no-alias profile on the existing host profile write", async () => {
    providerMocks.useRealProfileEnablementMutation = true;
    const fixture = renderAccountEnablementPage({
      hostId: "local-profile-host",
      providerEnabled: true,
      profile: accountProfile("record-profile", "Work", true, undefined),
      additionalProfiles: [
        accountProfile("other-enabled-profile", "Other", true, undefined),
      ],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: null,
      status: () =>
        Promise.reject(new Error("Unexpected environment status request")),
      binding: () =>
        Promise.reject(new Error("Unexpected environment binding request")),
    });
    const triggerButton = await screen.findByRole("button", {
      name: "Claude Code profile: Work",
    });
    const triggerContainer = triggerButton.parentElement;
    if (triggerContainer === null) {
      throw new Error(
        "Expected the profile picker to contain its trigger switch.",
      );
    }
    const triggerSwitch = within(triggerContainer).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    fireEvent.click(triggerSwitch);

    await waitFor(() =>
      expect(
        fixture.messenger.calls.filter(
          (call) => call.method === "providers.setProfileEnabled",
        ),
      ).toHaveLength(1),
    );
    const hostWrite = fixture.messenger.calls.find(
      (call) => call.method === "providers.setProfileEnabled",
    );
    expect(hostWrite?.params).toEqual({
      providerId: "claude-code",
      profileId: "record-profile",
      enabled: false,
    });
    expect(providerMocks.liveClient?.getActiveHostId()).toBe(
      "local-profile-host",
    );
    expect(providerMocks.setProfileRecordEnabled).not.toHaveBeenCalled();
    expect(
      fixture.messenger.calls.filter(
        (call) =>
          call.method === "environment.status" ||
          call.method === "environment.host.read",
      ),
    ).toHaveLength(0);
  });

  it("shows the terminal sign-in's switch when it is the only profile the provider lists, and turns it on at the host", async () => {
    providerMocks.useRealProfileEnablementMutation = true;
    const ambientOnly: ProviderProfile = {
      ...profile({
        profileId: "ambient",
        kind: "ambient",
        label: "Terminal account",
        email: "ambient@example.test",
        tier: null,
        authStatus: "authenticated",
        duplicateOfProfileId: null,
        ambientDriftNotice: null,
      }),
      enabled: false,
    };
    const fixture = renderAccountEnablementPage({
      hostId: "ambient-only-host",
      providerEnabled: true,
      profile: ambientOnly,
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: null,
      status: () =>
        Promise.reject(new Error("Unexpected environment status request")),
      binding: () =>
        Promise.reject(new Error("Unexpected environment binding request")),
    });

    // The Profiles dropdown's trigger and the profile's own row each carry it.
    const profileSwitches = await screen.findAllByRole("switch", {
      name: "Allow agents to use Local sign-in on dev-box",
    });
    expect(profileSwitches).toHaveLength(2);
    fireEvent.click(profileSwitches[0]);

    await waitFor(() =>
      expect(
        fixture.messenger.calls.filter(
          (call) => call.method === "providers.setProfileEnabled",
        ),
      ).toHaveLength(1),
    );
    expect(
      fixture.messenger.calls.find(
        (call) => call.method === "providers.setProfileEnabled",
      )?.params,
    ).toEqual({
      providerId: "claude-code",
      profileId: "ambient",
      enabled: true,
    });
  });

  it("requires a host update when a record list lacks a witness", async () => {
    const fixture = renderAccountEnablementPage({
      hostId: "record-legacy-host",
      providerEnabled: true,
      profile: accountProfile("record-profile", "Work", true, []),
      additionalProfiles: [],
      offersSignIns: undefined,
      providersListMinor: 11,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding("record-legacy-host", "record-environment"),
        ),
    });
    const triggerButton = await screen.findByRole("button", {
      name: "Claude Code profile: Work",
    });
    const triggerContainer = triggerButton.parentElement;
    if (triggerContainer === null) {
      throw new Error(
        "Expected the profile picker to contain its trigger switch.",
      );
    }
    const triggerSwitch = within(triggerContainer).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    fireEvent.click(triggerSwitch);

    await waitFor(() =>
      expectProfileEnablementToast(
        "This needs a newer Traycer host. Update the host to continue.",
      ),
    );
    expect(providerMocks.setProfileRecordEnabled).not.toHaveBeenCalled();
    expect(
      fixture.messenger.calls.filter(
        (call) => call.method === "providers.setProfileEnabled",
      ),
    ).toHaveLength(0);
  });

  it("keeps an enabled record switch held with the provider-off hint", async () => {
    const fixture = renderAccountEnablementPage({
      hostId: "record-provider-off-host",
      providerEnabled: false,
      profile: accountProfile("record-profile", "Work", true, []),
      additionalProfiles: [],
      offersSignIns: true,
      providersListMinor: 14,
      statusVersion: { major: 1, minor: 1 },
      status: () =>
        Promise.resolve(
          environmentStatusFixture({ principal: { kind: "personal" } }),
        ),
      binding: () =>
        Promise.resolve(
          accountEnablementBinding(
            "record-provider-off-host",
            "record-environment",
          ),
        ),
    });
    const triggerButton = await screen.findByRole("button", {
      name: "Claude Code profile: Work",
    });
    const triggerContainer = triggerButton.parentElement;
    if (triggerContainer === null) {
      throw new Error(
        "Expected the profile picker to contain its trigger switch.",
      );
    }
    const triggerSwitch = within(triggerContainer).getByRole("switch", {
      name: "Allow agents to use Work",
    });
    const rowSwitch = within(
      screen.getByRole("group", { name: "Work profile controls" }),
    ).getByRole("switch", { name: "Allow agents to use Work" });
    for (const blockedSwitch of [triggerSwitch, rowSwitch]) {
      expect(blockedSwitch.getAttribute("aria-disabled")).toBe("true");
      expect(tooltipTextNear(blockedSwitch)).toBe(
        "Claude Code is turned off. Turn it on to change its profiles.",
      );
      fireEvent.click(blockedSwitch);
    }
    expect(providerMocks.setProfileRecordEnabled).not.toHaveBeenCalled();
    expect(providerMocks.setProfileEnabledMutate).not.toHaveBeenCalled();
    expect(
      fixture.messenger.calls.filter(
        (call) => call.method === "providers.setProfileEnabled",
      ),
    ).toHaveLength(0);
  });

  it.each([
    {
      kind: "forbidden" as const,
      toast: "You don't have permission to do that.",
    },
    {
      kind: "conflict" as const,
      toast: "This connection changed. Refresh and try again.",
    },
  ])(
    "shows the $kind toast and rereads once after the account write",
    async ({ kind, toast: message }) => {
      providerMocks.setProfileRecordEnabled.mockResolvedValue({ kind });
      const fixture = renderAccountEnablementPage({
        hostId: `record-${kind}-host`,
        providerEnabled: true,
        profile: accountProfile("record-profile", "Work", true, []),
        additionalProfiles: [],
        offersSignIns: true,
        providersListMinor: 14,
        statusVersion: { major: 1, minor: 1 },
        status: () =>
          Promise.resolve(
            environmentStatusFixture({ principal: { kind: "personal" } }),
          ),
        binding: () =>
          Promise.resolve(
            accountEnablementBinding(
              `record-${kind}-host`,
              "record-environment",
            ),
          ),
      });
      const triggerButton = await screen.findByRole("button", {
        name: "Claude Code profile: Work",
      });
      const triggerContainer = triggerButton.parentElement;
      if (triggerContainer === null) {
        throw new Error(
          "Expected the profile picker to contain its trigger switch.",
        );
      }
      const triggerSwitch = within(triggerContainer).getByRole("switch", {
        name: "Allow agents to use Work",
      });
      fireEvent.click(triggerSwitch);

      await waitFor(() => expect(fixture.listCalls()).toBe(2));
      await waitFor(() => expectProfileEnablementToast(message));
      expect(providerMocks.setProfileRecordEnabled).toHaveBeenCalledTimes(1);
      expect(fixture.messenger.calls.map((call) => call.method)).not.toContain(
        "environment.readNow",
      );
      expect(providerMocks.setProfileEnabledMutate).not.toHaveBeenCalled();
    },
  );

  it.each([true, false, "absent"] as const)(
    "refetches the Settings providers list once after providers.changed when offersSignIns is %s",
    async (offersSignIns) => {
      const hostId = "host-panel-notification";
      const providerList: ResponseOfMethod<HostRpcRegistry, "providers.list"> =
        {
          providers: [
            providerState({
              providerId: "claude-code",
              selected: { kind: "bundled" },
              candidates: [],
              envOverrides: [],
              nativeCapabilities: fullTabs,
            }),
          ],
          native: null,
        };
      const answer =
        offersSignIns === "absent"
          ? providerList
          : { ...providerList, offersSignIns };
      let listCalls = 0;
      const { client, messenger } = buildEnvironmentClient({
        hostId,
        handlers: {
          "providers.list": () => {
            listCalls += 1;
            return answer;
          },
        },
      });
      providerMocks.liveList = true;
      providerMocks.liveClient = client;
      hostScopeMocks.hostId = hostId;
      hostScopeMocks.client = { getActiveHostId: () => hostId };
      providersChangedMock.hostId = hostId;
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId, hostName: "dev-box" },
      });
      recordNegotiatedHostManifest(hostId, {
        "providers.list": { major: 10, minor: 12 },
        "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        hostId,
        "providers.list",
        { native: null },
      );
      rtlRender(
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <ProvidersChangedStreamMount />
            <ProvidersSettingsPanel />
          </TooltipProvider>
        </QueryClientProvider>,
      );
      await screen.findByRole("tab", { name: "Profiles & Limits" });
      await waitFor(() => {
        expect(listCalls).toBe(1);
        expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe("idle");
      });
      const initialListReads = messenger.calls.filter(
        (call) => call.method === "providers.list",
      ).length;
      expect(initialListReads).toBe(1);

      const onChanged = providersChangedMock.onChanged;
      if (onChanged === null) {
        throw new Error("providers.changed stream did not open");
      }
      act(() => {
        onChanged("claude-code");
      });
      await waitFor(() => {
        expect(
          messenger.calls.filter((call) => call.method === "providers.list")
            .length,
        ).toBe(initialListReads + 1);
        expect(listCalls).toBe(initialListReads + 1);
        expect(queryClient.getQueryState(listKey)?.fetchStatus).toBe("idle");
        expect(queryClient.getQueryData(listKey)).toEqual(answer);
      });
      expect(initialListReads).toBe(1);
      expectNoProviderLoginRequests(messenger.calls);
    },
  );

  it("opens Add from the Terminal row without starting that ambient profile's login", async () => {
    const hostId = "host-terminal-add-sign-in";
    const terminalProfileId = "terminal-ambient-profile";
    const terminalProfile = profile({
      profileId: terminalProfileId,
      kind: "ambient",
      label: "Terminal account",
      email: "terminal@example.test",
      tier: null,
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const answer: ResponseOfMethod<HostRpcRegistry, "providers.list"> = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/claude",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            nativeCapabilities: fullTabs,
            profiles: [terminalProfile],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: {},
            selfOpensBrowser: null,
          },
        },
      ],
      native: null,
      offersSignIns: true,
    };
    const { client, messenger } = buildEnvironmentClient({
      hostId,
      handlers: {
        "providers.list": () => answer,
        "providers.startLogin": () => ({
          url: null,
          started: false,
          profileId: null,
          userCode: null,
          failure: null,
          pending: null,
          pack: null,
          targetRefusal: null,
          acceptsCode: null,
        }),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    providerMocks.realStartLogin = true;
    hostScopeMocks.hostId = hostId;
    hostScopeMocks.client = { getActiveHostId: () => hostId };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId, hostName: "dev-box" },
    });
    recordNegotiatedHostManifest(hostId, {
      "providers.list": { major: 10, minor: 12 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 4 },
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    await screen.findByRole("tab", { name: "Profiles & Limits" });
    openProfilesTab();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Sign in to use everywhere",
      }),
    );
    await screen.findByRole("dialog", { name: "Add a profile" });
    expect(
      messenger.calls.filter((call) => call.method === "providers.startLogin"),
    ).toHaveLength(0);

    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);
    });
    const startCall = messenger.calls.find(
      (call) => call.method === "providers.startLogin",
    );
    if (startCall === undefined) {
      throw new Error("providers.startLogin request was not recorded");
    }
    expect(startCall.params).toMatchObject({ profileId: null });
    expect(startCall.params).not.toMatchObject({
      profileId: terminalProfileId,
    });
  });

  async function openAddThatSignsInButCannotReadTheList(listFailure: Error) {
    let listCalls = 0;
    const signedInProfile = pinProfile({
      profileId: "managed-profile",
      label: "Work",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    });
    const existingProfile = pinProfile({
      profileId: "existing-profile",
      label: "Existing",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    });
    const claudeCli: ProviderCliCandidate = {
      kind: "bundled",
      path: "/bundled/claude",
      version: "1.0.0",
      available: true,
      versionPending: false,
    };
    const emptyEcho: ProviderMutationCliStateV21 = {
      providerId: "claude-code",
      enabled: true,
      disabledBy: null,
      selected: { kind: "bundled" },
      candidates: [],
      auth: {
        status: "unauthenticated",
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
    };
    const listResponse = (
      profiles: readonly ProviderProfile[],
    ): ResponseOfMethod<HostRpcRegistry, "providers.list"> => {
      const state = providerState({
        providerId: "claude-code",
        selected: { kind: "bundled" },
        candidates: [claudeCli],
        envOverrides: [],
        nativeCapabilities: fullTabs,
        profiles,
      });
      return {
        providers: [
          {
            ...state,
            loginCapability: {
              oauthArgs: ["auth", "login"],
              token: null,
              codePaste: null,
              terminalLogin: null,
              remoteSafe: {},
              selfOpensBrowser: null,
            },
          },
        ],
        native: null,
        offersSignIns: true,
        profileRecordsEnvironmentId: "record-environment",
      };
    };
    const { client } = buildEnvironmentClient({
      hostId: "host-1",
      handlers: {
        "providers.list": () => {
          listCalls += 1;
          if (listCalls === 2) throw listFailure;
          return listResponse(
            listCalls >= 3
              ? [existingProfile, signedInProfile]
              : [existingProfile],
          );
        },
        "providers.awaitLogin": () => ({
          state: emptyEcho,
          existingProfileId: null,
          codeRejected: false,
          signInRecordingEnded: null,
          refusal: null,
          installation: null,
          profileOutcome: {
            kind: "signed-in",
            profileId: signedInProfile.profileId,
          },
          profileOutcomeEnvironmentId: "record-environment",
        }),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    hostScopeMocks.hostId = "host-1";
    hostScopeMocks.client = { getActiveHostId: () => "host-1" };
    recordNegotiatedHostManifest("host-1", {
      "providers.list": { major: 10, minor: 14 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 6 },
    });
    providerMocks.startLoginMutate.mockImplementation((_variables, options) => {
      options.onSuccess({
        url: "https://example.test/sign-in",
        started: true,
        profileId: "managed-profile",
      });
    });

    const pageQueryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    rtlRender(
      <QueryClientProvider client={pageQueryClient}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("tab", { name: "Profiles & Limits" });
    openProfilesTab();
    const addProfile = screen.getByRole("button", { name: "Add a profile" });
    expect(addProfile.getAttribute("disabled")).toBeNull();
    fireEvent.click(addProfile);
    await screen.findByRole("dialog", { name: "Add a profile" });
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    return {
      listCalls: () => listCalls,
      pageQueryClient,
      signedInProfile,
      existingProfile,
    };
  }

  const LIST_READ_FAILURES: readonly (readonly [string, () => Error])[] = [
    [
      "an RPC error",
      () =>
        new HostRpcError({
          code: "RPC_ERROR",
          message: "providers.list failed",
          requestId: "req-list-after-named-result",
          method: "providers.list",
          fatalDetails: null,
        }),
    ],
    [
      "the host going away",
      () =>
        new HostRpcError({
          code: "RPC_ERROR",
          message: "The host is restarting.",
          requestId: "req-list-after-named-result-restart",
          method: "providers.list",
          fatalDetails: {
            code: HOST_RESTARTING_FATAL_CODE,
            reason: "The host is restarting.",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
        }),
    ],
  ];

  it.each(LIST_READ_FAILURES)(
    "keeps the Add dialog with Retry after %s reads the list after a named sign-in, and Retry settles the same attempt",
    async (_shape, makeFailure) => {
      const scenario =
        await openAddThatSignsInButCannotReadTheList(makeFailure());
      const dialog = await screen.findByRole("dialog", {
        name: "Add a profile",
      });
      const retry = await within(dialog).findByRole("button", {
        name: "Retry",
      });
      expect(
        within(dialog).getByText("Couldn't load provider state."),
      ).toBeTruthy();
      expect(scenario.listCalls()).toBe(2);
      fireEvent.click(retry);
      expect(await within(dialog).findByText("Signed in as Work")).toBeTruthy();
      expect(scenario.listCalls()).toBe(3);
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("Couldn't load provider state.")).toBeNull();
      const listKey = hostQueryKeys.method<HostRpcRegistry, "providers.list">(
        "host-1",
        "providers.list",
        { native: null },
      );
      expect(
        scenario.pageQueryClient
          .getQueryData<ResponseOfMethod<HostRpcRegistry, "providers.list">>(
            listKey,
          )
          ?.providers.flatMap((state) =>
            state.profiles.map((row) => row.profileId),
          ),
      ).toEqual([
        scenario.existingProfile.profileId,
        scenario.signedInProfile.profileId,
      ]);
    },
  );

  it("shows the page read error once the Add dialog is closed while the list cannot be read", async () => {
    const failure = LIST_READ_FAILURES.at(0);
    if (failure === undefined) throw new Error("No list failure is defined");
    const makeFailure = failure[1];
    await openAddThatSignsInButCannotReadTheList(makeFailure());
    const dialog = await screen.findByRole("dialog", {
      name: "Add a profile",
    });
    await within(dialog).findByRole("button", { name: "Retry" });
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    const unreadable = await screen.findAllByText(
      "Couldn't load provider state.",
    );
    expect(unreadable).toHaveLength(1);
    expect(unreadable[0]?.closest('[role="dialog"]')).toBeNull();
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("keeps the editor with Retry after Sign in again cannot read the named profile, and Retry settles the same attempt", async () => {
    let listCalls = 0;
    let awaitCalls = 0;
    const existingProfile = profile({
      profileId: "existing-profile",
      kind: "managed",
      label: "Work",
      email: "work@example.test",
      tier: "Pro",
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const updatedProfile = profile({
      profileId: existingProfile.profileId,
      kind: "managed",
      label: "Work",
      email: "new@example.test",
      tier: "Pro",
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const signedInProfile = profile({
      profileId: "new-profile",
      kind: "managed",
      label: "Personal",
      email: "personal@example.test",
      tier: "Pro",
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const candidate: ProviderCliCandidate = {
      kind: "bundled",
      path: "/bundled/claude",
      version: "1.0.0",
      available: true,
      versionPending: false,
    };
    const listResponse = (
      profiles: readonly ProviderProfile[],
    ): ResponseOfMethod<HostRpcRegistry, "providers.list"> => ({
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [candidate],
            envOverrides: [],
            nativeCapabilities: fullTabs,
            profiles,
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
      native: null,
      offersSignIns: true,
      profileRecordsEnvironmentId: "record-environment",
    });
    const echoState = (
      profiles: readonly ProviderProfile[],
    ): ProviderMutationCliStateV21 => ({
      providerId: "claude-code",
      enabled: true,
      disabledBy: null,
      selected: { kind: "bundled" },
      candidates: [candidate],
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
      profiles: [...profiles],
    });
    const { client } = buildEnvironmentClient({
      hostId: "host-reauth-page",
      handlers: {
        "providers.list": () => {
          listCalls += 1;
          if (listCalls === 3) throw new Error("list read failed");
          if (listCalls === 1) return listResponse([existingProfile]);
          if (listCalls === 2) return listResponse([updatedProfile]);
          return listResponse([updatedProfile, signedInProfile]);
        },
        "providers.awaitLogin": () => {
          awaitCalls += 1;
          return awaitCalls === 1
            ? {
                state: echoState([updatedProfile]),
                existingProfileId: null,
                codeRejected: false,
                signInRecordingEnded: null,
                refusal: null,
                installation: null,
                profileOutcome: null,
              }
            : {
                state: echoState([updatedProfile]),
                existingProfileId: null,
                codeRejected: false,
                signInRecordingEnded: null,
                refusal: null,
                installation: null,
                profileOutcome: {
                  kind: "signed-in",
                  profileId: signedInProfile.profileId,
                },
                profileOutcomeEnvironmentId: "record-environment",
              };
        },
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    hostScopeMocks.hostId = "host-reauth-page";
    hostScopeMocks.client = { getActiveHostId: () => "host-reauth-page" };
    useSettingsEnvironmentPickStore.setState({
      pick: {
        kind: "local",
        hostId: "host-reauth-page",
        hostName: "dev-box",
      },
    });
    openProviderLink("host-reauth-page", {
      harnessId: "claude",
      profileId: existingProfile.profileId,
      startSignIn: true,
    });
    recordNegotiatedHostManifest("host-reauth-page", {
      "providers.list": { major: 10, minor: 14 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 6 },
    });
    providerMocks.startLoginMutate.mockImplementation((variables, options) => {
      options.onSuccess({
        url: "https://example.test/sign-in",
        started: true,
        profileId: variables.profileId,
      });
    });

    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    rtlRender(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("dialog", { name: /^Sign in to / });
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      expect(awaitCalls).toBe(1);
      expect(listCalls).toBe(2);
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
      expect(awaitCalls).toBe(2);
      expect(listCalls).toBe(3);
    });
    const editor = await screen.findByRole("dialog", {
      name: /^Sign in to /,
    });
    const retry = await within(editor).findByRole("button", { name: "Retry" });
    expect(
      within(editor).getByText("Couldn't load provider state."),
    ).toBeTruthy();
    expect(listCalls).toBe(3);
    fireEvent.click(retry);
    expect(
      await within(editor).findByRole("button", { name: "Keep new account" }),
    ).toBeTruthy();
    expect(listCalls).toBe(4);
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Couldn't load provider state.")).toBeNull();
  });

  it("a focus intent with an alias id selects the canonical row", () => {
    focusCodexProfiles({ profileId: "alias-work", removed: [] });
    expect(
      screen.getByRole("button", { name: "Codex profile: Work" }),
    ).toBeDefined();
    expect(currentProfileLabel()).toBe("Work");
  });

  it("a focus intent with a removed id opens on the first row", () => {
    focusCodexProfiles({
      profileId: "gone-row",
      removed: [
        removedEntry({
          providerId: "codex",
          profileId: "gone-row",
          aliases: [],
        }),
      ],
    });
    expect(
      screen.getByRole("button", { name: "Codex profile: Side" }),
    ).toBeDefined();
    expect(currentProfileLabel()).toBe("Side");
  });

  it("a focus intent with an unknown id opens on the first row", () => {
    focusCodexProfiles({ profileId: "missing-id", removed: [] });
    expect(
      screen.getByRole("button", { name: "Codex profile: Side" }),
    ).toBeDefined();
    expect(currentProfileLabel()).toBe("Side");
  });

  it("refuses a profile intent whose target host is not the one on screen", () => {
    // The target was unreachable or plan-gated, so its rail never mounted and
    // the harness/profile/sign-in halves stayed armed. Splitting the host half
    // off (so an unreachable target could not re-yank the scope forever) threw
    // away WHICH host they belonged to — and the next reachable host the user
    // picked consumed them, in the worst case starting an automatic sign-in
    // there. The retained target is what makes the remainder refusable.
    useSettingsHostScopeStore.setState({
      providerRequest: {
        harnessId: "cursor",
        hostId: "host-that-needs-reauth",
        profileId: "profile-1",
        startSignIn: true,
      },
    });
    hostScopeMocks.hostId = "some-other-host";
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: cursorTabs,
        }),
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // Not consumed here: the pane stays on the rail's first provider rather
    // than opening the deep link's target on the wrong machine. The probe is
    // that provider's DEFAULT tab, which is the first entry of
    // PROVIDER_TAB_ORDER it supports - "Profiles & Limits" here, since
    // fullTabs advertises `usage` and `providerState` leaves the API key
    // unsupported so no Account tab precedes it.
    expect(
      screen
        .getByRole("tab", { name: "Profiles & Limits" })
        .getAttribute("data-state"),
    ).toBe("active");
    expect(screen.queryByTestId("provider-mcp-tab")).toBeNull();
    // ...and it is cancelled rather than left armed for the next host.
    expect(useSettingsHostScopeStore.getState().providerRequest).toBeNull();
  });

  /** Two computers with Local rows; Settings shows host-a's. */
  function listTwoComputers(): void {
    hostScopeMocks.hosts = [
      hostScopeOptionFixture({ hostId: "host-a" }),
      hostScopeOptionFixture({
        hostId: "host-b",
        isLocalMachine: false,
        isActive: false,
      }),
    ];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "host-a", hostName: "host-a" },
    });
  }

  it("enters no other computer when no deep link names one", () => {
    listTwoComputers();
    const acts = useSettingsEnvironmentPickStore.getState().acts;

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
    expect(useSettingsEnvironmentPickStore.getState().acts).toBe(acts);
  });

  it("moves Settings to a deep link's computer before any rail can take the rest of the link", () => {
    // A rail takes the link on mount. One mounted for the computer on screen
    // would spend a link naming another there (in the worst case starting a
    // sign-in on the wrong machine), so nothing below the page mounts until
    // Settings is on the link's computer.
    listTwoComputers();
    listCodexProfiles([]);
    const order: string[] = [];
    const stops = [
      useSettingsHostScopeStore.subscribe((state, prev) => {
        if (state.pendingHostId !== null && prev.pendingHostId === null) {
          order.push(`entry:${state.pendingHostId}`);
        }
      }),
      useSettingsEnvironmentPickStore.subscribe((state, prev) => {
        if (state.pick !== prev.pick && state.pick?.kind === "local") {
          order.push(`pick:${state.pick.hostId}`);
        }
      }),
      useSettingsHostScopeStore.subscribe((state, prev) => {
        if (prev.providerRequest !== null && state.providerRequest === null) {
          order.push("link-taken");
        }
      }),
    ];
    onTestFinished(() => {
      for (const stop of stops) stop();
    });
    openProviderLink("host-b", {
      harnessId: "codex",
      profileId: "work-row",
      startSignIn: false,
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    openProfilesTab();

    expect(order).toEqual(["entry:host-b", "pick:host-b", "link-taken"]);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-b",
      hostName: "host-b",
    });
    // host-b's rail took it: a rail for another computer refuses the link and
    // opens on the first row.
    expect(currentProfileLabel()).toBe("Work");
  });

  it("supersedes an earlier host entry when a link names the computer already shown", async () => {
    listTwoComputers();
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    carryViewedHostIntoSettingsScope("host-b");
    openProviderLink("host-a", {
      harnessId: "codex",
      profileId: "managed-1",
      startSignIn: true,
    });
    render(<PickedProvidersPage />);
    await waitFor(() =>
      expect(providerMocks.startLoginMutate).toHaveBeenCalled(),
    );
    expect(useSettingsEnvironmentPickStore.getState().pick).toMatchObject({
      kind: "local",
      hostId: "host-a",
    });
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });

  it("applies a deep link armed AFTER mount — the keep-alive case", () => {
    // The top-level keep-alive host retains this panel while its tab is
    // hidden, so a re-auth banner click arms the intent against an
    // already-mounted panel: there is no fresh mount to capture it.
    listTwoComputers();
    listCodexProfiles([]);
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    act(() => {
      openProviderLink("host-b", {
        harnessId: "codex",
        profileId: "work-row",
        startSignIn: false,
      });
    });
    openProfilesTab();

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-b",
      hostName: "host-b",
    });
    expect(currentProfileLabel()).toBe("Work");
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });

  /**
   * Settings' source rule per pick (`PersonalPageFrame`): a team's page reads
   * the cloud, a Local row's page reads its computer.
   */
  function PickedProvidersPage(): ReactNode {
    const pick = useEnvironmentPick();
    const source: ConfigurationSource =
      pick.kind === "team"
        ? {
            kind: "pool",
            configuration: "team",
            environmentId: pick.environmentId,
            roomId: "team-room",
            providerHandle: null,
            effectiveRole: "editor",
          }
        : { kind: "host" };
    return (
      <ConfigurationSourceContext.Provider value={source}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </ConfigurationSourceContext.Provider>
    );
  }

  /** The window last showed a team's Providers; host-a has a Local row. */
  function rememberTeamPage(): void {
    hostScopeMocks.hosts = [hostScopeOptionFixture({ hostId: "host-a" })];
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "team", environmentId: "team-env" },
    });
  }

  it("opens a chat's Sign in on its computer's own Providers rather than a remembered team, and signs in there", async () => {
    rememberTeamPage();
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    // What the chat banner's Sign in writes for an account on host-a.
    openProviderLink("host-a", {
      harnessId: "codex",
      profileId: "managed-1",
      startSignIn: true,
    });

    render(<PickedProvidersPage />);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-a",
      hostName: "host-a",
    });
    expect(screen.queryByTestId("environment-providers-page")).toBeNull();
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledWith(
        {
          providerId: "codex",
          profileId: "managed-1",
          createProfile: null,
          holderId: null,
          target: null,
        },
        expect.anything(),
      );
    });
  });

  it("opens the model picker's account link on its computer's own Providers rather than a remembered team", () => {
    rememberTeamPage();
    listCodexProfiles([]);
    // What the model picker's account settings link writes.

    openProviderLink("host-a", {
      harnessId: "codex",
      profileId: "work-row",
      startSignIn: false,
      tab: "usage",
    });

    render(<PickedProvidersPage />);

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-a",
      hostName: "host-a",
    });
    expect(currentProfileLabel()).toBe("Work");
    expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
  });

  /** The desktop sidebar's host scope, which also places a Settings host entry. */
  function SettingsSidebarEntry(): ReactNode {
    useSettingsHostEntry();
    return null;
  }

  it("places the computer and provider named by Manage provider together", () => {
    rememberTeamPage();
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "opencode",
          selected: { kind: "bundled" },
          candidates: openCodeCandidates,
          envOverrides: [],
          nativeCapabilities: fullTabs,
        }),
        providerState({
          providerId: "cursor",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          nativeCapabilities: cursorTabs,
        }),
      ],
    };
    // What Usage's Manage provider writes for Cursor as host-a shows it.
    openProviderLink("host-a", { harnessId: "cursor" });

    render(
      <>
        <SettingsSidebarEntry />
        <PickedProvidersPage />
      </>,
    );

    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-a",
      hostName: "host-a",
    });
    expect(railProviderRow(/^Cursor/, false).getAttribute("aria-current")).toBe(
      "true",
    );
    expect(environmentPage.drawn).toBe(false);
  });

  /** host-a's status read: the read before the link fails, then `later`. */
  async function seedFailedStatusRead(
    queryClient: QueryClient,
    later: "answers" | "fails",
  ): Promise<{ readonly reads: () => number }> {
    // A computer that serves its status is placed only once it answers.
    recordNegotiatedHostManifest("host-a", {
      "agent.gui.listHarnesses": agentGuiListHarnessesV91.schemaVersion,
      "environment.status": { major: 1, minor: 1 },
    });
    let reads = 0;
    await queryClient.prefetchQuery({
      queryKey: hostQueryKeys.method<HostRpcRegistry, "environment.status">(
        "host-a",
        "environment.status",
        {},
      ),
      queryFn: () => {
        reads += 1;
        return reads === 1 || later === "fails"
          ? Promise.reject(new Error("host-a did not answer"))
          : Promise.resolve(environmentStatusFixture({}));
      },
    });
    return { reads: () => reads };
  }

  it("reads a computer's status again before a chat's Sign in gives up on it", async () => {
    rememberTeamPage();
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const status = await seedFailedStatusRead(queryClient, "answers");
    openProviderLink("host-a", {
      harnessId: "codex",
      profileId: "managed-1",
      startSignIn: true,
    });

    rtlRender(
      <QueryClientProvider client={queryClient}>
        <PickedProvidersPage />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: "codex",
          profileId: "managed-1",
        }),
        expect.anything(),
      );
    });
    expect(status.reads()).toBe(2);
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "local",
      hostId: "host-a",
      hostName: "host-a",
    });
  });

  it("keeps the requested computer blocked when a chat's Sign in fails", async () => {
    rememberTeamPage();
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const status = await seedFailedStatusRead(queryClient, "fails");
    openProviderLink("host-a", {
      harnessId: "codex",
      profileId: "managed-1",
      startSignIn: true,
    });

    rtlRender(
      <QueryClientProvider client={queryClient}>
        <PickedProvidersPage />
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByTestId("environment-providers-page")).toBeNull();
    expect(status.reads()).toBe(2);
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBe("host-a");
    expect(useSettingsEnvironmentPickStore.getState().pick).toEqual({
      kind: "team",
      environmentId: "team-env",
    });
    expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
  });

  it("gates the provider-list-error report action on capability and never forwards the raw host error", () => {
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: "secret-token-should-never-render",
      code: "RPC_ERROR",
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText(/secret-token-should-never-render/)).toBeNull();
    // Capability-gated off by default.
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Couldn't load provider state",
        message: null,
        code: "RPC_ERROR",
        source: "Providers",
      },
    });
  });

  it("shows connecting copy, not the failure card, while a remote host's transport is still dialing", () => {
    hostScopeMocks.host = hostScopeOptionFixture({
      hostId: "host-a",
      isLocalMachine: false,
    });
    providerMocks.listResult.isError = true;
    // The pre-send "session not ready" rejection every host-scoped query gets
    // while the remote session's first dial is still in flight.
    providerMocks.listResult.error = new RetryableTransportError({
      replaySafetyFromKey: false,
      code: "RPC_ERROR",
      message: "Remote session is not ready",
      requestId: "req-1",
      method: "providers.list",
      fatalDetails: null,
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText("Connecting to the remote host…")).toBeDefined();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
  });

  async function openAddProfileWithPendingAwait(listFailure: Error) {
    const hostId = "host-await-list-retention";
    let listCalls = 0;
    const candidate: ProviderCliCandidate = {
      kind: "bundled",
      path: "/bundled/claude",
      version: "1.0.0",
      available: true,
      versionPending: false,
    };
    const existingProfile = pinProfile({
      profileId: "existing-profile",
      label: "Existing",
      kind: "managed",
      enabled: true,
      authStatus: "authenticated",
      aliases: [],
      personNotice: null,
      terminalOnThisComputer: false,
      otherNames: [],
    });
    const listResponse: ResponseOfMethod<HostRpcRegistry, "providers.list"> = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
            selected: { kind: "bundled" },
            candidates: [candidate],
            envOverrides: [],
            nativeCapabilities: fullTabs,
            profiles: [existingProfile],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: {},
            selfOpensBrowser: null,
          },
        },
      ],
      native: null,
      offersSignIns: true,
      profileRecordsEnvironmentId: "record-environment",
    };
    const { client, messenger } = buildEnvironmentClient({
      hostId,
      handlers: {
        "providers.list": () => {
          listCalls += 1;
          if (listCalls > 1) throw listFailure;
          return listResponse;
        },
        "providers.awaitLogin": () =>
          new Promise<
            ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">
          >(() => undefined),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    hostScopeMocks.hostId = hostId;
    hostScopeMocks.client = { getActiveHostId: () => hostId };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId, hostName: "dev-box" },
    });
    recordNegotiatedHostManifest(hostId, {
      "providers.list": { major: 10, minor: 14 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 6 },
    });
    providerMocks.startLoginMutate.mockImplementation((_variables, options) => {
      options.onSuccess({
        url: "https://example.test/sign-in",
        started: true,
        profileId: "pending-profile",
      });
    });

    const pageQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    rtlRender(
      <QueryClientProvider client={pageQueryClient}>
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("tab", { name: "Profiles & Limits" });
    openProfilesTab();
    expect(railProviderRow(/^Claude Code/, false)).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    await screen.findByRole("dialog", { name: "Add a profile" });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => {
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      expect(
        pageQueryClient.isMutating({
          mutationKey: providersMutationKeys.awaitLogin(),
        }),
      ).toBe(1);
    });

    const listQuery = pageQueryClient
      .getQueryCache()
      .findAll()
      .find((query) => query.queryKey.includes("providers.list"));
    if (listQuery === undefined)
      throw new Error("providers.list query was not cached");
    const listKey = listQuery.queryKey;
    return { listKey, listCalls: () => listCalls, messenger, pageQueryClient };
  }

  async function refetchWaitingPanelList(scenario: {
    readonly listKey: readonly unknown[];
    readonly listCalls: () => number;
    readonly pageQueryClient: QueryClient;
  }): Promise<void> {
    await scenario.pageQueryClient.refetchQueries({
      queryKey: scenario.listKey,
      exact: true,
    });
    await waitFor(() => {
      expect(scenario.listCalls()).toBeGreaterThan(1);
    });
  }

  it.each([
    [
      "an ambiguous transport drop",
      () =>
        new HostTransportFailureError({
          code: "RPC_ERROR",
          message: "The host connection ended.",
          requestId: "req-list-await-drop",
          method: "providers.list",
          fatalDetails: null,
        }),
    ],
    [
      "a planned host restart",
      () =>
        new HostRpcError({
          code: "RPC_ERROR",
          message: "The host is restarting.",
          requestId: "req-list-await-restart",
          method: "providers.list",
          fatalDetails: {
            code: HOST_RESTARTING_FATAL_CODE,
            reason: "The host is restarting.",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: true,
          },
        }),
    ],
  ])(
    "keeps the open sign-in dialog after %s while that host's read is lost",
    async (_shape, makeFailure) => {
      const scenario = await openAddProfileWithPendingAwait(makeFailure());
      await refetchWaitingPanelList(scenario);

      expect(
        scenario.pageQueryClient.getMutationCache().find({
          mutationKey: providersMutationKeys.awaitLogin(),
          exact: true,
        })?.state.context,
      ).toEqual({ hostId: "host-await-list-retention" });
      expect(railProviderRow(/^Claude Code/, true)).toBeDefined();
      expect(
        screen.getByRole("dialog", { name: "Add a profile" }),
      ).toBeDefined();
      expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    },
  );

  it("shows the generic list error even while a same-host sign-in is pending", async () => {
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: "The provider settings read failed.",
      code: "RPC_ERROR",
    };
    const pageQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    rtlRender(
      <QueryClientProvider client={pageQueryClient}>
        <PendingAwaitLoginMutation hostId="host-a" />
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Start pending await login" }),
    );
    await waitFor(() => {
      expect(
        pageQueryClient.isMutating({
          mutationKey: providersMutationKeys.awaitLogin(),
        }),
      ).toBe(1);
    });

    expect(screen.getByText(/Couldn't load provider state/)).toBeDefined();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
  });

  it("does not keep a transport-failed list for a sign-in waiting on another host", async () => {
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "The host connection ended.",
      requestId: "req-other-host-list-drop",
      method: "providers.list",
      fatalDetails: null,
    });
    const pageQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    rtlRender(
      <QueryClientProvider client={pageQueryClient}>
        <PendingAwaitLoginMutation hostId="host-b" />
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Start pending await login" }),
    );
    await waitFor(() => {
      expect(
        pageQueryClient.isMutating({
          mutationKey: providersMutationKeys.awaitLogin(),
        }),
      ).toBe(1);
    });

    expect(screen.getByText(/Couldn't reach the host/)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
  });

  it("shows a reach-failure card with Retry for an EXHAUSTED local transport failure", () => {
    // A spinner is a promise that something will refetch, and on a local host
    // nothing can keep it. The remote path has the messenger's own binding,
    // whose ready boundary invalidates this query; a local host has no such
    // binding, `useHostQuery` pins `retry: false`, and by the time this error
    // surfaces the retry wrapper has already spent its budget - its final
    // attempt rethrows unchanged, so the class says what the failure WAS, not
    // that anything is still retrying. Showing "Reconnecting…" here parked the
    // panel on a permanent spinner. The card says the host could not be
    // reached, never that it is out of date, and offers Retry; a reach failure
    // is not a defect in the app, so it offers no Report issue.
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = new RetryableTransportError({
      replaySafetyFromKey: false,
      code: "RPC_ERROR",
      message: "Local host connection is not ready",
      requestId: "req-2",
      method: "providers.list",
      fatalDetails: null,
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText("Reconnecting to the host…")).toBeNull();
    expect(screen.queryByText("Connecting to the remote host…")).toBeNull();
    expect(screen.getByText(/Couldn't reach the host/)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
    expect(screen.queryByText(/The host may need to be updated/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(providerMocks.listResult.refetch).toHaveBeenCalledTimes(1);
  });

  it("shows a reach-failure card with Retry for an AMBIGUOUS post-send transport drop", () => {
    providerMocks.listResult.isError = true;
    // The base class, not the retryable subclass: the request frame WAS on the
    // wire when the socket died, so nothing may assume it resolves itself.
    // `useHostQuery` pins `retry: false` and no recovery event is owed, so
    // showing this as "connecting" parks the panel on a spinner forever. It
    // gets the same reach-failure card and Retry as the exhausted case.
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    providerMocks.listResult.error = new HostTransportFailureError({
      code: "RPC_ERROR",
      message: "The connection dropped before a response arrived",
      requestId: "req-3",
      method: "providers.list",
      fatalDetails: null,
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.queryByText("Reconnecting to the host…")).toBeNull();
    expect(screen.queryByText("Connecting to the remote host…")).toBeNull();
    expect(screen.getByText(/Couldn't reach the host/)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
    expect(screen.queryByText(/The host may need to be updated/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(providerMocks.listResult.refetch).toHaveBeenCalledTimes(1);
  });

  it("shows the read-fault copy and a Retry action instead of the generic card on a provider-settings-unreadable rejection (H9)", () => {
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: `${PROVIDER_SETTINGS_UNREADABLE_MESSAGE_PREFIX}: EIO reading config/provider-overrides.json`,
      code: "RPC_ERROR",
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText(PROVIDER_SETTINGS_UNREADABLE_COPY)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    const retryButton = screen.getByRole("button", { name: "Retry" });
    expect(retryButton).toBeDefined();

    fireEvent.click(retryButton);
    expect(providerMocks.listResult.refetch).toHaveBeenCalled();
  });

  it("shows the generic load-failure card with Retry and Report issue for an unrelated providers.list rejection", () => {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: "secret-token-should-never-render",
      code: "RPC_ERROR",
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText(/Couldn't load provider state/)).toBeDefined();
    expect(screen.queryByText(PROVIDER_SETTINGS_UNREADABLE_COPY)).toBeNull();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    expect(screen.queryByText(/The host may need to be updated/)).toBeNull();
    expect(screen.getByRole("button", { name: "Report issue" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(providerMocks.listResult.refetch).toHaveBeenCalledTimes(1);
  });

  it("shows only the host-update message for E_HOST_UNSUPPORTED, with no Retry and no Report issue", () => {
    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    providerMocks.listResult.isError = true;
    providerMocks.listResult.error = {
      message: "providers.list is unsupported by this host",
      code: "E_HOST_UNSUPPORTED",
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByText(HOST_UNSUPPORTED_MESSAGE)).toBeDefined();
    expect(screen.queryByText(/Couldn't load provider state/)).toBeNull();
    expect(screen.queryByText(/Couldn't reach the host/)).toBeNull();
    expect(screen.queryByText(/The host may need to be updated/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Connect a computer" }),
    ).toBeNull();
  });

  it("shows one Connect a computer button and reads no providers when Traycer cloud has no computer to read", () => {
    cloud.withoutComputer = true;
    hostScopeMocks.host = null;

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getAllByRole("button", { name: "Connect a computer" }),
    ).toHaveLength(1);
    expect(screen.queryByText(HOST_UNSUPPORTED_MESSAGE)).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(providerMocks.listReads).toBe(0);
  });

  it("links blocked profile sign-in to CLI setup without repeating its progress", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "",
                version: null,
                available: false,
                versionPending: false,
              },
            ],
            envOverrides: [],
            nativeCapabilities: fullTabs,
            profiles: [
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: null,
                tier: null,
                authStatus: "unauthenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
          availabilityPending: false,
          managedInstallState: { status: "downloading", percent: 100 },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(
      screen.getByText("Sign-in is unavailable until CLI setup is complete."),
    ).toBeDefined();
    expect(screen.queryByText("Preparing Codex… 100%")).toBeNull();
    expect(screen.queryByText("Installing · 100%")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "CLI & Args" }));

    expect(
      screen
        .getByRole("tab", { name: "CLI & Args" })
        .getAttribute("data-state"),
    ).toBe("active");
    expect(
      screen.getByRole("progressbar", { name: "Installing · 100%" }),
    ).toBeDefined();
  });

  it("draws the local sign-in as a read-only row whose one verb starts a new sign-in", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [
              {
                kind: "bundled",
                path: "/opt/traycer/bin/codex",
                version: "1.0.0",
                available: true,
                versionPending: false,
              },
            ],
            envOverrides: [],
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: "ambient@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          loginCapability: {
            oauthArgs: ["auth", "login"],
            token: null,
            codePaste: null,
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    expect(
      screen.getByRole("button", {
        name: "Codex profile: Local sign-in on dev-box",
      }),
    ).toBeDefined();
    const ownLoginRow = document.querySelector(
      '[data-slot="profile-summary-actions"]',
    );
    if (!(ownLoginRow instanceof HTMLElement)) {
      throw new Error("Expected local sign-in row");
    }
    expect(ownLoginRow.className).toContain("flex-wrap");
    expect(screen.queryByText("works on this computer only")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Sign in to use everywhere" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    expect(screen.queryByText(/Couldn't check/)).toBeNull();
    expect(
      screen.queryByText("Terminal", { selector: '[data-slot="badge"]' }),
    ).toBeNull();
    const status = within(ownLoginRow).getByText("Signed in");
    expect(status.getAttribute("data-slot")).toBe("badge");
    expect(status.getAttribute("data-variant")).toBe("outline");
    expect(status.getAttribute("data-size")).toBe("xs");
    const email = within(ownLoginRow).getByText("a•••@e…");
    expect(email.className).toContain("truncate");
    expect(screen.queryByText("ambient@example.test")).toBeNull();
    expect(
      within(ownLoginRow).getByRole("button", {
        name: "Reveal email for Local sign-in",
      }),
    ).toBeDefined();
    expect(
      within(ownLoginRow).queryByRole("button", { name: "Sign in" }),
    ).toBeNull();
    expect(
      within(ownLoginRow).queryByRole("button", { name: "Retry" }),
    ).toBeNull();
    const manage = within(ownLoginRow).getByRole("button", {
      name: "Manage profile",
    });
    expect(manage.getAttribute("data-size")).toBe("xs");
    expect(manage.getAttribute("data-variant")).toBe("outline");
    expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
  });

  describe("the local sign-in row on a Local pick", () => {
    // Both sources of the reconciled verdict (`isProviderAmbientSignedOut` /
    // `isProviderAmbientAuthenticated`) are driven from the SAME status here,
    // as a real `providers.list` row keeps them: the top-level summary and
    // the ambient profile row answer together, never one lagging the other
    // in a fixture that only varies one of the two.
    function renderOwnLogin(
      authStatus: ProviderProfile["auth"]["status"],
      authPending: boolean,
    ): HTMLElement {
      useSettingsEnvironmentPickStore.setState({
        pick: {
          kind: "local",
          hostId: hostScopeMocks.hostId,
          hostName: "windows-test-machine",
        },
      });
      const auth: ProviderAuth = {
        status: authStatus,
        badgeText: null,
        label: null,
        detail: null,
      };
      providerMocks.listResult.data = {
        providers: [
          {
            ...providerStateWithAuth(
              {
                providerId: "claude-code",
                selected: { kind: "bundled" },
                candidates: [
                  {
                    kind: "bundled",
                    path: "/opt/traycer/bin/claude",
                    version: "1.0.0",
                    available: true,
                    versionPending: false,
                  },
                ],
                envOverrides: [],
              },
              auth,
              authPending,
            ),
            profiles: [
              profile({
                profileId: "ambient",
                kind: "ambient",
                label: "Terminal account",
                email: null,
                tier: null,
                authStatus,
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
            loginCapability: {
              oauthArgs: ["auth", "login"],
              token: null,
              codePaste: null,
              terminalLogin: null,
              remoteSafe: null,
              selfOpensBrowser: null,
            },
          },
        ],
      };
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      openProfilesTab();
      // The ambient profile is the only one here, so it is also the
      // selected row: one match regardless of which branch it renders.
      const row = document.querySelector(
        '[data-slot="profile-summary-actions"]',
      );
      if (!(row instanceof HTMLElement))
        throw new Error("Expected local sign-in row");
      return row;
    }

    it("shows Signed in and Manage profile on a usable terminal login, with no sign-in verb", () => {
      const row = renderOwnLogin("authenticated", false);

      expect(row.className).toContain("flex-wrap");
      expect(within(row).getByText("Email unavailable")).toBeDefined();
      const status = within(row).getByText("Signed in");
      expect(status.getAttribute("data-variant")).toBe("outline");
      expect(status.getAttribute("data-size")).toBe("xs");
      expect(within(row).queryByRole("button", { name: "Sign in" })).toBeNull();
      expect(screen.queryByText("works on this computer only")).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Sign in to use everywhere" }),
      ).toBeNull();
      expect(within(row).queryByText(/Couldn't check/)).toBeNull();
      const manage = within(row).getByRole("button", {
        name: "Manage profile",
      });
      expect(manage.getAttribute("data-size")).toBe("xs");
      expect(manage.getAttribute("data-variant")).toBe("outline");
    });

    it("shows Signed out and Sign in on a definitively signed-out login", () => {
      const row = renderOwnLogin("unauthenticated", false);

      expect(within(row).queryByText(/isn't signed in on/)).toBeNull();
      expect(within(row).queryByText("works on this computer only")).toBeNull();
      const status = within(row).getByText("Signed out");
      expect(status.getAttribute("data-slot")).toBe("badge");
      expect(status.getAttribute("data-variant")).toBe("outline");
      const signIn = within(row).getByRole("button", { name: "Sign in" });
      expect(signIn.getAttribute("data-size")).toBe("xs");
      expect(signIn.getAttribute("data-variant")).toBe("secondary");
      expect(
        within(row).getByRole("button", { name: "Manage profile" }),
      ).toBeDefined();
      expect(within(row).queryByRole("button", { name: "Details" })).toBeNull();
    });

    it("badges an unavailable check as Unavailable, with no Retry on the row", () => {
      const row = renderOwnLogin("unavailable", false);

      expect(within(row).queryByText(/Couldn't check/)).toBeNull();
      const status = within(row).getByText("Unavailable");
      expect(status.getAttribute("data-slot")).toBe("badge");
      expect(within(row).queryByRole("button", { name: "Retry" })).toBeNull();
      expect(providerMocks.refreshProviders).not.toHaveBeenCalled();
    });

    it("keeps the Unavailable badge while the probe is still running, with no Retry", () => {
      const row = renderOwnLogin("unavailable", true);

      expect(within(row).queryByText(/Checking/)).toBeNull();
      expect(within(row).getByText("Unavailable")).toBeDefined();
      expect(within(row).queryByText(/Couldn't check/)).toBeNull();
      expect(within(row).queryByRole("button", { name: "Retry" })).toBeNull();
      expect(
        within(row).queryByText("Signed in", {
          selector: '[data-slot="badge"]',
        }),
      ).toBeNull();
    });

    function disabledAmbientProfile(): ProviderProfile {
      return {
        ...profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: "ambient@example.test",
          tier: null,
          authStatus: "authenticated",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
        enabled: false,
      };
    }

    async function renderLocalSignInHostPage(input: {
      readonly hostId: string;
      readonly getProvider: () => ProvidersListEnvelope["providers"][number];
      readonly handlers: MockHandlerMap<HostRpcRegistry>;
      readonly run: (ctx: {
        readonly messenger: MockHostMessenger<HostRpcRegistry>;
        readonly refetchList: () => Promise<void>;
      }) => Promise<void> | void;
    }): Promise<void> {
      const previousScope = {
        status: hostScopeMocks.status,
        client: hostScopeMocks.client,
        hostId: hostScopeMocks.hostId,
        host: hostScopeMocks.host,
        hosts: hostScopeMocks.hosts,
      };
      const scopeHost = hostScopeOptionFixture({
        hostId: input.hostId,
        name: "dev-box",
      });
      const { client, messenger } = buildEnvironmentClient({
        hostId: input.hostId,
        handlers: {
          "providers.list": () => ({
            providers: [input.getProvider()],
            native: null,
            offersSignIns: true,
          }),
          ...input.handlers,
        },
      });
      providerMocks.liveList = true;
      providerMocks.liveClient = client;
      hostScopeMocks.hostId = input.hostId;
      hostScopeMocks.host = scopeHost;
      hostScopeMocks.hosts = [scopeHost];
      hostScopeMocks.status = "ready";
      hostScopeMocks.client = { getActiveHostId: () => input.hostId };
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: input.hostId, hostName: "dev-box" },
      });
      recordNegotiatedHostManifest(input.hostId, {
        "providers.list": { major: 10, minor: 20 },
        "providers.startLogin": { major: 1, minor: 5 },
        "providers.awaitLogin": { major: 2, minor: 4 },
        "providers.setProfileEnabled": { major: 1, minor: 0 },
      });

      const pageQueryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      const listKey = providersListQueryKey(input.hostId);
      const view = rtlRender(
        <QueryClientProvider client={pageQueryClient}>
          <TooltipProvider>
            <PersonalPageContext.Provider
              value={{
                section: "providers",
                pick: {
                  kind: "local",
                  hostId: input.hostId,
                  hostName: "dev-box",
                },
                state: { kind: "unknown" },
                hostName: "dev-box",
                hostId: null,
                client: null,
                notices: [],
              }}
            >
              <ProvidersSettingsPanel />
            </PersonalPageContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
      try {
        await screen.findByRole("tab", { name: "Profiles & Limits" });
        fireEvent.click(railProviderRow(/^Codex/, false));
        openProfilesTab();
        await input.run({
          messenger,
          refetchList: () =>
            pageQueryClient.refetchQueries({ queryKey: listKey, exact: true }),
        });
      } finally {
        view.unmount();
        hostScopeMocks.status = previousScope.status;
        hostScopeMocks.client = previousScope.client;
        hostScopeMocks.hostId = previousScope.hostId;
        hostScopeMocks.host = previousScope.host;
        hostScopeMocks.hosts = previousScope.hosts;
      }
    }

    it("lists a signed-out localSignIn first on Profiles & Limits only, omits its switch, opens the sign-in dialog, and hides Manage profile", async () => {
      providerMocks.realStartLogin = true;
      await renderLocalSignInHostPage({
        hostId: "local-signed-out-host",
        getProvider: uncoveredLocalSignInProviderState,
        handlers: {
          "providers.startLogin": () => ({
            url: null,
            started: false,
            profileId: null,
            userCode: null,
            failure: null,
            pending: null,
            pack: null,
            targetRefusal: "not-available-yet",
            acceptsCode: null,
          }),
        },
        run: async () => {
          const menuItems = screen.getAllByRole("menuitem");
          expect(menuItems[0]?.textContent).toContain(
            "Local sign-in on dev-box",
          );
          expect(
            screen.getByRole("button", {
              name: "Codex profile: Local sign-in on dev-box",
            }),
          ).toBeDefined();
          expect(
            screen.queryByRole("switch", {
              name: /^Allow agents to use Local sign-in/,
            }),
          ).toBeNull();
          expect(
            screen.getByRole("switch", { name: "Allow agents to use Work" }),
          ).toBeDefined();
          const row = document.querySelector(
            '[data-slot="profile-summary-actions"]',
          );
          if (!(row instanceof HTMLElement)) {
            throw new Error("Expected selected profile summary row");
          }
          expect(
            within(row).getByRole("button", { name: "Sign in" }),
          ).toBeDefined();
          expect(
            within(row).queryByRole("button", { name: "Manage profile" }),
          ).toBeNull();

          for (const tabName of ["CLI & Args", "Env"]) {
            selectTab(tabName);
            expect(screen.queryByText("Local sign-ins")).toBeNull();
            expect(screen.queryByText("Not signed in")).toBeNull();
            expect(
              screen.queryByRole("button", { name: /^Sign in/ }),
            ).toBeNull();
          }

          openProfilesTab();
          fireEvent.click(
            await screen.findByRole("button", { name: "Sign in" }),
          );
          expect(
            await screen.findByRole("dialog", { name: "Sign in on dev-box" }),
          ).toBeDefined();
        },
      });
    });

    it("lets Work turn on when the provider is off with signed-out localSignIn, and holds Work when on as the only enabled profile", async () => {
      providerMocks.useRealProfileEnablementMutation = true;
      const base = uncoveredLocalSignInProviderState();
      const disabledWorkProvider = {
        ...base,
        enabled: false,
        profiles: base.profiles.map((entry) => ({ ...entry, enabled: false })),
      };
      await renderLocalSignInHostPage({
        hostId: "local-signed-out-off-provider",
        getProvider: () => disabledWorkProvider,
        handlers: {
          "providers.setProfileEnabled": (request) => ({
            profileId: request.profileId,
            enabled: request.enabled,
          }),
        },
        run: async ({ messenger }) => {
          const workSwitch = within(
            screen.getByRole("group", { name: "Work profile controls" }),
          ).getByRole("switch", { name: "Allow agents to use Work" });
          expect(workSwitch.getAttribute("aria-checked")).toBe("false");
          expect(workSwitch.getAttribute("aria-disabled")).toBeNull();
          expect(tooltipTextNear(workSwitch)).not.toContain(
            "is turned off. Turn it on to change its profiles.",
          );
          fireEvent.click(workSwitch);

          await waitFor(() =>
            expect(
              messenger.calls.filter(
                (call) => call.method === "providers.setProfileEnabled",
              ),
            ).toHaveLength(1),
          );
          expect(
            messenger.calls.find(
              (call) => call.method === "providers.setProfileEnabled",
            )?.params,
          ).toEqual({
            providerId: "codex",
            profileId: "managed-1",
            enabled: true,
          });
        },
      });

      await renderLocalSignInHostPage({
        hostId: "local-signed-out-only-work-enabled",
        getProvider: () => base,
        handlers: {
          "providers.setProfileEnabled": (request) => ({
            profileId: request.profileId,
            enabled: request.enabled,
          }),
        },
        run: ({ messenger }) => {
          const workSwitch = within(
            screen.getByRole("group", { name: "Work profile controls" }),
          ).getByRole("switch", { name: "Allow agents to use Work" });
          expect(workSwitch.getAttribute("aria-checked")).toBe("true");
          expect(workSwitch.getAttribute("aria-disabled")).toBe("true");
          expect(tooltipTextNear(workSwitch)).toBe(
            "Enable another profile before disabling this one.",
          );
          fireEvent.click(workSwitch);
          expect(
            messenger.calls.filter(
              (call) => call.method === "providers.setProfileEnabled",
            ),
          ).toHaveLength(0);
        },
      });
    });

    it.each(["authenticated", "unauthenticated"] as const)(
      "lists a disabled localSignIn found %s first with its dropdown switch and sends profileId ambient when switched on",
      async (authStatus) => {
        providerMocks.useRealProfileEnablementMutation = true;
        const base = codePasteReauthProviderState();
        await renderLocalSignInHostPage({
          hostId: "local-disabled-host",
          getProvider: () => ({
            ...base,
            profiles: base.profiles.filter(
              (entry) => entry.profileId !== "ambient",
            ),
            localSignIn: {
              status: "disabled",
              needsSignIn: false,
              disabledProfile: {
                ...disabledAmbientProfile(),
                auth: {
                  status: authStatus,
                  badgeText: null,
                  label: null,
                  detail: null,
                },
              },
            },
          }),
          handlers: {
            "providers.setProfileEnabled": (request) => ({
              profileId: request.profileId,
              enabled: request.enabled,
            }),
          },
          run: async ({ messenger }) => {
            const menuItems = screen.getAllByRole("menuitem");
            expect(menuItems[0]?.textContent).toContain(
              "Local sign-in on dev-box",
            );
            expect(
              screen.queryByRole("button", { name: /^Sign in/ }),
            ).toBeNull();

            const dropdownSwitch = within(
              screen.getByRole("group", {
                name: "Local sign-in on dev-box profile controls",
              }),
            ).getByRole("switch", {
              name: "Allow agents to use Local sign-in on dev-box",
            });
            expect(dropdownSwitch.getAttribute("aria-checked")).toBe("false");
            fireEvent.click(dropdownSwitch);

            await waitFor(() =>
              expect(
                messenger.calls.filter(
                  (call) => call.method === "providers.setProfileEnabled",
                ),
              ).toHaveLength(1),
            );
            expect(
              messenger.calls.find(
                (call) => call.method === "providers.setProfileEnabled",
              )?.params,
            ).toEqual({
              providerId: "codex",
              profileId: "ambient",
              enabled: true,
            });
          },
        });
      },
    );

    it("opens with Work selected when localSignIn has disabledProfile and Work is usable, while keeping localSignIn first in the list", async () => {
      const base = codePasteReauthProviderState();
      await renderLocalSignInHostPage({
        hostId: "local-disabled-selects-work",
        getProvider: () => ({
          ...base,
          profiles: base.profiles.filter(
            (entry) => entry.profileId !== "ambient",
          ),
          localSignIn: {
            status: "disabled",
            needsSignIn: false,
            disabledProfile: disabledAmbientProfile(),
          },
        }),
        handlers: {},
        run: () => {
          expect(
            screen.getByRole("button", { name: "Codex profile: Work" }),
          ).toBeDefined();
          const row = document.querySelector(
            '[data-slot="profile-summary-actions"]',
          );
          if (!(row instanceof HTMLElement)) {
            throw new Error("Expected selected Work summary row");
          }
          expect(within(row).getByText("w•••@e…")).toBeDefined();

          const menuItems = screen.getAllByRole("menuitem");
          expect(menuItems[0]?.textContent).toContain(
            "Local sign-in on dev-box",
          );
          expect(menuItems[1]?.textContent).toContain("Work");
        },
      });
    });

    it("shows Manage profile and omits Sign in to use everywhere when localSignIn is signed in with offersSignIns true", async () => {
      await renderLocalSignInHostPage({
        hostId: "local-signed-in-host",
        getProvider: signedInLocalSignInProviderState,
        handlers: {},
        run: () => {
          const menuItems = screen.getAllByRole("menuitem");
          expect(menuItems[0]?.textContent).toContain(
            "Local sign-in on dev-box",
          );
          const row = document.querySelector(
            '[data-slot="profile-summary-actions"]',
          );
          if (!(row instanceof HTMLElement)) {
            throw new Error("Expected signed-in local row");
          }
          expect(
            within(row).getByRole("button", { name: "Manage profile" }),
          ).toBeDefined();
          expect(
            screen.queryByRole("button", {
              name: "Sign in to use everywhere",
            }),
          ).toBeNull();
          expect(
            within(row).queryByRole("button", { name: "Sign in" }),
          ).toBeNull();
        },
      });
    });

    it("switches an open Manage profile dialog on a signed-in localSignIn to Unavailable when providers.list turns signed out", async () => {
      const signedIn = signedInLocalSignInProviderState();
      let currentProvider: ProvidersListEnvelope["providers"][number] = {
        ...signedIn,
        profiles: signedIn.profiles.filter((entry) => entry.kind === "ambient"),
      };
      await renderLocalSignInHostPage({
        hostId: "local-manage-turns-signed-out",
        getProvider: () => currentProvider,
        handlers: {},
        run: async ({ refetchList }) => {
          const row = document.querySelector(
            '[data-slot="profile-summary-actions"]',
          );
          if (!(row instanceof HTMLElement)) {
            throw new Error("Expected signed-in local row");
          }
          fireEvent.click(
            within(row).getByRole("button", { name: "Manage profile" }),
          );

          const dialog = await screen.findByRole("dialog", {
            name: "Edit profile",
          });
          expect(within(dialog).getByLabelText("Profile name")).toBeDefined();
          expect(
            within(dialog).getByRole("button", { name: "Save changes" }),
          ).toBeDefined();
          expect(
            within(dialog).getAllByRole("button", { name: /^Use color / })
              .length,
          ).toBeGreaterThan(0);

          currentProvider = {
            ...signedIn,
            auth: {
              status: "unauthenticated",
              badgeText: null,
              label: null,
              detail: null,
            },
            profiles: [],
            localSignIn: { status: "signed-out", needsSignIn: true },
          };
          await refetchList();

          const unavailableDialog = await screen.findByRole("dialog", {
            name: "Local sign-in",
          });
          expect(
            within(unavailableDialog).getByText("Unavailable"),
          ).toBeDefined();
          expect(
            within(unavailableDialog).queryByLabelText("Profile name"),
          ).toBeNull();
          expect(
            within(unavailableDialog).queryByRole("button", {
              name: "Save changes",
            }),
          ).toBeNull();
          expect(
            within(unavailableDialog).queryByRole("button", {
              name: /^Use color /,
            }),
          ).toBeNull();
        },
      });
    });
  });

  it.each([
    "disabled report",
    "providers.list error",
    "selection changed before commit",
    "provider focus changed before commit",
    "live scope read refused before commit",
  ] as const)(
    "does not dispatch a Local sign-in retry after its queued host report %s",
    async (failureMode) => {
      const hostId = "local";
      const scopeHost = hostScopeOptionFixture({ hostId });
      const scopeHosts = [scopeHost];
      let providerRow = uncoveredLocalSignInProviderState();
      let providersListFails = false;
      let startCalls = 0;
      let releaseHeldStart!: (
        response: ResponseOfMethod<HostRpcRegistry, "providers.startLogin">,
      ) => void;
      const heldStart = new Promise<
        ResponseOfMethod<HostRpcRegistry, "providers.startLogin">
      >((resolve) => {
        releaseHeldStart = resolve;
      });
      const notStarted: ResponseOfMethod<
        HostRpcRegistry,
        "providers.startLogin"
      > = {
        url: null,
        started: false,
        profileId: null,
        userCode: null,
        failure: null,
        pending: null,
        pack: null,
        targetRefusal: "not-available-yet",
        acceptsCode: null,
      };
      const { client, messenger } = buildEnvironmentClient({
        hostId,
        handlers: {
          "providers.list": () => {
            if (providersListFails) {
              throw new HostRpcError({
                code: "RPC_ERROR",
                message: "providers.list failed",
                requestId: "req-queued-local-sign-in-list-error",
                method: "providers.list",
                fatalDetails: null,
              });
            }
            return {
              providers: [providerRow],
              native: null,
              offersSignIns: true,
            };
          },
          "providers.startLogin": () => {
            startCalls += 1;
            if (startCalls === 1) return notStarted;
            if (startCalls === 2) return heldStart;
            throw new Error("Unexpected providers.startLogin dispatch");
          },
        },
      });
      providerMocks.liveList = true;
      providerMocks.liveClient = client;
      providerMocks.realStartLogin = true;
      const startLoginDispatches = vi.spyOn(client, "requestForWithOptions");
      hostScopeMocks.hostId = hostId;
      hostScopeMocks.host = scopeHost;
      hostScopeMocks.hosts = scopeHosts;
      hostScopeMocks.client = { getActiveHostId: () => hostId };
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId, hostName: "dev-box" },
      });
      recordNegotiatedHostManifest(hostId, {
        "providers.list": { major: 10, minor: 20 },
        "providers.startLogin": { major: 1, minor: 5 },
        "providers.awaitLogin": { major: 2, minor: 4 },
      });

      const pageQueryClient = new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      });
      rtlRender(
        <QueryClientProvider client={pageQueryClient}>
          <TooltipProvider>
            <PersonalPageContext.Provider
              value={{
                section: "providers",
                pick: { kind: "local", hostId, hostName: "dev-box" },
                state: { kind: "unknown" },
                hostName: "dev-box",
                hostId: null,
                client: null,
                notices: [],
              }}
            >
              <ProvidersSettingsPanel />
            </PersonalPageContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>,
      );
      const listKey = providersListQueryKey(hostId);
      await waitFor(() => {
        expect(
          pageQueryClient.getQueryData<
            ResponseOfMethod<HostRpcRegistry, "providers.list">
          >(listKey)?.providers[0]?.localSignIn?.status,
        ).toBe("signed-out");
      });
      await screen.findByRole("tab", { name: "Profiles & Limits" });
      fireEvent.click(railProviderRow(/^Codex/, false));
      openProfilesTab();
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

      const dialog = await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      });
      expect(await within(dialog).findByRole("alert")).toBeDefined();
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);

      const heldRequest = client.request("providers.startLogin", {
        providerId: "codex",
        profileId: null,
        createProfile: null,
        holderId: null,
        target: null,
      });
      try {
        await waitFor(() => {
          expect(
            messenger.calls.filter(
              (call) => call.method === "providers.startLogin",
            ),
          ).toHaveLength(2);
        });

        const retry = within(dialog).getByRole("button", { name: "Try again" });
        expect(retry).toHaveProperty("disabled", false);
        fireEvent.click(retry);
        await waitFor(() => {
          expect(
            startLoginDispatches.mock.calls.filter(
              (call) => call[1] === "providers.startLogin",
            ),
          ).toHaveLength(2);
        });
        const queuedRetry = startLoginDispatches.mock.calls
          .filter((call) => call[1] === "providers.startLogin")
          .at(1);
        expect(queuedRetry?.[0]?.hostId).toBe(hostId);
        expect(queuedRetry?.[2]).toMatchObject({
          providerId: "codex",
          profileId: null,
          target: null,
        });
        expect(
          pageQueryClient.isMutating({
            mutationKey: providersMutationKeys.startLogin(),
          }),
        ).toBe(1);
        expect(
          messenger.calls.filter(
            (call) => call.method === "providers.startLogin",
          ),
        ).toHaveLength(2);

        if (
          failureMode === "selection changed before commit" ||
          failureMode === "provider focus changed before commit" ||
          failureMode === "live scope read refused before commit"
        ) {
          await act(async () => {
            if (failureMode === "selection changed before commit") {
              useSettingsEnvironmentPickStore.getState().setPick({
                kind: "personal",
              });
            } else if (failureMode === "provider focus changed before commit") {
              openProviderLink(null, { harnessId: "claude" });
            } else {
              scopeHosts.splice(0);
            }
            releaseHeldStart(notStarted);
            await heldRequest;
          });
          await waitFor(() => {
            expect(
              pageQueryClient.isMutating({
                mutationKey: providersMutationKeys.startLogin(),
              }),
            ).toBe(0);
          });
          expect(pageQueryClient.getQueryState(listKey)?.status).toBe(
            "success",
          );
          expect(
            pageQueryClient.getQueryData<
              ResponseOfMethod<HostRpcRegistry, "providers.list">
            >(listKey)?.providers[0]?.localSignIn?.status,
          ).toBe("signed-out");
          expect(
            messenger.calls.filter(
              (call) => call.method === "providers.startLogin",
            ),
          ).toHaveLength(2);
          if (failureMode === "selection changed before commit") {
            expect(useSettingsEnvironmentPickStore.getState().pick?.kind).toBe(
              "personal",
            );
          } else {
            expect(
              useSettingsEnvironmentPickStore.getState().pick,
            ).toMatchObject({
              kind: "local",
              hostId,
            });
            if (failureMode === "provider focus changed before commit") {
              expect(
                useSettingsHostScopeStore.getState().providerRequest,
              ).toBeNull();
            } else {
              expect(scopeHosts).toEqual([]);
            }
          }
          return;
        }

        if (failureMode === "disabled report") {
          providerRow = {
            ...providerRow,
            localSignIn: { status: "disabled", needsSignIn: false },
          };
        } else {
          providersListFails = true;
        }
        await pageQueryClient.refetchQueries({
          queryKey: listKey,
          exact: true,
        });
        await waitFor(() => {
          expect(pageQueryClient.getQueryState(listKey)?.status).toBe(
            failureMode === "providers.list error" ? "error" : "success",
          );
          const retainedList =
            pageQueryClient.getQueryData<
              ResponseOfMethod<HostRpcRegistry, "providers.list">
            >(listKey);
          expect(retainedList?.providers[0]?.localSignIn?.status).toBe(
            failureMode === "disabled report" ? "disabled" : "signed-out",
          );
        });
        expect(screen.getByRole("dialog", { name: "Sign in on dev-box" })).toBe(
          dialog,
        );
        releaseHeldStart(notStarted);
        await heldRequest;
        await waitFor(() => {
          expect(
            pageQueryClient.isMutating({
              mutationKey: providersMutationKeys.startLogin(),
            }),
          ).toBe(0);
          expect(
            within(dialog).getByRole("button", { name: "Try again" }),
          ).toHaveProperty("disabled", true);
        });

        expect(
          messenger.calls.filter(
            (call) => call.method === "providers.startLogin",
          ),
        ).toHaveLength(2);
        expect(screen.getByRole("dialog", { name: "Sign in on dev-box" })).toBe(
          dialog,
        );
        expect(within(dialog).getByRole("alert").textContent).toContain(
          "Sign-in did not start.",
        );
        expect(
          within(dialog).getByRole("button", { name: "Try again" }),
        ).toHaveProperty("disabled", true);

        if (failureMode === "providers.list error") {
          const dialogBeforeEscape = screen.getByRole("dialog", {
            name: "Sign in on dev-box",
          });
          const dialogRemovedByEscape =
            waitForElementToBeRemoved(dialogBeforeEscape);
          fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
          await dialogRemovedByEscape;
          expect(
            await screen.findByText(/Couldn't load provider state/),
          ).toBeTruthy();
          expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
          expect(
            messenger.calls.filter(
              (call) => call.method === "providers.startLogin",
            ),
          ).toHaveLength(2);
        }
      } finally {
        releaseHeldStart(notStarted);
        await heldRequest.catch(() => undefined);
      }
    },
  );

  it("keeps a named browser sign-in attempt through pane, portal and host concealment", async () => {
    const hostId = "local";
    const previousScope = {
      status: hostScopeMocks.status,
      client: hostScopeMocks.client,
      hostId: hostScopeMocks.hostId,
      host: hostScopeMocks.host,
      hosts: hostScopeMocks.hosts,
    };
    let releaseHeldAwait!: (
      response: ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">,
    ) => void;
    const heldAwait = new Promise<
      ResponseOfMethod<HostRpcRegistry, "providers.awaitLogin">
    >((resolve) => {
      releaseHeldAwait = resolve;
    });
    const awaitAuthenticated: ResponseOfMethod<
      HostRpcRegistry,
      "providers.awaitLogin"
    > = {
      state: {
        ...signedInLocalSignInProviderState(),
        auth: {
          status: "authenticated",
          badgeText: null,
          label: null,
          detail: null,
        },
      },
      existingProfileId: null,
      codeRejected: false,
      refusal: null,
      installation: null,
      profileOutcome: null,
      signInRequest: null,
    };
    let providerReport = uncoveredLocalSignInProviderState();
    const startAnswer: ResponseOfMethod<
      HostRpcRegistry,
      "providers.startLogin"
    > = {
      url: "https://example.test/sign-in",
      started: true,
      profileId: null,
      userCode: null,
      failure: null,
      pending: null,
      pack: null,
      targetRefusal: null,
      acceptsCode: null,
    };
    const { client, messenger } = buildEnvironmentClient({
      hostId,
      handlers: {
        "providers.list": () => ({
          providers: [providerReport],
          native: null,
          offersSignIns: true,
        }),
        "providers.startLogin": () => startAnswer,
        "providers.awaitLogin": () => heldAwait,
        "providers.cancelLogin": () => ({ cancelled: true }),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    providerMocks.realStartLogin = true;
    const namedHostDispatches = vi.spyOn(client, "requestForWithOptions");
    hostScopeMocks.hostId = hostId;
    hostScopeMocks.host = hostScopeOptionFixture({
      hostId,
      name: "dev-box",
      isLocalMachine: true,
    });
    hostScopeMocks.status = "ready";
    hostScopeMocks.client = { getActiveHostId: () => hostId };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId, hostName: "dev-box" },
    });
    recordNegotiatedHostManifest(hostId, {
      "providers.list": { major: 10, minor: 20 },
      "providers.startLogin": { major: 1, minor: 5 },
      "providers.awaitLogin": { major: 2, minor: 4 },
      "providers.cancelLogin": { major: 1, minor: 1 },
    });

    const pageQueryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const page = (focused: boolean, portalConcealed: boolean): ReactNode => (
      <QueryClientProvider client={pageQueryClient}>
        <TooltipProvider>
          <PortalConcealmentProvider value={portalConcealed}>
            <PaneSurfaceActivityContext.Provider
              value={{ visible: true, focused }}
            >
              <PersonalPageContext.Provider
                value={{
                  section: "providers",
                  pick: { kind: "local", hostId, hostName: "dev-box" },
                  state: { kind: "unknown" },
                  hostName: "dev-box",
                  hostId: null,
                  client: null,
                  notices: [],
                }}
              >
                <ProvidersSettingsPanel />
              </PersonalPageContext.Provider>
            </PaneSurfaceActivityContext.Provider>
          </PortalConcealmentProvider>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const view = rtlRender(page(true, false));
    try {
      await screen.findByRole("tab", { name: "Profiles & Limits" });
      fireEvent.click(railProviderRow(/^Codex/, false));
      openProfilesTab();
      fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));

      await screen.findByRole("dialog", { name: "Sign in on dev-box" });
      await waitFor(() => {
        expect(
          messenger.calls.filter(
            (call) => call.method === "providers.startLogin",
          ),
        ).toHaveLength(1);
        expect(
          messenger.calls.filter(
            (call) => call.method === "providers.awaitLogin",
          ),
        ).toHaveLength(1);
      });
      const originalStart = namedHostDispatches.mock.calls.find(
        (call) => call[1] === "providers.startLogin",
      );
      expect(originalStart?.[0]?.hostId).toBe(hostId);
      expect(originalStart?.[2]).toMatchObject({
        providerId: "codex",
        profileId: null,
        target: null,
        createProfile: null,
      });
      const originalAwait = namedHostDispatches.mock.calls.find(
        (call) => call[1] === "providers.awaitLogin",
      );
      expect(originalAwait?.[0]?.hostId).toBe(hostId);
      expect(originalAwait?.[2]).toMatchObject({
        providerId: "codex",
        profileId: null,
      });
      expect(
        screen.getByRole("button", { name: "Cancel sign-in" }),
      ).toBeTruthy();

      const dialogBeforePaneHide = screen.getByRole("dialog", {
        name: "Sign in on dev-box",
      });
      const paneDialogRemoved = waitForElementToBeRemoved(dialogBeforePaneHide);
      view.rerender(page(false, false));
      await paneDialogRemoved;

      view.rerender(page(true, false));
      const dialogBeforeScopeOutage = await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      });
      expect(
        within(dialogBeforeScopeOutage).getByRole("button", {
          name: "Cancel sign-in",
        }),
      ).toBeTruthy();
      hostScopeMocks.status = "unreachable";
      hostScopeMocks.client = null;
      const outageDialogRemoved = waitForElementToBeRemoved(
        dialogBeforeScopeOutage,
      );
      view.rerender(page(true, false));
      expect(await screen.findByTestId("host-scope-unreachable")).toBeTruthy();
      await outageDialogRemoved;
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);

      hostScopeMocks.status = "ready";
      hostScopeMocks.client = { getActiveHostId: () => hostId };
      view.rerender(page(true, false));
      const dialog = await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      });
      expect(
        within(dialog).getByRole("button", { name: "Cancel sign-in" }),
      ).toBeTruthy();
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);

      const dialogBeforePortalConcealment = dialog;
      const portalDialogRemoved = waitForElementToBeRemoved(
        dialogBeforePortalConcealment,
      );
      view.rerender(page(true, true));
      await portalDialogRemoved;
      view.rerender(page(true, false));
      const recoveredDialog = await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      });
      expect(
        within(recoveredDialog).getByRole("button", {
          name: "Cancel sign-in",
        }),
      ).toBeTruthy();
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.startLogin",
        ),
      ).toHaveLength(1);
      expect(
        messenger.calls.filter(
          (call) => call.method === "providers.awaitLogin",
        ),
      ).toHaveLength(1);

      providerReport = signedInLocalSignInProviderState();
      releaseHeldAwait(awaitAuthenticated);
      await waitForElementToBeRemoved(recoveredDialog);
      expect(
        namedHostDispatches.mock.calls.filter(
          (call) => call[1] === "providers.startLogin",
        ),
      ).toHaveLength(1);
      expect(
        namedHostDispatches.mock.calls.filter(
          (call) => call[1] === "providers.awaitLogin",
        ),
      ).toHaveLength(1);
      expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
    } finally {
      releaseHeldAwait(awaitAuthenticated);
      view.unmount();
      hostScopeMocks.status = previousScope.status;
      hostScopeMocks.client = previousScope.client;
      hostScopeMocks.hostId = previousScope.hostId;
      hostScopeMocks.host = previousScope.host;
      hostScopeMocks.hosts = previousScope.hosts;
    }
  });
});

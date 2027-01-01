import {
  installProvidersPanelHooks,
  render,
  selectTab,
  type StartLoginVariables,
  type StartLoginOptions,
  type AwaitLoginVariables,
  type AwaitLoginOptions,
  type SubmitLoginCodeRequest,
  type SubmitLoginCodeVariables,
  type SubmitLoginCodeOptions,
  type RenameProfileVariables,
  type MutationSuccessOptions,
  type RemoveProfileVariables,
  type RecolorProfileVariables,
  providerMocks,
  hostScopeMocks,
  providerState,
  profile,
  profileWithAccent,
  codePasteReauthProviderState,
  uncoveredLocalSignInProviderState,
  signedInLocalSignInProviderState,
  openProfilesTab,
  railProviderRow,
  openProviderLink,
} from "./providers-settings-panel-fixture";
import { Activity, type ReactNode } from "react";
import {
  PROVIDER_PROFILE_ACCENT_COLORS,
  type ProviderCliState,
  type ProviderProfile,
} from "@traycer/protocol/host/provider-schemas";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { recordNegotiatedHostManifest } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  ABANDONED_SAVE_MESSAGE,
  abandonedSaveError,
  saveTransportFailure,
} from "@/lib/environment/__tests__/settings-save-failure-fixtures";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { ProviderProfileScopedSection } from "@/components/settings/panels/provider-profile-scoped-section";
import {
  AMBIENT_AUTH_PENDING_REPOLL_CAP,
  AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS,
} from "@/lib/providers/provider-ambient-auth";
import { TooltipProvider } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { redactEmail } from "@traycer/protocol/utils/text/redact-email";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

function submitLoginCodeRequestMatches(
  actual: SubmitLoginCodeRequest,
  expected: SubmitLoginCodeRequest,
): boolean {
  const actualKeys = Object.keys(actual).sort();
  const expectedKeys = Object.keys(expected).sort();
  return (
    actualKeys.length === expectedKeys.length &&
    actualKeys.every((key, index) => key === expectedKeys[index]) &&
    actual.providerId === expected.providerId &&
    actual.profileId === expected.profileId &&
    actual.code === expected.code
  );
}

function firstStartLoginCall(): readonly [
  StartLoginVariables,
  StartLoginOptions,
] {
  const call = providerMocks.startLoginMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected start login call.");
  return call;
}

function firstAwaitLoginCall(): readonly [
  AwaitLoginVariables,
  AwaitLoginOptions,
] {
  const call = providerMocks.awaitLoginMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected await login call.");
  return call;
}

function useLocalHostRequester(): void {
  const { client } = buildEnvironmentClient({ hostId: "local", handlers: {} });
  providerMocks.liveClient = client;
  hostScopeMocks.client = { getActiveHostId: () => "local" };
  recordNegotiatedHostManifest("local", {
    "providers.startLogin": { major: 1, minor: 5 },
    "providers.awaitLogin": { major: 2, minor: 4 },
  });
}

function firstSubmitLoginCodeCall(): readonly [
  SubmitLoginCodeVariables,
  SubmitLoginCodeOptions,
] {
  const call = providerMocks.submitLoginCodeMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected submit login code call.");
  return call;
}

/** An oauth-only codex with the ambient row plus one managed "Work" profile,
 *  so a test can hand it a different `managed-1` before and after a sign-in
 *  and drive the reauth panel's changed-account branch. */
function codexWithManaged(managed: ProviderProfile): ProviderCliState {
  return {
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
        managed,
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
  };
}

/** `managed-1` as a given account. The pre-sign-in address is the signed-OUT
 *  row (that is the state the row is in when its "Sign in" button shows); any
 *  other address is the authenticated result of a sign-in. */
function workProfileSignedInAs(email: string): ProviderProfile {
  return profile({
    profileId: "managed-1",
    kind: "managed",
    label: "Work",
    email,
    tier: "Pro",
    authStatus:
      email === "work@example.test" ? "unauthenticated" : "authenticated",
    duplicateOfProfileId: null,
    ambientDriftNotice: null,
  });
}

/**
 * An `awaitLogin` response for the ambient row taken while the host's auth
 * probe is still in flight: the login runner evicts the ambient auth-cache
 * entry when the login child closes, so the row can read non-definitive with
 * `authPending` set even though the sign-in landed. The flow must treat this
 * as unsettled, never as a failed sign-in.
 */
function pendingAmbientAwaitResponse(): unknown {
  return {
    codeRejected: false,
    signInRecordingEnded: null,
    existingProfileId: null,
    state: {
      authPending: true,
      auth: {
        status: "unknown",
        badgeText: null,
        label: null,
        detail: null,
      },
      profiles: [
        profile({
          profileId: "ambient",
          kind: "ambient",
          label: "Terminal account",
          email: null,
          tier: null,
          authStatus: "unknown",
          duplicateOfProfileId: null,
          ambientDriftNotice: null,
        }),
      ],
    },
  };
}

function firstRenameProfileCall(): readonly [
  RenameProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.renameProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected rename profile call.");
  return call;
}

function firstRecolorProfileCall(): readonly [
  RecolorProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.recolorProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected recolor profile call.");
  return call;
}

function firstRemoveProfileCall(): readonly [
  RemoveProfileVariables,
  MutationSuccessOptions,
] {
  const call = providerMocks.removeProfileMutate.mock.calls.at(0);
  if (call === undefined) throw new Error("Expected remove profile call.");
  return call;
}
describe("<ProvidersSettingsPanel />", () => {
  installProvidersPanelHooks();

  it("edits and switches a managed account", async () => {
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
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Default" },
    });

    const accentColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${accentColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const [renameVariables, renameOptions] = firstRenameProfileCall();
    expect(renameVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      label: "Default",
      enabled: true,
      environmentProfileId: null,
    });
    act(() => renameOptions.onSuccess());

    const [recolorVariables, recolorOptions] = firstRecolorProfileCall();
    expect(recolorVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      accentColor,
      enabled: true,
      environmentProfileId: null,
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(providerMocks.renameProfileMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(2);
    act(() => recolorOptions.onSuccess());

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    expect(firstStartLoginCall()[0]).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      createProfile: null,
      holderId: null,
      target: null,
    });
  });

  it("shows a copyable CLI command for a managed profile", () => {
    const command =
      "CODEX_HOME='/profiles/work' CODEX_SQLITE_HOME='/profiles/ambient' codex";
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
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
            {
              ...profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
              launchCommand: { command, shell: "posix" },
            },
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
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));

    const dialog = screen.getByRole("dialog", { name: "Edit profile" });
    expect(within(dialog).getByText("Open from terminal")).toBeDefined();
    expect(
      within(dialog).getByText(
        "Run this command on this host to open Codex with this profile.",
      ),
    ).toBeDefined();
    expect(
      within(dialog).getByLabelText("Codex profile launch command").textContent,
    ).toBe(command);
    expect(
      within(dialog).getByRole("button", {
        name: "Copy Codex profile launch command",
      }),
    ).toBeDefined();
  });

  it("resets the edit draft when reopening the same or a different profile", () => {
    const ambientColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const workColor = PROVIDER_PROFILE_ACCENT_COLORS[1];
    const staleColor = PROVIDER_PROFILE_ACCENT_COLORS[2];
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
            envOverrides: [],
            profiles: [
              profileWithAccent(
                {
                  profileId: "ambient",
                  kind: "ambient",
                  label: "Terminal account",
                  email: "ambient@example.test",
                  tier: null,
                  authStatus: "authenticated",
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                },
                ambientColor,
              ),
              profileWithAccent(
                {
                  profileId: "managed-1",
                  kind: "managed",
                  label: "Work",
                  email: "work@example.test",
                  tier: "Pro",
                  authStatus: "authenticated",
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                },
                workColor,
              ),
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

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Unsaved name" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${staleColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    const reopenedNameInput = screen.getByLabelText("Profile name");
    if (!(reopenedNameInput instanceof HTMLInputElement)) {
      throw new Error("Expected profile name input");
    }
    expect(reopenedNameInput.value).toBe("Work");
    expect(
      screen
        .getByRole("button", { name: `Use color ${workColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: `Use color ${staleColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "Local sign-in on dev-box",
      }),
    );
    expect(
      screen.getByRole("button", { name: "Manage profile" }),
    ).toBeDefined();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));

    const nameInput = screen.getByLabelText("Profile name");
    if (!(nameInput instanceof HTMLInputElement)) {
      throw new Error("Expected profile name input");
    }
    expect(nameInput.value).toBe("Work");
    expect(
      screen
        .getByRole("button", { name: `Use color ${workColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: `Use color ${staleColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("starts a fresh editor session when the selected host changes with cached profile data", () => {
    const workColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const state = {
      ...providerState({
        providerId: "codex",
        selected: { kind: "bundled" },
        candidates: [],
        envOverrides: [],
        profiles: [
          profileWithAccent(
            {
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "ambient@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            },
            workColor,
          ),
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
    };
    const renderSection = (hostId: string): ReactNode => (
      <TooltipProvider>
        <ProviderProfileScopedSection
          state={state}
          hostId={hostId}
          isSelectedHostLocal
          canAddProfile
          onOpenCliSettings={() => undefined}
          startInReauth={false}
          failedAttempt={null}
          onAddProfile={vi.fn()}
          onDismissFailedAttempt={vi.fn()}
          selectedProfileId={null}
          onSelectedProfileIdChange={vi.fn()}
          profileEnablementAvailable={false}
          profileEnablementPending={() => false}
          onSetProfileEnabled={vi.fn()}
        />
      </TooltipProvider>
    );
    const { rerender } = render(renderSection("host-b"));

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Host B draft" },
    });

    rerender(renderSection("host-c"));

    const nameInput = screen.getByLabelText("Profile name");
    if (!(nameInput instanceof HTMLInputElement)) {
      throw new Error("Expected profile name input");
    }
    expect(nameInput.value).toBe("Work");
    expect(screen.getByRole("button", { name: "Save changes" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(providerMocks.renameProfileMutate).not.toHaveBeenCalled();
  });

  it("resets the add-profile draft when it is reopened", () => {
    const ambientColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const availableColor = PROVIDER_PROFILE_ACCENT_COLORS[1];
    const staleColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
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
              profileWithAccent(
                {
                  profileId: "ambient",
                  kind: "ambient",
                  label: "Terminal account",
                  email: "ambient@example.test",
                  tier: null,
                  authStatus: "authenticated",
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                },
                ambientColor,
              ),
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

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Unsaved profile" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${staleColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    const nameInput = screen.getByLabelText("Profile name");
    if (!(nameInput instanceof HTMLInputElement)) {
      throw new Error("Expected profile name input");
    }
    expect(nameInput.value).toBe("New profile");
    expect(
      screen
        .getByRole("button", { name: `Use color ${availableColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      screen
        .getByRole("button", { name: `Use color ${staleColor}` })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("renders profile rows with duplicate and unauthenticated states", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: "current@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: {
                previousEmail: "previous@example.test",
                changedAt: 100,
              },
            }),
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "current@example.test",
              tier: "Team",
              authStatus: "authenticated",
              duplicateOfProfileId: "ambient",
              ambientDriftNotice: null,
            }),
            profile({
              profileId: "managed-2",
              kind: "managed",
              label: "Signed out",
              email: null,
              tier: null,
              authStatus: "unauthenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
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

    expect(
      screen.getAllByText("Local sign-in on dev-box").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("works on this computer only")).toBeNull();
    expect(screen.queryByRole("button", { name: "Details" })).toBeNull();
    expect(screen.getByText("c•••@e…")).toBeDefined();
    expect(screen.queryByText("current@example.test")).toBeNull();
    const ambientPlan = screen.getByText("Pro");
    expect(ambientPlan.className).toContain("truncate");
    expect(ambientPlan.parentElement?.getAttribute("data-variant")).toBe(
      "outline",
    );
    expect(ambientPlan.parentElement?.getAttribute("data-size")).toBe("xs");
    expect(ambientPlan.parentElement?.textContent).toBe("Pro");
    expect(
      screen.getByText("Signed in", { selector: '[data-slot="badge"]' }),
    ).toBeDefined();
    expect(
      screen.queryByText("Local sign-in is now c•••@e…; was p•••@e…."),
    ).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: "Dismiss ambient account change notice",
      }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    expect(screen.getByText("Same account as Local sign-in")).toBeDefined();
    const plan = screen.getByText("Team");
    expect(plan.className).toContain("truncate");
    expect(plan.parentElement?.getAttribute("data-variant")).toBe("outline");
    expect(plan.parentElement?.getAttribute("data-size")).toBe("xs");
    expect(plan.parentElement?.textContent).toBe("Team");
    expect(
      screen.getByText("Signed in", { selector: '[data-slot="badge"]' }),
    ).toBeDefined();

    fireEvent.click(
      screen.getByRole("menuitem", { name: "Signed out, Signed out" }),
    );
    const manageProfileButton = screen.getByRole("button", {
      name: "Manage profile",
    });
    const profileSummaryActions = manageProfileButton.closest(
      '[data-slot="profile-summary-actions"]',
    );
    if (!(profileSummaryActions instanceof HTMLElement)) {
      throw new Error("Expected signed-out profile summary and actions row");
    }
    expect(profileSummaryActions.className).toContain("flex-wrap");
    const standing = within(profileSummaryActions).getByText("Signed out");
    expect(standing.getAttribute("data-slot")).toBe("badge");
    expect(standing.getAttribute("data-variant")).toBe("outline");
    expect(standing.getAttribute("data-size")).toBe("xs");
    const signIn = within(profileSummaryActions).getByRole("button", {
      name: "Sign in",
    });
    expect(signIn.getAttribute("data-size")).toBe("xs");
    expect(signIn.getAttribute("data-variant")).toBe("secondary");
    expect(
      within(profileSummaryActions).getByRole("button", {
        name: "Manage profile",
      }),
    ).toBe(manageProfileButton);
    expect(within(profileSummaryActions).queryByText("No plan")).toBeNull();
    expect(
      within(profileSummaryActions).getByText("Email unavailable"),
    ).toBeDefined();
    expect(
      within(profileSummaryActions).queryByRole("button", {
        name: /^More for /,
      }),
    ).toBeNull();
    const enableSwitches = screen.getAllByRole("switch", {
      name: "Allow agents to use Signed out",
    });
    expect(
      enableSwitches.every(
        (control) => !profileSummaryActions.contains(control),
      ),
    ).toBe(true);
  });

  it("selects a disabled managed profile for Settings management", () => {
    const disabledProfile = {
      ...profile({
        profileId: "managed-disabled",
        kind: "managed",
        label: "Disabled profile",
        email: "disabled@example.test",
        tier: "Pro",
        authStatus: "authenticated",
        duplicateOfProfileId: null,
        ambientDriftNotice: null,
      }),
      enabled: false,
    };
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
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
            disabledProfile,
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
    fireEvent.click(
      screen.getByRole("menuitem", {
        name: "Disabled profile, Disabled",
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));

    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeDefined();
    expect(screen.getByLabelText("Profile name")).toHaveProperty(
      "value",
      "Disabled profile",
    );
  });

  it("redacts a profile's email by default and reveals it on toggle", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: null,
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "alice@domain.com",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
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

    // Defaults to the ambient profile - select "Work" to bring its email
    // into view.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));

    expect(screen.getByText("a•••@d…")).toBeDefined();
    expect(screen.queryByText("alice@domain.com")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Reveal email for Work" }),
    );
    expect(screen.getByText("alice@domain.com")).toBeDefined();
    expect(screen.queryByText("a•••@d…")).toBeNull();

    fireEvent.click(
      screen.getByRole("button", { name: "Hide email for Work" }),
    );
    expect(screen.getByText("a•••@d…")).toBeDefined();
    expect(screen.queryByText("alice@domain.com")).toBeNull();
  });

  it("starts a managed-profile login then awaits the returned profile id", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [startVariables, startOptions] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "codex",
      profileId: null,
      createProfile: { label: "New profile", shareSkillsAndPlugins: false },
      holderId: null,
      target: null,
    });
    expect(typeof startOptions.onSuccess).toBe("function");

    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [awaitVariables, awaitOptions] = firstAwaitLoginCall();
    expect(awaitVariables.request).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      lastSeenReaderCount: null,
    });
    expect(awaitVariables.signal).toBeInstanceOf(AbortSignal);
    expect(typeof awaitOptions.onSuccess).toBe("function");
  });

  it("starts profile sign-in from the Add profile dialog on a sandbox", () => {
    hostScopeMocks.hostId = "host-1";
    hostScopeMocks.host = hostScopeOptionFixture({
      hostId: "host-1",
      isLocalMachine: false,
      kind: "sandbox",
      sandbox: {
        state: "awake",
        registryState: "awake",
        frozen: false,
        summary: null,
        ownerKind: "user",
        teamOwned: false,
      },
    });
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
            remoteSafe: {},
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

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    expect(
      screen.getByRole("button", { name: "Sign in" }).hasAttribute("disabled"),
    ).toBe(false);

    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work" },
    });

    const link = screen.getByRole("button", { name: "Sign in" });
    expect(link.hasAttribute("disabled")).toBe(false);

    fireEvent.click(link);
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("resets the submit mutation state on every fresh attempt so a restart never renders the previous attempt's error (statefulness fixup)", async () => {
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
            codePaste: {},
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

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    // A rejected code drives a restart - the underlying mutation objects
    // must be reset before the fresh attempt's field ever renders, or the
    // remounted (key-changed) field would still show the previous attempt's
    // stale error/pending state off the shared mutation.
    act(() => {
      awaitOptions.onSuccess({
        codeRejected: true,
        signInRecordingEnded: null,
      });
    });

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    });
    // Reset fires on every fresh attempt (the initial one and the restart),
    // so two `startLogin` calls means two resets.
    expect(providerMocks.submitLoginCodeReset).toHaveBeenCalledTimes(2);
    expect(providerMocks.touchLoginReset).toHaveBeenCalledTimes(2);
  });

  it("locks the field while submitting, then shows a verifying header once the relay is accepted and the exchange is still pending (statefulness fixup)", async () => {
    const expectedProviderId = "codex";
    const expectedProfileId = "managed-1";
    const submittedCode = "abc123#xyz789";

    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: expectedProviderId,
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
            codePaste: {},
            terminalLogin: null,
            remoteSafe: null,
            selfOpensBrowser: null,
          },
        },
      ],
    };

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: expectedProfileId,
      });
      return Promise.resolve();
    });

    const input = screen.getByLabelText("Paste the code");
    fireEvent.paste(input, {
      clipboardData: { getData: () => submittedCode },
    });
    const recordedSubmitLoginCodeCall =
      providerMocks.submitLoginCodeMutate.mock.calls.at(-1);
    expect(
      recordedSubmitLoginCodeCall !== undefined &&
        submitLoginCodeRequestMatches(recordedSubmitLoginCodeCall[0], {
          providerId: expectedProviderId,
          profileId: expectedProfileId,
          code: submittedCode,
        }),
    ).toBe(true);
    expect(providerMocks.submitLoginCodeVariables).toHaveBeenCalledWith({
      providerId: expectedProviderId,
      profileId: expectedProfileId,
    });

    // The real mutation subscription rerenders the parent. The lightweight
    // mock stores its flags outside React, so explicitly replay that render.
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // The field locks as soon as submission starts. Cancel remains available.
    expect(input).toHaveProperty("readOnly", true);
    expect(screen.getByText("Sending the code…")).toBeDefined();

    const [, submitOptions] = firstSubmitLoginCodeCall();
    await act(() => {
      providerMocks.submitLoginCodePending = false;
      providerMocks.submitLoginCodeSuccess = true;
      providerMocks.submitLoginCodeData = { outcome: "accepted" };
      submitOptions.onSuccess({ outcome: "accepted" });
      return Promise.resolve();
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // "verifying": the relay succeeded, but `awaitLogin` hasn't settled this
    // attempt yet - the real exchange window `submitPending` alone never
    // covered. The header must say so instead of still claiming to be
    // waiting on the browser.
    expect(screen.getByText("Checking approval…")).toBeDefined();
    expect(input).toHaveProperty("readOnly", true);
    expect(screen.queryByRole("button", { name: /Open browser/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
  });

  it.each(["success", "cancel sending", "cancel approval"] as const)(
    "handles a late start and reauthentication replies (%s)",
    async (end) => {
      providerMocks.listResult.data = {
        providers: [codePasteReauthProviderState()],
      };
      const panel = (mode: "hidden" | "visible") => (
        <TooltipProvider>
          <Activity mode={mode}>
            <ProvidersSettingsPanel />
          </Activity>
        </TooltipProvider>
      );
      const view = render(panel("visible"));
      openProfilesTab();
      fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
      fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
      fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
      await waitFor(() =>
        expect(providerMocks.startLoginMutate).toHaveBeenCalled(),
      );
      view.rerender(panel("hidden"));
      await act(() => {
        firstStartLoginCall()[1].onSuccess({
          url: "https://login.example.test",
          started: true,
          profileId: "managed-1",
        });
        return Promise.resolve();
      });
      expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
      view.rerender(panel("visible"));
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      fireEvent.paste(screen.getByLabelText("Paste the code"), {
        clipboardData: { getData: () => "abc123#xyz789" },
      });
      const cancelReauth = () => {
        const button = screen.getByRole("button", { name: "Cancel sign-in" });
        expect(button).toHaveProperty("disabled", false);
        fireEvent.click(button);
        expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
        expect(screen.queryByText("Checking approval…")).toBeNull();
        expect(screen.queryByText("Sending the code…")).toBeNull();
      };
      if (end === "cancel sending") {
        view.rerender(panel("visible"));
        cancelReauth();
        return;
      }
      await act(() => {
        providerMocks.submitLoginCodePending = false;
        providerMocks.submitLoginCodeSuccess = true;
        providerMocks.submitLoginCodeData = { outcome: "accepted" };
        firstSubmitLoginCodeCall()[1].onSuccess({ outcome: "accepted" });
        return Promise.resolve();
      });
      view.rerender(panel("visible"));
      expect(screen.getByText("Checking approval…")).toBeTruthy();
      view.rerender(panel("hidden"));
      view.rerender(panel("visible"));
      await waitFor(() =>
        expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2),
      );
      const next = providerMocks.awaitLoginMutate.mock.calls.at(1);
      if (!next) throw new Error("Missing second wait");
      const [original, old] = firstAwaitLoginCall();
      expect(next[0].request).toEqual(original.request);
      if (end === "cancel approval") {
        cancelReauth();
        return;
      }
      act(() =>
        old.onSuccess({ signInRecordingEnded: null, state: { profiles: [] } }),
      );
      expect(screen.getByText("Checking approval…")).toBeTruthy();
      act(() =>
        next[1].onSuccess({
          signInRecordingEnded: null,
          state: {
            profiles: [
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "personal@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          },
        }),
      );
      expect(screen.getByText("Signed in as")).toBeTruthy();
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
    },
  );

  it("proceeds to identity when awaitLogin succeeds after an earlier noActiveLogin submit response (fixup review finding 1, submit-first ordering)", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const input = screen.getByLabelText("Paste the code");
    fireEvent.paste(input, {
      clipboardData: { getData: () => "abc123#xyz789" },
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(
      screen.getByRole("button", { name: "Cancel sign-in" }),
    ).toHaveProperty("disabled", false);

    const [, submitOptions] = firstSubmitLoginCodeCall();
    const [, awaitOptions] = firstAwaitLoginCall();

    // The submit response says no active login for this child...
    await act(() => {
      submitOptions.onSuccess({ outcome: "noActiveLogin" });
      return Promise.resolve();
    });
    // ...but the in-flight `awaitLogin` re-probe is authoritative and finds
    // the profile signed in - it must win over the earlier `noActiveLogin`.
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "personal@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.getByText("Signed in as")).toBeDefined();
    // No restart fired off the earlier `noActiveLogin` - still exactly one
    // `startLogin` call for the whole flow.
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("shows Was removed when a Personal sign-in target is removed without a listed reader", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    openProfilesTab();
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() =>
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1),
    );
    const [, start] = firstStartLoginCall();
    await act(() => {
      start.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    const [, answer] = firstAwaitLoginCall();
    act(() =>
      answer.onSuccess({
        codeRejected: false,
        signInRecordingEnded: null,
        state: null,
        profileOutcome: { kind: "target-refused", reason: "target-removed" },
      }),
    );
    expect(await screen.findByText("Was removed")).toBeDefined();
    expect(screen.getByRole("button", { name: "Done" })).toBeDefined();
    expect(screen.queryByText("Signed in as")).toBeNull();
  });

  it.each(["submit-first", "recording-first"] as const)(
    "does not restart a refused recording when noActiveLogin arrives %s",
    async (order) => {
      providerMocks.listResult.data = {
        providers: [codePasteReauthProviderState()],
      };
      render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      openProfilesTab();
      fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
      fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
      fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
      await waitFor(() =>
        expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1),
      );
      const [, start] = firstStartLoginCall();
      await act(() => {
        start.onSuccess({
          url: "https://login.example.test",
          started: true,
          profileId: "managed-1",
        });
        return Promise.resolve();
      });
      fireEvent.paste(screen.getByLabelText("Paste the code"), {
        clipboardData: { getData: () => "abc123#xyz789" },
      });
      const [, submit] = firstSubmitLoginCodeCall();
      const [, answer] = firstAwaitLoginCall();
      const finishSubmit = () => submit.onSuccess({ outcome: "noActiveLogin" });
      const finishRecording = () =>
        answer.onSuccess({
          codeRejected: false,
          signInRecordingEnded: "forbidden",
          state: null,
        });
      act(() => {
        if (order === "submit-first") {
          finishSubmit();
          finishRecording();
        } else {
          finishRecording();
          finishSubmit();
        }
      });
      expect(
        await screen.findByText("Sign-in did not finish. Try again."),
      ).toBeDefined();
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      expect(screen.queryByText(/sign-in link expired/i)).toBeNull();
      expect(screen.queryByText("Signed in as")).toBeNull();
    },
  );

  it("restarts when awaitLogin reports codeRejected over an authenticated profile", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const input = screen.getByLabelText("Paste the code");
    fireEvent.paste(input, {
      clipboardData: { getData: () => "abc123#xyz789" },
    });

    const [, submitOptions] = firstSubmitLoginCodeCall();
    const [, awaitOptions] = firstAwaitLoginCall();

    // The legacy answer still has the old authenticated row, but the rejected
    // code determines this attempt's result.
    act(() => {
      awaitOptions.onSuccess({
        codeRejected: true,
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "personal@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByText("Signed in as")).toBeNull();

    // A late submit result must not restore the rejected attempt's identity.
    await act(() => {
      submitOptions.onSuccess({ outcome: "noActiveLogin" });
      return Promise.resolve();
    });

    expect(screen.queryByText("Signed in as")).toBeNull();
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
  });
  it("re-polls awaitLogin instead of failing when the ambient row is still authPending after the login completes (terminal-account switch)", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    openProfilesTab();

    const normalAmbientRow = screen.getByRole("button", {
      name: "Codex profile: Local sign-in on dev-box",
    });
    expect(
      within(normalAmbientRow).queryByRole("button", { name: "Sign in" }),
    ).toBeNull();

    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "local", hostName: "dev-box" },
    });
    openProviderLink("local", {
      harnessId: "codex",
      profileId: "ambient",
      startSignIn: true,
    });

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [startVariables, startOptions] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "codex",
      profileId: "ambient",
      createProfile: null,
      holderId: null,
      target: null,
    });
    // From here on the re-poll's timer is the only thing being waited on -
    // drive it deterministically instead of sleeping out the real delay.
    vi.useFakeTimers();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "ambient",
      });
      return Promise.resolve();
    });

    // The sign-in landed, but the host assembled the response right after
    // the login runner evicted the ambient auth-cache entry: the ambient row
    // reads non-definitive with the probe still in flight (`authPending`).
    // That must resolve as "not settled yet" - never as a failed sign-in.
    const [awaitVariables, awaitOptions] = firstAwaitLoginCall();
    expect(awaitVariables.request).toEqual({
      providerId: "codex",
      profileId: "ambient",
      lastSeenReaderCount: null,
    });
    expect(awaitVariables.signal).toBeInstanceOf(AbortSignal);
    act(() => {
      awaitOptions.onSuccess(pendingAmbientAwaitResponse());
    });

    expect(screen.queryByText("Sign-in did not finish. Try again.")).toBeNull();

    // The bounded re-poll fires after its short delay; its re-probed state
    // is authoritative and resolves the switch to the identity step.
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
    });
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
    const repollCall = providerMocks.awaitLoginMutate.mock.calls.at(1);
    if (repollCall === undefined) {
      throw new Error("Expected re-poll await login call.");
    }
    expect(repollCall[0].request).toEqual({
      providerId: "codex",
      profileId: "ambient",
      lastSeenReaderCount: null,
    });
    expect(repollCall[0].signal).toBeInstanceOf(AbortSignal);
    act(() => {
      repollCall[1].onSuccess({
        codeRejected: false,
        signInRecordingEnded: null,
        existingProfileId: null,
        state: {
          authPending: false,
          profiles: [
            profile({
              profileId: "ambient",
              kind: "ambient",
              label: "Terminal account",
              email: "personal@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.getByText("Signed in as")).toBeDefined();
    // Exactly one login child for the whole switch - re-polling never
    // restarts the OAuth flow.
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("ignores an in-flight local sign-in re-poll that resolves after the sign-in was cancelled", async () => {
    providerMocks.listResult.data = {
      providers: [uncoveredLocalSignInProviderState()],
    };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "local", hostName: "dev-box" },
    });
    openProviderLink("local", {
      harnessId: "codex",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    vi.useFakeTimers();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: null,
      });
      return Promise.resolve();
    });

    const [awaitVariables, awaitOptions] = firstAwaitLoginCall();
    expect(awaitVariables.request).toEqual({
      providerId: "codex",
      profileId: null,
      lastSeenReaderCount: null,
    });
    expect(awaitVariables.signal).toBeInstanceOf(AbortSignal);
    act(() => {
      awaitOptions.onSuccess(pendingAmbientAwaitResponse());
    });

    // The re-poll is dispatched...
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
    });
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
    const repollCall = providerMocks.awaitLoginMutate.mock.calls.at(1);
    if (repollCall === undefined) {
      throw new Error("Expected re-poll await login call.");
    }

    // ...and the user cancels while it is still in flight. Clearing the timer
    // cannot recall an already-dispatched RPC, and cancelling leaves the
    // attempt id untouched, so the late resolution must be ignored outright -
    // otherwise it settles a cancelled attempt, and a still-pending verdict
    // would arm yet another re-poll for a sign-in the user already abandoned.
    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: null,
      holderId: null,
    });

    act(() => {
      repollCall[1].onSuccess(pendingAmbientAwaitResponse());
    });

    // No third await: the cancelled attempt must not keep re-polling. Advanced
    // well past the delay so any scheduled tick would have fired.
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS * 3);
    });
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("stops re-polling when an in-flight local sign-in re-poll resolves after the flow unmounted", async () => {
    providerMocks.listResult.data = {
      providers: [uncoveredLocalSignInProviderState()],
    };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "local", hostName: "dev-box" },
    });
    openProviderLink("local", {
      harnessId: "codex",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    vi.useFakeTimers();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: null,
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess(pendingAmbientAwaitResponse());
    });
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
    });
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
    const repollCall = providerMocks.awaitLoginMutate.mock.calls.at(1);
    if (repollCall === undefined) {
      throw new Error("Expected re-poll await login call.");
    }

    // The flow goes away with its re-poll still in flight - no cancel involved
    // (the in-chat banner unmounts on its own the moment its reauth gate
    // clears). Clearing the scheduled timer is not enough: the dispatched RPC
    // still resolves, and a still-pending verdict must not arm a fresh timer on
    // a dead hook.
    act(() => {
      view.unmount();
    });
    act(() => {
      repollCall[1].onSuccess(pendingAmbientAwaitResponse());
    });
    act(() => {
      vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS * 3);
    });

    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(2);
  });
  it("fails after the local sign-in re-poll budget is exhausted without a definitive verdict", async () => {
    providerMocks.listResult.data = {
      providers: [uncoveredLocalSignInProviderState()],
    };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "local", hostName: "dev-box" },
    });
    openProviderLink("local", {
      harnessId: "codex",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    vi.useFakeTimers();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: null,
      });
      return Promise.resolve();
    });

    // The initial await plus every budgeted re-poll keeps reporting the
    // probe as still pending - after the budget is spent the flow must land
    // on the ordinary not-finished failure instead of re-polling forever.
    for (
      let attempt = 0;
      attempt < AMBIENT_AUTH_PENDING_REPOLL_CAP + 1;
      attempt += 1
    ) {
      expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(attempt + 1);
      const awaitCall = providerMocks.awaitLoginMutate.mock.calls.at(attempt);
      if (awaitCall === undefined) {
        throw new Error("Expected await login call.");
      }
      act(() => {
        awaitCall[1].onSuccess(pendingAmbientAwaitResponse());
      });
      act(() => {
        vi.advanceTimersByTime(AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS);
      });
    }

    expect(screen.getByRole("button", { name: "Try again" })).toBeDefined();
    expect(
      screen.getByRole("dialog", { name: "Sign in on dev-box" }),
    ).toBeDefined();
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(
      AMBIENT_AUTH_PENDING_REPOLL_CAP + 1,
    );
    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("does not reopen an explicit local sign-in focus when Usage is revisited after sign-in", async () => {
    providerMocks.listResult.data = {
      providers: [uncoveredLocalSignInProviderState()],
    };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "local", hostName: "dev-box" },
    });
    openProviderLink("local", {
      harnessId: "codex",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      await screen.findByRole("dialog", {
        name: "Sign in on dev-box",
      }),
    ).toBeDefined();
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: null,
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    const signedInReport = signedInLocalSignInProviderState();
    await act(() => {
      awaitOptions.onSuccess({
        codeRejected: false,
        signInRecordingEnded: null,
        existingProfileId: null,
        state: signedInReport,
      });
      return Promise.resolve();
    });
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", {
          name: "Sign in on dev-box",
        }),
      ).toBeNull();
    });

    providerMocks.listResult.data = { providers: [signedInReport] };
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    selectTab("CLI & Args");
    openProfilesTab();

    expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("dialog", {
        name: "Sign in on dev-box",
      }),
    ).toBeNull();
  });

  it.each([
    {
      way: "Escape",
      close: () => {
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      },
    },
    {
      way: "the dialog's own close button",
      close: () => {
        fireEvent.click(screen.getByRole("button", { name: "Close" }));
      },
    },
    {
      way: "the page going away",
      close: (view: RenderResult) => {
        view.unmount();
      },
    },
  ])(
    "releases a waiting local sign-in on the computer when $way closes its dialog",
    async ({ close }) => {
      providerMocks.listResult.data = {
        providers: [uncoveredLocalSignInProviderState()],
      };
      useSettingsEnvironmentPickStore.setState({
        pick: { kind: "local", hostId: "local", hostName: "dev-box" },
      });
      openProviderLink("local", {
        harnessId: "codex",
        profileId: "ambient",
        startSignIn: true,
      });
      hostScopeMocks.hostId = "local";
      useLocalHostRequester();
      const view = render(
        <TooltipProvider>
          <ProvidersSettingsPanel />
        </TooltipProvider>,
      );
      await screen.findByRole("dialog", { name: "Sign in on dev-box" });
      await waitFor(() => {
        expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
      });
      const [, startOptions] = firstStartLoginCall();
      await act(() => {
        startOptions.onSuccess({
          url: "https://login.example.test",
          started: true,
          profileId: null,
        });
        return Promise.resolve();
      });
      expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();

      close(view);

      await waitFor(() => {
        expect(providerMocks.cancelLoginMutate.mock.calls).toEqual([
          [
            {
              providerId: "codex",
              profileId: null,
              holderId: null,
            },
          ],
        ]);
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("restarts with a session-expired notice when awaitLogin also fails after a noActiveLogin submit response (fixup review finding 1, genuine restart)", async () => {
    providerMocks.listResult.data = {
      providers: [codePasteReauthProviderState()],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const input = screen.getByLabelText("Paste the code");
    fireEvent.paste(input, {
      clipboardData: { getData: () => "abc123#xyz789" },
    });

    const [, submitOptions] = firstSubmitLoginCodeCall();
    const [, awaitOptions] = firstAwaitLoginCall();

    await act(() => {
      submitOptions.onSuccess({ outcome: "noActiveLogin" });
      return Promise.resolve();
    });
    // The await re-probe agrees no profile is signed in - restart, not a
    // generic failure, and with the session-expired notice, not the
    // rejected-code one.
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [] },
      });
    });

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    });
    const retryCall = providerMocks.startLoginMutate.mock.calls.at(1);
    if (retryCall === undefined) {
      throw new Error("Expected retry start login call.");
    }
    await act(() => {
      retryCall[1].onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    expect(
      screen.getByText("That sign-in link expired - a new one was generated."),
    ).toBeDefined();
  });
  it("does not resolve to identity when the resolved reauth profile row exists but is not authenticated (fixup settlement join, finding 2)", async () => {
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
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    // The re-probed row for this profile is present but still signed out -
    // `providers.list` keeps a profile's row even when its account is not
    // authenticated, so presence alone must not resolve to identity.
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: "Pro",
              authStatus: "unauthenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.queryByText("Signed in as")).toBeNull();
    expect(
      screen.getByText("Sign-in did not finish. Try again."),
    ).toBeDefined();
  });

  it("gates the add-profile failure report action on capability and reports only fixed generic context", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onError();
      return Promise.resolve();
    });

    screen.getByText(
      "Sign-in did not start. You can retry when the provider is available.",
    );
    expect(screen.queryByRole("button", { name: "Report issue" })).toBeNull();

    act(() => {
      useDesktopDialogStore.setState({ reportIssueAvailable: true });
    });
    fireEvent.click(screen.getByRole("button", { name: "Report issue" }));
    expect(useDesktopDialogStore.getState()).toMatchObject({
      activeDialog: "report-issue",
      reportIssueContext: {
        title: "Provider sign-in failed",
        message: null,
        code: null,
        source: "Add profile",
      },
    });
  });

  it("keeps the host update message in Settings when Add lacks the outcome environment", async () => {
    const list = {
      providers: [codexWithManaged(workProfileSignedInAs("work@example.test"))],
      native: null,
      offersSignIns: true,
    };
    const { client } = buildEnvironmentClient({
      hostId: "host-update-fixture",
      handlers: {
        "providers.list": () => list,
        "providers.awaitLogin": () => ({
          state: null,
          existingProfileId: null,
          codeRejected: false,
          signInRecordingEnded: null,
          refusal: null,
          profileOutcome: { kind: "signed-in", profileId: "new-profile" },
        }),
      },
    });
    providerMocks.liveList = true;
    providerMocks.liveClient = client;
    hostScopeMocks.hostId = "host-update-fixture";
    hostScopeMocks.client = { getActiveHostId: () => "host-update-fixture" };
    providerMocks.startLoginMutate.mockImplementation((_variables, options) => {
      options.onSuccess({
        url: "https://example.test/sign-in",
        started: true,
        profileId: "new-profile",
      });
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    await screen.findByRole("tab", { name: "Profiles & Limits" });
    openProfilesTab();
    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    const dialog = await screen.findByRole("dialog", { name: "Add a profile" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Sign in" }));

    await within(dialog).findByText(HOST_UNSUPPORTED_MESSAGE);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.getByText(HOST_UNSUPPORTED_MESSAGE)).toBeTruthy();
    expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
  });

  it("clears the sign-in failure banner when a new attempt starts and stays clear through its success", async () => {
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

    // First attempt fails after the await phase - the section banner appears.
    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => awaitOptions.onError());
    screen.getByText("Sign-in did not finish. Retry when you are ready.");

    // Close the failed dialog - the banner persists behind it.
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    screen.getByText(/Sign-in did not finish for/);

    // The banner's Retry reopens the dialog; STARTING the next attempt must
    // clear the banner instead of letting it sit next to a sign-in that
    // then succeeds.
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.queryByText(/Sign-in did not finish for/)).toBeNull();

    const retryStart = providerMocks.startLoginMutate.mock.calls.at(1);
    if (retryStart === undefined) {
      throw new Error("Expected a second start login call.");
    }
    await act(() => {
      retryStart[1].onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-2",
      });
      return Promise.resolve();
    });
    const retryAwait = providerMocks.awaitLoginMutate.mock.calls.at(1);
    if (retryAwait === undefined) {
      throw new Error("Expected a second await login call.");
    }
    // The real awaitLogin success merges the fresh provider state into the
    // providers.list cache - mirror that so the completed profile resolves
    // once the panel re-renders.
    const createdProfile = profile({
      profileId: "managed-2",
      kind: "managed",
      label: "New profile",
      email: "fresh@example.test",
      tier: "Pro",
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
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
            profiles: [createdProfile],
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
    act(() => {
      retryAwait[1].onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [createdProfile] },
      });
    });

    // The unique-identity path finalizes by recoloring; completing it closes
    // the dialog with the banner still clear.
    const recolor = providerMocks.recolorProfileMutate.mock.calls.at(0);
    if (recolor === undefined) {
      throw new Error("Expected a recolor call for the created profile.");
    }
    act(() => recolor[1].onSuccess());

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(screen.queryByText(/Sign-in did not finish for/)).toBeNull();
  });

  it("keeps a cancelled profile creation mounted until its minted id is cleaned up", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();

    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));

    expect(providerMocks.cancelLoginMutate).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.getByText("Cancelling sign-in")).toBeDefined();

    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-pending",
      });
      return Promise.resolve();
    });

    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: "managed-pending",
      holderId: null,
    });
    expect(providerMocks.awaitLoginMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
  it("cancels the known re-auth profile while its initial start is pending", async () => {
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
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(1);
    });
    const [, startOptions] = firstStartLoginCall();

    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));

    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: "managed-1",
      holderId: null,
    });
    expect(screen.queryByText("Switching account")).toBeNull();

    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.awaitLoginMutate).not.toHaveBeenCalled();
  });

  it("opens a signed-out profile deep link on the exact provider and starts sign-in", async () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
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
        }),
        {
          ...providerState({
            providerId: "claude-code",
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
              profile({
                profileId: "work-profile",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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
        },
      ],
    };
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "local", hostName: "dev-box" },
    });
    openProviderLink("local", {
      harnessId: "claude",
      profileId: "work-profile",
      startSignIn: true,
    });
    // The link names the computer on screen: the rail consumes a profile
    // intent only when the host on screen IS the intent's target (the
    // foreign-host case is covered separately).
    hostScopeMocks.hostId = "local";

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    // The usage tab is now the default first tab for providers without an
    // API-key Account tab, so startSignIn opens the dialog immediately. That
    // dialog aria-hides the tab rail; openProfilesTab is unnecessary and would
    // fail getByRole("tab") without { hidden: true }.
    expect(
      railProviderRow(/^Claude Code/, true).getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", {
          name: "Work, Signed out",
          hidden: true,
        })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledWith(
        {
          providerId: "claude-code",
          profileId: "work-profile",
          createProfile: null,
          holderId: null,
          target: null,
        },
        expect.anything(),
      );
    });
  });

  it("opens a deep link for an account that reads waiting on that account without starting its sign-in", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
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
        }),
        {
          ...providerState({
            providerId: "claude-code",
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
              {
                ...profile({
                  profileId: "work-profile",
                  kind: "managed",
                  label: "Work",
                  email: "work@example.test",
                  tier: "Pro",
                  authStatus: "unauthenticated",
                  duplicateOfProfileId: null,
                  ambientDriftNotice: null,
                }),
                personNotice: "waiting",
              },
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
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "local", hostName: "dev-box" },
    });
    openProviderLink("local", {
      harnessId: "claude",
      profileId: "work-profile",
      startSignIn: true,
    });
    // The link names the computer on screen: the rail consumes a profile
    // intent only when the host on screen IS the intent's target (the
    // foreign-host case is covered separately).
    hostScopeMocks.hostId = "local";

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      railProviderRow(/^Claude Code/, true).getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", { name: /^Work/, hidden: true })
        .getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen.queryByRole("dialog", { name: "Sign in to Work" }),
    ).toBeNull();
    expect(providerMocks.startLoginMutate).not.toHaveBeenCalled();
  });

  it("opens a signed-out Terminal-account deep link and starts sign-in", async () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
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
        }),
        {
          ...providerState({
            providerId: "claude-code",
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
                profileId: "work-profile",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              }),
            ],
          }),
          auth: {
            status: "unauthenticated",
            badgeText: null,
            label: null,
            detail: null,
          },
          localSignIn: { status: "signed-out", needsSignIn: true },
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
    useSettingsEnvironmentPickStore.setState({
      pick: { kind: "local", hostId: "local", hostName: "dev-box" },
    });
    openProviderLink("local", {
      harnessId: "claude",
      profileId: "ambient",
      startSignIn: true,
    });
    hostScopeMocks.hostId = "local";
    useLocalHostRequester();

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      railProviderRow(/^Claude Code/, true).getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen.getByRole("dialog", { name: "Sign in on dev-box" }),
    ).toBeDefined();
    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledWith(
        {
          providerId: "claude-code",
          profileId: null,
          createProfile: null,
          holderId: null,
          target: null,
        },
        expect.anything(),
      );
    });
  });

  it("opens an ambient profile deep link even when it is not the provider's first profile", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
        }),
        providerState({
          providerId: "claude-code",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            profile({
              profileId: "work-profile",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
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
      ],
    };

    openProviderLink(null, {
      harnessId: "claude",
      profileId: "ambient",
      startSignIn: false,
      tab: "usage",
    });

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      railProviderRow(/^Claude Code/, false).getAttribute("aria-current"),
    ).toBe("true");
    expect(
      screen
        .getByRole("menuitem", {
          name: "Local sign-in on dev-box",
        })
        .getAttribute("aria-current"),
    ).toBe("true");
    // A link naming no computer opens on the one shown, entering no other.
    expect(useSettingsHostScopeStore.getState().pendingHostId).toBeNull();
  });

  it("signs in again for an existing profile, states when a different account was applied, and can cancel the restart", async () => {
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
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    // Defaults to the ambient profile - select "Work" (signed out) first.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work, Signed out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();
    expect(screen.getByLabelText("Profile name")).toHaveProperty(
      "disabled",
      true,
    );
    expect(
      screen.getByRole("button", { name: "Cancel sign-in" }),
    ).toBeDefined();
    const [startVariables, startOptions] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      createProfile: null,
      holderId: null,
      target: null,
    });

    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [awaitVariables, awaitOptions] = firstAwaitLoginCall();
    expect(awaitVariables.request).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      lastSeenReaderCount: null,
    });
    expect(awaitVariables.signal).toBeInstanceOf(AbortSignal);
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "personal@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(
      screen.getByText((content) =>
        content.includes(
          `Work is now signed in as ${redactEmail("personal@example.test")} ` +
            `(was ${redactEmail("work@example.test")})`,
        ),
      ),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Keep new account" }),
    ).toBeDefined();
    // Sign-in intent, but a CHANGED account: the acknowledgment survives the
    // same-account auto-close, because this notice is the only thing telling
    // the user the profile was rebound. Nothing settled, so no toast either.
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();
    expect(toast.success).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalledTimes(2);
    });
    const retryCall = providerMocks.startLoginMutate.mock.calls.at(1);
    if (retryCall === undefined) {
      throw new Error("Expected retry start login call.");
    }
    expect(retryCall[0]).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      createProfile: null,
      holderId: null,
      target: null,
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledWith({
      providerId: "codex",
      profileId: "managed-1",
      holderId: null,
    });

    await act(() => {
      retryCall[1].onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);
    expect(providerMocks.awaitLoginMutate).toHaveBeenCalledTimes(1);
  });

  it("closes the whole dialog with a toast when a sign-in-intent reconnect returns the same account", async () => {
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
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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
        },
      ],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    // The row's own "Sign in" button - sign-in intent, so the dialog exists
    // for the sign-in and nothing else.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work, Signed out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();

    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              // The same account the signed-out row already named.
              email: "work@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Sign in to Work" }),
      ).toBeNull();
    });
    // Not merely skipped on the way out - never rendered. The acknowledgment
    // confirmed something the host had already persisted, then stranded the
    // user on an edit form whose only exit was Cancel.
    expect(screen.queryByText("Signed in as")).toBeNull();
    expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    expect(toast.success).toHaveBeenCalledWith(
      `Signed in as ${redactEmail("work@example.test")}`,
    );
  });

  it("freezes the entry row so the header and the changed-account notice survive the list committing the new identity", async () => {
    providerMocks.listResult.data = {
      providers: [codexWithManaged(workProfileSignedInAs("work@example.test"))],
    };

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work, Signed out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();

    // Production ordering, which a static fixture would otherwise hide:
    // `providers.awaitLogin`'s hook-level `onSuccess` commits the fresh row
    // into the `providers.list` cache, and query-core AWAITS that before the
    // flow's own per-call `onSuccess` settles the step. So the row this panel
    // reads ALREADY names the new account by the first render of the settled
    // step - it cannot be the "before" side of the comparison.
    //
    // The re-render is the load-bearing half: mutating the fixture alone
    // changes nothing, because the settle below re-renders only the panel
    // LEAF, while the profile row is a prop from an ancestor. `setQueryData`
    // is what re-renders that ancestor in production.
    providerMocks.listResult.data = {
      providers: [
        codexWithManaged(workProfileSignedInAs("personal@example.test")),
      ],
    };
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [workProfileSignedInAs("personal@example.test")] },
      });
    });

    expect(
      screen.getByText((content) =>
        content.includes(
          `Work is now signed in as ${redactEmail("personal@example.test")} ` +
            `(was ${redactEmail("work@example.test")})`,
        ),
      ),
    ).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Keep new account" }),
    ).toBeDefined();
    // And emphatically NOT the same-account auto-close: rebinding a profile to
    // a different account must never be the silent path.
    expect(
      screen.getByRole("dialog", { name: "Sign in to Work" }),
    ).toBeDefined();
    expect(toast.success).not.toHaveBeenCalled();
    // The header names the journey the user started, not the state the commit
    // above produced - a profile that was signed out is still "Signing in",
    // never relabelled mid-flow as an account SWITCH it never was.
    expect(screen.getByText("Signing in")).toBeDefined();
    expect(screen.queryByText("Switching account")).toBeNull();
  });

  it("closes a sign-in-intent dialog once the user acknowledges a changed account", async () => {
    providerMocks.listResult.data = {
      providers: [codexWithManaged(workProfileSignedInAs("work@example.test"))],
    };

    render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Work, Signed out" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [workProfileSignedInAs("personal@example.test")] },
      });
    });

    // The notice still gets its stop - that is the whole carve-out.
    fireEvent.click(screen.getByRole("button", { name: "Keep new account" }));

    // But acknowledging it ends the dialog rather than handing back an edit
    // form with nothing staged in it: the user came here to sign in, and the
    // sign-in is over however the account came back.
    await waitFor(() => {
      expect(
        screen.queryByRole("dialog", { name: "Sign in to Work" }),
      ).toBeNull();
    });
    expect(screen.queryByRole("dialog", { name: "Edit profile" })).toBeNull();
    // No toast on this path: the notice they just confirmed WAS the
    // confirmation, so nothing was taken away for a toast to replace.
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("keeps the acknowledgment and the open dialog when a same-account reconnect came from Switch account", async () => {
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
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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

    // Manage-profile intent: the name/color fields are live and uncommitted
    // until "Save changes", so this entry must land back on the form.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.getByText("Signed in as")).toBeDefined();
    expect(screen.getByRole("button", { name: "Done" })).toBeDefined();
    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeDefined();
    expect(toast.success).not.toHaveBeenCalled();

    // And Done still returns to the form rather than closing over the top of
    // whatever the user was editing.
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeDefined();
    expect(
      screen.getByRole("button", { name: "Switch account" }),
    ).toBeDefined();
  });

  it("does not show a stale identity step after cancelling a re-auth during waiting and reopening", async () => {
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
              profile({
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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

    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    await waitFor(() => {
      expect(providerMocks.startLoginMutate).toHaveBeenCalled();
    });
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();

    // Cancel while still on the waiting step.
    fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
    expect(providerMocks.cancelLoginMutate).toHaveBeenCalledTimes(1);

    // Cancelling kills the host's login child, which makes the in-flight
    // awaitLogin resolve (not reject) - simulate that late resolution racing
    // the inline flow's unmount.
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: "Pro",
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
      });
    });

    expect(screen.getByRole("dialog", { name: "Edit profile" })).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));

    expect(screen.queryByText("Signed in as")).toBeNull();
    expect(screen.getByText("Opening the sign-in page…")).toBeDefined();
  });

  it("does not offer the share-skills-and-plugins checkbox for codex (overlay layout, not a bug)", () => {
    // Codex's exclusion is CORRECT: seedManagedProfileDir honours
    // shareSkillsAndPlugins only on the partial-overlay layout branch
    // (profile-seeding.ts), and codex takes the overlay branch whose seeding
    // never reads the flag. Offering the checkbox here would send a request
    // the host silently discards. Do not "fix" this by adding codex to
    // PROVIDER_SHARES_SKILLS_AND_PLUGINS without changing the host layout.
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "codex",
            selected: { kind: "bundled" },
            candidates: [],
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

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    expect(screen.queryByText("Use terminal skills and plugins")).toBeNull();
  });

  it("offers the share-skills-and-plugins checkbox for claude, on by default, and lets users opt out", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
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

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    const checkbox = screen.getByRole("checkbox", {
      name: "Use local sign-in skills and plugins",
    });
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText("Use terminal skills and plugins")).toBeDefined();

    fireEvent.click(checkbox);
    expect(checkbox.getAttribute("aria-checked")).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [startVariables] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "claude-code",
      profileId: null,
      createProfile: { label: "New profile", shareSkillsAndPlugins: false },
      holderId: null,
      target: null,
    });
  });

  it("forwards Claude profile skills-and-plugins sharing by default", () => {
    providerMocks.listResult.data = {
      providers: [
        {
          ...providerState({
            providerId: "claude-code",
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

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [startVariables] = firstStartLoginCall();
    expect(startVariables).toEqual({
      providerId: "claude-code",
      profileId: null,
      createProfile: { label: "New profile", shareSkillsAndPlugins: true },
      holderId: null,
      target: null,
    });
  });

  async function renderLinkedProfileAtNaming(): Promise<RenderResult> {
    const ambient = profile({
      profileId: "ambient",
      kind: "ambient",
      label: "Terminal account",
      email: "shared@example.test",
      tier: null,
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
    const created = profile({
      profileId: "managed-1",
      kind: "managed",
      label: "New profile",
      email: "shared@example.test",
      tier: null,
      authStatus: "authenticated",
      duplicateOfProfileId: null,
      ambientDriftNotice: null,
    });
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
            profiles: [ambient],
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

    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: { profiles: [ambient, created] },
        existingProfileId: null,
      });
    });
    return view;
  }

  it("hides an abandoned naming save, reports a transport failure, and allows retry", async () => {
    const view = await renderLinkedProfileAtNaming();

    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work org" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(providerMocks.renameProfileMutate).toHaveBeenCalledTimes(1);

    // Simulate a failed rename mutation: no onSuccess, surface the error
    // the dialog reads from the rename hook, then re-render.
    act(() => {
      providerMocks.renameProfileError = abandonedSaveError(
        "providers.renameProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByRole("dialog")).toBeDefined();
    expect(screen.queryByText(ABANDONED_SAVE_MESSAGE)).toBeNull();
    expect(screen.queryByText("Couldn't save the name. Try again.")).toBeNull();

    act(() => {
      providerMocks.renameProfileError = saveTransportFailure(
        "providers.renameProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(screen.getByRole("dialog")).toBeDefined();
    expect(
      screen.getByText("Couldn't save the name. Try again."),
    ).toBeDefined();
    expect(screen.getByRole("button", { name: "Save profile" })).toBeDefined();
    expect(providerMocks.recolorProfileMutate).not.toHaveBeenCalled();

    // Retry: clear the prior error and let the second Save succeed.
    act(() => {
      providerMocks.renameProfileError = null;
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    expect(providerMocks.renameProfileMutate).toHaveBeenCalledTimes(2);
    const [, retryRenameOptions] =
      providerMocks.renameProfileMutate.mock.calls.at(1) ?? [];
    if (retryRenameOptions === undefined) {
      throw new Error("Expected a second rename call.");
    }
    act(() => retryRenameOptions.onSuccess());
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(1);

    const [, recolorOptions] = firstRecolorProfileCall();
    act(() => recolorOptions.onSuccess());
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  function setManagedCodexProfileForSaveErrorTest(): void {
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
                profileId: "managed-1",
                kind: "managed",
                label: "Work",
                email: "work@example.test",
                tier: "Pro",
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
  }

  it("hides an abandoned profile rename but keeps reporting transport failure", () => {
    setManagedCodexProfileForSaveErrorTest();
    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work team" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(providerMocks.renameProfileMutate).toHaveBeenCalledTimes(1);

    act(() => {
      providerMocks.renameProfileError = abandonedSaveError(
        "providers.renameProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.queryByText(ABANDONED_SAVE_MESSAGE)).toBeNull();

    const transportFailure = saveTransportFailure("providers.renameProfile");
    act(() => {
      providerMocks.renameProfileError = transportFailure;
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.getByText(transportFailure.message)).toBeDefined();
  });

  it("hides an abandoned profile recolor but keeps reporting transport failure", () => {
    setManagedCodexProfileForSaveErrorTest();
    const view = render(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    openProfilesTab();
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    const accentColor = PROVIDER_PROFILE_ACCENT_COLORS[4];
    fireEvent.click(
      screen.getByRole("button", {
        name: "Use color " + accentColor,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(1);

    act(() => {
      providerMocks.recolorProfileError = abandonedSaveError(
        "providers.recolorProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.queryByText(ABANDONED_SAVE_MESSAGE)).toBeNull();

    const transportFailure = saveTransportFailure("providers.recolorProfile");
    act(() => {
      providerMocks.recolorProfileError = transportFailure;
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );
    expect(screen.getByText(transportFailure.message)).toBeDefined();
  });

  it("keeps the finalize step's failure line for a recolor abandoned before it was sent, and retries it", async () => {
    const view = await renderLinkedProfileAtNaming();
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work org" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save profile" }));
    const [, renameOptions] =
      providerMocks.renameProfileMutate.mock.calls.at(0) ?? [];
    if (renameOptions === undefined) throw new Error("Expected a rename call.");
    act(() => renameOptions.onSuccess());
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(1);

    act(() => {
      providerMocks.recolorProfileError = abandonedSaveError(
        "providers.recolorProfile",
      );
    });
    view.rerender(
      <TooltipProvider>
        <ProvidersSettingsPanel />
      </TooltipProvider>,
    );

    expect(
      screen.getByText(
        "The account was signed in, but the profile color could not be saved.",
      ),
    ).toBeDefined();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(providerMocks.recolorProfileMutate).toHaveBeenCalledTimes(2);
  });

  it("warns when the selected accent color is already used by the local sign-in", () => {
    const ambientColor = PROVIDER_PROFILE_ACCENT_COLORS[0];
    const ambient = profileWithAccent(
      {
        profileId: "ambient",
        kind: "ambient",
        label: "Terminal account",
        email: "ambient@example.test",
        tier: null,
        authStatus: "authenticated",
        duplicateOfProfileId: null,
        ambientDriftNotice: null,
      },
      ambientColor,
    );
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
            profiles: [ambient],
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

    fireEvent.click(screen.getByRole("menuitem", { name: "Add a profile" }));
    const ambientColorButton = screen.getByRole("button", {
      name: `Use color ${ambientColor}`,
    });
    expect(ambientColorButton.className).toContain("rounded-full");
    expect(ambientColorButton.className).toContain("size-6");
    fireEvent.click(ambientColorButton);

    expect(screen.getByText("Already used by Local sign-in")).toBeDefined();
  });

  it("renders the plan-tier badge once even when the host's auth badge text repeats it", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
          envOverrides: [],
          profiles: [
            {
              profileId: "managed-1",
              enabled: true,
              kind: "managed",
              authType: "oauth",
              label: "Work",
              auth: {
                status: "authenticated",
                badgeText: "ChatGPT Pro 20x Subscription",
                label: null,
                detail: null,
              },
              identity: {
                email: "work@example.test",
                tier: "ChatGPT Pro 20x Subscription",
                accountUuid: null,
              },
              usageUpdatedAt: null,
              rateLimitStatus: "unknown",
              rateLimitLimitedScopes: null,
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
              accentColor: null,
            },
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

    expect(screen.getAllByText("ChatGPT Pro 20x Subscription").length).toBe(1);
  });

  it("renames and confirms removal through the profile row controls", () => {
    providerMocks.listResult.data = {
      providers: [
        providerState({
          providerId: "codex",
          selected: { kind: "bundled" },
          candidates: [],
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
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "work@example.test",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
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

    // Defaults to the ambient profile - select "Work" to bring its editable
    // details dialog (name field, actions) into view.
    fireEvent.click(screen.getByRole("menuitem", { name: "Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Personal" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));

    const [renameVariables, renameOptions] = firstRenameProfileCall();
    expect(renameVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      label: "Personal",
      enabled: true,
      environmentProfileId: null,
    });
    expect(typeof renameOptions.onSuccess).toBe("function");
    act(() => renameOptions.onSuccess());

    fireEvent.click(screen.getByRole("button", { name: "Manage profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove profile" }));
    expect(
      screen.getByText(
        "Agents that ran on Work will show it as removed. Running sessions on this profile must be stopped first.",
      ),
    ).toBeDefined();
    fireEvent.click(screen.getByTestId("confirm-action"));

    const [removeVariables, removeOptions] = firstRemoveProfileCall();
    expect(removeVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
    });
    expect(typeof removeOptions.onSuccess).toBe("function");
  });

  it("automatically finalizes the chosen color after account linking", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.change(screen.getByLabelText("Profile name"), {
      target: { value: "Work" },
    });
    const selectedColor = PROVIDER_PROFILE_ACCENT_COLORS[2];
    fireEvent.click(
      screen.getByRole("button", { name: `Use color ${selectedColor}` }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(firstStartLoginCall()[0]).toEqual({
      providerId: "codex",
      profileId: null,
      createProfile: {
        label: "Work",
        shareSkillsAndPlugins: false,
      },
      holderId: null,
      target: null,
    });

    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });

    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profile({
              profileId: "managed-1",
              kind: "managed",
              label: "Work",
              email: "alice@domain.com",
              tier: null,
              authStatus: "authenticated",
              duplicateOfProfileId: null,
              ambientDriftNotice: null,
            }),
          ],
        },
        existingProfileId: null,
      });
    });

    const [recolorVariables, recolorOptions] = firstRecolorProfileCall();
    expect(recolorVariables).toEqual({
      providerId: "codex",
      profileId: "managed-1",
      accentColor: selectedColor,
      enabled: true,
      environmentProfileId: null,
    });

    // Identity is a real committed render before the finalize effect settles.
    // Implicit dismissal must neither close nor delete the authenticated
    // profile during that transient window.
    fireEvent.keyDown(document, { key: "Escape", code: "Escape" });
    expect(screen.getByRole("dialog")).toBeDefined();
    expect(providerMocks.removeProfileMutate).not.toHaveBeenCalled();

    act(() => recolorOptions.onSuccess());

    expect(providerMocks.removeProfileMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Add a profile" })).toBeNull();
  });

  it("closes immediately when the host already assigned the chosen color", async () => {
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

    fireEvent.click(screen.getByRole("button", { name: "Add a profile" }));
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    const [, startOptions] = firstStartLoginCall();
    await act(() => {
      startOptions.onSuccess({
        url: "https://login.example.test",
        started: true,
        profileId: "managed-1",
      });
      return Promise.resolve();
    });
    const [, awaitOptions] = firstAwaitLoginCall();
    act(() => {
      awaitOptions.onSuccess({
        signInRecordingEnded: null,
        state: {
          profiles: [
            profileWithAccent(
              {
                profileId: "managed-1",
                kind: "managed",
                label: "New profile",
                email: null,
                tier: null,
                authStatus: "authenticated",
                duplicateOfProfileId: null,
                ambientDriftNotice: null,
              },
              PROVIDER_PROFILE_ACCENT_COLORS[0],
            ),
          ],
        },
        existingProfileId: null,
      });
    });

    expect(providerMocks.recolorProfileMutate).not.toHaveBeenCalled();
    expect(providerMocks.removeProfileMutate).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog", { name: "Add a profile" })).toBeNull();
  });
});

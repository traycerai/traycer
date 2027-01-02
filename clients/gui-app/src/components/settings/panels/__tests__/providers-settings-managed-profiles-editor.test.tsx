import {
  firstStartLoginCall,
  firstRenameProfileCall,
  firstRecolorProfileCall,
} from "./providers-settings-managed-profiles-support";
import {
  installProvidersPanelHooks,
  render,
  providerMocks,
  providerState,
  profile,
  profileWithAccent,
  openProfilesTab,
} from "./providers-settings-panel-fixture";
import { type ReactNode } from "react";
import { PROVIDER_PROFILE_ACCENT_COLORS } from "@traycer/protocol/host/provider-schemas";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { ProviderProfileScopedSection } from "@/components/settings/panels/provider-profile-scoped-section";
import { TooltipProvider } from "@/components/ui/tooltip";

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
});

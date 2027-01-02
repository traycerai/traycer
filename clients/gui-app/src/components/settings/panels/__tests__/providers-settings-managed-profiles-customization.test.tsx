import {
  firstStartLoginCall,
  firstAwaitLoginCall,
  firstRenameProfileCall,
  firstRecolorProfileCall,
  firstRemoveProfileCall,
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
import { PROVIDER_PROFILE_ACCENT_COLORS } from "@traycer/protocol/host/provider-schemas";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  type RenderResult,
} from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  ABANDONED_SAVE_MESSAGE,
  abandonedSaveError,
  saveTransportFailure,
} from "@/lib/environment/__tests__/settings-save-failure-fixtures";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";

describe("<ProvidersSettingsPanel />", () => {
  installProvidersPanelHooks();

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

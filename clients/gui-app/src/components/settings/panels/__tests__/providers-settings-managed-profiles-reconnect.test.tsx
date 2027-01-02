import {
  firstStartLoginCall,
  firstAwaitLoginCall,
  useLocalHostRequester,
  codexWithManaged,
  workProfileSignedInAs,
} from "./providers-settings-managed-profiles-support";
import {
  installProvidersPanelHooks,
  render,
  providerMocks,
  hostScopeMocks,
  providerState,
  profile,
  openProfilesTab,
  railProviderRow,
  openProviderLink,
} from "./providers-settings-panel-fixture";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { redactEmail } from "@traycer/protocol/utils/text/redact-email";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";
import { useSettingsHostScopeStore } from "@/stores/settings/settings-host-scope-store";

describe("<ProvidersSettingsPanel />", () => {
  installProvidersPanelHooks();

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
});

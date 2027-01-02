import {
  firstStartLoginCall,
  firstAwaitLoginCall,
  useLocalHostRequester,
  firstSubmitLoginCodeCall,
  codexWithManaged,
  workProfileSignedInAs,
  pendingAmbientAwaitResponse,
} from "./providers-settings-managed-profiles-support";
import {
  installProvidersPanelHooks,
  render,
  selectTab,
  providerMocks,
  hostScopeMocks,
  providerState,
  profile,
  codePasteReauthProviderState,
  uncoveredLocalSignInProviderState,
  signedInLocalSignInProviderState,
  openProfilesTab,
  openProviderLink,
} from "./providers-settings-panel-fixture";
import { buildEnvironmentClient } from "@/lib/environment/__tests__/environment-test-support";
import { HOST_UNSUPPORTED_MESSAGE } from "@/lib/host-error-toast";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
  type RenderResult,
} from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import {
  AMBIENT_AUTH_PENDING_REPOLL_CAP,
  AMBIENT_AUTH_PENDING_REPOLL_DELAY_MS,
} from "@/lib/providers/provider-ambient-auth";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { useSettingsEnvironmentPickStore } from "@/stores/settings/settings-environment-pick-store";

describe("<ProvidersSettingsPanel />", () => {
  installProvidersPanelHooks();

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
});

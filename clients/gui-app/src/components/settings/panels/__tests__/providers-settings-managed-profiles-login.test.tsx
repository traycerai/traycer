import {
  submitLoginCodeRequestMatches,
  firstStartLoginCall,
  firstAwaitLoginCall,
  firstSubmitLoginCodeCall,
} from "./providers-settings-managed-profiles-support";
import {
  installProvidersPanelHooks,
  render,
  providerMocks,
  hostScopeMocks,
  providerState,
  profile,
  codePasteReauthProviderState,
  openProfilesTab,
} from "./providers-settings-panel-fixture";
import { Activity } from "react";
import { hostScopeOptionFixture } from "@/components/settings/host-scope/host-scope-fixture";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ProvidersSettingsPanel } from "@/components/settings/panels/providers-settings-panel";
import { TooltipProvider } from "@/components/ui/tooltip";

describe("<ProvidersSettingsPanel />", () => {
  installProvidersPanelHooks();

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
});

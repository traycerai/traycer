import { useState } from "react";
import { toast } from "sonner";
import {
  installAuthValidationFetch,
  installMockLocalStorage,
} from "./test-browser-apis";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  HostControllerStatus,
  LocalHostSnapshot,
} from "@traycer-clients/shared/platform/runner-host";
import {
  TraycerApp,
  hostRpcRegistry,
  type HostRpcRegistry,
  type MessengerFactory,
} from "../index";
import { useCloudNotificationsStore } from "@/stores/notifications/cloud-notifications-store";
import { collabInviteRow } from "@/stores/notifications/__tests__/collab-invite-row-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useAppDialogStore } from "@/stores/dialogs/app-dialog-store";
import { useOnboardingStore } from "@/stores/onboarding/onboarding-store";
import { useOnboardingTourOpenStore } from "@/stores/onboarding/onboarding-tour-open-store";
import {
  clearModalApi,
  publishModalApi,
} from "@/lib/tab-navigation/__tests__/wide-app-window";
import { getHostBindingSnapshot, useHostClient } from "@/lib/host/runtime";
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useReactiveHostReadiness } from "@/hooks/host/use-reactive-host-readiness";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { queryClient } from "@/lib/query-client";
import { MOVE_INVITATION_TOAST_ID } from "@/lib/toast/onboarding-reminder-toast";
import { providersListQueryKey } from "@/lib/query-keys/providers-query-keys";
import { runnerQueryKeys } from "@/lib/query-keys/runner-mutation-keys";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import * as launchRouterModule from "@/components/host/launch-router";
import {
  FirstTaskChatGuide,
  FirstTaskLandingGuide,
} from "@/components/onboarding/first-task-guide";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { environmentStatusFixture } from "@/lib/environment/__tests__/environment-test-support";
import {
  profile,
  provider,
} from "@/components/settings/panels/permissions/__tests__/judge-test-support";
import { epicCanvasKey } from "@/lib/persist";
import {
  CARET_REST_DELAY_MS,
  CARET_RESTING_ATTRIBUTE,
} from "@/lib/dom/caret-rest";
import type { ListTasksResponse } from "@traycer/protocol/host/epic/unary-schemas";
import type {
  GuiHarnessId,
  GuiHarnessOption,
} from "@traycer/protocol/host/index";

// A leaf that always mounts inside the root error boundary. Armed, it crashes
// the runtime subtree so the root error screen is what the window shows.
const injectedCrash = vi.hoisted(() => ({ armed: false }));

vi.mock("@/providers/support-environment-bridge", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@/providers/support-environment-bridge")
    >();
  return {
    ...actual,
    SupportEnvironmentBridge: () => {
      if (injectedCrash.armed) throw new Error("injected runtime crash");
      return <actual.SupportEnvironmentBridge />;
    },
  };
});

function hostControllerStatus(updateReady: boolean): HostControllerStatus {
  return {
    localAttempt: null,
    download: null,
    mutation: null,
    installedVersion: "1.7.0",
    latestVersion: updateReady ? "1.8.0" : "1.7.0",
    stagedVersion: updateReady ? "1.8.0" : null,
    installedRuntimeVersion: "1.7.0",
    runningRuntimeVersion: "1.7.0",
    updateReady,
    activation: "activated",
    reachable: true,
    removedByUser: false,
    checkedAt: "2026-01-01T00:00:00.000Z",
    lastEnsureFailure: null,
    updateDeferral: null,
  };
}

function mockMatchMedia(): void {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }),
  });
}

function buildHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://traycer.ai?redirect_uri=traycer%3A%2F%2Fauth",
    authnBaseUrl: "http://localhost:5005",
    localHost: null,
    hosts: [],
    hasLocalHost: false,
    workspaceFolderPickerPaths: undefined,
    traycerCli: undefined,
  });
}

const localSnapshot: LocalHostSnapshot = {
  hostId: "desktop-pid-1",
  websocketUrl: "ws://127.0.0.1:4917/rpc",
  version: "2.0.0",
  pid: 4242,
  systemHostName: "hardiks-macbook",
  displayName: "hardiks-macbook",
  availability: "available",
};
const TRAYCER_APP_TEST_TIMEOUT_MS = 30_000;

const localHostOptions = {
  signInUrl: "https://traycer.ai?redirect_uri=traycer%3A%2F%2Fauth",
  authnBaseUrl: "http://localhost:5005",
  localHost: localSnapshot,
  hosts: [],
  workspaceFolderPickerPaths: undefined,
  hasLocalHost: undefined,
  traycerCli: undefined,
};

function buildHostWithLocalHost(): MockRunnerHost {
  return new MockRunnerHost(localHostOptions);
}

function resetEpicCanvasStore(): void {
  useEpicCanvasStore.persist.setOptions({ name: epicCanvasKey(null) });
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState());
}

function guiHarness(id: GuiHarnessId, label: string): GuiHarnessOption {
  return {
    id,
    label,
    enabled: true,
    available: true,
    error: null,
    modes: ["gui", "tui"],
    requiresApiKey: false,
    supportedPermissionModes: [
      "supervised",
      "auto_accept_edits",
      "full_access",
    ],
    nativeAutoJudge: false,
    availabilityPending: false,
  };
}

function hostStatusResponse() {
  return {
    ready: true,
    hostVersion: "2.0.0",
    protocolVersion: { major: 1, minor: 0 },
    busy: false,
    busySessionCount: 0,
    updateProgress: null,
    busyBreakdown: null,
    // `null` = this fixture's host did not report the durable attempt,
    // which is exactly what host.status@1.2-and-older peers send.
    updateOperation: null,
    updateTransaction: null,
    storeFormats: null,
    install: null,
    processMemory: null,
    crossHostMessaging: null,
    sessions: null,
    updatesExternallyManaged: null,
    previousExit: null,
    recordsHub: false,
  };
}

describe("<TraycerApp />", () => {
  let restoreFetch: () => void = () => undefined;

  beforeEach(() => {
    installMockLocalStorage();
    window.localStorage.clear();
    resetEpicCanvasStore();
    queryClient.clear();
    document.documentElement.className = "";
    mockMatchMedia();
    Object.defineProperty(window, "scrollTo", {
      writable: true,
      value: () => undefined,
    });
    window.history.replaceState({}, "", "/");
    useAppDialogStore.setState({ activeDialog: null });
    useAuthStore.getState().setSignedOut();
    useOnboardingStore.setState({ completedAt: 1 });
    restoreFetch = installAuthValidationFetch();
  });

  afterEach(() => {
    cleanup();
    resetEpicCanvasStore();
    queryClient.clear();
    useAuthStore.getState().setSignedOut();
    injectedCrash.armed = false;
    restoreFetch();
  });

  it("mounts against a MockRunnerHost and renders the signed-out auth landing surface without host binding", async () => {
    const host = buildHost();
    render(
      <TraycerApp
        runnerHost={host}
        registry={hostRpcRegistry}
        remoteFetcher={null}
      />,
    );

    expect(
      await screen.findByRole("button", { name: "Sign in" }),
    ).not.toBeNull();
    expect(
      await screen.findByRole("heading", {
        name: /welcome to traycer/i,
      }),
    ).not.toBeNull();
    // User menu (which now hosts the Switch host action) should not
    // appear while signed-out.
    expect(screen.queryByTestId("user-menu-trigger")).toBeNull();
  });

  it("rests the caret of a text box left untouched", async () => {
    render(
      <TraycerApp
        runnerHost={buildHost()}
        registry={hostRpcRegistry}
        remoteFetcher={null}
      />,
    );
    await screen.findByRole("button", { name: "Sign in" });
    const box = document.createElement("textarea");
    document.body.append(box);
    onTestFinished(() => box.remove());

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    box.focus();
    act(() => {
      vi.advanceTimersByTime(CARET_REST_DELAY_MS);
    });
    expect(document.documentElement.hasAttribute(CARET_RESTING_ATTRIBUTE)).toBe(
      true,
    );
  });

  it("starts the device flow and opens the verification page through openExternalLink on sign-in", async () => {
    const host = buildHost();
    render(
      <TraycerApp
        runnerHost={host}
        registry={hostRpcRegistry}
        remoteFetcher={null}
      />,
    );

    const signIn = await screen.findByRole("button", {
      name: "Sign in",
    });
    fireEvent.click(signIn);

    await waitFor(() => {
      expect(host.deviceFlow.startCalls).toBe(1);
    });
    // signIn() runs the device flow directly and opens the pre-filled
    // verification page from the `/device/authorize` response - not the
    // shell's redirect sign-in URL.
    await waitFor(() => {
      expect(host.openedExternalLinks).toHaveLength(1);
    });
    expect(host.openedExternalLinks[0]).toBe(
      "https://app.traycer.ai/device?user_code=ABCDE-FGHIJ",
    );
  });

  it(
    "does not expose Switch host in the user menu after the chip rewire",
    async () => {
      // Host switching now lives on the combined chip near the
      // composer; the user-menu Switch host entry was removed alongside
      // the host-status footer. The mobile-host-gate path still
      // owns the auto-open picker for zero/many cardinalities.
      const host = buildHostWithLocalHost();
      render(
        <TraycerApp
          runnerHost={host}
          registry={hostRpcRegistry}
          remoteFetcher={null}
        />,
      );

      const signInButton = await screen.findByRole("button", {
        name: "Sign in",
      });
      // Start the device-flow attempt, then drive its poll to the authorized
      // terminal so the app lands signed-in.
      fireEvent.click(signInButton);
      await waitFor(() => {
        expect(host.deviceFlow.lastSession).not.toBeNull();
      });
      act(() => {
        host.deviceFlow.emitResult({
          kind: "authorized",
          token: "test-token",
          refreshToken: "test-token-refresh",
        });
      });

      const menuTrigger = await screen.findByTestId(
        "user-menu-trigger",
        undefined,
        { timeout: TRAYCER_APP_TEST_TIMEOUT_MS },
      );
      fireEvent.click(menuTrigger);
      expect(screen.queryByTestId("user-menu-switch-host")).toBeNull();
    },
    TRAYCER_APP_TEST_TIMEOUT_MS,
  );

  it("renders a visible failure message and keeps Sign in enabled as the retry CTA on a failed device attempt", async () => {
    const host = buildHost();
    render(
      <TraycerApp
        runnerHost={host}
        registry={hostRpcRegistry}
        remoteFetcher={null}
      />,
    );

    const signIn = await screen.findByRole("button", {
      name: "Sign in",
    });
    fireEvent.click(signIn);
    await waitFor(() => {
      expect(host.deviceFlow.lastSession).not.toBeNull();
    });
    // A terminal device-flow error surfaces the generic sign-in-failed copy.
    host.deviceFlow.emitResult({ kind: "error" });

    const errorNode = await screen.findByRole("alert");
    expect(errorNode.textContent).toContain("Sign-in failed");

    // The button remains the retry CTA.
    const retry = await screen.findByRole("button", {
      name: "Sign in",
    });
    expect(retry).not.toBeNull();
    fireEvent.click(retry);

    // After a new signIn() the error is cleared and the active approval panel
    // takes over instead of showing a separate disabled "Signing in" button.
    await screen.findByRole("heading", { name: "Approve in your browser" });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Signing in" })).toBeNull();
  });

  it(
    "renders the /epics list with rows from a mocked epic.listTasks response when a messengerFactory is provided",
    async () => {
      const host = buildHostWithLocalHost();
      // Seed a persisted token so AuthService.start() rehydrates it through
      // the `/api/v2/user` fetch stub and flips auth-store to `signed-in`.
      host.tokenStoreEntries.set("traycer.token", {
        token: "dev-runner-token",
        refreshToken: "dev-runner-token-refresh",
        savedAt: "2024-01-01T00:00:00.000Z",
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });

      const listTasksResponse: ListTasksResponse = {
        tasks: [
          {
            epic: {
              light: {
                id: "smoke-epic-1",
                title: "Smoke Epic Alpha",
                initialUserPrompt: "smoke prompt",
                ticketCount: 0,
                specCount: 0,
                storyCount: 0,
                reviewCount: 0,
                status: "draft",
                createdAt: 0,
                updatedAt: 0,
                createdBy: "dev-runner",
                version: "1",
              },
              permission: null,
              repos: [],
              workspaces: [],
              roomInfo: null,
            },
          },
        ],
        hasMore: false,
      };

      const messengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
        new MockHostMessenger<HostRpcRegistry>({
          registry: args.registry,
          requestId: () => "smoke-req",
          handlers: {
            "epic.listTasks": () => listTasksResponse,
            "agent.gui.listHarnesses": () => ({ harnesses: [] }),
            "host.status": () => hostStatusResponse(),
          },
        });

      window.history.replaceState({}, "", "/epics");

      render(
        <TraycerApp
          runnerHost={host}
          registry={hostRpcRegistry}
          remoteFetcher={null}
          messengerFactory={messengerFactory}
        />,
      );

      expect(
        await screen.findByTestId("epics-list-rows", undefined, {
          timeout: TRAYCER_APP_TEST_TIMEOUT_MS,
        }),
      ).not.toBeNull();
      expect(
        await screen.findByText("Smoke Epic Alpha", undefined, {
          timeout: TRAYCER_APP_TEST_TIMEOUT_MS,
        }),
      ).not.toBeNull();
    },
    TRAYCER_APP_TEST_TIMEOUT_MS,
  );

  it(
    "prefetches GUI harness availability after host binding without fanning listModels",
    async () => {
      const host = buildHostWithLocalHost();
      host.tokenStoreEntries.set("traycer.token", {
        token: "dev-runner-token",
        refreshToken: "dev-runner-token-refresh",
        savedAt: "2024-01-01T00:00:00.000Z",
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });

      const messenger = new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "harness-prefetch-req",
        handlers: {
          "epic.listTasks": () => ({
            tasks: [],
            hasMore: false,
          }),
          "agent.gui.listHarnesses": () => ({
            harnesses: [
              guiHarness("codex", "Codex"),
              guiHarness("claude", "Claude Code"),
            ],
          }),
          "agent.gui.listModels": (params) => ({
            harnessId: params.harnessId,
            models: [],
          }),
          "host.status": () => hostStatusResponse(),
        },
      });
      const messengerFactory: MessengerFactory<HostRpcRegistry> = () =>
        messenger;

      window.history.replaceState({}, "", "/epics");

      render(
        <TraycerApp
          runnerHost={host}
          registry={hostRpcRegistry}
          remoteFetcher={null}
          messengerFactory={messengerFactory}
        />,
      );

      expect(await screen.findByTestId("epics-list-empty")).not.toBeNull();
      await waitFor(() => {
        expect(
          messenger.calls.some(
            (call) => call.method === "agent.gui.listHarnesses",
          ),
        ).toBe(true);
      });
      await act(async () => {
        await Promise.resolve();
      });
      expect(
        messenger.calls.filter(
          (call) => call.method === "agent.gui.listModels",
        ),
      ).toEqual([]);
    },
    TRAYCER_APP_TEST_TIMEOUT_MS,
  );

  it("clears auth-scoped Zustand stores when sign-out starts during the request-context gap", async () => {
    const host = buildHostWithLocalHost();
    host.tokenStoreEntries.set("traycer.token", {
      token: "dev-runner-token",
      refreshToken: "dev-runner-token-refresh",
      savedAt: "2024-01-01T00:00:00.000Z",
      user: {
        id: "user-1",
        email: "test@example.com",
        name: "Test User",
      },
    });

    const messengerFactory: MessengerFactory<HostRpcRegistry> = (args) =>
      new MockHostMessenger<HostRpcRegistry>({
        registry: args.registry,
        requestId: () => "signout-req",
        handlers: {
          "epic.listTasks": () => ({
            tasks: [],
            hasMore: false,
          }),
          "agent.gui.listHarnesses": () => ({ harnesses: [] }),
          "host.status": () => hostStatusResponse(),
        },
      });

    window.history.replaceState({}, "", "/epics");

    render(
      <TraycerApp
        runnerHost={host}
        registry={hostRpcRegistry}
        remoteFetcher={null}
        messengerFactory={messengerFactory}
      />,
    );

    expect(await screen.findByTestId("epics-list-empty")).not.toBeNull();
    // Bucketed on the canonical `user-1`, not on the address it signed in
    // with. This fixture is the only one in the suite whose seeded userId and
    // email DIFFER, so it is the only place an assertion can tell the two
    // apart - the per-bridge tests all seed `userId: email`, which is how the
    // email-keyed scoping survived unnoticed in the first place.
    await waitFor(() => {
      expect(useEpicCanvasStore.persist.getOptions().name).toBe(
        epicCanvasKey("user-1"),
      );
    });
    expect(useEpicCanvasStore.persist.getOptions().name).not.toBe(
      epicCanvasKey("test@example.com"),
    );

    act(() => {
      useEpicCanvasStore.getState().openEpicTab("stale-epic", "Stale Epic");
      useCloudNotificationsStore.getState().applySnapshot({
        version: 1,
        rows: [
          collabInviteRow({
            entryId: "stale-notification",
            epicId: "stale-epic",
            readAt: null,
          }),
        ],
        summary: { totalCount: 1, unreadCount: 1, attentionCount: 1 },
      });
    });

    expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(1);
    expect(
      Object.keys(useCloudNotificationsStore.getState().rows),
    ).toHaveLength(1);

    const binding = getHostBindingSnapshot();
    if (binding === null) {
      throw new Error("Expected host runtime binding to be mounted.");
    }

    await act(async () => {
      await binding.auth.signOut();
    });

    await waitFor(() => {
      expect(useAuthStore.getState().status).toBe("signed-out");
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(Object.keys(useCloudNotificationsStore.getState().rows)).toEqual(
        [],
      );
    });
    expect(useEpicCanvasStore.persist.getOptions().name).toBe(
      epicCanvasKey(null),
    );
  });

  it("keeps a status push sent while the root error screen is up for the primed reader after Return to Start Page", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const subscription: {
      listener: ((status: HostControllerStatus) => void) | null;
    } = { listener: null };
    const initial = hostControllerStatus(false);
    const management = {
      getHostControllerStatus: vi.fn(() => Promise.resolve(initial)),
      // The provisioning controller above the boundary reads this too.
      getRemovalState: vi.fn(() => Promise.resolve({ removedByUser: false })),
    };
    const host = Object.assign(buildHost(), {
      hostManagement: management,
      hostControllerStatus: {
        onChange: (listener: (status: HostControllerStatus) => void) => {
          subscription.listener = listener;
          return { dispose: () => (subscription.listener = null) };
        },
      },
    });
    const key = runnerQueryKeys.hostControllerStatus(management);
    injectedCrash.armed = true;
    render(
      <TraycerApp
        runnerHost={host}
        registry={hostRpcRegistry}
        remoteFetcher={null}
      />,
    );
    await screen.findByTestId("app-error-screen");
    // The priming read lives above the boundary: it is done before the push.
    await waitFor(() => expect(queryClient.getQueryData(key)).toEqual(initial));

    // One broadcast arrives while the runtime subtree is absent.
    const staged = hostControllerStatus(true);
    act(() => subscription.listener?.(staged));
    expect(queryClient.getQueryData(key)).toEqual(staged);

    injectedCrash.armed = false;
    fireEvent.click(
      screen.getByRole("button", { name: /return to start page/i }),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("app-error-screen")).toBeNull(),
    );
    expect(queryClient.getQueryData(key)).toEqual(staged);
    expect(management.getHostControllerStatus).toHaveBeenCalledTimes(1);
  });

  it(
    "shows the move invitation after late local host readiness while a task is open",
    async () => {
      const remoteId = "remote-host-b";
      const localId = localSnapshot.hostId;
      const host = new MockRunnerHost({
        ...localHostOptions,
        localHost: null,
        lastKnownLocalHostId: localId,
      });
      host.tokenStoreEntries.set("traycer.token", {
        token: "dev-runner-token",
        refreshToken: "dev-runner-token-refresh",
        savedAt: "2024-01-01T00:00:00.000Z",
        user: {
          id: "user-1",
          email: "test@example.com",
          name: "Test User",
        },
      });

      const messenger = new MockHostMessenger<HostRpcRegistry>({
        registry: hostRpcRegistry,
        requestId: () => "move-toast-req",
        handlers: {
          "host.status": () => hostStatusResponse(),
          "environment.status": () =>
            environmentStatusFixture({
              principal: null,
              planes: { records: "local", broker: "local", room: "local" },
            }),
          "providers.list": () => ({
            native: null,
            providers: [provider("codex", [profile("ambient", "ambient")])],
          }),
        },
      });
      const callsFor = (hostId: string) =>
        messenger.calls
          .filter((call) => call.authority.endpoint.hostId === hostId)
          .map((call) => call.method);
      const messengerFactory: MessengerFactory<HostRpcRegistry> = () =>
        messenger;

      const launchSpy = vi.spyOn(launchRouterModule, "LaunchRouter");
      launchSpy.mockImplementation(function TaskAndStart() {
        const [onStart, setOnStart] = useState(false);
        const followingClient = useHostClient();
        const following = useReactiveHostReadiness(followingClient);
        const status = useHostQuery<HostRpcRegistry, "host.status">({
          client: followingClient,
          method: "host.status",
          params: {},
          cacheKeyIdentity: undefined,
          options: { enabled: following.hostId === remoteId },
        });
        return (
          <main>
            <span data-testid="followed-host">
              {status.isSuccess ? following.hostId : ""}
            </span>
            <FirstTaskChatGuide
              enabled={!onStart}
              rootRef={{ current: null }}
              hostId={following.hostId}
              chatId="open-chat"
            />
            <FirstTaskLandingGuide
              enabled={onStart}
              rootRef={{ current: null }}
              workspaceFolders={null}
            />
            {onStart ? null : (
              <button type="button" onClick={() => setOnStart(true)}>
                Start
              </button>
            )}
          </main>
        );
      });
      onTestFinished(() => launchSpy.mockRestore());

      onTestFinished(resetNegotiatedManifests);
      clearModalApi();
      useOnboardingTourOpenStore.getState().setOpen(false);
      onTestFinished(clearModalApi);
      onTestFinished(() =>
        useOnboardingTourOpenStore.getState().setOpen(false),
      );
      render(
        <TraycerApp
          runnerHost={host}
          registry={hostRpcRegistry}
          remoteFetcher={() =>
            Promise.resolve({
              kind: "hosts",
              entries: [
                {
                  hostId: remoteId,
                  label: "Remote Host B",
                  kind: "remote",
                  websocketUrl: "wss://relay.test.invalid/remote-b",
                  version: "2.0.0",
                  transportDialability: "dialable",
                },
              ],
            })
          }
          messengerFactory={messengerFactory}
        />,
      );
      const start = await screen.findByRole("button", { name: "Start" });
      await waitFor(() =>
        expect(useAuthStore.getState().status).toBe("signed-in"),
      );
      const invitation = { name: "Move to Personal" };
      const invitationIsPublished = (): boolean =>
        toast
          .getToasts()
          .some(
            (card) =>
              typeof card.id === "string" &&
              card.id.startsWith(MOVE_INVITATION_TOAST_ID),
          );
      act(() => {
        mountTestSelectionAuthority({
          hosts: [
            {
              hostId: remoteId,
              kind: "remote",
              teamOwned: false,
              route: "relay",
            },
          ],
          accountId: "user-1",
          readyComputers: [remoteId],
          pool: "disabled",
        });
      });
      const followedHost = screen.getByTestId("followed-host");
      await waitFor(() => expect(followedHost.textContent).toBe(remoteId));
      expect(callsFor(remoteId)).toContain("host.status");
      expect(screen.queryByRole("button", invitation)).toBeNull();

      const updated = { ...localSnapshot, version: "2.0.1" };
      act(() => host.setLocalHost(updated));
      await waitFor(() => expect(callsFor(localId)).toContain("host.status"));
      expect(followedHost.textContent).toBe(remoteId);
      expect(callsFor(localId)).not.toContain("environment.status");
      expect(screen.queryByRole("button", invitation)).toBeNull();
      act(() =>
        recordNegotiatedHostManifest(localId, {
          "environment.status": { major: 1, minor: 1 },
        }),
      );
      await waitFor(() =>
        expect(
          queryClient.getQueryState(providersListQueryKey(localId))?.status,
        ).toBe("success"),
      );
      // The local host answered before the What's new claim resolved.
      expect(invitationIsPublished()).toBe(false);
      act(() => useOnboardingTourOpenStore.getState().setOpen(true));
      expect(invitationIsPublished()).toBe(false);
      act(() => useOnboardingTourOpenStore.getState().setOpen(false));
      expect(invitationIsPublished()).toBe(false);
      act(publishModalApi);
      const onTask = await screen.findByRole("button", invitation);
      expect(followedHost.textContent).toBe(remoteId);
      expect(callsFor(localId)).toEqual([
        "host.status",
        "environment.status",
        "providers.list",
      ]);
      expect(callsFor(remoteId)).not.toContain("environment.status");
      const id = onTask
        .closest("[data-action-toast-id]")
        ?.getAttribute("data-action-toast-id");
      act(() => host.setLocalHost(null));
      expect(toast.getToasts().some((card) => card.id === id)).toBe(true);
      expect(screen.getByRole("button", invitation)).toBe(onTask);
      act(() => host.setLocalHost(updated));
      expect(screen.getByRole("button", invitation)).toBe(onTask);
      fireEvent.click(start);
      expect(screen.getByRole("button", invitation)).toBe(onTask);

      act(() =>
        host.setLocalHost({
          ...localSnapshot,
          hostId: "unready-local-host",
          version: "2.0.2",
        }),
      );
      expect(toast.getToasts().some((card) => card.id === id)).toBe(false);
      await waitFor(() =>
        expect(screen.queryByRole("button", invitation)).toBeNull(),
      );
      expect(useOnboardingStore.getState().moveInvitationAnswered).toBe(false);
    },
    TRAYCER_APP_TEST_TIMEOUT_MS,
  );

  // "routes a custom remoteFetcher through the mounted host picker" is
  // deleted: its subject, the header `HostPicker` dialog (`host-picker`
  // testid, `requestOpen`-driven mount), no longer exists - the header
  // picker component was removed outright in this redesign phase.
});

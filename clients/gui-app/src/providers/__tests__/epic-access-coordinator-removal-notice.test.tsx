import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { TaskContextResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import {
  localEntry,
  personalRemoteEntry,
  personalSandboxEntry,
  poolEntry,
  remoteEntry,
  teamSandboxEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { MockRunnerHost } from "@traycer-clients/shared/host-client/mock/mock-runner-host";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import {
  HostStarting,
  mountDraftSession,
  typed,
} from "@/components/composer/drafts/__tests__/drafts-list-test-fixtures";
import { DraftsDialog } from "@/components/composer/drafts/drafts-dialog";
import { NotificationEmissionController } from "@/components/layout/bridges/notification-emission-controller";
import { NotificationRow } from "@/components/notifications/notification-row";
import { composerDocument } from "@/lib/drafts/__tests__/draft-listing-test-support";
import {
  bindComposerDraftHost,
  bindLandingAdoptionHost,
  releaseDraftMirrorSession,
  resetDraftMirrorCoordinatorForTests,
  unbindComposerDraftHost,
} from "@/lib/drafts/draft-mirror-coordinator";
import { readHostOwner } from "@/lib/host/host-owner";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { poolDraftListOptions } from "@/hooks/drafts/use-pool-drafts";
import { syncDraftOwnerFromAuth } from "@/lib/persist/draft-owner";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { AppLocalNotificationsPersistLifecycleBridge } from "@/providers/app-local-notifications-persist-lifecycle-bridge";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  composerDraftRememberSynced,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useDesktopDialogStore } from "@/stores/dialogs/desktop-dialog-store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import {
  __resetAppLocalNotificationsStoreForTests,
  emitChatStreamErrorNotification,
  useAppLocalNotificationsStore,
} from "@/stores/notifications/app-local-notifications-store";
import {
  appLocalFeedId,
  rowFromAppLocalEntry,
  type MergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { useTabsStore } from "@/stores/tabs/store";

const EPIC_ID = "epic-1";
const CHAT_ID = "chat-1";
const TASK_NAME = "Quarterly roadmap";
const LOST_MESSAGE = `You no longer have access to "${TASK_NAME}"`;
const BELL_BODY = "Ask someone with access to share it with you.";
const BELL_ENTRY_ID = `host.error:epic-access:${EPIC_ID}`;
const PLAIN_TOAST_OPTIONS = { id: `epic-access:${EPIC_ID}`, cancel: null };

const TEAM_OWNER: HostOwnerPrincipal = {
  kind: "team",
  id: "team-1",
  name: "Core Team",
};
const USER_OWNER: HostOwnerPrincipal = { kind: "user", id: "user-1" };

const teamComputerEntry: HostDirectoryEntry = {
  ...remoteEntry("host-team-computer", null),
  owner: TEAM_OWNER,
};

interface ToastActionOption {
  readonly label: string;
  readonly onClick: () => void;
}

interface ToastCallOptions {
  readonly id?: string;
  readonly cancel?: null;
  readonly description?: string;
  readonly action?: ToastActionOption;
}

const mocks = vi.hoisted(() => ({
  toastPlain: vi.fn(),
  toastInfo:
    vi.fn<(message: string, options: ToastCallOptions | undefined) => string>(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  navigate: vi.fn(() => Promise.resolve()),
  binding: { current: null as object | null },
  directoryById: new Map<string, HostDirectoryEntry>(),
  servingPeerHostId: "host-local" as string | null,
}));

vi.mock("sonner", () => ({
  toast: Object.assign(mocks.toastPlain, {
    info: mocks.toastInfo,
    success: mocks.toastSuccess,
    error: mocks.toastError,
    dismiss: vi.fn(),
  }),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
  useRouterState: () => null,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => mocks.binding.current,
}));

vi.mock("@/lib/host/serving-decision", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/serving-decision")>()),
  useServingPeerHostId: () => mocks.servingPeerHostId,
  useServedByCloud: () => mocks.servingPeerHostId === POOL_HOST_ID,
}));

vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: () => null,
}));

vi.mock("@/hooks/notifications/use-notification-activation", () => ({
  useNotificationActivation: () => ({ activate: vi.fn(), pendingFeedId: null }),
}));

vi.mock("@/stores/notifications/merged-notifications", async (importActual) => {
  const actual =
    await importActual<
      typeof import("@/stores/notifications/merged-notifications")
    >();
  return {
    ...actual,
    useNotificationReadActions: () => ({
      markAsRead: vi.fn(),
      markAllAsRead: vi.fn(),
      clearAll: vi.fn(),
    }),
  };
});

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-connection-registry")
    >()),
    readHostDirectoryEntry: (hostId: string) =>
      mocks.directoryById.get(hostId) ?? null,
    useHostDirectorySnapshot: () => ({
      entries: [...mocks.directoryById.values()],
      byId: mocks.directoryById,
    }),
  }),
);

function signIn(userId: string): void {
  useAuthStore
    .getState()
    .setSignedIn(
      { userId, userName: "Viewer", email: "viewer@example.com" },
      { userId, username: "viewer" },
      [],
    );
  syncDraftOwnerFromAuth();
  useAppLocalNotificationsStore.getState().activateIdentity(userId);
}

function registerStandardDirectory(): void {
  mocks.directoryById.clear();
  for (const entry of [
    localEntry,
    { ...personalRemoteEntry, owner: USER_OWNER },
    personalSandboxEntry,
    teamSandboxEntry,
    teamComputerEntry,
    poolEntry,
  ]) {
    mocks.directoryById.set(entry.hostId, entry);
  }
}

function installCloud(answer: () => Promise<TaskContextResult>) {
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "removal-notice-cloud",
      handlers: {
        "epic.getTaskContexts": async () => ({
          tasks: { [EPIC_ID]: await answer() },
        }),
      },
    }),
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === poolEntry.hostId ? poolEntry : null),
  });
  hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  mocks.binding.current = { hostClient };
}

function openTaskOnHost(
  hostId: string,
  epicId: string,
  name: string,
): OpenEpicStoreHandle {
  const tabId = `tab-${epicId}`;
  const handle = openStoreForTestAtHost(
    {
      epicId,
      userId: "user-1",
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    hostId,
  );
  handleHostIds.set(handle, hostId);
  act(() => {
    __getOpenEpicRegistryForTests().acquire(epicId, () => handle);
    useEpicCanvasStore.setState({
      tabsById: {
        [tabId]: { tabId, epicId, name },
      },
      canvasByTabId: { [tabId]: createEmptyCanvas() },
      openTabOrder: [tabId],
      activeTabId: tabId,
      mostRecentTabIdByEpicId: { [epicId]: tabId },
      artifactTreeByEpicId: { [epicId]: [] },
    });
    const ref = { kind: "epic" as const, id: tabId };
    useTabsStore.setState({
      version: 2,
      items: [{ kind: "tab", id: `tab:epic:${tabId}`, ref }],
      activeItemId: `tab:epic:${tabId}`,
      stripOrder: [ref],
      systemTabs: { history: null, settings: null },
    });
  });
  return handle;
}

function seedComposerDraft(options: {
  readonly epicId: string;
  readonly chatId: string;
  readonly text: string;
  readonly boundHostId: string | null;
  readonly ownerHostId: string | null;
  readonly epicTitle: string;
  readonly chatTitle: string;
}): string {
  const address = { epicId: options.epicId, chatId: options.chatId };
  if (options.boundHostId !== null) {
    bindComposerDraftHost(address, options.boundHostId);
  }
  useComposerDraftStore
    .getState()
    .setSnapshot(address, typed(options.text), null);
  useComposerDraftStore
    .getState()
    .setComposerDraftTitles(address, options.chatTitle, options.epicTitle);
  const key = `${options.epicId}:${options.chatId}`;
  const draft = useComposerDraftStore.getState().drafts[key];
  if (draft === undefined || draft.draftId === null) {
    throw new Error("expected seeded composer draft");
  }
  if (options.ownerHostId !== null) {
    composerDraftRememberSynced(draft.draftId, 1, draft.generation, {
      ownerHostId: options.ownerHostId,
      numberedBy: undefined,
    });
  }
  return draft.draftId;
}

/** The mirror the start page holds, which outlives any task's tabs. */
function startPageKeeps(hostId: string): void {
  bindLandingAdoptionHost(hostId);
  const entry = mocks.directoryById.get(hostId);
  if (entry === undefined || readHostOwner(hostId)?.kind !== "team") {
    mountDraftSession(hostId, []);
    return;
  }
  // A team computer's drafts need the pool to open a mirror. Opened while the
  // entry reads as the person's own, only the owner rule can refuse the row.
  mocks.directoryById.set(hostId, { ...entry, owner: USER_OWNER });
  mountDraftSession(hostId, []);
  mocks.directoryById.set(hostId, entry);
}

async function revokeTask(
  handle: OpenEpicStoreHandle,
  signal: Partial<OpenEpicState>,
): Promise<void> {
  act(() => {
    handle.store.setState(signal);
  });
  await waitFor(() => {
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });
}

function createRunnerHost(): MockRunnerHost {
  return new MockRunnerHost({
    signInUrl: "https://example.com",
    authnBaseUrl: "https://auth.example.com",
    localHost: null,
    hosts: [],
    workspaceFolderPickerPaths: undefined,
    hasLocalHost: undefined,
    traycerCli: undefined,
  });
}

function resetAll(): void {
  __getOpenEpicRegistryForTests().disposeAll();
  resetDraftMirrorCoordinatorForTests();
  useComposerDraftStore.setState({
    drafts: {},
    pendingSubmittedDraftDeletes: {},
  });
  useDesktopDialogStore.getState().close();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  __resetAppLocalNotificationsStoreForTests();
  useAuthStore.getState().setSignedOut();
  syncDraftOwnerFromAuth();
  window.localStorage.clear();
  mocks.binding.current = null;
  mocks.directoryById.clear();
  mocks.servingPeerHostId = localEntry.hostId;
  mocks.toastPlain.mockClear();
  mocks.toastInfo.mockClear();
  mocks.toastSuccess.mockClear();
  mocks.toastError.mockClear();
  mocks.navigate.mockClear();
}

describe("task-removal notice, draft toast action, and bell entry", () => {
  beforeEach(() => {
    resetAll();
    registerStandardDirectory();
    signIn("user-1");
  });

  afterEach(() => {
    cleanup();
    resetAll();
  });

  async function denyChat(chatId: string): Promise<void> {
    act(() => {
      emitChatStreamErrorNotification({
        hostId: localEntry.hostId,
        epicId: EPIC_ID,
        chatId,
        details: {
          code: "EPIC_ACCESS_DENIED",
          reason: "Task context is unavailable or not authorized",
          incompatibleMethods: null,
          upgradeGuidance: null,
        },
      });
    });
    // Give the emission controller its own drain before the next signal.
    await act(async () => {
      await Promise.resolve();
    });
  }

  it.each(["chat first", "task first"])(
    "only the task announces lost access when the host closes the %s",
    async (order) => {
      const queryClient = new QueryClient();
      const runnerHost = createRunnerHost();
      const showSpy = vi.spyOn(runnerHost.notifications, "show");
      const handle = openTaskOnHost(localEntry.hostId, EPIC_ID, TASK_NAME);

      render(
        <QueryClientProvider client={queryClient}>
          <RunnerHostProvider runnerHost={runnerHost}>
            <AppLocalNotificationsPersistLifecycleBridge>
              <NotificationEmissionController />
              <EpicAccessCoordinator />
            </AppLocalNotificationsPersistLifecycleBridge>
          </RunnerHostProvider>
        </QueryClientProvider>,
      );

      act(() => {
        handle.store.setState({
          snapshotLoaded: true,
          permissionRole: "editor",
        });
      });
      if (order === "chat first") {
        await denyChat(CHAT_ID);
        expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([]);
      }
      await revokeTask(handle, { permissionRole: null, accessLost: true });
      await denyChat("second-chat");

      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
        LOST_MESSAGE,
        PLAIN_TOAST_OPTIONS,
      );

      expect(mocks.toastPlain).not.toHaveBeenCalled();
      expect(showSpy).not.toHaveBeenCalled();

      // The bell holds the single task-named entry.
      const bellEntry =
        useAppLocalNotificationsStore.getState().byId[BELL_ENTRY_ID];
      expect(bellEntry).toMatchObject({
        message: LOST_MESSAGE,
        detail: BELL_BODY,
        payload: null,
        readAt: null,
      });

      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([
        BELL_ENTRY_ID,
      ]);
    },
  );

  it.each([
    ["refused", LOST_MESSAGE, [BELL_ENTRY_ID]],
    ["deleted", `Task "${TASK_NAME}" was deleted`, []],
  ] as const)(
    "closes every tab of the task and says so once when the opening of its chat names the end first: %s",
    async (end, message, bell) => {
      const handle = openTaskOnHost(localEntry.hostId, EPIC_ID, TASK_NAME);
      render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicAccessCoordinator />
        </QueryClientProvider>,
      );

      // Opened while the chat's host still asked for the reason.
      act(() => {
        useEpicCanvasStore
          .getState()
          .openEpicTabWithId("second-tab", EPIC_ID, TASK_NAME);
      });
      expect(useEpicCanvasStore.getState().openTabOrder).toHaveLength(2);

      await revokeTask(handle, { aheadTakenBack: end });
      // The task and its other chat hear of it too.
      act(() => {
        handle.store.setState({ accessLost: true });
      });
      if (end === "refused") await denyChat("second-chat");

      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
        message,
        PLAIN_TOAST_OPTIONS,
      );
      expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual(bell);
    },
  );

  it("gives a later open its own verdict, including a refused link without a loaded task", async () => {
    const first = openTaskOnHost(localEntry.hostId, EPIC_ID, TASK_NAME);
    first.store.setState({ snapshotLoaded: true, permissionRole: "editor" });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicAccessCoordinator />
      </QueryClientProvider>,
    );
    await denyChat(CHAT_ID);
    await revokeTask(first, { accessLost: true, permissionRole: null });
    expect(mocks.toastInfo).toHaveBeenCalledTimes(1);

    const reopened = openTaskOnHost(localEntry.hostId, EPIC_ID, "New title");
    await denyChat("link");
    const linkId = `stream.transport.error:${localEntry.hostId}:link:EPIC_ACCESS_DENIED`;
    expect(useAppLocalNotificationsStore.getState().byId[linkId]).toMatchObject(
      {
        message: "You don't have access to this task.",
        detail: BELL_BODY,
      },
    );

    act(() => {
      reopened.store.setState({
        snapshotLoaded: true,
        permissionRole: "editor",
      });
    });
    await denyChat("after-readmission");
    await revokeTask(reopened, { accessLost: true, permissionRole: null });
    expect(mocks.toastInfo).toHaveBeenCalledTimes(2);
    expect(mocks.toastInfo).toHaveBeenLastCalledWith(
      'You no longer have access to "New title"',
      PLAIN_TOAST_OPTIONS,
    );
    expect(useAppLocalNotificationsStore.getState().orderedIds).toEqual([
      BELL_ENTRY_ID,
    ]);
  });

  it.each([
    ["local computer", localEntry.hostId],
    ["remote personal computer", personalRemoteEntry.hostId],
  ])(
    "adds 'Your unsent draft is in Drafts.' and 'Open Drafts' when the start page keeps the draft's %s",
    async (_label, hostId) => {
      startPageKeeps(hostId);
      seedComposerDraft({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        text: "Unsent analysis notes",
        boundHostId: hostId,
        ownerHostId: hostId,
        epicTitle: TASK_NAME,
        chatTitle: "Bot 01",
      });
      const handle = openTaskOnHost(hostId, EPIC_ID, TASK_NAME);

      render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicAccessCoordinator />
        </QueryClientProvider>,
      );

      await revokeTask(handle, { accessLost: true });

      expect(mocks.toastInfo).toHaveBeenCalledTimes(1);
      const [title, options] = mocks.toastInfo.mock.calls[0] ?? [];
      expect(title).toBe(LOST_MESSAGE);
      expect(options).toMatchObject({
        id: `epic-access:${EPIC_ID}`,
        cancel: null,
        description: "Your unsent draft is in Drafts.",
        action: {
          label: "Open Drafts",
        },
      });

      // Clicking "Open Drafts" opens the exact same Drafts dialog as account menu > Drafts.
      act(() => {
        options?.action?.onClick();
      });
      expect(useDesktopDialogStore.getState().activeDialog).toBe("drafts");
      expect(useDesktopDialogStore.getState().draftsEntryPoint).toBe("menu");
      unbindComposerDraftHost({ epicId: EPIC_ID, chatId: CHAT_ID }, hostId);
    },
  );

  it.each([
    [
      "is on a computer whose mirror only the task holds",
      personalRemoteEntry.hostId,
      personalRemoteEntry.hostId,
    ],
    ["no computer has accepted yet", localEntry.hostId, null],
  ])(
    "leaves the draft line out, and Drafts does not list the draft, when it %s",
    async (_label, boundHostId, ownerHostId) => {
      startPageKeeps(localEntry.hostId);
      if (ownerHostId !== null) mountDraftSession(ownerHostId, []);
      seedComposerDraft({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        text: "Unsent analysis notes",
        boundHostId,
        ownerHostId,
        epicTitle: TASK_NAME,
        chatTitle: "Bot 01",
      });
      const handle = openTaskOnHost(boundHostId, EPIC_ID, TASK_NAME);
      const queryClient = new QueryClient();
      const view = render(
        <QueryClientProvider client={queryClient}>
          <EpicAccessCoordinator />
        </QueryClientProvider>,
      );

      await revokeTask(handle, { accessLost: true });
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
        LOST_MESSAGE,
        PLAIN_TOAST_OPTIONS,
      );

      // The task's tabs are gone, and with them the mirror they held.
      unbindComposerDraftHost(
        { epicId: EPIC_ID, chatId: CHAT_ID },
        boundHostId,
      );
      if (ownerHostId !== null) releaseDraftMirrorSession(ownerHostId);
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <HostStarting starting={false}>
            <DraftsDialog
              entryPoint="menu"
              hostId={localEntry.hostId}
              activeEpicId={null}
              onClose={() => undefined}
            />
          </HostStarting>
        </QueryClientProvider>,
      );
      expect(screen.queryByRole("option")).toBeNull();
    },
  );

  it("shows the Open Drafts line when an offline personal computer's chat draft is listed in the pool drafts cache", async () => {
    const queryClient = new QueryClient();
    const poolDoc = {
      ...composerDocument("pool-draft-1", 1, {
        epicId: EPIC_ID,
        chatId: CHAT_ID,
      }),
      ownerHostId: personalRemoteEntry.hostId,
    };
    queryClient.setQueryData(poolDraftListOptions("user-1", null).queryKey, {
      drafts: [poolDoc],
      tombstones: [],
      snapshotSeq: 1,
      scopeId: null,
    });
    const handle = openTaskOnHost(POOL_HOST_ID, EPIC_ID, TASK_NAME);

    render(
      <QueryClientProvider client={queryClient}>
        <EpicAccessCoordinator />
      </QueryClientProvider>,
    );

    await revokeTask(handle, { accessLost: true });

    expect(mocks.toastInfo).toHaveBeenCalledTimes(1);
    expect(mocks.toastInfo.mock.calls[0]?.[1]).toMatchObject({
      description: "Your unsent draft is in Drafts.",
      action: { label: "Open Drafts" },
    });
  });

  it.each([
    ["personal sandbox", personalSandboxEntry.hostId],
    ["team sandbox", teamSandboxEntry.hostId],
    ["unknown host missing from directory", "host-unknown"],
  ])(
    "never shows the draft line for an unsent chat draft on a %s",
    async (_label, hostId) => {
      startPageKeeps(hostId);
      seedComposerDraft({
        epicId: EPIC_ID,
        chatId: CHAT_ID,
        text: "Sandbox draft deleted on removal",
        boundHostId: hostId,
        ownerHostId: hostId,
        epicTitle: TASK_NAME,
        chatTitle: "Sandbox Bot",
      });
      const handle = openTaskOnHost(hostId, EPIC_ID, TASK_NAME);

      render(
        <QueryClientProvider client={new QueryClient()}>
          <EpicAccessCoordinator />
        </QueryClientProvider>,
      );

      await revokeTask(handle, { accessLost: true });

      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
        LOST_MESSAGE,
        PLAIN_TOAST_OPTIONS,
      );
      unbindComposerDraftHost({ epicId: EPIC_ID, chatId: CHAT_ID }, hostId);
    },
  );

  it("ignores blank drafts, submitted drafts awaiting delete, and drafts of other tasks", async () => {
    startPageKeeps(localEntry.hostId);
    seedComposerDraft({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      text: "   ",
      boundHostId: localEntry.hostId,
      ownerHostId: localEntry.hostId,
      epicTitle: TASK_NAME,
      chatTitle: "Bot 01",
    });
    const submittedId = seedComposerDraft({
      epicId: EPIC_ID,
      chatId: "chat-submitted",
      text: "Already sent",
      boundHostId: localEntry.hostId,
      ownerHostId: localEntry.hostId,
      epicTitle: TASK_NAME,
      chatTitle: "Bot 02",
    });
    useComposerDraftStore.setState((state) => ({
      pendingSubmittedDraftDeletes: {
        ...state.pendingSubmittedDraftDeletes,
        [submittedId]: { hostId: localEntry.hostId, retract: false },
      },
    }));
    seedComposerDraft({
      epicId: "epic-other",
      chatId: "chat-other",
      text: "Other task draft",
      boundHostId: localEntry.hostId,
      ownerHostId: localEntry.hostId,
      epicTitle: "Other task",
      chatTitle: "Other Bot",
    });

    const handle = openTaskOnHost(localEntry.hostId, EPIC_ID, TASK_NAME);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicAccessCoordinator />
      </QueryClientProvider>,
    );

    await revokeTask(handle, { accessLost: true });

    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      LOST_MESSAGE,
      PLAIN_TOAST_OPTIONS,
    );
  });

  it("checks local vs team-computer drafts accurately when a team computer closes a task the cloud denies", async () => {
    installCloud(() =>
      Promise.resolve({ status: "unknown", reason: "denied" }),
    );

    // 1. Draft on the team computer only -> no draft line.
    startPageKeeps(teamComputerEntry.hostId);
    seedComposerDraft({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      text: "Team host draft",
      boundHostId: teamComputerEntry.hostId,
      ownerHostId: teamComputerEntry.hostId,
      epicTitle: TASK_NAME,
      chatTitle: "Team Bot",
    });
    const firstHandle = openTaskOnHost(
      teamComputerEntry.hostId,
      EPIC_ID,
      TASK_NAME,
    );
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicAccessCoordinator />
      </QueryClientProvider>,
    );

    await revokeTask(firstHandle, { accessLost: true });
    await waitFor(() => {
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
        LOST_MESSAGE,
        PLAIN_TOAST_OPTIONS,
      );
    });
    unbindComposerDraftHost(
      { epicId: EPIC_ID, chatId: CHAT_ID },
      teamComputerEntry.hostId,
    );

    // 2. Another chat of the task holds an unsent draft on the person's own computer -> shows Open Drafts.
    mocks.toastInfo.mockClear();
    startPageKeeps(localEntry.hostId);
    seedComposerDraft({
      epicId: EPIC_ID,
      chatId: "chat-own",
      text: "Own Mac draft",
      boundHostId: null,
      ownerHostId: localEntry.hostId,
      epicTitle: TASK_NAME,
      chatTitle: "Local Bot",
    });
    const secondHandle = openTaskOnHost(
      teamComputerEntry.hostId,
      EPIC_ID,
      TASK_NAME,
    );
    await revokeTask(secondHandle, { accessLost: true });
    await waitFor(() => {
      expect(mocks.toastInfo).toHaveBeenCalledTimes(1);
    });
    expect(mocks.toastInfo.mock.calls[0]?.[1]).toMatchObject({
      description: "Your unsent draft is in Drafts.",
      action: { label: "Open Drafts" },
    });
    view.unmount();
  });

  it("clicking the bell entry body or pressing Enter marks it read without navigating", async () => {
    const handle = openTaskOnHost(localEntry.hostId, EPIC_ID, TASK_NAME);
    const onActivate = vi.fn<(row: MergedNotificationRow) => void>();
    const onAcknowledge = (target: MergedNotificationRow): void => {
      useAppLocalNotificationsStore
        .getState()
        .markAsRead(target.sourceId, Date.now());
    };

    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicAccessCoordinator />
        <ul>
          <NotificationRow
            feedId={appLocalFeedId(BELL_ENTRY_ID)}
            highlightRelocation={false}
            onActivate={onActivate}
            onAcknowledge={onAcknowledge}
            virtual={undefined}
          />
        </ul>
      </QueryClientProvider>,
    );

    await revokeTask(handle, { accessLost: true });

    const row = await screen.findByTestId("notification-entry");
    expect(within(row).getByTestId("notification-title").textContent).toBe(
      LOST_MESSAGE,
    );
    expect(within(row).getByTestId("notification-body").textContent).toBe(
      BELL_BODY,
    );
    expect(within(row).getByTestId("notification-unread-rail")).not.toBeNull();
    expect(within(row).getByTestId("notification-acknowledge")).not.toBeNull();

    // Clicking the row body (not the trailing checkmark) marks it read and never navigates.
    mocks.navigate.mockClear();
    fireEvent.click(within(row).getByTestId("notification-title"));

    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId[BELL_ENTRY_ID]?.readAt,
      ).toBeTypeOf("number");
    });
    expect(onActivate).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(within(row).queryByTestId("notification-unread-rail")).toBeNull();
    expect(within(row).queryByTestId("notification-acknowledge")).toBeNull();

    // Re-revoking and pressing Enter on the focused row also marks it read without navigating.
    const secondHandle = openTaskOnHost(localEntry.hostId, EPIC_ID, TASK_NAME);
    await revokeTask(secondHandle, { accessLost: true });
    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId[BELL_ENTRY_ID]?.readAt,
      ).toBeNull();
    });
    fireEvent.keyDown(row, { key: "Enter" });
    await waitFor(() => {
      expect(
        useAppLocalNotificationsStore.getState().byId[BELL_ENTRY_ID]?.readAt,
      ).toBeTypeOf("number");
    });
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("leaves another entry that leads nowhere unread when its text is pressed", async () => {
    const id = "host.error:other";
    useAppLocalNotificationsStore.getState().upsert({
      id,
      updatedAt: 1,
      readAt: null,
      originHostId: null,
      kind: "host.error",
      sourceRef: "other",
      payload: null,
      message: "The host stopped",
      detail: "Restart it",
    });
    const onAcknowledge = vi.fn<(row: MergedNotificationRow) => void>();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ul>
          <NotificationRow
            feedId={appLocalFeedId(id)}
            highlightRelocation={false}
            onActivate={vi.fn()}
            onAcknowledge={onAcknowledge}
            virtual={undefined}
          />
        </ul>
      </QueryClientProvider>,
    );

    const row = await screen.findByTestId("notification-entry");
    fireEvent.click(within(row).getByTestId("notification-title"));
    fireEvent.keyDown(row, { key: "Enter" });
    expect(onAcknowledge).not.toHaveBeenCalled();
  });

  it("after removal, Copy in Drafts copies the kept draft text cleanly and Open keeps the draft intact", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });

    startPageKeeps(localEntry.hostId);
    const draftId = seedComposerDraft({
      epicId: EPIC_ID,
      chatId: CHAT_ID,
      text: "Unsent analysis notes",
      boundHostId: localEntry.hostId,
      ownerHostId: localEntry.hostId,
      epicTitle: TASK_NAME,
      chatTitle: "Bot 01",
    });

    const queryClient = new QueryClient();
    const handle = openTaskOnHost(localEntry.hostId, EPIC_ID, TASK_NAME);
    const onCloseDialog = vi.fn();

    const view = render(
      <QueryClientProvider client={queryClient}>
        <EpicAccessCoordinator />
      </QueryClientProvider>,
    );

    await revokeTask(handle, { accessLost: true });
    unbindComposerDraftHost(
      { epicId: EPIC_ID, chatId: CHAT_ID },
      localEntry.hostId,
    );

    // Trigger the toast's "Open Drafts" action and mount the Drafts dialog it opens.
    const action = mocks.toastInfo.mock.calls[0]?.[1]?.action;
    expect(action?.label).toBe("Open Drafts");
    act(() => {
      action?.onClick();
    });
    expect(useDesktopDialogStore.getState().activeDialog).toBe("drafts");

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <EpicAccessCoordinator />
        <HostStarting starting={false}>
          <DraftsDialog
            entryPoint="menu"
            hostId={localEntry.hostId}
            activeEpicId={null}
            onClose={onCloseDialog}
          />
        </HostStarting>
      </QueryClientProvider>,
    );

    const draftOption = await screen.findByRole("option");
    expect(draftOption.dataset.draftRowId).toBe(draftId);
    expect(draftOption.textContent).toContain("Unsent analysis notes");
    expect(draftOption.textContent).toContain(`${TASK_NAME} · Bot 01`);

    // 1. Copy on the row works locally with zero task RPCs.
    fireEvent.click(
      within(draftOption).getByRole("button", { name: "Copy draft" }),
    );
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        "Unsent analysis notes",
      );
    });
    expect(mocks.toastSuccess).toHaveBeenCalledWith("Copied");

    // 2. Clicking the row when the owner computer is online closes Drafts, attempts to open the task tab, and keeps the draft intact in the store.
    fireEvent.click(draftOption);
    expect(onCloseDialog).toHaveBeenCalledTimes(1);
    expect(
      useComposerDraftStore.getState().drafts[`${EPIC_ID}:${CHAT_ID}`]?.draftId,
    ).toBe(draftId);

    releaseDraftMirrorSession(localEntry.hostId);
    expect(
      rowFromAppLocalEntry(
        useAppLocalNotificationsStore.getState().byId[BELL_ENTRY_ID],
      ),
    ).toMatchObject({
      title: LOST_MESSAGE,
      body: BELL_BODY,
    });
  });
});

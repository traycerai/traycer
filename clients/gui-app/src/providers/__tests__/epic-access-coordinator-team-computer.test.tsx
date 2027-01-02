/**
 * What the person reads when a computer closes an open task on them. A team
 * computer refuses every task its team cannot open, also one the person can
 * open themselves, so the notice there depends on what Traycer cloud says.
 *
 * Real: the coordinator, the session registry, the host directory and the host
 * client's routing and queueing. Faked: the cloud's answer, the router and `sonner`.
 */
import {
  installTabSyncCoordinator,
  __resetTabSyncCoordinatorForTesting,
} from "@/lib/tab-sync/tab-sync-coordinator";
import {
  activateTabIntent,
  existingEpicTabIntent,
  __resetTabNavigationControllerForTesting,
} from "@/lib/tab-navigation";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import {
  __setAgentActivityPlaneAnsweringForTests,
  __resetAgentActivityStoreForTests,
} from "@/stores/agent-activity-store";
import {
  markEpicCreatedThisSession,
  unmarkEpicCreatedThisSession,
} from "@/lib/epics/session-created-epics";
import { setEpicSurfaceVisibility } from "@/lib/browser-view/tiles/surface-host-opened-tab";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { PARK_HIDDEN_EPIC_AFTER_MS } from "@/stores/replica-memory/retention-profile";
import {
  isEpicParked,
  __resetEpicParkingForTests,
} from "@/lib/epics/epic-parking";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  installTestLaneEpicSessions,
  openTestEpicTab,
  serveTestLaneEpicTask,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import type { LaneSessionDriver } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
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
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { createAuthenticatedUserFixture } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { taskLight } from "@/lib/view-replica/__tests__/replica-fixtures";
import { directory } from "@traycer/protocol/environment/__tests__/multi-environment-fixtures";
import { directoryPageSchema } from "@traycer/protocol/environment/directory";
import { observeTaskLoss } from "../scoped-task-recovery";
import {
  readComposerDraftSnapshot,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import {
  beginTaskCheck,
  bindTaskHome,
  confirmTaskLoss,
  taskTurnBlocked,
  useScopedTaskLoss,
} from "@/stores/epics/scoped-task-loss";
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { TaskContextResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  localEntry,
  poolEntry,
  remoteEntry,
} from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import type { HostRpcRegistry } from "@/lib/host";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  laneStatusSnapshot,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTabsStore } from "@/stores/tabs/store";

const PERSONAL = "host-personal";
const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const COMPUTER_ID = "host-a";

const LOST = 'You no longer have access to "Synthetic task"';
const TOAST_OPTIONS = { id: `epic-access:${EPIC_ID}`, cancel: null };
const TEAM: HostOwnerPrincipal = { kind: "team", id: "team-1", name: "Team" };
const VIEWER = { kind: "user", id: "user-1" } as const;

const FOUND: TaskContextResult = { status: "found", task: { epic: null } };

const mocks = vi.hoisted(() => ({
  toastInfo: vi.fn(),
  navigate: vi.fn(() => Promise.resolve()),
  binding: { current: null as object | null },
  personal: { current: null as object | null },
  computer: { current: null as object | null },
}));

vi.mock("sonner", () => ({ toast: { info: mocks.toastInfo } }));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => mocks.navigate,
  useRouterState: () => null,
}));

vi.mock("@/lib/host/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host/runtime")>()),
  getHostBindingSnapshot: () => mocks.binding.current,
}));

vi.mock(
  "@traycer-clients/shared/host-client/host-connection-registry",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-client/host-connection-registry")
    >()),
    readHostDirectoryEntry: (id: string) =>
      id === PERSONAL ? mocks.personal.current : mocks.computer.current,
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
}

function installCloud(
  answer: () => Promise<TaskContextResult>,
  refuseFirstList: boolean,
  homeEnvironmentId: string | null,
) {
  const asked = vi.fn();
  let refuseList = refuseFirstList;
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "team-computer",
      handlers: {
        "epic.listTaskHosts": () => {
          if (refuseList) {
            refuseList = false;
            throw new HostRpcError({
              code: "FORBIDDEN",
              message: "No longer available",
              requestId: "test",
              method: "epic.listTaskHosts",
              fatalDetails: null,
            });
          }
          return Promise.resolve({
            hosts: [
              {
                hostId: PERSONAL,
                label: null,
                principal: VIEWER,
                reach: "same_principal" as const,
                sandboxEnd: null,
              },
            ],
          });
        },
        "epic.getTaskContexts": async ({ taskIds }) => {
          asked(taskIds);
          const task = await answer();
          return {
            tasks: { [EPIC_ID]: task },
            ...(homeEnvironmentId &&
              task.status === "found" && {
                homeByTaskId: {
                  [EPIC_ID]: {
                    taskId: EPIC_ID,
                    homeRevision: "3",
                    homeEnvironmentId,
                  },
                },
              }),
          };
        },
      },
    }),
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === poolEntry.hostId ? poolEntry : null),
  });
  hostClient.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "test",
      userOverrides: {
        user: {
          ...createAuthenticatedUserFixture(undefined).user,
          id: VIEWER.id,
        },
      },
    }),
  );
  mocks.binding.current = { hostClient };
  return asked;
}

function attachTaskSession(): OpenEpicStoreHandle {
  const handle = openStoreForTestAtHost(
    {
      epicId: EPIC_ID,
      userId: "user-1",
      factories: silentLaneFactories(),
      writeCommand: null,
    },
    COMPUTER_ID,
  );
  handleHostIds.set(handle, COMPUTER_ID);
  __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => handle);
  return handle;
}

function openTask(owner: HostOwnerPrincipal): OpenEpicStoreHandle {
  mocks.computer.current = { ...localEntry, hostId: COMPUTER_ID, owner };
  const handle = attachTaskSession();
  act(() => {
    useEpicCanvasStore.setState({
      tabsById: {
        [TAB_ID]: { tabId: TAB_ID, epicId: EPIC_ID, name: "Synthetic task" },
      },
      canvasByTabId: { [TAB_ID]: createEmptyCanvas() },
      openTabOrder: [TAB_ID],
      activeTabId: TAB_ID,
      mostRecentTabIdByEpicId: { [EPIC_ID]: TAB_ID },
      artifactTreeByEpicId: { [EPIC_ID]: [] },
    });
    const ref = { kind: "epic" as const, id: TAB_ID };
    useTabsStore.setState({
      version: 2,
      items: [{ kind: "tab", id: `tab:epic:${TAB_ID}`, ref }],
      activeItemId: `tab:epic:${TAB_ID}`,
      stripOrder: [ref],
      systemTabs: { history: null, settings: null },
    });
  });
  return handle;
}

async function closes(
  handle: OpenEpicStoreHandle,
  signal: Partial<OpenEpicState>,
): Promise<void> {
  act(() => handle.store.setState(signal));
  await waitFor(() =>
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
  );
}

async function computerRefuses(owner: HostOwnerPrincipal): Promise<void> {
  const handle = openTask(owner);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicAccessCoordinator />
    </QueryClientProvider>,
  );
  await closes(handle, { accessLost: true });
}

/** Lets everything that waits for `answer` run, without real time passing. */
async function deliver(
  answer: PromiseWithResolvers<TaskContextResult>,
  result: TaskContextResult,
): Promise<void> {
  vi.useFakeTimers();
  await act(async () => {
    answer.resolve(result);
    await vi.advanceTimersByTimeAsync(0);
  });
  vi.useRealTimers();
}

function reset(): void {
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  useAuthStore.getState().setSignedOut();
  mocks.binding.current = null;
  mocks.computer.current = null;
  mocks.toastInfo.mockClear();
}

describe("the notice when a computer closes a task", () => {
  beforeEach(() => {
    reset();
    signIn("user-1");
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    reset();
  });

  async function coldOpen(
    source: "restored tab" | "History",
    state:
      | "ready"
      | "away"
      | "missing"
      | "forbidden"
      | "departed"
      | "admitted"
      | "unknown"
      | "unverified",
    answer: () => Promise<TaskContextResult>,
  ) {
    const previous = getEpicRuntimeWorkerFactoryOverride();
    onTestFinished(() => {
      __setEpicRuntimeWorkerFactoryForTests(previous);
      __resetEpicParkingForTests();
      mocks.personal.current = null;
    });
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    const sessions: LaneSessionDriver[] = [];
    const calls: string[] = [];
    const base = defaultTestEpicSessionEnvironment();
    installTestEpicSessionEnvironment({
      ...base,
      openTransport: (id) => {
        calls.push(id);
        return base.openTransport(id);
      },
    });
    installTestLaneEpicSessions(sessions);
    mocks.computer.current = {
      ...localEntry,
      hostId: COMPUTER_ID,
      owner: TEAM,
    };
    mocks.personal.current =
      state === "missing"
        ? null
        : {
            ...remoteEntry(PERSONAL, null),
            owner: state === "unverified" ? null : VIEWER,
          };
    const authority = mountTestSelectionAuthority({
      accountId: VIEWER.id,
      localHostId: COMPUTER_ID,
      hosts: [
        {
          hostId: COMPUTER_ID,
          kind: "local",
          teamOwned: true,
          route: "relay",
        },
        {
          hostId: PERSONAL,
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      readyComputers:
        state === "away" || state === "missing"
          ? [COMPUTER_ID]
          : [COMPUTER_ID, PERSONAL],
      pool: "ready",
    });
    const asked = installCloud(answer, state === "forbidden", null);
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    onTestFinished(() => {
      __resetTabSyncCoordinatorForTesting();
      __resetTabNavigationControllerForTesting();
    });
    await Promise.resolve();
    await Promise.resolve();
    if (source === "History")
      openEpicFromList(mocks.navigate, EPIC_ID, "/epics", {
        title: "Synthetic task",
        source: "direct_ui",
      });
    const tabId =
      source === "History"
        ? useEpicCanvasStore.getState().openTabOrder[0]
        : TAB_ID;
    expect(tabId).toBeDefined();
    openTestEpicTab(tabId, EPIC_ID, "Synthetic task");
    const detach = getEpicSessionController().attachSurface(EPIC_ID, tabId);
    onTestFinished(() => detach());
    await waitFor(() => expect(sessions).toHaveLength(1));
    const registry = __getOpenEpicRegistryForTests();
    const initial = registry.peek(EPIC_ID);
    if (initial === null) throw new Error("Missing first session");
    expect(handleHostIds.get(initial)).toBe(COMPUTER_ID);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <EpicAccessCoordinator />
      </QueryClientProvider>,
    );
    if (state === "departed") mocks.computer.current = null;
    if (state === "unknown")
      mocks.computer.current = {
        ...localEntry,
        hostId: COMPUTER_ID,
        owner: null,
      };
    if (state === "admitted") {
      act(() => serveTestLaneEpicTask(sessions[0]));
      await waitFor(() =>
        expect(initial.store.getState().permissionRole).toBe("editor"),
      );
      act(() =>
        sessions[0].statusCallbacks().onTransition(
          {
            kind: "permissionChanged",
            authorityEpoch: "epoch-1",
            securityEpoch: 1,
            permissionRole: null,
            hasBinaryPayload: false,
          },
          true,
        ),
      );
    } else act(() => initial.store.setState({ accessLost: true }));
    await waitFor(() => expect(asked).toHaveBeenCalled());
    const snapshot = () =>
      getEpicSessionController().readTabSnapshot(EPIC_ID, tabId);
    const presentation = () => snapshot().presentation;
    async function opensPersonal() {
      await waitFor(() => expect(calls).toEqual([COMPUTER_ID, PERSONAL]));
      await waitFor(() => expect(sessions).toHaveLength(2));
      expect(snapshot().handle).toBeNull();
      expect(presentation().kind).toBe("establishing");
      act(() => serveTestLaneEpicTask(sessions[1]));
      await waitFor(() =>
        expect(registry.peek(EPIC_ID)?.hostId).toBe(PERSONAL),
      );
      expect(useEpicCanvasStore.getState().openTabOrder).toContain(tabId);
      expect(mocks.toastInfo).not.toHaveBeenCalled();
    }
    return {
      sessions,
      asked,
      initial,
      registry,
      tabId,
      authority,
      calls,
      snapshot,
      detach,
      presentation,
      opensPersonal,
    };
  }
  const found = (): Promise<TaskContextResult> => Promise.resolve(FOUND);
  function enableScopedTaskLookup() {
    recordNegotiatedHostManifest(poolEntry.hostId, {
      "epic.getTaskContexts": { major: 1, minor: 8 },
    });
    onTestFinished(resetNegotiatedManifests);
    useAuthStore.setState({
      contextMetadata: {
        userId: VIEWER.id,
        username: "viewer",
        directory: { owners: [], authorized: [], nextCursor: null },
      },
    });
  }

  function joinProduction() {
    useAuthStore.setState({
      contextMetadata: {
        userId: VIEWER.id,
        username: "viewer",
        directory: directoryPageSchema.parse({
          ...directory,
          authorized: [
            {
              ...directory.authorized[0],
              name: "Production",
              isDefault: false,
              role: "editor",
              capabilities: ["read", "createWork"],
            },
          ],
        }),
      },
      shareableTeams: [{ teamId: "team", slug: "Acme", avatarUrl: null }],
    });
  }
  function watchRecovery(refresh: () => void) {
    const user = createAuthenticatedUserFixture(undefined);
    mocks.binding.current = {
      ...mocks.binding.current,
      auth: {
        revalidateEnvironmentDirectory: () => {
          refresh();
          return Promise.resolve({
            kind: "valid",
            user: { ...user, user: { ...user.user, id: VIEWER.id } },
          });
        },
      },
    };
    __resetTabNavigationControllerForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    const queryClient = new QueryClient();
    const denied = Promise.withResolvers<string>();
    const admitted = Promise.withResolvers<string>();
    const observer = observeTaskLoss({
      queryClient,
      moving: () => false,
      checking: vi.fn(),
      deleted: vi.fn(),
      denied: denied.resolve,
      admitted: admitted.resolve,
    });
    onTestFinished(() => {
      observer.dispose();
      queryClient.clear();
      __resetTabSyncCoordinatorForTesting();
      __resetTabNavigationControllerForTesting();
    });
    return { observer, denied, admitted };
  }

  it.each([
    { reason: "stale once", restoreAt: 2, times: [0, 1500] },
    { reason: "stale twice", restoreAt: 3, times: [0, 1500, 5000] },
    { reason: "still missing", restoreAt: 0, times: [0, 1500, 5000, 15000] },
    { reason: "pool denial", restoreAt: 0, times: [0] },
    { reason: "changed account", restoreAt: 0, times: [0] },
    { reason: "closed tab", restoreAt: 0, times: [0] },
    { reason: "lost focus", restoreAt: 0, times: [0] },
    { reason: "signed out", restoreAt: 0, times: [0] },
  ])(
    "bounds membership refresh after a single History click ($reason)",
    async ({ reason, restoreAt, times }) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
      enableScopedTaskLookup();
      const asked = installCloud(
        () =>
          Promise.resolve<TaskContextResult>(
            reason === "pool denial"
              ? { status: "unknown", reason: "denied" }
              : {
                  status: "found",
                  task: { epic: taskLight(EPIC_ID, "team").epic },
                },
          ),
        false,
        directory.authorized[0].environmentId,
      );
      const started = Date.now();
      const refreshes: number[] = [];
      const { admitted } = watchRecovery(() => {
        refreshes.push(Date.now() - started);
        if (refreshes.length === restoreAt) joinProduction();
      });
      openTask(TEAM);
      confirmTaskLoss(beginTaskCheck(VIEWER.id, EPIC_ID), ["keep this draft"]);
      const first = Promise.withResolvers<void>();
      onTestFinished(
        useScopedTaskLoss.subscribe(({ entries }) => {
          if (entries.get(EPIC_ID)?.status === "denied") first.resolve();
        }),
      );
      openEpicFromList(mocks.navigate, EPIC_ID, "/epics", {
        title: "You don’t have access to this task.",
        source: "direct_ui",
      });
      await first.promise;
      expect(taskTurnBlocked(EPIC_ID)).toBe(true);
      if (reason === "closed tab")
        useEpicCanvasStore.getState().closeTab(TAB_ID);
      if (reason === "lost focus")
        useTabsStore.setState({ activeItemId: null });
      if (reason === "signed out") useAuthStore.getState().setSignedOut();
      if (reason === "changed account") signIn("another-user");
      await vi.advanceTimersByTimeAsync(30000);
      expect(refreshes).toEqual(times);
      expect(asked).toHaveBeenCalledTimes(times.length);
      if (restoreAt) {
        expect(await admitted.promise).toBe(EPIC_ID);
        expect(taskTurnBlocked(EPIC_ID)).toBe(false);
      }
    },
  );

  it.each([
    ["direct grant", "History"],
    ["membership", "History"],
    ["task moved back", "History"],
    ["direct grant", "tab"],
  ])(
    "reopens the denied task after restoring %s via %s",
    async (grant, source) => {
      enableScopedTaskLookup();
      const member = grant === "membership";
      const moved = grant === "task moved back";
      const home = directory.authorized[0];
      const epic = taskLight(EPIC_ID, "team").epic;
      if (!epic?.light) throw new Error("Expected a task fixture");
      const answer = Promise.withResolvers<TaskContextResult>();
      const requested = Promise.withResolvers<void>();
      let away = moved;
      installCloud(
        () => {
          if (away)
            return Promise.resolve<TaskContextResult>({
              status: "unknown",
              reason: "denied",
            });
          requested.resolve();
          return answer.promise;
        },
        false,
        home.environmentId,
      );
      if (moved) joinProduction();
      const { observer, denied, admitted } = watchRecovery(() => {
        if (member) joinProduction();
      });
      const title = "You don’t have access to this task.";
      if (!member) openTask(moved ? TEAM : VIEWER);
      const address = { epicId: EPIC_ID, chatId: "draft-chat" };
      const content = {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [{ type: "text", text: "keep this draft" }],
          },
        ],
      };
      useComposerDraftStore.getState().replaceDraft(address, content, null);
      if (moved) {
        // Only the task moves to Winter and back. Production membership never changes.
        bindTaskHome(VIEWER.id, EPIC_ID, home.environmentId);
        observer.check(EPIC_ID);
        expect(await denied.promise).toBe(EPIC_ID);
        away = false;
      } else {
        if (!member) useEpicCanvasStore.getState().renameTab(TAB_ID, title);
        confirmTaskLoss(beginTaskCheck(VIEWER.id, EPIC_ID), [
          "keep this draft",
        ]);
      }
      if (source === "History") {
        openEpicFromList(mocks.navigate, EPIC_ID, "/epics", {
          title,
          source: "direct_ui",
        });
      } else {
        activateTabIntent(
          mocks.navigate,
          existingEpicTabIntent({
            epicId: EPIC_ID,
            tabId: TAB_ID,
            focus: undefined,
          }),
          undefined,
        );
      }
      await requested.promise;
      if (member) attachTaskSession();
      expect(taskTurnBlocked(EPIC_ID)).toBe(true);
      answer.resolve({
        status: "found",
        task: {
          epic: {
            ...epic,
            permission:
              member || moved
                ? epic.permission
                : {
                    accessType: "direct",
                    role: "editor",
                    userId: VIEWER.id,
                    grantedBy: "maya",
                    grantedAt: 0,
                  },
          },
        },
      });
      expect(await admitted.promise).toBe(EPIC_ID);
      expect(taskTurnBlocked(EPIC_ID)).toBe(false);
      const canvas = useEpicCanvasStore.getState();
      expect(canvas.tabsById[canvas.openTabOrder[0]]?.name).toBe(
        epic.light.title,
      );
      expect(readComposerDraftSnapshot(address).content).toEqual(content);
    },
  );

  it("restores an unstamped Personal task on its own computer after a team computer refuses it", async () => {
    enableScopedTaskLookup();
    const epic = taskLight(EPIC_ID, null).epic;
    if (!epic) throw new Error("Expected a task fixture");
    const task = await coldOpen("restored tab", "ready", () =>
      Promise.resolve<TaskContextResult>({
        status: "found",
        task: {
          epic: {
            ...epic,
            permission: {
              accessType: "direct",
              role: "owner",
              userId: VIEWER.id,
              grantedBy: VIEWER.id,
              grantedAt: 0,
            },
          },
        },
      }),
    );
    await task.opensPersonal();
    expect(useScopedTaskLoss.getState().entries.has(EPIC_ID)).toBe(false);
  });

  it("routes an unstamped team task through the pool after a computer refusal", async () => {
    enableScopedTaskLookup();
    const task = await coldOpen("restored tab", "missing", () =>
      Promise.resolve({
        status: "found",
        task: { epic: taskLight(EPIC_ID, TEAM.id).epic },
      }),
    );
    await waitFor(() =>
      expect(task.calls).toEqual([COMPUTER_ID, poolEntry.hostId]),
    );
    expect(useScopedTaskLoss.getState().entries.has(EPIC_ID)).toBe(false);
    act(() => serveTestLaneEpicTask(task.sessions[1]));
    await waitFor(() =>
      expect(task.registry.peek(EPIC_ID)?.hostId).toBe(poolEntry.hostId),
    );
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(task.tabId);
  });
  it.each(["restored tab", "History"] as const)(
    "opens a personal task from %s on its own computer after a cold start",
    async (source) => {
      const task = await coldOpen(source, "ready", found);
      await task.opensPersonal();
    },
  );
  it.each(["departed", "unknown"] as const)(
    "checks access when the refusing row is %s",
    async (state) => {
      const task = await coldOpen("History", state, found);
      await task.opensPersonal();
    },
  );
  it("releases the check when the same session admits the viewer again", async () => {
    const answer = Promise.withResolvers<TaskContextResult>();
    const task = await coldOpen(
      "restored tab",
      "admitted",
      () => answer.promise,
    );
    act(() => serveTestLaneEpicTask(task.sessions[0]));
    await waitFor(() =>
      expect(task.initial.store.getState().accessLost).toBe(false),
    );
    await deliver(answer, FOUND);
    expect(task.presentation().kind).toBe("ready");
    expect(task.calls).toEqual([COMPUTER_ID]);
  });
  it.each(["missing", "away", "unverified"] as const)(
    "stays on a serving pool when a %s personal computer returns",
    async (state) => {
      const task = await coldOpen("History", state, found);
      await waitFor(() => expect(task.sessions).toHaveLength(2));
      expect(task.calls).toEqual([COMPUTER_ID, poolEntry.hostId]);
      expect(task.snapshot().handle).toBeNull();
      expect(task.presentation().kind).toBe("establishing");
      act(() => serveTestLaneEpicTask(task.sessions[1]));
      await waitFor(() =>
        expect(task.registry.peek(EPIC_ID)?.hostId).toBe(poolEntry.hostId),
      );
      mocks.personal.current = {
        ...remoteEntry(PERSONAL, null),
        owner: VIEWER,
      };
      act(() => {
        task.authority.connectComputer(PERSONAL);
      });
      expect(task.presentation().kind).toBe("ready");
      expect(task.calls).toEqual([COMPUTER_ID, poolEntry.hostId]);
      expect(useEpicCanvasStore.getState().openTabOrder).toContain(task.tabId);
    },
  );
  function reportUnserved(session: LaneSessionDriver) {
    act(() =>
      session.statusCallbacks().onConnectionStatus(
        "closed",
        {
          kind: "fatalError",
          details: {
            code: "EPIC_NOT_FOUND",
            reason: "Not in cloud",
            taskUnavailable: "not-in-cloud",
            incompatibleMethods: null,
            upgradeGuidance: null,
            retryable: false,
          },
          signInVerdict: null,
        },
        null,
        null,
      ),
    );
  }
  it("leaves a pool that cannot serve the task as soon as its computer returns", async () => {
    const task = await coldOpen("restored tab", "missing", found);
    await waitFor(() => expect(task.sessions).toHaveLength(2));
    reportUnserved(task.sessions[1]);
    await waitFor(() =>
      expect(task.presentation()).toMatchObject({
        kind: "failed",
        unserved: "computer",
        originalHostId: null,
      }),
    );
    mocks.personal.current = { ...remoteEntry(PERSONAL, null), owner: VIEWER };
    act(() => {
      task.authority.connectComputer(PERSONAL);
    });
    await waitFor(() => expect(task.sessions).toHaveLength(3));
    act(() => serveTestLaneEpicTask(task.sessions[2]));
    await waitFor(() =>
      expect(task.registry.peek(EPIC_ID)?.hostId).toBe(PERSONAL),
    );
    expect(task.calls).toEqual([COMPUTER_ID, poolEntry.hostId, PERSONAL]);
  });
  it("offers Retry on a slow cloud check and never retries on the team computer", async () => {
    const answer = Promise.withResolvers<TaskContextResult>();
    const task = await coldOpen("restored tab", "ready", () => answer.promise);
    expect(task.presentation().kind).toBe("establishing");
    expect(task.snapshot().handle).toBeNull();
    vi.useFakeTimers();
    act(() => getEpicSessionController().retry(EPIC_ID));
    await act(async () =>
      vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS),
    );
    expect(task.presentation().kind).toBe("failed");
    expect(task.presentation()).not.toHaveProperty("unserved");
    act(() => getEpicSessionController().retry(EPIC_ID));
    expect(task.presentation().kind).toBe("establishing");
    expect(task.asked).toHaveBeenCalledTimes(1);
    await deliver(answer, FOUND);
    await task.opensPersonal();
  });
  it.each(["park", "evict", "park until Retry", "park then unserved"] as const)(
    "starts a fresh check after release during a refusal: %s",
    async (order) => {
      onTestFinished(() => __resetAgentActivityStoreForTests());
      const first = Promise.withResolvers<TaskContextResult>();
      const later = Promise.withResolvers<TaskContextResult>();
      const answer = vi
        .fn(() => later.promise)
        .mockReturnValueOnce(first.promise);
      const unserved = order === "park then unserved";
      const task = await coldOpen(
        "restored tab",
        unserved ? "away" : "ready",
        answer,
      );
      vi.useFakeTimers();
      act(() => {
        __setAgentActivityPlaneAnsweringForTests();
        __syncEpicParkingOpenTabsForTests();
        setEpicSurfaceVisibility(EPIC_ID, task.tabId, true);
        setEpicSurfaceVisibility(EPIC_ID, task.tabId, false);
        task.detach();
      });
      await act(async () => {
        if (order === "evict") {
          expect(task.registry.evictOldestEligibleForByteBudget()).toBe(true);
        } else {
          await vi.advanceTimersByTimeAsync(PARK_HIDDEN_EPIC_AFTER_MS);
          expect(isEpicParked(EPIC_ID)).toBe(true);
        }
      });
      expect(task.registry.peek(EPIC_ID)).toBeNull();
      vi.useRealTimers();
      const controller = getEpicSessionController();
      act(() => setEpicSurfaceVisibility(EPIC_ID, task.tabId, true));
      const detach = controller.attachSurface(EPIC_ID, task.tabId);
      onTestFinished(() => detach());
      await waitFor(() => expect(task.sessions).toHaveLength(2));
      const reopened = task.registry.peek(EPIC_ID);
      if (reopened === null) throw new Error("Missing reopened session");
      expect(reopened).not.toBe(task.initial);
      act(() => reopened.store.setState({ accessLost: true }));
      await deliver(first, { status: "unknown", reason: "denied" });
      await waitFor(() => expect(task.asked).toHaveBeenCalledTimes(2));
      expect(useEpicCanvasStore.getState().openTabOrder).toContain(task.tabId);
      if (order === "park until Retry") {
        vi.useFakeTimers();
        act(() => controller.retry(EPIC_ID));
        await act(async () =>
          vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS),
        );
        expect(task.presentation().kind).toBe("failed");
        act(() => controller.retry(EPIC_ID));
      }
      await deliver(later, FOUND);
      if (unserved) {
        await waitFor(() => expect(task.sessions).toHaveLength(3));
        reportUnserved(task.sessions[2]);
        await waitFor(() =>
          expect(task.presentation()).toMatchObject({
            kind: "failed",
            unserved: "computer",
          }),
        );
        act(() => {
          task.authority.connectComputer(PERSONAL);
        });
      }
      const hosts = unserved
        ? [COMPUTER_ID, COMPUTER_ID, poolEntry.hostId, PERSONAL]
        : [COMPUTER_ID, COMPUTER_ID, PERSONAL];
      await waitFor(() => expect(task.sessions).toHaveLength(hosts.length));
      act(() => serveTestLaneEpicTask(task.sessions[hosts.length - 1]));
      await waitFor(() =>
        expect(task.registry.peek(EPIC_ID)?.hostId).toBe(PERSONAL),
      );
      expect(task.calls).toEqual(hosts);
      expect(mocks.toastInfo).not.toHaveBeenCalled();
    },
  );
  it("repoints both tabs once", async () => {
    const answer = Promise.withResolvers<TaskContextResult>();
    const task = await coldOpen("restored tab", "ready", () => answer.promise);
    const second = "tab-two";
    openTestEpicTab(second, EPIC_ID, "Synthetic task");
    const controller = getEpicSessionController();
    const detach = controller.attachSurface(EPIC_ID, second);
    onTestFinished(() => detach());
    await deliver(answer, FOUND);
    await task.opensPersonal();
    expect(controller.readTabSnapshot(EPIC_ID, second).sessionHostId).toBe(
      PERSONAL,
    );
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
      TAB_ID,
      second,
    ]);
  });
  it("keeps the tab when cloud transport fails and opens it after a positive answer", async () => {
    let available = false;
    const task = await coldOpen("restored tab", "ready", () =>
      available ? found() : Promise.reject(new Error("offline")),
    );
    expect(task.calls).toEqual([COMPUTER_ID]);
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(task.tabId);
    available = true;
    await waitFor(() => expect(task.asked).toHaveBeenCalledTimes(2), {
      timeout: 3000,
    });
    await task.opensPersonal();
  });
  const missingOrDenied = {
    status: "unknown",
    reason: "not-found-or-not-permitted",
  } as const;
  it.each(["restored tab", "History"] as const)(
    "retries a refused host list before choosing a computer from %s",
    async (source) => {
      const task = await coldOpen(source, "forbidden", found);
      await waitFor(() => expect(task.asked).toHaveBeenCalledTimes(2), {
        timeout: 3000,
      });
      await task.opensPersonal();
      expect(task.calls).toEqual([COMPUTER_ID, PERSONAL]);
    },
  );
  it.each(["ready", "away", "forbidden"] as const)(
    "closes a stale History task during a pending redirect after host lookup (%s)",
    async (state) => {
      const first = Promise.withResolvers<TaskContextResult>();
      const task = await coldOpen(
        "History",
        state,
        vi
          .fn((): Promise<TaskContextResult> =>
            Promise.resolve(missingOrDenied),
          )
          .mockReturnValueOnce(first.promise),
      );
      vi.useFakeTimers();
      await act(async () => {
        first.resolve(FOUND);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(task.calls).toEqual(
        state === "forbidden"
          ? [COMPUTER_ID]
          : [COMPUTER_ID, state === "ready" ? PERSONAL : poolEntry.hostId],
      );
      expect(task.registry.peek(EPIC_ID)).toBe(task.initial);
      expect(task.snapshot().handle).toBeNull();
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
      expect(task.asked).toHaveBeenCalledTimes(2);
      expect(mocks.toastInfo).toHaveBeenCalledWith(LOST, TOAST_OPTIONS);
    },
  );
  it.each(["ready", "away"] as const)(
    "offers Retry while opening slowly and ignores late answers after delivery (%s)",
    async (state) => {
      const first = Promise.withResolvers<TaskContextResult>();
      const late = Promise.withResolvers<TaskContextResult>();
      const task = await coldOpen(
        "History",
        state,
        vi
          .fn(() => late.promise)
          .mockReturnValueOnce(first.promise)
          .mockResolvedValueOnce(FOUND),
      );
      vi.useFakeTimers();
      await act(async () => {
        first.resolve(FOUND);
        await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 1);
      });
      expect(task.snapshot().handle).toBeNull();
      expect(task.presentation().kind).toBe("failed");
      expect(task.presentation()).not.toMatchObject({ successorPending: true });
      expect(task.asked).toHaveBeenCalledTimes(3);
      expect([...new Set(task.calls)]).toEqual([
        COMPUTER_ID,
        state === "ready" ? PERSONAL : poolEntry.hostId,
      ]);
      act(() => getEpicSessionController().retry(EPIC_ID));
      await act(async () => vi.advanceTimersByTimeAsync(100));
      expect(task.asked).toHaveBeenCalledTimes(3);
      await act(async () => {
        serveTestLaneEpicTask(task.sessions[task.sessions.length - 1]);
        await vi.advanceTimersByTimeAsync(100);
      });
      expect(task.presentation().kind).toBe("ready");
      await act(async () => {
        late.resolve(missingOrDenied);
        await vi.advanceTimersByTimeAsync(120_000);
      });
      expect(task.asked).toHaveBeenCalledTimes(3);
      expect(useEpicCanvasStore.getState().openTabOrder).toContain(task.tabId);
      expect(mocks.toastInfo).not.toHaveBeenCalled();
    },
  );
  it.each(["close", "sign out"] as const)(
    "stops checking a pending redirect on %s",
    async (end) => {
      const first = Promise.withResolvers<TaskContextResult>();
      const task = await coldOpen("History", "away", () => first.promise);
      vi.useFakeTimers();
      await act(async () => {
        first.resolve(FOUND);
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(task.sessions).toHaveLength(2);
      act(() => {
        if (end === "sign out") useAuthStore.getState().setSignedOut();
        else useEpicCanvasStore.setState({ openTabOrder: [] });
      });
      await act(async () => vi.advanceTimersByTimeAsync(120_000));
      expect(task.asked).toHaveBeenCalledTimes(1);
    },
  );
  it("spaces rechecks through an error and stops after closing the tab", async () => {
    const first = Promise.withResolvers<TaskContextResult>();
    const calls: number[] = [];
    const answer = vi.fn((): Promise<TaskContextResult> => {
      calls.push(Date.now());
      if (calls.length === 1) return first.promise;
      if (calls.length === 2) return Promise.reject(new Error("offline"));
      if (calls.length === 3)
        return Promise.resolve({ status: "unknown", reason: "server" });
      return Promise.resolve(missingOrDenied);
    });
    const task = await coldOpen("History", "away", answer);
    vi.useFakeTimers();
    await act(async () => {
      first.resolve(FOUND);
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(task.asked).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(4500));
    expect(useEpicCanvasStore.getState().openTabOrder).toContain(task.tabId);
    expect(calls).toHaveLength(3);
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(calls).toHaveLength(4);
    expect(calls[3] - calls[2]).toBeGreaterThan(calls[2] - calls[1]);
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
  });
  it.each(["restored tab", "History"] as const)(
    "closes a deleted or inaccessible task opened from %s after a personal cloud answer",
    async (source) => {
      const task = await coldOpen(source, "ready", () =>
        Promise.resolve(missingOrDenied),
      );
      await waitFor(() =>
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
      );
      expect(task.calls).toEqual([COMPUTER_ID]);
      expect(task.asked).toHaveBeenCalledTimes(1);
      expect(mocks.toastInfo).toHaveBeenCalledWith(LOST, TOAST_OPTIONS);
    },
  );
  it.each(["transport", "server", "auth", "unexpected-response"] as const)(
    "keeps the tab and retries an inconclusive %s answer",
    async (reason) => {
      const first = Promise.withResolvers<TaskContextResult>();
      const task = await coldOpen(
        "restored tab",
        "ready",
        vi.fn(found).mockReturnValueOnce(first.promise),
      );
      await deliver(first, { status: "unknown", reason });
      expect(useEpicCanvasStore.getState().openTabOrder).toContain(task.tabId);
      act(() => getEpicSessionController().retry(EPIC_ID));
      await task.opensPersonal();
    },
  );
  it.each([missingOrDenied, { status: "confirmed-absent" }] as const)(
    "keeps a just-created task after a $status answer until the cloud sees the create",
    async (answer) => {
      markEpicCreatedThisSession(EPIC_ID, COMPUTER_ID);
      onTestFinished(() => unmarkEpicCreatedThisSession(EPIC_ID));
      const task = await coldOpen(
        "restored tab",
        "ready",
        vi.fn(found).mockResolvedValueOnce(answer),
      );
      await waitFor(() => expect(task.asked).toHaveBeenCalledTimes(2), {
        timeout: 3000,
      });
      await task.opensPersonal();
    },
  );
  it("closes a real access loss without trying the person's computer", async () => {
    const task = await coldOpen("History", "ready", () =>
      Promise.resolve({ status: "unknown", reason: "denied" }),
    );
    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(task.calls).toEqual([COMPUTER_ID]);
    expect(task.asked).toHaveBeenCalledTimes(1);
    expect(mocks.toastInfo).toHaveBeenCalledWith(LOST, TOAST_OPTIONS);
  });
  it.each(["missing", "served"] as const)(
    "keeps the cloud check through a second refusal before the task arrives (%s)",
    async (outcome) => {
      const first = Promise.withResolvers<TaskContextResult>();
      const task = await coldOpen(
        "History",
        "ready",
        vi
          .fn((): Promise<TaskContextResult> =>
            Promise.resolve(outcome === "missing" ? missingOrDenied : FOUND),
          )
          .mockReturnValueOnce(first.promise),
      );
      vi.useFakeTimers();
      await act(async () => {
        first.resolve(FOUND);
        await vi.advanceTimersByTimeAsync(0);
      });
      act(() => {
        const lane = task.sessions[1].statusCallbacks();
        lane.onConnectionStatus("open", null, null, null);
        lane.onPairSupport?.(true);
        lane.onSnapshot(
          {
            ...laneStatusSnapshot({
              authorityEpoch: "epoch-2",
              permissionRole: null,
              chatMigrationGeneration: null,
              deletion: { state: "none" },
            }),
            artifactPair: "none",
          },
          true,
        );
      });
      await act(async () => vi.advanceTimersByTimeAsync(500));
      expect(task.calls).toEqual([COMPUTER_ID, PERSONAL, poolEntry.hostId]);
      expect(task.asked).toHaveBeenCalledTimes(1);
      await act(async () => vi.advanceTimersByTimeAsync(1000));
      if (outcome === "served")
        act(() => serveTestLaneEpicTask(task.sessions[2]));
      await act(async () => vi.advanceTimersByTimeAsync(125_000));
      expect(task.asked).toHaveBeenCalledTimes(2);
      expect(task.calls).toEqual([COMPUTER_ID, PERSONAL, poolEntry.hostId]);
      if (outcome === "missing") {
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
        expect(mocks.toastInfo).toHaveBeenCalledWith(LOST, TOAST_OPTIONS);
      } else {
        expect(task.presentation().kind).toBe("ready");
        expect(task.registry.peek(EPIC_ID)?.hostId).toBe(poolEntry.hostId);
        expect(useEpicCanvasStore.getState().openTabOrder).toContain(
          task.tabId,
        );
      }
    },
  );
  it("a later refusal on the personal computer goes only to the pool", async () => {
    const task = await coldOpen("History", "ready", found);
    await task.opensPersonal();
    const personal = task.registry.peek(EPIC_ID);
    if (personal === null) throw new Error("Missing personal session");
    act(() => personal.store.setState({ accessLost: true }));
    await waitFor(() => expect(task.sessions).toHaveLength(3));
    act(() => serveTestLaneEpicTask(task.sessions[2]));
    await waitFor(() =>
      expect(task.registry.peek(EPIC_ID)?.hostId).toBe(poolEntry.hostId),
    );
    expect(task.calls).toEqual([COMPUTER_ID, PERSONAL, poolEntry.hostId]);
    expect(task.asked).toHaveBeenCalledTimes(1);
  });
  it("deletion wins over an outstanding personal access check", async () => {
    const answer = Promise.withResolvers<TaskContextResult>();
    const task = await coldOpen("restored tab", "ready", () => answer.promise);
    await closes(task.initial, {
      epicDeleted: { deletedByTraycerUserId: "", deletedByDisplayName: null },
    });
    await deliver(answer, FOUND);
    expect(task.calls).toEqual([COMPUTER_ID]);
    expect(mocks.toastInfo).toHaveBeenCalledWith(
      'Task "Synthetic task" was deleted',
      TOAST_OPTIONS,
    );
  });
  it("says access was lost, without asking, when no team owns the computer", async () => {
    const asked = installCloud(() => Promise.resolve(FOUND), false, null);
    await computerRefuses(VIEWER);
    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      LOST,
      TOAST_OPTIONS,
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it("tells the next account nothing about the last one's task", async () => {
    const answer = Promise.withResolvers<TaskContextResult>();
    const task = await coldOpen("History", "ready", () => answer.promise);
    act(() => signIn("user-2"));
    await deliver(answer, FOUND);
    expect(task.calls).not.toContain(PERSONAL);
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });
});

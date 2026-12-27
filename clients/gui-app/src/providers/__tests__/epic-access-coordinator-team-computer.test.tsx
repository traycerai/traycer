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
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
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
import { hostRpcRegistry } from "@traycer/protocol/host";
import type { TaskContextResult } from "@traycer/protocol/host/epic/unary-schemas";
import type { HostOwnerPrincipal } from "@traycer/protocol/host/host-status";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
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
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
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
const NOT_SHARED =
  "This task isn't shared with the team this computer belongs to.";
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

/** Traycer cloud, answering the read of the task with `answer`. */
function installCloud(answer: () => Promise<TaskContextResult>) {
  const asked = vi.fn();
  const hostClient = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    messenger: new MockHostMessenger({
      registry: hostRpcRegistry,
      requestId: () => "team-computer",
      handlers: {
        "epic.listTaskHosts": () =>
          Promise.resolve({
            hosts: [
              {
                hostId: PERSONAL,
                label: null,
                principal: VIEWER,
                reach: "same_principal" as const,
                sandboxEnd: null,
              },
            ],
          }),
        "epic.getTaskContexts": async ({ taskIds }) => {
          asked(taskIds);
          return { tasks: { [EPIC_ID]: await answer() } };
        },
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
  return asked;
}

/** Opens the task on the computer owned by `owner`. */
function openTask(owner: HostOwnerPrincipal): OpenEpicStoreHandle {
  mocks.computer.current = { ...remoteEntry(COMPUTER_ID, null), owner };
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
  act(() => {
    __getOpenEpicRegistryForTests().acquire(EPIC_ID, () => handle);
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

/** The open task's session reports `signal`, and its tab closes. */
async function closes(
  handle: OpenEpicStoreHandle,
  signal: Partial<OpenEpicState>,
): Promise<void> {
  act(() => handle.store.setState(signal));
  await waitFor(() =>
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
  );
}

/** An open task the computer owned by `owner` serves, then closes. */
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

  it.each(["restored tab", "History"] as const)(
    "opens a personal task from %s on its own computer after a cold start",
    async (source) => {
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
        ...remoteEntry(COMPUTER_ID, null),
        owner: TEAM,
      };
      mocks.personal.current = {
        ...remoteEntry(PERSONAL, null),
        owner: VIEWER,
      };
      mountTestSelectionAuthority({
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
        readyComputers: [COMPUTER_ID, PERSONAL],
        pool: "ready",
      });
      const asked = installCloud(() => Promise.resolve(FOUND));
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
      act(() => initial.store.setState({ accessLost: true }));
      await waitFor(() => expect(asked).toHaveBeenCalled());
      await waitFor(() => expect(calls).toEqual([COMPUTER_ID, PERSONAL]));
      await waitFor(() => expect(sessions).toHaveLength(2));
      act(() => serveTestLaneEpicTask(sessions[1]));
      await waitFor(() =>
        expect(registry.peek(EPIC_ID)?.hostId).toBe(PERSONAL),
      );
      expect(useEpicCanvasStore.getState().openTabOrder).toContain(tabId);
      expect(mocks.toastInfo).not.toHaveBeenCalled();
    },
  );
  it("names the team on a team computer when the person can open the task themselves", async () => {
    const asked = installCloud(() => Promise.resolve(FOUND));
    await computerRefuses(TEAM);
    await waitFor(() =>
      expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
        NOT_SHARED,
        TOAST_OPTIONS,
      ),
    );
    expect(asked).toHaveBeenCalledExactlyOnceWith([EPIC_ID]);
  });

  it.each<[string, () => Promise<TaskContextResult>]>([
    [
      "the cloud denies them the task",
      () => Promise.resolve({ status: "unknown", reason: "denied" }),
    ],
    ["the task is gone", () => Promise.resolve({ status: "confirmed-absent" })],
    ["the cloud does not answer", () => Promise.reject(new Error("offline"))],
  ])(
    "says access was lost on a team computer when %s",
    async (_case, answer) => {
      const asked = installCloud(answer);
      await computerRefuses(TEAM);
      await waitFor(() =>
        expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
          LOST,
          TOAST_OPTIONS,
        ),
      );
      expect(asked).toHaveBeenCalled();
    },
  );

  it("says access was lost, without asking, when no team owns the computer", async () => {
    const asked = installCloud(() => Promise.resolve(FOUND));
    await computerRefuses(VIEWER);
    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      LOST,
      TOAST_OPTIONS,
    );
    expect(asked).not.toHaveBeenCalled();
  });

  it("tells the next account nothing about the last one's task", async () => {
    const answer = Promise.withResolvers<TaskContextResult>();
    const asked = installCloud(() => answer.promise);
    await computerRefuses(TEAM);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    act(() => signIn("user-2"));
    await deliver(answer, FOUND);
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });

  it("answers a second refusal only from a question asked after it", async () => {
    const first = Promise.withResolvers<TaskContextResult>();
    const second = Promise.withResolvers<TaskContextResult>();
    const answers = [first.promise, second.promise];
    const asked = installCloud(
      () => answers.shift() ?? Promise.reject(new Error("asked too often")),
    );
    await computerRefuses(TEAM);
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    await closes(openTask(TEAM), { accessLost: true });

    await deliver(first, FOUND);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(mocks.toastInfo).not.toHaveBeenCalled();

    await deliver(second, { status: "unknown", reason: "denied" });
    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      LOST,
      TOAST_OPTIONS,
    );
  });

  it("keeps the notice of a deletion when a refusal's answer comes after it", async () => {
    const answer = Promise.withResolvers<TaskContextResult>();
    const asked = installCloud(() => answer.promise);
    await computerRefuses(TEAM);
    await waitFor(() => expect(asked).toHaveBeenCalled());
    await closes(openTask(TEAM), {
      epicDeleted: { deletedByTraycerUserId: "", deletedByDisplayName: null },
    });

    await deliver(answer, FOUND);
    expect(mocks.toastInfo).toHaveBeenCalledExactlyOnceWith(
      'Task "Synthetic task" was deleted',
      TOAST_OPTIONS,
    );
  });
});

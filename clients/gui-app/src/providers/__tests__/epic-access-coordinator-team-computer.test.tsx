/**
 * What the person reads when a computer closes an open task on them. A team
 * computer refuses every task its team cannot open, also one the person can
 * open themselves, so the notice there depends on what Traycer cloud says.
 *
 * Real: the coordinator, the session registry, the host directory and the host
 * client's routing. Faked: the cloud's answer, the router and `sonner`.
 */
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import {
  __getOpenEpicRegistryForTests,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { useAuthStore } from "@/stores/auth/auth-store";
import { createEmptyCanvas } from "@/stores/epics/canvas/canvas-state";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { openStoreForTestAtHost } from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { useTabsStore } from "@/stores/tabs/store";

const EPIC_ID = "epic-1";
const TAB_ID = "tab-1";
const COMPUTER_ID = "host-a";
const NOT_SHARED =
  "This task isn't shared with the team this computer belongs to.";
const LOST = 'You no longer have access to "Synthetic task"';
const TOAST_OPTIONS = { id: `epic-access:${EPIC_ID}`, cancel: null };
const TEAM: HostOwnerPrincipal = { kind: "team", id: "team-1", name: "Team" };
const VIEWER: HostOwnerPrincipal = { kind: "user", id: "user-1" };

const FOUND: TaskContextResult = { status: "found", task: { epic: null } };

const mocks = vi.hoisted(() => ({
  toastInfo: vi.fn(),
  navigate: vi.fn(() => Promise.resolve()),
  binding: { current: null as object | null },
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
    readHostDirectoryEntry: () => mocks.computer.current,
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
        "epic.getTaskContexts": async ({ taskIds }) => {
          asked(taskIds);
          return { tasks: { [EPIC_ID]: await answer() } };
        },
      },
    }),
    invalidator: { invalidateHostScope: () => undefined },
    findHostById: (id) => (id === poolEntry.hostId ? poolEntry : null),
  });
  hostClient.setRequestContext(
    createRequestContextFixture({ origin: "renderer", bearerToken: "test" }),
  );
  mocks.binding.current = { hostClient };
  return asked;
}

/** An open task the computer owned by `owner` serves, then closes. */
async function computerRefuses(owner: HostOwnerPrincipal): Promise<void> {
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
  render(
    <QueryClientProvider client={new QueryClient()}>
      <EpicAccessCoordinator />
    </QueryClientProvider>,
  );
  act(() => handle.store.setState({ accessLost: true }));
  await waitFor(() =>
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
  );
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
    cleanup();
    reset();
  });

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
    await act(async () => {
      answer.resolve(FOUND);
      await answer.promise;
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mocks.toastInfo).not.toHaveBeenCalled();
  });
});

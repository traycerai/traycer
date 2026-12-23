import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import {
  FakePoolEndpoint,
  assertTestFixture,
  poolStateLaneSnapshot,
  type PoolEndpointSocket,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import { act } from "@testing-library/react";
import {
  advance,
  FIRST_TASK,
  NO_COMPUTERS,
  openPoolTaskOnShell,
  useCloudRefusalHooks,
} from "./epic-shell-cloud-refusal-fixture";

const { toastInfo } = vi.hoisted(() => ({ toastInfo: vi.fn() }));
vi.mock("sonner", () => ({ toast: { info: toastInfo } }));

const TAB_REF = { kind: "epic", id: FIRST_TASK.tabId } as const;

function statusSnapshot(deletion: unknown) {
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: "no-role",
    securityEpoch: 1,
    permissionRole: null,
    cloudSyncStatus: "connected",
    dirty: false,
    migration: null,
    deletion,
  });
  if (frame.kind !== "snapshot") throw new Error("expected status snapshot");
  return frame;
}

function sendSnapshots(socket: PoolEndpointSocket, deletion: unknown): void {
  const lane = (method: string) => {
    const found = socket.subscriptions
      .filter((s) => s.method === method)
      .at(-1);
    assertTestFixture(found, `expected ${method}`);
    return found.streamId;
  };
  act(() => {
    socket.sendStreamFrame(
      lane("epic.status.subscribe"),
      statusSnapshot(deletion),
      null,
    );
    socket.sendStreamFrame(
      lane("epic.state.subscribe"),
      poolStateLaneSnapshot("no-role", "Task"),
      null,
    );
  });
}

function mountCoordinator(): void {
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: `tab:epic:${TAB_REF.id}`, ref: TAB_REF }],
    activeItemId: `tab:epic:${TAB_REF.id}`,
    stripOrder: [TAB_REF],
    systemTabs: { history: null, settings: null },
  });
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <EpicAccessCoordinator />
        <Outlet />
      </>
    ),
  });
  const routes = ["/", "/epics/$epicId/$tabId"].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => <div />,
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({
      initialEntries: [`/epics/${FIRST_TASK.epicId}/${FIRST_TASK.tabId}`],
    }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("a task on Traycer cloud whose status carries no role", () => {
  useCloudRefusalHooks();
  beforeEach(() => toastInfo.mockClear());
  afterEach(() => {
    cleanup();
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  async function openAndServe(deletion: unknown) {
    const endpoint = new FakePoolEndpoint("wss://pool.test/no-role", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const shell = openPoolTaskOnShell(endpoint, NO_COMPUTERS);
    await waitFor(() =>
      expect(shell.socketAt(0).subscriptions.length).toBeGreaterThan(1),
    );
    mountCoordinator();
    sendSnapshots(shell.socketAt(0), deletion);
    return shell;
  }

  it("closes the task with the access toast, and never shows the failure card", async () => {
    const shell = await openAndServe({ state: "none" });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("no longer have access"),
      { id: `epic-access:${FIRST_TASK.epicId}`, cancel: null },
    );
    await advance(ESTABLISHING_DEADLINE_MS);
    expect(shell.result.queryByTestId("epic-repoint-failure")).toBeNull();
    expect(shell.result.queryByText(/Couldn't load this task/)).toBeNull();
    expect(__getOpenEpicRegistryForTests().peek(FIRST_TASK.epicId)).toBeNull();
  });

  it("still closes a deleted task by the deletion path", async () => {
    await openAndServe({
      state: "deleted",
      attribution: {
        deletedByDisplayName: "Alice",
        deletedByTraycerUserId: "user-alice",
      },
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("was deleted by Alice"),
      { id: `epic-access:${FIRST_TASK.epicId}`, cancel: null },
    );
  });
});

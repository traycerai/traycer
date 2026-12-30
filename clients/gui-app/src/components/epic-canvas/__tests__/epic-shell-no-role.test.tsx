import { taskHolderBinding } from "@/providers/__tests__/task-holder-test-binding";
import { remoteEntry } from "@traycer-clients/shared/host-client/__tests__/routing-entry-fixtures";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import type { TaskContextResult } from "@traycer/protocol/host/epic/unary-schemas";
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

const lookup = vi.hoisted(() => ({ binding: null as object | null }));
vi.mock("@/lib/host/runtime", async (importOriginal) => {
  const runtime = await importOriginal<typeof import("@/lib/host/runtime")>();
  return {
    ...runtime,
    getHostBindingSnapshot: () =>
      lookup.binding ?? runtime.getHostBindingSnapshot(),
  };
});

function holdLookup() {
  const answer = Promise.withResolvers<TaskContextResult>();
  const respond = vi.fn(() => answer.promise);
  const computers: HostDirectoryEntry[] = [];
  const { binding, asked } = taskHolderBinding(FIRST_TASK.epicId, respond, {
    computers,
    keptOnComputer: [],
    directoryRefreshing: false,
    listTaskHosts: vi.fn(),
  });
  lookup.binding = binding;
  return { answer, asked, computers, respond };
}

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

function sendStatus(socket: PoolEndpointSocket, deletion: unknown): void {
  const status = socket.subscriptions.find(
    ({ method }) => method === "epic.status.subscribe",
  );
  assertTestFixture(status, "expected the status subscription");
  act(() =>
    socket.sendStreamFrame(status.streamId, statusSnapshot(deletion), null),
  );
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
  const routes = ["/", "/task/$epicId/$tabId"].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => <div />,
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({
      initialEntries: [`/task/${FIRST_TASK.epicId}/${FIRST_TASK.tabId}`],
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
    lookup.binding = null;
    useTabsStore.setState(useTabsStore.getInitialState(), true);
  });

  async function openOnCloud() {
    const endpoint = new FakePoolEndpoint("wss://pool.test/no-role", {
      omittedStreamMethods: [],
      acknowledgeOpen: true,
    });
    const shell = openPoolTaskOnShell(endpoint, NO_COMPUTERS);
    await waitFor(() =>
      expect(
        shell.socketAt(0).subscriptions.map(({ method }) => method),
      ).toEqual(["epic.status.subscribe"]),
    );
    mountCoordinator();
    return shell;
  }

  it("shows only the lookup while a refused first open is checked", async () => {
    const shell = await openOnCloud();
    const { asked, answer } = holdLookup();
    sendStatus(shell.socketAt(0), { state: "none" });
    await waitFor(() => expect(asked).toHaveBeenCalledOnce());
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
      FIRST_TASK.tabId,
    ]);
    expect(shell.result.container.textContent.trim()).toBe(
      "Looking for this task on your computers.",
    );
    expect(shell.socketAt(0).subscriptions.map(({ method }) => method)).toEqual(
      ["epic.status.subscribe"],
    );
    expect(toastInfo).not.toHaveBeenCalled();
    answer.resolve({ status: "unknown", reason: "denied" });
    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
  });

  it("closes a task that loses its role after loading without a new search", async () => {
    const shell = await openOnCloud();
    const socket = shell.socketAt(0);
    await shell.serveTask(socket, FIRST_TASK);
    await waitFor(() => expect(shell.presentationKind()).toBe("ready"));
    const { asked } = holdLookup();
    const status = socket.subscriptions.find(
      ({ method }) => method === "epic.status.subscribe",
    );
    assertTestFixture(status, "expected the status subscription");
    const removed = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "permissionChanged",
      hasBinaryPayload: false,
      authorityEpoch: `${FIRST_TASK.epicId}-served`,
      securityEpoch: 2,
      permissionRole: null,
    });
    if (removed.kind !== "permissionChanged")
      throw new Error("expected a permission change");
    act(() => socket.sendStreamFrame(status.streamId, removed, null));
    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(asked).not.toHaveBeenCalled();
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("no longer have access"),
      { id: `epic-access:${FIRST_TASK.epicId}`, cancel: null },
    );
  });

  it("closes with the access toast when a computer only remembers the denied cloud task", async () => {
    const shell = await openOnCloud();
    const { answer, asked, computers, respond } = holdLookup();
    computers.push(remoteEntry("host-b", null));
    respond.mockResolvedValueOnce({ status: "unknown", reason: "denied" });
    sendStatus(shell.socketAt(0), { state: "none" });
    await waitFor(() => expect(asked).toHaveBeenCalledTimes(2));
    expect(useEpicCanvasStore.getState().openTabOrder).toEqual([
      FIRST_TASK.tabId,
    ]);
    answer.resolve({ status: "found", task: { epic: null } });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(shell.socketAt(0).subscriptions.map(({ method }) => method)).toEqual(
      ["epic.status.subscribe"],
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
    const shell = await openOnCloud();
    sendStatus(shell.socketAt(0), {
      state: "deleted",
      attribution: {
        deletedByDisplayName: "Alice",
        deletedByTraycerUserId: "user-alice",
      },
    });

    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
    );
    expect(shell.socketAt(0).subscriptions.map(({ method }) => method)).toEqual(
      ["epic.status.subscribe"],
    );
    expect(toastInfo).toHaveBeenCalledWith(
      expect.stringContaining("was deleted by Alice"),
      { id: `epic-access:${FIRST_TASK.epicId}`, cancel: null },
    );
  });
});

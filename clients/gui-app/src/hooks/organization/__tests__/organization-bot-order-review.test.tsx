import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type { LabelDefinition } from "@traycer/protocol/host/organization/schemas";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { OrganizationProvider } from "@/hooks/organization/organization-provider";
import { useOrganizationView } from "@/hooks/organization/organization-context";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

type RequestParams =
  | { readonly taskIds: readonly string[] }
  | {
      readonly taskIds: readonly string[];
      readonly botOrderTaskIds: readonly string[];
    };

type IncomingRequestParams = RequestParams;

interface FakeSession {
  readonly params: RequestParams;
  closed: boolean;
  readonly deliver: ((frame: unknown) => void)[];
}

const state = vi.hoisted(() => {
  const identity = { hostId: "host-1", userId: "user-1" };
  const hostView: { current: OrganizationView | null } = { current: null };
  const refreshes: RequestParams[] = [];
  const binding: {
    current: {
      readonly hostId: string;
      readonly wsStreamClient: unknown;
    } | null;
  } = { current: null };
  const client = {
    getActiveHostId: () => identity.hostId,
    getRequestContextUserId: () => identity.userId,
    onChange: () => () => undefined,
    requestWithSignal: (
      method: string,
      params: IncomingRequestParams,
    ): Promise<OrganizationView> => {
      if (method !== "organization.refresh" || hostView.current === null)
        return Promise.reject(new Error(`unexpected request ${method}`));
      refreshes.push(structuredClone(params));
      return Promise.resolve(structuredClone(hostView.current));
    },
  };
  const sessions: FakeSession[] = [];
  const stream = {
    subscribe: (_method: string, params: IncomingRequestParams) => {
      const session: FakeSession = {
        params: structuredClone(params),
        closed: false,
        deliver: [],
      };
      sessions.push(session);
      return {
        onServerFrame: (callback: (frame: unknown) => void) => {
          session.deliver.push(callback);
        },
        close: () => {
          session.closed = true;
        },
      };
    },
    subscribeAvailabilityRecovered: (_listener: () => void) => () => undefined,
  };
  return { identity, hostView, refreshes, binding, client, sessions, stream };
});

vi.mock("@/lib/host", () => ({
  useHostClient: () => state.client,
  useAuthService: () => ({
    revalidateCurrentContextAfterInvalidation: () => Promise.resolve(null),
  }),
}));

vi.mock("@/hooks/host/use-pool-tier", () => ({
  usePoolTierHostClient: <T,>(client: T): T => client,
  useRoutedStreamClient: <T,>(
    _method: string,
    peerHostId: string | null,
    client: T,
  ) => ({ client, peerHostId }),
}));

vi.mock("@/hooks/host/use-reactive-host-readiness", () => ({
  useReactiveHostReadiness: () => ({
    hostId: state.identity.hostId,
    requestContextUserId: state.identity.userId,
    canExecute: true,
  }),
}));

vi.mock("@/hooks/host/use-host-supports-method", () => ({
  useHostMethodSupport: () => true,
  useHostSupportsMethod: () => true,
}));

vi.mock("@/stores/auth/auth-store", () => {
  const snapshot = {
    status: "signed-in",
    contextMetadata: { userId: "user-1" },
  };
  return {
    authorizesCloudCapability: () => true,
    useAuthStore: Object.assign(
      <T,>(selector: (auth: typeof snapshot) => T): T => selector(snapshot),
      { getState: () => snapshot, subscribe: () => () => undefined },
    ),
  };
});

vi.mock("@/hooks/host/use-surface-host-stream-binding", () => ({
  useSurfaceHostStreamBinding: () => state.binding.current,
}));

vi.mock("@/hooks/host/use-host-query", async (load) => {
  const actual = await load<typeof import("@/hooks/host/use-host-query")>();
  return {
    ...actual,
    useHostMutation: () => ({
      mutateAsync: vi.fn(() =>
        Promise.resolve({
          commandId: "command-1",
          disposition: "durably-accepted",
        }),
      ),
    }),
  };
});

vi.mock("@/components/organization/organization-dialogs", () => ({
  OrganizationDialogHost: () => null,
}));

vi.mock("@/lib/epic-selectors", async (load) => {
  const actual = await load<typeof import("@/lib/epic-selectors")>();
  return { ...actual, useRegisteredEpicLocalHome: () => false };
});

function definition(labelId: string, name: string): LabelDefinition {
  return {
    ownerId: "user-1",
    labelId,
    kind: "custom",
    systemKey: null,
    name,
    color: "#112233",
    version: "0",
  };
}

function view(
  catalog: LabelDefinition[],
  botOrders: OrganizationView["botOrders"] | undefined,
): OrganizationView {
  return {
    catalog,
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
    ...(botOrders === undefined ? {} : { botOrders }),
  };
}

function botOrder(
  taskId: string,
  version: string,
  entries: string[],
): NonNullable<OrganizationView["botOrders"]>[number] {
  return { taskId, version, entries };
}

function emptyView(): OrganizationView {
  return view([], undefined);
}

function syncTabStrip(): void {
  const refs = useEpicCanvasStore.getState().openTabOrder.map((id) => ({
    kind: "epic" as const,
    id,
  }));
  useTabsStore.setState({
    items: refs.map((ref) => ({
      kind: "tab" as const,
      id: tabItemId(ref),
      ref,
    })),
    stripOrder: refs,
    activeItemId: refs.length > 0 ? tabItemId(refs[refs.length - 1]) : null,
    systemTabs: { history: null, settings: null },
  });
}

function openTask(taskId: string): string {
  const tabId = useEpicCanvasStore.getState().openEpicTab(taskId, taskId);
  syncTabStrip();
  return tabId;
}

function orderTaskIds(
  params: RequestParams,
): ReadonlyArray<string> | undefined {
  return "botOrderTaskIds" in params ? params.botOrderTaskIds : undefined;
}

function enableBotOrderGate(): void {
  recordNegotiatedHostManifest("host-1", {
    "organization.read": { major: 1, minor: 2 },
    "organization.refresh": { major: 1, minor: 2 },
  });
  recordNegotiatedStreamMethodVersions(
    "host-1",
    new Map([["organization.subscribe", { major: 1, minor: 2 }]]),
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function OrderProbe() {
  const a0 = useTaskBotOrder("task-a0");
  const a = useTaskBotOrder("task-a");
  const b = useTaskBotOrder("task-b");
  const c = useTaskBotOrder("task-c");
  const catalog = useOrganizationView(
    (current) => current?.catalog.map((item) => item.name).join(",") ?? "",
    Object.is,
  );
  return (
    <>
      <output data-testid="order-a0">
        {a0 === null ? "not served" : a0.join(",")}
      </output>
      <output data-testid="order-a">
        {a === null ? "not served" : a.join(",")}
      </output>
      <output data-testid="order-b">
        {b === null ? "not served" : b.join(",")}
      </output>
      <output data-testid="order-c">
        {c === null ? "not served" : c.join(",")}
      </output>
      <output data-testid="catalog">{catalog}</output>
    </>
  );
}

function Harness() {
  return (
    <QueryClientProvider client={queryClient}>
      <OrganizationProvider>
        <OrderProbe />
      </OrganizationProvider>
    </QueryClientProvider>
  );
}

function liveOrderSessions(): FakeSession[] {
  return state.sessions.filter(
    (session) => !session.closed && orderTaskIds(session.params) !== undefined,
  );
}

function liveHistorySessions(): FakeSession[] {
  return state.sessions.filter(
    (session) => !session.closed && orderTaskIds(session.params) === undefined,
  );
}

function historySessions(): FakeSession[] {
  return liveHistorySessions().filter(
    (session) => session.params.taskIds.length === 0,
  );
}

function orderRefreshes(): RequestParams[] {
  return state.refreshes.filter((params) => orderTaskIds(params) !== undefined);
}

function historyRefreshes(): RequestParams[] {
  return state.refreshes.filter((params) => orderTaskIds(params) === undefined);
}

function sessionFor(ids: ReadonlyArray<string>): FakeSession | undefined {
  return state.sessions.find(
    (session) =>
      !session.closed &&
      orderTaskIds(session.params)?.length === ids.length &&
      orderTaskIds(session.params)?.every((id, index) => id === ids[index]),
  );
}

function deliver(session: FakeSession, next: OrganizationView): void {
  const frame = { kind: "snapshot", hasBinaryPayload: false, view: next };
  act(() => session.deliver.forEach((listener) => listener(frame)));
}

async function waitForActiveOrderSession(
  ids: ReadonlyArray<string>,
): Promise<FakeSession> {
  await waitFor(() =>
    expect(
      state.sessions.some(
        (session) =>
          !session.closed &&
          orderTaskIds(session.params)?.length === ids.length &&
          orderTaskIds(session.params)?.every((id, index) => id === ids[index]),
      ),
    ).toBe(true),
  );
  const session = sessionFor(ids);
  if (session === undefined) throw new Error("expected order session");
  return session;
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  queryClient.clear();
  state.sessions.length = 0;
  state.refreshes.length = 0;
  state.hostView.current = emptyView();
  state.binding.current = { hostId: "host-1", wsStreamClient: state.stream };
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
});

afterEach(() => {
  cleanup();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  queryClient.clear();
  vi.restoreAllMocks();
});

describe("organization bot order review regressions", () => {
  it("does not reopen or replay a settled ten-task chunk when later tasks open", async () => {
    enableBotOrderGate();
    const firstChunk = Array.from(
      { length: 10 },
      (_, index) => `task-a${index}`,
    );
    state.hostView.current = view([], [botOrder("task-a0", "0", [])]);
    for (const taskId of firstChunk) openTask(taskId);
    const ui = render(<Harness />);
    const original = await waitForActiveOrderSession(firstChunk);
    await waitFor(() =>
      expect(screen.getByTestId("order-a0").textContent).toBe(""),
    );

    deliver(original, view([], []));
    await waitFor(() =>
      expect(screen.getByTestId("order-a0").textContent).toBe("not served"),
    );

    act(() => {
      openTask("task-b0");
    });
    ui.rerender(<Harness />);
    act(() => {
      openTask("task-b1");
    });
    ui.rerender(<Harness />);

    expect(screen.getByTestId("order-a0").textContent).toBe("not served");
    expect(original.closed).toBe(false);
    expect(
      state.sessions.filter(
        (session) =>
          session !== original &&
          orderTaskIds(session.params)?.length === firstChunk.length &&
          orderTaskIds(session.params)?.every(
            (id, index) => id === firstChunk[index],
          ),
      ),
    ).toEqual([]);
    expect(
      state.refreshes.filter(
        (params) =>
          orderTaskIds(params)?.length === firstChunk.length &&
          orderTaskIds(params)?.every((id, index) => id === firstChunk[index]),
      ),
    ).toHaveLength(1);
  });

  it("clears served orders when the host confirms it has downgraded", async () => {
    enableBotOrderGate();
    openTask("task-a");
    openTask("task-b");
    state.hostView.current = view(
      [],
      [botOrder("task-a", "0", []), botOrder("task-b", "2", ["me:x"])],
    );
    render(<Harness />);
    const orderSession = await waitForActiveOrderSession(["task-a", "task-b"]);
    await waitFor(() =>
      expect(screen.getByTestId("order-a").textContent).toBe(""),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order-b").textContent).toBe("me:x"),
    );

    recordNegotiatedHostManifest("host-1", {
      "organization.read": { major: 1, minor: 1 },
      "organization.refresh": { major: 1, minor: 1 },
    });
    recordNegotiatedStreamMethodVersions(
      "host-1",
      new Map([["organization.subscribe", { major: 1, minor: 1 }]]),
    );
    await waitFor(() => expect(orderSession.closed).toBe(true));
    const history = historySessions().at(0);
    if (history === undefined) throw new Error("expected History session");
    deliver(history, view([definition("label", "Changed")], undefined));

    await waitFor(() =>
      expect(screen.getByTestId("catalog").textContent).toBe("Changed"),
    );
    expect(screen.getByTestId("order-a").textContent).toBe("not served");
    expect(screen.getByTestId("order-b").textContent).toBe("not served");
  });

  it("closes the final order session after all duplicate task tabs close", async () => {
    enableBotOrderGate();
    state.hostView.current = emptyView();
    const bTab = openTask("task-b");
    const aTab = openTask("task-a");
    const duplicateATab = useEpicCanvasStore.getState().duplicateTab(aTab);
    if (duplicateATab === null) throw new Error("expected duplicate task tab");
    syncTabStrip();
    render(<Harness />);
    await waitFor(() =>
      expect(
        liveOrderSessions().some((session) =>
          orderTaskIds(session.params)?.includes("task-a"),
        ),
      ).toBe(true),
    );

    act(() => {
      useEpicCanvasStore.getState().closeTab(bTab);
      syncTabStrip();
    });
    await waitFor(() =>
      expect(
        liveOrderSessions().some(
          (session) =>
            orderTaskIds(session.params)?.length === 1 &&
            orderTaskIds(session.params)?.[0] === "task-a",
        ),
      ).toBe(true),
    );
    act(() => {
      useEpicCanvasStore.getState().closeTab(aTab);
      syncTabStrip();
    });
    expect(
      liveOrderSessions().some((session) =>
        orderTaskIds(session.params)?.includes("task-a"),
      ),
    ).toBe(true);

    act(() => {
      useEpicCanvasStore.getState().closeTab(duplicateATab);
      syncTabStrip();
    });
    await waitFor(() =>
      expect(
        state.sessions
          .filter((session) => orderTaskIds(session.params)?.includes("task-a"))
          .every((session) => session.closed),
      ).toBe(true),
    );
  });

  it("does not warn about duplicate OrganizationOpenTask keys for duplicate tabs", async () => {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      const [first] = args;
      if (typeof first === "string") errors.push(first);
    });
    enableBotOrderGate();
    openTask("task-b");
    const aTab = openTask("task-a");
    const duplicateTab = useEpicCanvasStore.getState().duplicateTab(aTab);
    if (duplicateTab === null) throw new Error("expected duplicate task tab");
    syncTabStrip();
    render(<Harness />);

    await waitFor(() => {
      expect(
        liveOrderSessions().some((session) =>
          orderTaskIds(session.params)?.includes("task-a"),
        ),
      ).toBe(true);
      expect(
        liveHistorySessions().some((session) =>
          session.params.taskIds.includes("task-a"),
        ),
      ).toBe(true);
    });
    expect(
      errors.some((message) =>
        message.includes("Encountered two children with the same key"),
      ),
    ).toBe(false);
  });

  it("keeps served orders while negotiated capability is unknown", async () => {
    enableBotOrderGate();
    openTask("task-a");
    openTask("task-b");
    state.hostView.current = view(
      [],
      [botOrder("task-a", "0", []), botOrder("task-b", "2", ["me:x"])],
    );
    render(<Harness />);
    await waitForActiveOrderSession(["task-a", "task-b"]);
    await waitFor(() =>
      expect(screen.getByTestId("order-a").textContent).toBe(""),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order-b").textContent).toBe("me:x"),
    );

    resetNegotiatedManifests();
    resetNegotiatedStreamVersions();
    const history = historySessions().at(0);
    if (history === undefined) throw new Error("expected History session");
    deliver(history, view([definition("label", "Changed")], undefined));

    await waitFor(() =>
      expect(screen.getByTestId("catalog").textContent).toBe("Changed"),
    );
    expect(screen.getByTestId("order-a").textContent).toBe("");
    expect(screen.getByTestId("order-b").textContent).toBe("me:x");
  });

  it("sends exact account History and task order requests for two tasks", async () => {
    enableBotOrderGate();
    openTask("task-b");
    openTask("task-a");
    render(<Harness />);
    await waitFor(() => expect(historyRefreshes()).toHaveLength(2));
    await waitFor(() => expect(orderRefreshes()).toHaveLength(1));
    await waitFor(() => expect(liveHistorySessions()).toHaveLength(2));
    await waitFor(() => expect(liveOrderSessions()).toHaveLength(1));
    expect(
      historyRefreshes().sort((a, b) => a.taskIds.length - b.taskIds.length),
    ).toEqual([{ taskIds: [] }, { taskIds: ["task-a", "task-b"] }]);
    expect(
      liveHistorySessions()
        .map((s) => s.params)
        .sort((a, b) => a.taskIds.length - b.taskIds.length),
    ).toEqual([{ taskIds: [] }, { taskIds: ["task-a", "task-b"] }]);
    expect(orderRefreshes()).toEqual([
      { taskIds: ["task-a", "task-b"], botOrderTaskIds: ["task-a", "task-b"] },
    ]);
    expect(liveOrderSessions().map((s) => s.params)).toEqual([
      { taskIds: ["task-a", "task-b"], botOrderTaskIds: ["task-a", "task-b"] },
    ]);
  });

  it("requests a duplicated task once", async () => {
    enableBotOrderGate();
    const aTab = openTask("task-a");
    const duplicateTab = useEpicCanvasStore.getState().duplicateTab(aTab);
    if (duplicateTab === null) throw new Error("expected duplicate task tab");
    syncTabStrip();
    render(<Harness />);
    await waitFor(() =>
      expect(
        historyRefreshes().filter((p) => p.taskIds.includes("task-a")),
      ).toHaveLength(1),
    );
    await waitFor(() => expect(orderRefreshes()).toHaveLength(1));
    expect(
      historyRefreshes().filter((p) => p.taskIds.includes("task-a")),
    ).toEqual([{ taskIds: ["task-a"] }]);
    expect(orderRefreshes()).toEqual([
      { taskIds: ["task-a"], botOrderTaskIds: ["task-a"] },
    ]);
  });

  it("leaves subscriptions unchanged when one duplicate task tab closes", async () => {
    enableBotOrderGate();
    const aTab = openTask("task-a");
    const duplicateTab = useEpicCanvasStore.getState().duplicateTab(aTab);
    if (duplicateTab === null) throw new Error("expected duplicate task tab");
    openTask("task-b");
    render(<Harness />);
    await waitFor(() => expect(liveOrderSessions()).toHaveLength(1));
    await waitFor(() => expect(liveHistorySessions()).toHaveLength(2));
    const sessionCount = state.sessions.length;
    const refreshCount = state.refreshes.length;
    const closedFlags = state.sessions.map((s) => s.closed);

    act(() => {
      useEpicCanvasStore.getState().closeTab(duplicateTab);
      syncTabStrip();
    });
    expect(state.sessions).toHaveLength(sessionCount);
    expect(state.refreshes).toHaveLength(refreshCount);
    expect(state.sessions.map((s) => s.closed)).toEqual(closedFlags);
  });

  it("closes History and order chunks after the last duplicate task tab closes", async () => {
    enableBotOrderGate();
    const aTab = openTask("task-a");
    const duplicateTab = useEpicCanvasStore.getState().duplicateTab(aTab);
    if (duplicateTab === null) throw new Error("expected duplicate task tab");
    openTask("task-b");
    render(<Harness />);
    await waitFor(() => expect(liveOrderSessions()).toHaveLength(1));
    await waitFor(() => expect(liveHistorySessions()).toHaveLength(2));
    act(() => {
      useEpicCanvasStore.getState().closeTab(aTab);
      syncTabStrip();
    });
    act(() => {
      useEpicCanvasStore.getState().closeTab(duplicateTab);
      syncTabStrip();
    });
    await waitFor(() =>
      expect(
        state.sessions
          .filter((s) => s.params.taskIds.includes("task-a"))
          .every((s) => s.closed),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        state.sessions
          .filter((s) => orderTaskIds(s.params)?.includes("task-a"))
          .every((s) => s.closed),
      ).toBe(true),
    );
    expect(
      liveHistorySessions()
        .map((s) => s.params)
        .sort((a, b) => a.taskIds.length - b.taskIds.length),
    ).toEqual([{ taskIds: [] }, { taskIds: ["task-b"] }]);
    expect(liveOrderSessions().map((s) => s.params)).toEqual([
      { taskIds: ["task-b"], botOrderTaskIds: ["task-b"] },
    ]);
  });

  it("moves a reused tab from task-a to task-c subscriptions", async () => {
    enableBotOrderGate();
    const aTab = openTask("task-a");
    render(<Harness />);
    await waitFor(() =>
      expect(
        liveOrderSessions().some((s) =>
          orderTaskIds(s.params)?.includes("task-a"),
        ),
      ).toBe(true),
    );
    act(() => {
      useEpicCanvasStore.setState((current) => {
        const tab = current.tabsById[aTab];
        if (tab === undefined) return current;
        return {
          tabsById: {
            ...current.tabsById,
            [aTab]: { ...tab, epicId: "task-c" },
          },
        };
      });
      syncTabStrip();
    });
    await waitFor(() =>
      expect(
        liveHistorySessions().every(
          (s) => !s.params.taskIds.includes("task-a"),
        ),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(
        liveOrderSessions().every(
          (s) => !orderTaskIds(s.params)?.includes("task-a"),
        ),
      ).toBe(true),
    );
    expect(
      liveHistorySessions().some((s) => s.params.taskIds.includes("task-c")),
    ).toBe(true);
    expect(
      liveOrderSessions().some((s) =>
        orderTaskIds(s.params)?.includes("task-c"),
      ),
    ).toBe(true);
  });
});

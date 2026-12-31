import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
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
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

interface RequestParams {
  readonly taskIds: readonly string[];
  readonly botOrderTaskIds: readonly string[] | undefined;
}

type IncomingRequestParams =
  | { readonly taskIds: readonly string[] }
  | {
      readonly taskIds: readonly string[];
      readonly botOrderTaskIds: readonly string[];
    };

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
      refreshes.push({
        taskIds: [...params.taskIds],
        botOrderTaskIds:
          "botOrderTaskIds" in params ? [...params.botOrderTaskIds] : undefined,
      });
      return Promise.resolve(structuredClone(hostView.current));
    },
  };
  const sessions: FakeSession[] = [];
  const stream = {
    subscribe: (_method: string, params: IncomingRequestParams) => {
      const session: FakeSession = {
        params: {
          taskIds: [...params.taskIds],
          botOrderTaskIds:
            "botOrderTaskIds" in params
              ? [...params.botOrderTaskIds]
              : undefined,
        },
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
  pending: OrganizationView["pending"],
  botOrders: OrganizationView["botOrders"] | undefined,
): OrganizationView {
  return {
    catalog,
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: {},
    ready: true,
    authenticationRequired: false,
    pending,
    failures: [],
    ...(botOrders === undefined ? {} : { botOrders }),
  };
}

function emptyView(): OrganizationView {
  return view([], [], undefined);
}

function openTask(taskId: string): void {
  useEpicCanvasStore.getState().openEpicTab(taskId, taskId);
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

function enableBotOrderGate(subscribeMinor: number, unaryMinor: number): void {
  recordNegotiatedHostManifest("host-1", {
    "organization.read": { major: 1, minor: unaryMinor },
    "organization.refresh": { major: 1, minor: unaryMinor },
  });
  recordNegotiatedStreamMethodVersions(
    "host-1",
    new Map([["organization.subscribe", { major: 1, minor: subscribeMinor }]]),
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function OrderProbe() {
  const entries = useTaskBotOrder("task-a");
  const catalog = useOrganizationView(
    (current) => current?.catalog.map((item) => item.name).join(",") ?? "",
    Object.is,
  );
  return (
    <>
      <output data-testid="order">
        {entries === null ? "not served" : entries.join(",")}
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

function orderSessions(): FakeSession[] {
  return state.sessions.filter(
    (session) =>
      !session.closed && session.params.botOrderTaskIds !== undefined,
  );
}

function historySessions(): FakeSession[] {
  return state.sessions.filter(
    (session) =>
      !session.closed &&
      session.params.botOrderTaskIds === undefined &&
      session.params.taskIds.length === 0,
  );
}

function deliver(session: FakeSession, next: OrganizationView): void {
  const frame = { kind: "snapshot", hasBinaryPayload: false, view: next };
  act(() => session.deliver.forEach((listener) => listener(frame)));
}

async function waitForSessions(): Promise<void> {
  await waitFor(() => expect(state.sessions.length).toBeGreaterThan(0));
}

async function readyOrderSession(): Promise<FakeSession> {
  await waitFor(() => expect(orderSessions().length).toBeGreaterThan(0));
  await waitFor(() =>
    expect(
      state.refreshes.some((params) => params.botOrderTaskIds !== undefined),
    ).toBe(true),
  );
  const session = orderSessions().at(-1);
  if (session === undefined)
    throw new Error("expected an active order session");
  return session;
}

let invalidateQueries: MockInstance<QueryClient["invalidateQueries"]>;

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
  invalidateQueries = vi.spyOn(queryClient, "invalidateQueries");
});

afterEach(() => {
  cleanup();
  invalidateQueries.mockRestore();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  queryClient.clear();
});

describe("organization bot order subscriptions", () => {
  it("requests opted-in tasks separately from History and never opts in an empty task list", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    render(<Harness />);
    await waitFor(() => expect(orderSessions()).toHaveLength(1));
    await waitFor(() =>
      expect(
        state.refreshes.some(
          (params) =>
            params.botOrderTaskIds !== undefined &&
            params.botOrderTaskIds[0] === "task-a",
        ),
      ).toBe(true),
    );

    expect(orderSessions()[0].params).toEqual({
      taskIds: ["task-a"],
      botOrderTaskIds: ["task-a"],
    });
    expect(state.refreshes).toContainEqual({
      taskIds: ["task-a"],
      botOrderTaskIds: ["task-a"],
    });
    expect(
      historySessions().every(
        (session) => session.params.botOrderTaskIds === undefined,
      ),
    ).toBe(true);
    expect(
      state.refreshes.filter((params) => params.botOrderTaskIds === undefined),
    ).toContainEqual({ taskIds: [], botOrderTaskIds: undefined });
    expect(
      [
        ...state.refreshes,
        ...state.sessions.map((session) => session.params),
      ].every(
        (params) =>
          params.taskIds.length > 0 || params.botOrderTaskIds === undefined,
      ),
    ).toBe(true);
  });

  it("does not opt requests into orders when either negotiation gate is below version 1.2", async () => {
    for (const gate of [
      { subscribeMinor: 1, unaryMinor: 2 },
      { subscribeMinor: 2, unaryMinor: 1 },
    ]) {
      cleanup();
      queryClient.clear();
      state.sessions.length = 0;
      state.refreshes.length = 0;
      resetNegotiatedManifests();
      resetNegotiatedStreamVersions();
      enableBotOrderGate(gate.subscribeMinor, gate.unaryMinor);
      openTask("task-a");
      render(<Harness />);
      await waitForSessions();
      await waitFor(() => expect(state.refreshes.length).toBeGreaterThan(0));
      expect(orderSessions()).toEqual([]);
      expect(
        [
          ...state.refreshes,
          ...state.sessions.map((session) => session.params),
        ].every((params) => params.botOrderTaskIds === undefined),
      ).toBe(true);
    }
  });

  it("chunks twelve open tasks into bot order requests of ten and two", async () => {
    enableBotOrderGate(2, 2);
    for (let index = 0; index < 12; index++) openTask(`task-${index}`);
    render(<Harness />);
    await waitFor(() => expect(orderSessions()).toHaveLength(2));
    const requests = orderSessions().map((session) => session.params);
    expect(requests.map(({ taskIds }) => taskIds.length)).toEqual([10, 2]);
    expect(
      requests.every(
        (params) =>
          JSON.stringify(params.taskIds) ===
          JSON.stringify(params.botOrderTaskIds),
      ),
    ).toBe(true);
  });

  it("keeps an order when the empty History frame omits botOrders", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    render(<Harness />);
    await waitFor(() => expect(orderSessions()).toHaveLength(1));
    await waitFor(() => expect(historySessions().length).toBeGreaterThan(0));
    deliver(
      orderSessions()[0],
      view([], [], [{ taskId: "task-a", version: "3", entries: ["me:x"] }]),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("me:x"),
    );
    deliver(historySessions()[0], emptyView());
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("me:x"),
    );
  });

  it("clears a requested order when its order frame omits the task", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    render(<Harness />);
    const session = await readyOrderSession();
    deliver(
      session,
      view([], [], [{ taskId: "task-a", version: "3", entries: ["me:x"] }]),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("me:x"),
    );
    deliver(session, view([], [], []));
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("not served"),
    );
  });

  it("lists a task by the order this device was last served until it is served again", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    const before = render(<Harness />);
    deliver(
      await readyOrderSession(),
      view([], [], [{ taskId: "task-a", version: "3", entries: ["me:x"] }]),
    );
    before.unmount();
    queryClient.clear();

    render(<Harness />);
    expect(screen.getByTestId("order").textContent).toBe("me:x");
    const session = await readyOrderSession();
    // The computer has not read the order from the cloud yet.
    deliver(session, view([], [], []));
    expect(screen.getByTestId("order").textContent).toBe("me:x");
    deliver(
      session,
      view([], [], [{ taskId: "task-a", version: "4", entries: ["me:y"] }]),
    );
    expect(screen.getByTestId("order").textContent).toBe("me:y");
  });

  it("lists a task by the newest order it was served, not by an older one that came after it", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    const before = render(<Harness />);
    const session = await readyOrderSession();
    deliver(
      session,
      view([], [], [{ taskId: "task-a", version: "3", entries: ["me:x"] }]),
    );
    deliver(
      session,
      view([], [], [{ taskId: "task-a", version: "2", entries: ["me:old"] }]),
    );
    before.unmount();
    queryClient.clear();

    render(<Harness />);
    expect(screen.getByTestId("order").textContent).toBe("me:x");
  });

  it("forgets an order that is taken back, and one the person emptied", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    render(<Harness />);
    const session = await readyOrderSession();
    const served = view(
      [],
      [],
      [{ taskId: "task-a", version: "3", entries: ["me:x"] }],
    );
    deliver(session, served);
    deliver(session, view([], [], []));
    expect(screen.getByTestId("order").textContent).toBe("not served");
    deliver(session, served);
    deliver(
      session,
      view([], [], [{ taskId: "task-a", version: "4", entries: [] }]),
    );
    cleanup();
    queryClient.clear();

    render(<Harness />);
    expect(screen.getByTestId("order").textContent).toBe("not served");
  });

  it("leaves what another window kept of a task when another task's order changes", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    openTask("task-b");
    render(<Harness />);
    const session = await readyOrderSession();
    const served = (version: string, entries: string[]) =>
      view(
        [],
        [],
        [
          { taskId: "task-a", version: "2", entries: ["me:x"] },
          { taskId: "task-b", version, entries },
        ],
      );
    deliver(session, served("1", ["me:b"]));

    // The person emptied task-a's order in that window.
    const key = persistKey(STORE_KEYS.botOrderMemory);
    const newValue = JSON.stringify({ state: { orders: {} }, version: 1 });
    localStorage.setItem(key, newValue);
    act(() => {
      window.dispatchEvent(new StorageEvent("storage", { key, newValue }));
    });
    deliver(session, served("2", ["me:c"]));
    cleanup();
    queryClient.clear();

    render(<Harness />);
    expect(screen.getByTestId("order").textContent).toBe("not served");
  });

  it("ignores catalog changes on an order frame and retains the held order", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    render(<Harness />);
    const session = await readyOrderSession();
    deliver(
      session,
      view([], [], [{ taskId: "task-a", version: "3", entries: ["me:x"] }]),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("me:x"),
    );
    deliver(
      session,
      view([definition("new-label", "New label")], [], undefined),
    );
    expect(screen.getByTestId("catalog").textContent).toBe("");
    expect(screen.getByTestId("order").textContent).toBe("me:x");
  });

  it("treats an empty entry list as a served order", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    render(<Harness />);
    const session = await readyOrderSession();
    deliver(
      session,
      view([], [], [{ taskId: "task-a", version: "0", entries: [] }]),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe(""),
    );
  });

  it("does not let a bot order edit hold History invalidation", async () => {
    enableBotOrderGate(2, 2);
    openTask("task-a");
    render(<Harness />);
    await waitFor(() => expect(historySessions().length).toBeGreaterThan(0));
    await waitFor(() =>
      expect(
        state.refreshes.some(
          (params) =>
            params.botOrderTaskIds === undefined && params.taskIds.length === 0,
        ),
      ).toBe(true),
    );
    const session = historySessions().at(0);
    if (session === undefined)
      throw new Error("expected account-wide History session");
    const queryKey = hostQueryKeys.methodScope(
      "host-1",
      "organization.history",
    );
    invalidateQueries.mockClear();
    deliver(
      session,
      view(
        [definition("first", "First")],
        [{ commandIds: ["c1"], scope: "botOrder:task-a", status: "retrying" }],
        undefined,
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("catalog").textContent).toBe("First"),
    );
    deliver(
      session,
      view(
        [definition("first", "First"), definition("second", "Second")],
        [{ commandIds: ["c1"], scope: "botOrder:task-a", status: "retrying" }],
        undefined,
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("catalog").textContent).toBe("First,Second"),
    );
    await waitFor(() =>
      expect(invalidateQueries).toHaveBeenCalledWith({ queryKey }),
    );

    invalidateQueries.mockClear();
    deliver(session, view([definition("first", "First")], [], undefined));
    await waitFor(() =>
      expect(screen.getByTestId("catalog").textContent).toBe("First"),
    );
    invalidateQueries.mockClear();
    deliver(
      session,
      view(
        [definition("first", "First"), definition("third", "Third")],
        [{ commandIds: ["c2"], scope: "labels:task-a", status: "retrying" }],
        undefined,
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("catalog").textContent).toBe("First,Third"),
    );
    expect(invalidateQueries).not.toHaveBeenCalledWith({ queryKey });
  });
});

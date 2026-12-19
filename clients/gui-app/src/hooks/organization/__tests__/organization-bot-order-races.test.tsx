import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OrganizationView } from "@traycer/protocol/host/organization/contracts";
import type {
  LabelDefinition,
  TaskLabel,
} from "@traycer/protocol/host/organization/schemas";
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
import { useHostQuery } from "@/hooks/host/use-host-query";
import { useHostClient } from "@/lib/host";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";

type Params =
  | { readonly taskIds: readonly string[] }
  | {
      readonly taskIds: readonly string[];
      readonly botOrderTaskIds: readonly string[];
    };

interface Session {
  readonly params: Params;
  closed: boolean;
  readonly callbacks: ((frame: unknown) => void)[];
}

interface Held {
  readonly params: Params;
  readonly resolve: (view: OrganizationView) => void;
}

const state = vi.hoisted(() => {
  const identity = { hostId: "host-1", userId: "user-1" };
  const hostView: { current: OrganizationView | null } = { current: null };
  const sessions: Session[] = [];
  const refreshParams: Params[] = [];
  const held: Held[] = [];
  const holdOrder = { current: false };
  const holdHistory = { current: false };
  const binding: {
    current: {
      readonly hostId: string;
      readonly wsStreamClient: unknown;
    } | null;
  } = { current: null };
  const makeStream = () => ({
    subscribe: (_method: string, params: Params) => {
      const session: Session = {
        params: structuredClone(params),
        closed: false,
        callbacks: [],
      };
      sessions.push(session);
      return {
        onServerFrame: (callback: (frame: unknown) => void) =>
          session.callbacks.push(callback),
        close: () => {
          session.closed = true;
        },
      };
    },
    subscribeAvailabilityRecovered: (_listener: () => void) => () => undefined,
  });
  const stream = makeStream();
  const client = {
    getActiveHostId: () => identity.hostId,
    getRequestContextUserId: () => identity.userId,
    onChange: () => () => undefined,
    requestWithSignal: (
      method: string,
      params: Params,
    ): Promise<OrganizationView> => {
      if (method !== "organization.refresh" || hostView.current === null)
        return Promise.reject(new Error(`unexpected request ${method}`));
      const copied = structuredClone(params);
      refreshParams.push(copied);
      const shouldHold =
        "botOrderTaskIds" in copied ? holdOrder.current : holdHistory.current;
      if (shouldHold) {
        if ("botOrderTaskIds" in copied) holdOrder.current = false;
        return new Promise<OrganizationView>((resolve) =>
          held.push({ params: copied, resolve }),
        );
      }
      return Promise.resolve(structuredClone(hostView.current));
    },
  };
  return {
    identity,
    hostView,
    sessions,
    refreshParams,
    held,
    holdOrder,
    holdHistory,
    binding,
    stream,
    makeStream,
    client,
  };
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
      {
        getState: () => snapshot,
        subscribe: () => () => undefined,
      },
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

function label(labelId: string, name: string): LabelDefinition {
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

function taskLabel(labelId: string, name: string): TaskLabel {
  return { ...label(labelId, name), assignmentId: `${labelId}-assignment` };
}

function view(
  labels: TaskLabel[],
  botOrders: OrganizationView["botOrders"] | undefined,
): OrganizationView {
  return {
    catalog: labels.map(
      ({ labelId, ownerId, kind, systemKey, name, color, version }) => ({
        labelId,
        ownerId,
        kind,
        systemKey,
        name,
        color,
        version,
      }),
    ),
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: { "task-a": { labels, removed: [] } },
    ready: true,
    authenticationRequired: false,
    pending: [],
    failures: [],
    ...(botOrders === undefined ? {} : { botOrders }),
  };
}

function syncTabs(): void {
  const refs = useEpicCanvasStore
    .getState()
    .openTabOrder.map((id) => ({ kind: "epic" as const, id }));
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

function openTask(): void {
  useEpicCanvasStore.getState().openEpicTab("task-a", "task-a");
  syncTabs();
}

function enableGate(subscribeMinor: number): void {
  recordNegotiatedHostManifest("host-1", {
    "organization.read": { major: 1, minor: 2 },
    "organization.refresh": { major: 1, minor: 2 },
  });
  recordNegotiatedStreamMethodVersions(
    "host-1",
    new Map([["organization.subscribe", { major: 1, minor: subscribeMinor }]]),
  );
}

function Probe() {
  const order = useTaskBotOrder("task-a");
  const labels = useOrganizationView(
    (current) =>
      current?.taskLabels["task-a"]?.labels
        .map((item) => item.name)
        .join(",") ?? "",
    Object.is,
  );
  return (
    <>
      <output data-testid="order">
        {order === null ? "not served" : order.join(",")}
      </output>
      <output data-testid="labels">{labels}</output>
    </>
  );
}

function ActiveHistoryRefetchProbe(props: { readonly onFetch: () => void }) {
  useQuery(
    queryOptions({
      queryKey: [
        ...hostQueryKeys.methodScope("host-1", "organization.history"),
        "active-history-refetch-probe",
      ],
      queryFn: () => {
        props.onFetch();
        return Promise.resolve("history");
      },
      staleTime: Infinity,
    }),
  );
  return null;
}

function OrderRefreshCompletionProbe() {
  const { dataUpdatedAt } = useHostQuery({
    client: useHostClient(),
    method: "organization.refresh",
    params: { taskIds: ["task-a"], botOrderTaskIds: ["task-a"] },
    cacheKeyIdentity: ["user-1"],
    options: { enabled: false },
  });
  return (
    <output data-testid="order-refresh-updated-at">{dataUpdatedAt}</output>
  );
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});
let historyFetches = 0;

function Harness() {
  return (
    <QueryClientProvider client={queryClient}>
      <OrganizationProvider>
        <Probe />
        <ActiveHistoryRefetchProbe
          onFetch={() => {
            historyFetches += 1;
          }}
        />
        <OrderRefreshCompletionProbe />
      </OrganizationProvider>
    </QueryClientProvider>
  );
}

function orderRefreshTimestamp(): number {
  return Number(screen.getByTestId("order-refresh-updated-at").textContent);
}

async function waitForOrderRefreshAfter(timestamp: number): Promise<void> {
  await waitFor(() =>
    expect(orderRefreshTimestamp()).toBeGreaterThan(timestamp),
  );
}

function orderSession(fromEnd: boolean): Session | undefined {
  const sessions = state.sessions.filter(
    (session) => !session.closed && "botOrderTaskIds" in session.params,
  );
  return fromEnd ? sessions.at(-1) : sessions[0];
}

function historyTaskSession(): Session | undefined {
  return state.sessions.find(
    (session) =>
      !session.closed &&
      !("botOrderTaskIds" in session.params) &&
      session.params.taskIds.includes("task-a"),
  );
}

function deliver(session: Session, next: OrganizationView): void {
  const frame = { kind: "snapshot", hasBinaryPayload: false, view: next };
  act(() => session.callbacks.forEach((callback) => callback(frame)));
}

function releaseHeldOrder(): void {
  const held = state.held.find((item) => "botOrderTaskIds" in item.params);
  if (held === undefined) throw new Error("expected held bot-order refresh");
  act(() =>
    held.resolve(view([], [{ taskId: "task-a", version: "0", entries: [] }])),
  );
}

beforeEach(() => {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  queryClient.clear();
  state.sessions.length = 0;
  state.refreshParams.length = 0;
  state.held.length = 0;
  state.holdOrder.current = false;
  state.holdHistory.current = false;
  state.hostView.current = view([], []);
  state.binding.current = { hostId: "host-1", wsStreamClient: state.stream };
  historyFetches = 0;
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("organization bot-order answer races", () => {
  it("does not let a late order refresh replace label edits or refetch History", async () => {
    enableGate(2);
    openTask();
    state.hostView.current = view(
      [],
      [{ taskId: "task-a", version: "0", entries: [] }],
    );
    state.holdOrder.current = true;
    render(<Harness />);
    await waitFor(() => expect(historyFetches).toBeGreaterThan(0));
    const fetchesBeforeEdit = historyFetches;
    await waitFor(() =>
      expect(state.held.some((item) => "botOrderTaskIds" in item.params)).toBe(
        true,
      ),
    );
    await waitFor(() => expect(historyTaskSession()).toBeDefined());
    const session = historyTaskSession();
    if (session === undefined) throw new Error("expected task label session");
    deliver(session, view([], []));
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe(""),
    );
    deliver(session, view([taskLabel("urgent", "Urgent")], []));
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe("Urgent"),
    );
    await waitFor(() => expect(historyFetches).toBe(fetchesBeforeEdit + 1));

    const priorRefreshTimestamp = orderRefreshTimestamp();
    releaseHeldOrder();
    await waitForOrderRefreshAfter(priorRefreshTimestamp);
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe(""),
    );
    expect(screen.getByTestId("labels").textContent).toBe("Urgent");
    expect(historyFetches).toBe(fetchesBeforeEdit + 1);
  });

  it("keeps stream precedence across a same-peer stream replacement", async () => {
    enableGate(2);
    openTask();
    state.hostView.current = view(
      [],
      [{ taskId: "task-a", version: "0", entries: [] }],
    );
    state.holdOrder.current = true;
    const ui = render(<Harness />);
    await waitFor(() =>
      expect(state.held.some((item) => "botOrderTaskIds" in item.params)).toBe(
        true,
      ),
    );
    const first = orderSession(false);
    if (first === undefined) throw new Error("expected initial order session");
    deliver(first, view([], []));
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("not served"),
    );

    state.binding.current = {
      hostId: "host-1",
      wsStreamClient: state.makeStream(),
    };
    ui.rerender(<Harness />);
    await waitFor(() => expect(first.closed).toBe(true));
    await waitFor(() => expect(orderSession(true)).toBeDefined());
    const priorRefreshTimestamp = orderRefreshTimestamp();
    releaseHeldOrder();
    await waitForOrderRefreshAfter(priorRefreshTimestamp);
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("not served"),
    );
    const replacement = orderSession(true);
    if (replacement === undefined)
      throw new Error("expected replacement order session");
    deliver(replacement, view([], undefined));
    expect(screen.getByTestId("order").textContent).toBe("not served");
  });

  it("keeps stream precedence through a 1.1 to 1.2 recovery", async () => {
    enableGate(2);
    openTask();
    state.hostView.current = view(
      [],
      [{ taskId: "task-a", version: "0", entries: [] }],
    );
    state.holdOrder.current = true;
    const ui = render(<Harness />);
    await waitFor(() =>
      expect(state.held.some((item) => "botOrderTaskIds" in item.params)).toBe(
        true,
      ),
    );
    const first = orderSession(false);
    if (first === undefined) throw new Error("expected initial order session");
    deliver(first, view([], []));
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("not served"),
    );

    recordNegotiatedStreamMethodVersions(
      "host-1",
      new Map([["organization.subscribe", { major: 1, minor: 1 }]]),
    );
    await waitFor(() => expect(first.closed).toBe(true));
    recordNegotiatedStreamMethodVersions(
      "host-1",
      new Map([["organization.subscribe", { major: 1, minor: 2 }]]),
    );
    ui.rerender(<Harness />);
    await waitFor(() => expect(orderSession(true)).toBeDefined());
    const priorRefreshTimestamp = orderRefreshTimestamp();
    releaseHeldOrder();
    await waitForOrderRefreshAfter(priorRefreshTimestamp);
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("not served"),
    );
  });

  it("holds an order answer until the first ordinary view arrives", async () => {
    enableGate(2);
    openTask();
    state.holdHistory.current = true;
    state.hostView.current = view(
      [],
      [{ taskId: "task-a", version: "0", entries: ["me:x"] }],
    );
    render(<Harness />);
    await waitFor(() =>
      expect(
        state.held.some((item) => !("botOrderTaskIds" in item.params)),
      ).toBe(true),
    );
    const order = orderSession(false);
    if (order === undefined) throw new Error("expected order session");
    deliver(
      order,
      view([], [{ taskId: "task-a", version: "0", entries: ["me:x"] }]),
    );
    const heldHistory = state.held.find(
      (item) => !("botOrderTaskIds" in item.params),
    );
    if (heldHistory === undefined)
      throw new Error("expected held History refresh");
    act(() => heldHistory.resolve(view([], [])));
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("me:x"),
    );
  });
});

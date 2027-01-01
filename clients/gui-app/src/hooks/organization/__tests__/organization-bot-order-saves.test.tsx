import {
  QueryClient,
  QueryClientProvider,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  OrganizationCommand,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import type { TaskLabel } from "@traycer/protocol/host/organization/schemas";
import {
  HostRpcError,
  HostTransportFailureError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { markRequestNotSent } from "@traycer/protocol/host-transport/remote/rpc-types";
import {
  recordNegotiatedHostManifest,
  resetNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import {
  recordNegotiatedStreamMethodVersions,
  resetNegotiatedStreamVersions,
} from "@traycer-clients/shared/host-transport/negotiated-stream-version-registry";
import { OrganizationProvider } from "@/hooks/organization/organization-provider";
import { HOST_UNKNOWN_OUTCOME_NOTICE } from "@/lib/host/host-write-outcome";
import {
  useOrganization,
  useOrganizationView,
} from "@/hooks/organization/organization-context";
import {
  useTaskBotOrder,
  useTaskBotOrderEdit,
  useTaskBotOrderPending,
  useTaskBotsOrdering,
  useChooseTaskBotsOrdering,
  BOT_ORDER_CONFLICT_MESSAGE,
} from "@/hooks/organization/organization-bot-orders";
import {
  BotOrderEditsContext,
  heldBotOrder,
  type BotOrderSave,
} from "@/hooks/organization/organization-bot-order-edits";
import { persistKey, STORE_KEYS } from "@/lib/persist";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  DEFAULT_LAYOUT_SNAPSHOT,
  useLayoutStore,
} from "@/stores/layout/layout-store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import {
  rememberBotOrders,
  useRememberedBotOrder,
} from "@/stores/task-bots/bot-order-memory-store";
import { toast } from "sonner";

const TASK_ID = "task-a";
const TASK_B_ID = "task-b";
const HOST_ID = "host-1";
const USER_ID = "user-1";
const SERVED_ENTRIES = ["me:a", "t:b"];
const NEW_ENTRIES = ["me:b", "t:a"];
const CLOUD_ENTRIES = ["t:c", "me:d"];
const TASK_B_ENTRIES = ["me:b-initial"];
const TASK_B_STREAM_ENTRIES = ["me:b-stream"];
const BY_NAME = { field: "name", direction: "asc" } as const;
const BY_NAME_REVERSED = { field: "name", direction: "desc" } as const;
const noSubscription = (): (() => void) => () => undefined;
const openTabByTask = new Map<string, string>();

interface StreamSession {
  readonly params: {
    readonly taskIds: readonly string[];
    readonly botOrderTaskIds?: readonly string[];
  };
  closed: boolean;
  readonly callbacks: ((frame: unknown) => void)[];
}

interface CommandCall {
  readonly params: unknown;
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: unknown) => void;
}

interface DeferredRefresh {
  readonly resolve: (value: unknown) => void;
}

const state = vi.hoisted(() => {
  const identity = { hostId: "host-1", userId: "user-1" };
  const hostView: { current: unknown } = { current: null };
  const sessions: StreamSession[] = [];
  const refreshes: { readonly method: string; readonly params: unknown }[] = [];
  const deferredRefreshes: DeferredRefresh[] = [];
  const holdNextBotOrderRefresh = { current: false };
  const routeToPool = { current: false };
  const failNextBotOrderRefresh = { current: false };
  const commands: CommandCall[] = [];
  const lastSave: { current: BotOrderSave | null } = { current: null };
  // The task's order and ordering at each commit of the probe.
  const drawn: string[] = [];
  const secondSave: { current: BotOrderSave | null } = { current: null };
  const historyFetches = (() => {
    let count = 0;
    return {
      read: () => count,
      increment: () => {
        count += 1;
      },
      reset: () => {
        count = 0;
      },
    };
  })();
  const makeStream = () => ({
    subscribe: (_method: string, params: StreamSession["params"]) => {
      const session: StreamSession = {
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
  const refresh = (method: string, params: unknown): Promise<unknown> => {
    refreshes.push({ method, params: structuredClone(params) });
    if (method !== "organization.refresh" || hostView.current === null)
      return Promise.reject(new Error(`unexpected request ${method}`));
    if (
      failNextBotOrderRefresh.current &&
      typeof params === "object" &&
      params !== null &&
      "botOrderTaskIds" in params
    ) {
      failNextBotOrderRefresh.current = false;
      return Promise.reject(new Error("refresh transport failed"));
    }
    if (
      holdNextBotOrderRefresh.current &&
      typeof params === "object" &&
      params !== null &&
      "botOrderTaskIds" in params
    ) {
      holdNextBotOrderRefresh.current = false;
      return new Promise<unknown>((resolve) =>
        deferredRefreshes.push({ resolve }),
      );
    }
    return Promise.resolve(structuredClone(hostView.current));
  };
  const client = {
    getActiveHostId: () => identity.hostId,
    getRequestContextUserId: () => identity.userId,
    onChange: () => () => undefined,
    requestWithSignal: (method: string, params: unknown) =>
      refresh(method, params),
    request: (method: string, params: unknown) => {
      if (method !== "organization.command") return refresh(method, params);
      return new Promise<unknown>((resolve, reject) =>
        commands.push({ params, resolve, reject }),
      );
    },
  };
  const binding: {
    current: {
      readonly hostId: string;
      readonly wsStreamClient: unknown;
    } | null;
  } = { current: null };
  return {
    identity,
    hostView,
    sessions,
    refreshes,
    deferredRefreshes,
    holdNextBotOrderRefresh,
    routeToPool,
    failNextBotOrderRefresh,
    commands,
    lastSave,
    drawn,
    secondSave,
    historyFetches,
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
vi.mock("@/lib/host/app-serving-decision", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/host/app-serving-decision")>();
  return {
    ...actual,
    readServingTierHostId: (
      method: string,
      callerHostId: string | null,
      _selectedHostId: string | null,
      _params: unknown,
    ) =>
      method === "organization.command" && state.routeToPool.current
        ? "pool"
        : callerHostId,
  };
});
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
vi.mock("@/components/organization/organization-dialogs", () => ({
  OrganizationDialogHost: () => null,
}));
vi.mock("@/lib/epic-selectors", async (load) => {
  const actual = await load<typeof import("@/lib/epic-selectors")>();
  return { ...actual, useRegisteredEpicLocalHome: () => false };
});

function view(
  botOrders: OrganizationView["botOrders"] | undefined,
  options: {
    readonly pending?: OrganizationView["pending"];
    readonly failures?: OrganizationView["failures"];
    readonly labels?: ReadonlyArray<TaskLabel>;
    readonly historyInvalidation?: string;
  },
): OrganizationView {
  const labels = options.labels ?? [];
  const taskLabelStates: OrganizationView["taskLabels"] =
    labels.length === 0
      ? {}
      : { [TASK_ID]: { labels: [...labels], removed: [] } };
  return {
    catalog: [],
    groups: { version: "0", groups: [], memberships: [] },
    appearances: [],
    taskLabels: taskLabelStates,
    ready: true,
    authenticationRequired: false,
    pending: options.pending ?? [],
    failures: options.failures ?? [],
    ...(options.historyInvalidation === undefined
      ? {}
      : { historyInvalidation: options.historyInvalidation }),
    ...(botOrders === undefined ? {} : { botOrders }),
  };
}

function order(entries: ReadonlyArray<string>, version: string) {
  return orderFor(TASK_ID, entries, version);
}

function orderFor(
  taskId: string,
  entries: ReadonlyArray<string>,
  version: string,
) {
  return { taskId, version, entries: [...entries] };
}

function syncTabs(activeTabId: string | undefined): void {
  const refs = useEpicCanvasStore
    .getState()
    .openTabOrder.map((id) => ({ kind: "epic" as const, id }));
  let activeItemId: string | null;
  if (activeTabId !== undefined) {
    activeItemId = tabItemId({ kind: "epic", id: activeTabId });
  } else if (refs.length === 0) {
    activeItemId = null;
  } else {
    activeItemId = tabItemId(refs[refs.length - 1]);
  }
  useTabsStore.setState({
    items: refs.map((ref) => ({
      kind: "tab" as const,
      id: tabItemId(ref),
      ref,
    })),
    stripOrder: refs,
    activeItemId,
    systemTabs: { history: null, settings: null },
  });
}

function openTask(taskId: string): void {
  const current = useEpicCanvasStore.getState();
  const tabId =
    openTabByTask.get(taskId) ?? current.openEpicTab(taskId, taskId);
  openTabByTask.set(taskId, tabId);
  current.setActiveTab(tabId);
  syncTabs(tabId);
}

function activeEpicId(): string | null {
  const active = useTabsStore
    .getState()
    .items.find((item) => item.id === useTabsStore.getState().activeItemId);
  return active?.kind === "tab"
    ? (useEpicCanvasStore.getState().tabsById[active.ref.id]?.epicId ?? null)
    : null;
}

function enableGate(options: {
  readonly read?: number;
  readonly subscribe?: number;
  readonly command?: number;
}): void {
  recordNegotiatedHostManifest(HOST_ID, {
    "organization.read": { major: 1, minor: options.read ?? 2 },
    "organization.refresh": { major: 1, minor: options.read ?? 2 },
    "organization.command": { major: 1, minor: options.command ?? 1 },
  });
  recordNegotiatedStreamMethodVersions(
    HOST_ID,
    new Map([
      ["organization.subscribe", { major: 1, minor: options.subscribe ?? 2 }],
    ]),
  );
}

function drawnAs(entries: ReadonlyArray<string>, ordering: string): string {
  return `${entries.join(",")} in ${ordering}`;
}

function Probe() {
  const organization = useOrganization();
  const entries = useTaskBotOrder(TASK_ID);
  const taskBEntries = useTaskBotOrder(TASK_B_ID);
  const edit = useTaskBotOrderEdit(TASK_ID);
  const lastUsableEdit = useRef(edit);
  useEffect(() => {
    if (edit !== null) lastUsableEdit.current = edit;
  }, [edit]);
  const pending = useTaskBotOrderPending(TASK_ID);
  const orderingDetail = useTaskBotsOrdering(TASK_ID);
  const ordering = orderingDetail?.field ?? "custom";
  const chooseOrdering = useChooseTaskBotsOrdering(TASK_ID);
  useLayoutEffect(() => {
    state.drawn.push(drawnAs(entries ?? [], ordering));
  });
  const labels = useOrganizationView(
    (current) =>
      current?.taskLabels[TASK_ID]?.labels
        .map((label) => label.name)
        .join(",") ?? "",
    Object.is,
  );
  const edits = use(BotOrderEditsContext)?.edits ?? null;
  const held = useSyncExternalStore(edits?.subscribe ?? noSubscription, () =>
    edits === null ? null : heldBotOrder(edits.getSnapshot(), TASK_ID),
  );
  return (
    <>
      <output data-testid="order">
        {entries === null ? "not served" : entries.join(",")}
      </output>
      <output data-testid="order-task-b">
        {taskBEntries === null ? "not served" : taskBEntries.join(",")}
      </output>
      <output data-testid="edit">
        {edit === null
          ? "disabled"
          : `${edit.version}:${edit.entries.join(",")}`}
      </output>
      <output data-testid="pending">{pending ?? "none"}</output>
      <output data-testid="labels">{labels}</output>
      <output data-testid="held">{held?.join(",") ?? "none"}</output>
      <output data-testid="ordering">{ordering}</output>
      <output data-testid="ordering-detail">
        {orderingDetail === null
          ? "custom"
          : `${orderingDetail.field}-${orderingDetail.direction}`}
      </output>
      <button
        onClick={() => {
          void organization
            ?.command({
              kind: "labels",
              taskId: TASK_ID,
              operations: [{ operation: "attach", labelId: "label-1" }],
            })
            .catch(() => undefined);
        }}
      >
        attach label
      </button>
      <button onClick={() => chooseOrdering(BY_NAME_REVERSED)}>
        choose reverse name
      </button>
      <button
        onClick={() => {
          edit?.save(
            { version: edit.version, entries: edit.entries },
            NEW_ENTRIES,
            true,
          );
        }}
      >
        save sorted drop
      </button>
      <button
        onClick={() => {
          state.lastSave.current =
            edit?.save(
              { version: edit.version, entries: edit.entries },
              NEW_ENTRIES,
              false,
            ) ?? null;
        }}
      >
        save order
      </button>
      <button
        onClick={() => {
          const usable = lastUsableEdit.current;
          state.secondSave.current =
            usable?.save(
              { version: usable.version, entries: usable.entries },
              NEW_ENTRIES,
              false,
            ) ?? null;
        }}
      >
        save order again
      </button>
    </>
  );
}

function ActiveHistoryProbe() {
  useQuery(
    queryOptions({
      queryKey: [
        ...hostQueryKeys.methodScope(HOST_ID, "organization.history"),
        "bot-order-history",
      ],
      queryFn: () => {
        state.historyFetches.increment();
        return Promise.resolve("history");
      },
      staleTime: Infinity,
    }),
  );
  return null;
}

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function Harness() {
  return (
    <QueryClientProvider client={queryClient}>
      <OrganizationProvider>
        <Probe />
        <ActiveHistoryProbe />
      </OrganizationProvider>
    </QueryClientProvider>
  );
}

function orderSession(): StreamSession | undefined {
  return state.sessions.find(
    (session) => !session.closed && "botOrderTaskIds" in session.params,
  );
}

function botOrderRefreshQuery() {
  return queryClient
    .getQueryCache()
    .findAll()
    .find((query) => {
      const params = query.queryKey.at(-2);
      return (
        query.queryKey.includes("organization.refresh") &&
        typeof params === "object" &&
        params !== null &&
        "botOrderTaskIds" in params &&
        Array.isArray(params.botOrderTaskIds) &&
        params.botOrderTaskIds.includes(TASK_B_ID)
      );
    });
}

function ordinarySession(): StreamSession | undefined {
  return state.sessions.find(
    (session) =>
      !session.closed &&
      !("botOrderTaskIds" in session.params) &&
      session.params.taskIds.includes(TASK_ID),
  );
}

/** The frame reaches the stream's readers; the page commits it later. */
function emit(session: StreamSession, next: OrganizationView): void {
  const frame = { kind: "snapshot", hasBinaryPayload: false, view: next };
  session.callbacks.forEach((callback) => callback(frame));
}

function deliver(session: StreamSession, next: OrganizationView): void {
  act(() => emit(session, next));
}

function lastCommand(): CommandCall {
  const call = state.commands.at(-1);
  if (call === undefined)
    throw new Error("expected an organization command request");
  return call;
}

function botOrderRefreshes(): ReadonlyArray<unknown> {
  return state.refreshes
    .filter((entry) => entry.method === "organization.refresh")
    .map((entry) => entry.params)
    .filter(
      (params) =>
        typeof params === "object" &&
        params !== null &&
        "botOrderTaskIds" in params,
    );
}

function resolveNextBotOrderRefresh(answer: OrganizationView): void {
  const deferred = state.deferredRefreshes.shift();
  if (deferred === undefined)
    throw new Error("expected a held bot-order refresh");
  act(() => deferred.resolve(structuredClone(answer)));
}

async function expectOrderRefreshForTaskAfter(
  previousCount: number,
): Promise<void> {
  await waitFor(() => {
    const later = botOrderRefreshes().slice(previousCount);
    expect(
      later.some(
        (params) =>
          typeof params === "object" &&
          params !== null &&
          "botOrderTaskIds" in params &&
          Array.isArray(params.botOrderTaskIds) &&
          params.botOrderTaskIds.includes(TASK_ID),
      ),
    ).toBe(true);
  });
}

function conflictToast(message: string): void {
  expect(toast.warning).toHaveBeenCalledWith(
    "Organization changed elsewhere. Your pending edits were discarded.",
    { description: message },
  );
}

function failureFor(
  commandId: string,
  message: string,
): OrganizationView["failures"][number] {
  return {
    commandIds: [commandId],
    scope: `botOrder:${TASK_ID}`,
    reason: "conflict",
    message,
  };
}

function taskLabel(name: string): TaskLabel {
  const id = name.toLowerCase().replaceAll(" ", "-");
  return {
    ownerId: USER_ID,
    labelId: id,
    kind: "custom",
    systemKey: null,
    name,
    color: "#112233",
    version: "1",
    assignmentId: `${id}-assignment`,
  };
}

async function renderTask(initial: OrganizationView): Promise<void> {
  enableGate({});
  state.hostView.current = initial;
  openTask(TASK_ID);
  render(<Harness />);
  await waitFor(() =>
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    ),
  );
  await waitFor(() => expect(orderSession()).toBeDefined());
}

async function renderTaskWithSecondTask(
  initial: OrganizationView,
): Promise<void> {
  enableGate({});
  state.hostView.current = initial;
  openTask(TASK_ID);
  openTask(TASK_B_ID);
  openTask(TASK_ID);
  render(<Harness />);
  await waitFor(() =>
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    ),
  );
  await waitFor(() =>
    expect(screen.getByTestId("order-task-b").textContent).toBe(
      TASK_B_ENTRIES.join(","),
    ),
  );
  await waitFor(() => expect(orderSession()).toBeDefined());
}

/** The task's order as a window draws it that has only what was saved here. */
function orderAfterRestart(): ReadonlyArray<string> | null {
  const key = persistKey(STORE_KEYS.botOrderMemory);
  act(() => {
    window.dispatchEvent(
      new StorageEvent("storage", {
        key,
        newValue: localStorage.getItem(key),
      }),
    );
  });
  return renderHook(() => useTaskBotOrder(TASK_ID)).result.current;
}

const originalClient = state.client;

function resetFixture(): void {
  state.client = originalClient;
  // Sonner keeps its toasts for the whole file.
  toast.dismiss();
  openTabByTask.clear();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  queryClient.clear();
  rememberBotOrders(
    "user-1",
    [TASK_ID, TASK_B_ID].map((taskId) => ({ taskId, entries: [] })),
    undefined,
  );
  state.sessions.length = 0;
  state.refreshes.length = 0;
  state.deferredRefreshes.length = 0;
  state.holdNextBotOrderRefresh.current = false;
  state.routeToPool.current = false;
  state.failNextBotOrderRefresh.current = false;
  state.commands.length = 0;
  state.lastSave.current = null;
  state.drawn.length = 0;
  const choices = { ...useLeftPanelStore.getState().botsOrderingByEpicId };
  delete choices[TASK_ID];
  useLeftPanelStore.setState({ botsOrderingByEpicId: choices });
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  state.secondSave.current = null;
  state.historyFetches.reset();
  state.hostView.current = view([order(SERVED_ENTRIES, "3")], {});
  state.binding.current = { hostId: HOST_ID, wsStreamClient: state.stream };
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
}

beforeEach(() => {
  resetFixture();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  queryClient.clear();
  useLayoutStore.setState({ ...DEFAULT_LAYOUT_SNAPSHOT });
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("organization bot-order provider saves", () => {
  it("keeps an untouched task on its layout sort when a later hand order arrives", async () => {
    useLayoutStore.setState({
      ...DEFAULT_LAYOUT_SNAPSHOT,
      arrangement: {
        ...DEFAULT_LAYOUT_SNAPSHOT.arrangement,
        botsOrdering: BY_NAME_REVERSED,
      },
    });
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    await waitFor(() => expect(read("order")).toBe(SERVED_ENTRIES.join(",")));
    expect(read("ordering-detail")).toBe("name-desc");

    deliverOrders([order(CLOUD_ENTRIES, "4")]);

    await waitFor(() => expect(read("order")).toBe(CLOUD_ENTRIES.join(",")));
    expect(read("ordering-detail")).toBe("name-desc");
    expect(storedOrdering()).toBeUndefined();
  });

  it("gates edits by negotiated support, pending work, and confirmed order answers", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    expect(screen.getByTestId("edit").textContent).toBe(
      `3:${SERVED_ENTRIES.join(",")}`,
    );

    recordNegotiatedHostManifest(HOST_ID, {
      "organization.read": { major: 1, minor: 2 },
      "organization.refresh": { major: 1, minor: 2 },
      "organization.command": { major: 1, minor: 0 },
    });
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe("disabled"),
    );
    enableGate({ read: 2, command: 1 });
    recordNegotiatedHostManifest(HOST_ID, {
      "organization.read": { major: 1, minor: 1 },
      "organization.refresh": { major: 1, minor: 1 },
      "organization.command": { major: 1, minor: 1 },
    });
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe("disabled"),
    );
    enableGate({});
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `3:${SERVED_ENTRIES.join(",")}`,
      ),
    );

    const ordinary = ordinarySession();
    if (ordinary === undefined)
      throw new Error("expected ordinary organization stream");
    deliver(
      ordinary,
      view(undefined, {
        pending: [
          { commandIds: ["other"], scope: "botOrder:task-a", status: "queued" },
        ],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe("disabled"),
    );
    expect(screen.getByTestId("pending").textContent).toBe("queued");
    deliver(ordinary, view(undefined, {}));
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).not.toBe("disabled"),
    );

    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    deliver(orders, view(undefined, {}));
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe("disabled"),
    );
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    );
    deliver(orders, view([order(SERVED_ENTRIES, "3")], {}));
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `3:${SERVED_ENTRIES.join(",")}`,
      ),
    );
  });

  it("keeps the sending lock across task switches and releases after one pool read", async () => {
    state.routeToPool.current = true;
    await renderTaskWithSecondTask(
      view(
        [order(SERVED_ENTRIES, "3"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {},
      ),
    );
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(screen.getByTestId("order").textContent).toBe(NEW_ENTRIES.join(","));

    act(() => openTask(TASK_B_ID));
    await waitFor(() => expect(activeEpicId()).toBe(TASK_B_ID));
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    act(() => openTask(TASK_ID));
    await waitFor(() => expect(activeEpicId()).toBe(TASK_ID));
    expect(screen.getByTestId("edit").textContent).toBe("disabled");

    fireEvent.click(screen.getByRole("button", { name: "save order again" }));
    expect(state.secondSave.current).toBeNull();
    expect(state.commands).toHaveLength(1);

    state.holdNextBotOrderRefresh.current = true;
    const command = lastCommand().params as OrganizationCommand;
    act(() =>
      lastCommand().resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    await waitFor(() => expect(state.deferredRefreshes).toHaveLength(1));
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);
    expect(screen.getByTestId("edit").textContent).toBe("disabled");

    resolveNextBotOrderRefresh(
      view(
        [order(SERVED_ENTRIES, "3"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {},
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `3:${SERVED_ENTRIES.join(",")}`,
      ),
    );
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);
  });

  it("unlocks after a pool refusal and one identical served read", async () => {
    state.routeToPool.current = true;
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    vi.spyOn(toast, "warning");
    vi.spyOn(toast, "error");
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    act(() =>
      call.reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message: "Task organization access denied",
          requestId: "request-refused",
          method: "organization.command",
          fatalDetails: null,
        }),
      ),
    );

    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `3:${SERVED_ENTRIES.join(",")}`,
      ),
    );
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    );
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);
    expect(toast.warning).toHaveBeenCalledWith(
      "An organization edit couldn't be saved.",
      { description: "Task organization access denied" },
    );
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("applies the one pool read after a delayed older order frame", async () => {
    state.routeToPool.current = true;
    await renderTaskWithSecondTask(
      view(
        [order(SERVED_ENTRIES, "3"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {},
      ),
    );
    const refreshCount = botOrderRefreshes().length;
    state.holdNextBotOrderRefresh.current = true;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    state.hostView.current = view(
      [order(NEW_ENTRIES, "4"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
      {},
    );
    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    await waitFor(() => expect(state.deferredRefreshes).toHaveLength(1));
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);

    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    deliver(
      orders,
      view(
        [
          order(SERVED_ENTRIES, "3"),
          orderFor(TASK_B_ID, TASK_B_STREAM_ENTRIES, "2"),
        ],
        {},
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order-task-b").textContent).toBe(
        TASK_B_STREAM_ENTRIES.join(","),
      ),
    );

    resolveNextBotOrderRefresh(
      view(
        [order(NEW_ENTRIES, "4"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {},
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `4:${NEW_ENTRIES.join(",")}`,
      ),
    );
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);
    expect(
      renderHook(() => useRememberedBotOrder(TASK_ID)).result.current,
    ).toEqual(NEW_ENTRIES);
  });

  it("keeps an omitted task omitted after the one pool read", async () => {
    state.routeToPool.current = true;
    await renderTaskWithSecondTask(
      view(
        [order(SERVED_ENTRIES, "3"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {},
      ),
    );
    const refreshCount = botOrderRefreshes().length;
    state.holdNextBotOrderRefresh.current = true;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    state.hostView.current = view(
      [order(NEW_ENTRIES, "4"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
      {},
    );
    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    await waitFor(() => expect(state.deferredRefreshes).toHaveLength(1));
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);

    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    deliver(
      orders,
      view([orderFor(TASK_B_ID, TASK_B_STREAM_ENTRIES, "2")], {}),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order-task-b").textContent).toBe(
        TASK_B_STREAM_ENTRIES.join(","),
      ),
    );
    const refreshQuery = botOrderRefreshQuery();
    if (refreshQuery === undefined)
      throw new Error("expected the bot-order refresh query");
    const previousUpdateCount = refreshQuery.state.dataUpdateCount;
    resolveNextBotOrderRefresh(
      view(
        [order(NEW_ENTRIES, "4"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {},
      ),
    );
    await waitFor(() => {
      expect(refreshQuery.state.fetchStatus).toBe("idle");
      expect(refreshQuery.state.dataUpdateCount).toBeGreaterThan(
        previousUpdateCount,
      );
    });
    expect(screen.getByTestId("order-task-b").textContent).toBe(
      TASK_B_STREAM_ENTRIES.join(","),
    );
    expect(screen.getByTestId("order").textContent).toBe("not served");
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);
  });

  it("releases after the one pool read fails", async () => {
    state.routeToPool.current = true;
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    state.failNextBotOrderRefresh.current = true;
    const command = lastCommand().params as OrganizationCommand;
    act(() =>
      lastCommand().resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );

    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `3:${SERVED_ENTRIES.join(",")}`,
      ),
    );
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);
  });

  it("restores the dropped order on a host projection failure and waits for projection clearance", async () => {
    vi.spyOn(toast, "warning");
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByTestId("held").textContent).toBe(
        NEW_ENTRIES.join(","),
      ),
    );
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    const orders = orderSession();
    const ordinary = ordinarySession();
    if (orders === undefined || ordinary === undefined)
      throw new Error("expected organization streams");

    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    deliver(
      orders,
      view([order(NEW_ENTRIES, "3")], {
        pending: [
          {
            commandIds: [command.commandId],
            scope: `botOrder:${TASK_ID}`,
            status: "queued",
          },
        ],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("held").textContent).toBe("none"),
    );
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    expect(orderAfterRestart()).toEqual(NEW_ENTRIES);

    const label = taskLabel("Failure frame received");
    const message = BOT_ORDER_CONFLICT_MESSAGE;
    deliver(
      ordinary,
      view(undefined, {
        failures: [failureFor(command.commandId, message)],
        labels: [label],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe(label.name),
    );
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    );
    expect(orderAfterRestart()).toEqual(SERVED_ENTRIES);
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    conflictToast(message);
    expect(botOrderRefreshes()).toHaveLength(refreshCount);

    deliver(orders, view([order(SERVED_ENTRIES, "3")], {}));
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `3:${SERVED_ENTRIES.join(",")}`,
      ),
    );
  });

  it("replays the last stream orders with the tasks they answered, past a frame without orders", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    const orders = orderSession();
    const ordinary = ordinarySession();
    if (orders === undefined || ordinary === undefined)
      throw new Error("expected organization streams");
    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    const waiting: Pick<OrganizationView, "pending"> = {
      pending: [
        {
          commandIds: [command.commandId],
          scope: `botOrder:${TASK_ID}`,
          status: "queued",
        },
      ],
    };
    deliver(orders, view([order(NEW_ENTRIES, "3")], waiting));
    await waitFor(() =>
      expect(screen.getByTestId("held").textContent).toBe("none"),
    );
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    const failed = taskLabel("Failure frame received");
    deliver(
      ordinary,
      view(undefined, {
        failures: [failureFor(command.commandId, BOT_ORDER_CONFLICT_MESSAGE)],
        labels: [failed],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe(failed.name),
    );
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    );

    // A late frame still showing the failed save is taken without the task,
    // and the frame after it carries no orders at all.
    deliver(orders, view([order(NEW_ENTRIES, "3")], waiting));
    deliver(orders, view(undefined, {}));
    // The provider takes another client: its order request replays the last
    // stream answer that carried orders.
    state.client = { ...originalClient };
    const replayed = taskLabel("Replay ran");
    deliver(ordinary, view(undefined, { labels: [replayed] }));
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe(replayed.name),
    );
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    );
  });

  it("does not restore an order omitted by a host answer before its failure", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const command = lastCommand().params as OrganizationCommand;
    act(() =>
      lastCommand().resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    const orders = orderSession();
    const ordinary = ordinarySession();
    if (orders === undefined || ordinary === undefined)
      throw new Error("expected organization streams");

    deliver(orders, view([], {}));
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("not served"),
    );
    expect(screen.getByTestId("held").textContent).toBe("none");
    const label = taskLabel("Unserved failure frame");
    deliver(
      ordinary,
      view(undefined, {
        failures: [failureFor(command.commandId, BOT_ORDER_CONFLICT_MESSAGE)],
        labels: [label],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe(label.name),
    );
    expect(screen.getByTestId("order").textContent).toBe("not served");
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
  });

  it("ignores a late failed projection while accepting another task's order", async () => {
    await renderTaskWithSecondTask(
      view(
        [order(SERVED_ENTRIES, "3"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {},
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const command = lastCommand().params as OrganizationCommand;
    act(() =>
      lastCommand().resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    const orders = orderSession();
    const ordinary = ordinarySession();
    if (orders === undefined || ordinary === undefined)
      throw new Error("expected organization streams");

    deliver(
      orders,
      view(
        [order(NEW_ENTRIES, "3"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {
          pending: [
            {
              commandIds: [command.commandId],
              scope: `botOrder:${TASK_ID}`,
              status: "queued",
            },
          ],
        },
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("held").textContent).toBe("none"),
    );
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    const label = taskLabel("Late projection failure");
    deliver(
      ordinary,
      view(undefined, {
        failures: [failureFor(command.commandId, BOT_ORDER_CONFLICT_MESSAGE)],
        labels: [label],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe(label.name),
    );
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    );

    deliver(
      orders,
      view(
        [
          order(NEW_ENTRIES, "3"),
          orderFor(TASK_B_ID, TASK_B_STREAM_ENTRIES, "2"),
        ],
        {
          pending: [
            {
              commandIds: [command.commandId],
              scope: `botOrder:${TASK_ID}`,
              status: "queued",
            },
          ],
        },
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order-task-b").textContent).toBe(
        TASK_B_STREAM_ENTRIES.join(","),
      ),
    );
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    );
  });

  it("keeps editing disabled for another window's pending projection until it clears", async () => {
    await renderTaskWithSecondTask(
      view(
        [order(SERVED_ENTRIES, "3"), orderFor(TASK_B_ID, TASK_B_ENTRIES, "1")],
        {},
      ),
    );
    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    deliver(
      orders,
      view(
        [
          order(SERVED_ENTRIES, "3"),
          orderFor(TASK_B_ID, TASK_B_STREAM_ENTRIES, "2"),
        ],
        {
          pending: [
            {
              commandIds: ["other-window-command"],
              scope: `botOrder:${TASK_ID}`,
              status: "queued",
            },
          ],
        },
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order-task-b").textContent).toBe(
        TASK_B_STREAM_ENTRIES.join(","),
      ),
    );
    expect(screen.getByTestId("edit").textContent).toBe("disabled");

    deliver(
      orders,
      view(
        [
          order(SERVED_ENTRIES, "3"),
          orderFor(TASK_B_ID, TASK_B_STREAM_ENTRIES, "2"),
        ],
        {},
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `3:${SERVED_ENTRIES.join(",")}`,
      ),
    );
  });

  it("restores once when the failure frame arrives before host acknowledgement", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    const orders = orderSession();
    const ordinary = ordinarySession();
    if (orders === undefined || ordinary === undefined)
      throw new Error("expected organization streams");

    deliver(
      orders,
      view([order(NEW_ENTRIES, "3")], {
        pending: [
          {
            commandIds: [command.commandId],
            scope: `botOrder:${TASK_ID}`,
            status: "queued",
          },
        ],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe("disabled"),
    );
    const label = taskLabel("Early failure frame");
    deliver(
      ordinary,
      view(undefined, {
        failures: [failureFor(command.commandId, BOT_ORDER_CONFLICT_MESSAGE)],
        labels: [label],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe(label.name),
    );

    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe(
        SERVED_ENTRIES.join(","),
      ),
    );
    expect(botOrderRefreshes()).toHaveLength(refreshCount);
  });

  it("keeps a newer served order when the delayed host failure arrives", async () => {
    vi.spyOn(toast, "warning");
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    const ordinary = ordinarySession();
    const orders = orderSession();
    if (ordinary === undefined || orders === undefined)
      throw new Error("expected organization streams");
    deliver(orders, view([order(CLOUD_ENTRIES, "5")], {}));
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `5:${CLOUD_ENTRIES.join(",")}`,
      ),
    );
    const label = taskLabel("Newer order failure frame");
    const message = BOT_ORDER_CONFLICT_MESSAGE;
    deliver(
      ordinary,
      view(undefined, {
        failures: [failureFor(command.commandId, message)],
        labels: [label],
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("labels").textContent).toBe(label.name),
    );
    expect(screen.getByTestId("order").textContent).toBe(
      CLOUD_ENTRIES.join(","),
    );
    expect(screen.getByTestId("edit").textContent).toBe(
      `5:${CLOUD_ENTRIES.join(",")}`,
    );
    conflictToast(message);
  });

  it("classifies a prefixed pool conflict and unlocks after one read", async () => {
    state.routeToPool.current = true;
    vi.spyOn(toast, "warning");
    vi.spyOn(toast, "error");
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const message =
      "organization.command failed: Your bot order changed on another device; try again.";
    act(() =>
      lastCommand().reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message,
          requestId: "request-prefixed-conflict",
          method: "organization.command",
          fatalDetails: null,
        }),
      ),
    );

    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).not.toBe("disabled"),
    );
    expect(screen.getByTestId("edit").textContent).toBe(
      `3:${SERVED_ENTRIES.join(",")}`,
    );
    expect(botOrderRefreshes()).toHaveLength(refreshCount + 1);
    conflictToast(BOT_ORDER_CONFLICT_MESSAGE);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("leaves labels and active History untouched by an order save and refresh", async () => {
    state.routeToPool.current = true;
    const labels: TaskLabel[] = [
      {
        ownerId: USER_ID,
        labelId: "urgent",
        kind: "custom",
        systemKey: null,
        name: "Urgent",
        color: "#112233",
        version: "0",
        assignmentId: "urgent-assignment",
      },
    ];
    await renderTask(
      view([order(SERVED_ENTRIES, "3")], {
        labels,
        historyInvalidation: "before-order-save",
      }),
    );
    await waitFor(() => expect(state.historyFetches.read()).toBeGreaterThan(0));
    const historyCount = state.historyFetches.read();
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    state.hostView.current = view([order(NEW_ENTRIES, "4")], {
      historyInvalidation: "after-order-save",
    });
    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    await expectOrderRefreshForTaskAfter(refreshCount);
    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    deliver(
      orders,
      view([order(NEW_ENTRIES, "4")], {
        historyInvalidation: "after-order-save",
      }),
    );
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).not.toBe("disabled"),
    );
    expect(screen.getByTestId("order").textContent).toBe(NEW_ENTRIES.join(","));
    expect(screen.getByTestId("labels").textContent).toBe("Urgent");
    expect(state.historyFetches.read()).toBe(historyCount);
  });
});

function read(testId: string): string | null {
  return screen.getByTestId(testId).textContent;
}

function storedOrdering(): unknown {
  return useLeftPanelStore.getState().botsOrderingByEpicId[TASK_ID];
}

/** Makes the drop, and returns the command it sent with the held order up. */
async function drop(sorted: boolean): Promise<CommandCall> {
  if (sorted) useLeftPanelStore.getState().setBotsOrdering(TASK_ID, BY_NAME);
  await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
  fireEvent.click(
    screen.getByRole("button", {
      name: sorted ? "save sorted drop" : "save order",
    }),
  );
  await waitFor(() => expect(state.commands).toHaveLength(1));
  await waitFor(() => expect(read("held")).toBe(NEW_ENTRIES.join(",")));
  state.drawn.length = 0;
  return lastCommand();
}

function commandIdOf(call: CommandCall): string {
  return (call.params as OrganizationCommand).commandId;
}

/** The host's answer that it took the command, with all that follows it. */
async function take(call: CommandCall): Promise<void> {
  await act(() => {
    call.resolve({
      commandId: commandIdOf(call),
      disposition: "durably-accepted",
    });
    return Promise.resolve();
  });
}

function deliverOrders(botOrders: OrganizationView["botOrders"]): void {
  const orders = orderSession();
  if (orders === undefined) throw new Error("expected bot-order stream");
  deliver(orders, view(botOrders, {}));
}

function deliverFailure(call: CommandCall): void {
  const ordinary = ordinarySession();
  if (ordinary === undefined) throw new Error("expected ordinary stream");
  deliver(
    ordinary,
    view(undefined, {
      failures: [failureFor(commandIdOf(call), BOT_ORDER_CONFLICT_MESSAGE)],
    }),
  );
}

const DROPPED_IN_CUSTOM = drawnAs(NEW_ENTRIES, "custom");
const BEFORE_IN_SORT = drawnAs(SERVED_ENTRIES, "name");

describe("a Bots-order save the host took", () => {
  it.each([false, true])(
    "stays drawn until a view shows it (dropped on a sort: %s)",
    async (sorted) => {
      const call = await drop(sorted);

      await take(call);

      expect(read("held")).toBe(NEW_ENTRIES.join(","));
      expect(read("order")).toBe(NEW_ENTRIES.join(","));
      expect(read("ordering")).toBe("custom");

      deliverOrders([order(NEW_ENTRIES, "3")]);

      await waitFor(() => expect(read("held")).toBe("none"));
      expect(read("order")).toBe(NEW_ENTRIES.join(","));
      expect(read("ordering")).toBe("custom");
      // Neither the order from before the drop nor its sort was ever drawn.
      expect(state.drawn.filter((at) => at !== DROPPED_IN_CUSTOM)).toEqual([]);
    },
  );

  it("is not forgotten at its answer by a drawn view that had stopped serving the task", async () => {
    const call = await drop(true);
    deliverOrders([]);
    await waitFor(() => expect(read("order")).toBe("not served"));
    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    state.drawn.length = 0;

    await act(() => {
      emit(orders, view([order(NEW_ENTRIES, "4")], {}));
      call.resolve({
        commandId: commandIdOf(call),
        disposition: "durably-accepted",
      });
      return Promise.resolve();
    });

    await waitFor(() => expect(storedOrdering()).toBeNull());
    expect(state.drawn).not.toEqual([]);
    expect(state.drawn.filter((at) => at !== DROPPED_IN_CUSTOM)).toEqual([]);
  });

  it("turns the chosen ordering Custom only at a newer version", async () => {
    const call = await drop(true);
    await take(call);
    deliverOrders([order(NEW_ENTRIES, "3")]);
    await waitFor(() => expect(read("held")).toBe("none"));
    expect(storedOrdering()).toEqual(BY_NAME);

    deliverOrders([order(NEW_ENTRIES, "4")]);

    await waitFor(() => expect(storedOrdering()).toBeNull());
  });

  it("is released at the answer when the view already shows it", async () => {
    const call = await drop(false);
    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    // The computer shows the save before it answers. Orders answered change
    // nothing on screen under the hold, so a later frame says it was heard.
    deliverOrders([order(NEW_ENTRIES, "3")]);
    const ordinary = ordinarySession();
    if (ordinary === undefined) throw new Error("expected ordinary stream");
    const label = taskLabel("Heard");
    deliver(ordinary, view(undefined, { labels: [label] }));
    await waitFor(() => expect(read("labels")).toBe(label.name));
    expect(read("held")).toBe(NEW_ENTRIES.join(","));

    await take(call);

    expect(read("held")).toBe("none");
    expect(read("order")).toBe(NEW_ENTRIES.join(","));
  });

  it("puts the order and the sort back together when the host refuses it", async () => {
    const call = await drop(true);

    await act(() => {
      call.reject(new Error("socket closed"));
      return Promise.resolve();
    });

    await waitFor(() => expect(read("held")).toBe("none"));
    expect(state.drawn.at(-1)).toBe(BEFORE_IN_SORT);
    expect(
      state.drawn.filter(
        (at) => at !== DROPPED_IN_CUSTOM && at !== BEFORE_IN_SORT,
      ),
    ).toEqual([]);
  });

  it("is released by a failure that comes before any view showed it", async () => {
    const call = await drop(true);
    await take(call);
    expect(read("held")).toBe(NEW_ENTRIES.join(","));

    deliverFailure(call);

    await waitFor(() => expect(read("held")).toBe("none"));
    expect(state.drawn.at(-1)).toBe(BEFORE_IN_SORT);
    expect(
      state.drawn.filter(
        (at) => at !== DROPPED_IN_CUSTOM && at !== BEFORE_IN_SORT,
      ),
    ).toEqual([]);
    expect(storedOrdering()).toEqual(BY_NAME);
  });

  it.each([
    ["the task is no longer served", [], "not served"],
    [
      "a newer version is served",
      [order(CLOUD_ENTRIES, "4")],
      CLOUD_ENTRIES.join(","),
    ],
  ] as const)(
    "is released before any view showed it when %s",
    async (_how, botOrders, shown) => {
      const call = await drop(false);
      await take(call);
      expect(read("held")).toBe(NEW_ENTRIES.join(","));

      deliverOrders([...botOrders]);

      await waitFor(() => expect(read("held")).toBe("none"));
      expect(read("order")).toBe(shown);
    },
  );
});

function sendFailure(message: string): HostTransportFailureError {
  return new HostTransportFailureError({
    code: "RPC_ERROR",
    message,
    requestId: "request-no-answer",
    method: "organization.command",
    fatalDetails: null,
  });
}

/** The send of `call` ends with `error`, and its held order goes. */
async function endSend(call: CommandCall, error: Error): Promise<void> {
  await act(() => {
    call.reject(error);
    return Promise.resolve();
  });
  await waitFor(() => expect(read("held")).toBe("none"));
}

/** The send of `call` ends with no answer: sent, then timed out. */
function noAnswer(call: CommandCall): Promise<void> {
  return endSend(call, sendFailure("timed out"));
}

function waitingOn(commandId: string): OrganizationView["pending"] {
  return [
    {
      commandIds: [commandId],
      scope: `botOrder:${TASK_ID}`,
      status: "queued",
    },
  ];
}

/**
 * The frames arrive and the send of `call` ends with no answer before the
 * page has committed any of them.
 */
async function noAnswerAsFramesArrive(
  call: CommandCall,
  frames: ReadonlyArray<readonly [StreamSession, OrganizationView]>,
): Promise<void> {
  await act(() => {
    for (const [session, next] of frames) emit(session, next);
    call.reject(sendFailure("timed out"));
    return Promise.resolve();
  });
  await waitFor(() => expect(read("held")).toBe("none"));
}

/** A view from each stream that shows `commandId` waiting. */
async function deliverWaiting(
  commandId: string,
  entries: ReadonlyArray<string>,
): Promise<void> {
  const pending = waitingOn(commandId);
  const orders = orderSession();
  if (orders === undefined) throw new Error("expected bot-order stream");
  deliver(orders, view([order(entries, "3")], { pending }));
  const ordinary = ordinarySession();
  if (ordinary === undefined) throw new Error("expected ordinary stream");
  deliver(ordinary, view(undefined, { pending }));
  await waitFor(() => expect(read("pending")).toBe("queued"));
}

/** How many "may or may not have gone through" notices are up. */
function unknownOutcomeNotices(): number {
  return toast
    .getToasts()
    .filter(
      (raised) =>
        "title" in raised && raised.title === HOST_UNKNOWN_OUTCOME_NOTICE,
    ).length;
}

/** A frame on the ordinary stream, once the page has heard it. */
async function deliverHeard(options: {
  readonly failures: OrganizationView["failures"];
}): Promise<void> {
  const ordinary = ordinarySession();
  if (ordinary === undefined) throw new Error("expected ordinary stream");
  const label = taskLabel("Heard");
  deliver(
    ordinary,
    view(undefined, { failures: options.failures, labels: [label] }),
  );
  await waitFor(() => expect(read("labels")).toBe(label.name));
}

describe("a Bots-order save no answer came for", () => {
  it("keeps a sorted drop in Custom while its result is unresolved", async () => {
    const call = await drop(true);

    await noAnswer(call);

    expect(unknownOutcomeNotices()).toBe(1);
    expect(state.drawn.at(-1)).toBe(BEFORE_IN_SORT);
    expect(storedOrdering()).toEqual(BY_NAME);

    deliverOrders([order(NEW_ENTRIES, "4")]);

    await waitFor(() => expect(state.drawn.at(-1)).toBe(DROPPED_IN_CUSTOM));
    expect(storedOrdering()).toBeNull();
  });

  it("leaves the sort when the task is served past it with another order", async () => {
    const call = await drop(true);
    await noAnswer(call);

    deliverOrders([order(CLOUD_ENTRIES, "4")]);

    await waitFor(() => expect(read("order")).toBe(CLOUD_ENTRIES.join(",")));
    expect(storedOrdering()).toEqual(BY_NAME);
    expect(read("ordering")).toBe("name");
  });

  it("draws it in Custom while a later view names it waiting, then keeps Custom", async () => {
    const call = await drop(true);
    await noAnswer(call);

    await deliverWaiting(commandIdOf(call), NEW_ENTRIES);

    await waitFor(() => expect(state.drawn.at(-1)).toBe(DROPPED_IN_CUSTOM));
    expect(storedOrdering()).toEqual(BY_NAME);

    deliverOrders([order(CLOUD_ENTRIES, "4")]);

    await waitFor(() => expect(storedOrdering()).toBeNull());
  });

  it("goes from held to Custom in one update when a view named it waiting first", async () => {
    const call = await drop(true);
    await deliverWaiting(commandIdOf(call), NEW_ENTRIES);
    state.drawn.length = 0;

    await noAnswer(call);

    expect(unknownOutcomeNotices()).toBe(0);
    expect(state.drawn).not.toEqual([]);
    expect(state.drawn.filter((at) => at !== DROPPED_IN_CUSTOM)).toEqual([]);

    deliverOrders([order(CLOUD_ENTRIES, "4")]);

    await waitFor(() => expect(storedOrdering()).toBeNull());
  });

  it("leaves the sort for one a view names failed, whatever is served later", async () => {
    const call = await drop(true);
    await noAnswer(call);
    await deliverHeard({
      failures: [failureFor(commandIdOf(call), BOT_ORDER_CONFLICT_MESSAGE)],
    });

    deliverOrders([order(NEW_ENTRIES, "4")]);

    await waitFor(() => expect(read("order")).toBe(NEW_ENTRIES.join(",")));
    expect(storedOrdering()).toEqual(BY_NAME);
    expect(read("ordering")).toBe("name");
  });

  it("is not taken for the same drop made again and named waiting", async () => {
    const first = await drop(true);
    await noAnswer(first);
    await waitFor(() => expect(read("edit")).not.toBe("disabled"));
    fireEvent.click(screen.getByRole("button", { name: "save sorted drop" }));
    await waitFor(() => expect(state.commands).toHaveLength(2));
    const again = lastCommand();
    await take(again);
    // The waiting view serves what both drops left, at the version of both.
    await deliverWaiting(commandIdOf(again), NEW_ENTRIES);
    await waitFor(() => expect(read("held")).toBe("none"));
    deliverFailure(again);
    await waitFor(() => expect(read("order")).toBe(SERVED_ENTRIES.join(",")));

    deliverOrders([order(CLOUD_ENTRIES, "4")]);

    await waitFor(() => expect(read("order")).toBe(CLOUD_ENTRIES.join(",")));
    expect(storedOrdering()).toEqual(BY_NAME);
    expect(read("ordering")).toBe("name");
  });

  it("raises no notice when the task was already served past it with the dropped order", async () => {
    const call = await drop(true);
    deliverOrders([order(NEW_ENTRIES, "4")]);
    await deliverHeard({ failures: [] });

    await noAnswer(call);

    expect(unknownOutcomeNotices()).toBe(0);
    await waitFor(() => expect(storedOrdering()).toBeNull());
    expect(read("order")).toBe(NEW_ENTRIES.join(","));
  });

  it("raises the notice when the task was already served past it with another order", async () => {
    const call = await drop(true);
    deliverOrders([order(CLOUD_ENTRIES, "4")]);
    await deliverHeard({ failures: [] });

    await noAnswer(call);

    expect(unknownOutcomeNotices()).toBe(1);
    expect(storedOrdering()).toEqual(BY_NAME);
    expect(read("ordering")).toBe("name");
  });

  it("raises the notice when a view had already named it failed", async () => {
    const call = await drop(true);
    await deliverHeard({
      failures: [failureFor(commandIdOf(call), BOT_ORDER_CONFLICT_MESSAGE)],
    });

    await noAnswer(call);

    expect(unknownOutcomeNotices()).toBe(1);
    expect(storedOrdering()).toEqual(BY_NAME);
  });

  it("leaves the notice of another command with no answer", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    fireEvent.click(screen.getByRole("button", { name: "attach label" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));

    await act(() => {
      lastCommand().reject(sendFailure("timed out"));
      return Promise.resolve();
    });

    await waitFor(() => expect(unknownOutcomeNotices()).toBe(1));
  });

  it("tells the computer's refusal as a conflict when the view already serves what it left", async () => {
    vi.spyOn(toast, "warning");
    const call = await drop(true);
    deliverOrders([order(NEW_ENTRIES, "4")]);
    await deliverHeard({ failures: [] });

    await endSend(
      call,
      new HostRpcError({
        code: "RPC_ERROR",
        message: BOT_ORDER_CONFLICT_MESSAGE,
        requestId: "request-refused-late",
        method: "organization.command",
        fatalDetails: null,
      }),
    );

    conflictToast(BOT_ORDER_CONFLICT_MESSAGE);
    expect(unknownOutcomeNotices()).toBe(0);
  });

  it("raises the notice when the view names another command waiting", async () => {
    const call = await drop(true);
    await deliverWaiting("other", NEW_ENTRIES);

    await noAnswer(call);

    expect(unknownOutcomeNotices()).toBe(1);
  });

  it("reads a waiting view the page has not committed when the wait ends", async () => {
    const call = await drop(true);
    const orders = orderSession();
    const ordinary = ordinarySession();
    if (orders === undefined || ordinary === undefined)
      throw new Error("expected both organization streams");
    const pending = waitingOn(commandIdOf(call));

    await noAnswerAsFramesArrive(call, [
      [orders, view([order(NEW_ENTRIES, "3")], { pending })],
      [ordinary, view(undefined, { pending })],
    ]);

    await waitFor(() => expect(read("pending")).toBe("queued"));
    expect(unknownOutcomeNotices()).toBe(0);
    deliverOrders([order(CLOUD_ENTRIES, "4")]);
    await waitFor(() => expect(storedOrdering()).toBeNull());
    // Up to the later order, only the dropped one in Custom was drawn.
    expect(
      state.drawn.filter(
        (at) =>
          at !== DROPPED_IN_CUSTOM && at !== drawnAs(CLOUD_ENTRIES, "custom"),
      ),
    ).toEqual([]);
  });

  it("reads an order the page has not committed when the wait ends", async () => {
    const call = await drop(true);
    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");

    await noAnswerAsFramesArrive(call, [
      [orders, view([order(NEW_ENTRIES, "4")], {})],
    ]);

    await waitFor(() => expect(storedOrdering()).toBeNull());
    expect(unknownOutcomeNotices()).toBe(0);
    expect(state.drawn).not.toEqual([]);
    expect(state.drawn.filter((at) => at !== DROPPED_IN_CUSTOM)).toEqual([]);
  });

  it("is not forgotten by a drawn view that had stopped serving the task", async () => {
    const call = await drop(true);
    deliverOrders([]);
    await waitFor(() => expect(read("order")).toBe("not served"));
    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    state.drawn.length = 0;

    await noAnswerAsFramesArrive(call, [
      [orders, view([order(NEW_ENTRIES, "4")], {})],
    ]);

    await waitFor(() => expect(storedOrdering()).toBeNull());
    expect(unknownOutcomeNotices()).toBe(0);
    expect(state.drawn).not.toEqual([]);
    expect(state.drawn.filter((at) => at !== DROPPED_IN_CUSTOM)).toEqual([]);
  });

  it("waits while the task is not served", async () => {
    const call = await drop(true);
    await noAnswer(call);

    deliverOrders([]);
    await waitFor(() => expect(read("order")).toBe("not served"));
    expect(storedOrdering()).toEqual(BY_NAME);
    deliverOrders([order(NEW_ENTRIES, "4")]);

    await waitFor(() => expect(storedOrdering()).toBeNull());
  });

  it("leaves an ordering chosen after it as chosen", async () => {
    const call = await drop(true);
    await noAnswer(call);

    fireEvent.click(
      screen.getByRole("button", { name: "choose reverse name" }),
    );
    deliverOrders([order(NEW_ENTRIES, "4")]);

    await waitFor(() => expect(read("order")).toBe(NEW_ENTRIES.join(",")));
    expect(storedOrdering()).toEqual(BY_NAME_REVERSED);
  });

  it("puts the earlier order back when a view later names a Custom drop failed", async () => {
    const call = await drop(false);
    await noAnswer(call);
    deliverOrders([order(NEW_ENTRIES, "3")]);
    await waitFor(() => expect(read("order")).toBe(NEW_ENTRIES.join(",")));

    deliverFailure(call);

    await waitFor(() => expect(read("order")).toBe(SERVED_ENTRIES.join(",")));
  });

  it.each([
    ["was sent and timed out", sendFailure("timed out"), null],
    [
      "was refused by the computer",
      new HostRpcError({
        code: "RPC_ERROR",
        message: "Task organization access denied",
        requestId: "request-no-answer",
        method: "organization.command",
        fatalDetails: null,
      }),
      BY_NAME,
    ],
    [
      "failed before it was sent",
      markRequestNotSent(sendFailure("socket closed")),
      BY_NAME,
    ],
  ])(
    "keeps the drop's mark only for a send that %s",
    async (_how, error, ordering) => {
      const call = await drop(true);
      await endSend(call, error);

      deliverOrders([order(NEW_ENTRIES, "4")]);

      await waitFor(() => expect(read("order")).toBe(NEW_ENTRIES.join(",")));
      expect(storedOrdering()).toEqual(ordering);
    },
  );

  it("turns Ordering Custom at the end of the pool's read that serves it", async () => {
    state.routeToPool.current = true;
    const call = await drop(true);
    state.hostView.current = view([order(NEW_ENTRIES, "4")], {});

    await noAnswer(call);

    expect(read("order")).toBe(NEW_ENTRIES.join(","));
    expect(storedOrdering()).toBeNull();
    // The sort is not drawn for one commit between the held order and Custom.
    expect(state.drawn.filter((at) => at !== DROPPED_IN_CUSTOM)).toEqual([]);
  });
});

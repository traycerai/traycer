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
import { use, useEffect, useRef, useSyncExternalStore } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  OrganizationCommand,
  OrganizationView,
} from "@traycer/protocol/host/organization/contracts";
import type { TaskLabel } from "@traycer/protocol/host/organization/schemas";
import { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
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
import {
  useTaskBotOrder,
  useTaskBotOrderEdit,
  useTaskBotOrderPending,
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
const noSubscription = (): (() => void) => () => undefined;
const openTabByTask = new Map<string, string>();

interface StreamSession {
  readonly method: string;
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
  readonly params: unknown;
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
    subscribe: (method: string, params: StreamSession["params"]) => {
      const session: StreamSession = {
        method,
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
        deferredRefreshes.push({ params: structuredClone(params), resolve }),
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

function Probe() {
  const entries = useTaskBotOrder(TASK_ID);
  const taskBEntries = useTaskBotOrder(TASK_B_ID);
  const edit = useTaskBotOrderEdit(TASK_ID);
  const lastUsableEdit = useRef(edit);
  useEffect(() => {
    if (edit !== null) lastUsableEdit.current = edit;
  }, [edit]);
  const pending = useTaskBotOrderPending(TASK_ID);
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

function deliver(session: StreamSession, next: OrganizationView): void {
  const frame = { kind: "snapshot", hasBinaryPayload: false, view: next };
  act(() => session.callbacks.forEach((callback) => callback(frame)));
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
  resetNegotiatedManifests();
  resetNegotiatedStreamVersions();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("organization bot-order provider saves", () => {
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
    await waitFor(() =>
      expect(screen.getByTestId("held").textContent).toBe("none"),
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
      expect(screen.getByTestId("edit").textContent).toBe("disabled"),
    );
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
    await waitFor(() =>
      expect(screen.getByTestId("held").textContent).toBe("none"),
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
      expect(screen.getByTestId("edit").textContent).toBe("disabled"),
    );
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
    await waitFor(() =>
      expect(screen.getByTestId("held").textContent).toBe("none"),
    );
    const orders = orderSession();
    const ordinary = ordinarySession();
    if (orders === undefined || ordinary === undefined)
      throw new Error("expected organization streams");

    deliver(orders, view([], {}));
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe("not served"),
    );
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
    await waitFor(() =>
      expect(screen.getByTestId("held").textContent).toBe("none"),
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
      expect(screen.getByTestId("edit").textContent).toBe("disabled"),
    );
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

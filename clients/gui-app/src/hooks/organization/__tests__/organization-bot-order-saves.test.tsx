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
  screen,
  waitFor,
} from "@testing-library/react";
import { use } from "react";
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
  type BotOrderSave,
} from "@/hooks/organization/organization-bot-order-edits";
import { hostQueryKeys } from "@/lib/query-keys/host-query-keys";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { tabItemId } from "@/stores/tabs/layout";
import { useTabsStore } from "@/stores/tabs/store";
import { toast } from "sonner";

const TASK_ID = "task-a";
const HOST_ID = "host-1";
const USER_ID = "user-1";
const SERVED_ENTRIES = ["me:a", "t:b"];
const NEW_ENTRIES = ["me:b", "t:a"];
const CLOUD_ENTRIES = ["t:c", "me:d"];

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

const state = vi.hoisted(() => {
  const identity = { hostId: "host-1", userId: "user-1" };
  const hostView: { current: unknown } = { current: null };
  const sessions: StreamSession[] = [];
  const refreshes: { readonly method: string; readonly params: unknown }[] = [];
  const commands: CommandCall[] = [];
  const lastSave: { current: BotOrderSave | null } = { current: null };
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
    commands,
    lastSave,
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
  return { taskId: TASK_ID, version, entries: [...entries] };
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
  useEpicCanvasStore.getState().openEpicTab(TASK_ID, TASK_ID);
  syncTabs();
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
  const edit = useTaskBotOrderEdit(TASK_ID);
  const pending = useTaskBotOrderPending(TASK_ID);
  const labels = useOrganizationView(
    (current) =>
      current?.taskLabels[TASK_ID]?.labels
        .map((label) => label.name)
        .join(",") ?? "",
    Object.is,
  );
  const edits = use(BotOrderEditsContext)?.edits ?? null;
  return (
    <>
      <output data-testid="order">
        {entries === null ? "not served" : entries.join(",")}
      </output>
      <output data-testid="edit">
        {edit === null
          ? "disabled"
          : `${edit.version}:${edit.entries.join(",")}`}
      </output>
      <output data-testid="pending">{pending ?? "none"}</output>
      <output data-testid="labels">{labels}</output>
      <button
        onClick={() => {
          state.lastSave.current = edit?.save("3", NEW_ENTRIES) ?? null;
        }}
      >
        save order
      </button>
      <button
        onClick={() => {
          const saved = state.lastSave.current;
          if (saved !== null) edits?.leave(saved);
        }}
      >
        leave task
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

async function renderTask(initial: OrganizationView): Promise<void> {
  enableGate({});
  state.hostView.current = initial;
  openTask();
  render(<Harness />);
  await waitFor(() =>
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    ),
  );
  await waitFor(() => expect(orderSession()).toBeDefined());
}

function resetFixture(): void {
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useTabsStore.setState(useTabsStore.getInitialState(), true);
  queryClient.clear();
  state.sessions.length = 0;
  state.refreshes.length = 0;
  state.commands.length = 0;
  state.lastSave.current = null;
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

  it("sends one versioned order command, holds its order until version 4, then refreshes", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    expect(screen.getByTestId("order").textContent).toBe(NEW_ENTRIES.join(","));
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    const sent = call.params as OrganizationCommand;
    expect(sent.action).toEqual({
      kind: "botOrder",
      taskId: TASK_ID,
      expectedVersion: "3",
      entries: NEW_ENTRIES,
    });
    act(() =>
      call.resolve({
        commandId: sent.commandId,
        disposition: "durably-accepted",
      }),
    );
    await expectOrderRefreshForTaskAfter(refreshCount);

    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    deliver(orders, view([order(NEW_ENTRIES, "3")], {}));
    expect(screen.getByTestId("order").textContent).toBe(NEW_ENTRIES.join(","));
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    deliver(orders, view([order(NEW_ENTRIES, "4")], {}));
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).not.toBe("disabled"),
    );
  });

  it("uses the pool refresh answer alone to finish a saved order", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    expect(screen.getByTestId("order").textContent).toBe(NEW_ENTRIES.join(","));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    state.hostView.current = view([order(NEW_ENTRIES, "4")], {});
    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    await expectOrderRefreshForTaskAfter(refreshCount);
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).toBe(
        `4:${NEW_ENTRIES.join(",")}`,
      ),
    );
    expect(screen.getByTestId("order").textContent).toBe(NEW_ENTRIES.join(","));
    expect(
      state.sessions.some(
        (session) =>
          !session.closed && session.method === "organization.subscribe",
      ),
    ).toBe(true);
    // No frame was delivered; the changed order came only from the refresh response.
  });

  it("uses the cloud order and conflict warning when an accepted command fails", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    vi.spyOn(toast, "warning");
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
    const message = BOT_ORDER_CONFLICT_MESSAGE;
    deliver(
      ordinary,
      view(undefined, {
        failures: [
          {
            commandIds: [command.commandId],
            scope: "botOrder:task-a",
            reason: "conflict",
            message,
          },
        ],
      }),
    );
    deliver(orders, view([order(CLOUD_ENTRIES, "5")], {}));
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe(
        CLOUD_ENTRIES.join(","),
      ),
    );
    conflictToast(message);
  });

  it("maps a pool conflict to the host conflict warning and refreshes the order", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    vi.spyOn(toast, "warning");
    vi.spyOn(toast, "error");
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const message = BOT_ORDER_CONFLICT_MESSAGE;
    act(() =>
      lastCommand().reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message,
          requestId: "request-1",
          method: "organization.command",
          fatalDetails: null,
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe(
        SERVED_ENTRIES.join(","),
      ),
    );
    await expectOrderRefreshForTaskAfter(refreshCount);
    conflictToast(message);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("shows the standard refusal toast and restores the served order", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    vi.spyOn(toast, "warning");
    vi.spyOn(toast, "error");
    const refreshCount = botOrderRefreshes().length;
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    const message = "Task organization access denied";
    act(() =>
      lastCommand().reject(
        new HostRpcError({
          code: "RPC_ERROR",
          message,
          requestId: "request-2",
          method: "organization.command",
          fatalDetails: null,
        }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("order").textContent).toBe(
        SERVED_ENTRIES.join(","),
      ),
    );
    await expectOrderRefreshForTaskAfter(refreshCount);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't save organization changes.",
    );
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("keeps the lock after leaving until the command outcome arrives", async () => {
    await renderTask(view([order(SERVED_ENTRIES, "3")], {}));
    fireEvent.click(screen.getByRole("button", { name: "save order" }));
    await waitFor(() => expect(state.commands).toHaveLength(1));
    expect(screen.getByTestId("order").textContent).toBe(NEW_ENTRIES.join(","));
    fireEvent.click(screen.getByRole("button", { name: "leave task" }));
    expect(screen.getByTestId("order").textContent).toBe(
      SERVED_ENTRIES.join(","),
    );
    expect(screen.getByTestId("edit").textContent).toBe("disabled");
    const call = lastCommand();
    const command = call.params as OrganizationCommand;
    const refreshCount = botOrderRefreshes().length;
    act(() =>
      call.resolve({
        commandId: command.commandId,
        disposition: "durably-accepted",
      }),
    );
    await expectOrderRefreshForTaskAfter(refreshCount);
    const orders = orderSession();
    if (orders === undefined) throw new Error("expected bot-order stream");
    deliver(orders, view([order(NEW_ENTRIES, "4")], {}));
    await waitFor(() =>
      expect(screen.getByTestId("edit").textContent).not.toBe("disabled"),
    );
    expect(screen.getByTestId("order").textContent).toBe(NEW_ENTRIES.join(","));
  });

  it("leaves labels and active History untouched by an order save and refresh", async () => {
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

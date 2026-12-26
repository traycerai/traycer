/**
 * The phone's artifact list on a task served as a whole list
 * (`epic.state.subscribe@1`) by a computer that names no artifact pair, while
 * its status stream is held and its records stream stays open. The list keeps
 * New artifact and the row's actions. A create goes to the computer at once; a
 * rename or delete waits in the write queue until the status answers, and no
 * longer: a records stream the app reopens is never answered here.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import {
  poolHostDirectoryEntry,
  POOL_HOST_ID,
} from "@traycer-clients/shared/host-client/host-directory";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { SwitcherArtifactsList } from "@/components/epic-canvas/mobile/switcher-artifacts-list";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { TooltipProvider } from "@/components/ui/tooltip";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { readHostServingDecision } from "@/lib/host/serving-decision";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  assertTestFixture,
  FakePoolEndpoint,
  poolStatusLaneSnapshot,
  type PoolEndpointSocket,
  type PoolTaskSubscription,
  type PoolWireObserver,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { createProxiedInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { laneArtifactRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const EPIC_ID = "epic-phone-status-hold";
const TAB_ID = "tab-phone-status-hold";
// The request context's user, which a queued write is sent only as.
const USER_ID = AUTHENTICATED_USER_FIXTURE_ID;
const AUTHORITY_EPOCH = "phone-status-authority";
const ARTIFACT_ID = "held-spec";

const pool = vi.hoisted(() => ({
  opener: null as ((hostId: string) => unknown) | null,
  client: null as object | null,
}));

vi.mock("@tanstack/react-virtual", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@tanstack/react-virtual")>();
  return {
    ...actual,
    // jsdom lays nothing out, so the scroller's height is reported here.
    useVirtualizer: (options: Parameters<typeof actual.useVirtualizer>[0]) =>
      actual.useVirtualizer({
        ...options,
        observeElementRect: (_instance, onRect) => {
          onRect({ width: 400, height: 1000 });
          return () => undefined;
        },
        measureElement: (element, _entry, instance) =>
          instance.options.estimateSize(
            Number(element.getAttribute("data-index")),
          ),
      }),
  };
});
vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : pool.client,
}));
vi.mock("@/lib/host/use-durable-stream-transport", async (importOriginal) => {
  // The provider's acquire effect depends on the opener's identity.
  const opener = (hostId: string): unknown => {
    if (pool.opener === null) throw new Error("no pool endpoint installed");
    return pool.opener(hostId);
  };
  return {
    ...(await importOriginal<
      typeof import("@/lib/host/use-durable-stream-transport")
    >()),
    useDurableStreamTransportFactory: () => opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "traycer-cloud-pool",
  useDerivedEffectiveHostId: () => "traycer-cloud-pool",
}));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));

let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

function openHandle(): OpenEpicStoreHandle {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  assertTestFixture(handle, "expected the task's open session");
  return handle;
}

function Panel(): ReactNode {
  if (useMaybeOpenEpicHandle() === null) return null;
  return (
    <EpicViewTabContext.Provider value={TAB_ID}>
      <SwitcherArtifactsList
        epicId={EPIC_ID}
        tabId={TAB_ID}
        onClose={() => undefined}
      />
    </EpicViewTabContext.Provider>
  );
}

interface ServedSubscription extends PoolTaskSubscription {
  readonly socket: PoolEndpointSocket;
}

interface ServedRequest {
  readonly socket: PoolEndpointSocket;
  readonly streamId: number;
  readonly method: string;
  readonly params: unknown;
}

interface Wire {
  readonly subscribes: (method: string) => number;
  /** Ask before the act that causes it. */
  readonly nextSubscribe: (method: string) => Promise<ServedSubscription>;
  /** Every unary that reached the computer, the liveness probe aside. */
  readonly requests: ServedRequest[];
  /** Ask before the act that causes it. */
  readonly nextRequest: (method: string) => Promise<ServedRequest>;
}

/** Records what reaches the computer; it answers no unary. */
function watchWire(endpoint: FakePoolEndpoint): Wire {
  const methods: string[] = [];
  const requests: ServedRequest[] = [];
  const waiting = new Map<string, (subscription: ServedSubscription) => void>();
  const awaited = new Map<string, (request: ServedRequest) => void>();
  const observer: PoolWireObserver = {
    onSubscribe: (socket, streamId, json) => {
      const method = json.method;
      if (typeof method !== "string") return;
      methods.push(method);
      waiting.get(method)?.({ socket, streamId, method });
      waiting.delete(method);
    },
    onClientStreamFrame: () => undefined,
  };
  endpoint.observer = observer;
  endpoint.requestHandler = (socket, streamId, json) => {
    if (typeof json.method !== "string") return;
    const request = {
      socket,
      streamId,
      method: json.method,
      params: json.params,
    };
    requests.push(request);
    awaited.get(request.method)?.(request);
    awaited.delete(request.method);
  };
  return {
    subscribes: (method) => methods.filter((seen) => seen === method).length,
    nextSubscribe: (method) =>
      new Promise((resolve) => {
        waiting.set(method, resolve);
      }),
    requests,
    nextRequest: (method) =>
      new Promise((resolve) => {
        awaited.set(method, resolve);
      }),
  };
}

/** Settles on the store publication that makes `reached` true. */
function storeReaches(
  reached: (state: OpenEpicState) => boolean,
): Promise<void> {
  const { store } = openHandle();
  if (reached(store.getState())) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = store.subscribe((state) => {
      if (!reached(state)) return;
      stop();
      resolve();
    });
  });
}

function wholeList() {
  const frame = epicStateSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    basis: "cold",
    authorityEpoch: AUTHORITY_EPOCH,
    position: 0,
    reconciledWithCloud: false,
    epicMeta: {
      revision: 0,
      meta: { title: "Whole list task", updatedAt: 1000 },
    },
    artifactRecords: [
      laneArtifactRecord({
        id: ARTIFACT_ID,
        kind: "spec",
        title: "Held spec",
        parentId: null,
        revision: 1,
      }),
    ],
    deletedArtifacts: [],
    commentThreads: [],
  });
  if (frame.kind !== "snapshot") throw new Error("expected state snapshot");
  return frame;
}

interface ServedTask {
  readonly wire: Wire;
  readonly status: ServedSubscription;
  readonly records: ServedSubscription;
}

/** Mounts the phone list over the pool transport and serves it the whole list. */
async function serveWholeListTask(): Promise<ServedTask> {
  const endpoint = new FakePoolEndpoint("wss://pool.test/phone-status-hold", {
    omittedStreamMethods: [],
    acknowledgeOpen: true,
  });
  const wire = watchWire(endpoint);
  const statusOpened = wire.nextSubscribe("epic.status.subscribe");
  const recordsOpened = wire.nextSubscribe("epic.state.subscribe");
  const entry = poolHostDirectoryEntry(endpoint.url);
  assertTestFixture(entry, "expected a pool directory row");
  const bearerSource = {
    identity: { userId: USER_ID },
    getBearerToken: () => "phone-hold-bearer",
  };
  const openTransport = () =>
    endpoint.openTransport(USER_ID, () => bearerSource);
  pool.opener = () => openTransport().durableTransport;
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const findHostById = (hostId: string) =>
    hostId === POOL_HOST_ID ? entry : null;
  // A real client over the pool's messenger, so a unary is seen on the wire.
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById,
    messenger: openTransport().remoteTransport.messenger,
    routing: {
      plan: createHostRpcTierPlan(entry),
      selectedHostId: () => null,
      serving: () => readHostServingDecision(findHostById),
    },
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "phone-hold-bearer",
    }),
  );
  pool.client = spine.createRequesterForHostId(POOL_HOST_ID);

  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
          <Panel />
        </TestEpicSessionTab>
      </TooltipProvider>
    </QueryClientProvider>,
  );

  const status = await act(() => statusOpened);
  act(() =>
    status.socket.sendStreamFrame(
      status.streamId,
      poolStatusLaneSnapshot(AUTHORITY_EPOCH),
      null,
    ),
  );
  const records = await act(() => recordsOpened);
  act(() =>
    records.socket.sendStreamFrame(records.streamId, wholeList(), null),
  );
  await screen.findByTestId(`switcher-artifact-node-${ARTIFACT_ID}`);
  return { wire, status, records };
}

interface Hold {
  readonly replacement: ServedSubscription;
}

/** Ends the status stream alone and leaves its replacement unanswered. */
async function holdStatus(task: ServedTask): Promise<Hold> {
  const reopened = task.wire.nextSubscribe("epic.status.subscribe");
  act(() =>
    task.status.socket.sendFatal(task.status.streamId, {
      code: "TASK_READ_UNAVAILABLE",
      reason: "Cloud task access could not be confirmed",
      retryable: true,
      incompatibleMethods: null,
      upgradeGuidance: null,
    }),
  );
  const replacement = await act(() => reopened);
  expect(replacement.streamId).not.toBe(task.status.streamId);
  await act(() =>
    storeReaches((state) => state.hostTransportStatus === "reconnecting"),
  );
  expect(openHandle().store.getState().permissionRole).toBeNull();
  expect(task.wire.subscribes("epic.state.subscribe")).toBe(1);
  return { replacement };
}

function isDisabled(element: HTMLElement): boolean {
  return (
    element.hasAttribute("disabled") ||
    element.hasAttribute("data-disabled") ||
    element.getAttribute("aria-disabled") === "true"
  );
}

function sentMethods(task: ServedTask): string[] {
  return task.wire.requests.map((request) => request.method);
}

function queuedKinds(): string[] {
  return openHandle()
    .store.getState()
    .writeCommands.map((command) => command.intent.kind);
}

async function expectQueued(kind: string): Promise<void> {
  await act(() =>
    storeReaches((state) =>
      state.writeCommands.some((command) => command.intent.kind === kind),
    ),
  );
  expect(queuedKinds()).toEqual([kind]);
}

/** Answers the held status and returns the first `method` sent after it. */
async function recover(
  task: ServedTask,
  hold: Hold,
  method: string,
): Promise<ServedRequest> {
  const sent = task.wire.nextRequest(method);
  act(() =>
    hold.replacement.socket.sendStreamFrame(
      hold.replacement.streamId,
      poolStatusLaneSnapshot(AUTHORITY_EPOCH),
      null,
    ),
  );
  return act(() => sent);
}

async function renameRow(title: string): Promise<void> {
  await openMenu(screen.getByTestId(`switcher-more-${ARTIFACT_ID}`));
  fireEvent.click(screen.getByTestId(`switcher-rename-${ARTIFACT_ID}`));
  fireEvent.change(
    await screen.findByTestId(`switcher-rename-input-${ARTIFACT_ID}`),
    { target: { value: title } },
  );
  const save = screen.getByTestId(`switcher-rename-save-${ARTIFACT_ID}`);
  expect(isDisabled(save)).toBe(false);
  fireEvent.click(save);
}

async function openMenu(trigger: HTMLElement): Promise<void> {
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  await screen.findByRole("menu");
}

beforeEach(() => {
  window.localStorage.clear();
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createProxiedInProcessEpicRuntimeWorker().createWorker(),
  );
  __getOpenEpicRegistryForTests().disposeAll();
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId: USER_ID, userName: USER_ID, email: USER_ID },
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useSelectionAuthorityStore.getState().reset();
  resetNegotiatedManifests();
  pool.opener = null;
  pool.client = null;
});

describe("the phone artifact list through a whole-list status hold", () => {
  it("keeps the row, New artifact and the row actions enabled", async () => {
    const task = await serveWholeListTask();
    const row = screen.getByTestId(`switcher-artifact-node-${ARTIFACT_ID}`);

    await holdStatus(task);

    expect(screen.getByTestId(`switcher-artifact-node-${ARTIFACT_ID}`)).toBe(
      row,
    );
    expect(isDisabled(screen.getByTestId("switcher-new-artifact"))).toBe(false);
    await openMenu(screen.getByTestId(`switcher-more-${ARTIFACT_ID}`));
    for (const action of ["rename", "delete"]) {
      expect(
        isDisabled(screen.getByTestId(`switcher-${action}-${ARTIFACT_ID}`)),
      ).toBe(false);
    }
  });

  it("leaves the records stream open while the status is held", async () => {
    const task = await serveWholeListTask();

    await holdStatus(task);

    expect(task.records.socket.clientClosedStreamIds).not.toContain(
      task.records.streamId,
    );
  });

  it("sends New artifact to the computer while the status is held", async () => {
    const task = await serveWholeListTask();
    await holdStatus(task);

    await openMenu(screen.getByTestId("switcher-new-artifact"));
    const sent = task.wire.nextRequest("epic.createArtifact");
    fireEvent.click(screen.getByTestId("switcher-new-artifact-spec"));

    expect((await act(() => sent)).params).toEqual({
      epicId: EPIC_ID,
      parentId: null,
      artifactType: "spec",
      title: "New spec",
    });
    expect(openHandle().store.getState().hostTransportStatus).toBe(
      "reconnecting",
    );
    expect(queuedKinds()).toEqual([]);
  });

  it("sends a rename at once when nothing is held", async () => {
    const task = await serveWholeListTask();
    const sent = task.wire.nextRequest("epic.renameArtifact");

    await renameRow("Renamed");

    await act(() => sent);
    expect(sentMethods(task)).toEqual(["epic.renameArtifact"]);
  });

  it("sends a queued rename on the status answer alone", async () => {
    const task = await serveWholeListTask();
    const hold = await holdStatus(task);

    await renameRow("Renamed while held");

    await expectQueued("rename-artifact");
    expect(sentMethods(task)).toEqual([]);
    const sent = await recover(task, hold, "epic.renameArtifact");
    expect(sent.params).toMatchObject({
      epicId: EPIC_ID,
      artifactId: ARTIFACT_ID,
      title: "Renamed while held",
    });
    expect(sentMethods(task)).toEqual(["epic.renameArtifact"]);
  });

  it("sends a queued delete on the status answer alone", async () => {
    const task = await serveWholeListTask();
    const hold = await holdStatus(task);

    await openMenu(screen.getByTestId(`switcher-more-${ARTIFACT_ID}`));
    fireEvent.click(screen.getByTestId(`switcher-delete-${ARTIFACT_ID}`));
    const confirm = within(await screen.findByRole("dialog")).getByRole(
      "button",
      { name: "Delete" },
    );
    expect(isDisabled(confirm)).toBe(false);
    fireEvent.click(confirm);

    await expectQueued("delete-artifact");
    expect(sentMethods(task)).toEqual([]);
    const sent = await recover(task, hold, "epic.deleteArtifact");
    expect(sent.params).toMatchObject({
      epicId: EPIC_ID,
      artifactId: ARTIFACT_ID,
    });
    expect(sentMethods(task)).toEqual(["epic.deleteArtifact"]);
  });
});

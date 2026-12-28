/**
 * A task served as a whole list (`epic.state.subscribe@1`) by a computer that
 * names no artifact pair. While either its records or its status stream is
 * being reopened, the list already drawn keeps its row menu, Delete dialog,
 * Rename draft and bulk selection. Rename can queue during the hold, while
 * Delete confirmation waits for current membership. A refusal for good replaces the panel with the task's error.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, vi } from "vitest";
import {
  poolHostDirectoryEntry,
  POOL_HOST_ID,
} from "@traycer-clients/shared/host-client/host-directory";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { IFileSaveHost } from "@traycer-clients/shared/platform/runner-host";
import { createHostRpcTierPlan } from "@traycer-clients/shared/host-client/host-rpc-routing";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@traycer/protocol/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostRpcSchedulingPolicy } from "@/lib/host-rpc-policy/host-method-policy-table";
import { bodySeed } from "@/lib/host/test-support/fake-index-export-stream-client";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { EPIC_ID, TAB_ID, Sidebar } from "./whole-list-records-hold-sidebar";
import { TooltipProvider } from "@/components/ui/tooltip";
import { taskPanelLayout } from "@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout";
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
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
import { createProxiedInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import { laneArtifactRecord } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { projectionHasCurrentArtifactMembership } from "@/lib/registries/artifact-index-seam";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const USER_ID = AUTHENTICATED_USER_FIXTURE_ID;
const AUTHORITY_EPOCH = "whole-list-authority";
export const ARTIFACT_ID = "held-spec";

/** The export's archive builder and its save to disk. */
const exporting = vi.hoisted(() => ({
  create: vi.fn(),
  save: vi.fn(),
}));

const pool = vi.hoisted(() => ({
  opener: null as ((hostId: string) => unknown) | null,
  client: null as HostClient<HostRpcRegistry> | null,
}));

vi.mock("@tanstack/react-virtual", async (importOriginal) =>
  (
    await import("@/components/task-bots/task-panel/__tests__/task-panel-virtual-layout")
  ).mockReactVirtual(importOriginal),
);
vi.mock(
  "@/components/epic-canvas/sidebar/use-simulator-panel-availability",
  () => ({ useSimulatorPanelAvailability: () => false }),
);
vi.mock(
  "@/components/task-bots/task-panel/task-rail-bodies",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@/components/task-bots/task-panel/task-rail-bodies")
    >()),
    BotsRailBody: () => null,
    BotsRailCount: () => null,
    BotsRailAdd: () => null,
  }),
);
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
vi.mock("@/hooks/host/use-effective-host-id", async () => {
  const { POOL_HOST_ID } =
    await import("@traycer-clients/shared/host-client/host-directory");
  return {
    useEffectiveHostId: () => POOL_HOST_ID,
    useDerivedEffectiveHostId: () => POOL_HOST_ID,
  };
});
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));

vi.mock("@/lib/artifacts/artifact-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/artifacts/artifact-export")>()),
  createArtifactExport: exporting.create,
}));
vi.mock("@/hooks/files/use-file-save-host", () => {
  const fileSave: IFileSaveHost = {
    saveFile: exporting.save,
    openSavedFile: null,
    downloadFile: null,
    saveRoute: "download",
    downloadUrl: null,
  };
  return { useFileSaveHost: () => fileSave };
});

let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

function openHandle(): OpenEpicStoreHandle {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  assertTestFixture(handle, "expected the task's open session");
  return handle;
}

interface ServedSubscription extends PoolTaskSubscription {
  readonly socket: PoolEndpointSocket;
}

interface SubscribeWatch {
  readonly count: (method: string) => number;
  /** Ask before the act that causes it. */
  readonly next: (method: string) => Promise<ServedSubscription>;
  readonly onNext: (
    method: string,
    answer: (subscription: ServedSubscription) => void,
  ) => void;
}

/** The subscribes the pool receives, as it receives them. */
function watchSubscribes(endpoint: FakePoolEndpoint): SubscribeWatch {
  const methods: string[] = [];
  const waiting = new Map<string, (subscription: ServedSubscription) => void>();
  const observer: PoolWireObserver = {
    onSubscribe: (socket, streamId, json) => {
      const method = json.method;
      if (typeof method !== "string") return;
      methods.push(method);
      const answer = waiting.get(method);
      waiting.delete(method);
      answer?.({ socket, streamId, method });
    },
    onClientStreamFrame: (socket, streamId, frame) => {
      if (frame.kind === "ping") {
        socket.sendStreamFrame(
          streamId,
          { kind: "pong", hasBinaryPayload: false },
          null,
        );
      }
    },
  };
  endpoint.observer = observer;
  return {
    count: (method) => methods.filter((seen) => seen === method).length,
    onNext: (method, answer) => {
      waiting.set(method, answer);
    },
    next: (method) =>
      new Promise((resolve) => {
        waiting.set(method, resolve);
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

export interface ServedTask {
  readonly wire: SubscribeWatch;
  readonly status: ServedSubscription;
  records: ServedSubscription;
  readonly queries: QueryClient;
}

/** Mounts the sidebar over the pool transport and serves it the whole list. */
async function serveWholeListTask(): Promise<ServedTask> {
  const endpoint = new FakePoolEndpoint("wss://pool.test/whole-list-hold", {
    omittedStreamMethods: [],
    acknowledgeOpen: true,
  });
  const wire = watchSubscribes(endpoint);
  const statusOpened = wire.next("epic.status.subscribe");
  const recordsOpened = wire.next("epic.state.subscribe");
  const entry = poolHostDirectoryEntry(endpoint.url);
  assertTestFixture(entry, "expected a pool directory row");
  const bearerToken = "whole-list-bearer";
  const bearerSource = {
    identity: { userId: USER_ID },
    getBearerToken: () => bearerToken,
  };
  const openTransport = () =>
    endpoint.openTransport(USER_ID, () => bearerSource);
  pool.opener = () => openTransport().durableTransport;

  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const requester = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    schedulingPolicy: hostRpcSchedulingPolicy,
    invalidator: createHostQueryInvalidator(queries),
    findHostById: (hostId) => (hostId === POOL_HOST_ID ? entry : null),
    messenger: openTransport().remoteTransport.messenger,
    routing: {
      plan: createHostRpcTierPlan(entry),
      selectedHostId: () => null,
      serving: () => ({
        servingPeer: entry,
        servingPeerMethods: null,
        servingPeerEnvironmentId: null,
      }),
    },
  });
  requester.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken,
    }),
  );
  pool.client = requester.createRequesterForHostId(POOL_HOST_ID);
  render(
    <QueryClientProvider client={queries}>
      <TooltipProvider>
        <EpicSessionLifecycleBridge>
          <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
            <Sidebar />
          </TestEpicSessionTab>
        </EpicSessionLifecycleBridge>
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
  await screen.findByTestId(`epic-sidebar-item-${ARTIFACT_ID}`);
  return { wire, status, records, queries };
}

/** Serves the newly opened records subscription and then the export's body. */
export async function serveFreshExport(
  task: ServedTask,
  press: () => void,
): Promise<void> {
  const freshRecords = task.wire.next("epic.state.subscribe");
  const exportBody = task.wire.next("artifact.subscribe");
  press();
  const records = await act(() => freshRecords);
  task.records = records;
  act(() =>
    records.socket.sendStreamFrame(records.streamId, wholeList(), null),
  );

  const body = await act(() => exportBody);
  act(() =>
    body.socket.sendStreamFrame(
      body.streamId,
      {
        kind: "doc",
        authorityEpoch: AUTHORITY_EPOCH,
        artifactId: ARTIFACT_ID,
        docGuid: "document-from-pool",
        stateVectorBase64: "AA==",
        hasBinaryPayload: true,
      },
      bodySeed(ARTIFACT_ID, "# Held spec"),
    ),
  );
}

function retryableRefusal(socket: PoolEndpointSocket, streamId: number): void {
  socket.sendFatal(streamId, {
    code: "TASK_READ_UNAVAILABLE",
    reason: "Cloud task access could not be confirmed",
    retryable: true,
    incompatibleMethods: null,
    upgradeGuidance: null,
  });
}

/** Ends the records stream alone and leaves its replacement unanswered. */
async function holdRecords(task: ServedTask): Promise<() => Promise<void>> {
  const reopened = task.wire.next("epic.state.subscribe");
  act(() => retryableRefusal(task.records.socket, task.records.streamId));
  const replacement = await act(() => reopened);
  expect(replacement.streamId).not.toBe(task.records.streamId);
  // A build that names no mode for this status has none to withdraw.
  await act(() => storeReaches((state) => state.artifactRecordMode === null));
  expect(task.wire.count("epic.status.subscribe")).toBe(1);
  return async () => {
    await act(async () => {
      replacement.socket.sendStreamFrame(
        replacement.streamId,
        wholeList(),
        null,
      );
      await storeReaches(projectionHasCurrentArtifactMembership);
    });
  };
}

/** Ends the status stream alone and leaves its replacement unanswered. */
async function holdStatus(task: ServedTask): Promise<() => Promise<void>> {
  const recordsBeforeHold = task.wire.count("epic.state.subscribe");
  const reopened = task.wire.next("epic.status.subscribe");
  act(() => retryableRefusal(task.status.socket, task.status.streamId));
  const replacement = await act(() => reopened);
  expect(replacement.streamId).not.toBe(task.status.streamId);
  await act(() =>
    storeReaches((state) => state.hostTransportStatus === "reconnecting"),
  );
  await act(() => storeReaches((state) => state.artifactRecordMode === null));
  expect(task.wire.count("epic.state.subscribe")).toBe(recordsBeforeHold);
  return async () => {
    task.wire.onNext("epic.state.subscribe", ({ socket, streamId }) =>
      socket.sendStreamFrame(streamId, wholeList(), null),
    );
    act(() =>
      replacement.socket.sendStreamFrame(
        replacement.streamId,
        poolStatusLaneSnapshot(AUTHORITY_EPOCH),
        null,
      ),
    );
    await act(() => storeReaches(projectionHasCurrentArtifactMembership));
  };
}

function openRowMenu(): void {
  fireEvent.click(screen.getByTestId(`epic-sidebar-more-${ARTIFACT_ID}`));
}

function queuedWrites(): string {
  return JSON.stringify(openHandle().store.getState().writeCommands);
}

async function expectQueued(written: string): Promise<void> {
  await act(() =>
    storeReaches((state) =>
      JSON.stringify(state.writeCommands).includes(written),
    ),
  );
  expect(queuedWrites()).toContain(written);
}

export async function expectOneQueuedDelete(): Promise<void> {
  const isDelete = (command: OpenEpicState["writeCommands"][number]) =>
    command.intent.kind === "delete-artifact" &&
    command.intent.artifactId === ARTIFACT_ID;
  await act(() => storeReaches((state) => state.writeCommands.some(isDelete)));
  expect(
    openHandle().store.getState().writeCommands.filter(isDelete),
  ).toHaveLength(1);
}

beforeEach(() => {
  window.localStorage.clear();
  taskPanelLayout.reset();
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  __setEpicRuntimeWorkerFactoryForTests(() =>
    createProxiedInProcessEpicRuntimeWorker().createWorker(),
  );
  __getOpenEpicRegistryForTests().disposeAll();
  resetNegotiatedManifests();
  useAuthStore.setState({
    status: "signed-in",
    namedRetirementAccountId: null,
    profile: { userId: USER_ID, userName: USER_ID, email: USER_ID },
    contextMetadata: { userId: USER_ID, username: USER_ID },
  });
  useLeftPanelStore.getState().setActivePanelId(TAB_ID, "artifacts");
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
  exporting.create.mockReset();
  exporting.save.mockReset();
});

export {
  holdRecords,
  holdStatus,
  serveWholeListTask,
  openRowMenu,
  queuedWrites,
  expectQueued,
  exporting,
  openHandle,
  storeReaches,
};

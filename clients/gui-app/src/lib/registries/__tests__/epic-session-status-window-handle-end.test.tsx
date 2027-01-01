/**
 * A rename queued while a whole-list task's status stream is down, when the
 * task's session then ends: the task is followed to Traycer cloud after a
 * move, or the person signs out. The queued rename reaches no computer.
 */
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  POOL_HOST_ID,
  poolHostDirectoryEntry,
} from "@traycer-clients/shared/host-client/host-directory";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import type { HostClient } from "@traycer-clients/shared/host-client/host-client";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { AUTHENTICATED_USER_FIXTURE_ID } from "@traycer-clients/shared/test-fixtures/authenticated-user";
import {
  createTwoPeerHostClient,
  type TwoPeerHostClient,
} from "@/lib/host/test-support/two-peer-host-client";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  disposeAllOpenEpicSessions,
} from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { setTestEpicSessionHostClientResolver } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertTestFixture,
  FakePoolEndpoint,
  poolStatusLaneSnapshot,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { TestEpicSessionTab } from "@/lib/registries/test-support/test-epic-session-tab";
import {
  openTaskHandle,
  storeReaches,
  watchWholeListWire,
  wholeListFrame,
  type ServedSubscription,
  type WholeListWire,
} from "@/lib/registries/test-support/whole-list-pool-rig";
import { createProxiedInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { EpicSessionEndedError } from "@/stores/epics/open-epic/store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const EPIC_ID = "epic-status-window";
const TAB_ID = "tab-status-window";
// The request context's user, which a queued write is sent only as.
const USER_ID = AUTHENTICATED_USER_FIXTURE_ID;
const AUTHORITY_EPOCH = "status-window-authority";
const WHOLE_LIST = { authorityEpoch: AUTHORITY_EPOCH, artifactId: "held-spec" };
const COMPUTER_ID = mockLocalHostEntry.hostId;

const world = vi.hoisted(() => ({
  opener: null as ((hostId: string) => unknown) | null,
  clients: null as ((hostId: string) => unknown) | null,
}));

vi.mock("@/lib/host", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/host")>()),
  useAuthService: () => ({
    revalidateCurrentContext: () => Promise.resolve({ kind: "valid" as const }),
  }),
}));
vi.mock("@/hooks/host/use-host-client-for-host-id", () => ({
  useHostClientForHostId: (hostId: string | null) =>
    hostId === null ? null : world.clients?.(hostId),
}));
vi.mock("@/lib/host/use-durable-stream-transport", async (importOriginal) => {
  // The provider's acquire effect depends on the opener's identity.
  const opener = (hostId: string): unknown => {
    if (world.opener === null) throw new Error("no pool endpoint installed");
    return world.opener(hostId);
  };
  return {
    ...(await importOriginal<
      typeof import("@/lib/host/use-durable-stream-transport")
    >()),
    useDurableStreamTransportFactory: () => opener,
  };
});
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "mock-local",
  useDerivedEffectiveHostId: () => "mock-local",
}));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));

let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

interface Server {
  readonly endpoint: FakePoolEndpoint;
  readonly wire: WholeListWire;
}

function server(name: string): Server {
  const endpoint = new FakePoolEndpoint(`wss://pool.test/${name}`, {
    omittedStreamMethods: [],
    acknowledgeOpen: true,
  });
  return {
    endpoint,
    wire: watchWholeListWire(endpoint),
  };
}

interface Served {
  readonly status: ServedSubscription;
  readonly records: ServedSubscription;
}

/** Answers the status and records streams `opened` asks for. */
async function serve(opened: {
  readonly status: Promise<ServedSubscription>;
  readonly records: Promise<ServedSubscription>;
}): Promise<Served> {
  const status = await act(() => opened.status);
  act(() =>
    status.socket.sendStreamFrame(
      status.streamId,
      poolStatusLaneSnapshot(AUTHORITY_EPOCH),
      null,
    ),
  );
  const records = await act(() => opened.records);
  act(() =>
    records.socket.sendStreamFrame(
      records.streamId,
      wholeListFrame(WHOLE_LIST),
      null,
    ),
  );
  return { status, records };
}

function nextStreams(of: Server) {
  return {
    status: of.wire.nextSubscribe("epic.status.subscribe"),
    records: of.wire.nextSubscribe("epic.state.subscribe"),
  };
}

interface Task {
  readonly clients: TwoPeerHostClient;
  readonly computer: Server;
  readonly cloud: Server;
  readonly held: Served;
  readonly handle: OpenEpicStoreHandle;
  /** Resolves to the session error when the queued rename's session ends. */
  readonly queued: Promise<unknown>;
}

/** A computer's whole-list task whose status stream is down, a rename queued. */
async function queueRenameInStatusWindow(): Promise<Task> {
  const computer = server("computer");
  const cloud = server("cloud");
  const poolEntry = poolHostDirectoryEntry(cloud.endpoint.url);
  assertTestFixture(poolEntry, "expected a pool directory row");
  // Each server has its own session in the transport's cache.
  world.opener = (hostId) => {
    const serving = hostId === POOL_HOST_ID ? cloud : computer;
    const userId = hostId === POOL_HOST_ID ? USER_ID : `${USER_ID}-computer`;
    return serving.endpoint.openTransport(userId, () => ({
      identity: { userId },
      getBearerToken: () => "status-window-bearer",
    })).durableTransport;
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const clients = createTwoPeerHostClient({
    queryClient,
    computer: mockLocalHostEntry,
    computerHandlers: {},
    poolHandlers: {
      "epic.renameArtifact": () => ({ updated: true, committedSeq: null }),
    },
  });
  const resolve = (hostId: string): HostClient<HostRpcRegistry> | null =>
    clients.spine.createRequesterForHostId(hostId);
  world.clients = resolve;
  setTestEpicSessionHostClientResolver(resolve);
  const opened = nextStreams(computer);

  render(
    <QueryClientProvider client={queryClient}>
      <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
        {null}
      </TestEpicSessionTab>
    </QueryClientProvider>,
  );

  const held = await serve(opened);
  const handle = openTaskHandle(EPIC_ID);
  await act(() =>
    storeReaches(
      handle,
      (state) =>
        state.epic.title === "Whole list task" && state.permissionRole !== null,
    ),
  );
  expect(handle.hostId).toBe(COMPUTER_ID);
  const reopened = computer.wire.nextSubscribe("epic.status.subscribe");
  act(() =>
    held.status.socket.sendFatal(held.status.streamId, {
      code: "TASK_READ_UNAVAILABLE",
      reason: "Cloud task access could not be confirmed",
      retryable: true,
      incompatibleMethods: null,
      upgradeGuidance: null,
    }),
  );
  await act(() => reopened);
  await act(() =>
    storeReaches(
      handle,
      (state) => state.hostTransportStatus === "reconnecting",
    ),
  );
  const commandId = await act(() =>
    Promise.resolve(
      handle.store.getState().submitWriteCommand({
        kind: "rename-artifact",
        artifactId: WHOLE_LIST.artifactId,
        title: "Queued in the window",
      }),
    ),
  );
  assertTestFixture(commandId, "expected the window's rename to queue");
  assertTestFixture(commandId !== "busy", "expected a free field");
  await act(() =>
    storeReaches(handle, (state) => state.writeCommands.length === 1),
  );
  expect(clients.methodsSentTo("computer")).not.toContain(
    "epic.renameArtifact",
  );
  const queued = handle.store
    .getState()
    .waitForWriteCommand(commandId)
    .catch((error: unknown) => error);
  return { clients, computer, cloud, held, handle, queued };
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
  setTestEpicSessionHostClientResolver(null);
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  useSelectionAuthorityStore.getState().reset();
  resetNegotiatedManifests();
  world.opener = null;
  world.clients = null;
});

function renameTitles(task: Task, peer: "computer" | "pool"): unknown[] {
  return task.clients[peer].calls
    .filter((call) => call.method === "epic.renameArtifact")
    .map((call): unknown => Reflect.get(Object(call.params), "title"));
}

describe("a rename queued in a whole-list task's status window", () => {
  it("is not sent by either session once the task is followed to Traycer cloud", async () => {
    const task = await queueRenameInStatusWindow();
    const opened = nextStreams(task.cloud);

    act(() => {
      expect(
        getEpicSessionController().followMovedTask(EPIC_ID, COMPUTER_ID),
      ).toBe(true);
    });
    await serve(opened);
    expect(await task.queued).toBeInstanceOf(EpicSessionEndedError);
    const successor = openTaskHandle(EPIC_ID);
    await act(() =>
      storeReaches(
        successor,
        (state) =>
          state.epic.title === "Whole list task" &&
          state.permissionRole !== null,
      ),
    );
    expect(successor).not.toBe(task.handle);
    expect(successor.hostId).toBe(POOL_HOST_ID);
    expect(successor.store.getState().writeCommands).toEqual([]);

    // A rename made on the successor is the one that reaches Traycer cloud.
    await act(async () => {
      const state = successor.store.getState();
      const commandId = await state.submitWriteCommand({
        kind: "rename-artifact",
        artifactId: WHOLE_LIST.artifactId,
        title: "Made after the move",
      });
      assertTestFixture(commandId, "expected the successor to queue it");
      assertTestFixture(commandId !== "busy", "expected a free field");
      await state.waitForWriteCommand(commandId);
    });

    expect(renameTitles(task, "pool")).toEqual(["Made after the move"]);
    expect(renameTitles(task, "computer")).toEqual([]);
  });

  it("is dropped with the session when the person signs out", async () => {
    const task = await queueRenameInStatusWindow();

    // What the auth lifecycle bridge does with task sessions at sign-out.
    act(() => {
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
      });
      disposeAllOpenEpicSessions();
    });

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBeNull();
    expect(await task.queued).toBeInstanceOf(EpicSessionEndedError);
    expect(renameTitles(task, "computer")).toEqual([]);
    expect(renameTitles(task, "pool")).toEqual([]);
  });
});

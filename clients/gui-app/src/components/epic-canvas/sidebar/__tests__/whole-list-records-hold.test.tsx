/**
 * A task served as a whole list (`epic.state.subscribe@1`) by a computer that
 * names no artifact pair. While either its records or its status stream is
 * being reopened, the list already drawn keeps its row menu, Delete dialog,
 * Rename draft and bulk selection, and what they confirm still reaches the
 * write queue. A refusal for good replaces the panel with the task's error.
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
import * as Y from "yjs";
import {
  poolHostDirectoryEntry,
  POOL_HOST_ID,
} from "@traycer-clients/shared/host-client/host-directory";
import { resetNegotiatedManifests } from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { epicStateSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/state-subscribe";
import { EpicLeftPanelHost } from "@/components/epic-canvas/sidebar/epic-sidebar";
import { SnapshotLoadingProvider } from "@/components/epic-canvas/snapshots/snapshot-loading-context";
import { EpicViewTabContext } from "@/components/epic-canvas/view-tab-context";
import { SidebarProvider } from "@/components/ui/sidebar";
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
import {
  useEpicSnapshotFetchError,
  useEpicSnapshotLoaded,
} from "@/lib/epic-selectors";
import { EpicSessionLifecycleBridge } from "@/providers/auth-lifecycle-bridge";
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
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const EPIC_ID = "epic-whole-list-hold";
const TAB_ID = "tab-whole-list-hold";
const USER_ID = "user-whole-list-hold";
const AUTHORITY_EPOCH = "whole-list-authority";
const ARTIFACT_ID = "held-spec";

/** The export's archive builder and its save to disk. */
const exporting = vi.hoisted(() => ({
  create: vi.fn(),
  save: vi.fn(),
}));

const pool = vi.hoisted(() => ({
  opener: null as ((hostId: string) => unknown) | null,
  client: null as object | null,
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
vi.mock("@/hooks/host/use-effective-host-id", () => ({
  useEffectiveHostId: () => "traycer-cloud-pool",
  useDerivedEffectiveHostId: () => "traycer-cloud-pool",
}));
vi.mock("@/hooks/host/use-selection-authority-attached", () => ({
  useSelectionAuthorityAttached: () => true,
}));

// This pool serves no artifact body lane, so the export is handed its body.
vi.mock("@/lib/epic-replica-reads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/epic-replica-reads")>()),
  holdArtifactBody: () =>
    Promise.resolve({
      fragment: new Y.Doc().getXmlFragment("body"),
      release: () => undefined,
    }),
}));
vi.mock("@/lib/artifacts/artifact-export", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/artifacts/artifact-export")>()),
  createArtifactExport: exporting.create,
  serializeArtifactMarkdown: () => "# Held spec",
}));
vi.mock("@/lib/files/save-blob-to-disk", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/files/save-blob-to-disk")>()),
  saveBlobToDisk: exporting.save,
}));

let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

function openHandle(): OpenEpicStoreHandle {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC_ID);
  assertTestFixture(handle, "expected the task's open session");
  return handle;
}

/** The snapshot scope the app's sidebar column feeds its panels. */
function Sidebar(): ReactNode {
  const handle = useMaybeOpenEpicHandle();
  const snapshotLoaded = useEpicSnapshotLoaded();
  const snapshotFetchError = useEpicSnapshotFetchError();
  if (handle === null) return null;
  return (
    <EpicViewTabContext.Provider value={TAB_ID}>
      <SnapshotLoadingProvider value={{ snapshotLoaded, snapshotFetchError }}>
        <SidebarProvider>
          <EpicLeftPanelHost epicId={EPIC_ID} tabId={TAB_ID} />
        </SidebarProvider>
      </SnapshotLoadingProvider>
    </EpicViewTabContext.Provider>
  );
}

interface ServedSubscription extends PoolTaskSubscription {
  readonly socket: PoolEndpointSocket;
}

interface SubscribeWatch {
  readonly count: (method: string) => number;
  /** Ask before the act that causes it. */
  readonly next: (method: string) => Promise<ServedSubscription>;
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
      waiting.get(method)?.({ socket, streamId, method });
      waiting.delete(method);
    },
    onClientStreamFrame: () => undefined,
  };
  endpoint.observer = observer;
  return {
    count: (method) => methods.filter((seen) => seen === method).length,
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

interface ServedTask {
  readonly wire: SubscribeWatch;
  readonly status: ServedSubscription;
  readonly records: ServedSubscription;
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
  pool.client = {
    request: vi.fn(() => new Promise(() => undefined)),
    getActiveHost: () => entry,
    getActiveHostId: () => POOL_HOST_ID,
    getRequestContextUserId: () => USER_ID,
    getRequestContext: () => null,
    onChange: () => () => undefined,
  };
  const bearerSource = {
    identity: { userId: USER_ID },
    getBearerToken: () => "whole-list-bearer",
  };
  pool.opener = () =>
    endpoint.openTransport(USER_ID, () => bearerSource).durableTransport;

  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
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
async function holdRecords(task: ServedTask): Promise<void> {
  const reopened = task.wire.next("epic.state.subscribe");
  act(() => retryableRefusal(task.records.socket, task.records.streamId));
  const replacement = await act(() => reopened);
  expect(replacement.streamId).not.toBe(task.records.streamId);
  // A build that names no mode for this status has none to withdraw.
  await act(() => storeReaches((state) => state.artifactRecordMode === null));
  expect(task.wire.count("epic.status.subscribe")).toBe(1);
}

/** Ends the status stream alone and leaves its replacement unanswered. */
async function holdStatus(task: ServedTask): Promise<void> {
  const reopened = task.wire.next("epic.status.subscribe");
  act(() => retryableRefusal(task.status.socket, task.status.streamId));
  const replacement = await act(() => reopened);
  expect(replacement.streamId).not.toBe(task.status.streamId);
  await act(() =>
    storeReaches((state) => state.hostTransportStatus === "reconnecting"),
  );
  await act(() => storeReaches((state) => state.artifactRecordMode === null));
  expect(task.wire.count("epic.state.subscribe")).toBe(1);
}

/** The computer refuses the task for good: the connection reads closed. */
async function closeConnection(task: ServedTask): Promise<void> {
  act(() =>
    task.status.socket.sendFatal(task.status.streamId, {
      code: "INTERNAL_ERROR",
      reason: "The task stream ended",
      retryable: false,
      incompatibleMethods: null,
      upgradeGuidance: null,
    }),
  );
  await act(() =>
    storeReaches((state) => state.hostTransportStatus === "closed"),
  );
}

function openRowMenu(): void {
  fireEvent.click(screen.getByTestId(`epic-sidebar-more-${ARTIFACT_ID}`));
}

function menuEntry(action: "rename" | "delete"): HTMLElement {
  return screen.getByTestId(`epic-sidebar-${action}-${ARTIFACT_ID}`);
}

function isDisabled(element: HTMLElement): boolean {
  return (
    element.hasAttribute("disabled") ||
    element.hasAttribute("data-disabled") ||
    element.getAttribute("aria-disabled") === "true"
  );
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

describe.each([
  { stream: "records", hold: holdRecords },
  { stream: "status", hold: holdStatus },
])(
  "a whole-list task's sidebar while its $stream stream reopens",
  ({ hold }) => {
    it("keeps an open row menu with Rename and Delete offered", async () => {
      const task = await serveWholeListTask();
      openRowMenu();
      await screen.findByTestId(`epic-sidebar-rename-${ARTIFACT_ID}`);
      const rename = menuEntry("rename");
      const remove = menuEntry("delete");

      await hold(task);

      expect(menuEntry("rename")).toBe(rename);
      expect(menuEntry("delete")).toBe(remove);
      expect(isDisabled(rename)).toBe(false);
      expect(isDisabled(remove)).toBe(false);
    });

    it("keeps an open Delete dialog and queues the confirmed delete", async () => {
      const task = await serveWholeListTask();
      openRowMenu();
      fireEvent.click(
        await screen.findByTestId(`epic-sidebar-delete-${ARTIFACT_ID}`),
      );
      const dialog = await screen.findByRole("dialog");

      await hold(task);

      expect(screen.getByRole("dialog")).toBe(dialog);
      const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "Delete",
      });
      expect(confirm.disabled).toBe(false);
      expect(queuedWrites()).toBe("[]");

      fireEvent.click(confirm);

      await expectQueued(ARTIFACT_ID);
    });

    it("keeps a Rename draft editable and queues it when committed", async () => {
      const task = await serveWholeListTask();
      openRowMenu();
      fireEvent.click(
        await screen.findByTestId(`epic-sidebar-rename-${ARTIFACT_ID}`),
      );
      const draft = await screen.findByTestId<HTMLInputElement>(
        `epic-sidebar-rename-input-${ARTIFACT_ID}`,
      );
      fireEvent.change(draft, { target: { value: "Draft before the hold" } });

      await hold(task);

      expect(
        screen.getByTestId(`epic-sidebar-rename-input-${ARTIFACT_ID}`),
      ).toBe(draft);
      expect(draft.value).toBe("Draft before the hold");
      expect(draft.readOnly).toBe(false);
      fireEvent.change(draft, { target: { value: "Renamed while held" } });
      expect(draft.value).toBe("Renamed while held");
      expect(queuedWrites()).toBe("[]");

      fireEvent.keyDown(draft, { key: "Enter" });

      await expectQueued("Renamed while held");
    });

    it("keeps the bulk selection and its open confirmation, and queues the delete", async () => {
      const task = await serveWholeListTask();
      fireEvent.pointerDown(
        await screen.findByRole("button", { name: "More artifact actions" }),
        { button: 0, ctrlKey: false },
      );
      fireEvent.click(
        await screen.findByRole("menuitem", { name: "Select artifacts" }),
      );
      fireEvent.click(screen.getByTestId(`epic-sidebar-select-${ARTIFACT_ID}`));
      const count = screen.getByTestId("epic-sidebar-artifact-selection-count");
      expect(count.textContent).toBe("1 selected");
      fireEvent.click(
        screen.getByRole("button", { name: "Delete 1 selected artifact" }),
      );
      const dialog = await screen.findByRole("dialog");

      await hold(task);

      expect(screen.getByRole("dialog")).toBe(dialog);
      expect(screen.getByTestId("epic-sidebar-artifact-selection-count")).toBe(
        count,
      );
      expect(count.textContent).toBe("1 selected");
      const confirm = within(dialog).getByRole<HTMLButtonElement>("button", {
        name: "Delete",
      });
      expect(confirm.disabled).toBe(false);
      expect(queuedWrites()).toBe("[]");

      fireEvent.click(confirm);

      await expectQueued(ARTIFACT_ID);
    });
  },
);

describe("a whole-list task refused for good", () => {
  it("replaces the panel, its open Rename draft included, with the task's error", async () => {
    const task = await serveWholeListTask();
    openRowMenu();
    fireEvent.click(
      await screen.findByTestId(`epic-sidebar-rename-${ARTIFACT_ID}`),
    );
    await screen.findByTestId(`epic-sidebar-rename-input-${ARTIFACT_ID}`);
    await holdRecords(task);

    await closeConnection(task);

    expect(
      screen
        .getByTestId("snapshot-error-banner")
        .getAttribute("data-error-code"),
    ).toBe("INTERNAL_ERROR");
    expect(
      screen.queryByTestId(`epic-sidebar-rename-input-${ARTIFACT_ID}`),
    ).toBeNull();
    expect(screen.queryByTestId(`epic-sidebar-item-${ARTIFACT_ID}`)).toBeNull();
  });
});

/** Starts the open row's Markdown export and stops it inside the builder. */
async function exportUpToTheArchive(task: ServedTask) {
  const building = Promise.withResolvers<void>();
  const archive = Promise.withResolvers<{
    readonly blob: Blob;
    readonly suggestedName: string;
  }>();
  exporting.create.mockImplementation(() => {
    building.resolve();
    return archive.promise;
  });
  exporting.save.mockResolvedValue(null);
  const settled = Promise.withResolvers<string>();
  task.queries.getMutationCache().subscribe((event) => {
    if (event.type !== "updated") return;
    const { type } = event.action;
    if (type === "success" || type === "error") settled.resolve(type);
  });
  openRowMenu();
  fireEvent.click(
    await screen.findByTestId(`epic-sidebar-export-markdown-${ARTIFACT_ID}`),
  );
  await act(() => building.promise);
  /** Hands the builder's archive over and answers how the export ended. */
  return async (): Promise<string> => {
    await act(async () => {
      archive.resolve({
        blob: new Blob(["# Held spec"]),
        suggestedName: "a.md",
      });
      await settled.promise;
    });
    return settled.promise;
  };
}

describe("a whole-list export whose archive is still being built", () => {
  it.each([
    { stream: "records", hold: holdRecords },
    { stream: "status", hold: holdStatus },
  ])("saves it while the $stream stream reopens", async ({ hold }) => {
    const task = await serveWholeListTask();
    const release = await exportUpToTheArchive(task);
    await hold(task);

    expect(await release()).toBe("success");
    expect(exporting.save).toHaveBeenCalledTimes(1);
  });

  it("fails, and saves nothing, once the person has signed out", async () => {
    const task = await serveWholeListTask();
    const session = openHandle();
    const release = await exportUpToTheArchive(task);
    await holdRecords(task);

    act(() =>
      useAuthStore.setState({
        status: "signed-out",
        profile: null,
        contextMetadata: null,
        namedRetirementAccountId: USER_ID,
      }),
    );
    expect(session.store.getState().writeSessionEnded).toBe(true);

    expect(await release()).toBe("error");
    expect(exporting.save).not.toHaveBeenCalled();
  });
});

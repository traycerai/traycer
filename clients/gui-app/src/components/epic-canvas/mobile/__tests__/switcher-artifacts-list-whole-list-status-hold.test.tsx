/**
 * The phone's artifact list on a task served as a whole list
 * (`epic.state.subscribe@1`) by a computer that names no artifact pair, while
 * its status stream is held and its records stream stays open. The list keeps
 * New artifact and the row's actions. A create goes to the computer at once; a
 * rename or delete waits for the status answer.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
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
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  openTaskHandle,
  storeReaches,
  watchWholeListWire,
  wholeListFrame,
  type ServedRequest,
  type ServedSubscription,
  type WholeListWire,
} from "@/lib/registries/test-support/whole-list-pool-rig";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { useMaybeOpenEpicHandle } from "@/providers/use-open-epic-handle";
import { createProxiedInProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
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
  return openTaskHandle(EPIC_ID);
}

const WHOLE_LIST = { authorityEpoch: AUTHORITY_EPOCH, artifactId: ARTIFACT_ID };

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

interface ServedTask {
  readonly wire: WholeListWire;
  readonly status: ServedSubscription;
  readonly records: ServedSubscription;
  readonly showList: (visible: boolean) => void;
}

/** Mounts the phone list over the pool transport and serves it the whole list. */
async function serveWholeListTask(): Promise<ServedTask> {
  const endpoint = new FakePoolEndpoint("wss://pool.test/phone-status-hold", {
    omittedStreamMethods: [],
    acknowledgeOpen: true,
  });
  const wire = watchWholeListWire(endpoint);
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

  const surface = (visible: boolean) => (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <TestEpicSessionTab epicId={EPIC_ID} tabId={TAB_ID}>
          {visible ? <Panel /> : null}
        </TestEpicSessionTab>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(surface(true));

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
    records.socket.sendStreamFrame(
      records.streamId,
      wholeListFrame(WHOLE_LIST),
      null,
    ),
  );
  await screen.findByTestId(`switcher-artifact-node-${ARTIFACT_ID}`);
  return {
    wire,
    status,
    records,
    showList: (visible) => view.rerender(surface(visible)),
  };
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
    storeReaches(
      openHandle(),
      (state) => state.hostTransportStatus === "reconnecting",
    ),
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
    storeReaches(openHandle(), (state) =>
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

  it("reopens a refused whole-list rename with its draft", async () => {
    const task = await serveWholeListTask();
    const errorToast = vi.spyOn(toast, "error");
    const response = task.wire.nextRequest("epic.renameArtifact");
    const inputId = `switcher-rename-input-${ARTIFACT_ID}`;
    const row = screen.getByTestId(`switcher-artifact-node-${ARTIFACT_ID}`);

    await renameRow("Local draft");
    const sent = await act(() => response);
    expect(screen.queryByTestId(inputId)).toBeNull();
    expect(within(row).getByText("Local draft")).toBeDefined();

    act(() => {
      sent.socket.sendResponse(sent.streamId, {
        requestId: sent.requestId,
        method: sent.method,
        result: null,
        error: { code: "FORBIDDEN", message: "No access" },
      });
    });

    await waitFor(() =>
      expect(errorToast).toHaveBeenCalledWith(
        "Couldn't rename artifact.",
        expect.anything(),
      ),
    );
    expect(within(row).getByText("Held spec")).toBeDefined();
    expect(screen.getByTestId(inputId)).toHaveProperty("value", "Local draft");
    expect(sentMethods(task)).toEqual(["epic.renameArtifact"]);
    errorToast.mockRestore();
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

  it("keeps a whole-list row's pending Delete when it remounts", async () => {
    const task = await serveWholeListTask();
    const sent = task.wire.nextRequest("epic.deleteArtifact");
    const row = `switcher-artifact-row-${ARTIFACT_ID}`;
    const indicator = `switcher-delete-progress-${ARTIFACT_ID}`;
    const deleteItem = `switcher-delete-${ARTIFACT_ID}`;
    const actions = `switcher-more-${ARTIFACT_ID}`;

    await openMenu(screen.getByTestId(actions));
    fireEvent.click(screen.getByTestId(deleteItem));
    const request = await act(() => sent);
    await screen.findByTestId(indicator);
    task.showList(false);
    expect(screen.queryByTestId(row)).toBeNull();
    task.showList(true);
    await screen.findByTestId(indicator);

    await openMenu(screen.getByTestId(actions));
    const pendingItem = screen.getByTestId(deleteItem);
    expect(isDisabled(pendingItem)).toBe(true);
    fireEvent.click(pendingItem);
    act(() =>
      request.socket.sendResponse(request.streamId, {
        requestId: request.requestId,
        method: request.method,
        result: null,
        error: { code: "FORBIDDEN", message: "No access" },
      }),
    );
    await waitFor(() => expect(isDisabled(pendingItem)).toBe(false));
    expect(sentMethods(task)).toEqual(["epic.deleteArtifact"]);
  });

  it("queues Delete on a mobile row during a hold and sends on the status answer", async () => {
    const task = await serveWholeListTask();
    const hold = await holdStatus(task);

    await openMenu(screen.getByTestId(`switcher-more-${ARTIFACT_ID}`));
    fireEvent.click(screen.getByTestId(`switcher-delete-${ARTIFACT_ID}`));
    expect(screen.queryByRole("dialog")).toBeNull();
    await expectQueued("delete-artifact");
    expect(sentMethods(task)).toEqual([]);
    const sent = await recover(task, hold, "epic.deleteArtifact");
    expect(sent.params).toEqual({ epicId: EPIC_ID, artifactId: ARTIFACT_ID });
    expect(sentMethods(task)).toEqual(["epic.deleteArtifact"]);
  });
});

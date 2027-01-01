/**
 * A window with no tab or handle for a task opens it through the app's open
 * command after another desktop deleted it. The pool answers the first open
 * with one status snapshot that carries the typed deletion and no role, then
 * ends the lane with `EPIC_ACCESS_DENIED`. The person must read that the task
 * was deleted, never that they lost access.
 *
 * The open command, the session provider, the controller, the registry, the
 * status lane adapter, the lane runtime and the access coordinator are the real
 * ones; only the frames the pool lanes receive are driven.
 */
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import type { StreamCloseReason } from "@traycer/protocol/host-transport/stream-session";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import type { HistoryItem } from "@/components/home/data/home-page.data";
import { useHistoryOpenItem } from "@/components/epics/use-history-open-item";
import { openEpicFromList } from "@/lib/commands/actions/open-epic-from-list";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  type CapturedPoolTaskSession,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import {
  closeDenied,
  permissionLost,
  recordPresentations,
  seedLanes,
} from "@/lib/registries/test-support/pool-task-tab-fixture";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { __resetTabNavigationControllerForTesting } from "@/lib/tab-navigation";
import {
  __resetTabSyncCoordinatorForTesting,
  installTabSyncCoordinator,
} from "@/lib/tab-sync/tab-sync-coordinator";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import { EpicSessionProvider } from "@/providers/epic-session-provider";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const EPIC_ID = "epic-pool-first-open-deleted";
const TITLE = "Synthetic task";
const EPOCH = "first-open-deleted-epoch-1";
const DELETER = "Synthetic Deleter";

/** Observers a case adds to the shared controller. */
const stopObserving: (() => void)[] = [];

/** Every toast of the case, in order, from the first click on. */
const { toastInfo } = vi.hoisted(() => ({ toastInfo: vi.fn() }));
vi.mock("sonner", () => ({ toast: { info: toastInfo } }));

const router = vi.hoisted(() => ({
  navigate: vi.fn<(options: unknown) => Promise<void>>(),
  pathname: "/epics",
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tanstack/react-router")>()),
  useNavigate: () => router.navigate,
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => unknown;
  }) => options.select({ location: { pathname: router.pathname } }),
}));

/** The row a stale All Tasks list still shows for the deleted task. */
function staleRow(): HistoryItem {
  return {
    listedByPeerId: "pool",
    id: "history-first-open-deleted",
    epicId: EPIC_ID,
    taskType: "epic",
    title: TITLE,
    initialUserPrompt: "",
    createdAtMs: 1_700_000_000_000,
    updatedAtMs: 1_700_000_000_000,
    updatedLabel: "about 2 hours ago",
    updatedBucket: "today",
    recentAtMs: 1_700_000_000_000,
    recentLabel: "about 2 hours ago",
    recentBucket: "today",
    linkedRepos: [],
    linkedWorkspaces: [],
    chatHostIds: null,
    pullRequestNumbers: [],
    worktreeBranches: [],
    worktreePaths: [],
    ownership: "mine",
    permissionRole: "owner",
    isPinned: false,
  };
}

/** The tabs of the window, each with the session provider the route mounts. */
function TabSurfaces(): ReactNode {
  const openTabOrder = useEpicCanvasStore((state) => state.openTabOrder);
  const tabsById = useEpicCanvasStore((state) => state.tabsById);
  return openTabOrder.map((tabId) => {
    const tab = tabsById[tabId];
    if (tab === undefined) return null;
    return (
      <EpicSessionProvider key={tabId} epicId={tab.epicId} tabId={tabId}>
        {null}
      </EpicSessionProvider>
    );
  });
}

/**
 * What a real `Worker` does and the in-process one does not: each message the
 * runtime posts reaches the window as a task of its own, with the window's
 * microtasks run between two of them. Delivery order is kept.
 */
function deliverWorkerMessagesAsTasks(): void {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  if (spawn === null) throw new Error("expected the pool worker factory");
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const wrapped = new Map<
      (event: BridgeMessageEventLike) => void,
      (event: BridgeMessageEventLike) => void
    >();
    return {
      ...worker,
      addEventListener: (type, listener) => {
        const asTask = (event: BridgeMessageEventLike): void => {
          setTimeout(() => {
            listener(event);
          }, 0);
        };
        wrapped.set(listener, asTask);
        worker.addEventListener(type, asTask);
      },
      removeEventListener: (type, listener) => {
        const asTask = wrapped.get(listener);
        if (asTask === undefined) return;
        wrapped.delete(listener);
        worker.removeEventListener(type, asTask);
      },
    };
  });
}

function mountWindow(): {
  readonly clickRow: (item: HistoryItem) => void;
  readonly spy: PoolTaskTransportSpy;
} {
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  deliverWorkerMessagesAsTasks();
  // No computer is listed, so the pool serves the task.
  mountTestSelectionAuthority({ hosts: [] });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { readonly children: ReactNode }): ReactNode =>
    createElement(QueryClientProvider, { client }, children);
  render(
    <>
      <EpicAccessCoordinator />
      <TabSurfaces />
    </>,
    { wrapper },
  );
  const { result } = renderHook(
    () => useHistoryOpenItem({ onSelectEpic: null, onOpenItem: null }),
    { wrapper },
  );
  return { clickRow: (item) => act(() => result.current(item)), spy };
}

/** The tab the open command created for the task. */
async function openedTabId(): Promise<string> {
  return waitFor(() => {
    const tabId = useEpicCanvasStore.getState().resolveTabIdForEpic(EPIC_ID);
    if (tabId === null)
      throw new Error("the open command did not create a tab");
    return tabId;
  });
}

/** The first status snapshot of a first open, as the pool sends it. */
function firstSnapshot(
  deletion:
    | { readonly state: "none" }
    | {
        readonly state: "deleted";
        readonly attribution: {
          readonly deletedByDisplayName: string | null;
          readonly deletedByTraycerUserId: string | null;
        };
      },
) {
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    kind: "snapshot",
    hasBinaryPayload: false,
    authorityEpoch: EPOCH,
    securityEpoch: 2,
    permissionRole: null,
    cloudSyncStatus: "connected",
    dirty: null,
    migration: null,
    deletion,
    durability: "cloud",
  });
  if (frame.kind !== "snapshot") throw new Error("expected a snapshot");
  return frame;
}

function deletedBy(name: string | null) {
  return {
    state: "deleted" as const,
    attribution: {
      deletedByDisplayName: name,
      deletedByTraycerUserId: name === null ? null : "synthetic-deleter-id",
    },
  };
}

function openLanes(session: CapturedPoolTaskSession | undefined): void {
  assertPoolTaskLanes(session, "expected the pool lanes being opened");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
  });
}

function deliverSnapshot(
  session: CapturedPoolTaskSession | undefined,
  deletion: Parameters<typeof firstSnapshot>[0],
): void {
  assertPoolTaskLanes(session, "expected the pool lanes being opened");
  act(() => {
    session.status.onSnapshot(firstSnapshot(deletion), true);
  });
}

/** How the status lane ends without saying anything about deletion. */
type StatusEnd = "host close" | "non-access fatal" | "incompatible method";

function statusEndReason(end: StatusEnd): StreamCloseReason | null {
  switch (end) {
    case "host close":
      return null;
    case "non-access fatal":
      return {
        kind: "fatalError",
        details: {
          code: "INTERNAL_ERROR",
          reason: "The status stream could not be served",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
        },
        signInVerdict: null,
      };
    case "incompatible method":
      return {
        kind: "fatalError",
        details: {
          code: "INCOMPATIBLE",
          reason: "The host cannot serve the status stream",
          incompatibleMethods: [
            {
              method: "epic.status.subscribe",
              clientCanonical: { major: 1, minor: 2 },
              hostCanonical: null,
              blocking: "host-missing-method",
            },
          ],
          upgradeGuidance: {
            clientShouldUpgrade: false,
            hostShouldUpgrade: true,
          },
          retryable: false,
        },
        signInVerdict: null,
      };
  }
}

function endStatus(
  session: CapturedPoolTaskSession | undefined,
  end: StatusEnd,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes being opened");
  act(() => {
    session.status.onConnectionStatus(
      "closed",
      statusEndReason(end),
      null,
      null,
    );
  });
}

/** What the window shows once the person's open has settled. */
async function settledOutcome(tabId: string, presented: readonly string[]) {
  await waitFor(() =>
    expect(
      useEpicCanvasStore.getState().openTabOrder.includes(tabId),
      "the tab neither closed nor stayed open with a toast",
    ).toBe(false),
  );
  return {
    openTabs: useEpicCanvasStore.getState().openTabOrder,
    failureCard: presented.includes("failed"),
    toasts: toastInfo.mock.calls,
  };
}

function oneToast(text: string) {
  return {
    openTabs: [],
    failureCard: false,
    toasts: [[text, { id: `epic-access:${EPIC_ID}`, cancel: null }]],
  };
}

const DELETED_BY_NAME = `Task "${TITLE}" was deleted by ${DELETER}`;
const DELETED = `Task "${TITLE}" was deleted`;
const ACCESS_LOST = `You no longer have access to "${TITLE}"`;

describe("a first open of a task another desktop deleted", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    router.pathname = "/epics";
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    __resetTabSyncCoordinatorForTesting();
    __resetTabNavigationControllerForTesting();
    installTabSyncCoordinator({ readyPromise: Promise.resolve() });
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    router.navigate.mockReset();
    router.navigate.mockResolvedValue(undefined);
    toastInfo.mockClear();
  });

  afterEach(() => {
    for (const stop of stopObserving.splice(0)) stop();
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __resetTabSyncCoordinatorForTesting();
    __resetTabNavigationControllerForTesting();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    vi.restoreAllMocks();
  });

  /** Opens the task from a stale row and lets its lanes be built. */
  async function clickStaleRow() {
    const { clickRow, spy } = mountWindow();
    clickRow(staleRow());
    const tabId = await openedTabId();
    const presented = recordPresentations(
      getEpicSessionController(),
      { epicId: EPIC_ID, tabId },
      stopObserving,
    );
    await waitFor(() =>
      expect(spy.sessions, "the pool lanes were never opened").toHaveLength(1),
    );
    const session = spy.sessions.at(0);
    openLanes(session);
    return { tabId, presented, session, spy };
  }

  it("closes with one deletion toast naming who deleted it when a stale All Tasks row is clicked", async () => {
    const { tabId, presented, session } = await clickStaleRow();

    deliverSnapshot(session, deletedBy(DELETER));
    closeDenied(session, "status");
    closeDenied(session, "state");

    expect(await settledOutcome(tabId, presented)).toEqual(
      oneToast(DELETED_BY_NAME),
    );
  });

  it("closes with one deletion toast without a name when nobody is named", async () => {
    const { tabId, presented, session } = await clickStaleRow();

    deliverSnapshot(session, deletedBy(null));
    closeDenied(session, "status");
    closeDenied(session, "state");

    expect(await settledOutcome(tabId, presented)).toEqual(oneToast(DELETED));
  });

  it("closes with one deletion toast when the task is opened from a task link", async () => {
    const { spy } = mountWindow();
    // `task-reference-chip.tsx` calls this command with these arguments.
    act(() => {
      openEpicFromList(router.navigate, EPIC_ID, "/epics", {
        title: TITLE,
        source: "message_task_chip",
      });
    });
    const tabId = await openedTabId();
    const presented = recordPresentations(
      getEpicSessionController(),
      { epicId: EPIC_ID, tabId },
      stopObserving,
    );
    await waitFor(() =>
      expect(spy.sessions, "the pool lanes were never opened").toHaveLength(1),
    );
    const session = spy.sessions.at(0);
    openLanes(session);

    deliverSnapshot(session, deletedBy(DELETER));
    closeDenied(session, "status");
    closeDenied(session, "state");

    expect(await settledOutcome(tabId, presented)).toEqual(
      oneToast(DELETED_BY_NAME),
    );
  });

  it("closes with one deletion toast when the state lane is denied before the snapshot arrives", async () => {
    const { tabId, presented, session } = await clickStaleRow();

    closeDenied(session, "state");
    deliverSnapshot(session, deletedBy(DELETER));
    closeDenied(session, "status");

    expect(await settledOutcome(tabId, presented)).toEqual(
      oneToast(DELETED_BY_NAME),
    );
  });

  it("closes with one deletion toast when the state lane is denied after the status lane", async () => {
    const { tabId, presented, session } = await clickStaleRow();

    deliverSnapshot(session, deletedBy(DELETER));
    closeDenied(session, "state");
    closeDenied(session, "status");

    expect(await settledOutcome(tabId, presented)).toEqual(
      oneToast(DELETED_BY_NAME),
    );
  });

  it.each(["after", "before"] as const)(
    "keeps the tab and says why when the task on screen is denied %s the snapshot on a first open",
    async (order) => {
      router.pathname = `/task/${EPIC_ID}/${EPIC_ID}`;
      const { tabId, session } = await clickStaleRow();

      if (order === "after") deliverSnapshot(session, { state: "none" });
      closeDenied(session, "status");
      closeDenied(session, "state");

      await waitFor(() =>
        expect(
          getEpicSessionController().readPresentation(EPIC_ID),
        ).toMatchObject({ kind: "failed", unserved: "not-found" }),
      );
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([tabId]);
      expect(toastInfo).not.toHaveBeenCalled();
    },
  );

  it("closes with one deletion toast when a window that already held the task is told it was deleted", async () => {
    const { clickRow, spy } = mountWindow();
    clickRow(staleRow());
    const tabId = await openedTabId();
    const presented = recordPresentations(
      getEpicSessionController(),
      { epicId: EPIC_ID, tabId },
      stopObserving,
    );
    await waitFor(() =>
      expect(spy.sessions, "the pool lanes were never opened").toHaveLength(1),
    );
    const session = spy.sessions.at(0);
    seedLanes(session, EPOCH, TITLE);
    await waitFor(() =>
      expect(
        __getOpenEpicRegistryForTests().peek(EPIC_ID),
        "the task never mounted",
      ).not.toBeNull(),
    );

    const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
      hasBinaryPayload: false,
      authorityEpoch: EPOCH,
      securityEpoch: 2,
      kind: "epicDeleted",
      attribution: deletedBy(DELETER).attribution,
    });
    if (frame.kind !== "epicDeleted") throw new Error("expected a deletion");
    assertPoolTaskLanes(session, "expected the pool lanes");
    act(() => {
      session.status.onTransition(frame, true);
    });
    permissionLost(session, EPOCH);
    closeDenied(session, "status");
    closeDenied(session, "state");

    expect(await settledOutcome(tabId, presented)).toEqual(
      oneToast(DELETED_BY_NAME),
    );
  });

  describe("when only the records lane reports the denial", () => {
    const STATUS_ENDS: readonly StatusEnd[] = [
      "host close",
      "non-access fatal",
      "incompatible method",
    ];

    it.each(STATUS_ENDS)(
      "closes with one access toast when a plain state-lane denial is followed by the status lane's %s",
      async (end) => {
        const { tabId, presented, session } = await clickStaleRow();

        closeDenied(session, "state");
        endStatus(session, end);

        expect(await settledOutcome(tabId, presented)).toEqual(
          oneToast(ACCESS_LOST),
        );
      },
    );

    it.each(STATUS_ENDS)(
      "closes with one access toast when the status lane's %s is followed by a plain state-lane denial",
      async (end) => {
        const { tabId, presented, session } = await clickStaleRow();

        endStatus(session, end);
        closeDenied(session, "state");

        expect(await settledOutcome(tabId, presented)).toEqual(
          oneToast(ACCESS_LOST),
        );
      },
    );

    it("closes with one deletion toast when the still-open status lane delivers the deleted snapshot after a plain state-lane denial", async () => {
      const { tabId, presented, session } = await clickStaleRow();

      closeDenied(session, "state");
      deliverSnapshot(session, deletedBy(DELETER));
      closeDenied(session, "status");

      expect(await settledOutcome(tabId, presented)).toEqual(
        oneToast(DELETED_BY_NAME),
      );
    });
  });
});

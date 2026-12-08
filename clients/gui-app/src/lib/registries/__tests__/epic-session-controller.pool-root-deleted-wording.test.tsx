/**
 * A pool task ended because its root room was deleted first tells the status
 * lane the deletion, with who deleted it, and then ends every lane as a lost
 * access. The tab closes with the deletion's wording, not the access one. The
 * controller, the registry, the lane runtime and the access coordinator are
 * the real ones; only the lane transport is driven. The cases that open on a
 * deleted snapshot receive each message of the runtime worker in a turn of its
 * own, as the app's worker delivers them: the window acts between two
 * messages, and messages handed over in one turn hide what it does between.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  poolStatusLaneSnapshot,
  type CapturedPoolTaskSession,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  closeDenied,
  openPoolTab,
  openPoolTabWithWorkerTurns,
  permissionLost,
  recordPresentations,
  seedLanes,
  settled,
} from "@/lib/registries/test-support/pool-task-tab-fixture";

const EPIC_ID = "epic-pool-root-deleted-wording";
const TAB_ID = "tab-pool-root-deleted-wording";
const TAB_NAME = "Synthetic task";
const TAB = { epicId: EPIC_ID, tabId: TAB_ID, tabName: TAB_NAME };
const FIRST_EPOCH = "root-deleted-wording-epoch-1";
const NEXT_EPOCH = "root-deleted-wording-epoch-2";

/** Who the latch names, as the pool sends it. */
interface Attribution {
  readonly deletedByDisplayName: string | null;
  readonly deletedByTraycerUserId: string | null;
}
const DELETER: Attribution = {
  deletedByDisplayName: "Synthetic Deleter",
  deletedByTraycerUserId: "synthetic-deleter-id",
};
const UNNAMED: Attribution = {
  deletedByDisplayName: null,
  deletedByTraycerUserId: null,
};

/** Observers a case adds to the shared registry and controller. */
const stopObserving: (() => void)[] = [];

const { toastInfo } = vi.hoisted(() => ({ toastInfo: vi.fn() }));
vi.mock("sonner", () => ({ toast: { info: toastInfo } }));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => () => Promise.resolve(),
  useRouterState: (options: {
    readonly select: (state: {
      readonly location: { readonly pathname: string };
    }) => string | null;
  }) =>
    options.select({
      location: { pathname: `/epics/${EPIC_ID}/${TAB_ID}` },
    }),
}));

/** The status lane's `epicDeleted` transition, with the latch's attribution. */
function epicDeleted(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
  attribution: Attribution,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes");
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    hasBinaryPayload: false,
    authorityEpoch: epoch,
    securityEpoch: 2,
    kind: "epicDeleted",
    attribution,
  });
  if (frame.kind !== "epicDeleted") throw new Error("expected a deletion");
  act(() => {
    session.status.onTransition(frame, true);
  });
}

/** What the pool sends a seeded window, with the lanes' order across lanes chosen. */
function endAsDeletedTask(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
  attribution: Attribution,
  order: "status-first" | "state-first",
): void {
  if (order === "state-first") closeDenied(session, "state");
  epicDeleted(session, epoch, attribution);
  permissionLost(session, epoch);
  closeDenied(session, "status");
  if (order === "status-first") closeDenied(session, "state");
}

function outcome(presented: readonly string[]) {
  return {
    openTabs: useEpicCanvasStore.getState().openTabOrder,
    presentedFailed: presented.includes("failed"),
    toasts: toastInfo.mock.calls,
  };
}

function closedWith(notice: string) {
  return {
    openTabs: [],
    presentedFailed: false,
    toasts: [[notice, { id: `epic-access:${EPIC_ID}`, cancel: null }]],
  };
}

const DELETED_BY_NAME = `Epic "${TAB_NAME}" was deleted by Synthetic Deleter`;
const DELETED = `Epic "${TAB_NAME}" was deleted`;
const ACCESS_LOST = `You no longer have access to "${TAB_NAME}"`;

describe("a pool task ended because its root room was deleted, with who deleted it", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
    toastInfo.mockClear();
  });

  afterEach(() => {
    for (const stop of stopObserving.splice(0)) stop();
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    useTabsStore.setState(useTabsStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    vi.restoreAllMocks();
  });

  it.each<"status-first" | "state-first">(["status-first", "state-first"])(
    "closes the tab with the deletion's wording when a session mounted once is ended, %s",
    async (order) => {
      const registry = __getOpenEpicRegistryForTests();
      const { controller, spy } = openPoolTab(TAB);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      seedLanes(spy.sessions.at(0), FIRST_EPOCH, TAB_NAME);
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const presented = recordPresentations(controller, TAB, stopObserving);

      endAsDeletedTask(spy.sessions.at(0), FIRST_EPOCH, DELETER, order);
      await settled(presented, TAB_ID);

      expect(outcome(presented)).toEqual(closedWith(DELETED_BY_NAME));
    },
  );

  it.each<"status-first" | "state-first">(["status-first", "state-first"])(
    "closes the tab with the deletion's wording when a session recovered in place is ended, %s",
    async (order) => {
      const registry = __getOpenEpicRegistryForTests();
      const { controller, spy } = openPoolTab(TAB);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const outgoing = spy.sessions.at(0);
      seedLanes(outgoing, FIRST_EPOCH, TAB_NAME);
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const outgoingHandle = registry.peek(EPIC_ID);
      assertTestFixture(outgoingHandle, "expected the mounted pool handle");
      const presented = recordPresentations(controller, TAB, stopObserving);

      // A new authority epoch on a ready pool session replaces it in place.
      assertPoolTaskLanes(outgoing, "expected the outgoing pool lanes");
      act(() => {
        outgoing.status.onSnapshot(poolStatusLaneSnapshot(NEXT_EPOCH), true);
      });
      await waitFor(() => expect(spy.sessions).toHaveLength(2));
      seedLanes(spy.sessions.at(1), NEXT_EPOCH, TAB_NAME);
      await waitFor(() => {
        const mounted = registry.peek(EPIC_ID);
        expect(mounted).not.toBeNull();
        expect(mounted).not.toBe(outgoingHandle);
      });

      endAsDeletedTask(spy.sessions.at(1), NEXT_EPOCH, DELETER, order);
      await settled(presented, TAB_ID);

      expect(outcome(presented)).toEqual(closedWith(DELETED_BY_NAME));
    },
  );

  /** Both lanes drop and reopen; the status lane opens on the deleted snapshot. */
  function reconnectOnDeleted(
    session: CapturedPoolTaskSession | undefined,
    epoch: string,
  ): void {
    assertPoolTaskLanes(session, "expected the pool lanes");
    const snapshot = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: epoch,
      securityEpoch: 2,
      permissionRole: null,
      cloudSyncStatus: "connected",
      dirty: false,
      migration: null,
      deletion: { state: "deleted", attribution: DELETER },
    });
    if (snapshot.kind !== "snapshot") throw new Error("expected a snapshot");
    act(() => {
      session.status.onConnectionStatus("reconnecting", null, null, null);
      session.state.onConnectionStatus("reconnecting", null, null, null);
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(snapshot, true);
    });
  }

  /** A first status snapshot with no role, and what became of the task. */
  function firstSnapshot(
    deletion:
      | { readonly state: "deleted"; readonly attribution: Attribution }
      | { readonly state: "none" },
  ) {
    const snapshot = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: FIRST_EPOCH,
      securityEpoch: 2,
      permissionRole: null,
      cloudSyncStatus: "connected",
      dirty: null,
      migration: null,
      deletion,
      durability: "cloud",
    });
    if (snapshot.kind !== "snapshot") throw new Error("expected a snapshot");
    return snapshot;
  }

  /** Opens a pool tab whose worker's messages then reach the window one per turn. */
  async function openWithTurns() {
    const { controller, spy, turns } = openPoolTabWithWorkerTurns(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    assertPoolTaskLanes(session, "expected the pool lanes");
    // Nothing is mounted before the verdict, so the observer is attached
    // before any frame; the candidate mounts carrying it.
    const presented = recordPresentations(controller, TAB, stopObserving);
    turns.begin();
    return { session, turns, presented };
  }

  it("closes the tab with the deletion's wording when a reconnected status lane opens on the deleted snapshot", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const { controller, spy, turns } = openPoolTabWithWorkerTurns(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    seedLanes(session, FIRST_EPOCH, TAB_NAME);
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const presented = recordPresentations(controller, TAB, stopObserving);
    turns.begin();

    // The pool then ends both lanes.
    reconnectOnDeleted(session, FIRST_EPOCH);
    closeDenied(session, "status");
    closeDenied(session, "state");
    await settled(presented, TAB_ID);
    await turns.idle();

    expect(outcome(presented)).toEqual(closedWith(DELETED_BY_NAME));
  });

  it.each<"status-first" | "state-first">(["status-first", "state-first"])(
    "closes the tab with the deletion's wording when a first open finds the task deleted, %s",
    async (order) => {
      const { session, turns, presented } = await openWithTurns();

      act(() => {
        session.status.onConnectionStatus("open", null, null, null);
        session.state.onConnectionStatus("open", null, null, null);
      });
      // The pool ends an unseeded state lane at once.
      if (order === "state-first") closeDenied(session, "state");
      act(() => {
        session.status.onSnapshot(
          firstSnapshot({ state: "deleted", attribution: DELETER }),
          true,
        );
      });
      // The snapshot already carries the null role, so the pool sends this
      // lane no permissionChanged before ending it.
      closeDenied(session, "status");
      if (order === "status-first") closeDenied(session, "state");
      await settled(presented, TAB_ID);
      await turns.idle();

      expect(outcome(presented)).toEqual(closedWith(DELETED_BY_NAME));
    },
  );

  it("closes the tab saying only that it was deleted when a first open finds the task deleted by nobody named", async () => {
    const { session, turns, presented } = await openWithTurns();

    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(
        firstSnapshot({ state: "deleted", attribution: UNNAMED }),
        true,
      );
    });
    closeDenied(session, "status");
    closeDenied(session, "state");
    await settled(presented, TAB_ID);
    await turns.idle();

    expect(outcome(presented)).toEqual(closedWith(DELETED));
  });

  it("closes the tab with the access wording when a first open finds the role gone and the task not deleted", async () => {
    const { session, turns, presented } = await openWithTurns();

    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(firstSnapshot({ state: "none" }), true);
    });
    closeDenied(session, "status");
    closeDenied(session, "state");
    await settled(presented, TAB_ID);
    await turns.idle();

    expect(outcome(presented)).toEqual(closedWith(ACCESS_LOST));
  });

  it("closes the tab with the deletion's wording when the reconnect's deleted snapshot carries a fresh authority epoch", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const { controller, spy, turns } = openPoolTabWithWorkerTurns(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const mounted = spy.sessions.at(0);
    seedLanes(mounted, FIRST_EPOCH, TAB_NAME);
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const presented = recordPresentations(controller, TAB, stopObserving);
    turns.begin();

    // A new authority epoch on a ready pool session fences it and opens a
    // replacement, whose own lanes then open on the deleted snapshot.
    reconnectOnDeleted(mounted, NEXT_EPOCH);
    await waitFor(() => expect(spy.sessions).toHaveLength(2));
    const replacement = spy.sessions.at(1);
    reconnectOnDeleted(replacement, NEXT_EPOCH);
    closeDenied(replacement, "status");
    closeDenied(replacement, "state");
    await settled(presented, TAB_ID);
    await turns.idle();

    expect(outcome(presented)).toEqual(closedWith(DELETED_BY_NAME));
  });

  it("closes the tab with the deleter's name when the attribution carries no account id", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const { controller, spy } = openPoolTab(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    seedLanes(spy.sessions.at(0), FIRST_EPOCH, TAB_NAME);
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const presented = recordPresentations(controller, TAB, stopObserving);

    endAsDeletedTask(
      spy.sessions.at(0),
      FIRST_EPOCH,
      { ...DELETER, deletedByTraycerUserId: null },
      "status-first",
    );
    await settled(presented, TAB_ID);

    expect(outcome(presented)).toEqual(closedWith(DELETED_BY_NAME));
  });

  it("closes the tab saying only that it was deleted when the latch names nobody", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const { controller, spy } = openPoolTab(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    seedLanes(spy.sessions.at(0), FIRST_EPOCH, TAB_NAME);
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const presented = recordPresentations(controller, TAB, stopObserving);

    endAsDeletedTask(spy.sessions.at(0), FIRST_EPOCH, UNNAMED, "status-first");
    await settled(presented, TAB_ID);

    expect(outcome(presented)).toEqual(closedWith(DELETED));
  });
});

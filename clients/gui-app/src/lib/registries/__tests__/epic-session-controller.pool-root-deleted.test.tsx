/**
 * A pool task whose root room was deleted is ended by the pool as a proved
 * loss: `permissionChanged(null)` on a seeded status lane, then
 * `EPIC_ACCESS_DENIED` on every lane, in either order across the lanes. The
 * controller, the registry, the lane runtime and the access coordinator are
 * the real ones; only the lane transport is driven.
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
  permissionLost,
  recordPresentations,
  seedLanes,
  settled,
} from "@/lib/registries/test-support/pool-task-tab-fixture";

const EPIC_ID = "epic-pool-root-deleted";
const TAB_ID = "tab-pool-root-deleted";
const TAB_NAME = "Synthetic task";
const TAB = { epicId: EPIC_ID, tabId: TAB_ID, tabName: TAB_NAME };
const FIRST_EPOCH = "root-deleted-epoch-1";
const NEXT_EPOCH = "root-deleted-epoch-2";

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

/** Case A's end of a seeded window, with the lanes' order across lanes chosen. */
function endAsDeletedRoot(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
  order: "status-first" | "state-first",
): void {
  if (order === "state-first") closeDenied(session, "state");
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

const CLOSED_WITH_NOTICE = {
  openTabs: [],
  presentedFailed: false,
  toasts: [
    [
      `You no longer have access to "${TAB_NAME}"`,
      { id: `epic-access:${EPIC_ID}`, cancel: null },
    ],
  ],
};

describe("a pool task ended because its root room was deleted", () => {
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
    "closes the tab with its notice when a session mounted once is ended, %s",
    async (order) => {
      const registry = __getOpenEpicRegistryForTests();
      const { controller, spy } = openPoolTab(TAB);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      seedLanes(spy.sessions.at(0), FIRST_EPOCH, TAB_NAME);
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const presented = recordPresentations(controller, TAB, stopObserving);

      endAsDeletedRoot(spy.sessions.at(0), FIRST_EPOCH, order);
      await settled(presented, TAB_ID);

      expect(outcome(presented)).toEqual(CLOSED_WITH_NOTICE);
    },
  );

  it.each<"status-first" | "state-first">(["status-first", "state-first"])(
    "closes the tab with its notice when a session recovered in place is ended, %s",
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

      endAsDeletedRoot(spy.sessions.at(1), NEXT_EPOCH, order);
      await settled(presented, TAB_ID);

      expect(outcome(presented)).toEqual(CLOSED_WITH_NOTICE);
    },
  );

  it("closes the tab with its notice when a mounted session's reopened status lane is denied before its snapshot", async () => {
    const registry = __getOpenEpicRegistryForTests();
    const { controller, spy } = openPoolTab(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    seedLanes(session, FIRST_EPOCH, TAB_NAME);
    await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
    const presented = recordPresentations(controller, TAB, stopObserving);
    assertPoolTaskLanes(session, "expected the pool lanes");

    // The lanes reconnect, and the pool ends the new subscriptions unseeded.
    act(() => {
      session.status.onConnectionStatus("reconnecting", null, null, null);
      session.state.onConnectionStatus("reconnecting", null, null, null);
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
    });
    closeDenied(session, "status");
    closeDenied(session, "state");
    await settled(presented, TAB_ID);

    expect(outcome(presented)).toEqual(CLOSED_WITH_NOTICE);
  });

  it("closes a restored tab with the deletion notice when the pool's first snapshot says the task was deleted", async () => {
    const { controller, spy } = openPoolTab(TAB);
    await waitFor(() => expect(spy.sessions).toHaveLength(1));
    const session = spy.sessions.at(0);
    assertPoolTaskLanes(session, "expected the pool lanes");
    const presented = recordPresentations(controller, TAB, stopObserving);
    const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
      kind: "snapshot",
      hasBinaryPayload: false,
      authorityEpoch: FIRST_EPOCH,
      securityEpoch: 2,
      permissionRole: null,
      cloudSyncStatus: "connected",
      dirty: null,
      migration: null,
      deletion: {
        state: "deleted",
        attribution: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      },
      durability: "cloud",
    });
    if (frame.kind !== "snapshot") throw new Error("expected a snapshot");

    act(() => {
      session.status.onConnectionStatus("open", null, null, null);
      session.state.onConnectionStatus("open", null, null, null);
      session.status.onSnapshot(frame, true);
    });
    closeDenied(session, "status");
    closeDenied(session, "state");
    await settled(presented, TAB_ID);

    expect(outcome(presented)).toEqual({
      openTabs: [],
      presentedFailed: false,
      toasts: [
        [
          `Task "${TAB_NAME}" was deleted`,
          { id: `epic-access:${EPIC_ID}`, cancel: null },
        ],
      ],
    });
  });
});

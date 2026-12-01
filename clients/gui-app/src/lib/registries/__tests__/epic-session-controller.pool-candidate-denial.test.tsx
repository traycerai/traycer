/**
 * A pool task's access can be proved gone while its replacement session is
 * still being built. The controller, the registry, the lane runtime and the
 * access coordinator are the real ones; only the lane transport is driven.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  type EpicSessionPresentation,
} from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  assertTestFixture,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type CapturedPoolTaskSession,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const EPIC_ID = "epic-pool-candidate-denial";
const TAB_ID = "tab-pool-candidate-denial";
const TAB_NAME = "Synthetic task";
const FIRST_EPOCH = "candidate-denial-epoch-1";
const NEXT_EPOCH = "candidate-denial-epoch-2";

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

/** How a pool reader reports a loss to the status lane it is opening. */
type CandidateLoss =
  /** Its first grant check is denied: the typed fatal, and nothing before it. */
  | "denied-before-snapshot"
  /** It was seeded first: the status snapshot, the null role, then the fatal. */
  | "denied-after-status-snapshot"
  | "deleted-after-status-snapshot";

function reportLoss(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
  loss: CandidateLoss,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes being opened");
  const { status } = session;
  act(() => {
    status.onConnectionStatus("open", null, null, null);
    if (loss !== "denied-before-snapshot") {
      status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
      const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
        hasBinaryPayload: false,
        authorityEpoch: epoch,
        securityEpoch: 2,
        ...(loss === "deleted-after-status-snapshot"
          ? {
              kind: "epicDeleted",
              attribution: {
                deletedByDisplayName: "Alice",
                deletedByTraycerUserId: "user-alice",
              },
            }
          : { kind: "permissionChanged", permissionRole: null }),
      });
      if (frame.kind !== "epicDeleted" && frame.kind !== "permissionChanged") {
        throw new Error(`expected a loss transition, got ${frame.kind}`);
      }
      status.onTransition(frame, true);
    }
    if (loss === "deleted-after-status-snapshot") return;
    status.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        details: {
          code: "EPIC_ACCESS_DENIED",
          reason: "The task is no longer available to this viewer",
          incompatibleMethods: null,
          upgradeGuidance: null,
          retryable: false,
        },
        signInVerdict: null,
      },
      null,
      null,
    );
  });
}

/** Every presentation the tab was given while it was open. */
function recordPresentations(
  controller: EpicSessionController,
): EpicSessionPresentation["kind"][] {
  const kinds: EpicSessionPresentation["kind"][] = [];
  stopObserving.push(
    controller.subscribe(() => {
      if (!useEpicCanvasStore.getState().openTabOrder.includes(TAB_ID)) return;
      kinds.push(controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind);
    }),
  );
  return kinds;
}

function openPoolTab(): {
  readonly controller: EpicSessionController;
  readonly spy: PoolTaskTransportSpy;
} {
  const controller = getEpicSessionController();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  // No computer is listed, so the pool serves the task.
  mountTestSelectionAuthority({ hosts: [] });
  openTestEpicTab(TAB_ID, EPIC_ID, TAB_NAME);
  // The access coordinator closes what the strip layout holds.
  const ref = { kind: "epic" as const, id: TAB_ID };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: `tab:epic:${TAB_ID}`, ref }],
    activeItemId: `tab:epic:${TAB_ID}`,
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  render(<EpicAccessCoordinator />);
  controller.attachSurface(EPIC_ID, TAB_ID);
  return { controller, spy };
}

describe("a pool task loss reported to a session still being built", () => {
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

  it.each<{ readonly loss: CandidateLoss; readonly message: string }>([
    { loss: "denied-before-snapshot", message: "no longer have access" },
    { loss: "denied-after-status-snapshot", message: "no longer have access" },
    { loss: "deleted-after-status-snapshot", message: "was deleted by Alice" },
  ])(
    "closes the tab with its toast when a replacement is $loss",
    async ({ loss, message }) => {
      const registry = __getOpenEpicRegistryForTests();
      const { controller, spy } = openPoolTab();
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const outgoing = spy.sessions.at(0);
      assertPoolTaskLanes(outgoing, "expected the outgoing pool lanes");
      act(() => {
        outgoing.status.onConnectionStatus("open", null, null, null);
        outgoing.state.onConnectionStatus("open", null, null, null);
        outgoing.status.onSnapshot(poolStatusLaneSnapshot(FIRST_EPOCH), true);
        outgoing.state.onSnapshot(poolStateLaneSnapshot(FIRST_EPOCH, TAB_NAME));
      });
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      const outgoingHandle = registry.peek(EPIC_ID);
      assertTestFixture(outgoingHandle, "expected the mounted pool handle");
      const presented = recordPresentations(controller);
      const mountedReplacements = new Set<OpenEpicStoreHandle>();
      stopObserving.push(
        registry.subscribe(() => {
          const mounted = registry.peek(EPIC_ID);
          if (mounted !== null && mounted !== outgoingHandle) {
            mountedReplacements.add(mounted);
          }
        }),
      );

      // A new authority epoch on a ready pool session fences it "replace".
      act(() => {
        outgoing.status.onSnapshot(poolStatusLaneSnapshot(NEXT_EPOCH), true);
      });
      await waitFor(() => {
        expect(spy.sessions).toHaveLength(2);
        expect(spy.sessions.at(1)?.status).not.toBeNull();
        expect(spy.sessions.at(1)?.state).not.toBeNull();
      });
      expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
      reportLoss(spy.sessions.at(1), NEXT_EPOCH, loss);

      // Any of the three ends the wait: the close, "failed", or a redial.
      await waitFor(() =>
        expect(
          !useEpicCanvasStore.getState().openTabOrder.includes(TAB_ID) ||
            presented.includes("failed") ||
            spy.sessions.length > 2,
        ).toBe(true),
      );

      expect({
        openTabs: useEpicCanvasStore.getState().openTabOrder,
        presentedFailed: presented.includes("failed"),
        candidatesOpened: spy.sessions.length - 1,
        mountedLosses: [...mountedReplacements].map((handle) => {
          const state = handle.store.getState();
          return state.accessLost || state.epicDeleted !== null;
        }),
        toasts: toastInfo.mock.calls,
      }).toEqual({
        openTabs: [],
        presentedFailed: false,
        candidatesOpened: 1,
        mountedLosses: [true],
        toasts: [
          [
            expect.stringContaining(message),
            { id: `epic-access:${EPIC_ID}`, cancel: null },
          ],
        ],
      });
    },
  );

  it.each<CandidateLoss>([
    "denied-before-snapshot",
    "denied-after-status-snapshot",
    "deleted-after-status-snapshot",
  ])(
    "presents failed and installs nothing when a first open is %s",
    async (loss) => {
      const registry = __getOpenEpicRegistryForTests();
      const mounted: OpenEpicStoreHandle[] = [];
      stopObserving.push(
        registry.subscribe(() => {
          const handle = registry.peek(EPIC_ID);
          if (handle !== null) mounted.push(handle);
        }),
      );
      const { controller, spy } = openPoolTab();
      const presented = recordPresentations(controller);

      await waitFor(() => {
        expect(spy.sessions).toHaveLength(1);
        expect(spy.sessions.at(0)?.status).not.toBeNull();
        expect(spy.sessions.at(0)?.state).not.toBeNull();
      });
      reportLoss(spy.sessions.at(0), FIRST_EPOCH, loss);
      await waitFor(() => expect(presented).toContain("failed"));

      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("failed");
      expect(mounted).toEqual([]);
      expect(registry.peek(EPIC_ID)).toBeNull();
      expect(useEpicCanvasStore.getState().openTabOrder).toEqual([TAB_ID]);
      expect(toastInfo).not.toHaveBeenCalled();
    },
  );
});

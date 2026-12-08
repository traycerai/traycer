/**
 * A pool task's access can be proved gone while its replacement session is
 * still being built. The controller, the registry, the lane runtime and the
 * access coordinator are the real ones; only the lane transport is driven.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { ESTABLISHING_DEADLINE_MS } from "@/lib/host/bounded-load-budgets";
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
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type CapturedPoolTaskSession,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import {
  openPoolTab,
  recordPresentations,
  seedLanes,
} from "@/lib/registries/test-support/pool-task-tab-fixture";

const EPIC_ID = "epic-pool-candidate-denial";
const TAB_ID = "tab-pool-candidate-denial";
const TAB_NAME = "Synthetic task";
const TAB = { epicId: EPIC_ID, tabId: TAB_ID, tabName: TAB_NAME };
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
      const { controller, spy } = openPoolTab(TAB);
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
      const presented = recordPresentations(controller, TAB, stopObserving);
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

  it.each(["permissionChanged", "epicDeleted"] as const)(
    "closes the tab when %s resets a candidate held past its deadline",
    async (kind) => {
      const registry = __getOpenEpicRegistryForTests();
      const { controller, spy } = openPoolTab(TAB);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const outgoing = spy.sessions.at(0);
      seedLanes(outgoing, FIRST_EPOCH, TAB_NAME);
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      assertPoolTaskLanes(outgoing, "expected the outgoing pool lanes");

      vi.useFakeTimers();
      try {
        act(() => {
          outgoing.status.onSnapshot(poolStatusLaneSnapshot(NEXT_EPOCH), true);
        });
        const candidate = spy.sessions.at(1);
        assertPoolTaskLanes(candidate, "expected the candidate pool lanes");
        act(() => {
          candidate.status.onConnectionStatus("open", null, null, null);
          candidate.state.onConnectionStatus("open", null, null, null);
          candidate.status.onSnapshot(poolStatusLaneSnapshot(NEXT_EPOCH), true);
        });
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS);
        });
        expect(
          controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation,
        ).toMatchObject({
          kind: "failed",
          successorPending: true,
        });
        expect(spy.sessions).toHaveLength(3);

        const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
          hasBinaryPayload: false,
          securityEpoch: 2,
          ...(kind === "permissionChanged"
            ? { kind, authorityEpoch: NEXT_EPOCH, permissionRole: null }
            : {
                kind,
                authorityEpoch: "candidate-denial-epoch-3",
                attribution: {
                  deletedByDisplayName: "Alice",
                  deletedByTraycerUserId: "user-alice",
                },
              }),
        });
        if (
          frame.kind !== "permissionChanged" &&
          frame.kind !== "epicDeleted"
        ) {
          throw new Error("expected a loss transition");
        }
        await act(async () => {
          candidate.status.onTransition(frame, true);
          await vi.advanceTimersByTimeAsync(0);
        });

        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]);
        expect(spy.sessions).toHaveLength(3);
        expect(toastInfo).toHaveBeenCalledWith(
          expect.stringContaining(
            kind === "permissionChanged"
              ? "no longer have access"
              : "was deleted by Alice",
          ),
          { id: `epic-access:${EPIC_ID}`, cancel: null },
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it.each<{ readonly loss: CandidateLoss; readonly message: string }>([
    { loss: "denied-before-snapshot", message: "no longer have access" },
    { loss: "denied-after-status-snapshot", message: "no longer have access" },
    { loss: "deleted-after-status-snapshot", message: "was deleted by Alice" },
  ])(
    "closes the tab with its toast, never showing failed, when a first open is $loss",
    async ({ loss, message }) => {
      const registry = __getOpenEpicRegistryForTests();
      const mounted = new Set<OpenEpicStoreHandle>();
      stopObserving.push(
        registry.subscribe(() => {
          const handle = registry.peek(EPIC_ID);
          if (handle !== null) mounted.add(handle);
        }),
      );
      const { controller, spy } = openPoolTab(TAB);
      const presented = recordPresentations(controller, TAB, stopObserving);

      await waitFor(() => {
        expect(spy.sessions).toHaveLength(1);
        expect(spy.sessions.at(0)?.status).not.toBeNull();
        expect(spy.sessions.at(0)?.state).not.toBeNull();
      });
      reportLoss(spy.sessions.at(0), FIRST_EPOCH, loss);
      await waitFor(() =>
        expect(useEpicCanvasStore.getState().openTabOrder).toEqual([]),
      );

      expect({
        presentedFailed: presented.includes("failed"),
        candidatesOpened: spy.sessions.length,
        mountedLosses: [...mounted].map((handle) => {
          const state = handle.store.getState();
          return state.accessLost || state.epicDeleted !== null;
        }),
        stillMounted: registry.peek(EPIC_ID),
        toasts: toastInfo.mock.calls,
      }).toEqual({
        presentedFailed: false,
        candidatesOpened: 1,
        mountedLosses: [true],
        stillMounted: null,
        toasts: [
          [
            expect.stringContaining(message),
            { id: `epic-access:${EPIC_ID}`, cancel: null },
          ],
        ],
      });
    },
  );
  it.each([
    { order: "status first", afterDeadline: false, graceful: false },
    { order: "records first", afterDeadline: true, graceful: false },
    { order: "status first", afterDeadline: true, graceful: false },
    { order: "status first", afterDeadline: false, graceful: true },
  ])(
    "carries a records access denial with $order, after deadline=$afterDeadline, graceful=$graceful",
    async ({ order, afterDeadline, graceful }) => {
      const registry = __getOpenEpicRegistryForTests();
      const { spy } = openPoolTab(TAB);
      await waitFor(() => expect(spy.sessions).toHaveLength(1));
      const outgoing = spy.sessions.at(0);
      seedLanes(outgoing, FIRST_EPOCH, TAB_NAME);
      await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
      assertPoolTaskLanes(outgoing, "expected the outgoing pool lanes");

      vi.useFakeTimers();
      try {
        act(() => {
          outgoing.status.onSnapshot(poolStatusLaneSnapshot(NEXT_EPOCH), true);
        });
        const candidate = spy.sessions.at(1);
        assertPoolTaskLanes(candidate, "expected the first candidate");
        act(() => {
          candidate.status.onConnectionStatus("open", null, null, null);
          candidate.state.onConnectionStatus("open", null, null, null);
        });
        if (afterDeadline) {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(ESTABLISHING_DEADLINE_MS + 1000);
          });
          expect(spy.sessions).toHaveLength(3);
        }
        const statusFailure = () =>
          candidate.status.onConnectionStatus(
            "closed",
            graceful
              ? { kind: "caller" }
              : {
                  kind: "fatalError",
                  details: {
                    code: "INTERNAL",
                    reason: "Status subscription ended",
                    incompatibleMethods: null,
                    upgradeGuidance: null,
                    retryable: false,
                  },
                  signInVerdict: null,
                },
            null,
            null,
          );
        const recordsDenial = () =>
          candidate.state.onConnectionStatus(
            "closed",
            {
              kind: "fatalError",
              details: {
                code: "EPIC_ACCESS_DENIED",
                reason: "No longer authorized for records",
                incompatibleMethods: null,
                upgradeGuidance: null,
                retryable: false,
              },
              signInVerdict: null,
            },
            null,
            null,
          );
        const advance = () => vi.advanceTimersByTimeAsync(0);
        await act(async () => {
          if (order === "records first") recordsDenial();
          else statusFailure();
          await advance();
        });
        const recordsDisposedBeforeVerdict = candidate.stateClosed;
        await act(async () => {
          if (order === "records first") statusFailure();
          else recordsDenial();
          await advance();
        });
        expect({
          recordsDisposedBeforeVerdict,
          openTabs: useEpicCanvasStore.getState().openTabOrder,
          candidates: spy.sessions.length - 1,
        }).toEqual({
          recordsDisposedBeforeVerdict: false,
          openTabs: [],
          candidates: afterDeadline ? 2 : 1,
        });
        expect(toastInfo).toHaveBeenCalledTimes(1);
        expect(toastInfo).toHaveBeenCalledWith(
          expect.stringContaining("no longer have access"),
          expect.anything(),
        );
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

/**
 * A pool task replaced in place while its session holds a created chat: the
 * controller reads that chat from the outgoing worker before it installs the
 * candidate, and the candidate can change while the read is outstanding. The
 * outgoing worker's pipe is queued so the read stays parked until the case
 * releases it. The controller, the registry, the lane runtimes and the access
 * coordinator are the real ones; only the lane transport is driven.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { beginPendingChatCreation } from "@/lib/chats/pending-chat-creations";
import type { EpicSessionController } from "@/lib/registries/epic-session-controller";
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
import { tapRuntimeWorkerFatals } from "@/lib/registries/test-support/runtime-worker-fatal-tap";
import {
  openPoolTab,
  recordPresentations,
} from "@/lib/registries/test-support/pool-task-tab-fixture";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import type { InProcessEpicRuntimeWorker } from "@/stores/epics/open-epic/test-support/in-process-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";

const EPIC_ID = "epic-pool-carry-read-race";
const TAB_ID = "tab-pool-carry-read-race";
const TAB_NAME = "Synthetic task";
const TAB = { epicId: EPIC_ID, tabId: TAB_ID, tabName: TAB_NAME };
const CHAT_ID = "chat-created-before-swap";
const FIRST_EPOCH = "carry-read-race-epoch-1";
const NEXT_EPOCH = "carry-read-race-epoch-2";
const THIRD_EPOCH = "carry-read-race-epoch-3";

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

/** Whether each worker spawned from here on was terminated, in spawn order. */
function tapRuntimeWorkerTerminations(): boolean[] {
  const spawn = getEpicRuntimeWorkerFactoryOverride();
  if (spawn === null) throw new Error("expected an installed worker factory");
  const terminated: boolean[] = [];
  __setEpicRuntimeWorkerFactoryForTests(() => {
    const worker = spawn();
    const index = terminated.push(false) - 1;
    return {
      ...worker,
      terminate: () => {
        terminated[index] = true;
        worker.terminate();
      },
    };
  });
  return terminated;
}

function seedLanes(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes being opened");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    session.state.onSnapshot(poolStateLaneSnapshot(epoch, TAB_NAME));
  });
}

function closePoolStatus(
  status: NonNullable<CapturedPoolTaskSession["status"]>,
  code: "EPIC_NOT_FOUND" | "POOL_TASK_UNAVAILABLE",
): void {
  act(() => {
    status.onConnectionStatus(
      "closed",
      {
        kind: "fatalError",
        details: {
          code,
          reason: "The pool cannot serve this task",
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

interface ParkedSwap {
  readonly sessions: readonly CapturedPoolTaskSession[];
  readonly controller: EpicSessionController;
  readonly presented: readonly string[];
  readonly outgoingHandle: OpenEpicStoreHandle;
  readonly outgoingWorker: InProcessEpicRuntimeWorker;
  readonly candidate: CapturedPoolTaskSession & {
    status: NonNullable<CapturedPoolTaskSession["status"]>;
  };
  readonly candidateFatal: () => void;
  readonly candidateTerminated: () => boolean;
  readonly installed: ReadonlySet<OpenEpicStoreHandle>;
}

/**
 * A mounted pool session holding a created chat starts a replacement. Its
 * candidate becomes ready while the outgoing worker's chat read stays queued.
 */
async function parkCarryRead(
  replacement: "rollout" | "retry" | "late-rollout",
): Promise<ParkedSwap> {
  const registry = __getOpenEpicRegistryForTests();
  const { controller, spy } = openPoolTab(TAB);
  const fatals = tapRuntimeWorkerFatals();
  const terminations = tapRuntimeWorkerTerminations();
  await waitFor(() => expect(spy.sessions).toHaveLength(1));
  const outgoing = spy.sessions.at(0);
  seedLanes(outgoing, FIRST_EPOCH);
  await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
  const outgoingHandle = registry.peek(EPIC_ID);
  assertTestFixture(outgoingHandle, "expected the mounted pool handle");
  act(() => {
    beginPendingChatCreation(EPIC_ID, {
      chatId: CHAT_ID,
      hostId: POOL_HOST_ID,
      parentChatId: null,
      title: "",
      ownerUserId: "user-a",
    });
  });
  await waitFor(() =>
    expect(outgoingHandle.store.getState().holdsPendingChatCreations).toBe(
      true,
    ),
  );
  const installed = new Set<OpenEpicStoreHandle>();
  stopObserving.push(
    registry.subscribe(() => {
      const mounted = registry.peek(EPIC_ID);
      if (mounted !== null && mounted !== outgoingHandle)
        installed.add(mounted);
    }),
  );

  assertPoolTaskLanes(outgoing, "expected the outgoing pool lanes");
  if (replacement === "late-rollout")
    vi.useFakeTimers({ shouldAdvanceTime: true });
  if (replacement === "retry") {
    closePoolStatus(outgoing.status, "POOL_TASK_UNAVAILABLE");
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind).toBe(
      "failed",
    );
    act(() => controller.retry(EPIC_ID));
  } else {
    act(() => {
      outgoing.status.onSnapshot(poolStatusLaneSnapshot(NEXT_EPOCH), true);
    });
  }
  const presented = recordPresentations(controller, TAB, stopObserving);
  await waitFor(() => {
    expect(spy.sessions).toHaveLength(2);
    expect(spy.sessions.at(1)?.status).not.toBeNull();
    expect(spy.sessions.at(1)?.state).not.toBeNull();
  });
  if (replacement === "late-rollout") {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16_000);
    });
    expect(spy.sessions).toHaveLength(3);
  }
  const outgoingWorker = spy.workers.at(0);
  assertTestFixture(outgoingWorker, "expected the outgoing worker");
  outgoingWorker.setDelivery("queued");
  const candidate = spy.sessions.at(1);
  seedLanes(candidate, NEXT_EPOCH);
  assertPoolTaskLanes(candidate, "expected the candidate pool lanes");
  // Ready, and still not installed: the swap is waiting on the read.
  expect(registry.peek(EPIC_ID)).toBe(outgoingHandle);
  if (replacement !== "late-rollout") expect(presented).not.toContain("failed");
  const candidateFatal = fatals.at(-1);
  assertTestFixture(candidateFatal, "expected the candidate's fatal trigger");
  const candidateIndex = terminations.length - 1;
  return {
    sessions: spy.sessions,
    controller,
    presented,
    outgoingHandle,
    outgoingWorker,
    candidate,
    candidateFatal,
    candidateTerminated: () => terminations[candidateIndex],
    installed,
  };
}

async function releaseRead(swap: ParkedSwap): Promise<void> {
  await act(async () => {
    await swap.outgoingWorker.flush();
  });
}

describe("a pool candidate that changes while the outgoing chat read is parked", () => {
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

  it("presents failed, installs nothing and disposes the candidate when the task is refused during the read", async () => {
    const swap = await parkCarryRead("rollout");

    closePoolStatus(swap.candidate.status, "EPIC_NOT_FOUND");
    await releaseRead(swap);
    await waitFor(() => expect(swap.presented).toContain("failed"));

    const presentation = swap.controller.readTabSnapshot(
      EPIC_ID,
      TAB_ID,
    ).presentation;
    expect(presentation.kind).toBe("failed");
    if (presentation.kind !== "failed")
      throw new Error("Expected terminal failure");
    expect(presentation.successorPending).not.toBe(true);

    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(
      swap.outgoingHandle,
    );
    expect(swap.installed.size).toBe(0);
    expect(swap.candidateTerminated()).toBe(true);
  });

  it.each(["worker dies", "status fails locally"])(
    "replaces the candidate without installing it when its %s during the read",
    async (failure) => {
      const swap = await parkCarryRead("rollout");

      if (failure === "worker dies")
        act(() => {
          swap.candidateFatal();
        });
      else closePoolStatus(swap.candidate.status, "POOL_TASK_UNAVAILABLE");
      await releaseRead(swap);
      await waitFor(() => expect(swap.sessions).toHaveLength(3));

      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(
        swap.outgoingHandle,
      );
      expect(swap.installed.size).toBe(0);
      expect(swap.candidateTerminated()).toBe(true);
    },
  );

  it("installs a candidate that proves the task deleted during the read, and the tab closes with its notice", async () => {
    const swap = await parkCarryRead("rollout");

    const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
      hasBinaryPayload: false,
      authorityEpoch: NEXT_EPOCH,
      securityEpoch: 2,
      kind: "epicDeleted",
      attribution: {
        deletedByDisplayName: "Alice",
        deletedByTraycerUserId: "user-alice",
      },
    });
    if (frame.kind !== "epicDeleted") throw new Error("expected a deletion");
    act(() => {
      swap.candidate.status.onTransition(frame, true);
    });
    await releaseRead(swap);
    await waitFor(() =>
      expect(useEpicCanvasStore.getState().openTabOrder).not.toContain(TAB_ID),
    );

    expect({
      presentedFailed: swap.presented.includes("failed"),
      installedDeleted: [...swap.installed].map(
        (handle) => handle.store.getState().epicDeleted !== null,
      ),
      toasts: toastInfo.mock.calls,
    }).toEqual({
      presentedFailed: false,
      installedDeleted: [true],
      toasts: [
        [
          expect.stringContaining("was deleted by Alice"),
          { id: `epic-access:${EPIC_ID}`, cancel: null },
        ],
      ],
    });
  });

  it("installs a candidate that stays ready, carrying the outgoing session's created chat", async () => {
    const swap = await parkCarryRead("rollout");

    await releaseRead(swap);
    await waitFor(() => expect(swap.installed.size).toBe(1));

    const [successor] = swap.installed;
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(successor);
    expect(successor.store.getState().holdsPendingChatCreations).toBe(true);
    expect(swap.presented).not.toContain("failed");
  });

  it.each(["rollout", "retry"] as const)(
    "replaces the fenced candidate during the parked read after %s",
    async (replacement) => {
      const swap = await parkCarryRead(replacement);

      act(() => {
        swap.candidate.status.onSnapshot(
          poolStatusLaneSnapshot(THIRD_EPOCH),
          true,
        );
      });
      await releaseRead(swap);
      expect(swap.candidateTerminated()).toBe(true);
      expect(swap.candidate.statusClosed).toBe(true);
      expect(swap.candidate.stateClosed).toBe(true);
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(
        swap.outgoingHandle,
      );
      expect(swap.installed.size).toBe(0);
      expect(
        swap.controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
      ).toBe("establishing");
      expect(swap.sessions).toHaveLength(3);
      seedLanes(swap.sessions.at(2), THIRD_EPOCH);
      await releaseRead(swap);
      await waitFor(() => expect(swap.installed.size).toBe(1));
      const successor = __getOpenEpicRegistryForTests().peek(EPIC_ID);
      assertTestFixture(successor, "expected the successor to be installed");
      const read = await successor.store.getState().readPendingChatCreations();
      expect(read?.creations).toMatchObject([{ pending: { chatId: CHAT_ID } }]);
      expect([...swap.installed]).toEqual([successor]);
      expect(swap.presented).not.toContain("failed");
    },
  );

  it("replaces a fully seeded winner whose status lane ends during the outgoing read", async () => {
    try {
      const swap = await parkCarryRead("late-rollout");
      const alternative = swap.sessions.at(2);
      assertPoolTaskLanes(alternative, "expected the live alternative");
      expect(alternative.statusClosed && alternative.stateClosed).toBe(true);
      act(() =>
        swap.candidate.status.onConnectionStatus(
          "closed",
          { kind: "caller" },
          null,
          null,
        ),
      );
      await releaseRead(swap);
      const registry = __getOpenEpicRegistryForTests();
      expect(registry.peek(EPIC_ID)).toBe(swap.outgoingHandle);
      expect(swap.installed.size).toBe(0);
      expect(swap.sessions).toHaveLength(4);
      seedLanes(swap.sessions.at(3), NEXT_EPOCH);
      await releaseRead(swap);
      await waitFor(() => expect(swap.installed.size).toBe(1));
      expect(registry.peek(EPIC_ID)?.store.getState().hostTransportStatus).toBe(
        "open",
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

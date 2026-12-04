import type { ReactElement } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { epicStatusSubscribeServerFrameSchemaV11 } from "@traycer/protocol/host/epic/status-subscribe";
import { EpicAccessCoordinator } from "@/providers/epic-access-coordinator";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import type { EpicSessionPresentation } from "@/lib/registries/epic-session-registry";
import { openTestEpicTab } from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  assertPoolTaskLanes,
  COMPLETE_TEST_LANE_MANIFEST,
  installPoolTaskTransportSpy,
  poolStateLaneSnapshot,
  poolStatusLaneSnapshot,
  type CapturedPoolTaskSession,
  type PoolTaskTransportSpy,
} from "@/lib/registries/test-support/epic-session-pool-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useTabsStore } from "@/stores/tabs/store";
import type { BridgeMessageEventLike } from "@traycer-clients/shared/replica-runtime/worker/bridge-transports";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";

/** The task and the open tab a suite's pool session is built for. */
export interface PoolTaskTabIdentity {
  readonly epicId: string;
  readonly tabId: string;
  readonly tabName: string;
}

/**
 * A pool-served task opened in a tab, with the access coordinator mounted: the
 * pool transport is spied, the strip layout holds the tab (the coordinator
 * closes what it holds) and the controller has the surface attached.
 */
export function openPoolTab(identity: PoolTaskTabIdentity): {
  readonly controller: EpicSessionController;
  readonly spy: PoolTaskTransportSpy;
} {
  return mountPoolTab(identity, <EpicAccessCoordinator />);
}

/**
 * {@link openPoolTab} with the tree the suite mounts: `ui` holds the access
 * coordinator, inside whatever providers and siblings the case needs.
 */
export function mountPoolTab(
  identity: PoolTaskTabIdentity,
  ui: ReactElement,
): {
  readonly controller: EpicSessionController;
  readonly spy: PoolTaskTransportSpy;
} {
  const { controller, spy } = mountPoolTabOver(identity, ui, null);
  return { controller, spy };
}

/**
 * The worker's messages as a window receives them from a real worker: each in
 * a task of its own, in the order it was posted, with the window's effects
 * run between two of them. The fixture's bridge delivers every post at once,
 * so everything a lane callback publishes reaches the window inside one
 * synchronous turn and the window never acts on a fact before the next one
 * arrives.
 */
export interface WorkerTurns {
  /**
   * From here on each worker message reaches the window in its own turn.
   * Until it is called the session boots over the fixture's own delivery.
   */
  begin(): void;
  /** Settles once no worker message is waiting for its turn. */
  idle(): Promise<void>;
}

/**
 * {@link openPoolTab} whose worker messages are handed to the window one per
 * turn once the case calls `turns.begin()`. Every other user of the fixture
 * keeps the fixture's own delivery.
 */
export function openPoolTabWithWorkerTurns(identity: PoolTaskTabIdentity): {
  readonly controller: EpicSessionController;
  readonly spy: PoolTaskTransportSpy;
  readonly turns: WorkerTurns;
} {
  const turns = createWorkerTurns();
  const { controller, spy } = mountPoolTabOver(
    identity,
    <EpicAccessCoordinator />,
    turns,
  );
  return { controller, spy, turns: turns.api };
}

interface WorkerTurnsInstaller {
  readonly api: WorkerTurns;
  wrap(worker: RuntimeWorkerLike): RuntimeWorkerLike;
}

function createWorkerTurns(): WorkerTurnsInstaller {
  let oneAtATime = false;
  const waiting: (() => void)[] = [];
  const idleWaiters: (() => void)[] = [];
  let scheduled = false;

  function settleIdle(): void {
    if (waiting.length > 0 || scheduled) return;
    for (const resolve of idleWaiters.splice(0)) resolve();
  }
  function scheduleNext(): void {
    if (scheduled || waiting.length === 0) return;
    scheduled = true;
    setTimeout(() => {
      scheduled = false;
      const deliver = waiting.shift();
      if (deliver !== undefined) act(deliver);
      scheduleNext();
      settleIdle();
    }, 0);
  }

  return {
    api: {
      begin(): void {
        oneAtATime = true;
      },
      idle(): Promise<void> {
        return new Promise((resolve) => {
          idleWaiters.push(resolve);
          settleIdle();
        });
      },
    },
    wrap(worker): RuntimeWorkerLike {
      const listeners = new Set<(event: BridgeMessageEventLike) => void>();
      let terminated = false;
      const dispatch = (event: BridgeMessageEventLike): void => {
        for (const listener of [...listeners]) listener(event);
      };
      worker.addEventListener("message", (event) => {
        if (!oneAtATime) {
          dispatch(event);
          return;
        }
        waiting.push(() => {
          if (!terminated) dispatch(event);
        });
        scheduleNext();
      });
      return {
        postMessage: (message, transfer) => {
          worker.postMessage(message, transfer);
        },
        addEventListener: (_type, listener) => {
          listeners.add(listener);
        },
        removeEventListener: (_type, listener) => {
          listeners.delete(listener);
        },
        terminate: () => {
          terminated = true;
          worker.terminate();
        },
        onWorkerFault: (listener) => {
          worker.onWorkerFault(listener);
        },
      };
    },
  };
}

function mountPoolTabOver(
  identity: PoolTaskTabIdentity,
  ui: ReactElement,
  turns: WorkerTurnsInstaller | null,
): {
  readonly controller: EpicSessionController;
  readonly spy: PoolTaskTransportSpy;
} {
  const { epicId, tabId, tabName } = identity;
  const controller = getEpicSessionController();
  const spy = installPoolTaskTransportSpy(COMPLETE_TEST_LANE_MANIFEST);
  if (turns !== null) {
    const spyFactory = getEpicRuntimeWorkerFactoryOverride();
    if (spyFactory === null) throw new Error("the spy installed no worker");
    __setEpicRuntimeWorkerFactoryForTests(() => turns.wrap(spyFactory()));
  }
  // No computer is listed, so the pool serves the task.
  mountTestSelectionAuthority({ hosts: [] });
  openTestEpicTab(tabId, epicId, tabName);
  const ref = { kind: "epic" as const, id: tabId };
  useTabsStore.setState({
    version: 2,
    items: [{ kind: "tab", id: `tab:epic:${tabId}`, ref }],
    activeItemId: `tab:epic:${tabId}`,
    stripOrder: [ref],
    systemTabs: { history: null, settings: null },
  });
  render(ui);
  controller.attachSurface(epicId, tabId);
  return { controller, spy };
}

/**
 * Every presentation the tab was given while it was open. The observer's
 * unsubscribe is pushed onto `stopObserving`, which the caller's cleanup runs.
 */
export function recordPresentations(
  controller: EpicSessionController,
  identity: Pick<PoolTaskTabIdentity, "epicId" | "tabId">,
  stopObserving: (() => void)[],
): EpicSessionPresentation["kind"][] {
  const { epicId, tabId } = identity;
  const kinds: EpicSessionPresentation["kind"][] = [];
  stopObserving.push(
    controller.subscribe(() => {
      if (!useEpicCanvasStore.getState().openTabOrder.includes(tabId)) return;
      kinds.push(controller.readTabSnapshot(epicId, tabId).presentation.kind);
    }),
  );
  return kinds;
}

/** The fatal the pool sends a lane of a task it lost. */
const ACCESS_DENIED_CLOSE = {
  kind: "fatalError" as const,
  details: {
    code: "EPIC_ACCESS_DENIED" as const,
    reason: "The task is no longer available to this viewer",
    incompatibleMethods: null,
    upgradeGuidance: null,
    retryable: false,
  },
  signInVerdict: null,
};

/** Opens both lanes of a pool session and gives each its first snapshot. */
export function seedLanes(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
  title: string,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes being opened");
  act(() => {
    session.status.onConnectionStatus("open", null, null, null);
    session.state.onConnectionStatus("open", null, null, null);
    session.status.onSnapshot(poolStatusLaneSnapshot(epoch), true);
    session.state.onSnapshot(poolStateLaneSnapshot(epoch, title));
  });
}

/** The status lane's `permissionChanged` to no role, as the pool sends it. */
export function permissionLost(
  session: CapturedPoolTaskSession | undefined,
  epoch: string,
): void {
  assertPoolTaskLanes(session, "expected the pool lanes");
  const frame = epicStatusSubscribeServerFrameSchemaV11.parse({
    hasBinaryPayload: false,
    authorityEpoch: epoch,
    securityEpoch: 2,
    kind: "permissionChanged",
    permissionRole: null,
  });
  if (frame.kind !== "permissionChanged") throw new Error("expected a loss");
  act(() => {
    session.status.onTransition(frame, true);
  });
}

/** The pool ends one lane with `EPIC_ACCESS_DENIED`. */
export function closeDenied(
  session: CapturedPoolTaskSession | undefined,
  lane: "status" | "state",
): void {
  assertPoolTaskLanes(session, "expected the pool lanes");
  act(() => {
    session[lane].onConnectionStatus("closed", ACCESS_DENIED_CLOSE, null, null);
  });
}

/** The tab is closed, or it was given the "failed" presentation. */
export async function settled(
  presented: readonly string[],
  tabId: string,
): Promise<void> {
  await waitFor(() =>
    expect(
      !useEpicCanvasStore.getState().openTabOrder.includes(tabId) ||
        presented.includes("failed"),
    ).toBe(true),
  );
}

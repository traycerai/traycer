/**
 * A runtime worker that faults before it has registered its books: the task's
 * artifact index store was charged to its book the moment the handle was
 * published, and the fault must end that charge. Real controller, registry and
 * process memory runtime; the worker is silent (it sends no frame) and only
 * its module-load fault is injected.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import {
  ROOT_LEVEL,
  rootEntries,
} from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  defaultTestEpicSessionEnvironment,
  serveTestLaneEpicTask,
  permissiveArtifactIndexLaneSource,
  installTestEpicSessionEnvironment,
  installTestLaneEpicSessions,
  openTestEpicTab,
  setTestArtifactIndexLane,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { createRendererRuntimeEnvironment } from "@/stores/epics/open-epic/runtime/runtime-environment";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { LaneSessionDriver } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  ensureProcessMemoryRuntime,
  resetProcessMemoryRuntimeForTests,
} from "@/stores/replica-memory/process-memory-accountant";

const EPIC_ID = "epic-index-charge-fault";
const TAB_ID = "tab-index-charge-fault";

function runtime() {
  return ensureProcessMemoryRuntime(createRendererRuntimeEnvironment());
}

function epicReplicasHolders(): number {
  return (
    runtime()
      .accountant.snapshot()
      .planes.find(({ planeId }) => planeId === BUDGET_PLANE_IDS.epicReplicas)
      ?.holderCount ?? 0
  );
}

describe("a runtime worker that faults before it registered its books", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;
  const faults: Array<(message: string) => void> = [];

  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    resetProcessMemoryRuntimeForTests();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    faults.length = 0;
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    setTestArtifactIndexLane(null);
    resetProcessMemoryRuntimeForTests();
  });

  it("releases the index charge, and charges nothing for a later change in the retained store", async () => {
    mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-a",
          kind: "remote" as const,
          teamOwned: false,
          route: "relay" as const,
        },
      ],
      readyComputers: ["host-a"],
      pool: "disabled",
    });
    const streams: LaneSessionDriver[] = [];
    installTestLaneEpicSessions(streams);
    const spawn = getEpicRuntimeWorkerFactoryOverride();
    if (spawn === null) throw new Error("expected an installed worker factory");
    // The worker runs but none of its frames reach main, as before its module
    // has said anything; its fault listeners are kept to fire by hand.
    __setEpicRuntimeWorkerFactoryForTests(() => {
      const worker = spawn();
      return {
        ...worker,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        onWorkerFault: (listener) => {
          faults.push(listener);
        },
      };
    });
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    setTestArtifactIndexLane(permissiveArtifactIndexLaneSource(lane));
    const controller = getEpicSessionController();
    openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task");
    controller.attachSurface(EPIC_ID, TAB_ID);
    await waitFor(() => expect(streams).toHaveLength(1));
    act(() => {
      serveTestLaneEpicTask(streams[0]);
    });
    await waitFor(() =>
      expect(
        controller.readTabSnapshot(EPIC_ID, TAB_ID).artifactIndexSession,
      ).not.toBeNull(),
    );
    const session = controller.readTabSnapshot(
      EPIC_ID,
      TAB_ID,
    ).artifactIndexSession;
    if (session === null) throw new Error("expected an index session");
    await waitFor(() => expect(faults).toHaveLength(1));
    // Charged, with no books registered by the worker.
    expect(
      runtime().epicReplicas.estimatedArtifactIndexHeapBytes(),
    ).toBeGreaterThan(0);
    expect(epicReplicasHolders()).toBe(1);

    act(() => {
      faults[0]("the module failed to load");
    });

    expect(runtime().epicReplicas.estimatedArtifactIndexHeapBytes()).toBe(0);
    expect(epicReplicasHolders()).toBe(0);

    // The retained store still changes; nothing is charged for it.
    lane.upsert(rootEntries(5));
    session.holdLevel(ROOT_LEVEL).setWindow({ start: 0, end: 5 });
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(session.memory().heapBytes).toBeGreaterThan(0);
    expect(runtime().epicReplicas.estimatedArtifactIndexHeapBytes()).toBe(0);
    expect(epicReplicasHolders()).toBe(0);
  });
});

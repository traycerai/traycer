/**
 * A session swapped out with unsynced edits is retained, and its runtime worker
 * lives on. Its fatal is not the open tab's. Real controller and registry over
 * real in-process workers; only the fatal is injected.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, waitFor } from "@testing-library/react";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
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
  bodyDoc,
  COMPUTER_HOST_ID,
  openProofScenario,
} from "@/lib/registries/test-support/successor-body-rig";
import { POOL_HOST_ID } from "@traycer-clients/shared/host-client/host-directory";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { isEpicSessionHandleDead } from "@/stores/epics/open-epic/session-registry";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const NAME = "replaced-worker-fatal";
const EPIC_ID = `epic-${NAME}`;
const TAB_ID = `tab-${NAME}`;

interface RepointedTab {
  readonly controller: EpicSessionController;
  readonly retained: OpenEpicStoreHandle;
  readonly mounted: OpenEpicStoreHandle;
  faultRetained(): void;
  faultMounted(): void;
}

/** A ready tab failover preserves an unsynced edit on the outgoing session. */
async function openRepointedDirtyTab(): Promise<RepointedTab> {
  const scenario = await openProofScenario({
    name: NAME,
    openedByApp: new Map(),
    hosts: [
      { hostId: COMPUTER_HOST_ID, minor: 5 },
      { hostId: POOL_HOST_ID, minor: 5 },
    ],
    seed: ["initial"],
    seedPosition: undefined,
  });
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  const retained = registry.peek(EPIC_ID);
  if (retained === null) throw new Error("expected the first session");
  scenario.first.answers = false;
  scenario.type("unsynced");
  await scenario.settle();
  expect(scenario.shown()).toEqual(["initial unsynced"]);
  expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true);

  const successor = await scenario.moveToNext({
    seed: bodyDoc(scenario.artifactId, ["other body"], 7471),
    seedPosition: undefined,
    omitArtifactRecord: true,
    deferBodySeed: true,
  });
  await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBe(retained));
  const mounted = registry.peek(EPIC_ID);
  if (mounted === null) throw new Error("expected the successor session");
  expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
  await waitFor(() =>
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind).toBe(
      "ready",
    ),
  );
  return {
    controller,
    retained,
    mounted,
    faultRetained: () => scenario.faultWorker(scenario.first),
    faultMounted: () => scenario.faultWorker(successor),
  };
}

describe("a runtime worker fatal after the task fails over", () => {
  let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

  beforeEach(() => {
    window.localStorage.clear();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __getOpenEpicRegistryForTests().disposeAll();
    __resetEpicParkingForTests();
    resetFakeDurableStreamTransports();
    installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
    previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  });

  afterEach(() => {
    cleanup();
    __getOpenEpicRegistryForTests().disposeAll();
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    __resetEpicParkingForTests();
    __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
    useSelectionAuthorityStore.getState().reset();
    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });
    vi.restoreAllMocks();
  });

  it("keeps the tab ready when the retained session's worker dies", async () => {
    const tab = await openRepointedDirtyTab();

    tab.faultRetained();

    // The fatal reached the retained session.
    expect(isEpicSessionHandleDead(tab.retained)).toBe(true);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(tab.mounted);
    expect(
      tab.controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
    ).toBe("ready");
  });

  it("presents failed when the swapped-in session's worker dies", async () => {
    const tab = await openRepointedDirtyTab();

    tab.faultMounted();

    expect(isEpicSessionHandleDead(tab.mounted)).toBe(true);
    expect(
      tab.controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
    ).toBe("failed");
  });
});

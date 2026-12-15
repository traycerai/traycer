/**
 * A session swapped out with unsynced edits is retained, and its runtime worker
 * lives on. Its fatal is not the open tab's. Real controller and registry over
 * real in-process workers; only the fatal is injected.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, waitFor } from "@testing-library/react";
import * as Y from "yjs";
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
  deliverTestLegacyEpicSnapshot,
  installTestEpicSessionEnvironment,
  installTestLegacyEpicStreamFactory,
  openTestEpicTab,
  type ControlledTestEpicStream,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { tapRuntimeWorkerFatals } from "@/lib/registries/test-support/runtime-worker-fatal-tap";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { isEpicSessionHandleDead } from "@/stores/epics/open-epic/session-registry";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";

const EPIC_ID = "epic-replaced-worker-fatal";
const TAB_ID = "tab-replaced-worker-fatal";

interface RepointedTab {
  readonly controller: EpicSessionController;
  readonly retained: OpenEpicStoreHandle;
  readonly mounted: OpenEpicStoreHandle;
  readonly fatals: ReadonlyArray<() => void>;
}

/** A ready tab failover preserves an unsynced edit on the outgoing session. */
async function openRepointedDirtyTab(): Promise<RepointedTab> {
  const authority = mountTestSelectionAuthority({
    hosts: ["host-a", "host-b"].map((hostId) => ({
      hostId,
      kind: "remote" as const,
      teamOwned: false,
      route: "relay" as const,
    })),
    readyComputers: ["host-a", "host-b"],
    pool: "disabled",
  });
  const streams: ControlledTestEpicStream[] = [];
  installTestLegacyEpicStreamFactory(streams);
  const fatals = tapRuntimeWorkerFatals();
  const controller = getEpicSessionController();
  const registry = __getOpenEpicRegistryForTests();
  openTestEpicTab(TAB_ID, EPIC_ID, "Synthetic task");
  controller.attachSurface(EPIC_ID, TAB_ID);

  await waitFor(() => expect(streams).toHaveLength(1));
  const first = streams[0];
  act(() => {
    deliverTestLegacyEpicSnapshot(first, "room-a");
  });
  await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBeNull());
  const retained = registry.peek(EPIC_ID);
  if (retained === null) throw new Error("expected the first session");
  const edit = new Y.Doc();
  edit.getMap("epic").set("title", "Unsynced title");
  await retained.applyRootUpdate(Y.encodeStateAsUpdate(edit), true);
  edit.destroy();
  await waitFor(() => expect(registry.hasUnsyncedEdits(EPIC_ID)).toBe(true));

  act(() => {
    expect(authority.goCold("host-a").servingPeer).toEqual({
      kind: "computer",
      hostId: "host-b",
    });
  });
  await waitFor(() => expect(streams).toHaveLength(2));
  const second = streams[1];
  // Another room, so the edit cannot move across and the old session is kept.
  act(() => {
    deliverTestLegacyEpicSnapshot(second, "room-b");
  });
  await waitFor(() => expect(registry.peek(EPIC_ID)).not.toBe(retained));
  const mounted = registry.peek(EPIC_ID);
  if (mounted === null) throw new Error("expected the successor session");
  expect(registry.retainedCountForTests(EPIC_ID)).toBe(1);
  expect(fatals).toHaveLength(2);
  await waitFor(() =>
    expect(controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind).toBe(
      "ready",
    ),
  );
  return { controller, retained, mounted, fatals };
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
    vi.restoreAllMocks();
  });

  it("keeps the tab ready when the retained session's worker dies", async () => {
    const tab = await openRepointedDirtyTab();

    act(() => {
      tab.fatals[0]();
    });

    // The fatal reached the retained session.
    expect(isEpicSessionHandleDead(tab.retained)).toBe(true);
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).toBe(tab.mounted);
    expect(
      tab.controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
    ).toBe("ready");
  });

  it("presents failed when the swapped-in session's worker dies", async () => {
    const tab = await openRepointedDirtyTab();

    act(() => {
      tab.fatals[1]();
    });

    expect(isEpicSessionHandleDead(tab.mounted)).toBe(true);
    expect(
      tab.controller.readTabSnapshot(EPIC_ID, TAB_ID).presentation.kind,
    ).toBe("failed");
  });
});

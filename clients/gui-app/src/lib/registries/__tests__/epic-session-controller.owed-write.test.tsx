/**
 * `holdOwedWrite`: work the app still owes an epic's session (an artifact
 * image no server has committed) demands the session's residency as a pane
 * does, with no surface mounted.
 */
import { cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { mountTestSelectionAuthority } from "@/lib/host/test-support/selection-authority-fixture";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useSelectionAuthorityStore } from "@/stores/host/selection-authority-store";

const EPIC_ID = "epic-owed-write";
const TAB_ID = "tab-owed-write";

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  mountTestSelectionAuthority({
    hosts: [
      { hostId: "host-a", kind: "remote", teamOwned: false, route: "relay" },
    ],
    savedPick: "host-a",
    readyComputers: ["host-a"],
    pool: "disabled",
  });
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
  useSelectionAuthorityStore.getState().reset();
});

describe("EpicSessionController.holdOwedWrite", () => {
  it("wakes a named tab that has no surface and holds its demand, and releasing it settles the entry back", () => {
    const controller = getEpicSessionController();
    openTestEpicTab(TAB_ID, EPIC_ID, "My real title");
    __syncEpicParkingOpenTabsForTests();
    expect(controller.readEntryStatusForTests(EPIC_ID)).toMatchObject({
      hasSession: false,
      suspended: true,
      demandHeld: false,
    });

    const release = controller.holdOwedWrite(EPIC_ID);

    expect(controller.readEntryStatusForTests(EPIC_ID)).toMatchObject({
      hasSession: true,
      suspended: false,
      demandHeld: true,
    });
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();

    release();

    expect(controller.readEntryStatusForTests(EPIC_ID)).toMatchObject({
      suspended: true,
      demandHeld: false,
    });
    // The demand unit is handed back, not the session itself.
    expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull();
  });

  it("keeps the demand until the last of two holds is released", () => {
    const controller = getEpicSessionController();
    openTestEpicTab(TAB_ID, EPIC_ID, "My real title");
    __syncEpicParkingOpenTabsForTests();

    const first = controller.holdOwedWrite(EPIC_ID);
    const second = controller.holdOwedWrite(EPIC_ID);
    first();
    first();
    expect(controller.readEntryStatusForTests(EPIC_ID)?.demandHeld).toBe(true);

    second();
    expect(controller.readEntryStatusForTests(EPIC_ID)?.demandHeld).toBe(false);
  });
});

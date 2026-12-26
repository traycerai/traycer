/**
 * A wait for a node the task has not projected moves its pin to the index
 * session the task gets when it moves to another computer, and opens on that
 * session's live answer.
 */
import { act, cleanup, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { entryOf } from "@traycer-clients/shared/epic-lanes/__testing__/epic-index-fixtures";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import {
  __getOpenEpicRegistryForTests,
  getOpenEpicRegistry,
} from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { servePagedTask } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  installPagedIndexLane,
  type PagedIndexLane,
} from "@/lib/host/test-support/index-lane-session-rig";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import type { EpicNodeRef } from "@/stores/epics/canvas/types";
import { openProjectedSidebarNodeInTabWhenAvailable } from "../open-projected-sidebar-node";

const EPIC_ID = "epic-open-swap";

let computers: SelectionAuthorityFixture | null = null;
let pagedLane: PagedIndexLane | null = null;

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  computers = mountTestSelectionAuthority({
    hosts: ["host-a", "host-b"].map((hostId) => ({
      hostId,
      kind: "remote" as const,
      teamOwned: false,
      route: "relay" as const,
    })),
    readyComputers: ["host-a", "host-b"],
    pool: "disabled",
  });
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
  computers = null;
  pagedLane?.restore();
  pagedLane = null;
});

describe("openProjectedSidebarNodeInTabWhenAvailable across a session move", () => {
  it("moves its pin to the new index session and opens on that session's live answer", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    const paged = installPagedIndexLane(lane, "byHand");
    pagedLane = paged;
    openTestEpicTab("t1", EPIC_ID, "Title");
    __syncEpicParkingOpenTabsForTests();
    getEpicSessionController().attachSurface(EPIC_ID, "t1");
    await waitFor(() => expect(paged.tasks).toHaveLength(1));
    act(() => servePagedTask(paged.tasks[0], lane.authorityEpoch));
    await waitFor(() => expect(lane.sessions).toHaveLength(1));
    const epicHandle = getOpenEpicRegistry().peek(EPIC_ID);
    if (epicHandle === null) throw new Error("the task is not open");
    const opened: EpicNodeRef[] = [];
    openProjectedSidebarNodeInTabWhenAvailable({
      epicHandle,
      nodeId: "late",
      fallbackHostId: "host-fallback",
      openNode: (node) => opened.push(node),
      onBeforeOpen: null,
      onOpened: () => undefined,
      onUnavailable: () => undefined,
      onCleanup: null,
    });
    await waitFor(() =>
      expect(lane.sessions[0].sentOfKind("pin")).toHaveLength(1),
    );

    act(() => {
      computers?.goCold("host-a");
    });
    await waitFor(() => expect(paged.tasks).toHaveLength(2));
    act(() => servePagedTask(paged.tasks[1], lane.authorityEpoch));
    await waitFor(() => expect(lane.sessions).toHaveLength(2));
    await waitFor(() =>
      expect(lane.sessions[1].sentOfKind("pin")).toHaveLength(1),
    );
    expect(opened).toEqual([]);

    act(() => {
      lane.upsert([entryOf("late", { kind: "spec", title: "Late spec" })]);
    });

    await waitFor(() =>
      expect(opened).toEqual([expect.objectContaining({ id: "late" })]),
    );
  });
});

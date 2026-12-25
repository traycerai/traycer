/**
 * The artifact index seam through the session controller with the app's
 * task-selected state mode on: the index lane follows the worker-published
 * mode of the held handle, and the lane of a mode that no longer stands is
 * closed before another is opened.
 */
import { act, cleanup, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import type { ArtifactIndexLaneSource } from "@/lib/registries/artifact-index-seam";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
  setTestArtifactIndexLane,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";

vi.mock(
  "@traycer-clients/shared/host-transport/served-stream-majors",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("@traycer-clients/shared/host-transport/served-stream-majors")
    >()),
    TASK_STATE_SELECTION_SUPPORTED: true,
  }),
);

const EPIC_ID = "epic-index-task-state";

function openSurface(tabId: string): () => void {
  openTestEpicTab(tabId, EPIC_ID, "Title");
  __syncEpicParkingOpenTabsForTests();
  return getEpicSessionController().attachSurface(EPIC_ID, tabId);
}

function snapshotOf(tabId: string) {
  return getEpicSessionController().readTabSnapshot(EPIC_ID, tabId);
}

async function published(tabId: string): Promise<void> {
  await waitFor(() => expect(snapshotOf(tabId).handle).not.toBeNull());
}

/** Two ready computers; `host-a` serves first. */
function mountComputers(): SelectionAuthorityFixture {
  return mountTestSelectionAuthority({
    hosts: ["host-a", "host-b"].map((hostId) => ({
      hostId,
      kind: "remote" as const,
      teamOwned: false,
      route: "relay" as const,
    })),
    readyComputers: ["host-a", "host-b"],
    pool: "disabled",
  });
}

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  mountComputers();
});

afterEach(() => {
  cleanup();
  __getOpenEpicRegistryForTests().disposeAll();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __resetEpicParkingForTests();
});

/** A source that serves the lane only for a task whose worker selected the indexed pair. */
function modeSource(lane: FakeEpicIndexLane): ArtifactIndexLaneSource {
  return {
    serves: (_client, state) =>
      state?.artifactRecordMode?.pair === "state2Index1" ? true : null,
    streamClientFor: () => lane,
  };
}

function selectMode(
  tabId: string,
  pair: "state1" | "state2Index1" | null,
  authorityEpoch: string,
): void {
  const handle = snapshotOf(tabId).handle;
  if (handle === null) throw new Error("expected a published handle");
  act(() =>
    handle.store.setState({
      artifactRecordMode:
        pair === null
          ? null
          : { pair, authorityEpoch, replicaGeneration: 1, cycle: 1 },
    }),
  );
}

describe("EpicSessionController: the artifact index session follows the task's selected mode", () => {
  it("opens no lane until the worker selects an indexed pair, and none for a pair that carries its own rows", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    setTestArtifactIndexLane(modeSource(lane));
    openSurface("t1");
    await published("t1");
    expect(lane.sessions).toHaveLength(0);

    selectMode("t1", "state1", "epoch-1");
    expect(lane.sessions).toHaveLength(0);
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
  });

  it("retires the indexed session and its pending pins when the task becomes unpaged", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "queued" });
    setTestArtifactIndexLane(modeSource(lane));
    openSurface("t1");
    await published("t1");

    selectMode("t1", "state2Index1", "epoch-1");
    expect(lane.sessions).toHaveLength(1);
    act(() => lane.flush());
    const indexed = snapshotOf("t1").artifactIndexSession;
    if (indexed === null) throw new Error("expected a confirmed index session");
    const pin = indexed.awaitPinAnswer("artifact", "row", null);
    indexed.flush();
    expect(lane.sessions[0].sentOfKind("pin")).toHaveLength(1);

    selectMode("t1", "state1", "epoch-2");
    expect(lane.sessions[0].closed).toBe(true);
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(indexed.store.getState().indexConfirmed).toBe(false);
    await expect(pin).resolves.toEqual({ state: "cancelled" });

    selectMode("t1", "state2Index1", "epoch-3");
    expect(lane.sessions).toHaveLength(2);
    expect(lane.sessions[1].closed).toBe(false);
  });

  it("replaces the lane when the same pair is selected again under another authority epoch", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    setTestArtifactIndexLane(modeSource(lane));
    openSurface("t1");
    await published("t1");
    selectMode("t1", "state2Index1", "epoch-1");

    selectMode("t1", "state2Index1", "epoch-2");

    expect(lane.sessions).toHaveLength(2);
    expect(lane.sessions[0].closed).toBe(true);
    expect(lane.sessions[1].closed).toBe(false);
  });

  it("opens no session or lane while the host is connecting and unlisted, then opens the lane once when it is listed and ready", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    const directory = { listed: false };
    const environment = defaultTestEpicSessionEnvironment();
    installTestEpicSessionEnvironment({
      ...environment,
      hostListed: () => directory.listed,
      openTransport: (hostId) => {
        if (!directory.listed) {
          throw new Error("The host directory does not list this host");
        }
        return environment.openTransport(hostId);
      },
    });
    setTestArtifactIndexLane(modeSource(lane));
    const computers = mountTestSelectionAuthority({
      hosts: [
        {
          hostId: "host-a",
          kind: "remote",
          teamOwned: false,
          route: "relay",
        },
      ],
      pool: "disabled",
    });

    openSurface("t1");

    expect(
      getEpicSessionController().readEntryStatusForTests(EPIC_ID)?.presentation,
    ).toMatchObject({ kind: "establishing", targetHostId: "host-a" });
    expect(snapshotOf("t1").handle).toBeNull();
    expect(lane.sessions).toHaveLength(0);

    directory.listed = true;
    act(() => {
      computers.connectComputer("host-a");
    });
    await published("t1");
    selectMode("t1", "state2Index1", "epoch-1");
    act(() => {
      computers.advance(1);
    });

    expect(lane.sessions).toHaveLength(1);
    expect(lane.sessions[0].closed).toBe(false);
  });

  it("shows the session only while the lane stands on the selected mode's epoch with its index confirmed", async () => {
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    setTestArtifactIndexLane(modeSource(lane));
    openSurface("t1");
    await published("t1");

    // A mode naming another epoch than the lane's: positive transport, no standing.
    selectMode("t1", "state2Index1", "epoch-9");
    expect(lane.sessions).toHaveLength(1);
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();

    selectMode("t1", "state2Index1", "epoch-1");
    expect(snapshotOf("t1").artifactIndexSession).not.toBeNull();

    const standing = snapshotOf("t1").artifactIndexSession;
    if (standing === null)
      throw new Error("expected a confirmed index session");

    selectMode("t1", null, "epoch-1");
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(snapshotOf("t1").artifactIndexDisplaySession).toBe(standing);
    expect(standing.store.getState().indexConfirmed).toBe(false);
    expect(lane.sessions).toHaveLength(2);
    expect(lane.sessions[1].closed).toBe(false);

    act(() => lane.setIndexConfirmed(false));
    selectMode("t1", "state2Index1", "epoch-1");
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(snapshotOf("t1").artifactIndexDisplaySession).toBe(standing);
    act(() => lane.setIndexConfirmed(true));
    expect(snapshotOf("t1").artifactIndexSession).toBe(standing);

    act(() => lane.changeAuthorityEpoch("epoch-2"));
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(snapshotOf("t1").artifactIndexDisplaySession).toBeNull();
  });
});

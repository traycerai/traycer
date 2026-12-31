/**
 * The artifact index seam through the session controller: a session opens an
 * index lane session only when its source serves the lane, one per live
 * handle, and closes it with the handle.
 */
import { act, cleanup, waitFor } from "@testing-library/react";
import { vi } from "vitest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeEpicIndexLane } from "@traycer-clients/shared/epic-lanes/__testing__/fake-epic-index-lane";
import { __syncEpicParkingOpenTabsForTests } from "@/lib/epics/epic-parking-open-tabs";
import { __resetEpicParkingForTests } from "@/lib/epics/epic-parking";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import { SESSION_ARTIFACT_INDEX_LANE } from "@/lib/registries/artifact-index-seam";
import type { ArtifactIndexLaneSource } from "@/lib/registries/artifact-index-seam";
import {
  closeTestEpicTab,
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  openTestEpicTab,
  setTestArtifactIndexLane,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import { resetFakeDurableStreamTransports } from "@/lib/host/test-support/fake-durable-stream-transport";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { servePagedTask } from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import {
  installPagedIndexLane,
  type PagedIndexLane,
} from "@/lib/host/test-support/index-lane-session-rig";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";

const EPIC_ID = "epic-index-seam";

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

let computers: SelectionAuthorityFixture | null = null;

let pagedLane: PagedIndexLane | null = null;

function pagedRig(serving: "onOpen" | "byHand"): {
  readonly lane: FakeEpicIndexLane;
  readonly paged: PagedIndexLane;
} {
  const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
  const paged = installPagedIndexLane(lane, serving);
  pagedLane = paged;
  return { lane, paged };
}

function laneRig(): FakeEpicIndexLane {
  return pagedRig("onOpen").lane;
}

async function indexed(tabId: string): Promise<void> {
  await waitFor(() =>
    expect(snapshotOf(tabId).artifactIndexSession).not.toBeNull(),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  __getOpenEpicRegistryForTests().disposeAll();
  __resetEpicParkingForTests();
  resetFakeDurableStreamTransports();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  computers = mountComputers();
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

describe("EpicSessionController: the artifact index session", () => {
  it("has none by default, and opens no lane", async () => {
    openSurface("t1");
    await published("t1");

    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
  });

  it("has none over the app's own source on a transport that has not negotiated the lane, and asks it for no stream client", async () => {
    const streamClientFor = vi.fn(SESSION_ARTIFACT_INDEX_LANE.streamClientFor);
    installTestEpicSessionEnvironment({
      ...defaultTestEpicSessionEnvironment(),
      artifactIndexLane: {
        serves: SESSION_ARTIFACT_INDEX_LANE.serves,
        streamClientFor,
      },
    });
    openSurface("t1");
    await published("t1");

    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(streamClientFor).not.toHaveBeenCalled();
  });

  it("opens one index session for a tab, and the lane gets one subscription for the epic", async () => {
    const lane = laneRig();
    openSurface("t1");
    await indexed("t1");

    expect(lane.sessions).toHaveLength(1);
    expect(lane.session.closed).toBe(false);
  });

  it("shares one index session between two tabs on an epic, and closes it with the last", async () => {
    const lane = laneRig();
    const detachFirst = openSurface("t1");
    const detachSecond = openSurface("t2");
    await indexed("t1");

    expect(snapshotOf("t2").artifactIndexSession).toBe(
      snapshotOf("t1").artifactIndexSession,
    );
    expect(lane.sessions).toHaveLength(1);

    detachFirst();
    closeTestEpicTab("t1");
    expect(lane.sessions[0].closed).toBe(false);
    detachSecond();
    closeTestEpicTab("t2");

    expect(lane.sessions[0].closed).toBe(true);
  });

  it("closes the old index session and opens one for the new handle when the session moves to another computer", async () => {
    const { lane, paged } = pagedRig("byHand");
    openSurface("t1");
    await waitFor(() => expect(paged.tasks).toHaveLength(1));
    act(() => servePagedTask(paged.tasks[0], lane.authorityEpoch));
    await indexed("t1");
    const first = snapshotOf("t1").artifactIndexSession;

    act(() => {
      expect(computers?.goCold("host-a").servingPeer).toEqual({
        kind: "computer",
        hostId: "host-b",
      });
    });
    await waitFor(() => expect(paged.tasks).toHaveLength(2));
    // The successor candidate is not the published handle yet.
    expect(lane.sessions).toHaveLength(1);
    expect(lane.sessions[0].closed).toBe(false);
    act(() => servePagedTask(paged.tasks[1], lane.authorityEpoch));
    await waitFor(() => expect(lane.sessions).toHaveLength(2));
    await waitFor(() =>
      expect(snapshotOf("t1").artifactIndexSession).not.toBe(first),
    );

    expect(lane.sessions[0].closed).toBe(true);
    expect(lane.sessions[1].closed).toBe(false);
    expect(snapshotOf("t1").artifactIndexSession).not.toBeNull();
  });

  it("closes the index session at sign-out", async () => {
    useAuthStore.setState({
      status: "signed-in",
      profile: { userId: "u", userName: "u", email: "u@example.com" },
      contextMetadata: { userId: "u", username: "u" },
    });
    const lane = laneRig();
    openSurface("t1");
    await indexed("t1");

    useAuthStore.setState({
      status: "signed-out",
      profile: null,
      contextMetadata: null,
    });

    // At once: the registry's own sweep must not be what closed it.
    expect(lane.sessions[0].closed).toBe(true);
  });

  it("keeps the display index while the serving peer withdraws index support", async () => {
    const lane = laneRig();
    let served: boolean | null = null;
    const listeners = new Set<() => void>();
    const notify = (): void => {
      for (const listener of [...listeners]) listener();
    };
    const source: ArtifactIndexLaneSource = {
      serves: (client) => {
        client.subscribeMethodSupport = (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        };
        return served;
      },
      streamClientFor: () => lane,
    };
    setTestArtifactIndexLane(source);
    openSurface("t1");
    await published("t1");
    await waitFor(() =>
      expect(
        snapshotOf("t1").handle?.store.getState().artifactRecordMode,
      ).not.toBeNull(),
    );
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(lane.sessions).toHaveLength(0);

    expect(listeners.size).toBe(1);
    served = true;
    notify();
    const session = snapshotOf("t1").artifactIndexSession;
    expect(session).not.toBeNull();
    expect(listeners.size).toBe(1);
    expect(lane.sessions).toHaveLength(1);
    served = false;
    notify();

    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(snapshotOf("t1").artifactIndexDisplaySession).toBe(session);
    expect(lane.sessions[0].closed).toBe(false);

    served = true;
    notify();
    expect(snapshotOf("t1").artifactIndexSession).toBe(session);
    expect(lane.sessions).toHaveLength(1);
  });

  it("publishes the index only while it is confirmed and on the task's epoch", async () => {
    const { lane, paged } = pagedRig("onOpen");
    openSurface("t1");
    await indexed("t1");
    const session = snapshotOf("t1").artifactIndexSession;

    act(() => lane.setIndexConfirmed(false));
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(snapshotOf("t1").artifactIndexDisplaySession).toBe(session);
    act(() => lane.setIndexConfirmed(true));
    expect(snapshotOf("t1").artifactIndexSession).toBe(session);

    act(() => lane.changeAuthorityEpoch("epoch-2"));
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
    expect(snapshotOf("t1").artifactIndexDisplaySession).toBeNull();
    act(() => paged.serveCurrentEpoch());
    await indexed("t1");
  });

  it("stops waiting on the transport when the tab is left while the lane is undecided", async () => {
    const listeners = new Set<() => void>();
    setTestArtifactIndexLane({
      serves: (client) => {
        client.subscribeMethodSupport = (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        };
        return null;
      },
      streamClientFor: () => {
        throw new Error("an undecided lane has no stream client");
      },
    });
    const detach = openSurface("t1");
    await published("t1");
    expect(listeners.size).toBe(1);

    detach();
    closeTestEpicTab("t1");

    expect(listeners.size).toBe(0);
  });

  it("opens no lane for a handle no consumer ever saw, a late answer included", async () => {
    const listeners = new Set<() => void>();
    const lane = new FakeEpicIndexLane({ autoConnect: true, mode: "sync" });
    let served: boolean | null = null;
    setTestArtifactIndexLane({
      serves: (client) => {
        client.subscribeMethodSupport = (listener) => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        };
        return served;
      },
      streamClientFor: () => lane,
    });
    // Its only surface attaches and detaches in one turn, the tab left open:
    // the session is built and retained warm, and never published.
    openSurface("t1")();
    await waitFor(() =>
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull(),
    );

    served = true;
    for (const listener of [...listeners]) listener();

    expect(lane.sessions).toHaveLength(0);
    expect(snapshotOf("t1").artifactIndexSession).toBeNull();
  });

  it("opens no lane for an unpublished handle even when the transport can already say", async () => {
    const lane = laneRig();

    openSurface("t1")();
    await waitFor(() =>
      expect(__getOpenEpicRegistryForTests().peek(EPIC_ID)).not.toBeNull(),
    );

    expect(lane.sessions).toHaveLength(0);
  });

  it("keeps the same index session over a gap in the environment while the registry retains the handle", async () => {
    const environment = defaultTestEpicSessionEnvironment();
    installTestEpicSessionEnvironment(environment);
    const lane = laneRig();
    openSurface("t1");
    await indexed("t1");
    const session = snapshotOf("t1").artifactIndexSession;

    getEpicSessionController().uninstallEnvironment(environment);
    installTestEpicSessionEnvironment(environment);

    expect(lane.sessions).toHaveLength(1);
    expect(lane.sessions[0].closed).toBe(false);
    expect(snapshotOf("t1").artifactIndexSession).toBe(session);
  });
});

describe("EpicSessionController.readArtifactIndexSession", () => {
  it("is null before the task is attached, the session for the published handle, and never the one of a handle it replaced", async () => {
    const { lane, paged } = pagedRig("byHand");
    const controller = getEpicSessionController();
    expect(controller.readArtifactIndexSession(EPIC_ID)).toBeNull();

    openSurface("t1");
    await waitFor(() => expect(paged.tasks).toHaveLength(1));
    act(() => servePagedTask(paged.tasks[0], lane.authorityEpoch));
    await published("t1");
    await waitFor(() =>
      expect(controller.readArtifactIndexSession(EPIC_ID)).not.toBeNull(),
    );
    const first = controller.readArtifactIndexSession(EPIC_ID);
    expect(first).toBe(snapshotOf("t1").artifactIndexSession);

    act(() => {
      computers?.goCold("host-a");
    });
    await waitFor(() => expect(paged.tasks).toHaveLength(2));
    act(() => servePagedTask(paged.tasks[1], lane.authorityEpoch));
    await waitFor(() => expect(lane.sessions).toHaveLength(2));
    await waitFor(() =>
      expect(controller.readArtifactIndexSession(EPIC_ID)).not.toBe(first),
    );
    expect(controller.readArtifactIndexSession(EPIC_ID)).toBe(
      snapshotOf("t1").artifactIndexSession,
    );
  });

  it("is null for a task whose session does not read through the lane", async () => {
    openSurface("t1");
    await published("t1");

    expect(
      getEpicSessionController().readArtifactIndexSession(EPIC_ID),
    ).toBeNull();
  });
});

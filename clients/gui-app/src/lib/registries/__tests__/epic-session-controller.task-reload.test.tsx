/**
 * A sign-out, another account and another host end a session, and with it a
 * task it was keeping on screen while loading again: none of them reads the
 * records that session kept.
 */
import { cleanup, waitFor, act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getEpicSessionController,
  type EpicSessionController,
} from "@/lib/registries/epic-session-controller";
import { disposeAllOpenEpicSessions } from "@/lib/registries/epic-session-registry";
import {
  defaultTestEpicSessionEnvironment,
  installTestEpicSessionEnvironment,
  installTestLaneEpicSessions,
  openTestEpicTab,
} from "@/lib/registries/test-support/epic-session-controller-test-support";
import {
  __setEpicRuntimeWorkerFactoryForTests,
  getEpicRuntimeWorkerFactoryOverride,
} from "@/lib/registries/epic-runtime-worker-factory-slot";
import {
  mountTestSelectionAuthority,
  type SelectionAuthorityFixture,
} from "@/lib/host/test-support/selection-authority-fixture";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { showsTask } from "@/stores/epics/open-epic/task-reload";
import {
  laneStatusSnapshot,
  laneTask,
  LIVE_TASK,
  type LaneSessionDriver,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";
import { reloadSpec } from "@/stores/epics/open-epic/test-support/task-reload-rig";
import type { RuntimeWorkerLike } from "@/stores/epics/open-epic/runtime/worker/spawn-epic-runtime-worker";

const EPIC_ID = "epic-session-task-reload";
const TAB_ID = "tab-session-task-reload";

let sessions: LaneSessionDriver[] = [];
let previousWorkerFactory: (() => RuntimeWorkerLike) | null = null;

function signIn(userId: string): void {
  useAuthStore.setState({
    status: "signed-in",
    profile: { userId, userName: userId, email: userId },
    contextMetadata: { userId, username: userId },
  });
}

function signOut(): void {
  useAuthStore.setState({
    status: "signed-out",
    profile: null,
    contextMetadata: null,
  });
}

/** What the tab draws: nothing, or the rows of the session it was handed. */
function tabShows(controller: EpicSessionController): readonly string[] {
  const { handle } = controller.readTabSnapshot(EPIC_ID, TAB_ID);
  if (handle === null) return [];
  const state = handle.store.getState();
  return showsTask(state) ? state.artifacts.allIds : [];
}

async function lanesAt(index: number): Promise<LaneSessionDriver> {
  await waitFor(() => {
    expect(sessions.length).toBeGreaterThan(index);
  });
  const lanes = sessions.at(index);
  if (lanes === undefined) throw new Error("no lanes opened");
  return lanes;
}

async function serve(lanes: LaneSessionDriver, rowId: string): Promise<void> {
  await act(() => {
    lanes.serve(laneTask({ artifactRecords: [reloadSpec(rowId, rowId)] }));
    return Promise.resolve();
  });
}

/** A tab on host-a whose task is on screen and loading again. */
async function openReloadingTab(): Promise<EpicSessionController> {
  const controller = getEpicSessionController();
  openTestEpicTab(TAB_ID, EPIC_ID, "Reloading task");
  act(() => {
    controller.attachSurface(EPIC_ID, TAB_ID);
  });
  const lanes = await lanesAt(0);
  await serve(lanes, "old-row");
  await waitFor(() => {
    expect(tabShows(controller)).toEqual(["old-row"]);
  });
  await act(() => {
    lanes.statusCallbacks().onSnapshot(
      laneStatusSnapshot({
        authorityEpoch: "epoch-2",
        permissionRole: "editor",
        deletion: LIVE_TASK,
        chatMigrationGeneration: null,
      }),
      true,
    );
    return Promise.resolve();
  });
  await waitFor(() => {
    const state = controller
      .readTabSnapshot(EPIC_ID, TAB_ID)
      .handle?.store.getState();
    expect(state?.snapshotLoaded).toBe(false);
  });
  expect(tabShows(controller)).toEqual(["old-row"]);
  return controller;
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

let computers: SelectionAuthorityFixture;

beforeEach(() => {
  sessions = [];
  previousWorkerFactory = getEpicRuntimeWorkerFactoryOverride();
  signIn("alice@example.com");
  computers = mountComputers();
  installTestEpicSessionEnvironment(defaultTestEpicSessionEnvironment());
  installTestLaneEpicSessions(sessions);
});

afterEach(() => {
  cleanup();
  disposeAllOpenEpicSessions();
  signOut();
  useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  __setEpicRuntimeWorkerFactoryForTests(previousWorkerFactory);
});

describe("a task kept on screen when its session ends", () => {
  it("is gone after a sign-out", async () => {
    const controller = await openReloadingTab();

    act(() => {
      disposeAllOpenEpicSessions();
      signOut();
    });

    expect(tabShows(controller)).toEqual([]);
  });

  it("is not shown to another account", async () => {
    const controller = await openReloadingTab();

    // As the app's auth bridge does when the signed-in account changes.
    act(() => {
      disposeAllOpenEpicSessions();
      signIn("bob@example.com");
    });

    expect(tabShows(controller)).toEqual([]);
    const lanes = await lanesAt(1);
    await serve(lanes, "bob-row");
    await waitFor(() => {
      expect(tabShows(controller)).toEqual(["bob-row"]);
    });
  });

  it("gives way to another host's task", async () => {
    const controller = await openReloadingTab();

    act(() => {
      expect(computers.goCold("host-a").servingPeer).toEqual({
        kind: "computer",
        hostId: "host-b",
      });
    });
    const lanes = await lanesAt(1);
    await serve(lanes, "host-b-row");

    await waitFor(() => {
      expect(tabShows(controller)).toEqual(["host-b-row"]);
    });
  });
});

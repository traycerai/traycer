/**
 * A sidebar drag that began on a task read through its projection, with the
 * app's task-selected state mode on: the drag holds only while the handle it
 * began on still draws the whole list of the authority it began on, and a task
 * whose projection holds no artifact rows takes no drag at all.
 */
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import type { EpicArtifactPair } from "@traycer/protocol/host/epic/artifact-pair";
import {
  bindSidebarDrag,
  sidebarDragBinding,
  sidebarDragHolds,
  watchSidebarDrag,
} from "@/components/epic-canvas/dnd/sidebar-index-drag";
import type {
  OpenEpicState,
  OpenEpicStoreHandle,
} from "@/stores/epics/open-epic/store";
import {
  openStoreForTest,
  type OpenedStoreForTest,
} from "@/stores/epics/open-epic/test-support/open-store-for-test";
import { absentLaneUnaries } from "@/stores/epics/open-epic/test-support/absent-lane-unaries";
import {
  createLaneSessionDriver,
  laneArtifactRecord,
  laneStateSnapshot,
  laneStatusSnapshot,
  laneTask,
  LIVE_TASK,
  silentLaneFactories,
} from "@/stores/epics/open-epic/test-support/lane-session-fixture";

vi.mock("@traycer-clients/shared/host-transport/served-stream-majors", () => ({
  CLIENT_SERVED_STREAM_MAJORS: {},
  TASK_STATE_SELECTION_SUPPORTED: true,
}));

type TaskState = Pick<OpenEpicState, "installedArm" | "artifactRecordMode">;

const opened: OpenedStoreForTest[] = [];

/** A real handle whose worker published `initial`; `publish` moves it. */
function openTask(initial: TaskState) {
  const handle = openStoreForTest({
    epicId: DRAG.epicId,
    userId: null,
    writeCommand: null,
    factories: silentLaneFactories(),
  });
  opened.push(handle);
  handle.store.setState({ ...initial, snapshotLoaded: true });
  return {
    handle,
    publish: (next: TaskState) => handle.store.setState(next),
  };
}

const served = vi.hoisted(() => ({
  handle: null as OpenEpicStoreHandle | null,
  listeners: new Set<() => void>(),
}));
vi.mock("@/lib/registries/epic-session-controller", () => ({
  getEpicSessionController: () => ({
    readTabSnapshot: () => ({
      handle: served.handle,
      artifactIndexSession: null,
    }),
    subscribe: (listener: () => void) => {
      served.listeners.add(listener);
      return () => {
        served.listeners.delete(listener);
      };
    },
  }),
}));
vi.mock("@/lib/registries/epic-session-registry", () => ({
  getOpenEpicRegistry: () => ({
    nextByteEvictionGraceDeadlineMs: () => null,
    peek: () => served.handle,
    subscribe: (listener: () => void) => {
      served.listeners.add(listener);
      return () => {
        served.listeners.delete(listener);
      };
    },
  }),
}));

const DRAG = {
  epicId: "epic-1",
  viewTabId: "tab-1",
  nodeId: "node-1",
} as const;

function modeOf(pair: EpicArtifactPair): TaskState["artifactRecordMode"] {
  return { pair, authorityEpoch: "epoch-1", replicaGeneration: 1, cycle: 1 };
}

describe("a sidebar drag begun on a projection with the task-selected state mode on", () => {
  beforeEach(() => {
    served.handle = null;
  });
  afterEach(() => {
    served.listeners.clear();
    for (const handle of opened.splice(0)) handle.dispose();
  });

  it("holds while the whole list stands, and is withdrawn when the task selects the index", () => {
    const task = openTask({
      installedArm: "lanes",
      artifactRecordMode: modeOf("state1"),
    });
    served.handle = task.handle;
    const drag = { ...DRAG };
    bindSidebarDrag(drag);
    const onChange = vi.fn<(holds: boolean) => void>();
    const stop = watchSidebarDrag(drag, onChange);
    expect(sidebarDragHolds(drag)).toBe(true);

    task.publish({
      installedArm: "lanes",
      artifactRecordMode: modeOf("state2Index1"),
    });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(false);
    expect(sidebarDragHolds(drag)).toBe(false);
    stop();
  });

  it("keeps a whole-list drag, and takes a new one, while the task's records are held and once they return", () => {
    const { handle } = openTask({
      installedArm: "lanes",
      artifactRecordMode: modeOf("state1"),
    });
    handle.store.setState({ artifactRecordDisplayMode: modeOf("state1") });
    served.handle = handle;
    const drag = { ...DRAG };
    bindSidebarDrag(drag);
    const onChange = vi.fn<(holds: boolean) => void>();
    const stop = watchSidebarDrag(drag, onChange);

    handle.store.setState({ artifactRecordMode: null });
    expect(sidebarDragHolds(drag)).toBe(true);
    const begunWhileHeld = { ...DRAG };
    bindSidebarDrag(begunWhileHeld);
    expect(sidebarDragHolds(begunWhileHeld)).toBe(true);

    const returned = {
      pair: "state1",
      authorityEpoch: "epoch-1",
      replicaGeneration: 1,
      cycle: 2,
    } as const;
    handle.store.setState({
      artifactRecordMode: returned,
      artifactRecordDisplayMode: returned,
    });
    expect(sidebarDragHolds(drag)).toBe(true);
    expect(sidebarDragHolds(begunWhileHeld)).toBe(true);
    expect(onChange).not.toHaveBeenCalled();
    stop();
  });

  it("is withdrawn when the registry now serves another handle", () => {
    const task = openTask({
      installedArm: "lanes",
      artifactRecordMode: modeOf("state1"),
    });
    served.handle = task.handle;
    const drag = { ...DRAG };
    bindSidebarDrag(drag);
    expect(sidebarDragHolds(drag)).toBe(true);

    served.handle = openTask({
      installedArm: "lanes",
      artifactRecordMode: modeOf("state1"),
    }).handle;

    expect(sidebarDragHolds(drag)).toBe(false);
  });

  it("refuses a task whose projection holds no artifact rows", () => {
    served.handle = openTask({
      installedArm: "lanes",
      artifactRecordMode: modeOf("state2Index1"),
    }).handle;
    expect(sidebarDragBinding({ ...DRAG }).kind).toBe("refused");

    served.handle = openTask({
      installedArm: "lanes",
      artifactRecordMode: null,
    }).handle;
    expect(sidebarDragBinding({ ...DRAG }).kind).toBe("refused");
  });
});

const ROW = laneArtifactRecord({
  kind: "spec",
  id: DRAG.nodeId,
  title: "Spec",
  parentId: null,
  revision: 1,
});

/** A whole-list task served over its lanes, with a watched drag begun on it. */
async function dragOnServedTask() {
  const lanes = createLaneSessionDriver({
    unaries: absentLaneUnaries(),
    onLanesOpened: null,
  });
  const handle = openStoreForTest({
    epicId: DRAG.epicId,
    userId: null,
    writeCommand: null,
    factories: lanes.factories,
  });
  opened.push(handle);
  await handle.flush();
  lanes.serve(laneTask({ artifactRecords: [ROW] }));
  await handle.flush();
  served.handle = handle;
  const drag = { ...DRAG };
  bindSidebarDrag(drag);
  const onChange = vi.fn<(holds: boolean) => void>();
  onTestFinished(watchSidebarDrag(drag, onChange));
  expect(sidebarDragHolds(drag)).toBe(true);
  return {
    handle,
    drag,
    onChange,
    serve: async (authorityEpoch: string) => {
      lanes.serve(laneTask({ authorityEpoch, artifactRecords: [ROW] }));
      await handle.flush();
    },
    dropStatus: async () => {
      lanes
        .statusCallbacks()
        .onConnectionStatus("reconnecting", null, null, "held");
      await handle.flush();
    },
    nameEpoch: async (authorityEpoch: string) => {
      lanes.statusCallbacks().onSnapshot(
        {
          ...laneStatusSnapshot({
            authorityEpoch,
            permissionRole: "editor",
            deletion: LIVE_TASK,
            chatMigrationGeneration: null,
          }),
          artifactPair: "state1",
        },
        true,
      );
      await handle.flush();
    },
    sendList: async (
      authorityEpoch: string,
      basis: "authorityEpochChanged" | "resumeTooOld",
    ) => {
      lanes.stateCallbacks().onSnapshot(
        laneStateSnapshot({
          authorityEpoch,
          basis,
          position: 1,
          title: "Lane task",
          artifactRecords: [ROW],
          deletedArtifacts: [],
          commentThreads: [],
        }),
      );
      await handle.flush();
    },
  };
}

describe("a sidebar drag on a whole list whose handle stays in place", () => {
  beforeEach(() => {
    served.handle = null;
  });
  afterEach(() => {
    served.listeners.clear();
    for (const handle of opened.splice(0)) handle.dispose();
  });

  it("is refused from the moment the task moves to another authority, with the old rows still drawn, and stays refused", async () => {
    const task = await dragOnServedTask();

    await task.nameEpoch("epoch-2");
    const between = task.handle.store.getState();
    expect(between.artifacts.allIds).toEqual([DRAG.nodeId]);
    expect(between.artifactRecordDisplayMode?.authorityEpoch).toBe("epoch-1");
    expect(sidebarDragHolds(task.drag)).toBe(false);
    expect(sidebarDragBinding({ ...DRAG }).kind).toBe("refused");

    await task.sendList("epoch-2", "authorityEpochChanged");
    expect(task.handle.store.getState().snapshotLoaded).toBe(true);
    expect(sidebarDragHolds(task.drag)).toBe(false);
    expect(task.onChange.mock.calls).toEqual([[false]]);
  });

  it("is refused when the new authority's list arrives before the task names that authority", async () => {
    const task = await dragOnServedTask();

    await task.sendList("epoch-2", "authorityEpochChanged");
    await task.nameEpoch("epoch-2");

    expect(sidebarDragHolds(task.drag)).toBe(false);
  });

  it("is refused at release by the new authority's list, with nothing watching", async () => {
    const task = await dragOnServedTask();
    const unwatched = { ...DRAG };
    bindSidebarDrag(unwatched);

    await task.serve("epoch-2");

    expect(
      task.handle.store.getState().artifactRecordDisplayMode?.authorityEpoch,
    ).toBe("epoch-2");
    expect(sidebarDragHolds(unwatched)).toBe(false);
    expect(sidebarDragBinding({ ...DRAG }).kind).toBe("projection");
  });

  it("is refused once Traycer cloud's task waits to be replaced by another handle, with its rows still drawn", async () => {
    const task = await dragOnServedTask();

    task.handle.projection.apply(
      { artifactRecordMode: null, poolTaskStatus: "replace" },
      1,
    );

    expect(task.handle.store.getState().artifacts.allIds).toEqual([
      DRAG.nodeId,
    ]);
    expect(sidebarDragHolds(task.drag)).toBe(false);
    expect(task.onChange.mock.calls).toEqual([[false]]);
  });

  it("stands across a status hold and a records reseed under its own authority", async () => {
    const task = await dragOnServedTask();

    await task.dropStatus();
    expect(task.handle.store.getState().artifactRecordMode).toBeNull();
    expect(sidebarDragHolds(task.drag)).toBe(true);
    await task.serve("epoch-1");
    expect(sidebarDragHolds(task.drag)).toBe(true);
    await task.sendList("epoch-1", "resumeTooOld");

    expect(sidebarDragHolds(task.drag)).toBe(true);
    expect(task.onChange).not.toHaveBeenCalled();
  });
});

/**
 * A sidebar drag that began on a task read through its projection, with the
 * app's task-selected state mode on: the drag holds only while the handle it
 * began on still draws its whole list, and a task whose projection holds no
 * artifact rows takes no drag at all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { silentLaneFactories } from "@/stores/epics/open-epic/test-support/lane-session-fixture";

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
  handle.store.setState(initial);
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

/**
 * A sidebar drag that began on a task read through its projection, with the
 * app's task-selected state mode on: the drag holds only while the handle's
 * worker-published mode is the one it began under, and a task whose projection
 * holds no artifact rows takes no drag at all.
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
    factories: {
      streamClientFactory: () => ({
        applyUpdate: () => undefined,
        awareness: () => undefined,
        applyArtifactRoomUpdate: () => undefined,
        artifactRoomAwareness: () => undefined,
        retryMigration: () => undefined,
        close: () => undefined,
      }),
      laneSelection: null,
    },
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

  it("holds while the mode it began under stands, and is withdrawn when the task is re-selected", () => {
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

  it("refuses a task whose projection holds no artifact rows, and takes the legacy arm's", () => {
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

    served.handle = openTask({
      installedArm: "legacy",
      artifactRecordMode: null,
    }).handle;
    expect(sidebarDragBinding({ ...DRAG }).kind).toBe("projection");
  });
});

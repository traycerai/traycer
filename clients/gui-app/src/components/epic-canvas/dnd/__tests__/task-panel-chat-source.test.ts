import { afterEach, describe, expect, it } from "vitest";
import type { Active, ClientRect, DroppableContainer } from "@dnd-kit/core";
import {
  COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  EPIC_CANVAS_DND_SOURCE_TYPES,
  SIDEBAR_NODE_DND_TYPE,
  TASK_PANEL_CHAT_DND_TYPE,
  readEpicCanvasDragSourceData,
  type EpicCanvasSidebarNodeDragData,
  type EpicCanvasTaskPanelChatDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  canDropOnHeaderStrip,
  sourceToTileRef,
} from "@/components/epic-canvas/dnd/root-dnd-commits";
import {
  clearKeptTaskPanelChatDragSource,
  epicRootCollisionDetection,
  keepTaskPanelChatDragSource,
  keptTaskPanelChatDragSource,
  readActiveDragSource,
} from "@/components/epic-canvas/dnd/root-dnd-collision";

const SOURCE: EpicCanvasTaskPanelChatDragData = {
  kind: TASK_PANEL_CHAT_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "view-1",
  chatId: "bot-1",
  ownerUserId: "user-1",
  hostId: "host-1",
  occurrenceId: "row-1",
  rowKind: "bot",
  label: "Builder",
};

afterEach(() => {
  clearKeptTaskPanelChatDragSource();
});

describe("the task-panel chat drag source", () => {
  it("is decoded by the root decoder, with or without an owner", () => {
    expect(readEpicCanvasDragSourceData(SOURCE)).toEqual(SOURCE);
    const ownerless = { ...SOURCE, ownerUserId: null, rowKind: "thread" };
    expect(readEpicCanvasDragSourceData(ownerless)).toEqual(ownerless);
  });

  it.each([
    ["an empty chat id", { chatId: "" }],
    ["an empty owner", { ownerUserId: "" }],
    ["a missing host", { hostId: undefined }],
    ["no occurrence", { occurrenceId: "" }],
    ["an unknown row kind", { rowKind: "agent" }],
    ["no label", { label: undefined }],
    ["no view tab", { viewTabId: "" }],
  ])("is refused with %s", (_case, change) => {
    expect(readEpicCanvasDragSourceData({ ...SOURCE, ...change })).toBeNull();
  });

  it("opens nothing: no tile, no header strip, not a canvas source", () => {
    expect(EPIC_CANVAS_DND_SOURCE_TYPES).not.toContain(
      TASK_PANEL_CHAT_DND_TYPE,
    );
    expect(sourceToTileRef(SOURCE)).toBeNull();
    expect(canDropOnHeaderStrip(SOURCE)).toBe(false);
  });
});

function makeRect(): ClientRect {
  return { width: 100, height: 100, top: 0, left: 0, right: 100, bottom: 100 };
}

function active(id: string, data: Record<string, unknown>): Active {
  return {
    id,
    data: { current: data },
    rect: { current: { initial: null, translated: null } },
  };
}

function droppable(
  id: string,
  data: Record<string, unknown>,
): DroppableContainer {
  return {
    id,
    key: id,
    data: { current: data },
    disabled: false,
    node: { current: null },
    rect: { current: makeRect() },
  };
}

function collide(
  activeDrag: Active,
  containers: ReadonlyArray<DroppableContainer>,
): ReadonlyArray<string | number> {
  return epicRootCollisionDetection({
    active: activeDrag,
    collisionRect: {
      width: 20,
      height: 20,
      top: 40,
      left: 40,
      right: 60,
      bottom: 60,
    },
    droppableRects: new Map(
      containers.map((container) => [container.id, makeRect()]),
    ),
    droppableContainers: [...containers],
    pointerCoordinates: { x: 50, y: 50 },
  }).map((collision) => collision.id);
}

const COMPOSER = droppable("composer", {
  kind: COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  viewTabId: "view-1",
  accepts: () => true,
  swallows: () => false,
  attach: () => undefined,
});

const CANVAS_AND_SIDEBAR_TARGETS = [
  droppable("header-slot", { kind: "header-tab-slot" }),
  droppable("tab", { kind: "artifact-tab" }),
  droppable("strip-end", { kind: "artifact-tab-strip-end" }),
  droppable("body", { kind: "artifact-tab-group-body" }),
  droppable("row", { kind: "sidebar-reparent-row" }),
  droppable("panel", { kind: "sidebar-reparent-panel" }),
  droppable("rail", { kind: "left-panel-rail-item" }),
];

describe("where a task-panel chat drag can land", () => {
  it("hits a message box and nothing else", () => {
    expect(
      collide(active("drag", { ...SOURCE }), [
        ...CANVAS_AND_SIDEBAR_TARGETS,
        COMPOSER,
      ]),
    ).toEqual(["composer"]);
    expect(
      collide(active("drag", { ...SOURCE }), CANVAS_AND_SIDEBAR_TARGETS),
    ).toEqual([]);
  });

  it("hits a message box through the kept payload once its row is gone", () => {
    keepTaskPanelChatDragSource("drag", SOURCE);
    expect(collide(active("drag", {}), [COMPOSER])).toEqual(["composer"]);
  });
});

const TREE_ROW: EpicCanvasSidebarNodeDragData = {
  kind: SIDEBAR_NODE_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "view-1",
  hostId: "host-1",
  nodeId: "chat-1",
  mentionOnly: false,
};

describe("where a chat-tree row drag can land", () => {
  it("offers a movable row the canvas's targets as well as the message box", () => {
    const hit = collide(active("drag", { ...TREE_ROW }), [
      ...CANVAS_AND_SIDEBAR_TARGETS,
      COMPOSER,
    ]);
    expect(hit).toContain("header-slot");
    expect(hit).toContain("composer");
  });

  it("offers a mention-only row the message box and nothing else", () => {
    expect(
      collide(active("drag", { ...TREE_ROW, mentionOnly: true }), [
        ...CANVAS_AND_SIDEBAR_TARGETS,
        COMPOSER,
      ]),
    ).toEqual(["composer"]);
    expect(
      collide(
        active("drag", { ...TREE_ROW, mentionOnly: true }),
        CANVAS_AND_SIDEBAR_TARGETS,
      ),
    ).toEqual([]);
  });
});

describe("the kept payload", () => {
  it("decides for its active id over the row's data, gone or changed, and for no other id", () => {
    expect(readActiveDragSource(active("drag", {}))).toBeNull();
    keepTaskPanelChatDragSource("drag", SOURCE);
    expect(readActiveDragSource(active("drag", {}))).toEqual(SOURCE);
    const moved = { ...SOURCE, hostId: "host-2", ownerUserId: "user-2" };
    expect(readActiveDragSource(active("drag", { ...moved }))).toEqual(SOURCE);
    expect(readActiveDragSource(active("other-drag", {}))).toBeNull();
    expect(readActiveDragSource(active("other-drag", { ...moved }))).toEqual(
      moved,
    );
    clearKeptTaskPanelChatDragSource();
    expect(keptTaskPanelChatDragSource()).toBeNull();
    expect(readActiveDragSource(active("drag", {}))).toBeNull();
  });
});

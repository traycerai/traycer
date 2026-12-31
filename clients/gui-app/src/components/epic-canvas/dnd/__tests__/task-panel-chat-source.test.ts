import { afterEach, describe, expect, it } from "vitest";
import type { Active, ClientRect, DroppableContainer } from "@dnd-kit/core";
import {
  COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  SIDEBAR_NODE_DND_TYPE,
  readEpicCanvasDragSourceData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  clearKeptSidebarNodeDragSource,
  epicRootCollisionDetection,
  keepSidebarNodeDragSource,
  readActiveDragSource,
} from "@/components/epic-canvas/dnd/root-dnd-collision";

const MENTION_ONLY_ROW: EpicCanvasSidebarNodeDragData = {
  kind: SIDEBAR_NODE_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "view-1",
  hostId: "host-1",
  nodeId: "bot-1",
  ownerUserId: "user-1",
  chatRow: true,
  rowKind: "bot",
  title: null,
  mentionOnly: true,
};

const MOVABLE_ROW: EpicCanvasSidebarNodeDragData = {
  ...MENTION_ONLY_ROW,
  ownerUserId: null,
  chatRow: false,
  rowKind: null,
  title: null,
  mentionOnly: false,
};

afterEach(() => {
  clearKeptSidebarNodeDragSource();
});

describe("a mention-only sidebar node drag source", () => {
  it("is decoded by the root decoder with mentionOnly: true", () => {
    expect(readEpicCanvasDragSourceData(MENTION_ONLY_ROW)).toEqual(
      MENTION_ONLY_ROW,
    );
    expect(readEpicCanvasDragSourceData(MOVABLE_ROW)).toEqual(MOVABLE_ROW);
  });

  it.each([
    ["an empty node id", { nodeId: "" }],
    ["a missing host", { hostId: undefined }],
    ["no epic id", { epicId: "" }],
    ["no view tab", { viewTabId: "" }],
  ])("is refused with %s", (_case, change) => {
    expect(
      readEpicCanvasDragSourceData({ ...MENTION_ONLY_ROW, ...change }),
    ).toBeNull();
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

describe("where a sidebar node row drag can land", () => {
  it("offers a movable row the canvas's targets as well as the message box", () => {
    const hit = collide(active("drag", { ...MOVABLE_ROW }), [
      ...CANVAS_AND_SIDEBAR_TARGETS,
      COMPOSER,
    ]);
    expect(hit).toContain("header-slot");
    expect(hit).toContain("composer");
  });

  it("offers a mention-only row only composer targets", () => {
    expect(
      collide(active("drag", { ...MENTION_ONLY_ROW }), [
        ...CANVAS_AND_SIDEBAR_TARGETS,
        COMPOSER,
      ]),
    ).toEqual(["composer"]);
    expect(
      collide(
        active("drag", { ...MENTION_ONLY_ROW }),
        CANVAS_AND_SIDEBAR_TARGETS,
      ),
    ).toEqual([]);
  });

  it("hits a message box through the kept payload once its row is gone", () => {
    keepSidebarNodeDragSource("drag", MENTION_ONLY_ROW);
    expect(
      collide(active("drag", {}), [...CANVAS_AND_SIDEBAR_TARGETS, COMPOSER]),
    ).toEqual(["composer"]);
  });
});

describe("the kept mention-only payload", () => {
  it("is returned for its active id over empty or changed data, for no other id, and cleared", () => {
    expect(readActiveDragSource(active("drag", {}))).toBeNull();
    keepSidebarNodeDragSource("drag", MENTION_ONLY_ROW);
    expect(readActiveDragSource(active("drag", {}))).toEqual(MENTION_ONLY_ROW);
    const moved: EpicCanvasSidebarNodeDragData = {
      ...MENTION_ONLY_ROW,
      hostId: "host-2",
      nodeId: "bot-2",
    };
    expect(readActiveDragSource(active("drag", { ...moved }))).toEqual(
      MENTION_ONLY_ROW,
    );
    expect(readActiveDragSource(active("other-drag", {}))).toBeNull();
    expect(readActiveDragSource(active("other-drag", { ...moved }))).toEqual(
      moved,
    );
    clearKeptSidebarNodeDragSource();
    expect(readActiveDragSource(active("drag", {}))).toBeNull();
  });
});

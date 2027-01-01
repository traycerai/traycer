import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Active, ClientRect, DroppableContainer } from "@dnd-kit/core";
import {
  COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  SIDEBAR_NODE_DND_TYPE,
  TASK_BOT_ORDER_DROP_TARGET_TYPE,
  readEpicCanvasDragSourceData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  epicRootCollisionDetection,
  clearKeptSidebarNodeDragSource,
} from "@/components/epic-canvas/dnd/root-dnd-collision";
import {
  useEpicDndCanvasDragActive,
  useEpicDndStore,
} from "@/components/epic-canvas/dnd/dnd-store";

const OPEN_CHAT_ROW: EpicCanvasSidebarNodeDragData = {
  kind: SIDEBAR_NODE_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "view-1",
  hostId: "host-1",
  nodeId: "bot-1",
  ownerUserId: "user-1",
  chatRow: true,
  rowKind: "bot",
  title: null,
  mentionOnly: false,
};

const MENTION_ONLY_ROW: EpicCanvasSidebarNodeDragData = {
  ...OPEN_CHAT_ROW,
  mentionOnly: true,
};

afterEach(() => {
  clearKeptSidebarNodeDragSource();
  act(() => {
    useEpicDndStore.getState().dragEnded();
  });
});

function makeRect(): ClientRect {
  return { width: 100, height: 100, top: 0, left: 0, right: 100, bottom: 100 };
}

function taskOrderHit(
  source: EpicCanvasSidebarNodeDragData,
  accepts: boolean,
  viewport: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } | null,
): boolean {
  const active: Active = {
    id: "drag",
    data: { current: source },
    rect: { current: { initial: null, translated: null } },
  };
  const target: DroppableContainer = {
    id: TASK_BOT_ORDER_DROP_TARGET_TYPE,
    key: TASK_BOT_ORDER_DROP_TARGET_TYPE,
    data: {
      current: {
        kind: TASK_BOT_ORDER_DROP_TARGET_TYPE,
        viewTabId: "view-1",
        listId: "list-1",
        epicId: "epic-1",
        accepts: () => accepts,
        viewport: () => viewport,
        follow: () => undefined,
        preview: () => null,
        drop: () => undefined,
        leave: () => undefined,
      },
    },
    disabled: false,
    node: { current: null },
    rect: { current: makeRect() },
  };
  return epicRootCollisionDetection({
    active,
    collisionRect: makeRect(),
    droppableRects: new Map([[target.id, makeRect()]]),
    droppableContainers: [target],
    pointerCoordinates: { x: 50, y: 50 },
  }).some((collision) => collision.id === TASK_BOT_ORDER_DROP_TARGET_TYPE);
}

function hit(
  source: EpicCanvasSidebarNodeDragData,
  targetKind: string,
): boolean {
  const active: Active = {
    id: "drag",
    data: { current: { ...source } },
    rect: { current: { initial: null, translated: null } },
  };
  const target: DroppableContainer = {
    id: targetKind,
    key: targetKind,
    data: {
      current:
        targetKind === COMPOSER_ATTACHMENT_DROP_TARGET_TYPE
          ? {
              kind: targetKind,
              viewTabId: "view-1",
              accepts: () => true,
              swallows: () => false,
              attach: () => undefined,
            }
          : { kind: targetKind },
    },
    disabled: false,
    node: { current: null },
    rect: { current: makeRect() },
  };
  return epicRootCollisionDetection({
    active,
    collisionRect: makeRect(),
    droppableRects: new Map([[target.id, makeRect()]]),
    droppableContainers: [target],
    pointerCoordinates: { x: 50, y: 50 },
  }).some((collision) => collision.id === targetKind);
}

describe("openable task chat row collision targets", () => {
  it("routes openable chat rows to every canvas target and composer, never reparent", () => {
    for (const targetKind of [
      "header-tab-slot",
      "artifact-tab",
      "artifact-tab-strip-end",
      "artifact-tab-group-body",
      COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
    ]) {
      expect(hit(OPEN_CHAT_ROW, targetKind)).toBe(true);
    }
    expect(hit(OPEN_CHAT_ROW, "sidebar-reparent-row")).toBe(false);
    expect(hit(OPEN_CHAT_ROW, "sidebar-reparent-panel")).toBe(false);
  });

  it("keeps mention-only rows on the composer and decodes chatRow strictly", () => {
    expect(hit(MENTION_ONLY_ROW, COMPOSER_ATTACHMENT_DROP_TARGET_TYPE)).toBe(
      true,
    );
    for (const targetKind of [
      "header-tab-slot",
      "artifact-tab",
      "artifact-tab-strip-end",
      "artifact-tab-group-body",
      "sidebar-reparent-row",
      "sidebar-reparent-panel",
    ]) {
      expect(hit(MENTION_ONLY_ROW, targetKind)).toBe(false);
    }

    const { result } = renderHook(() => useEpicDndCanvasDragActive());
    act(() => {
      useEpicDndStore.setState({ activeSource: OPEN_CHAT_ROW });
    });
    expect(result.current).toBe(true);
    act(() => {
      useEpicDndStore.setState({ activeSource: MENTION_ONLY_ROW });
    });
    expect(result.current).toBe(false);

    expect(readEpicCanvasDragSourceData(OPEN_CHAT_ROW)).toMatchObject({
      chatRow: true,
      rowKind: "bot",
      title: null,
    });
    const { chatRow: _chatRow, ...withoutChatRow } = OPEN_CHAT_ROW;
    expect(readEpicCanvasDragSourceData(withoutChatRow)).toMatchObject({
      chatRow: false,
      rowKind: "bot",
      title: null,
    });
    expect(
      readEpicCanvasDragSourceData({ ...OPEN_CHAT_ROW, chatRow: "true" }),
    ).toMatchObject({ chatRow: false });
  });

  it("routes a teammate bot only to an accepting, in-view bot-order list", () => {
    const teammate: EpicCanvasSidebarNodeDragData = {
      ...OPEN_CHAT_ROW,
      rowKind: "teammate-bot",
      title: "Published teammate bot",
    };
    const inView = { left: 0, top: 0, width: 100, height: 100 };
    expect(taskOrderHit(teammate, true, inView)).toBe(true);
    expect(taskOrderHit(teammate, false, inView)).toBe(false);
    expect(taskOrderHit(teammate, true, { ...inView, top: 60 })).toBe(false);
    expect(taskOrderHit(teammate, true, null)).toBe(false);
    for (const targetKind of [
      "header-tab-slot",
      "artifact-tab",
      "artifact-tab-strip-end",
      "artifact-tab-group-body",
      COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
      "sidebar-reparent-row",
      "sidebar-reparent-folder",
      "sidebar-reparent-panel",
    ]) {
      expect(hit(teammate, targetKind)).toBe(false);
    }
  });

  it("adds the list for own bot rows and excludes thread rows", () => {
    const ownBot = { ...OPEN_CHAT_ROW, rowKind: "bot" as const };
    const thread = { ...OPEN_CHAT_ROW, rowKind: "thread" as const };
    const listHit = (source: EpicCanvasSidebarNodeDragData) =>
      taskOrderHit(source, source.rowKind === "bot", {
        left: 0,
        top: 0,
        width: 100,
        height: 100,
      });
    expect(listHit(ownBot)).toBe(true);
    expect(listHit(thread)).toBe(false);
    for (const targetKind of [
      "header-tab-slot",
      "artifact-tab",
      "artifact-tab-strip-end",
      "artifact-tab-group-body",
      COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
    ]) {
      expect(hit(ownBot, targetKind)).toBe(true);
    }
  });
});

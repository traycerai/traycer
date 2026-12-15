import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { Active, ClientRect, DroppableContainer } from "@dnd-kit/core";
import {
  COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  SIDEBAR_NODE_DND_TYPE,
  readEpicCanvasDragSourceData,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  epicRootCollisionDetection,
  clearKeptMentionOnlyDragSource,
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
  mentionOnly: false,
};

const MENTION_ONLY_ROW: EpicCanvasSidebarNodeDragData = {
  ...OPEN_CHAT_ROW,
  mentionOnly: true,
};

afterEach(() => {
  clearKeptMentionOnlyDragSource();
  act(() => {
    useEpicDndStore.getState().dragEnded();
  });
});

function makeRect(): ClientRect {
  return { width: 100, height: 100, top: 0, left: 0, right: 100, bottom: 100 };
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
  it.each([
    "header-tab-slot",
    "artifact-tab",
    "artifact-tab-strip-end",
    "artifact-tab-group-body",
    COMPOSER_ATTACHMENT_DROP_TARGET_TYPE,
  ])("accepts %s", (targetKind) => {
    expect(hit(OPEN_CHAT_ROW, targetKind)).toBe(true);
  });

  it.each(["sidebar-reparent-row", "sidebar-reparent-panel"])(
    "rejects %s",
    (targetKind) => {
      expect(hit(OPEN_CHAT_ROW, targetKind)).toBe(false);
    },
  );

  it("keeps a mention-only chat row on the composer alone", () => {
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
  });

  it("activates canvas dragging only for an openable chat row", () => {
    const { result } = renderHook(() => useEpicDndCanvasDragActive());
    act(() => {
      useEpicDndStore.setState({ activeSource: OPEN_CHAT_ROW });
    });
    expect(result.current).toBe(true);
    act(() => {
      useEpicDndStore.setState({ activeSource: MENTION_ONLY_ROW });
    });
    expect(result.current).toBe(false);
  });

  it("decodes chatRow strictly as true", () => {
    expect(readEpicCanvasDragSourceData(OPEN_CHAT_ROW)).toMatchObject({
      chatRow: true,
    });
    const { chatRow: _chatRow, ...withoutChatRow } = OPEN_CHAT_ROW;
    expect(readEpicCanvasDragSourceData(withoutChatRow)).toMatchObject({
      chatRow: false,
    });
    expect(
      readEpicCanvasDragSourceData({ ...OPEN_CHAT_ROW, chatRow: "true" }),
    ).toMatchObject({ chatRow: false });
  });
});

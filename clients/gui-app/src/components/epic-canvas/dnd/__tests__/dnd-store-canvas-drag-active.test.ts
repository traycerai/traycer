import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  SIDEBAR_NODE_DND_TYPE,
  type EpicCanvasSidebarNodeDragData,
} from "@/components/epic-canvas/dnd/dnd";
import {
  useEpicDndCanvasDragActive,
  useEpicDndInteractionLocked,
  useEpicDndStore,
} from "@/components/epic-canvas/dnd/dnd-store";

const TREE_ROW: EpicCanvasSidebarNodeDragData = {
  kind: SIDEBAR_NODE_DND_TYPE,
  epicId: "epic-1",
  viewTabId: "view-1",
  hostId: "host-1",
  nodeId: "chat-1",
  ownerUserId: null,
  chatRow: false,
  rowKind: null,
  title: null,
  mentionOnly: false,
};

afterEach(() => {
  act(() => {
    useEpicDndStore.getState().dragEnded();
  });
});

describe("the canvas drag signal for a chat-tree row", () => {
  it("is on while a movable row is dragged, so the panes' drop zones mount", () => {
    const { result } = renderHook(() => useEpicDndCanvasDragActive());
    expect(result.current).toBe(false);
    act(() => {
      useEpicDndStore.setState({ activeSource: TREE_ROW });
    });
    expect(result.current).toBe(true);
  });

  it("stays off for a mention-only row, which still locks the canvas", () => {
    const { result } = renderHook(() => ({
      canvasDrag: useEpicDndCanvasDragActive(),
      locked: useEpicDndInteractionLocked(),
    }));
    act(() => {
      useEpicDndStore.setState({
        activeSource: { ...TREE_ROW, mentionOnly: true },
      });
    });
    expect(result.current).toEqual({ canvasDrag: false, locked: true });
  });

  it("keeps canvas drop zones inactive for a teammate bot reorder", () => {
    const { result } = renderHook(() => useEpicDndCanvasDragActive());
    act(() => {
      useEpicDndStore.setState({
        activeSource: {
          ...TREE_ROW,
          chatRow: true,
          rowKind: "teammate-bot",
          title: "Shared bot",
        },
      });
    });
    expect(result.current).toBe(false);
  });
});

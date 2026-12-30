import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS,
  ChatBlockNavigationAnchor,
  chatBlockCenteredScrollTop,
  NavigationHighlightStoreContext,
  createNavigationHighlightStore,
  scrollChatBlockIntoView,
  useChatNavigationBlockReveal,
  useNavigationHighlightStore,
  useRowNavigationHighlightGeneration,
} from "@/components/chat/chat-navigation-highlight";

const index = new Map([
  ["assistant:turn", 0],
  ["assistant:other", 1],
]);
const rowIndexByKeyRef = { current: index };
const pendingFrames = new Map<number, FrameRequestCallback>();
let nextFrameId = 1;

function flushAnimationFrames(count: number): void {
  for (let i = 0; i < count; i += 1) {
    const callbacks = [...pendingFrames.values()];
    pendingFrames.clear();
    act(() => {
      for (const callback of callbacks) callback(0);
    });
  }
}

describe("scrollChatBlockIntoView", () => {
  it("centers the matching block and ignores other rows", () => {
    const scroller = document.createElement("div");
    const otherRow = document.createElement("div");
    otherRow.dataset.messageId = "assistant:other";
    otherRow.dataset.rowKey = "assistant:other";
    const otherBlock = document.createElement("div");
    otherBlock.dataset.blockId = "block-1";
    const otherBlockScrollIntoView = vi.fn();
    otherBlock.scrollIntoView = otherBlockScrollIntoView;
    otherRow.append(otherBlock);
    const row = document.createElement("div");
    row.dataset.messageId = "assistant:turn";
    row.dataset.rowKey = "assistant:turn";
    const block = document.createElement("div");
    block.dataset.blockId = "block-1";
    const blockScrollIntoView = vi.fn();
    block.scrollIntoView = blockScrollIntoView;
    row.append(block);
    scroller.append(otherRow);
    scroller.append(row);

    expect(
      scrollChatBlockIntoView(scroller, "assistant:turn", "block-1", index),
    ).toBe("scrolled");
    expect(blockScrollIntoView).toHaveBeenCalledWith({
      block: "center",
      inline: "nearest",
      behavior: "auto",
    });
    expect(otherBlockScrollIntoView).not.toHaveBeenCalled();
    expect(
      scrollChatBlockIntoView(scroller, "assistant:turn", "missing", index),
    ).toBe("block-absent");
    expect(
      scrollChatBlockIntoView(scroller, "missing-row", "block-1", index),
    ).toBe("row-absent");
  });
});

describe("useChatNavigationBlockReveal", () => {
  beforeEach(() => {
    pendingFrames.clear();
    nextFrameId = 1;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const id = nextFrameId;
      nextFrameId += 1;
      pendingFrames.set(id, callback);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      pendingFrames.delete(id);
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("does not consume retries while the row is unmounted, then reveals on mount", () => {
    const scroller = document.createElement("div");
    const scrollIntoView = vi.fn();
    const getScroller = (): HTMLElement | null => scroller;
    const { result } = renderHook(() =>
      useChatNavigationBlockReveal({ rowIndexByKeyRef, getScroller }),
    );

    act(() => {
      result.current.requestReveal("assistant:turn", "block-1", undefined);
    });
    flushAnimationFrames(1);
    expect(pendingFrames.size).toBe(0);
    flushAnimationFrames(12);

    const row = document.createElement("div");
    row.dataset.messageId = "assistant:turn";
    row.dataset.rowKey = "assistant:turn";
    const block = document.createElement("div");
    block.dataset.blockId = "block-1";
    block.scrollIntoView = scrollIntoView;
    row.append(block);
    scroller.append(row);

    act(() => {
      result.current.onRowMount("assistant:turn");
    });
    flushAnimationFrames(2);

    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("keeps retrying a mounted row until the flash deadline so a late block still centers", () => {
    const now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const scroller = document.createElement("div");
    const row = document.createElement("div");
    row.dataset.messageId = "assistant:turn";
    row.dataset.rowKey = "assistant:turn";
    scroller.append(row);
    const { result } = renderHook(() =>
      useChatNavigationBlockReveal({
        rowIndexByKeyRef,
        getScroller: () => scroller,
      }),
    );

    act(() => {
      result.current.requestReveal("assistant:turn", "block-1", undefined);
    });
    flushAnimationFrames(8);
    expect(pendingFrames.size).toBe(1);

    const block = document.createElement("div");
    block.dataset.blockId = "block-1";
    const lateScrollIntoView = vi.fn();
    block.scrollIntoView = lateScrollIntoView;
    row.append(block);
    flushAnimationFrames(2);

    expect(lateScrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("ignores a mounted split part that leaves the index before the reveal frame", () => {
    const scroller = document.createElement("div");
    const part = document.createElement("div");
    part.dataset.messageId = "assistant:turn";
    part.dataset.rowKey = "assistant:turn#later";
    const block = document.createElement("div");
    block.dataset.blockId = "block-1";
    const scrollIntoView = vi.fn();
    block.scrollIntoView = scrollIntoView;
    part.append(block);
    scroller.append(part);
    const movingIndex = {
      current: new Map(index).set("assistant:turn#later", 2),
    };
    const { result } = renderHook(() =>
      useChatNavigationBlockReveal({
        rowIndexByKeyRef: movingIndex,
        getScroller: () => scroller,
      }),
    );
    act(() => {
      result.current.requestReveal("assistant:turn", "block-1", undefined);
    });
    movingIndex.current = index;
    flushAnimationFrames(1);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(
      chatBlockCenteredScrollTop(scroller, "assistant:turn", "block-1", index),
    ).toBeNull();
    expect(pendingFrames.size).toBe(0);
  });

  it("does not revive a reveal after the flash deadline", () => {
    let now = 0;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const scroller = document.createElement("div");
    const row = document.createElement("div");
    row.dataset.messageId = "assistant:turn";
    row.dataset.rowKey = "assistant:turn";
    scroller.append(row);
    const { result } = renderHook(() =>
      useChatNavigationBlockReveal({
        rowIndexByKeyRef,
        getScroller: () => scroller,
      }),
    );

    act(() => {
      result.current.requestReveal("assistant:turn", "block-1", undefined);
    });
    flushAnimationFrames(1);

    now = CHAT_NAVIGATION_HIGHLIGHT_DURATION_MS;
    const block = document.createElement("div");
    block.dataset.blockId = "block-1";
    const expiredScrollIntoView = vi.fn();
    block.scrollIntoView = expiredScrollIntoView;
    row.append(block);
    act(() => {
      result.current.onRowMount("assistant:turn");
    });
    flushAnimationFrames(2);

    expect(expiredScrollIntoView).not.toHaveBeenCalled();
  });

  it("does not revive a reveal after clearReveal", () => {
    const scroller = document.createElement("div");
    const row = document.createElement("div");
    row.dataset.messageId = "assistant:turn";
    row.dataset.rowKey = "assistant:turn";
    const block = document.createElement("div");
    block.dataset.blockId = "block-1";
    const clearedScrollIntoView = vi.fn();
    block.scrollIntoView = clearedScrollIntoView;
    row.append(block);
    scroller.append(row);
    const { result } = renderHook(() =>
      useChatNavigationBlockReveal({
        rowIndexByKeyRef,
        getScroller: () => scroller,
      }),
    );

    act(() => {
      result.current.requestReveal("assistant:turn", "block-1", undefined);
    });
    act(() => {
      result.current.clearReveal();
    });
    act(() => {
      result.current.onRowMount("assistant:turn");
    });
    flushAnimationFrames(2);

    expect(clearedScrollIntoView).not.toHaveBeenCalled();
  });

  it("keeps a pending reveal when the scroller is missing and revives on row mount", () => {
    const scroller = document.createElement("div");
    const row = document.createElement("div");
    row.dataset.messageId = "assistant:turn";
    row.dataset.rowKey = "assistant:turn";
    const block = document.createElement("div");
    block.dataset.blockId = "block-1";
    const missingScrollerScrollIntoView = vi.fn();
    block.scrollIntoView = missingScrollerScrollIntoView;
    row.append(block);
    scroller.append(row);

    let current: HTMLElement | null = null;
    const { result } = renderHook(() =>
      useChatNavigationBlockReveal({
        rowIndexByKeyRef,
        getScroller: () => current,
      }),
    );

    act(() => {
      result.current.requestReveal("assistant:turn", "block-1", undefined);
    });
    flushAnimationFrames(4);
    expect(pendingFrames.size).toBe(0);
    expect(missingScrollerScrollIntoView).not.toHaveBeenCalled();

    current = scroller;
    act(() => {
      result.current.onRowMount("assistant:turn");
    });
    flushAnimationFrames(2);
    expect(missingScrollerScrollIntoView).toHaveBeenCalledTimes(1);
  });
});

describe("navigation highlight replay on repeated landings", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("rewinds and replays overlay animations when generation advances on the same block without touching sibling blocks", () => {
    const store = createNavigationHighlightStore(null);
    const { container } = render(
      <NavigationHighlightStoreContext value={store}>
        <ChatBlockNavigationAnchor blockId="block-1">
          <span>block-1</span>
        </ChatBlockNavigationAnchor>
        <ChatBlockNavigationAnchor blockId="block-2">
          <span>block-2</span>
        </ChatBlockNavigationAnchor>
      </NavigationHighlightStoreContext>,
    );
    const targetNode = container.querySelector<HTMLElement>(
      '[data-block-id="block-1"]',
    );
    const siblingNode = container.querySelector<HTMLElement>(
      '[data-block-id="block-2"]',
    );
    if (targetNode === null || siblingNode === null) {
      throw new Error("expected block anchor elements");
    }

    const beforeAnimation = {
      animationName: "navigation-highlight-overlay",
      currentTime: 840,
      play: vi.fn(),
    };
    const afterAnimation = {
      animationName: "navigation-highlight-overlay",
      currentTime: 840,
      play: vi.fn(),
    };
    const unrelatedAnimation = {
      animationName: "other-animation",
      currentTime: 500,
      play: vi.fn(),
    };
    const getTargetAnimations = vi.fn(() => [
      beforeAnimation,
      afterAnimation,
      unrelatedAnimation,
    ]);
    const getSiblingAnimations = vi.fn(() => []);
    Reflect.set(targetNode, "getAnimations", getTargetAnimations);
    Reflect.set(siblingNode, "getAnimations", getSiblingAnimations);

    const storeHook = renderHook(
      (props: {
        readonly messageId: string | null;
        readonly blockId: string | null;
        readonly generation: number | undefined;
      }) =>
        useNavigationHighlightStore(
          props.messageId,
          props.blockId,
          props.generation,
        ),
      {
        initialProps: {
          messageId: "assistant:turn",
          blockId: "block-1",
          generation: 1,
        },
      },
    );
    expect(storeHook.result.current.getSnapshot()).toEqual({
      messageId: "assistant:turn",
      blockId: "block-1",
      generation: 1,
    });
    storeHook.rerender({
      messageId: "assistant:turn",
      blockId: "block-1",
      generation: 2,
    });
    expect(storeHook.result.current.getSnapshot()).toEqual({
      messageId: "assistant:turn",
      blockId: "block-1",
      generation: 2,
    });

    act(() => {
      store.setHighlightedTarget({
        messageId: "assistant:turn",
        blockId: "block-1",
        generation: 1,
      });
    });
    expect(targetNode.dataset.navigationHighlighted).toBe("true");
    expect(siblingNode.dataset.navigationHighlighted).toBeUndefined();
    expect(getTargetAnimations).toHaveBeenCalledWith({ subtree: true });
    expect(beforeAnimation.currentTime).toBe(0);
    expect(afterAnimation.currentTime).toBe(0);
    expect(beforeAnimation.play).toHaveBeenCalledTimes(1);
    expect(afterAnimation.play).toHaveBeenCalledTimes(1);
    expect(unrelatedAnimation.currentTime).toBe(500);
    expect(unrelatedAnimation.play).not.toHaveBeenCalled();

    beforeAnimation.currentTime = 1_400;
    afterAnimation.currentTime = 1_400;
    act(() => {
      store.setHighlightedTarget({
        messageId: "assistant:turn",
        blockId: "block-1",
        generation: 2,
      });
    });
    expect(targetNode.dataset.navigationHighlighted).toBe("true");
    expect(beforeAnimation.currentTime).toBe(0);
    expect(afterAnimation.currentTime).toBe(0);
    expect(beforeAnimation.play).toHaveBeenCalledTimes(2);
    expect(afterAnimation.play).toHaveBeenCalledTimes(2);
    expect(getSiblingAnimations).not.toHaveBeenCalled();
  });

  it("publishes row highlight generations only for row-level landings on the matching message", () => {
    const store = createNavigationHighlightStore(null);
    const targetRow = renderHook(() =>
      useRowNavigationHighlightGeneration(store, "msg-1"),
    );
    const otherRow = renderHook(() =>
      useRowNavigationHighlightGeneration(store, "msg-2"),
    );

    expect(targetRow.result.current).toBe(0);
    expect(otherRow.result.current).toBe(0);

    act(() => {
      store.setHighlightedTarget({
        messageId: "msg-1",
        blockId: null,
        generation: 1,
      });
    });
    expect(targetRow.result.current).toBe(1);
    expect(otherRow.result.current).toBe(0);

    act(() => {
      store.setHighlightedTarget({
        messageId: "msg-1",
        blockId: null,
        generation: 2,
      });
    });
    expect(targetRow.result.current).toBe(2);
    expect(otherRow.result.current).toBe(0);

    act(() => {
      store.setHighlightedTarget({
        messageId: "msg-1",
        blockId: "block-1",
        generation: 3,
      });
    });
    expect(targetRow.result.current).toBe(0);
  });
});

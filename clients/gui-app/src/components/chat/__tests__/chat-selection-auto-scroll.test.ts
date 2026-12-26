import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchChatSelectionAutoScroll } from "../chat-selection-auto-scroll";
import { useChatTimelineFollowLatch } from "../chat-timeline-follow-latch";
import {
  makeFakeListState,
  makeUnimplementedListRef,
} from "./legend-list-ref-fixture";

let node: HTMLDivElement;
let paragraph: HTMLParagraphElement;
let text: Text;
let selection: Selection;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
let dispose: () => void;
const onReaderGesture = vi.fn();
const caret = vi.fn<(x: number, y: number) => CaretPosition | null>();

function pointer(
  target: EventTarget,
  type: string,
  options: PointerEventInit,
): void {
  target.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      pointerType: "mouse",
      pointerId: 1,
      button: 0,
      buttons: 1,
      clientX: 150,
      clientY: 200,
      ...options,
    }),
  );
}

function flushFrame(): void {
  const pending = [...frames.values()];
  frames.clear();
  act(() => {
    for (const callback of pending) callback(performance.now());
  });
}

function dragTo(y: number): void {
  pointer(paragraph, "pointerdown", {});
  pointer(window, "pointermove", { clientY: y });
  flushFrame();
}

beforeEach(() => {
  frames = new Map();
  nextFrame = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = ++nextFrame;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
  onReaderGesture.mockReset();
  caret.mockReset();
  node = document.createElement("div");
  paragraph = document.createElement("p");
  text = document.createTextNode("a long assistant reply with more text below");
  paragraph.append(text);
  node.append(paragraph);
  document.body.append(node);
  Object.defineProperties(node, {
    clientHeight: { value: 200, configurable: true },
    scrollHeight: { value: 1000, configurable: true },
  });
  vi.spyOn(node, "getBoundingClientRect").mockReturnValue(
    new DOMRect(100, 100, 300, 200),
  );
  node.scrollTop = 400;
  const currentSelection = window.getSelection();
  if (currentSelection === null) throw new Error("No selection");
  selection = currentSelection;
  selection.setBaseAndExtent(text, 0, text, 5);
  caret.mockReturnValue({
    offsetNode: text,
    offset: 10,
    getClientRect: () => null,
  });
  Object.defineProperty(document, "caretPositionFromPoint", {
    configurable: true,
    value: caret,
  });
  dispose = watchChatSelectionAutoScroll(node, onReaderGesture);
});

afterEach(() => {
  cleanup();
  dispose();
  selection.removeAllRanges();
  node.remove();
  Reflect.deleteProperty(document, "caretPositionFromPoint");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("chat selection edge scrolling", () => {
  it.each([
    { y: 320, expected: 412, direction: "toward-end", hitY: 299 },
    { y: 80, expected: 388, direction: "away-from-end", hitY: 101 },
  ])(
    "scrolls and extends at the edge ($direction) without further moves",
    ({ y, expected, direction, hitY }) => {
      // The code block's text is selected in reverse when extending upwards.
      if (direction === "away-from-end")
        selection.setBaseAndExtent(text, 20, text, 15);
      const anchor = selection.anchorOffset;
      dragTo(y);
      expect(node.scrollTop).toBe(expected);
      expect(onReaderGesture).toHaveBeenLastCalledWith({
        direction,
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
      });
      expect(caret).toHaveBeenLastCalledWith(150, hitY);
      expect(selection.anchorOffset).toBe(anchor);
      expect(selection.focusOffset).toBe(10);
      caret.mockReturnValue({
        offsetNode: text,
        offset: 12,
        getClientRect: () => null,
      });
      flushFrame();
      expect(node.scrollTop).toBe(expected + (expected - 400));
      expect(selection.focusOffset).toBe(12);
    },
  );

  it("leaves native scrolling alone and resumes the fallback when it stops", () => {
    pointer(paragraph, "pointerdown", {});
    pointer(window, "pointermove", { clientY: 320 });
    node.scrollTop = 420;
    flushFrame();
    expect(node.scrollTop).toBe(420);
    expect(caret).not.toHaveBeenCalled();
    flushFrame();
    expect(node.scrollTop).toBe(432);
  });

  it("does not scroll a selection until the mouse is dragged, or away from the edges", () => {
    pointer(window, "pointermove", { clientY: 320 });
    flushFrame();
    pointer(paragraph, "pointerdown", {});
    flushFrame();
    pointer(window, "pointermove", { clientY: 200 });
    flushFrame();
    expect(node.scrollTop).toBe(400);
    expect(frames.size).toBe(0);
  });

  it.each(["pointerup", "pointercancel", "blur"])(
    "stops on a window %s",
    (event) => {
      dragTo(320);
      window.dispatchEvent(new Event(event));
      flushFrame();
      expect(node.scrollTop).toBe(412);
      expect(frames.size).toBe(0);
    },
  );

  it("stops on a missed release and removes its listeners on cleanup", () => {
    dragTo(320);
    pointer(window, "pointermove", { buttons: 0 });
    flushFrame();
    expect(node.scrollTop).toBe(412);
    dispose();
    dragTo(320);
    expect(frames.size).toBe(0);
    expect(node.scrollTop).toBe(412);
  });

  it.each([
    { pointerType: "touch" },
    { button: 2, buttons: 2 },
    { ctrlKey: true },
  ])("ignores non-selection input %j", (options) => {
    pointer(paragraph, "pointerdown", options);
    pointer(window, "pointermove", { clientY: 320 });
    flushFrame();
    expect(node.scrollTop).toBe(400);
  });

  it.each(["input", "textarea", "button"])("does not take over a %s", (tag) => {
    const control = document.createElement(tag);
    node.append(control);
    pointer(control, "pointerdown", {});
    pointer(window, "pointermove", { clientY: 320 });
    flushFrame();
    expect(node.scrollTop).toBe(400);
  });

  it("does not take over a scrollbar or editable text", () => {
    pointer(node, "pointerdown", {});
    pointer(window, "pointermove", { clientY: 320 });
    flushFrame();
    expect(node.scrollTop).toBe(400);
    paragraph.setAttribute("contenteditable", "");
    dragTo(320);
    expect(node.scrollTop).toBe(400);
  });

  it("leaves nested scroller selections alone while keeping transcript selections eligible", () => {
    const nested = document.createElement("div");
    nested.style.overflowY = "auto";
    Object.defineProperties(nested, {
      clientHeight: { value: 80 },
      scrollHeight: { value: 200 },
    });
    nested.scrollTop = 120;
    nested.append(paragraph);
    node.append(nested);
    selection.setBaseAndExtent(text, 0, text, 5);

    dragTo(320);
    expect(node.scrollTop).toBe(400);
    expect(nested.scrollTop).toBe(120);
    expect(onReaderGesture).not.toHaveBeenCalled();
    expect(caret).not.toHaveBeenCalled();
    expect(frames.size).toBe(0);

    node.append(paragraph);
    selection.setBaseAndExtent(text, 0, text, 5);
    dragTo(320);
    expect(node.scrollTop).toBe(412);
    expect(onReaderGesture).toHaveBeenCalled();
  });

  it("keeps horizontal-only code selections eligible with computed overflow-y auto", () => {
    const codeContainer = document.createElement("div");
    codeContainer.style.overflowX = "auto";
    // Model the browser's computed overflow-y for an overflow-x:auto container.
    codeContainer.style.overflowY = "auto";
    Object.defineProperties(codeContainer, {
      clientHeight: { value: 80 },
      scrollHeight: { value: 80 },
      clientWidth: { value: 200 },
      scrollWidth: { value: 400 },
    });
    codeContainer.append(paragraph);
    node.append(codeContainer);
    selection.setBaseAndExtent(text, 0, text, 5);

    dragTo(320);
    expect(node.scrollTop).toBe(412);
    expect(selection.anchorNode).toBe(text);
    expect(selection.anchorOffset).toBe(0);
    expect(selection.focusOffset).toBe(10);
    expect(onReaderGesture).toHaveBeenCalled();
  });

  it("ignores collapsed and foreign selections", () => {
    selection.collapse(text, 0);
    dragTo(320);
    expect(node.scrollTop).toBe(400);
    const other = document.createTextNode("another pane");
    document.body.append(other);
    selection.setBaseAndExtent(other, 0, other, 3);
    dragTo(320);
    expect(node.scrollTop).toBe(400);
    other.remove();
  });

  it("keeps hit testing above the composer and within the transcript", () => {
    node.style.scrollPaddingBottom = "50px";
    caret.mockReturnValue({
      offsetNode: document.body,
      offset: 0,
      getClientRect: () => null,
    });
    dragTo(320);
    expect(caret).toHaveBeenLastCalledWith(150, 249);
    expect(selection.focusNode).toBe(text);
    expect(selection.focusOffset).toBe(5);
  });

  it.each([0, 800])("clamps scrolling at %i", (offset) => {
    node.scrollTop = offset;
    dragTo(offset === 0 ? 80 : 320);
    expect(node.scrollTop).toBe(offset);
    expect(frames.size).toBe(0);
  });

  it("stops if the transcript is hidden or detached", () => {
    Object.defineProperty(node, "clientHeight", { value: 0 });
    dragTo(320);
    expect(node.scrollTop).toBe(400);
    Object.defineProperty(node, "clientHeight", { value: 200 });
    node.remove();
    dragTo(320);
    expect(frames.size).toBe(0);
    expect(node.scrollTop).toBe(400);
  });

  it("wires selection scrolling into the real follow latch so following cannot undo it", () => {
    dispose();
    node.scrollTop = 800;
    const state = makeFakeListState({
      rowTops: new Map(),
      contentLength: 1000,
      rowElements: new Map(),
      renderedEnd: null,
      rowSizes: new Map(),
    });
    const listRef = {
      current: {
        ...makeUnimplementedListRef(node, () => state),
        cancelPendingScroll: () => false,
        retireReaderAnchor: () => false,
      },
    };
    const onFollowIntentChange = vi.fn();
    const { result, unmount } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );
    dragTo(80);
    act(() => node.dispatchEvent(new Event("scroll")));
    expect(node.scrollTop).toBe(788);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    act(() => result.current.followEndIfPermitted());
    expect(node.scrollTop).toBe(788);
    unmount();
    expect(frames.size).toBe(0);
  });
});

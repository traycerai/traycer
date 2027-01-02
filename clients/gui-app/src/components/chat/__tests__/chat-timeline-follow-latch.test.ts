import { assistantModel, userModel } from "./chat-turn-minimap-test-fixtures";
import type { TranscriptListRow } from "@/stores/chats/transcript-list-rows";
import { placeChatReaderAnchor } from "../chat-reader-anchor";
import { model as anchorModel } from "@/stores/chats/__tests__/transcript-list-rows-fixtures";
import { act, renderHook } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from "vitest";
import type {
  LegendListReaderAnchor,
  LegendListRef,
} from "@legendapp/list/react";
import { SANDBOX_SCROLL_GESTURE_EVENT } from "@/lib/sandbox/bridge-host";
import {
  CHAT_TIMELINE_FOLLOW_CORRECTION_MAX_ATTEMPTS,
  CHAT_TIMELINE_SCROLLER_MOVED_EVENT,
  announceChatTimelineReveal,
  isChatTimelineAtStrictBottom,
  isChatTimelineGeometryMeasurable,
  moveChatTimelineScroller,
  useChatTimelineFollowLatch,
  type ChatTimelineFollowLatch,
  type ChatTimelineReaderAnchorCapture,
} from "@/components/chat/chat-timeline-follow-latch";
import {
  makeFakeListState,
  makeUnimplementedListRef,
} from "./legend-list-ref-fixture";

describe("isChatTimelineGeometryMeasurable", () => {
  it("is false for hidden/unmeasured (clientHeight 0) geometry", () => {
    expect(
      isChatTimelineGeometryMeasurable({
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 0,
      }),
    ).toBe(false);
  });

  it("is true once clientHeight is measured", () => {
    expect(
      isChatTimelineGeometryMeasurable({
        scrollTop: 0,
        scrollHeight: 1500,
        clientHeight: 500,
      }),
    ).toBe(true);
  });
});

describe("isChatTimelineAtStrictBottom", () => {
  it("is true exactly at the edge and within the 1px epsilon", () => {
    expect(
      isChatTimelineAtStrictBottom({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      }),
    ).toBe(true);
    expect(
      isChatTimelineAtStrictBottom({
        scrollTop: 999,
        scrollHeight: 1500,
        clientHeight: 500,
      }),
    ).toBe(true);
  });

  it("is false more than 1px away, including a sub-epsilon-adjacent case", () => {
    expect(
      isChatTimelineAtStrictBottom({
        scrollTop: 998,
        scrollHeight: 1500,
        clientHeight: 500,
      }),
    ).toBe(false);
    expect(
      isChatTimelineAtStrictBottom({
        scrollTop: 200,
        scrollHeight: 1500,
        clientHeight: 500,
      }),
    ).toBe(false);
  });
});

// --- Hook-level tests: a REAL DOM node driven by REAL native `scroll`
// events and a controllable ResizeObserver, proving the latch is sound
// against actual browser event semantics, not just numeric comparisons.

interface ControllableGeometry {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

interface ScrollableNodeShim {
  readonly makeNode: (geometry: ControllableGeometry) => HTMLDivElement;
  readonly setGeometry: (
    node: HTMLDivElement,
    geometry: Partial<ControllableGeometry>,
  ) => void;
}

function installScrollableNodeShim(): ScrollableNodeShim {
  const geometryByNode = new WeakMap<HTMLDivElement, ControllableGeometry>();

  vi.spyOn(HTMLDivElement.prototype, "scrollTop", "get").mockImplementation(
    function (this: HTMLDivElement) {
      return geometryByNode.get(this)?.scrollTop ?? 0;
    },
  );
  vi.spyOn(HTMLDivElement.prototype, "scrollTop", "set").mockImplementation(
    function (this: HTMLDivElement, value: number) {
      const current = geometryByNode.get(this);
      if (current) current.scrollTop = value;
    },
  );
  vi.spyOn(HTMLDivElement.prototype, "scrollHeight", "get").mockImplementation(
    function (this: HTMLDivElement) {
      return geometryByNode.get(this)?.scrollHeight ?? 0;
    },
  );
  vi.spyOn(HTMLDivElement.prototype, "clientHeight", "get").mockImplementation(
    function (this: HTMLDivElement) {
      return geometryByNode.get(this)?.clientHeight ?? 0;
    },
  );

  return {
    makeNode: (geometry: ControllableGeometry): HTMLDivElement => {
      const node = document.createElement("div");
      geometryByNode.set(node, { ...geometry });
      document.body.appendChild(node);
      return node;
    },
    setGeometry: (
      node: HTMLDivElement,
      geometry: Partial<ControllableGeometry>,
    ): void => {
      const current = geometryByNode.get(node);
      if (!current) throw new Error("node not registered");
      Object.assign(current, geometry);
    },
  };
}

let capturedResizeCallbacks: Array<ResizeObserverCallback>;
let capturedResizeObservers: Array<ControllableResizeObserver>;

class ControllableResizeObserver implements ResizeObserver {
  private readonly callback: ResizeObserverCallback;
  readonly observedTargets: Array<Element> = [];

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    capturedResizeCallbacks.push(this.callback);
    capturedResizeObservers.push(this);
  }
  observe(target: Element): void {
    this.observedTargets.push(target);
  }
  unobserve(): void {}
  disconnect(): void {
    const callbackIndex = capturedResizeCallbacks.indexOf(this.callback);
    if (callbackIndex !== -1) capturedResizeCallbacks.splice(callbackIndex, 1);
  }
}

const FAKE_RESIZE_OBSERVER: ResizeObserver = {
  observe: () => undefined,
  unobserve: () => undefined,
  disconnect: () => undefined,
};

function fireResizeObservers(): void {
  // Snapshot first: firing a callback can itself trigger a re-render that
  // registers a NEW observer (pushing into `capturedResizeCallbacks`) -
  // iterating the live array would pick up entries added during this same
  // pass.
  for (const callback of [...capturedResizeCallbacks]) {
    callback([], FAKE_RESIZE_OBSERVER);
  }
}

/** Real native `scroll` dispatch - not a synthetic React event - matching
 *  what the latch's own direct `addEventListener` listens for. */
function fireNativeScroll(node: HTMLDivElement): void {
  node.dispatchEvent(new Event("scroll", { bubbles: false }));
}

function fireTouch(
  node: HTMLDivElement,
  type: "touchstart" | "touchmove" | "touchend",
  clientY: number,
): void {
  const event = new Event(type, { bubbles: false });
  Object.defineProperty(event, "touches", {
    configurable: true,
    value: {
      length: type === "touchend" ? 0 : 1,
      item: (index: number) =>
        index === 0 && type !== "touchend" ? { clientY } : null,
    },
  });
  node.dispatchEvent(event);
}

const DEFAULT_FOLLOW_LATCH_OPTIONS = {
  onFollowIntentChange: undefined,
  onReaderGesture: undefined,
  isCorrectionSuppressed: undefined,
  resolveSuppressedEndLanding: undefined,
  isReattachSuppressed: undefined,
  isTailOutsideList: undefined,
  onReaderContact: undefined,
};

interface FakeListRef {
  readonly current: LegendListRef;
  /** Moves the list's last row, as rows above it remeasuring would. */
  readonly setLastRowTop: (top: number) => void;
  /** Places a row, after the others if it is new. */
  readonly setRowTop: (key: string, top: number) => void;
  /** Unmounts a row: the list no longer knows its position. */
  readonly removeRow: (key: string) => void;
  /** The size the list laid out, which the DOM may lag. */
  readonly setContentLength: (length: number) => void;
  /** The container the list renders a row into, as `elementAtIndex` gives
   *  it. Only a row a fixture lays out has one. */
  readonly setRowElement: (key: string, element: HTMLElement) => void;
  /** The last row the list has rendered, when it lags the data's end. */
  readonly setRenderedEnd: (index: number) => void;
  /** Records that the list has measured a row, and how tall. A row it has
   *  never measured has no size at all. */
  readonly setRowSize: (key: string, size: number) => void;
  readonly cancelPendingScroll: Mock<() => boolean>;
  readonly retireReaderAnchor: Mock<(generation: number) => boolean>;
  readonly scrollToEnd: Mock<() => Promise<void>>;
  readonly scrollToOffset: Mock<
    (params: {
      readonly offset: number;
      readonly animated?: boolean;
    }) => Promise<void>
  >;
}

const FAKE_LAST_ROW_KEY = "last-row";
const FAKE_LAST_ROW_TOP_PX = 1000;

function makeFakeListRef(node: HTMLDivElement): FakeListRef {
  const rowTops = new Map<string, number>([
    [FAKE_LAST_ROW_KEY, FAKE_LAST_ROW_TOP_PX],
  ]);
  const rowElements = new Map<string, HTMLElement>();
  const rowSizes = new Map<string, number>();
  let renderedEnd: number | null = null;
  let contentLength = 0;
  const cancelPendingScroll = vi.fn((): boolean => false);
  const retireReaderAnchor = vi.fn((_generation: number): boolean => false);
  const scrollToEnd = vi.fn((): Promise<void> => Promise.resolve());
  const scrollToOffset = vi.fn((): Promise<void> => Promise.resolve());
  const current: LegendListRef = {
    ...makeUnimplementedListRef(node, () =>
      makeFakeListState({
        rowTops,
        contentLength,
        rowElements,
        renderedEnd,
        rowSizes,
      }),
    ),
    cancelPendingScroll,
    retireReaderAnchor,
    scrollToEnd,
    scrollToOffset,
  };
  return {
    current,
    setLastRowTop: (top) => rowTops.set(FAKE_LAST_ROW_KEY, top),
    setRowTop: (key, top) => rowTops.set(key, top),
    removeRow: (key) => rowTops.delete(key),
    setContentLength: (length) => {
      contentLength = length;
    },
    setRowSize: (key, size) => {
      rowSizes.set(key, size);
    },
    setRowElement: (key, element) => {
      rowElements.set(key, element);
    },
    setRenderedEnd: (index) => {
      renderedEnd = index;
    },
    cancelPendingScroll,
    retireReaderAnchor,
    scrollToEnd,
    scrollToOffset,
  };
}

type HeldListCommand =
  | { readonly kind: "end"; readonly resolve: () => void }
  | {
      readonly kind: "offset";
      readonly offset: number;
      readonly resolve: () => void;
    };

interface HeldCommandListRef extends FakeListRef {
  /** Runs the command the list holds, as it does once its layout has settled:
   *  an end command writes the end, an offset command its clamped offset, and
   *  the native scroll report follows when the offset changed. */
  readonly settle: () => void;
}

/** A fake list that, like `@legendapp/list`, holds ONE imperative command
 *  while it settles. A newer command replaces it and settles its promise at
 *  once; `cancelPendingScroll` retires it. Nothing runs until `settle()`. */
function makeHeldCommandListRef(
  node: HTMLDivElement,
  shim: ScrollableNodeShim,
): HeldCommandListRef {
  const fake = makeFakeListRef(node);
  let held: HeldListCommand | null = null;
  const replaceHeld = (next: HeldListCommand | null): void => {
    const previous = held;
    held = next;
    previous?.resolve();
  };
  fake.scrollToEnd.mockImplementation(
    (): Promise<void> =>
      new Promise<void>((resolve) => replaceHeld({ kind: "end", resolve })),
  );
  fake.scrollToOffset.mockImplementation(
    ({ offset }): Promise<void> =>
      new Promise<void>((resolve) =>
        replaceHeld({ kind: "offset", offset, resolve }),
      ),
  );
  fake.cancelPendingScroll.mockImplementation((): boolean => {
    const wasHeld = held !== null;
    replaceHeld(null);
    return wasHeld;
  });
  return {
    ...fake,
    settle: (): void => {
      const command = held;
      if (command === null) return;
      held = null;
      const end = Math.max(0, node.scrollHeight - node.clientHeight);
      const target =
        command.kind === "end"
          ? end
          : Math.min(Math.max(0, command.offset), end);
      const before = node.scrollTop;
      shim.setGeometry(node, { scrollTop: target });
      if (target !== before) fireNativeScroll(node);
      command.resolve();
    },
  };
}

describe("useChatTimelineFollowLatch", () => {
  let shim: ScrollableNodeShim;

  it("keeps follow detached when an iframe wheel arrives after concealment without scrolling", () => {
    const node = shim.makeNode({
      scrollTop: 300,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(makeFakeListRef(node), false, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );
    result.current.setConcealed(true);
    shim.setGeometry(node, { scrollTop: 500 });
    expect(
      onFollowIntentChange,
      "still detached before the relayed wheel",
    ).not.toHaveBeenCalledWith(true);
    node.dispatchEvent(
      new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
        bubbles: true,
        detail: { direction: "toward-end", source: "wheel" },
      }),
    );
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
  });

  /** The list remeasuring rows above the view: it moves the view to keep the
   *  content under it still, and announces that write, as its visible-content
   *  adjustment does. */
  function fireListAdjust(
    node: HTMLDivElement,
    geometry: { readonly scrollTop: number; readonly scrollHeight: number },
  ): void {
    moveChatTimelineScroller(node, geometry.scrollTop, () => {
      shim.setGeometry(node, geometry);
    });
  }

  function fireAnnouncedListAdjust(
    node: HTMLDivElement,
    geometry: { readonly scrollTop: number; readonly scrollHeight: number },
  ): void {
    const from = node.scrollTop;
    const fromEnd = node.scrollHeight - node.clientHeight;
    shim.setGeometry(node, geometry);
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: {
          from,
          fromEnd,
          to: geometry.scrollTop,
          intended: geometry.scrollTop,
        },
      }),
    );
  }
  let animationFrameCallbacks: Map<number, FrameRequestCallback>;
  let nextAnimationFrameId: number;

  beforeEach(() => {
    capturedResizeCallbacks = [];
    capturedResizeObservers = [];
    vi.stubGlobal("ResizeObserver", ControllableResizeObserver);
    animationFrameCallbacks = new Map();
    nextAnimationFrameId = 1;
    vi.stubGlobal(
      "requestAnimationFrame",
      (callback: FrameRequestCallback): number => {
        const id = nextAnimationFrameId;
        nextAnimationFrameId += 1;
        animationFrameCallbacks.set(id, callback);
        return id;
      },
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number): void => {
      animationFrameCallbacks.delete(id);
    });
    shim = installScrollableNodeShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  function flushAnimationFrame(): void {
    const callbacks = [...animationFrameCallbacks.values()];
    animationFrameCallbacks.clear();
    for (const callback of callbacks) callback(performance.now());
  }

  it("treats initialScrollAtEnd as a mount seed, not a live reset", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result, rerender } = renderHook(
      ({ initialScrollAtEnd }) =>
        useChatTimelineFollowLatch(
          listRef,
          initialScrollAtEnd,
          true,
          DEFAULT_FOLLOW_LATCH_OPTIONS,
        ),
      { initialProps: { initialScrollAtEnd: true } },
    );

    rerender({ initialScrollAtEnd: false });
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("owns an under-landing until bounded correction reaches the true end", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    listRef.scrollToEnd.mockImplementation((): Promise<void> => {
      if (listRef.scrollToEnd.mock.calls.length === 1) {
        shim.setGeometry(node, { scrollTop: 1120, scrollHeight: 1700 });
      } else {
        shim.setGeometry(node, { scrollTop: 1200, scrollHeight: 1700 });
      }
      fireNativeScroll(node);
      return Promise.resolve();
    });
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);

    flushAnimationFrame();
    flushAnimationFrame();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);
    expect(node.scrollTop).toBe(1200);

    result.current.noteReaderGesture({
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    shim.setGeometry(node, { scrollTop: 800 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    shim.setGeometry(node, { scrollTop: 1200 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);

    shim.setGeometry(node, { scrollHeight: 1800 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(3);
  });

  function mountHeldFollowing(...content: HTMLDivElement[]): {
    readonly node: HTMLDivElement;
    readonly listRef: HeldCommandListRef;
    readonly result: { readonly current: ChatTimelineFollowLatch };
    readonly onFollowIntentChange: Mock<(isFollowing: boolean) => void>;
  } {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    node.append(...content);
    const listRef = makeHeldCommandListRef(node, shim);
    const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );
    return { node, listRef, result, onFollowIntentChange };
  }

  it("a wheel away retires the held end correction, so settling does not write over the reader", () => {
    const { node, listRef, result, onFollowIntentChange } =
      mountHeldFollowing();

    // The tail grows; the correction lands the end now and the list holds
    // its scrollToEnd while it settles.
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    expect(node.scrollTop).toBe(1200);

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollTop: 467 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    listRef.settle();
    expect(node.scrollTop).toBe(467);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("a wheel away retires the held end correction before the reader's own report", () => {
    const { node, listRef, result, onFollowIntentChange } =
      mountHeldFollowing();

    shim.setGeometry(node, { scrollTop: 900 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);

    // Native scroll delivery is still queued; the compositor has already
    // parked the reader away from the tail.
    shim.setGeometry(node, { scrollTop: 467 });
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));

    // A held end command that survived the wheel would restore the strict
    // edge here and its report would re-latch follow.
    listRef.settle();
    fireNativeScroll(node);
    expect(node.scrollTop).toBe(467);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("a touch pan away retires the held end correction, so settling does not write over the reader", () => {
    const { node, listRef, result, onFollowIntentChange } =
      mountHeldFollowing();

    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);

    fireTouch(node, "touchstart", 300);
    fireTouch(node, "touchmove", 400);
    shim.setGeometry(node, { scrollTop: 600 });
    fireNativeScroll(node);
    fireTouch(node, "touchend", 400);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    listRef.settle();
    expect(node.scrollTop).toBe(600);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  // Cancellation must retire only the end correction's own command.
  // A newer navigation may already have replaced it.
  it("guard: a wheel does not cancel a newer command that replaced the end correction", async () => {
    const { node, listRef, result } = mountHeldFollowing();

    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    void listRef.current.scrollToOffset({ offset: 300, animated: false });
    // The replaced command settles at once; its continuations clear the
    // latch's pending-correction record.
    await Promise.resolve();

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    expect(listRef.cancelPendingScroll).not.toHaveBeenCalled();

    listRef.settle();
    expect(node.scrollTop).toBe(300);
  });

  /** A phone reader drags away from the tail, lifts, touches again and
   *  flings toward it. The fling's frames are bare scroll reports. The
   *  suppressions are the transcript's recovery and restore holds, which the
   *  test flips. */
  interface SuppressibleFling {
    readonly node: HTMLDivElement;
    readonly listRef: FakeListRef;
    readonly result: { readonly current: ChatTimelineFollowLatch };
    readonly onFollowIntentChange: Mock<(isFollowing: boolean) => void>;
    readonly suppress: (holds: {
      readonly reattach: boolean;
      readonly correction: boolean;
    }) => void;
  }

  function flingTowardEndSuppressible(): SuppressibleFling {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
    const holds = { reattach: false, correction: false };
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
        isReattachSuppressed: () => holds.reattach,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
        isCorrectionSuppressed: () => holds.correction,
      }),
    );

    fireTouch(node, "touchstart", 300);
    fireTouch(node, "touchmove", 400);
    shim.setGeometry(node, { scrollTop: 700 });
    fireNativeScroll(node);
    fireTouch(node, "touchend", 400);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    fireTouch(node, "touchstart", 400);
    fireTouch(node, "touchmove", 300);
    shim.setGeometry(node, { scrollTop: 760 });
    fireNativeScroll(node);
    fireTouch(node, "touchend", 300);
    flushAnimationFrame();
    flushAnimationFrame();
    return {
      node,
      listRef,
      result,
      onFollowIntentChange,
      suppress: (next) => {
        holds.reattach = next.reattach;
        holds.correction = next.correction;
      },
    };
  }

  function flingTowardEnd() {
    const { node, listRef, result, onFollowIntentChange } =
      flingTowardEndSuppressible();
    return { node, listRef, result, onFollowIntentChange };
  }

  it.each([false, true])(
    "requires reader travel rather than an announced list move to reach the wheel target: listOnly=%s",
    (listOnly) => {
      const node = shim.makeNode({
        scrollTop: 200,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const onFollowIntentChange = vi.fn();
      renderHook(() =>
        useChatTimelineFollowLatch(makeFakeListRef(node), false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 900 }));
      shim.setGeometry(node, { scrollTop: 1000 });
      if (listOnly) {
        node.dispatchEvent(
          new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
            detail: { from: 200, fromEnd: 1000, to: 1000, intended: 1000 },
          }),
        );
      }
      fireNativeScroll(node);
      expect(
        onFollowIntentChange.mock.calls.some(
          ([following]) => following === true,
        ),
      ).toBe(!listOnly);
    },
  );

  function queuedPixelWheel(deltaY: number): WheelEvent {
    const wheel = new WheelEvent("wheel", { deltaY });
    // jsdom uses epoch time for events. Chrome uses the document clock.
    Object.defineProperty(wheel, "timeStamp", { value: performance.now() - 1 });
    return wheel;
  }

  describe("a gesture begun in a slice without the chat tail", () => {
    const gestures = [
      "wheel",
      "queued wheel",
      "fling",
      "recovery report",
      "recovery read",
      "restore report",
    ] as const;
    function reader(gesture: (typeof gestures)[number] | "drag") {
      const node = shim.makeNode({
        scrollTop: gesture === "drag" ? 1020 : 700,
        scrollHeight: 1600,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      installTailBlockLayout(node, listRef);
      const onFollowIntentChange = vi.fn();
      let outside = true;
      let held =
        gesture === "recovery report" ||
        gesture === "recovery read" ||
        gesture === "restore report";
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isTailOutsideList: () => outside,
          isReattachSuppressed: () => held && gesture !== "restore report",
          isCorrectionSuppressed: () => held && gesture === "restore report",
        }),
      );
      let queued: WheelEvent | null = null;
      if (gesture === "queued wheel") {
        result.current.followEndIfPermitted();
        queued = queuedPixelWheel(400);
      } else if (gesture === "fling" || gesture === "drag") {
        fireTouch(node, "touchstart", 400);
        fireTouch(node, "touchmove", 300);
        shim.setGeometry(node, { scrollTop: gesture === "fling" ? 760 : 1100 });
        fireNativeScroll(node);
        if (gesture === "fling") fireTouch(node, "touchend", 300);
      } else {
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: 600 }));
      }
      if (held) {
        shim.setGeometry(node, { scrollTop: 1100 });
        if (gesture === "recovery read") result.current.followEndIfPermitted();
        else fireNativeScroll(node);
      }

      // The old last block stays mounted at the same position.
      listRef.setRowTop("tail", 1500);
      listRef.setRowSize("tail", 200);
      outside = false;
      held = false;
      shim.setGeometry(node, { scrollHeight: 1800 });
      if (queued) {
        result.current.followEndIfPermitted();
        node.dispatchEvent(queued);
      }
      return { node, listRef, result, onFollowIntentChange };
    }

    it.each(gestures)(
      "does not follow at the former slice edge: %s",
      (gesture) => {
        const { node, listRef, result, onFollowIntentChange } = reader(gesture);
        shim.setGeometry(node, { scrollTop: 1100 });
        const wheel = gesture === "wheel" || gesture === "queued wheel";
        if (!wheel && gesture !== "fling")
          result.current.followEndIfPermitted();
        else fireNativeScroll(node);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();

        if (wheel) node.dispatchEvent(new WheelEvent("wheel", { deltaY: 200 }));
        shim.setGeometry(node, { scrollTop: 1300 });
        fireNativeScroll(node);
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      },
    );

    it("requires fresh finger movement when layout brings the tail to the old slice edge", () => {
      const { node, result, onFollowIntentChange } = reader("drag");
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      shim.setGeometry(node, { scrollHeight: 1800 });
      fireTouch(node, "touchmove", 100);
      shim.setGeometry(node, { scrollTop: 1300 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      fireTouch(node, "touchend", 100);
    });

    it("follows a single wheel that reaches the newly visible chat end", () => {
      const { node, onFollowIntentChange } = reader("wheel");
      shim.setGeometry(node, { scrollTop: 1300 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });
  });

  it("follows when touch momentum reaches the live strict bottom after lift", () => {
    const { node, onFollowIntentChange } = flingTowardEnd();
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
  });

  it("does not reuse settled touch momentum for a later layout jump", () => {
    const { node, onFollowIntentChange } = flingTowardEnd();
    node.dispatchEvent(
      new CustomEvent("legend-list-scroller-settled", { detail: "touch" }),
    );
    shim.setGeometry(node, { scrollHeight: 1700, scrollTop: 1200 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("retires settled momentum even after an announced list adjustment", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();
    listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
    fireListAdjust(node, { scrollTop: 800, scrollHeight: 1540 });
    node.dispatchEvent(
      new CustomEvent("legend-list-scroller-settled", { detail: "touch" }),
    );
    shim.setGeometry(node, { scrollHeight: 1700, scrollTop: 1200 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it.each([false, true])(
    "judges an unreported final touch at lift without crediting a clamp: clamp=%s",
    (clamp) => {
      const node = shim.makeNode({
        scrollTop: 700,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const content = document.createElement("div");
      content.className = "legend-list-content-container";
      const row = document.createElement("div");
      content.appendChild(row);
      node.appendChild(content);
      vi.spyOn(node, "getBoundingClientRect").mockReturnValue(
        DOMRect.fromRect({ x: 0, y: 0, width: 300, height: 500 }),
      );
      vi.spyOn(row, "getBoundingClientRect").mockImplementation(() =>
        DOMRect.fromRect({
          x: 0,
          y: 700 - node.scrollTop,
          width: 300,
          height: 1000,
        }),
      );
      const onFollowIntentChange = vi.fn();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireTouch(node, "touchstart", 300);
      if (clamp) {
        shim.setGeometry(node, { scrollTop: 150, scrollHeight: 650 });
      } else {
        fireTouch(node, "touchmove", 200);
        shim.setGeometry(node, { scrollTop: 1000 });
      }
      fireTouch(node, "touchend", clamp ? 300 : 200);
      expect(
        onFollowIntentChange.mock.calls.some(
          ([following]) => following === true,
        ),
      ).toBe(!clamp);
    },
  );

  it("a fling that reaches the end follows again although a chunk grew the tail before its report", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    shim.setGeometry(node, { scrollTop: 900 });
    fireNativeScroll(node);
    // The fling reaches the end; its report has not been delivered yet.
    shim.setGeometry(node, { scrollTop: 1000 });
    // The reply's chunk grows the last row, whose top does not move.
    shim.setGeometry(node, { scrollHeight: 1540 });
    fireResizeObservers();
    // The fling's report, no longer at the strict bottom.
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  it("control: a fling that stops short of the end stays detached when a chunk grows the tail", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    shim.setGeometry(node, { scrollTop: 900 });
    fireNativeScroll(node);
    shim.setGeometry(node, { scrollTop: 997 });
    shim.setGeometry(node, { scrollHeight: 1540 });
    fireResizeObservers();
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("control: a reader the list moves to the end by remeasured rows above stays detached", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    shim.setGeometry(node, { scrollTop: 960 });
    fireNativeScroll(node);
    // Rows above the reader remeasure; the list moves the reader with them.
    listRef.setLastRowTop(1040);
    fireListAdjust(node, { scrollHeight: 1540, scrollTop: 1000 });
    fireResizeObservers();
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  /** A row already on screen grows by `GROWTH_PX`: the content below it,
   *  the end included, moves down by as much while the view stands exactly
   *  where it was. The list writes nothing, because there is nothing to
   *  write - the view is already where it should be. */
  function growARowInView(
    node: HTMLDivElement,
    listRef: FakeListRef,
    growthPx: number,
  ): void {
    listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + growthPx);
    shim.setGeometry(node, { scrollHeight: 1500 + growthPx });
    fireResizeObservers();
  }

  const GROWTH_PX = 60;

  it("does not follow a fling that stops at the end a row growing in view has moved on", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    growARowInView(node, listRef, GROWTH_PX);
    // The fling runs to where the end stood at the lift. The content it was
    // thrown at is no longer there: it sits `GROWTH_PX` further down.
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("control: a fling that carries on to where the growing row put the end arrives", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    growARowInView(node, listRef, GROWTH_PX);
    // The fling reaches the content the growth moved the end to, and the
    // reply's chunk grows the tail past it before the report lands, so the
    // report is not at the strict bottom and only the momentum can follow.
    shim.setGeometry(node, { scrollTop: 1000 + GROWTH_PX });
    shim.setGeometry(node, { scrollHeight: 1600 });
    fireResizeObservers();
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  it("does not follow a fling that stops where the end stood before the view grew shorter", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    // A keyboard opens under the fling: the view is 100 shorter, so the
    // content that ended the transcript is 100 further down the offsets.
    shim.setGeometry(node, { clientHeight: 400 });
    fireResizeObservers();
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("control: a fling arrives at the end a view grown taller brought nearer", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    // A phone browser's chrome collapses as the finger flings: the view is
    // 100 taller, and the same content now ends 100 earlier.
    shim.setGeometry(node, { clientHeight: 600 });
    fireResizeObservers();
    // The fling reaches it, and the reply's chunk grows the tail past it
    // before the report, so only the momentum can follow.
    shim.setGeometry(node, { scrollTop: 900 });
    shim.setGeometry(node, { scrollHeight: 1700 });
    fireResizeObservers();
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  it("does not follow a reader a write the contact held back moves after the lift", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );
    fireNativeScroll(node);
    // The finger drags away from the end and rests there.
    fireTouch(node, "touchstart", 300);
    fireTouch(node, "touchmove", 400);
    shim.setGeometry(node, { scrollTop: 900 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    // The app writes the view to the end. The contact holds the write back,
    // so the view does not move, and the write says so: `to` is `from`.
    moveChatTimelineScroller(node, 1000, () => {});
    fireTouch(node, "touchend", 400);
    flushAnimationFrame();
    flushAnimationFrame();
    listRef.scrollToEnd.mockClear();
    // The held-back write lands now, unannounced, putting the view on the
    // end; a chunk grows the tail past it before the report. Every pixel of
    // that is the app's, and none of it is the reader's momentum.
    shim.setGeometry(node, { scrollTop: 1000 });
    shim.setGeometry(node, { scrollHeight: 1540 });
    fireResizeObservers();
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("control: a fling the list remeasures rows above mid-flight still arrives at the end it put them", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    // Rows above the reader remeasure: the list moves the view, the end and
    // the last row down by 40 together, and writes the view's move.
    listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
    fireListAdjust(node, { scrollTop: 800, scrollHeight: 1540 });
    fireResizeObservers();
    // The fling carries on to the end as the list left it, and the reply's
    // chunk grows the tail past that before the report lands.
    shim.setGeometry(node, { scrollTop: 1040 });
    shim.setGeometry(node, { scrollHeight: 1600 });
    fireResizeObservers();
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  it("does not follow a fling that reaches an end the list may have moved unreadably", () => {
    const { node, listRef, onFollowIntentChange } = flingTowardEnd();

    // One commit lays the transcript out as different rows: nothing left
    // can say where the list put the end the fling was thrown at, so the
    // offset the fling reaches cannot be said to be that end.
    listRef.removeRow(FAKE_LAST_ROW_KEY);
    listRef.setRowTop("rechunked-row", 300);
    listRef.setRowTop("rechunked-last-row", 700);
    shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1540 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("control: a finger lifted away from the end does not arrive at an end a row growing in view has moved on", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );
    // The finger drags away from the end and lifts there.
    fireTouch(node, "touchstart", 300);
    fireTouch(node, "touchmove", 400);
    shim.setGeometry(node, { scrollTop: 700 });
    fireNativeScroll(node);
    fireTouch(node, "touchend", 400);
    flushAnimationFrame();
    flushAnimationFrame();
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    growARowInView(node, listRef, GROWTH_PX);
    // The view comes back to where the end stood at the lift - the end
    // moves with its content, so this is not the reader reaching it, and
    // which way the finger was travelling never has to be asked.
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  // A recovery clamp's temporary end is the list's, not where the reader's
  // momentum is headed: recorded as the target, it would be met by the
  // restored content's unchanged offset and drag the reader to the end.
  describe("a lifted finger's momentum target through a recovery", () => {
    const RECOVERING = { reattach: true, correction: false };
    const RESTORING = { reattach: false, correction: true };
    const NONE = { reattach: false, correction: false };

    function clampThenRestore(
      mounted: SuppressibleFling,
      holds: { readonly reattach: boolean; readonly correction: boolean },
    ): void {
      const { node, suppress, result } = mounted;
      suppress(holds);
      // The recovery shrinks the content and the browser clamps the reader's
      // offset to the temporary end.
      shim.setGeometry(node, { scrollHeight: 800, scrollTop: 300 });
      fireNativeScroll(node);
      // The content comes back; the offset has not moved.
      shim.setGeometry(node, { scrollHeight: 1500 });
      fireResizeObservers();
      result.current.followEndIfPermitted();
    }

    it("a clamp's temporary end is not a target the restored content meets", () => {
      const mounted = flingTowardEndSuppressible();
      clampThenRestore(mounted, RECOVERING);

      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();

      // The hold lifts and the content grows: no stale target is left.
      mounted.suppress(NONE);
      shim.setGeometry(mounted.node, { scrollHeight: 1600 });
      mounted.result.current.followEndIfPermitted();
      fireNativeScroll(mounted.node);

      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("a lift on a clamped view records no target", () => {
      const mounted = flingTowardEndSuppressible();
      const { node } = mounted;
      mounted.suppress(RECOVERING);
      shim.setGeometry(node, { scrollHeight: 800, scrollTop: 300 });
      fireTouch(node, "touchstart", 400);
      fireTouch(node, "touchmove", 300);
      fireTouch(node, "touchend", 300);
      flushAnimationFrame();
      flushAnimationFrame();

      shim.setGeometry(node, { scrollHeight: 1500 });
      mounted.suppress(NONE);
      fireResizeObservers();
      mounted.result.current.followEndIfPermitted();

      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // The restore holds the reader at its snapshot's end; the content comes
    // back and the hold lifts in one step, so the first observation after it
    // meets the unchanged offset.
    it("a restore's snapshot end is not a target either", () => {
      const { node, listRef, onFollowIntentChange, suppress, result } =
        flingTowardEndSuppressible();

      suppress(RESTORING);
      shim.setGeometry(node, { scrollHeight: 800, scrollTop: 300 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1500 });
      suppress(NONE);
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // Control: the target the lift recorded survives a hold that clamps
    // nothing, so the momentum still arrives at it.
    it("control: a fling that reaches the end follows after a hold that clamped nothing", () => {
      const { node, listRef, onFollowIntentChange, suppress } =
        flingTowardEndSuppressible();

      suppress(RECOVERING);
      shim.setGeometry(node, { scrollTop: 800 });
      fireNativeScroll(node);
      suppress(NONE);
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 1000 });
      shim.setGeometry(node, { scrollHeight: 1540 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });
  });

  // The momentum target is where a lifted finger's momentum is headed. A
  // clamp that drops the end onto the view re-records it at the view; the
  // end growing back must not read as the view having arrived there.
  describe("a lifted finger's momentum target through a clamp onto the view", () => {
    // A following reader drags a little away and lifts before any report: no
    // fling, and the lift publishes the departure. The last row's top never
    // moves; only its height changes.
    function liftedAfterASmallDrag() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400);
      shim.setGeometry(node, { scrollTop: 950 });
      fireTouch(node, "touchend", 400);
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      return { node, listRef, onFollowIntentChange };
    }

    it("does not follow a free reader when the end clamps onto them and grows back", () => {
      const { node, listRef, onFollowIntentChange } = liftedAfterASmallDrag();

      // The last row measures smaller and the browser clamps the end up to
      // the reader, who has not moved.
      shim.setGeometry(node, { scrollHeight: 1450 });
      fireResizeObservers();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      // The row grows back: the end is below the reader again.
      shim.setGeometry(node, { scrollHeight: 1500 });
      fireResizeObservers();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow a free reader whom the list moved with remeasured rows above after the clamp", () => {
      const { node, listRef, onFollowIntentChange } = liftedAfterASmallDrag();

      shim.setGeometry(node, { scrollHeight: 1450 });
      fireResizeObservers();
      // Rows above the view remeasure, twice: each time the list moves the
      // view and the last row down together, and the end stays clamped on
      // the view. The reader has not moved through any of it, so neither
      // move is travel - nor are the two of them together.
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 20);
      fireListAdjust(node, { scrollHeight: 1470, scrollTop: 970 });
      fireResizeObservers();
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
      fireListAdjust(node, { scrollHeight: 1540, scrollTop: 990 });
      fireResizeObservers();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // The end pad resets under a departed reader, so the end drops onto
    // them and the hold keeps them there, turn or no turn. The finger
    // lifts on that end: the momentum it records has nowhere to travel.
    function liftedOnAnEndClampedToThem() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400);
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollHeight: 1450 });
      fireNativeScroll(node);
      fireTouch(node, "touchend", 400);
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      listRef.scrollToEnd.mockClear();
      return { node, listRef, onFollowIntentChange };
    }

    // Variant of `liftedOnAnEndClampedToThem` whose finger's last delivered
    // movement is toward the end rather than away: a fling carries the
    // finger's last movement, so a following toward fling needs a toward
    // last movement for the lift to record one. The clamp lands 2px short
    // of the reader (952 vs 950) rather than exactly on them, so a toward
    // gesture already at the strict bottom cannot itself resolve the
    // arrival (`reconcileStrictBottom`'s own "reader asked for the end and
    // got it" path) - the growth afterwards is what the test means to
    // exercise.
    function liftedNearAnEndClampedToThemAfterATowardMove() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400); // delivered away
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollHeight: 1452 });
      fireNativeScroll(node);
      fireTouch(node, "touchmove", 350); // delivered toward: the last move
      fireTouch(node, "touchend", 350);
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      listRef.scrollToEnd.mockClear();
      return { node, listRef, onFollowIntentChange };
    }

    it("does not follow a reader who lifted on an end clamped to them when the tail grows back", () => {
      const { node, listRef, onFollowIntentChange } =
        liftedOnAnEndClampedToThem();

      shim.setGeometry(node, { scrollHeight: 1500 });
      fireResizeObservers();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow a reader who lifted on an end clamped to them when the list then moves them", () => {
      const { node, listRef, onFollowIntentChange } =
        liftedOnAnEndClampedToThem();

      // The list moves the view and its end down together and says so, so
      // the lift moves with them and the reader is still standing on it.
      fireListAdjust(node, { scrollTop: 990, scrollHeight: 1540 });
      fireResizeObservers();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: a reader who lifted on an end clamped to them follows the end a row growing in view moves away", () => {
      const { node, listRef, onFollowIntentChange } =
        liftedNearAnEndClampedToThemAfterATowardMove();

      // A row already on screen grows by 40: the end moves 40 down while
      // the view stands still, and the list writes nothing.
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
      shim.setGeometry(node, { scrollHeight: 1492 });
      fireResizeObservers();
      // The momentum carries them the 40 to it, with the tail growing past
      // that before the report, so only their own travel can follow them.
      shim.setGeometry(node, { scrollTop: 992 });
      shim.setGeometry(node, { scrollHeight: 1542 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("does not follow a reader who lifted on an end clamped to them when their view jitters below a pixel", () => {
      const { node, listRef, onFollowIntentChange } =
        liftedOnAnEndClampedToThem();

      // A fractional device pixel ratio settles the view half a pixel on.
      shim.setGeometry(node, { scrollTop: 950.5, scrollHeight: 1500 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow a still reader when the list hides its move behind an unmoved last row", () => {
      const { node, listRef, onFollowIntentChange } = liftedAfterASmallDrag();

      shim.setGeometry(node, { scrollHeight: 1450 });
      fireResizeObservers();
      // Content above the view's top edge grows by 40 and a row between
      // that edge and the end shrinks by as much, so the list moves the
      // view - and says so - while its last row stands exactly where it
      // stood. The reader has not moved through any of it.
      fireListAdjust(node, { scrollTop: 990, scrollHeight: 1540 });
      fireResizeObservers();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow a free reader after the list replaces the rows the lift measured", () => {
      const { node, listRef, onFollowIntentChange } = liftedAfterASmallDrag();

      shim.setGeometry(node, { scrollHeight: 1450 });
      fireResizeObservers();
      // One commit lays the transcript out as different rows: the row the
      // end was measured against is gone and the rows now standing cannot
      // say how far the list moved it. The reader has not moved.
      listRef.removeRow(FAKE_LAST_ROW_KEY);
      listRef.setRowTop("rechunked-row", 300);
      listRef.setRowTop("rechunked-last-row", 700);
      fireListAdjust(node, { scrollHeight: 1540, scrollTop: 990 });
      fireResizeObservers();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      // The end clamps onto the still reader again, and the tail grows back
      // around them. Where the list put that end is still unreadable, so no
      // observation after it arrives either.
      shim.setGeometry(node, { scrollHeight: 1490 });
      fireResizeObservers();
      shim.setGeometry(node, { scrollHeight: 1540 });
      fireResizeObservers();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: a fling still arrives when the turn it measured is re-keyed where it stood", () => {
      const { node, listRef, onFollowIntentChange } = flingTowardEnd();

      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);
      // The turn takes the server's id in place of its optimistic one. It
      // is the same turn, standing where it stood, so what the list moved
      // is still readable - and the fling's last step reaches the end as a
      // chunk grows the tail past it.
      listRef.removeRow(FAKE_LAST_ROW_KEY);
      listRef.setRowTop("server-keyed-last-row", FAKE_LAST_ROW_TOP_PX);
      shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1540 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("does not follow a free reader whose view only jitters below a pixel under the clamp", () => {
      const { node, listRef, onFollowIntentChange } = liftedAfterASmallDrag();

      shim.setGeometry(node, { scrollHeight: 1450 });
      fireResizeObservers();
      // The row grows back, and the view settles a fraction of a pixel
      // further down, as a fractional device pixel ratio makes it. The
      // reader did not travel.
      shim.setGeometry(node, { scrollHeight: 1500, scrollTop: 950.5 });
      fireResizeObservers();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: a fling that a clamp interrupts still arrives when it carries on past the clamp", () => {
      const { node, listRef, onFollowIntentChange } = flingTowardEnd();

      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);
      // The end drops toward the view mid-fling, stopping short of it: the
      // clamp is no write, so it never becomes an end this fling reached.
      shim.setGeometry(node, { scrollHeight: 1450 });
      fireResizeObservers();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      // Carrying on past the clamped end is not yet the end the lift saw.
      shim.setGeometry(node, { scrollHeight: 1540, scrollTop: 960 });
      fireNativeScroll(node);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      // The fling reaches that end, still short of the strict bottom.
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("control: a fling whose closing step is a pixel still arrives at the end", () => {
      const { node, listRef, onFollowIntentChange } = flingTowardEnd();

      shim.setGeometry(node, { scrollTop: 998 });
      fireNativeScroll(node);
      // The last pixel of the fling lands with a chunk that grew the tail:
      // the view reached the end it was headed for without the report ever
      // seeing the strict bottom.
      shim.setGeometry(node, { scrollTop: 999, scrollHeight: 1540 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });
  });

  // A lift whose finger's last delivered `touchmove` went away records no
  // momentum: on iOS a contact landing on a fling delivers no touch event
  // for the rest of its travel, so nothing else says where it is heading,
  // and a later arrival on the end that lift would have recorded could only
  // be that contact's own pan. `touchAwayFloorRef` is the lowest the view
  // has rested since that `touchmove`, carried through every observation
  // and announced write; the view rising off it with no `touchmove` is the
  // one reversal the rule still has to recognise.
  describe("a lifted finger's away floor", () => {
    it("records no momentum for an away lift, so a row's growth later reaching the lift's target must not follow", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400); // delivered away
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node); // the drop's own report
      fireTouch(node, "touchend", 400); // lift; last touchmove was away
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      listRef.scrollToEnd.mockClear();

      // A row measurement grows the end by 40; the view stands still.
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
      shim.setGeometry(node, { scrollHeight: 1540 });
      fireResizeObservers();

      // With no touch event, the view moves onto the end recorded at the
      // lift (1500, shifted 40 by the row's growth = 1040), while a further
      // chunk grows the tail past it - still short of the new strict bottom
      // (1600 - 500 = 1100) - before the one native scroll report that
      // delivers it.
      shim.setGeometry(node, { scrollTop: 1040 });
      shim.setGeometry(node, { scrollHeight: 1600 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: a toward lift still arrives at the growth-shifted target", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400); // delivered away
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node);
      // The finger's last delivered movement is toward the end: the floor
      // clears, and the lift records momentum normally.
      fireTouch(node, "touchmove", 350);
      fireTouch(node, "touchend", 350);
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      listRef.scrollToEnd.mockClear();

      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
      shim.setGeometry(node, { scrollHeight: 1540 });
      fireResizeObservers();

      shim.setGeometry(node, { scrollTop: 1040 });
      shim.setGeometry(node, { scrollHeight: 1600 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("keeps the record through an unannounced rise with no touchmove, a reversal the floor does not see", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400); // delivered away
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node); // report; the floor lowers to 950

      // The view rises toward the end with no touchmove: a reversal the
      // contact never announced.
      shim.setGeometry(node, { scrollTop: 990 });
      fireNativeScroll(node);

      fireTouch(node, "touchend", 400); // lift; last touchmove was still away
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      listRef.scrollToEnd.mockClear();

      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
      shim.setGeometry(node, { scrollHeight: 1540 });
      fireResizeObservers();

      shim.setGeometry(node, { scrollTop: 1040 });
      shim.setGeometry(node, { scrollHeight: 1600 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("an away observation off the strict bottom retires a toward lift's record before arrival is read", () => {
      const node = shim.makeNode({
        scrollTop: 700,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 400);
      fireTouch(node, "touchmove", 300); // delivered toward
      shim.setGeometry(node, { scrollTop: 850 });
      fireNativeScroll(node);
      fireTouch(node, "touchend", 300); // lift; toward - records momentum
      flushAnimationFrame();
      flushAnimationFrame();
      listRef.scrollToEnd.mockClear();

      // With no touch event, a report shows the view lower than the last
      // one and off the strict bottom: the reader's own travel away from
      // the end, which retires the record before arrival can be read.
      shim.setGeometry(node, { scrollTop: 700 });
      fireNativeScroll(node);

      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
      shim.setGeometry(node, { scrollHeight: 1540 });
      fireResizeObservers();

      // A report at the recorded end (short of the new strict bottom:
      // 1600 - 500 = 1100).
      shim.setGeometry(node, { scrollTop: 1040 });
      shim.setGeometry(node, { scrollHeight: 1600 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: a clamp dropping the end onto the view is not away travel, so a toward lift's record survives it", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      const holds = { reattach: false };
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isReattachSuppressed: () => holds.reattach,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400); // delivered away
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node);
      // The finger's last delivered movement is toward the end.
      fireTouch(node, "touchmove", 350);
      fireTouch(node, "touchend", 350);
      flushAnimationFrame();
      flushAnimationFrame();
      listRef.scrollToEnd.mockClear();

      // A clamp drops the end onto the view exactly: an offset lowered onto
      // the strict bottom, which is the end dropping under the view, not
      // the reader's own travel away from it. Reattachment is held off so
      // this landing cannot itself grant follow - isolating what the
      // momentum record survives on.
      holds.reattach = true;
      shim.setGeometry(node, { scrollHeight: 800, scrollTop: 300 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      holds.reattach = false;

      // Content regrows past the original end, unobserved; the clamp's own
      // offset is not moved by it.
      shim.setGeometry(node, { scrollHeight: 1540 });
      fireResizeObservers();

      // Momentum travels to the recorded end (1500), still short of the new
      // strict bottom (1540 - 500 = 1040).
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("an announced write carries the away floor, so a write-only lift still reads as away", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400); // delivered away
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node); // report; the floor lowers to 950

      // Rows above remeasure and the list moves the view - and the floor -
      // up with them, 40px, with no finger movement.
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
      fireListAdjust(node, { scrollTop: 990, scrollHeight: 1540 });
      fireResizeObservers();

      fireTouch(node, "touchend", 400); // lift; no touchmove since the write
      flushAnimationFrame();
      flushAnimationFrame();
      listRef.scrollToEnd.mockClear();

      // Further growth, short of the new strict bottom, at what an
      // uncarried floor's wrongly-recorded momentum would read as arrival.
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 70);
      shim.setGeometry(node, { scrollHeight: 1570 });
      fireResizeObservers();
      shim.setGeometry(node, { scrollTop: 1070 });
      shim.setGeometry(node, { scrollHeight: 1620 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("a viewport-growth clamp carries the floor below a reversal only the clamp observed, so the lift's record survives it", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400); // delivered away
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node); // report; the floor lowers to 900
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // A rise with no touchmove: the floor, unmoved by it, now sits below
      // the view.
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node);

      // The viewport grows and the browser clamps the view down with it,
      // with no finger movement, read against the floor's own reference
      // geometry (950): clamped = min(950, 1500 - 650) = 850, a -100 delta.
      // The carry puts the floor at 800; `noteObservedTravel`'s own
      // Math.min against the clamp's resting 850 then leaves it at 800,
      // not 850 - the one case where the carry and that Math.min disagree.
      shim.setGeometry(node, {
        clientHeight: 650,
        scrollHeight: 1700,
        scrollTop: 850,
      });
      fireNativeScroll(node);

      // The lift's resting offset (850) is not within epsilon of the
      // carried floor (800): the reversal this clamp observed still reads,
      // so the lift is not "away" and records momentum normally. Without
      // the carry, the floor would read 850 here - exactly the lift's
      // offset - and the lift would read as away, recording nothing.
      fireTouch(node, "touchend", 400);
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      listRef.scrollToEnd.mockClear();

      // A row already on screen grows by 40, the view standing still.
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 40);
      shim.setGeometry(node, { scrollHeight: 1740 });
      fireResizeObservers();
      // The momentum carries them the 40 to it (1700 + 40 - 650 = 1090),
      // with the tail growing past that before the report, so only their
      // own travel can follow them. Short of the new strict bottom
      // (1800 - 650 = 1150), so ordinary strict-bottom reconciliation
      // cannot answer this - only the surviving momentum record can.
      shim.setGeometry(node, { scrollTop: 1090 });
      shim.setGeometry(node, { scrollHeight: 1800 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });
  });

  // A lifted finger's momentum travels across an unobserved viewport
  // clamp and still arrives, because the clamp's own delta is carried into
  // `liftScrollTop` exactly as it is into every other reference
  // (`noteViewportResizeClamp`). Deleting that one carry leaves the lift
  // point stale: the clamp's own relocation of the view then reads as
  // partial progress toward the end, and the real travel afterwards falls
  // short of what the stale, unabsorbed lift point demands.
  describe("a lifted finger's momentum travelling across an unobserved viewport clamp", () => {
    function liftedWithMomentum() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );

      fireNativeScroll(node);
      fireTouch(node, "touchstart", 400);
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      fireTouch(node, "touchend", 400);

      return { node, listRef, onFollowIntentChange, result };
    }

    it("arrives once the fling continues past an absorbed clamp, observed by native scroll reports", () => {
      const { node, listRef, onFollowIntentChange } = liftedWithMomentum();

      // The unobserved clamp, carrying the lift point from 900 to 800.
      shim.setGeometry(node, {
        clientHeight: 700,
        scrollHeight: 1800,
        scrollTop: 800,
      });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      // The fling continues past the absorbed lift point.
      shim.setGeometry(node, { scrollTop: 850 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("arrives once the fling continues past an absorbed clamp, observed by a maintenance read", () => {
      const { node, listRef, onFollowIntentChange, result } =
        liftedWithMomentum();

      shim.setGeometry(node, {
        clientHeight: 700,
        scrollHeight: 1800,
        scrollTop: 800,
      });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      shim.setGeometry(node, { scrollTop: 850 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });
  });

  it("ends a bounded correction burst without inventing reader departure", () => {
    const node = shim.makeNode({
      scrollTop: 1200,
      scrollHeight: 1700,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    fireNativeScroll(node);
    shim.setGeometry(node, { scrollHeight: 1800 });
    result.current.followEndIfPermitted();
    for (let frame = 1; frame <= 12; frame += 1) {
      // The tail outgrows every landing, as a deferred shrink or a streaming
      // row resize can leave it, so no attempt reaches the strict bottom.
      shim.setGeometry(node, { scrollHeight: 1800 + frame * 100 });
      flushAnimationFrame();
    }

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(
      CHAT_TIMELINE_FOLLOW_CORRECTION_MAX_ATTEMPTS,
    );
    expect(animationFrameCallbacks.size).toBe(0);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);

    // A later layout/stream maintain trigger can start a fresh bounded burst;
    // exhausting the previous CPU-safety window did not revoke follow.
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(
      CHAT_TIMELINE_FOLLOW_CORRECTION_MAX_ATTEMPTS + 1,
    );
  });

  it("keeps layout-owned opposed motion inside the active correction", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    listRef.scrollToEnd.mockImplementation((): Promise<void> => {
      // The list's own under-landing, announced as the list announces it.
      moveChatTimelineScroller(node, 1120, () =>
        shim.setGeometry(node, { scrollTop: 1120 }),
      );
      fireNativeScroll(node);
      return Promise.resolve();
    });
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);

    // A disclosure pointerdown is a non-publishing preflight. It cancels the
    // in-flight correction but does not authorize the resulting layout
    // movement to publish a reader departure.
    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: false,
    });
    shim.setGeometry(node, { scrollTop: 900 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    // The layout-owned native report itself starts correction immediately;
    // it does not wait for a second size/inset callback.
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);

    // The deferred shrink finally settles at the new strict end. A maintain
    // callback reconciles that passive landing without issuing navigation.
    shim.setGeometry(node, { scrollTop: 900, scrollHeight: 1400 });
    result.current.followEndIfPermitted();
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  it("wires wheel intent before native scroll so growth cannot swallow a departure", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const onReaderGesture = vi.fn();
    const { result } = renderHook(() =>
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

    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollTop: 850 });
    fireNativeScroll(node);

    expect(onReaderGesture).toHaveBeenCalledWith({
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
      viewportCanAnswer: true,
    });
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("accepts an instant key already at the content end under list padding", () => {
    const node = shim.makeNode({
      scrollTop: 490,
      scrollHeight: 1100,
      clientHeight: 500,
    });
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(makeFakeListRef(node), false, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );
    result.current.noteReaderKeyAtEnd(500);
    expect(onFollowIntentChange).not.toHaveBeenCalled();
    shim.setGeometry(node, { scrollTop: 500 });
    result.current.noteReaderKeyAtEnd(undefined);
    expect(onFollowIntentChange).not.toHaveBeenCalled();
    result.current.noteReaderKeyAtEnd(500);
    expect(onFollowIntentChange.mock.calls).toEqual([[true]]);
  });

  it("does not grant keyboard follow for a collapsed viewport", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1000,
      clientHeight: 0,
    });
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(makeFakeListRef(node), false, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );
    result.current.noteReaderKeyAtEnd(undefined);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    shim.setGeometry(node, {
      scrollTop: 500,
      scrollHeight: 1000,
      clientHeight: 500,
    });
    result.current.noteReaderKeyAtEnd(undefined);
    expect(onFollowIntentChange).toHaveBeenCalledWith(true);
  });

  it.each(["direct", "relayed"] as const)(
    "withholds %s wheel follow until the viewport is measurable",
    (source) => {
      const node = shim.makeNode({
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 0,
      });
      const onFollowIntentChange = vi.fn();
      renderHook(() =>
        useChatTimelineFollowLatch(makeFakeListRef(node), false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      const wheel = () => {
        if (source === "direct")
          node.dispatchEvent(
            new WheelEvent("wheel", { deltaY: 120, bubbles: true }),
          );
        else
          node.dispatchEvent(
            new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
              bubbles: true,
              detail: { direction: "toward-end", source: "wheel" },
            }),
          );
      };
      wheel();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      shim.setGeometry(node, {
        scrollTop: 500,
        scrollHeight: 1000,
        clientHeight: 500,
      });
      wheel();
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    },
  );

  it.each([false, true])(
    "tracks only uncanceled Ctrl-wheel scrolls: canceled=%s",
    (canceled) => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const onReaderGesture = vi.fn();
      renderHook(() =>
        useChatTimelineFollowLatch(makeFakeListRef(node), true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onReaderGesture,
        }),
      );
      const wheel = new WheelEvent("wheel", {
        deltaY: -120,
        ctrlKey: true,
        cancelable: true,
      });
      if (canceled) wheel.preventDefault();
      node.dispatchEvent(wheel);
      if (!canceled) {
        shim.setGeometry(node, { scrollTop: 900 });
        fireNativeScroll(node);
        expect(onReaderGesture).toHaveBeenCalledWith(
          expect.objectContaining({ direction: "away-from-end" }),
        );
      } else {
        expect(onReaderGesture).not.toHaveBeenCalled();
      }
    },
  );

  it("reports that the viewport could not answer a wheel at the top", () => {
    const node = shim.makeNode({
      scrollTop: 0,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onReaderGesture = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onReaderGesture,
      }),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));

    expect(onReaderGesture).toHaveBeenCalledWith({
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
      viewportCanAnswer: false,
    });
  });

  // Control: one pixel off the top edge, the same wheel can still move the
  // view, so the viewport can answer it.
  it("reports that the viewport could answer a wheel one pixel off the top", () => {
    const node = shim.makeNode({
      scrollTop: 1,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onReaderGesture = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onReaderGesture,
      }),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));

    expect(onReaderGesture).toHaveBeenCalledWith({
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
      viewportCanAnswer: true,
    });
  });

  it("blocks a maintain correction between wheel intent and native scroll", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    shim.setGeometry(node, { scrollTop: 850 });
    fireNativeScroll(node);

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  describe("a scroll over a sandbox frame", () => {
    it("follows a relayed down-wheel at the tail", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const frame = document.createElement("iframe");
      node.appendChild(frame);
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      frame.dispatchEvent(
        new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
          bubbles: true,
          detail: { direction: "toward-end", source: "wheel" },
        }),
      );
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });
    it("does not grant for a direction-only chained touch at the tail", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const onFollowIntentChange = vi.fn();
      renderHook(() =>
        useChatTimelineFollowLatch(makeFakeListRef(node), false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      node.dispatchEvent(
        new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
          bubbles: true,
          detail: "toward-end",
        }),
      );
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });
    // A wheel inside an agent page or MCP App happens in the frame's own
    // document, so the node sees no wheel event, only the scroll it chains to.
    function scrollAwayFromTail(frameGesture: string | null): {
      readonly scrollToEnd: Mock<() => Promise<void>>;
      readonly onFollowIntentChange: Mock<(follow: boolean) => void>;
    } {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const frame = document.createElement("iframe");
      node.appendChild(frame);
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      // A report seen first: the ledger is live, so a gesture event is the
      // only thing that suspends its judgment of the scroll below.
      fireNativeScroll(node);
      if (frameGesture !== null) {
        frame.dispatchEvent(
          new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
            bubbles: true,
            detail: frameGesture,
          }),
        );
      }
      shim.setGeometry(node, { scrollTop: 850 });
      fireNativeScroll(node);
      result.current.followEndIfPermitted();
      return { scrollToEnd: listRef.scrollToEnd, onFollowIntentChange };
    }

    it("reads the relayed gesture as the reader's, so follow is released and not corrected", () => {
      const { scrollToEnd, onFollowIntentChange } =
        scrollAwayFromTail("away-from-end");
      expect(scrollToEnd).not.toHaveBeenCalled();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("reads a chained scroll no gesture announced as the reader's silent pan", () => {
      const { scrollToEnd, onFollowIntentChange } = scrollAwayFromTail(null);
      expect(scrollToEnd).not.toHaveBeenCalled();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    // A toward-end gesture would suspend the ledger and the scroll would be
    // corrected, so the departure proves the detail was not taken as one.
    it("takes a gesture event whose detail is not a direction for no gesture", () => {
      const { scrollToEnd, onFollowIntentChange } =
        scrollAwayFromTail("sideways");
      expect(scrollToEnd).not.toHaveBeenCalled();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });
  });

  it("preserves a movable wheel arm through a strict-bottom maintain pass", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    // A maintain callback can see the old strict-bottom geometry before the
    // browser delivers the wheel's native scroll event.
    result.current.followEndIfPermitted();
    shim.setGeometry(node, { scrollTop: 850 });
    fireNativeScroll(node);

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("releases a movable wheel arm after a sub-epsilon strict-bottom scroll", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -1 }));
    // Native delivery confirms that the gesture completed without departing:
    // the fractional movement remains inside the strict-bottom epsilon.
    shim.setGeometry(node, { scrollTop: 999.5 });
    fireNativeScroll(node);
    // The fractional movement is evidence of the wheel's own scroll, so the
    // arm is released at once and streaming follows again.
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  describe("a strict-bottom scroll report delivered in a wheel's own frame", () => {
    function followingAtStrictBottom() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      return { node, listRef, onFollowIntentChange, result };
    }

    const WHEEL_UP = {
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    } as const;

    // A write made before the wheel queued a scroll report that the browser
    // delivers after the wheel event, in the wheel's own frame, before the
    // wheel has scrolled: it reads the old strict-bottom geometry and cannot
    // say the gesture stayed at the edge. Taken as that, it released the
    // wheel's arm, and the wheel's own report a frame later (300px from the
    // end) was corrected back to the end.
    it("does not release the wheel's arm, so the wheel's own report detaches follow", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      result.current.noteReaderGesture(WHEEL_UP);
      fireNativeScroll(node);
      flushAnimationFrame();
      shim.setGeometry(node, { scrollTop: 700 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // A movable wheel whose scroll never comes keeps its arm: strict-bottom
    // geometry that is not movement never releases it, however long it
    // takes. The next reader input ends it.
    it("a wheel whose scroll never comes keeps its arm until the next reader input", () => {
      const { node, listRef, result } = followingAtStrictBottom();

      result.current.noteReaderGesture(WHEEL_UP);
      for (let frame = 0; frame < 10; frame += 1) {
        fireNativeScroll(node);
        flushAnimationFrame();
      }
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));

      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("no number of frames lets a movable wheel's arm go before its scroll", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      result.current.noteReaderGesture(WHEEL_UP);
      for (let frame = 0; frame < 10; frame += 1) {
        flushAnimationFrame();
        fireNativeScroll(node);
      }
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("a clamp to a lower end is not the wheel's movement", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      result.current.noteReaderGesture(WHEEL_UP);
      // The end pad drops: the offset clamps with the end and stays at it.
      shim.setGeometry(node, { scrollHeight: 1436, scrollTop: 936 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 836 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // The tail moving away from a reader whose wheel up has not reported is
    // the reader leaving it: the wheel's movement may come later, or the end
    // may have come up to absorb it, and no report tells the two apart. Their
    // scroll-up holds; the tail does not drag them.
    it("tail growth after a wheel up whose end came up to absorb it is the reader's departure", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollHeight: 1450, scrollTop: 950 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // No report has followed the wheel when the tail grows away from them:
    // its scroll is still to come, and would read as layout. The end coming
    // back to meet them, with no turn running, is the list's, and the wheel's
    // report is not corrected. It is the list's after that report too.
    it("a reader departed ahead of any report of their wheel's stays held when the end comes back to meet them, before that report and after it", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();
      fireNativeScroll(node);

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      flushAnimationFrame();
      flushAnimationFrame();

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(960);

      shim.setGeometry(node, { scrollHeight: 1460 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1560 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(960);
    });

    // The turn resting before that report changes nothing: the report is
    // still owed, and following them would correct it back to the end.
    it("a reader departed ahead of any report of their wheel's stays held at the turn's rest, and the wheel's report leaves them free", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();
      fireNativeScroll(node);

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);

      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      flushAnimationFrame();
      flushAnimationFrame();

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(960);
    });

    // The wheel's report already came, absorbed at the end: the end coming
    // back to meet them at rest is still the list's, and the tail's next
    // growth leaves them.
    it("a reader the tail departed after their absorbed wheel's report stays detached when the end comes back to meet them at rest", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollHeight: 1450, scrollTop: 950 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollHeight: 1450 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(950);
    });

    // Turn rest alone supplies no rendered-tail proof.
    it("keeps an absorbed wheel's reader detached at rest without proof", () => {
      const { node, onFollowIntentChange, result } = followingAtStrictBottom();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollHeight: 1450, scrollTop: 950 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1450 });
      result.current.followEndIfPermitted();
      result.current.reconcileTurnAtRest();

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
    });

    // A pan between a correction's frames, which its validating read saw
    // before the pan's report, which is still to come: the turn's rest leaves
    // them held, so the tail's growth then does not pull them.
    it("a pan a correction's read published ahead of its report stays held through the turn's rest at the end, and is not pulled", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();
      fireNativeScroll(node);

      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      shim.setGeometry(node, { scrollTop: 900 });
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollHeight: 1400 });
      result.current.followEndIfPermitted();
      result.current.reconcileTurnAtRest();
      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      flushAnimationFrame();

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(node.scrollTop).toBe(900);
    });

    // A pad drop clamps the view past where the wheel will take it before
    // the wheel's frame lands. The clamp is not the wheel: its own report
    // follows, and nothing in between is corrected.
    it("a clamp past the wheel's target is not corrected before the wheel's own report", () => {
      const { node, listRef, onFollowIntentChange } = followingAtStrictBottom();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1444, scrollTop: 944 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 904 });
      fireNativeScroll(node);

      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("a wheel the end absorbed, with no growth, neither departs nor writes", () => {
      const { node, listRef, onFollowIntentChange } = followingAtStrictBottom();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollHeight: 1450, scrollTop: 950 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // Only a wheel (or the frame's relay of one) departs on growth. A gesture
    // noted directly (a key press) keeps the wait for its scroll.
    it("growth after a directly noted gesture waits for its scroll instead of departing", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      result.current.noteReaderGesture(WHEEL_UP);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("tail growth after a relayed frame gesture away from the end is the reader's departure", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      node.dispatchEvent(
        new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
          bubbles: true,
          detail: "away-from-end",
        }),
      );
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    describe("a wheel canceled by another listener", () => {
      function wheelUp(target: EventTarget): void {
        target.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: -120,
            bubbles: true,
            cancelable: true,
          }),
        );
      }

      // Control: a wheel nothing cancels is the reader's, so the tail growing
      // away from it is a departure and is not corrected.
      it("control: an uncanceled wheel is not corrected back to the tail", () => {
        const { node, listRef, onFollowIntentChange, result } =
          followingAtStrictBottom();

        wheelUp(node);
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();

        expect(listRef.scrollToEnd).not.toHaveBeenCalled();
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      });

      // A history swipe's opening tick is canceled by a document capture
      // listener before the transcript's own runs: it scrolls nothing, so it
      // is no reader gesture.
      it("a wheel canceled before the transcript's listener is no gesture", () => {
        const onReaderGesture = vi.fn();
        const node = shim.makeNode({
          scrollTop: 1000,
          scrollHeight: 1500,
          clientHeight: 500,
        });
        const listRef = makeFakeListRef(node);
        const { result } = renderHook(() =>
          useChatTimelineFollowLatch(listRef, true, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onReaderGesture,
          }),
        );
        const cancel = (event: Event): void => event.preventDefault();
        document.addEventListener("wheel", cancel, {
          capture: true,
          passive: false,
        });
        try {
          wheelUp(node);
        } finally {
          document.removeEventListener("wheel", cancel, { capture: true });
        }
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();

        expect(onReaderGesture).not.toHaveBeenCalled();
        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });

      // An ancestor's bubble-phase listener runs after the transcript's own:
      // the wheel was already armed, and the arm would wait for a scroll
      // that never comes.
      it("a wheel canceled after the transcript's listener leaves no arm", () => {
        const { node, listRef, result } = followingAtStrictBottom();
        const cancel = (event: Event): void => event.preventDefault();
        document.body.addEventListener("wheel", cancel, { passive: false });
        try {
          wheelUp(node);
        } finally {
          document.body.removeEventListener("wheel", cancel);
        }
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });
    });

    describe("a wheel over a nested scroller", () => {
      function mountWithNestedScroller(childScrollTop: number) {
        const node = shim.makeNode({
          scrollTop: 1000,
          scrollHeight: 1500,
          clientHeight: 500,
        });
        const child = shim.makeNode({
          scrollTop: childScrollTop,
          scrollHeight: 400,
          clientHeight: 100,
        });
        child.style.overflowY = "auto";
        node.appendChild(child);
        const listRef = makeFakeListRef(node);
        const onReaderGesture = vi.fn();
        const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
        const { result } = renderHook(() =>
          useChatTimelineFollowLatch(listRef, true, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onReaderGesture,
            onFollowIntentChange,
          }),
        );
        child.dispatchEvent(
          new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
        );
        return {
          node,
          child,
          listRef,
          onReaderGesture,
          onFollowIntentChange,
          result,
        };
      }

      it("is not a transcript gesture while the scroller has room to scroll up", () => {
        const { node, listRef, onReaderGesture, result } =
          mountWithNestedScroller(50);
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();

        expect(onReaderGesture).not.toHaveBeenCalled();
        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });

      // Control: the scroller's top edge cannot take an upward wheel, so the
      // browser chains it to the transcript, and the tail growing away from
      // that wheel is the reader's departure.
      it("control: is a transcript gesture once the scroller is at its top edge", () => {
        const { node, listRef, onReaderGesture, onFollowIntentChange, result } =
          mountWithNestedScroller(0);
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();

        expect(onReaderGesture).toHaveBeenCalledTimes(1);
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      });

      // Chrome latches a trackpad gesture to the scroller under it. Once that
      // scroller is at its edge the rest of the wheels move nothing, the
      // transcript included, and its one `scrollend` at the gesture's end is
      // all that says so. `scrollend` does not bubble, so the latch hears it
      // in the capture phase.
      it("a scrollend from the scroller the wheel was latched to ends the wait for a scroll", () => {
        const { node, child, listRef, result } = mountWithNestedScroller(0);

        child.dispatchEvent(new Event("scrollend"));
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });

      // The scrollend only stops the wait: the arm stays, so the reader's
      // later scroll off the end is still a departure.
      it("a scrollend does not drop the arm: a later report off the end still departs", async () => {
        const { node, child, listRef, onFollowIntentChange } =
          mountWithNestedScroller(0);

        // The scrollend itself corrects the growth the wait held back. At the
        // strict bottom it would release the arm instead.
        shim.setGeometry(node, { scrollHeight: 1700 });
        child.dispatchEvent(new Event("scrollend"));
        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
        // The correction it starts lands at the end and validates there,
        // with no scroll report to reconcile the arm.
        shim.setGeometry(node, { scrollTop: 1200 });
        await listRef.scrollToEnd.mock.results[0]?.value;
        flushAnimationFrame();
        flushAnimationFrame();
        shim.setGeometry(node, { scrollTop: 900 });
        fireNativeScroll(node);

        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      });

      // Control: with the wait still on, the tail growing away from the wheel
      // is a departure and writes nothing, where the latched scroller's
      // scrollend lets the same growth be corrected.
      it("control: a scrollend from a scroller the wheel was not over leaves the arm blocking", () => {
        const { node, listRef, onFollowIntentChange, result } =
          mountWithNestedScroller(0);
        const unrelated = shim.makeNode({
          scrollTop: 0,
          scrollHeight: 400,
          clientHeight: 100,
        });
        unrelated.style.overflowY = "auto";
        node.appendChild(unrelated);

        unrelated.dispatchEvent(new Event("scrollend"));
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();

        expect(listRef.scrollToEnd).not.toHaveBeenCalled();
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      });
    });

    // Chrome's smooth wheel scroll reports its first movement a frame or two
    // after the wheel handler. A strict-bottom report before then (a clamp, or
    // a correction's write) is not the wheel's, and the wheel's own report
    // must still read as the reader's.
    it("keeps the wheel's arm through a strict-bottom report a frame after it", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      result.current.noteReaderGesture(WHEEL_UP);
      flushAnimationFrame();
      fireNativeScroll(node);
      flushAnimationFrame();
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // Only the report of the wheel's own frame (a clamp) arrives before the
    // view moves; it is not movement, so it cannot release the arm.
    it("keeps the wheel's arm through two frames after a strict-bottom report in its own frame", () => {
      const { node, listRef, onFollowIntentChange } = followingAtStrictBottom();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      fireNativeScroll(node);
      flushAnimationFrame();
      flushAnimationFrame();
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });
  });

  describe("a reader whose departure the list's own clamp published", () => {
    const WHEEL_UP = {
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    } as const;
    // The list's own end, short of the DOM's by the temporary end pad.
    const LIST_END_SCROLL_TOP = 1000;
    const END_PAD_PX = 64;

    /** A following reader at the padded DOM end, where the correction landed.
     *  Their wheel's own scroll moves the view to the list's end and reports:
     *  that publishes the departure at that offset. */
    function departedAtPaddedEnd() {
      const node = shim.makeNode({
        scrollTop: LIST_END_SCROLL_TOP,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      shim.setGeometry(node, { scrollHeight: 1500 + END_PAD_PX });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(node.scrollTop).toBe(LIST_END_SCROLL_TOP + END_PAD_PX);

      result.current.noteReaderGesture(WHEEL_UP);
      shim.setGeometry(node, { scrollTop: LIST_END_SCROLL_TOP });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenCalledTimes(1);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      return { node, listRef, onFollowIntentChange, result };
    }

    // The pad dropping leaves the reader at the strict bottom with no scroll
    // report. That is the list's clamp, not the reader returning: taken as
    // that, the wheel's own report a moment later read as layout and was
    // corrected back to the tail.
    it("stays detached when the end pad drops under them, so the wheel's own report is not corrected", () => {
      const { node, listRef, onFollowIntentChange, result } =
        departedAtPaddedEnd();

      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      flushAnimationFrame();
      shim.setGeometry(node, { scrollTop: 700 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenCalledTimes(1);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(node.scrollTop).toBe(700);
    });

    it("rows grow back after the end met them idle: no pull", () => {
      const { node, listRef, onFollowIntentChange, result } =
        departedAtPaddedEnd();

      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      flushAnimationFrame();

      expect(onFollowIntentChange).toHaveBeenCalledTimes(1);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(node.scrollTop).toBe(LIST_END_SCROLL_TOP);
    });

    it("follows again at a strict bottom they return to after their wheel's report", () => {
      const { node, listRef, onFollowIntentChange, result } =
        departedAtPaddedEnd();

      shim.setGeometry(node, { scrollTop: 700, scrollHeight: 1500 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 1000 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });
  });

  describe("a reader the end pad's reset clamps onto the new end", () => {
    const WHEEL_UP = {
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    } as const;
    const PAD_PX = 56;
    const NOTCH_PX = 40;
    const END = 1000;

    /** A following reader whose correction landed at the padded end, then a
     *  wheel notch up published their departure. The pad then resets, and
     *  the browser clamps them onto the new end with a report there. */
    function clampedOntoNewEnd() {
      const node = shim.makeNode({
        scrollTop: END,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      shim.setGeometry(node, { scrollHeight: 1500 + PAD_PX });
      result.current.followEndIfPermitted();
      expect(node.scrollTop).toBe(END + PAD_PX);

      result.current.noteReaderGesture(WHEEL_UP);
      shim.setGeometry(node, { scrollTop: END + PAD_PX - NOTCH_PX });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // The pad resets; the offset clamps onto the new end.
      shim.setGeometry(node, { scrollHeight: 1500, scrollTop: END });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);
      listRef.scrollToEnd.mockClear();
      return { node, listRef, onFollowIntentChange, result };
    }

    it("M2: stays detached at the clamped offset, even as the end grows past them", () => {
      const { node, listRef, onFollowIntentChange, result } =
        clampedOntoNewEnd();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollHeight: 1528 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(END);
    });

    it("order B: remains held through the clamp and turn end without proof", () => {
      const { node, listRef, onFollowIntentChange, result } =
        clampedOntoNewEnd();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      result.current.reconcileTurnAtRest();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollHeight: 1528 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    // Following them would retire the wheel's arm, and its scroll, landing
    // after the turn's end, would read as the list's and be corrected.
    it("keeps a held reader detached whose wheel up is still awaiting its scroll when the turn ends", () => {
      const { node, listRef, onFollowIntentChange, result } =
        clampedOntoNewEnd();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      result.current.reconcileTurnAtRest();
      shim.setGeometry(node, { scrollTop: END - NOTCH_PX });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(END - NOTCH_PX);
    });

    it("control: a held reader away from the strict bottom stays detached when the turn ends", () => {
      const { node, onFollowIntentChange, result } = clampedOntoNewEnd();
      shim.setGeometry(node, { scrollTop: END - NOTCH_PX });

      result.current.reconcileTurnAtRest();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });
  });

  describe("wheels sharing one arm across the turn's end", () => {
    function followingWithTurn() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      return { node, listRef, onFollowIntentChange, result };
    }

    it("a wheel's scroll that lands after the turn-rest follow is the reader's departure, though an earlier report of the same wheels published it", () => {
      const harness = followingWithTurn();
      const { node, listRef, onFollowIntentChange, result } = harness;

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // The end comes up to the reader, which M2 holds while the turn runs.
      shim.setGeometry(node, { scrollHeight: 1460, scrollTop: 960 });
      listRef.scrollToEnd.mockClear();
      result.current.followEndIfPermitted();
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      result.current.reconcileTurnAtRest();

      // The second wheel's scroll lands away from the end.
      shim.setGeometry(node, { scrollTop: 920 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(920);
    });

    it("a smooth-scrolling wheel's later frame is the reader's departure, though an earlier frame published it and the turn-rest followed", () => {
      const harness = followingWithTurn();
      const { node, listRef, onFollowIntentChange, result } = harness;

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: 980 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // The end comes up to the reader as the second frame reports: the
      // strict-bottom report the turn holds them through.
      shim.setGeometry(node, { scrollHeight: 1460, scrollTop: 960 });
      fireNativeScroll(node);
      listRef.scrollToEnd.mockClear();
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      result.current.reconcileTurnAtRest();

      // The third frame of the same smooth scroll.
      shim.setGeometry(node, { scrollTop: 940 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(940);
    });

    it("a smooth wheel's later frame is the reader's departure after the end came up to them mid-turn", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingWithTurn();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: 980 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      // The report moved off the published departure: the hold is cleared.
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);

      shim.setGeometry(node, { scrollHeight: 1460, scrollTop: 960 });
      fireNativeScroll(node);
      result.current.followEndIfPermitted();
      listRef.scrollToEnd.mockClear();

      shim.setGeometry(node, { scrollTop: 940 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(940);
    });

    it.each([false, true])(
      "a held reader's wheel down at the strict bottom follows them (list settling: %s)",
      (settling) => {
        let reattachSuppressed = false;
        const node = shim.makeNode({
          scrollTop: 1000,
          scrollHeight: 1500,
          clientHeight: 500,
        });
        const listRef = makeFakeListRef(node);
        const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
        const { result } = renderHook(() =>
          useChatTimelineFollowLatch(listRef, true, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onFollowIntentChange,
            isReattachSuppressed: () => reattachSuppressed,
            isTailOutsideList: undefined,
            onReaderContact: undefined,
          }),
        );
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
        shim.setGeometry(node, { scrollTop: 960 });
        fireNativeScroll(node);
        shim.setGeometry(node, { scrollHeight: 1460, scrollTop: 960 });
        result.current.followEndIfPermitted();
        fireNativeScroll(node);
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
        listRef.scrollToEnd.mockClear();

        reattachSuppressed = settling;
        node.dispatchEvent(
          new WheelEvent("wheel", { deltaY: 40, bubbles: true }),
        );
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      },
    );
  });

  describe("a held reader's scroll that an announced write or a maintenance read overtakes", () => {
    /** A reader stays detached when the end comes up without proof. */
    function detachedAfterTurnRest() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1460, scrollTop: 960 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);
      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      return { node, listRef, onFollowIntentChange, onReaderGesture, result };
    }

    it("a late wheel scroll is not corrected after an unproven turn rest", () => {
      const { node, listRef, onFollowIntentChange, result } =
        detachedAfterTurnRest();

      // The second wheel's scroll lands; its report has not been delivered.
      shim.setGeometry(node, { scrollTop: 920 });
      // A row above the view measures 30 larger and the list adjusts.
      shim.setGeometry(node, { scrollHeight: 1490 });
      moveChatTimelineScroller(node, 950, () =>
        shim.setGeometry(node, { scrollTop: 950 }),
      );
      listRef.scrollToEnd.mockClear();
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(950);
    });

    // Control: with no wheel scroll the adjust brings the reader to the end.
    it("control: an announced adjust does not itself grant follow", () => {
      const { node, listRef, onFollowIntentChange, onReaderGesture, result } =
        detachedAfterTurnRest();
      onFollowIntentChange.mockClear();
      onReaderGesture.mockClear();

      shim.setGeometry(node, { scrollHeight: 1490 });
      moveChatTimelineScroller(node, 990, () =>
        shim.setGeometry(node, { scrollTop: 990 }),
      );
      listRef.scrollToEnd.mockClear();
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(onReaderGesture).not.toHaveBeenCalled();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("a departure offset that an announced write moved still holds the end pad's clamp, so the wheel's scroll stays the reader's", () => {
      const node = shim.makeNode({
        scrollTop: 1056,
        scrollHeight: 1556,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // A row above the view grows 30 and the list's adjust moves them.
      shim.setGeometry(node, { scrollHeight: 1630 });
      moveChatTimelineScroller(node, 1086, () =>
        shim.setGeometry(node, { scrollTop: 1086 }),
      );
      fireNativeScroll(node);

      // The end pad resets and the browser clamps them onto the new end.
      shim.setGeometry(node, { scrollHeight: 1574, scrollTop: 1074 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      // The wheel's scroll lands.
      listRef.scrollToEnd.mockClear();
      shim.setGeometry(node, { scrollTop: 1034 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(1034);
    });

    it("a wheel's scroll that lands after the clamp and the tail's growth is the reader's, though the correction's frames come after it", () => {
      const node = shim.makeNode({
        scrollTop: 1056,
        scrollHeight: 1556,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1630 });
      moveChatTimelineScroller(node, 1086, () =>
        shim.setGeometry(node, { scrollTop: 1086 }),
      );
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1574, scrollTop: 1074 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      // The tail grows again while the turn runs.
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();

      // The wheel's scroll lands, unreported.
      const landedAt = node.scrollTop - 40;
      shim.setGeometry(node, { scrollTop: landedAt });
      listRef.scrollToEnd.mockClear();
      flushAnimationFrame();
      flushAnimationFrame();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(landedAt);
    });

    it("keeps a late wheel scroll after a pad reset and unproven turn rest", () => {
      const node = shim.makeNode({
        scrollTop: 1056,
        scrollHeight: 1556,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      // The first wheel's report lands inside the pad.
      shim.setGeometry(node, { scrollTop: 1016 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // The pad resets and the browser clamps the view onto the unpadded end.
      shim.setGeometry(node, { scrollHeight: 1500, scrollTop: 1000 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      onReaderGesture.mockClear();

      // The second wheel's scroll lands, unreported. A row in view then
      // measures larger, below the edge, and the maintain call reads the view.
      shim.setGeometry(node, { scrollTop: 960 });
      shim.setGeometry(node, { scrollHeight: 1530 });
      listRef.scrollToEnd.mockClear();
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(960);
    });
  });

  describe("a free reader at the strict bottom whose wheel up awaits its scroll", () => {
    it("stays free through a maintain read, growth and the list's held end command, and the wheel's scroll is the reader's", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeHeldCommandListRef(node, shim);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      // The restore holds the free reader off the end it was restored onto.
      let restoreHolds = true;
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
          isReattachSuppressed: () => restoreHolds,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      // The restore settles; a resize maintain read at the strict bottom
      // comes before the wheel's report.
      restoreHolds = false;
      result.current.followEndIfPermitted();
      // The tail grows.
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();

      // The wheel's scroll lands, unreported; then the list's held end
      // command, if one was issued, lands.
      const landedAt = node.scrollTop - 40;
      shim.setGeometry(node, { scrollTop: landedAt });
      listRef.settle();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(node.scrollTop).toBe(landedAt);
    });

    function freeShortOfEndWithWheelDown() {
      const node = shim.makeNode({
        scrollTop: 900,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
      return { node, onFollowIntentChange, result };
    }

    it("follows a reader whose wheel down scrolls them onto the end", () => {
      const { node, onFollowIntentChange } = freeShortOfEndWithWheelDown();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("does not attribute an indistinguishable later offset to a short wheel", () => {
      const { node, onFollowIntentChange } = freeShortOfEndWithWheelDown();
      shim.setGeometry(node, { scrollTop: 850 });
      fireNativeScroll(node);
      // The later report may be a layout write; it has no input attribution.
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      node.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 40, bubbles: true }),
      );
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("does not follow a short wheel when shrinking content brings the end up", () => {
      const { node, onFollowIntentChange, result } =
        freeShortOfEndWithWheelDown();

      shim.setGeometry(node, { scrollHeight: 1400 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("follows when viewport growth meets the end the reader aimed for", () => {
      const { node, onFollowIntentChange, result } =
        freeShortOfEndWithWheelDown();
      shim.setGeometry(node, { clientHeight: 600 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });
  });

  describe("a held reader the pad's clamp holds, whose wheel's report landed", () => {
    it("stays detached at turn rest and through later growth without proof", () => {
      const node = shim.makeNode({
        scrollTop: 1056,
        scrollHeight: 1556,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );

      // The wheel's report inside the pad publishes the departure and spends
      // the wheel's arm.
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: 1016 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // The pad resets and the browser clamps them onto the unpadded end.
      shim.setGeometry(node, { scrollHeight: 1500, scrollTop: 1000 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      listRef.scrollToEnd.mockClear();
      shim.setGeometry(node, { scrollHeight: 1528 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });
  });

  describe("a following reader whose wheel up is absorbed at the strict bottom", () => {
    it("ends free with the pill: the departure is published to the reader gesture before follow goes false", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );

      // The wheel up moves nothing: no report follows it.
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      expect(
        Math.min(...onReaderGesture.mock.invocationCallOrder),
      ).toBeLessThan(
        Math.max(...onFollowIntentChange.mock.invocationCallOrder),
      );
    });
  });

  describe("a following reader whose view is read outside a scroll report", () => {
    function followingAtLiveEnd() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );
      fireNativeScroll(node);
      return { node, listRef, onFollowIntentChange, onReaderGesture, result };
    }

    function expectStillFollowing(mounted: {
      readonly onFollowIntentChange: Mock<(follow: boolean) => void>;
      readonly onReaderGesture: Mock;
    }): void {
      expect(mounted.onReaderGesture).not.toHaveBeenCalled();
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(false);
    }

    it("departs when their scroll lands between a correction's frames, unreported", () => {
      const { node, listRef, onFollowIntentChange, onReaderGesture, result } =
        followingAtLiveEnd();

      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(node.scrollTop).toBe(1200);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);

      // 40 up from the end; no input event and no report.
      shim.setGeometry(node, { scrollTop: 1160 });
      flushAnimationFrame();
      flushAnimationFrame();

      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      expect(onReaderGesture).toHaveBeenCalledWith({
        direction: "away-from-end",
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
        viewportCanAnswer: true,
      });
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(node.scrollTop).toBe(1160);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("keeps following through an announced adjust the list made with no reader input", () => {
      const mounted = followingAtLiveEnd();

      shim.setGeometry(mounted.node, { scrollHeight: 1530 });
      moveChatTimelineScroller(mounted.node, 1030, () =>
        shim.setGeometry(mounted.node, { scrollTop: 1030 }),
      );
      mounted.result.current.followEndIfPermitted();

      expectStillFollowing(mounted);
    });

    it("keeps following when the browser clamped the view onto a lower end", () => {
      const mounted = followingAtLiveEnd();

      shim.setGeometry(mounted.node, { scrollHeight: 1460, scrollTop: 960 });
      mounted.result.current.followEndIfPermitted();

      expectStillFollowing(mounted);
    });

    it("keeps following through a correction's own write, reissuing the end for growth below it", () => {
      const mounted = followingAtLiveEnd();

      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      mounted.result.current.followEndIfPermitted();
      shim.setGeometry(mounted.node, { scrollHeight: 1750 });
      flushAnimationFrame();
      flushAnimationFrame();

      expectStillFollowing(mounted);
      expect(mounted.node.scrollTop).toBe(1250);
    });

    it("keeps following through growth above the view that nothing announced, correcting to the end", () => {
      const mounted = followingAtLiveEnd();

      shim.setGeometry(mounted.node, { scrollHeight: 1560 });
      mounted.result.current.followEndIfPermitted();

      expectStillFollowing(mounted);
      expect(mounted.node.scrollTop).toBe(1060);
    });

    it("keeps following when an announced write reads back rounded and the next report jitters within the epsilon", () => {
      const mounted = followingAtLiveEnd();

      shim.setGeometry(mounted.node, { scrollHeight: 1530 });
      // The write asks for 1029.6; the browser reads back 1030.
      moveChatTimelineScroller(mounted.node, Math.round(1029.6), () =>
        shim.setGeometry(mounted.node, { scrollTop: Math.round(1029.6) }),
      );
      mounted.result.current.followEndIfPermitted();
      shim.setGeometry(mounted.node, { scrollTop: 1029.4 });
      fireNativeScroll(mounted.node);

      expectStillFollowing(mounted);
    });
  });

  interface ElementLayout {
    /** Offset in the list's content, so its screen top is this minus the
     *  node's scrollTop. */
    offset: number;
    height: number;
  }

  /** The one laid-out DOM the latch reads: jsdom has no layout, so every
   *  element's rect comes from an offset in the list's content, and screen
   *  tops follow `scrollTop`. Both the edge fixture and the tail-block
   *  fixture are built on this, so there is never a second content
   *  container for `:scope > .legend-list-content-container` to pick from. */
  function installContentLayout(node: HTMLDivElement): {
    readonly content: HTMLDivElement;
    readonly place: (element: Element, layout: ElementLayout) => ElementLayout;
  } {
    const content = document.createElement("div");
    content.className = "legend-list-content-container";
    node.appendChild(content);
    const layouts = new Map<Element, ElementLayout>([
      [content, { offset: 0, height: node.scrollHeight }],
    ]);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element): DOMRect {
        const layout = layouts.get(this);
        let top = 0;
        let height = 0;
        if (this === node) {
          height = node.clientHeight;
        } else if (layout !== undefined) {
          top = layout.offset - node.scrollTop;
          height = layout.height;
        }
        return {
          x: 0,
          y: top,
          top,
          left: 0,
          width: 0,
          height,
          bottom: top + height,
          right: 0,
          toJSON: () => ({}),
        };
      },
    );
    return {
      content,
      place: (element, layout) => {
        layouts.set(element, layout);
        return layout;
      },
    };
  }

  /** Gives the node a real edge: a row that spans the node's top edge, and an
   *  element inside it that crosses the edge. */
  function installEdgeLayout(node: HTMLDivElement): (offset: number) => void {
    const { content, place } = installContentLayout(node);
    const row = document.createElement("div");
    const edgeElement = document.createElement("div");
    row.appendChild(edgeElement);
    content.appendChild(row);
    place(row, { offset: 900, height: 400 });
    const edgeLayout = place(edgeElement, { offset: 1000, height: 100 });
    return (offset) => {
      edgeLayout.offset = offset;
    };
  }

  /** The transcript's last row as the app really renders one: a markdown
   *  body holding an image and, after it, the trailing paragraph the reader
   *  was thrown at. Below the row sit the list's end inset and a footer,
   *  which are in the content container but are not data rows. */
  function installTailBlockLayout(
    node: HTMLDivElement,
    listRef: FakeListRef,
  ): {
    readonly growImage: (by: number) => void;
    readonly appendBlock: (text: string, height: number) => void;
    readonly streamIntoTail: (text: string) => void;
    readonly remountTail: () => void;
    readonly recycleTail: (text: string, by: number) => void;
  } {
    const { content, place } = installContentLayout(node);
    const row = document.createElement("div");
    // A markdown body lays its children out in its own place, so it has no
    // box: the latch has to look through it, as the list does.
    const body = document.createElement("div");
    const image = document.createElement("img");
    const paragraph = document.createElement("p");
    paragraph.textContent = "the last words the reader was looking at";
    body.append(image, paragraph);
    row.appendChild(body);
    content.appendChild(row);
    const rowLayout = place(row, { offset: 1000, height: 500 });
    place(body, { offset: 1000, height: 0 });
    const imageLayout = place(image, { offset: 1000, height: 300 });
    const paragraphLayout = place(paragraph, { offset: 1300, height: 200 });
    // The end inset and footer are outside the data rows.
    for (const [offset, height] of [
      [1500, 40],
      [1540, 60],
    ]) {
      const below = document.createElement("div");
      content.appendChild(below);
      place(below, { offset, height });
    }
    listRef.setRowElement(FAKE_LAST_ROW_KEY, row);
    const lastBlock = (): ElementLayout => paragraphLayout;
    return {
      growImage: (by) => {
        imageLayout.height += by;
        lastBlock().offset += by;
        rowLayout.height += by;
      },
      appendBlock: (text, height) => {
        const block = document.createElement("p");
        block.textContent = text;
        body.appendChild(block);
        place(block, {
          offset: lastBlock().offset + lastBlock().height,
          height,
        });
        rowLayout.height += height;
      },
      streamIntoTail: (text) => {
        paragraph.textContent = `${paragraph.textContent}${text}`;
        paragraphLayout.height += 20;
        rowLayout.height += 20;
      },
      recycleTail: (text, by) => {
        paragraph.textContent = text;
        paragraphLayout.offset += by;
      },
      remountTail: () => {
        const fresh = document.createElement("p");
        fresh.textContent = "a different message entirely";
        paragraph.replaceWith(fresh);
        place(fresh, { ...paragraphLayout });
      },
    };
  }

  describe("the end a wheel headed for, tracked by its own block", () => {
    it.each(["image", "row", "stream", "late image"] as const)(
      "a queued wheel reaches the old end after %s growth",
      (growth) => {
        const node = shim.makeNode({
          scrollTop: 700,
          scrollHeight: 1500,
          clientHeight: 500,
        });
        const listRef = makeFakeListRef(node);
        const layout =
          growth === "row" ? null : installTailBlockLayout(node, listRef);
        const onFollowIntentChange = vi.fn();
        const { result } = renderHook(() =>
          useChatTimelineFollowLatch(listRef, false, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onFollowIntentChange,
          }),
        );
        result.current.followEndIfPermitted();
        const wheel = queuedPixelWheel(300);
        if (layout === null) listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 60);
        else if (growth === "image") layout.growImage(60);
        else layout.streamIntoTail(" another line");
        shim.setGeometry(node, {
          scrollHeight: growth === "image" || growth === "row" ? 1560 : 1520,
        });
        result.current.followEndIfPermitted();
        if (growth === "late image" && layout) {
          // No maintenance read between the image resolving and dispatch.
          layout.growImage(60);
          shim.setGeometry(node, { scrollHeight: 1580 });
        }
        node.dispatchEvent(wheel);
        shim.setGeometry(node, { scrollTop: 1000 });
        fireNativeScroll(node);

        if (growth === "stream") {
          expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
        } else {
          expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
          expect(listRef.scrollToEnd).not.toHaveBeenCalled();
        }
      },
    );

    it.each([
      ["growth first", true],
      ["growth with the write", true],
      ["dispatch before the next read", true],
      ["travel between writes", true],
      ["short wheel", false],
      ["fresh wheel", false],
      ["fresh wheel after the write", false],
      ["uncompensated", false],
      ["list only", false],
      ["different shift", false],
      ["image inside the row", false],
      ["remounted block", false],
      ["remounted after read", false],
      ["dropped adjustment", false],
      ["rekeyed row", false],
      ["missing tail", false],
      ["app write", false],
      ["range clamp", false],
    ] as const)(
      "a queued wheel across a list adjustment: %s",
      (scenario, follows) => {
        const node = shim.makeNode({
          scrollTop: 880,
          scrollHeight: 1500,
          clientHeight: 500,
        });
        const listRef = makeFakeListRef(node);
        const layout = installTailBlockLayout(node, listRef);
        const onFollowIntentChange = vi.fn();
        const { result } = renderHook(() =>
          useChatTimelineFollowLatch(listRef, false, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onFollowIntentChange,
            isTailOutsideList: () => scenario === "missing tail",
          }),
        );
        result.current.followEndIfPermitted();
        fireNativeScroll(node);
        let wheel = queuedPixelWheel(scenario === "short wheel" ? 80 : 120);
        const freshWheel = (): WheelEvent => {
          const event = new WheelEvent("wheel", { deltaY: 120 });
          Object.defineProperty(event, "timeStamp", {
            value: performance.now(),
          });
          return event;
        };
        layout.streamIntoTail(" one more line");
        shim.setGeometry(node, { scrollHeight: 1520 });
        if (
          scenario !== "growth with the write" &&
          scenario !== "fresh wheel after the write"
        )
          result.current.followEndIfPermitted();
        if (scenario === "fresh wheel") wheel = freshWheel();

        const write = (from: number, delta: number): void => {
          const to = from + delta;
          shim.setGeometry(node, { scrollTop: to });
          node.dispatchEvent(
            new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
              detail: {
                from,
                to,
                intended: scenario === "dropped adjustment" ? to + 100 : to,
                fromEnd: 1420,
                source: scenario === "app write" ? "app" : "list",
                cause: scenario === "range clamp" ? "range" : "offset",
              },
            }),
          );
        };
        const adjustList = (): void => {
          const shift = scenario === "different shift" ? 440 : 400;
          layout.growImage(shift);
          if (scenario !== "image inside the row")
            listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + shift);
          shim.setGeometry(node, { scrollHeight: 1520 + shift });
          if (scenario === "travel between writes") {
            write(880, 150);
            // The native 120 px between the two list writes is the reader's.
            write(1150, 250);
          } else if (scenario !== "uncompensated") write(880, 400);
          if (scenario === "rekeyed row") {
            listRef.removeRow(FAKE_LAST_ROW_KEY);
            listRef.setRowTop("other", FAKE_LAST_ROW_TOP_PX + shift);
          }
        };
        adjustList();
        if (scenario === "fresh wheel after the write") wheel = freshWheel();
        if (scenario === "remounted block") layout.remountTail();
        if (
          scenario !== "dispatch before the next read" &&
          scenario !== "travel between writes"
        )
          result.current.followEndIfPermitted();
        if (scenario === "remounted after read") layout.remountTail();
        if (scenario === "dispatch before the next read")
          shim.setGeometry(node, { scrollTop: 1400 });
        node.dispatchEvent(wheel);
        if (scenario !== "list only")
          shim.setGeometry(node, {
            scrollTop:
              (scenario === "uncompensated" ? 880 : 1280) + wheel.deltaY,
          });
        fireNativeScroll(node);
        expect(
          onFollowIntentChange.mock.calls.some(([value]) => value === true),
        ).toBe(follows);
      },
    );

    for (const travel of [0, 80, 120]) {
      it(`follows only actual travel to the old end while the adjustment pad is up (${String(travel)} px)`, () => {
        const node = shim.makeNode({
          scrollTop: 31509,
          scrollHeight: 32209,
          clientHeight: 700,
        });
        const listRef = makeFakeListRef(node);
        const layout = installTailBlockLayout(node, listRef);
        const onFollowIntentChange = vi.fn();
        const { result } = renderHook(() =>
          useChatTimelineFollowLatch(listRef, true, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onFollowIntentChange,
          }),
        );
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
        shim.setGeometry(node, { scrollTop: 31389 });
        fireNativeScroll(node);
        // Observe the parked view after the reader has left follow mode.
        result.current.followEndIfPermitted();
        onFollowIntentChange.mockClear();
        const wheel = queuedPixelWheel(120);
        shim.setGeometry(node, { scrollHeight: 32237 });
        result.current.followEndIfPermitted();
        const content = node.querySelector<HTMLElement>(
          ".legend-list-content-container",
        );
        if (!content) throw new Error("missing list content");
        // Before row placement the pad just reaches the adjusted origin.
        // After placement it extends past the real end for one frame.
        content.style.paddingBottom = "5210.75px";
        listRef.setContentLength(37595.875);
        listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 5358.75);
        shim.setGeometry(node, { scrollHeight: 37448, scrollTop: 36748 });
        node.dispatchEvent(
          new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
            detail: {
              from: 31389,
              to: 36748,
              fromEnd: 36748,
              intended: 36747.75,
            },
          }),
        );
        result.current.followEndIfPermitted();
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
        layout.growImage(5358.75);
        shim.setGeometry(node, { scrollHeight: 42807 });
        result.current.followEndIfPermitted();
        node.dispatchEvent(wheel);
        content.style.paddingBottom = "";
        shim.setGeometry(node, {
          scrollHeight: 37596,
          scrollTop: 36748 + travel,
        });
        fireNativeScroll(node);
        expect(
          onFollowIntentChange.mock.calls.some(([value]) => value === true),
        ).toBe(travel === 120);
      });
    }

    function wheeledTowardTheEnd() {
      const node = shim.makeNode({
        scrollTop: 700,
        scrollHeight: 1600,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const layout = installTailBlockLayout(node, listRef);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
      // The image resolves to a taller aspect ratio below the view's top
      // edge. The row's top does not move and the list writes nothing, but
      // the paragraph the wheel headed for is 300 further down.
      layout.growImage(300);
      shim.setGeometry(node, { scrollHeight: 1900 });
      fireResizeObservers();
      return { node, listRef, onFollowIntentChange };
    }

    it("does not reattach a reader who stops where the growing image moved the tail from", () => {
      const { node, listRef, onFollowIntentChange } = wheeledTowardTheEnd();

      shim.setGeometry(node, { scrollTop: 1100 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("reattaches a reader who reaches where the growing image put the tail", () => {
      const { node, listRef, onFollowIntentChange } = wheeledTowardTheEnd();

      // The reply's chunk grows the tail past the reader before the report,
      // so only the end the wheel headed for can reattach them.
      shim.setGeometry(node, { scrollTop: 1400, scrollHeight: 1960 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });
  });

  describe("the end a lifted finger was thrown at, tracked by its own block", () => {
    /** `rendered`: the list has laid the last row out, so its tail block is
     *  there to capture. `measured`: the list has not rendered it now but
     *  has measured it before, so it knows its size. `unmeasured`: it has
     *  never measured it, so it knows only where it starts. */
    function liftedBelowTheEnd(tail: "rendered" | "measured" | "unmeasured") {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1600,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const layout = installTailBlockLayout(node, listRef);
      if (tail !== "rendered") {
        // A row past the one laid out, which the list has not rendered.
        listRef.setRowTop("unrendered-last-row", 1600);
        if (tail === "measured") listRef.setRowSize("unrendered-last-row", 300);
        listRef.setRenderedEnd(0);
      }
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      // The finger drags away from the end and flings back toward it.
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 400);
      shim.setGeometry(node, { scrollTop: 800 });
      fireNativeScroll(node);
      fireTouch(node, "touchend", 400);
      fireTouch(node, "touchstart", 400);
      fireTouch(node, "touchmove", 300);
      shim.setGeometry(node, { scrollTop: 860 });
      fireNativeScroll(node);
      fireTouch(node, "touchend", 300);
      flushAnimationFrame();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      listRef.scrollToEnd.mockClear();
      return { node, listRef, layout, onFollowIntentChange };
    }

    it("does not follow a fling that stops where an image growing above the tail has moved the end from", () => {
      const { node, listRef, layout, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      // The image resolves to a taller aspect ratio below the view's top
      // edge. The row's top does not move and the list writes nothing, but
      // the paragraph the finger was thrown at is 60 further down.
      layout.growImage(60);
      shim.setGeometry(node, { scrollHeight: 1660 });
      fireResizeObservers();
      shim.setGeometry(node, { scrollTop: 1100 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: a fling that carries on to where the growing image put the tail arrives", () => {
      const { node, listRef, layout, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      layout.growImage(60);
      shim.setGeometry(node, { scrollHeight: 1660 });
      fireResizeObservers();
      // The reply's chunk grows the tail past it before the report, so only
      // the momentum can follow.
      shim.setGeometry(node, { scrollTop: 1160 });
      shim.setGeometry(node, { scrollHeight: 1760 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("control: streaming into the tail paragraph still arrives at the end it was thrown at", () => {
      const { node, listRef, layout, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      // The reply streams on into the same paragraph. It grows downward, so
      // where it starts - the content the finger was thrown at - stands.
      layout.streamIntoTail(" and then some more of the same reply");
      shim.setGeometry(node, { scrollHeight: 1620 });
      fireResizeObservers();
      shim.setGeometry(node, { scrollTop: 1100 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("keeps answering when the reply streams a token into a tail paragraph shorter than the head", () => {
      const { node, listRef, layout, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      // The paragraph the finger was thrown at is 40 characters, under the
      // head's 64, so the next token extends the head the lift recorded.
      // The block goes on answering, and it says the end has moved 60 past
      // where this fling stops.
      layout.growImage(60);
      layout.streamIntoTail(" and a little");
      shim.setGeometry(node, { scrollHeight: 1680 });
      fireResizeObservers();
      shim.setGeometry(node, { scrollTop: 1100 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: a block appended after the tail still arrives at the end it was thrown at", () => {
      const { node, listRef, layout, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      layout.appendBlock("a second paragraph the reply went on to write", 80);
      shim.setGeometry(node, { scrollHeight: 1680 });
      fireResizeObservers();
      shim.setGeometry(node, { scrollTop: 1100 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("falls back to the row when the list has re-mounted the tail block", () => {
      const { node, listRef, layout, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      // The list reuses the row for other content. The recorded block is
      // gone, so its movement says nothing, and the row's shift answers
      // instead - here zero, so the end stands where it was thrown at.
      layout.remountTail();
      fireResizeObservers();
      // The tail grows past them before the report, so the strict bottom
      // cannot be what follows them.
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1700 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("falls back to the row when the list has reused the tail block for other content", () => {
      const { node, listRef, layout, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      // The element stays, so nothing about it is gone - but the list has
      // put a different message in it, standing somewhere else, and where
      // that has moved to says nothing about the content this fling was
      // thrown at.
      layout.recycleTail("a different message in the same element", 200);
      fireResizeObservers();
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1700 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("follows a fling to an end whose measured row is still that size", () => {
      // The list named no container for the row it had not rendered, so no
      // tail block was captured - but it had measured that row before, so
      // there is a size the lift could read. It is still that size, so
      // nothing grew inside it, and the row's own shift answers as always.
      const { node, listRef, onFollowIntentChange } =
        liftedBelowTheEnd("measured");

      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1700 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("does not follow a fling whose last row the list had never measured", () => {
      // The list knows where this row starts and nothing about how tall it
      // is, so there is no size for the lift to read. Its first
      // measurement is not evidence that nothing grew, it is the first
      // evidence of anything at all, so the end is unreadable and the
      // fling is not carried to it - whatever that measurement turns out
      // to be, the row's own estimate included.
      const { node, listRef, onFollowIntentChange } =
        liftedBelowTheEnd("unmeasured");

      listRef.setRenderedEnd(1);
      listRef.setRowSize("unrendered-last-row", 300);
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1700 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow a fling whose unrendered last row changed size after the lift", () => {
      // The model's 19-state order: the row becomes renderable mid-fling
      // and grows, and the row's top does not move. Whether that growth
      // fell above the reply's final paragraph, moving the end, or into
      // that paragraph, which leaves the end where it was, the list reports
      // only the one size - so the end moved by an amount nothing can read
      // back, and the fling is not carried to it.
      const { node, listRef, onFollowIntentChange } =
        liftedBelowTheEnd("measured");

      listRef.setRenderedEnd(1);
      listRef.setRowSize("unrendered-last-row", 360);
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1760 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow it when that row grew before any observation read it", () => {
      // The neighbouring order, which capturing the block at the first
      // observation would not have caught: the growth lands before any
      // read, so the first look already sees the grown row.
      const { node, listRef, onFollowIntentChange } =
        liftedBelowTheEnd("measured");

      listRef.setRowSize("unrendered-last-row", 360);
      listRef.setRenderedEnd(1);
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1760 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow it when a row was appended below the row the lift read", () => {
      // The transcript now ends with content this fling was never thrown
      // at, so the list's last row is no longer the one whose size the lift
      // recorded, and nothing left reads back what that row did. The
      // appended row being the same size as the one the lift read is no
      // answer: it is a different row.
      const { node, listRef, onFollowIntentChange } =
        liftedBelowTheEnd("measured");

      listRef.setRowTop("appended-row", 1900);
      listRef.setRowSize("appended-row", 300);
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 2200 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow when the row the lift read is still there but no longer last", () => {
      // The list drops a row above and appends one below, so the count is
      // what it was and the row the lift read is still present - but the
      // transcript now ends past it. Sizing whichever row stands last
      // would size a row this gesture was never thrown at, and the two
      // being the same size is a coincidence, not an answer.
      const { node, listRef, onFollowIntentChange } =
        liftedBelowTheEnd("measured");

      listRef.removeRow(FAKE_LAST_ROW_KEY);
      listRef.setRowTop("appended-row", 1900);
      listRef.setRowSize("appended-row", 300);
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 2200 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not follow a row that goes back to the size the lift read", () => {
      // A block collapsed and reopened. The end moved by an amount nothing
      // could read back while it was away, and it does not become readable
      // again because the number returned: once this gesture's end cannot
      // be placed, it is not placed again.
      const { node, listRef, onFollowIntentChange } =
        liftedBelowTheEnd("measured");

      listRef.setRowSize("unrendered-last-row", 360);
      shim.setGeometry(node, { scrollTop: 1040, scrollHeight: 1760 });
      fireResizeObservers();
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      listRef.setRowSize("unrendered-last-row", 300);
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1700 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: a reader whose last row the lift did render is not held by its size", () => {
      // The near reader. Their end is tracked by its own block, so a row
      // growing below the tail - the reply streaming on - never reaches
      // the size check at all.
      const { node, listRef, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      listRef.setRowSize(FAKE_LAST_ROW_KEY, 980);
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1700 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalled();
    });

    it("declines when the list has re-mounted the tail block and replaced the rows too", () => {
      const { node, listRef, layout, onFollowIntentChange } =
        liftedBelowTheEnd("rendered");

      // Neither the block nor the row can say what the list moved.
      layout.remountTail();
      listRef.removeRow(FAKE_LAST_ROW_KEY);
      listRef.setRowTop("rechunked-row", 300);
      listRef.setRowTop("rechunked-last-row", 700);
      fireResizeObservers();
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1700 });
      fireResizeObservers();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });
  });

  describe("a following reader's finger toward the end while the stream grows", () => {
    const TAIL_ROW_KEY = "tail-row";

    function mountWithFinger(
      initialScrollAtEnd: boolean,
      isCorrectionSuppressed: (() => boolean) | undefined,
      withTailRow: boolean,
    ) {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const moveEdgeElement = installEdgeLayout(node);
      const listRef = makeFakeListRef(node);
      // The first row below the viewport's top edge at contact; without it,
      // the last row spans the whole view.
      if (withTailRow) listRef.setRowTop(TAIL_ROW_KEY, 1200);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, initialScrollAtEnd, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
          isCorrectionSuppressed,
        }),
      );
      fireTouch(node, "touchstart", 300);
      // The stream grows the end under the held correction.
      shim.setGeometry(node, { scrollHeight: 1700 });
      return {
        node,
        listRef,
        moveEdgeElement,
        onFollowIntentChange,
        onReaderGesture,
        result,
      };
    }

    it("N1: a report toward the end does not detach them, and the lift reaches the tail", () => {
      const { node, listRef, onFollowIntentChange, onReaderGesture } =
        mountWithFinger(true, undefined, true);

      shim.setGeometry(node, { scrollTop: 1030 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(onReaderGesture).not.toHaveBeenCalled();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();

      fireTouch(node, "touchend", 300);

      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(node.scrollTop).toBe(1200);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    });

    it("N1: movement toward the end that never reports before the lift reaches the tail at the lift", () => {
      const { node, listRef, onFollowIntentChange, onReaderGesture } =
        mountWithFinger(true, undefined, true);

      shim.setGeometry(node, { scrollTop: 1030 });
      fireTouch(node, "touchend", 300);

      expect(node.scrollTop).toBe(1200);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(onReaderGesture).not.toHaveBeenCalled();
    });

    // The list compensates growth above the view by moving scrollTop with
    // the rows: the view's net movement against the reference row, and the
    // edge element's rise on screen, are the finger's, and here it is away
    // from the end.
    it("still detaches a finger away from the end whose scrollTop the list moved toward it", () => {
      const {
        node,
        listRef,
        moveEdgeElement,
        onFollowIntentChange,
        onReaderGesture,
      } = mountWithFinger(true, undefined, true);

      // Rows above grew by 100: the reference row and the edge element,
      // below the growth, moved with them. scrollTop is +70 net (list +100,
      // finger -30), so the edge element sits 30 lower on screen.
      listRef.setRowTop(TAIL_ROW_KEY, 1300);
      moveEdgeElement(1100);
      shim.setGeometry(node, { scrollTop: 1070 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(onReaderGesture).toHaveBeenCalledTimes(1);
    });

    // One row spans the whole view and grows inside, above the edge element.
    // The list compensates scrollTop by the growth and the row's top does not
    // move, so the row measure alone reads a finger away by 30 as toward the
    // end; the edge element, held still by the compensation, sank on screen.
    it("still detaches a finger away from the end over a spanning row that grew above the edge", () => {
      const { node, moveEdgeElement, onFollowIntentChange, onReaderGesture } =
        mountWithFinger(true, undefined, false);

      moveEdgeElement(1050);
      shim.setGeometry(node, { scrollTop: 1020 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(onReaderGesture).toHaveBeenCalledTimes(1);
    });

    // Rows between the edge element and the reference row grew by 100 and
    // the list anchored the reference row: scrollTop is +100 and the row
    // moved with it, while the edge element, above the growth, did not. It
    // rose on screen, so the edge measure alone reads a finger away by 30 as
    // toward the end; the row measure nets the list's move out.
    it("still detaches a finger away from the end when the list anchored a row below the edge element", () => {
      const { node, listRef, onFollowIntentChange, onReaderGesture } =
        mountWithFinger(true, undefined, true);

      listRef.setRowTop(TAIL_ROW_KEY, 1300);
      shim.setGeometry(node, { scrollTop: 1070 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(onReaderGesture).toHaveBeenCalledTimes(1);
    });

    // Each report is measured from the last one the finger moved toward the
    // end, not from the contact: a reversal stays net toward the end of the
    // contact offset, and is the reader leaving all the same.
    it("detaches a finger that reverses away from the end, though it is still past the contact offset", () => {
      const { node, listRef, onFollowIntentChange, onReaderGesture } =
        mountWithFinger(true, undefined, true);

      shim.setGeometry(node, { scrollTop: 1060 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);

      shim.setGeometry(node, { scrollTop: 1040 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      fireTouch(node, "touchend", 300);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(1040);
    });

    it("decides at the lift a reversal back to the contact offset whose report has not arrived", () => {
      const { node, listRef, onFollowIntentChange, onReaderGesture } =
        mountWithFinger(true, undefined, true);

      shim.setGeometry(node, { scrollTop: 1060 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 1000 });
      fireTouch(node, "touchend", 300);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(1000);
    });

    // Rows above grew by 100 after the finger's step toward the end: the list
    // moved scrollTop, the reference row and the edge element together, so
    // neither measure moved since that step.
    it("keeps the finger's step toward the end through a compensation reported after it", () => {
      const {
        node,
        listRef,
        moveEdgeElement,
        onFollowIntentChange,
        onReaderGesture,
      } = mountWithFinger(true, undefined, true);

      shim.setGeometry(node, { scrollTop: 1030 });
      fireNativeScroll(node);
      listRef.setRowTop(TAIL_ROW_KEY, 1300);
      moveEdgeElement(1100);
      shim.setGeometry(node, { scrollTop: 1130, scrollHeight: 1800 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(onReaderGesture).not.toHaveBeenCalled();
      fireTouch(node, "touchend", 300);
      expect(node.scrollTop).toBe(1300);
    });

    it("keeps a resting finger following through a compensation alone", () => {
      const {
        node,
        listRef,
        moveEdgeElement,
        onFollowIntentChange,
        onReaderGesture,
      } = mountWithFinger(true, undefined, true);

      listRef.setRowTop(TAIL_ROW_KEY, 1300);
      moveEdgeElement(1100);
      shim.setGeometry(node, { scrollTop: 1100, scrollHeight: 1800 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(onReaderGesture).not.toHaveBeenCalled();
      fireTouch(node, "touchend", 300);
      expect(node.scrollTop).toBe(1300);
    });

    it("publishes a departure when the reference row has gone, rather than reading it as toward the end", () => {
      const { node, listRef, onFollowIntentChange } = mountWithFinger(
        true,
        undefined,
        true,
      );

      listRef.removeRow(TAIL_ROW_KEY);
      shim.setGeometry(node, { scrollTop: 1030 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    // The exemption needs follow held: a detached reader's finger toward the
    // end is their reading position, published while a restore holds the
    // saved one.
    it("still publishes a detached reader's finger toward the end", () => {
      const { node, onReaderGesture } = mountWithFinger(
        false,
        () => true,
        true,
      );

      shim.setGeometry(node, { scrollTop: 1030 });
      fireNativeScroll(node);

      expect(onReaderGesture).toHaveBeenCalledTimes(1);
    });
  });

  describe("a resting finger whose view a strict-bottom read saw clamped", () => {
    const TAIL_ROW_KEY = "tail-row";

    /** A following reader with a finger resting at the end, a tail row as
     *  the reference row, and the end shrunk 40 under it: the browser clamped
     *  the view onto the new end, and a maintenance read saw that. */
    function fingerClampedOntoLowerEnd() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      installEdgeLayout(node);
      const listRef = makeFakeListRef(node);
      listRef.setRowTop(TAIL_ROW_KEY, 1200);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );
      fireTouch(node, "touchstart", 300);

      shim.setGeometry(node, { scrollHeight: 1460, scrollTop: 960 });
      result.current.followEndIfPermitted();
      // Before the clamp's report, the row in view grows 40: the end moves
      // past the view, and the rows below it shift with the growth.
      shim.setGeometry(node, { scrollHeight: 1500 });
      listRef.setRowTop(TAIL_ROW_KEY, 1240);
      return { node, onFollowIntentChange, onReaderGesture };
    }

    it("a clamp onto a lower end that a maintenance read saw is not the finger's, though the end moved again before its report", () => {
      const { node, onFollowIntentChange, onReaderGesture } =
        fingerClampedOntoLowerEnd();

      fireNativeScroll(node);

      expect(onReaderGesture).not.toHaveBeenCalled();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    });

    it("the finger's real pan away from the end after that clamp is still their departure", () => {
      const { node, onFollowIntentChange, onReaderGesture } =
        fingerClampedOntoLowerEnd();

      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);

      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    function detachedUnderFingerOnRecoveringList() {
      const node = shim.makeNode({
        scrollTop: 900,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isReattachSuppressed: () => true,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );
      fireTouch(node, "touchstart", 300);
      // The recovering list clamps the view onto the strict bottom.
      shim.setGeometry(node, { scrollHeight: 1400 });
      return { node, onFollowIntentChange, result };
    }

    it("a recovering list's clamp onto the strict bottom, seen by a read under a finger, is not the finger arriving", () => {
      const { onFollowIntentChange, result } =
        detachedUnderFingerOnRecoveringList();

      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });
  });

  describe("a write the list makes under a finger, which iOS lands after the lift", () => {
    // A following reader at the end with one report seen, so the latch knows
    // where the view should be.
    function followingWithLiveLedger() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );
      fireNativeScroll(node);
      return { node, listRef, onFollowIntentChange, onReaderGesture, result };
    }

    /** A row above re-measures 60 smaller and the list adjusts by -60. The
     *  finger is down, so iOS holds the write back: the announcement reads
     *  the old offset. */
    function announceHeldBackAdjust(node: HTMLDivElement): void {
      moveChatTimelineScroller(node, node.scrollTop - 60, () => {});
    }

    /** The held-back adjust lands after the lift, unannounced, while the
     *  stream has grown the end past the view. */
    function landHeldBackAdjust(node: HTMLDivElement): void {
      shim.setGeometry(node, {
        scrollHeight: node.scrollHeight - 60 + 100,
        scrollTop: node.scrollTop - 60,
      });
    }

    it("a tap's held-back adjust that lands after the lift is not the reader's pan", () => {
      const { node, onFollowIntentChange, onReaderGesture } =
        followingWithLiveLedger();

      fireTouch(node, "touchstart", 300);
      announceHeldBackAdjust(node);
      fireTouch(node, "touchend", 300);
      landHeldBackAdjust(node);
      fireNativeScroll(node);

      expect(onReaderGesture).not.toHaveBeenCalled();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    });

    it("a tap's held-back adjust that a read sees before its report is not the reader's pan", () => {
      const { node, onFollowIntentChange, onReaderGesture, result } =
        followingWithLiveLedger();

      fireTouch(node, "touchstart", 300);
      announceHeldBackAdjust(node);
      fireTouch(node, "touchend", 300);
      landHeldBackAdjust(node);
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      expect(onReaderGesture).not.toHaveBeenCalled();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    });

    it("a drag toward the end's held-back adjust that lands after the lift is not the reader's pan", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      installEdgeLayout(node);
      const listRef = makeFakeListRef(node);
      // The first row below the viewport's top edge at contact.
      listRef.setRowTop("tail-row", 1200);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );
      fireNativeScroll(node);

      fireTouch(node, "touchstart", 300);
      // The stream grows the end under the finger, which drags toward it.
      shim.setGeometry(node, { scrollHeight: 1700 });
      fireTouch(node, "touchmove", 260);
      shim.setGeometry(node, { scrollTop: 1030 });
      fireNativeScroll(node);
      announceHeldBackAdjust(node);
      fireTouch(node, "touchend", 260);
      landHeldBackAdjust(node);
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(onReaderGesture).not.toHaveBeenCalledWith(
        expect.objectContaining({ direction: "away-from-end" }),
      );
      expect(onReaderGesture).not.toHaveBeenCalledWith(
        expect.objectContaining({ direction: "indeterminate" }),
      );
    });

    it("a real pan after the landed adjust's report still departs", () => {
      const { node, onFollowIntentChange, onReaderGesture } =
        followingWithLiveLedger();

      fireTouch(node, "touchstart", 300);
      announceHeldBackAdjust(node);
      fireTouch(node, "touchend", 300);
      landHeldBackAdjust(node);
      fireNativeScroll(node);
      expect(onReaderGesture).not.toHaveBeenCalled();

      shim.setGeometry(node, { scrollTop: node.scrollTop - 50 });
      fireNativeScroll(node);

      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("a departure published in the contact stands where a held-back adjust landed it, so the end coming up to them is held while the turn runs", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);

      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 340);
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      announceHeldBackAdjust(node);
      fireTouch(node, "touchend", 340);

      // The adjust lands after the lift, and its report comes first.
      shim.setGeometry(node, { scrollTop: 890 });
      fireNativeScroll(node);
      // Then the end comes up to them.
      shim.setGeometry(node, { scrollHeight: 1390 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("with no write held back, a pan right after the lift still departs", () => {
      const { node, onFollowIntentChange, onReaderGesture } =
        followingWithLiveLedger();

      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchend", 300);
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node);

      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });
  });

  describe("a departed reader whose own scroll moves on away from the end", () => {
    function followingWithTurn() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );
      fireNativeScroll(node);
      return {
        node,
        listRef,
        onFollowIntentChange,
        onReaderGesture,
        result,
      };
    }

    // A later range and offset change after the announced write does not prove
    // a fresh reader arrival at the end.
    it("keeps a reader detached when an unproven move follows an announced write", () => {
      const { node, onFollowIntentChange, result } = followingWithTurn();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1400, scrollTop: 900 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1500 });
      moveChatTimelineScroller(node, 1000, () => {
        shim.setGeometry(node, { scrollTop: 1000 });
      });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollHeight: 1540, scrollTop: 1040 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    /** The end comes to the departed reader mid-turn, the tail then grows
     *  past them, and the turn rests with the end back on them. */
    function expectHeldAtRest(mounted: {
      readonly node: HTMLDivElement;
      readonly listRef: FakeListRef;
      readonly onFollowIntentChange: Mock<(follow: boolean) => void>;
      readonly result: { readonly current: ChatTimelineFollowLatch };
    }): void {
      const { node, listRef, onFollowIntentChange, result } = mounted;

      shim.setGeometry(node, { scrollHeight: 1420, scrollTop: 920 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      listRef.scrollToEnd.mockClear();
      shim.setGeometry(node, { scrollHeight: 1460 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(920);

      shim.setGeometry(node, { scrollHeight: 1420 });
      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    }

    it("a smooth wheel's second frame, farther up, leaves the departure held when the end comes to them mid-turn", () => {
      const mounted = followingWithTurn();
      const { node, onFollowIntentChange } = mounted;

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollTop: 920 });
      fireNativeScroll(node);

      expectHeldAtRest(mounted);
    });

    // A scrollbar drag arrives as silent reports with no input event, which
    // the unannounced-pan path publishes as the departure.
    it("a scrollbar drag's next report, farther up, leaves the departure held when the end comes to them mid-turn", () => {
      const mounted = followingWithTurn();
      const { node, onFollowIntentChange, onReaderGesture } = mounted;

      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollTop: 920 });
      fireNativeScroll(node);

      expectHeldAtRest(mounted);
    });

    // The turn's finish changes nothing for the end coming to them: they stay
    // detached, the pill showing, and the end growing back does not pull them.
    it("with the turn finished, the end meeting a reader a wheel report departed leaves them detached, and a regrowth does not pull them", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingWithTurn();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollHeight: 1460 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1560 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(960);
    });

    // A read sees the pan before its scroll event: the departure is published
    // ahead of that event, which the view's move makes sure comes. The turn's
    // rest leaves them held until then, so rows that grow before the event do
    // not pull them, and the event leaves them free.
    it("a pan a read published ahead of its scroll event stays held through the turn's rest at the end, is not pulled, and its event leaves them free", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingWithTurn();

      shim.setGeometry(node, { scrollTop: 960 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollHeight: 1460 });
      result.current.followEndIfPermitted();
      result.current.reconcileTurnAtRest();
      shim.setGeometry(node, { scrollHeight: 1560 });
      result.current.followEndIfPermitted();
      flushAnimationFrame();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      shim.setGeometry(node, { scrollTop: 920 });
      fireNativeScroll(node);

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(920);
    });

    // Their arrival ends the hold even while a restore holds the follow off:
    // the end then dropping under them mid-turn is not the end coming to a
    // held reader, and they follow once the restore lets them.
    it("a held reader's arrival a restore holds off still ends the hold, so a clamp mid-turn after it leaves them to follow", () => {
      let restoreHolds = false;
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isReattachSuppressed: () => restoreHolds,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );
      fireNativeScroll(node);
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      restoreHolds = true;
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 80 }));
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1440, scrollTop: 940 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      restoreHolds = false;
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    // A drag back toward the end, short of it, still leaves them departed,
    // from there: a pad reset that brings the end exactly to them mid-turn
    // is the list's, and the tail's growth after it does not pull them.
    it("a held reader's short drag stays held when the end pad resets onto them", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingWithTurn();

      shim.setGeometry(node, { scrollTop: 920 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);

      shim.setGeometry(node, { scrollHeight: 1460 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(960);

      shim.setGeometry(node, { scrollHeight: 1460 });
      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    // At fractional offsets (125% display scaling here), the list's write
    // that keeps the view on the end must carry a departure on the end to
    // exactly where it lands: its own report there is not their arrival.
    it("a held reader on the end that an announced write carries at fractional offsets stays held mid-turn", () => {
      const from = 2725.6;
      const to = 2799.2;
      const node = shim.makeNode({
        scrollTop: from + 40,
        scrollHeight: from + 540,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: from });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: from + 500 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);

      shim.setGeometry(node, { scrollHeight: to + 500 });
      moveChatTimelineScroller(node, to, () => {
        shim.setGeometry(node, { scrollTop: to });
      });
      fireNativeScroll(node);

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
    });

    // A slow approach's last step into the end can be under a pixel: still
    // past where their departure stood, so still theirs.
    it("a held reader's slow scroll reaching the end mid-turn in sub-pixel steps follows", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingWithTurn();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      for (const scrollTop of [980, 998.6, 999.4, 1000]) {
        shim.setGeometry(node, { scrollTop });
        fireNativeScroll(node);
      }
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);

      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    // Their own report at the strict bottom, past where the departure stood,
    // is them arriving: it follows, though the turn runs.
    it("guard: a held reader whose report reaches the strict bottom mid-turn follows", () => {
      const { node, onFollowIntentChange } = followingWithTurn();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    // Their arrival is seen by a read before its report, mid-turn: past where
    // their scroll toward the end moved the departure, it follows them.
    it("guard: a held reader's scroll toward the end, short of it, moves the departure there, and a read of their arrival follows", () => {
      const { node, onFollowIntentChange, result } = followingWithTurn();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollTop: 990 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollTop: 1000 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("guard: a reader whose scroll moved on, back at the end mid-turn, follows at a read that sees them there", () => {
      const { node, onFollowIntentChange, result } = followingWithTurn();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 920 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollTop: 1000 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });
  });

  describe("a wheel a nested scroller owned, departed by the tail ahead of a report that never comes", () => {
    function followingWithNestedScroller() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const nested = shim.makeNode({
        scrollTop: 0,
        scrollHeight: 400,
        clientHeight: 100,
      });
      nested.style.overflowY = "auto";
      node.appendChild(nested);
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      fireNativeScroll(node);
      return {
        node,
        nested,
        listRef,
        onFollowIntentChange,
        result,
      };
    }

    // The nested scroller at its top owns the gesture. Trackpad momentum
    // continues past the growth without moving the transcript.
    it("the turn's rest does not follow without proof after nested scrolling ends", () => {
      const { node, nested, listRef, onFollowIntentChange, result } =
        followingWithNestedScroller();

      nested.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
      );
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      nested.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
      );

      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      nested.dispatchEvent(new Event("scrollend"));
      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);

      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);

      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("with no turn running, the end meeting them after the nested scroller's scroll has ended leaves them detached", () => {
      const { node, nested, listRef, onFollowIntentChange, result } =
        followingWithNestedScroller();

      nested.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
      );
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      nested.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -120, bubbles: true }),
      );
      nested.dispatchEvent(new Event("scrollend"));
      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange.mock.calls).toEqual([[false]]);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });
  });

  describe("an end correction's write while the list pads its content end", () => {
    const PAD_PX = 80;

    function followingBeforeGrowth(input: {
      readonly padded: boolean;
      readonly contentLength: number;
      readonly scrollTop: number;
    }) {
      const node = shim.makeNode({
        scrollTop: input.scrollTop,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const content = document.createElement("div");
      content.className = "legend-list-content-container";
      if (input.padded) content.style.paddingBottom = `${PAD_PX}px`;
      node.appendChild(content);
      const listRef = makeFakeListRef(node);
      listRef.setContentLength(input.contentLength);
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(
          listRef,
          true,
          true,
          DEFAULT_FOLLOW_LATCH_OPTIONS,
        ),
      );
      return { node, listRef, result };
    }

    it("keeps a focused answer in place when the list drops its padding before a reply", () => {
      const { node, listRef, result, onFollowIntentChange } =
        mountHeldFollowing();
      const { content, place } = installContentLayout(node);
      const field = content.appendChild(document.createElement("textarea"));
      place(field, { offset: 1400, height: 40 });
      listRef.setContentLength(1500);
      content.style.paddingBottom = "2080px";
      shim.setGeometry(node, { scrollHeight: 3580 });
      field.focus();

      content.style.paddingBottom = "";
      shim.setGeometry(node, { scrollHeight: 1500 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 2246 });
      result.current.followEndIfPermitted();

      expect(node.scrollTop).toBe(1000);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it.each([
      { name: "older messages come in shorter than expected", reply: 0 },
      { name: "a reply comes in with them", reply: 746 },
    ])(
      "leaves a focused answer in place, and follows on unless a reply came, when $name",
      ({ reply }) => {
        const { node, listRef, result, onFollowIntentChange } =
          mountHeldFollowing();
        const { content, place } = installContentLayout(node);
        const field = content.appendChild(document.createElement("textarea"));
        place(field, { offset: 1400, height: 40 });
        listRef.setContentLength(1500);
        field.focus();

        // The list went down 500 px for messages it expected above the view, and
        // padded its end to get there. They are 200 px tall.
        place(field, { offset: 1600, height: 40 });
        listRef.setContentLength(1700 + reply);
        content.style.paddingBottom = "500px";
        shim.setGeometry(node, { scrollTop: 1500, scrollHeight: 2200 + reply });
        result.current.followEndIfPermitted();

        if (reply > 0) {
          expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
        } else {
          expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
          content.style.paddingBottom = "";
          shim.setGeometry(node, { scrollTop: 1200, scrollHeight: 1700 });
          result.current.followEndIfPermitted();
          expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
        }
        expect(node.scrollTop).toBe(1200);
      },
    );

    // The card settles a pixel taller. Then rows above the field load with a
    // reply, which puts the field at `grown`, and the list moves the view by
    // about as much. `seen` is where the field stood in the view until then.
    it.each([
      {
        name: "after its card settled a pixel taller",
        seen: [399],
        grown: 1599.375,
      },
      {
        name: "both before and after its card settled a pixel taller",
        seen: [400, 399],
        grown: 1599.75,
      },
      {
        name: "with the list's write ahead of the row it was for",
        seen: [400],
        grown: 1601.75,
      },
    ])(
      "keeps a focused answer within a pixel of where it was seen $name",
      ({ seen, grown }) => {
        const { node, listRef, result, onFollowIntentChange } =
          mountHeldFollowing();
        const { content, place } = installContentLayout(node);
        const field = content.appendChild(document.createElement("textarea"));
        place(field, { offset: 1400, height: 40 });
        listRef.setContentLength(1500);
        field.focus();
        fireAnnouncedListAdjust(node, { scrollTop: 1001, scrollHeight: 1501 });

        place(field, { offset: grown, height: 40 });
        fireAnnouncedListAdjust(node, { scrollTop: 1201, scrollHeight: 2447 });
        result.current.followEndIfPermitted();

        // The browser puts the view on whole pixels.
        const scrollTop = Math.round(node.scrollTop);
        shim.setGeometry(node, { scrollTop });
        for (const top of seen) {
          expect(Math.abs(grown - scrollTop - top)).toBeLessThanOrEqual(1);
        }
        result.current.followEndIfPermitted();
        expect(node.scrollTop).toBe(scrollTop);
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      },
    );

    it("leaves a focused answer a fraction of a pixel off when the page is zoomed out", () => {
      // At 80 % the browser moves the view in steps of 1.25 px.
      vi.stubGlobal("devicePixelRatio", 0.8);
      const { node, listRef, result, onFollowIntentChange } =
        mountHeldFollowing();
      const { content, place } = installContentLayout(node);
      const field = content.appendChild(document.createElement("textarea"));
      place(field, { offset: 1400, height: 40 });
      listRef.setContentLength(1500);
      field.focus();
      // The list moves the view before the row it is for has all its height.
      place(field, { offset: 1400.28125, height: 40 });
      fireAnnouncedListAdjust(node, {
        scrollTop: 1001.25,
        scrollHeight: 1501.25,
      });

      place(field, { offset: 1601.421875, height: 40 });
      fireAnnouncedListAdjust(node, {
        scrollTop: 1201.25,
        scrollHeight: 2447,
      });
      result.current.followEndIfPermitted();

      expect(node.scrollTop).toBe(1201.25);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    // The card settled a pixel lower while the field had the caret, and a reply
    // comes in below. The field is close enough to be left alone.
    it.each([
      {
        zoom: "at full size",
        ratio: 1,
        rowTop: 1350,
        settledPx: 1,
        fromPlacePx: 0.5,
      },
      {
        zoom: "zoomed out",
        ratio: 0.8,
        rowTop: 1350.28125,
        settledPx: 1.25,
        fromPlacePx: 0,
      },
    ])(
      "takes the anchor from where a focused answer is kept $zoom",
      ({ ratio, rowTop, settledPx, fromPlacePx }) => {
        vi.stubGlobal("devicePixelRatio", ratio);
        const { node, listRef, result } = mountHeldFollowing();
        const { content, place } = installContentLayout(node);
        const row = content.appendChild(document.createElement("div"));
        const field = row.appendChild(document.createElement("textarea"));
        place(row, { offset: 1350, height: 150 });
        place(field, { offset: 1400, height: 40 });
        listRef.setContentLength(1500);
        const base = listRef.current.getState();
        vi.spyOn(listRef.current, "getState").mockImplementation(() => ({
          ...base,
          contentLength: node.scrollHeight,
          data: [{ kind: "hydrated", key: "a", model: { id: "a" } }],
          startBuffered: 0,
          endBuffered: 0,
          elementAtIndex: () => row,
        }));
        field.focus();
        const settled = 1000 + settledPx;
        place(row, { offset: rowTop, height: 150 });
        place(field, { offset: rowTop + 50, height: 40 });
        fireAnnouncedListAdjust(node, {
          scrollTop: settled,
          scrollHeight: 1500 + settledPx,
        });

        shim.setGeometry(node, { scrollHeight: 2247 });
        result.current.followEndIfPermitted();

        expect(node.scrollTop).toBe(settled);
        expect(
          result.current.readerAnchor.getSnapshot().capture?.rows[0].screenTop,
        ).toBe(rowTop - settled + fromPlacePx);
      },
    );

    /** A followed chat at its end, 500 px high of 1500, with the caret in the
     *  answer of its last row: 150 px of it, and nothing below. The list places
     *  its rows from the foot of its header. */
    function mountAnswerRow(headerPx: number) {
      const mounted = mountHeldFollowing();
      const { node, listRef } = mounted;
      const { content, place } = installContentLayout(node);
      const row = content.appendChild(document.createElement("div"));
      const field = row.appendChild(document.createElement("textarea"));
      place(field, { offset: 1400, height: 60 });
      listRef.setRowElement(FAKE_LAST_ROW_KEY, row);
      listRef.setLastRowTop(1350 - headerPx);
      listRef.setRowSize(FAKE_LAST_ROW_KEY, 150);
      listRef.setContentLength(1500);
      field.focus();
      return { ...mounted, field, place };
    }

    // The browser takes the view down to the new end by itself, so no
    // correction is left to notice what came in below the field.
    it.each([
      { name: "older messages come in shorter", reply: 0, headerPx: 0 },
      {
        name: "a reply comes in that adds less than they lost",
        reply: 60,
        headerPx: 0,
      },
      {
        name: "a reply comes in as the list's header goes",
        reply: 60,
        headerPx: 150,
      },
    ])(
      "leaves a focused answer in place at the end the browser clamps to when $name",
      ({ reply, headerPx }) => {
        const { node, listRef, result, onFollowIntentChange, field, place } =
          mountAnswerRow(headerPx);

        place(field, { offset: 1100, height: 60 });
        listRef.setLastRowTop(1050);
        if (reply > 0) listRef.setRowTop("reply", 1200);
        listRef.setContentLength(1200 + reply);
        shim.setGeometry(node, {
          scrollTop: 700 + reply,
          scrollHeight: 1200 + reply,
        });
        result.current.followEndIfPermitted();

        expect(node.scrollTop).toBe(700);
        if (reply > 0) {
          expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
        } else {
          expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
        }
      },
    );

    it("keeps following at the end when the view gets more room than the chat needs", () => {
      const { node, result, onFollowIntentChange } = mountAnswerRow(0);

      shim.setGeometry(node, {
        scrollTop: 0,
        scrollHeight: 1600,
        clientHeight: 1600,
      });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    });

    it("keeps following at the end when the answer gets shorter before the list measures it", () => {
      const { node, listRef, result, onFollowIntentChange, field, place } =
        mountAnswerRow(0);

      place(field, { offset: 1400, height: 20 });
      result.current.followEndIfPermitted();
      expect(node.scrollTop).toBe(1000);

      listRef.setRowSize(FAKE_LAST_ROW_KEY, 110);
      listRef.setContentLength(1460);
      shim.setGeometry(node, { scrollTop: 960, scrollHeight: 1460 });
      result.current.followEndIfPermitted();

      expect(node.scrollTop).toBe(960);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    });

    it("keeps a focused answer in place when the correction recheck sees a reply first", () => {
      const { node, result, onFollowIntentChange } = mountHeldFollowing();
      const { content, place } = installContentLayout(node);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      const field = content.appendChild(document.createElement("textarea"));
      place(field, { offset: 1600, height: 40 });
      field.focus();
      flushAnimationFrame();
      shim.setGeometry(node, { scrollHeight: 2446 });
      flushAnimationFrame();

      expect(node.scrollTop).toBe(1200);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("lands at the list's end, not inside its padding", () => {
      const { node, listRef, result } = followingBeforeGrowth({
        padded: true,
        contentLength: 1700,
        scrollTop: 1000,
      });

      // The DOM end includes the pad: 1700 laid out + 80 of padding.
      shim.setGeometry(node, { scrollHeight: 1700 + PAD_PX });
      result.current.followEndIfPermitted();

      expect(node.scrollTop).toBe(1700 - 500);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("never moves the view back from where the list already put it", () => {
      const { node, result } = followingBeforeGrowth({
        padded: true,
        contentLength: 1700,
        scrollTop: 1250,
      });

      shim.setGeometry(node, { scrollHeight: 1700 + PAD_PX });
      result.current.followEndIfPermitted();

      expect(node.scrollTop).toBe(1250);
    });

    // Without the pad the DOM is the truth: it grew before the list
    // re-measured, and the list's size is the stale one.
    it("lands at the DOM end when no padding is held, even where the list's size lags", () => {
      const { node, result } = followingBeforeGrowth({
        padded: false,
        contentLength: 1600,
        scrollTop: 1000,
      });

      shim.setGeometry(node, { scrollHeight: 1780 });
      result.current.followEndIfPermitted();

      expect(node.scrollTop).toBe(1780 - 500);
    });
  });

  describe("a wheel up at the strict bottom, across the turn's end", () => {
    function followingAtStrictBottom() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );
      return { node, listRef, onFollowIntentChange, onReaderGesture, result };
    }

    // The turn ends between the wheel's event and the browser applying its
    // smooth scroll: the view is still at the strict bottom then.
    it("keeps a wheel's departure whose scroll lands after the turn ended", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      result.current.reconcileTurnAtRest();
      shim.setGeometry(node, { scrollTop: 880 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(880);
    });

    // No report tells that wheel from one the end absorbed, so the absorbed
    // one keeps its arm too: the next turn's growth is the reader's
    // departure, and they keep their place with the pill.
    it("leaves an absorbed wheel's arm to depart at the next turn's growth", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      result.current.reconcileTurnAtRest();
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(1000);
    });

    it("R3's departure and the end pad's clamp stay held after the turn", () => {
      const { node, listRef, onFollowIntentChange, result } =
        followingAtStrictBottom();

      // The wheel up leaves nothing to report; the tail growing under it is
      // the departure, published at the offset the reader holds.
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      shim.setGeometry(node, { scrollHeight: 1556 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // The end pad drops: the end clamps below the departure offset.
      shim.setGeometry(node, { scrollHeight: 1450, scrollTop: 950 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();

      result.current.reconcileTurnAtRest();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });
  });

  it("blocks a maintain correction between touch intent and native scroll", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    fireTouch(node, "touchstart", 100);
    fireTouch(node, "touchmove", 140);
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    shim.setGeometry(node, { scrollTop: 850 });
    fireNativeScroll(node);

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  // iOS WebKit stops delivering `touchmove` once its native pan owns the
  // touch, so the list sees `touchstart`, scroll reports, and `touchend`.
  it("detaches follow from a touch the list only sees as scroll reports", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const onReaderGesture = vi.fn();
    const { result } = renderHook(() =>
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

    fireTouch(node, "touchstart", 100);
    // A streamed row grows under the finger: no correction while it is down.
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(onReaderGesture).not.toHaveBeenCalled();

    shim.setGeometry(node, { scrollTop: 850 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(onReaderGesture).toHaveBeenCalledWith({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
      viewportCanAnswer: true,
    });
    fireTouch(node, "touchend", 100);
    shim.setGeometry(node, { scrollHeight: 1900 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  describe("a free reader's touch during a suppressed restore", () => {
    const TOUCH_DEPARTURE = {
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
      viewportCanAnswer: true,
    };

    function mountFreeReader(isSuppressed: () => boolean) {
      const node = shim.makeNode({
        scrollTop: 400,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onReaderGesture = vi.fn();
      renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onReaderGesture,
          isCorrectionSuppressed: isSuppressed,
        }),
      );
      fireTouch(node, "touchstart", 100);
      return { node, onReaderGesture };
    }

    it("publishes the departure when a scroll report moves the view", () => {
      const { node, onReaderGesture } = mountFreeReader(() => true);

      shim.setGeometry(node, { scrollTop: 300 });
      fireNativeScroll(node);

      expect(onReaderGesture).toHaveBeenCalledTimes(1);
      expect(onReaderGesture).toHaveBeenCalledWith(TOUCH_DEPARTURE);
    });

    it("publishes nothing once the restore is no longer suppressing", () => {
      const { node, onReaderGesture } = mountFreeReader(() => false);

      shim.setGeometry(node, { scrollTop: 300 });
      fireNativeScroll(node);

      expect(onReaderGesture).not.toHaveBeenCalled();
    });

    it("publishes nothing for a report at the contact offset", () => {
      const { node, onReaderGesture } = mountFreeReader(() => true);

      shim.setGeometry(node, { scrollTop: 400.5 });
      fireNativeScroll(node);

      expect(onReaderGesture).not.toHaveBeenCalled();
    });

    it("does not publish again once the publish lifted the suppression", () => {
      let suppressed = true;
      const { node, onReaderGesture } = mountFreeReader(() => suppressed);

      shim.setGeometry(node, { scrollTop: 300 });
      fireNativeScroll(node);
      suppressed = false;
      shim.setGeometry(node, { scrollTop: 250 });
      fireNativeScroll(node);

      expect(onReaderGesture).toHaveBeenCalledTimes(1);
    });
  });

  it("publishes a touch departure at the lift when its scroll report is still pending", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    fireTouch(node, "touchstart", 100);
    shim.setGeometry(node, { scrollTop: 850 });
    fireTouch(node, "touchend", 100);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("releases a tap at the end on the lift and catches up the growth it held back", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    fireTouch(node, "touchstart", 100);
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    fireTouch(node, "touchend", 100);

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  it("keeps a touch contact armed across a pointer preflight and a strict-bottom pass", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    fireTouch(node, "touchstart", 100);
    // The host's content-tap `pointerdown` preflight arrives after
    // `touchstart` on some engines; it must not end the contact.
    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: false,
    });
    shim.setGeometry(node, { scrollTop: 850 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    // The finger drags back to the strict bottom and on past it: the
    // reattach must not strand the rest of the drag as layout-owned.
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    shim.setGeometry(node, { scrollTop: 900 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("measures a touch from the tail it re-reached, not the original contact offset", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    // Contact at the end; streaming grows the tail past it under the finger.
    fireTouch(node, "touchstart", 100);
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    // The finger drags to the new end, then back to the original contact
    // offset, which is now 200px above the tail.
    shim.setGeometry(node, { scrollTop: 1200 });
    fireNativeScroll(node);
    // Still following: reaching the tail is not a transition.
    expect(onFollowIntentChange).not.toHaveBeenCalled();
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    fireTouch(node, "touchend", 100);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  // iOS may deliver the first `touchmove`s and then hand the touch to its
  // native pan: the rest of the contact arrives as bare scroll reports.
  it("keeps a touch contact armed after a delivered touchmove and a strict-bottom report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    fireTouch(node, "touchstart", 100);
    fireTouch(node, "touchmove", 140);
    // The pan's first report (a rubber-band frame) is still at the edge.
    fireNativeScroll(node);
    expect(onFollowIntentChange).not.toHaveBeenCalled();

    shim.setGeometry(node, { scrollTop: 850 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("does not reattach a touch contact at an end that streaming has since moved", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    fireTouch(node, "touchstart", 100);
    // A toward-end touchmove while the end is still 1000; streaming then
    // grows the tail to 1200 before the pan's first report.
    fireTouch(node, "touchmove", 60);
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // The finger crosses the old end but is still 150px above the live one.
    shim.setGeometry(node, { scrollTop: 1050 });
    fireNativeScroll(node);

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("does not block follow for an upward wheel that cannot move from the top edge", () => {
    const node = shim.makeNode({
      scrollTop: 0,
      scrollHeight: 500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollHeight: 700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("releases follow for a wheel up that scrolled to the top before its dispatch", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );
    fireNativeScroll(node);

    // A passive wheel: the browser has moved the view, and the list measures
    // the rows it drew there before the scroll is reported.
    shim.setGeometry(node, { scrollTop: 0 });
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(listRef.scrollToOffset).not.toHaveBeenCalled();
    expect(node.scrollTop).toBe(0);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    fireNativeScroll(node);
    flushAnimationFrame();

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(node.scrollTop).toBe(0);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("does not block follow for an upward wheel at a top the view was already at", () => {
    const node = shim.makeNode({
      scrollTop: 0,
      scrollHeight: 500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node);

    // The content outgrows the view under a reader who has not moved.
    shim.setGeometry(node, { scrollHeight: 1500 });
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("clears an immovable gesture arm when a strict-bottom observation proves no departure", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));
    result.current.followEndIfPermitted();
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("releases a settled no-op owned free navigation", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );

    result.current.beginOwnedFreeNavigation();
    // The target is already at the strict end, so the programmatic navigation
    // emits no scroll event. Its settle callback must release the arm.
    result.current.completeOwnedFreeNavigation(undefined);
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("clears a publishing pointer preflight when pointer completion produces no scroll", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    node.dispatchEvent(new PointerEvent("pointerup"));
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("preserves a scrollbar drag through pointerup until its delayed scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // The compositor has moved the thumb, but under long-list main-thread
    // pressure pointer completion and layout maintenance can run before the
    // coalesced native scroll event is delivered.
    shim.setGeometry(node, { scrollTop: 200 });
    node.dispatchEvent(new PointerEvent("pointerup"));
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    fireNativeScroll(node);

    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("corrects a following reader to the end after a scrollbar press grows the list but never moves", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // A row grows during the press, which has not scrolled yet: the arm
    // blocks the maintain trigger from correcting it while held.
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // The press ends with no move of its own: the reader's intent was still
    // the tail, and the correction it held off now runs.
    node.dispatchEvent(new PointerEvent("pointerup"));

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  // The pad restore's own rAF clamps the view and a React commit in the same
  // frame regrows the end, with no scroll report in between: the first read
  // of the frame sees the clamped view beside an end already grown past it.
  // Unannounced, that reads as the press having scrolled away; announced (as
  // the patch now does), the press's reference travels with the clamp and
  // still holds follow.
  it("keeps a following reader whose scrollbar press holds through a pad-restore clamp announced in the same frame as the regrowth", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });

    // The pad-restore's rAF clamps the view down with the end it drops, and
    // announces it exactly as the patched list does - no native scroll event
    // of its own, just the move it made.
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: { from: 1000, fromEnd: 1000, to: 900, intended: 900 },
      }),
    );
    shim.setGeometry(node, { scrollTop: 900, scrollHeight: 1400 });
    // The same frame's React commit regrows the end past the clamp, with no
    // scroll report of its own.
    shim.setGeometry(node, { scrollHeight: 1450 });

    // A maintain trigger is the frame's first read: it sees the clamped view
    // (900) beside the already-regrown end (950) together. The arm still
    // holds the correction off while the press is down.
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    node.dispatchEvent(new PointerEvent("pointerup"));

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  // Same frame, no press at all: a following reader with nothing armed. The
  // ledger (not a press reference) is what the announced clamp has to carry
  // for the maintain read to still see the reader at the tail.
  it("keeps a following reader with no press through a pad-restore clamp announced in the same frame as the regrowth", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    // A real scroll report primes the ledger at the strict bottom - the
    // reader's last known position before the clamp.
    fireNativeScroll(node);

    // The pad-restore's rAF clamps the view down with the end it drops, and
    // announces it exactly as the patched list does.
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: { from: 1000, fromEnd: 1000, to: 900, intended: 900 },
      }),
    );
    shim.setGeometry(node, { scrollTop: 900, scrollHeight: 1400 });
    // The same frame's React commit regrows the end past the clamp, with no
    // scroll report of its own.
    shim.setGeometry(node, { scrollHeight: 1450 });

    // A maintain trigger is the frame's first read: it sees the clamped view
    // (900) beside the already-regrown end (950) together.
    result.current.followEndIfPermitted();

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("keeps a following reader whose press never moved across an end pad that dropped and reopened", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // The end pad drops mid-press and the browser clamps the view down with
    // it, unannounced, reported at the new strict bottom. The offset the
    // press is measured from comes down with the end: an offset past it is
    // one the view can no longer hold.
    shim.setGeometry(node, { scrollHeight: 1400, scrollTop: 900 });
    fireNativeScroll(node);
    // The pad reopens: the end alone moves away, with no scroll report. The
    // view now sits below the offset the press ARMED at, through no scroll of
    // the reader's - which is what must not read as the press's own landing.
    shim.setGeometry(node, { scrollHeight: 1500 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    node.dispatchEvent(new PointerEvent("pointerup"));

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  // TLA+ `phone_viewport_tail` (8 states): a resting finger never moves, the
  // keyboard closing grows the viewport and the browser clamps onto it in
  // one step, and a row above regrows the end before anything is observed.
  // jsdom never clamps `scrollTop` itself, so the clamp and the regrowth are
  // modelled directly on the shim, with no observation between them.
  it("keeps a resting finger's follow through a viewport-grow clamp observed by its native scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireTouch(node, "touchstart", 400);
    // The keyboard closes and the browser clamps the view onto the taller
    // viewport's end in the same step - no observation in between.
    shim.setGeometry(node, { clientHeight: 600, scrollTop: 900 });
    // A row above the reading edge regrows the end past the clamp, with
    // nothing observed or announced yet.
    shim.setGeometry(node, { scrollHeight: 1600 });

    fireNativeScroll(node);
    fireTouch(node, "touchend", 400);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  it("keeps a resting finger's follow through a viewport-grow clamp observed by a maintenance read", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireTouch(node, "touchstart", 400);
    shim.setGeometry(node, { clientHeight: 600, scrollTop: 900 });
    shim.setGeometry(node, { scrollHeight: 1600 });

    result.current.followEndIfPermitted();
    fireTouch(node, "touchend", 400);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  // TLA+ `phone_pad_tail` (12 states): same family, but the clamp is
  // announced - the list's own pad reset (#3081) - and the hole is that the
  // announcement carries the gesture reference, the ledger and the
  // departure offset but not the touch rest reference.
  it("keeps a resting finger's follow through an announced pad-restore clamp observed by its native scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireTouch(node, "touchstart", 400);
    // The pad reset clamps the view, announced exactly as the patched list
    // announces it: `cause: "range"`, because dropping the pad moves the view
    // only by taking away the end it was resting on. No content moved.
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: {
          from: 1000,
          fromEnd: 1000,
          to: 800,
          intended: 800,
          cause: "range",
        },
      }),
    );
    shim.setGeometry(node, { scrollTop: 800, scrollHeight: 1300 });
    // The tail regrows before the first read.
    shim.setGeometry(node, { scrollHeight: 1400 });

    fireNativeScroll(node);
    fireTouch(node, "touchend", 400);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  it("keeps a resting finger's follow through an announced pad-restore clamp observed by a maintenance read", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireTouch(node, "touchstart", 400);
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: {
          from: 1000,
          fromEnd: 1000,
          to: 800,
          intended: 800,
          cause: "range",
        },
      }),
    );
    shim.setGeometry(node, { scrollTop: 800, scrollHeight: 1300 });
    shim.setGeometry(node, { scrollHeight: 1400 });

    result.current.followEndIfPermitted();
    fireTouch(node, "touchend", 400);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  // TLA+ `ChatScroll_armless_viewport` (10 states, `I_IntentHeld`): same
  // viewport-grow clamp, but armless - no touchstart, wheel or press - so the
  // departure can only come from the ledger (`expectedScrollTopRef`) alone,
  // through `publishUnannouncedDeparture`.
  it("keeps an armless following reader through a viewport-grow clamp observed by its native scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    // A real scroll report primes the ledger at the strict bottom - the
    // reader's last known position before the clamp. Nothing is armed.
    fireNativeScroll(node);

    // The viewport grows and the browser clamps in the same step, with no
    // observation in between.
    shim.setGeometry(node, { clientHeight: 600, scrollTop: 900 });
    // A row above the reading edge regrows the end past the clamp, still
    // unobserved.
    shim.setGeometry(node, { scrollHeight: 1600 });

    fireNativeScroll(node);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalled();
  });

  it("keeps an armless following reader through a viewport-grow clamp observed by a maintenance read", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireNativeScroll(node);

    shim.setGeometry(node, { clientHeight: 600, scrollTop: 900 });
    shim.setGeometry(node, { scrollHeight: 1600 });

    result.current.followEndIfPermitted();

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it.each([
    { scrollTop: 996, follows: true },
    { scrollTop: 970, follows: false },
  ])(
    "after a touch settles, a shrinking viewport preserves follow at $scrollTop only for the browser clamp",
    ({ scrollTop, follows }) => {
      const { node, listRef, result, onFollowIntentChange } =
        mountHeldFollowing();
      fireNativeScroll(node);
      fireTouch(node, "touchstart", 400);
      fireTouch(node, "touchend", 400);
      node.dispatchEvent(
        new CustomEvent("legend-list-scroller-settled", { detail: "touch" }),
      );

      // The header loses 4px while the old viewport is still in effect.
      shim.setGeometry(node, { scrollHeight: 1496, scrollTop: 996 });
      shim.setGeometry(node, { clientHeight: 366, scrollTop });
      result.current.followEndIfPermitted();

      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(follows ? 1 : 0);
      if (!follows) expect(onFollowIntentChange).toHaveBeenCalledWith(false);
    },
  );

  describe.each([
    { first: "report", distance: 4 },
    { first: "maintenance", distance: 16 },
  ])("first observed by $first", ({ first, distance }) => {
    it.each(["touch", "native pan", "momentum", "wheel", "scrollbar", "key"])(
      "keeps a %s move away that lands on the intermediate end during resize",
      (input) => {
        const { node, listRef, result, onFollowIntentChange } =
          mountHeldFollowing();
        fireNativeScroll(node);
        const contact = input === "touch" || input === "native pan";
        if (contact || input === "momentum") {
          fireTouch(node, "touchstart", 400);
          if (input === "touch") fireTouch(node, "touchmove", 400 + distance);
          else
            node.dispatchEvent(
              new PointerEvent("pointercancel", { bubbles: true }),
            );
          if (input === "momentum") fireTouch(node, "touchend", 400);
        } else if (input === "wheel") {
          node.dispatchEvent(new WheelEvent("wheel", { deltaY: -distance }));
        } else {
          result.current.noteReaderGesture({
            direction: input === "key" ? "away-from-end" : "indeterminate",
            freezeInFlightScroll: true,
            publishesReaderPosition: true,
          });
        }

        // The viewport shrinks first, so the browser never clamps the offset.
        shim.setGeometry(node, { clientHeight: 366 });
        shim.setGeometry(node, {
          scrollHeight: 1500 - distance,
          scrollTop: 1000 - distance,
        });
        if (first === "maintenance") result.current.followEndIfPermitted();
        fireNativeScroll(node);
        if (contact) fireTouch(node, "touchend", 400 + distance);
        if (input === "scrollbar")
          node.dispatchEvent(new PointerEvent("pointerup"));

        shim.setGeometry(node, { scrollHeight: 1550 });
        result.current.followEndIfPermitted();
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      },
    );
  });

  // N1 - a reader who really scrolled through the same unobserved window must
  // still be departed: absorption is refused whenever the observed offset
  // does not land exactly on the clamp `viewportResizeClamp` predicts, so a
  // real scroll alongside the growth is never swallowed.
  it("departs an armless reader whose own scroll landed off the clamp's predicted offset, observed by a native scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    // Primes the ledger at the strict bottom.
    fireNativeScroll(node);

    // The viewport grows (a pure clamp would land at 900) and the tail
    // regrows, but the reader's own scroll lands them at 960 - more than the
    // epsilon away from 900, so none of the drop is the clamp's to absorb.
    shim.setGeometry(node, {
      clientHeight: 600,
      scrollHeight: 1700,
      scrollTop: 960,
    });

    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenCalledWith(false);
  });

  it("departs an armless reader whose own scroll landed off the clamp's predicted offset, observed by a maintenance read", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireNativeScroll(node);

    shim.setGeometry(node, {
      clientHeight: 600,
      scrollHeight: 1700,
      scrollTop: 960,
    });

    result.current.followEndIfPermitted();

    expect(onFollowIntentChange).toHaveBeenCalledWith(false);
  });

  // N2 - a finger's own unreported pixel, still theirs, must survive an
  // announced range clamp landing on top of it. Carried field-wise by the
  // write's own delta, the step keeps the pixel; re-armed at the live
  // geometry (the write already landed when the announcement fires, as
  // `moveChatTimelineScroller` lands its write before dispatching), it is
  // erased and no departure fires.
  it("departs a resting finger whose own unreported pixel survives an announced range clamp", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireTouch(node, "touchstart", 400);
    // The finger's own drag moves the view up 50px, with no scroll report of
    // it yet.
    shim.setGeometry(node, { scrollTop: 950 });
    // The list's pad-reset clamps the view and announces the write after it
    // lands, as the real write-then-announce order does.
    shim.setGeometry(node, { scrollTop: 900, scrollHeight: 1400 });
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: {
          from: 950,
          fromEnd: 950,
          to: 900,
          intended: 900,
          cause: "range",
        },
      }),
    );
    // The tail regrows before anything is read.
    shim.setGeometry(node, { scrollHeight: 1450 });

    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenCalledWith(false);
    fireTouch(node, "touchend", 400);
  });

  // N3 - the touch reference is NOT carried on an offset write. jsdom gives
  // `touchStep` no real edge mark (there is no laid-out content under the
  // node, so `edgeMarkOf` is always null), so `rise` is always null and
  // `touchStep` can never net a content-relative row shift against a
  // same-sized scrollTop write the way a real layout would - there is no
  // drag magnitude where carrying the compensation both (a) still departs a
  // reader who really dragged away by it and (b) does not, which is what a
  // faithful "drags away by about the same amount" witness would need. The
  // same invariant - an offset write must not be folded into the touch
  // step's baseline - is provable without a real layout by its mirror case
  // instead: a finger that returns to EXACTLY where it started after the
  // compensation has made no real movement at all, and carrying the
  // compensation onto the step would misread that net-zero return as a
  // departure.
  it("does not depart a resting finger who returns to where they started across an announced offset write", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireTouch(node, "touchstart", 400);
    // Content grows 40px above the view; the list writes the offset to hold
    // the view's content still, and announces the write as an offset cause -
    // the content moved with it, so a content-relative reference has already
    // netted it out.
    shim.setGeometry(node, { scrollTop: 1040, scrollHeight: 1540 });
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: {
          from: 1000,
          fromEnd: 1000,
          to: 1040,
          intended: 1040,
          cause: "offset",
        },
      }),
    );
    // The finger's own drag returns the view to exactly where the step
    // began - no real movement at all - with no scroll report of it yet.
    shim.setGeometry(node, { scrollTop: 1000 });

    fireNativeScroll(node);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    fireTouch(node, "touchend", 400);
  });

  // N5 - a clamp the pad reset's announcement must not hide. The remembered
  // ("last observed") geometry is not where the view IS, it is where the
  // view would be from everything the latch knows about - so a clamp that
  // landed unobserved before the announcement is still there to be found as
  // the difference once the announcement moves that remembered geometry by
  // its own delta, rather than snapping it onto the announcement's own `to`
  // (which would assert the view's whole offset as already accounted for
  // and swallow the earlier unobserved clamp).
  it("absorbs an unobserved viewport clamp that an announced range move's delta carries past it, observed by a native scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 70,
      scrollHeight: 90,
      clientHeight: 20,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    // 1. Primes the last-observed geometry at the strict bottom.
    fireNativeScroll(node);
    fireTouch(node, "touchstart", 400);

    // 2. The viewport grows and the browser clamps, unobserved.
    shim.setGeometry(node, { clientHeight: 30, scrollTop: 60 });

    // 3. The pad reset's range move, announced.
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: { from: 60, fromEnd: 60, to: 40, intended: 40, cause: "range" },
      }),
    );
    shim.setGeometry(node, { scrollTop: 40 });

    // 4. The tail regrows before anything is read.
    shim.setGeometry(node, { scrollHeight: 80 });

    // 5. The read.
    fireNativeScroll(node);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    fireTouch(node, "touchend", 400);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  it("absorbs an unobserved viewport clamp that an announced range move's delta carries past it, observed by a maintenance read", () => {
    const node = shim.makeNode({
      scrollTop: 70,
      scrollHeight: 90,
      clientHeight: 20,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireNativeScroll(node);
    fireTouch(node, "touchstart", 400);

    shim.setGeometry(node, { clientHeight: 30, scrollTop: 60 });

    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: { from: 60, fromEnd: 60, to: 40, intended: 40, cause: "range" },
      }),
    );
    shim.setGeometry(node, { scrollTop: 40 });

    shim.setGeometry(node, { scrollHeight: 80 });

    result.current.followEndIfPermitted();

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    fireTouch(node, "touchend", 400);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  // N6 - the in-between state the delta form gets wrong. A range move's
  // `fromEnd - to` is how much content it actually took away; the view's own
  // `to - from` is how far the view itself moved. They coincide only when the
  // view sat exactly at the old end (`from === fromEnd`); whenever the view
  // sat below it, the content taken away is more than the view moved by
  // exactly that gap - here 300px. `geometryAfterAnnouncedMove`'s delta form
  // overstates the content left by that same 300px, so the remembered
  // geometry never looks clamped against a later viewport growth that the
  // exact form catches cleanly.
  //
  // 1. Last read: {scrollTop: 1000, scrollHeight: 1500, clientHeight: 500} -
  //    end 1000, a following reader at the end, no arm.
  // 2. A range move {from: 1000, fromEnd: 1300, to: 1000, cause: "range"}:
  //    the view sat 300px below the pre-move end and does not itself move.
  //    Exact: remembered content height 1500 - (1300-1000) = 1200. Delta:
  //    1500 + (1000-1000) = 1500, unchanged - the shrink is lost.
  // 3. The viewport grows to clientHeight: 750, unobserved, and the browser
  //    clamps the view to 450 - exactly `min(1000, 1200-750)` under the exact
  //    form, which is NOT `min(1000, 1500-750)=750` under the delta form.
  // 4. The read: live is {scrollTop: 450, scrollHeight: 1300,
  //    clientHeight: 750} - 100px off the live strict bottom either way, so
  //    only the absorption (or its absence) decides it.
  it("absorbs a viewport clamp predicted from a range move's exact content loss, not its view-delta overstatement, observed by a native scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    // 1. Primes the last-observed geometry at the strict bottom.
    fireNativeScroll(node);

    // 2. The range move, announced - the view sat 300px below the old end.
    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: {
          from: 1000,
          fromEnd: 1300,
          to: 1000,
          intended: 1000,
          cause: "range",
        },
      }),
    );

    // 3. The viewport grows and the browser clamps, unobserved.
    shim.setGeometry(node, { clientHeight: 750, scrollTop: 450 });

    // 4. The read, 100px off the live strict bottom either way.
    shim.setGeometry(node, { scrollHeight: 1300 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  it("absorbs a viewport clamp predicted from a range move's exact content loss, not its view-delta overstatement, observed by a maintenance read", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireNativeScroll(node);

    node.dispatchEvent(
      new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
        detail: {
          from: 1000,
          fromEnd: 1300,
          to: 1000,
          intended: 1000,
          cause: "range",
        },
      }),
    );

    shim.setGeometry(node, { clientHeight: 750, scrollTop: 450 });

    shim.setGeometry(node, { scrollHeight: 1300 });
    result.current.followEndIfPermitted();

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  // N4 - an iOS bounce settle is not this path's clamp: `viewportResizeClamp`
  // must refuse to treat a mid-bounce overscrolled reference as evidence of
  // a viewport that grew. `clientHeight` never changes here - nothing about
  // the viewport does - so the growth guard is the only thing standing
  // between a pure elastic rubber-band settle and a false absorption.
  //
  // Armless: a mid-bounce read {scrollTop: 1100, scrollHeight: 1500,
  // clientHeight: 500} (end 1000, 100px into the rubber band) is itself
  // `restingScrollTop`-clamped to 1000 for the ledger, same as the settle's
  // own resting value. The ledger alone cannot distinguish whether
  // the guard ran.
  it("is unmoved by an armless iOS bounce settling with no viewport change, observed by a native scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 1100,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    // Primes the reference at the mid-bounce read.
    fireNativeScroll(node);

    // The bounce settles with no viewport change, and the tail regrows over
    // the settle before anything is read.
    shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1600 });

    fireNativeScroll(node);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  it("is unmoved by an armless iOS bounce settling with no viewport change, observed by a maintenance read", () => {
    const node = shim.makeNode({
      scrollTop: 1100,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireNativeScroll(node);
    shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1600 });
    result.current.followEndIfPermitted();

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  // Resting finger: a touch arm's `scrollTopAtStep` is captured RAW (not
  // `restingScrollTop`-clamped), so a 15px mid-bounce overscroll survives
  // into it untouched. With the guard present, nothing absorbs the bounce,
  // and a clean settle at the true end (1000) sits 15px from that raw step -
  // read as finger movement. Without the guard, the arithmetic for a
  // viewport-growth clamp also predicts this settle's offset exactly (both
  // reduce to `min(rawOverscrolledStep, trueEnd)` when `clientHeight` is
  // unchanged), so the absorber wrongly fires and carries the step to
  // exactly where the settle landed - erasing the 15px and reading the
  // bounce as weightless.
  it("departs a resting finger through an iOS bounce settling with no viewport change, observed by a native scroll report", () => {
    const node = shim.makeNode({
      scrollTop: 1015,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireNativeScroll(node);
    fireTouch(node, "touchstart", 400);

    shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1600 });

    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenCalledWith(false);
    fireTouch(node, "touchend", 400);
  });

  // The maintenance read defers to the finger (`armBlocksAutomaticCorrection`)
  // and never calls `touchStep` itself, but it still runs
  // `noteViewportResizeClamp` first - so the absorption (or its refusal)
  // happens here, before the touch arm is ever read; the departure (or its
  // absence) only surfaces at the lift, through `clearTouch`'s own catch-up.
  it("departs a resting finger through an iOS bounce settling with no viewport change, observed by a maintenance read", () => {
    const node = shim.makeNode({
      scrollTop: 1015,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        ...DEFAULT_FOLLOW_LATCH_OPTIONS,
        onFollowIntentChange,
      }),
    );

    fireNativeScroll(node);
    fireTouch(node, "touchstart", 400);

    shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1600 });

    result.current.followEndIfPermitted();
    fireTouch(node, "touchend", 400);

    expect(onFollowIntentChange).toHaveBeenCalledWith(false);
  });

  it("departs a following reader whose press stepped to an end only a maintain read saw", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // An append moves the end away from the held press.
    shim.setGeometry(node, { scrollHeight: 1800 });
    result.current.followEndIfPermitted();
    // The press drags to the new end, and its coalesced report has not
    // arrived: a maintain trigger is what observes the view there. That read
    // ends the step, as it does for a finger (`reconcileStrictBottom`).
    shim.setGeometry(node, { scrollTop: 1300 });
    result.current.followEndIfPermitted();
    // The press drags back off the end, to the very offset it pressed at:
    // measured from the step, this is the reader leaving the end.
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    // And the release leaves them there rather than yanking them to the tail,
    // which is the harm the step exists to prevent.
    node.dispatchEvent(new PointerEvent("pointerup"));
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("departs a following reader whose press drag and an end-pad drop land in one report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // One frame carries the whole movement: the drag takes the view 400 up
    // and the end pad drops by 100, so the single coalesced report shows
    // both. The clamp accounts for the view down to the new end and no
    // further - the rest is the press's own scroll, and taking the view as
    // where the press stands would swallow it.
    shim.setGeometry(node, { scrollTop: 600, scrollHeight: 1400 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    // The departure stands: the release leaves them where they dragged to
    // rather than correcting them onto the tail.
    node.dispatchEvent(new PointerEvent("pointerup"));
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("departs a following reader whose scrollbar drag reports after growth the press alone held off", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // The end pad opens before the drag's own scroll lands. Growth alone,
    // while the press has not moved, must not depart them.
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);

    // Now the drag itself reports: this is the reader's own departure.
    shim.setGeometry(node, { scrollTop: 800 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("leaves a free reader's press with growth and no move still free", () => {
    const node = shim.makeNode({
      scrollTop: 700,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    shim.setGeometry(node, { scrollHeight: 1700 });
    node.dispatchEvent(new PointerEvent("pointerup"));

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  // Dropping the end pad during a press can bring the end closer even
  // when the reader drags up. Off the strict bottom, moving up from the
  // carried offset suffices. At the strict bottom, `gestureScrollLanded`
  // also requires increased distance from the end.
  it("departs a following reader whose drag moves up but lands closer to an end a mid-press pad drop shrank", () => {
    // Starts at the strict bottom (matching `initialScrollAtEnd`) so mount's
    // own `followEndIfPermitted()` call is a no-op; the pad is opened below,
    // after mount, so the mount correction never runs and never writes
    // `scrollTop`.
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    // The end pad opens before the press (no maintain trigger run yet, so no
    // correction fires): offset 1000, end 1200 (distance 200).
    shim.setGeometry(node, { scrollHeight: 1700 });
    // The press begins inside that open pad: its own geometry is read now.
    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // The pad drops mid-press, with no move of the view: the new end (1000)
    // lands exactly where the view already sits, so the maintain trigger
    // sees the strict bottom - and must not read that as the arm releasing.
    shim.setGeometry(node, { scrollHeight: 1500 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // The drag's own scroll: up from the press's offset (1000 -> 900), but
    // only distance 100 from the shrunken end - nearer than the press's
    // distance of 200, so the old predicate's "farther from the end" half
    // never holds.
    shim.setGeometry(node, { scrollTop: 900 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  // TLA+ modeling (the `pressstep` finding, 17 steps) found a press measured
  // once from the offset it first pressed at misses a reader who drags to
  // the end (which reports) and then back off it (which reports) to the very
  // offset they pressed at: "up from where it started" never holds, so they
  // read as still following although they dragged away from where they last
  // stood. `pressArmReferenceAfter` moves the offset the press is measured
  // from to each view that steps toward the end - on every report AND every
  // maintain read, since one of those can be what observes the step - so the
  // final drag is measured from the end it reached, not the press's own
  // start.
  it("departs a following reader whose press drags to the end and back off it, to the very offset it pressed at", () => {
    // Starts at the strict bottom (matching `initialScrollAtEnd`) so mount's
    // own `followEndIfPermitted()` call is a no-op.
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // An append moves the end away with no move of the view: the arm blocks
    // the maintain trigger from correcting it while the press is held.
    shim.setGeometry(node, { scrollHeight: 1800 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // The drag reaches the (grown) strict bottom and reports - the step that
    // must re-base the arm's carried offset to here.
    shim.setGeometry(node, { scrollTop: 1300 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);

    // The drag moves back up off the end, to the very offset the press began
    // at, and reports. One measurement from the press's own start would read
    // this as never having left 1000; re-based from the end it just reached,
    // it is a real departure.
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  // The guard the model warned a naive "the press moved at all" flag would
  // break: a press dragging toward the end but stopping short of it is
  // asking for the tail, not departing from it, so it must neither depart
  // nor correct while still held - only re-base, and only the release (with
  // the arm by then unconsumed) lets the correction that growth held off run.
  it("keeps a following reader whose press drags toward the end but stops short, correcting only at release", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    // An append moves the end away with no move of the view.
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // The drag moves toward the end (1000 -> 1100) but stops short of it
    // (end is 1200) and reports: a step toward the end re-bases the arm, but
    // must neither depart nor correct while the press is still held.
    shim.setGeometry(node, { scrollTop: 1100 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // The press ends with no further move: the reader was asking for the
    // tail, and the release lets the held-off correction run.
    node.dispatchEvent(new PointerEvent("pointerup"));

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  // `notePressView`'s `direction === "indeterminate"` guard keeps the press
  // rule off a wheel's `away-from-end` arm. That one call site is where the
  // guard lives - `pressArmReferenceAfter` takes a gesture arm and does not
  // re-check it - so it is the place to look if this ever reddens. Without it, a
  // report that moves the view toward the end would re-base the wheel arm's
  // carried offset the same way a press's is re-based, and a later report
  // that moves back up - but only to above the ORIGINAL armed offset, so the
  // wheel's own scroll has genuinely not landed - would read as landed
  // relative to the re-based offset instead, retiring the arm early and
  // letting the strict bottom that follows re-follow a reader whose wheel
  // scroll never actually came down.
  it("leaves a free reader's wheel-up arm alone: the press-step rule does not reach a wheel arm", () => {
    const node = shim.makeNode({
      scrollTop: 900,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    // Arms a wheel-up (away-from-end) gesture at scrollTop 900.
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));

    // A report moves the view toward the end, past the armed offset (900 ->
    // 950): the report a dropped clause would re-base the wheel arm on.
    shim.setGeometry(node, { scrollTop: 950 });
    fireNativeScroll(node);

    // A report moves back up, to 920 - still above the ORIGINAL armed offset
    // of 900, so the wheel's own scroll has not landed (landing for
    // away-from-end means an offset below 900). Only a re-based arm (to 950)
    // would read 920 as landed.
    shim.setGeometry(node, { scrollTop: 920 });
    fireNativeScroll(node);

    // The reader reaches the strict bottom and reports.
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
  });

  it("converges a toward-end reader landing when content grows before scroll delivery", () => {
    const node = shim.makeNode({
      scrollTop: 700,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
    // The reader physically reaches the end that existed at gesture time.
    // A streaming commit then grows the document before scroll delivery.
    shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1700 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  describe("a detached reader arriving at the end while reattachment is suppressed", () => {
    interface DetachedReader {
      readonly node: HTMLDivElement;
      readonly listRef: FakeListRef;
      readonly onFollowIntentChange: Mock<(intent: boolean) => void>;
      readonly maintain: () => void;
      readonly liftSuppression: () => void;
      readonly restoreAt: (scrollTop: number) => void;
    }

    function mountDetachedReader(): DetachedReader {
      const node = shim.makeNode({
        scrollTop: 700,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(intent: boolean) => void>();
      let suppressed = true;
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isReattachSuppressed: () => suppressed,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );
      return {
        node,
        listRef,
        onFollowIntentChange,
        maintain: () => result.current.followEndIfPermitted(),
        liftSuppression: () => {
          suppressed = false;
        },
        restoreAt: (scrollTop) => {
          result.current.noteRestoreIssued();
          fireAnnouncedListAdjust(node, { scrollTop, scrollHeight: 1700 });
          fireNativeScroll(node);
          result.current.noteRestoreLanded();
        },
      };
    }

    // The settle lifts the suppression and the tail has grown past the reader
    // without a scroll report.
    function settleAfterGrowth(reader: DetachedReader): void {
      reader.liftSuppression();
      shim.setGeometry(reader.node, { scrollHeight: 1700 });
      reader.maintain();
    }

    it.each(["native report", "maintenance"] as const)(
      "waits for recovery when an old wheel target is reached via %s after the tail grows",
      (observation) => {
        const reader = mountDetachedReader();
        fireNativeScroll(reader.node);
        reader.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 800 }));
        shim.setGeometry(reader.node, { scrollTop: 1000, scrollHeight: 1700 });
        if (observation === "native report") fireNativeScroll(reader.node);
        else reader.maintain();
        expect(reader.onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(reader.listRef.scrollToEnd).not.toHaveBeenCalled();
        reader.liftSuppression();
        reader.maintain();
        expect(reader.onFollowIntentChange).toHaveBeenCalledWith(true);
        expect(reader.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      },
    );

    it("follows the end the reader asked for once the settle lifts, though the tail grew", () => {
      const reader = mountDetachedReader();
      reader.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));

      shim.setGeometry(reader.node, { scrollTop: 1000 });
      fireNativeScroll(reader.node);
      expect(reader.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(reader.listRef.scrollToEnd).not.toHaveBeenCalled();

      settleAfterGrowth(reader);

      expect(reader.onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(reader.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("holds an arrival whose first native report arrives after the tail grows", () => {
      const reader = mountDetachedReader();
      reader.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 300 }));
      shim.setGeometry(reader.node, { scrollTop: 1000, scrollHeight: 1700 });
      fireNativeScroll(reader.node);

      expect(reader.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(reader.listRef.scrollToEnd).not.toHaveBeenCalled();

      reader.liftSuppression();
      reader.maintain();
      expect(reader.onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(reader.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it.each([
      "native away report",
      "unreported away movement read by maintenance",
      "announced list adjustment",
      "free restore",
    ] as const)(
      "settles a remembered arrival only while it still owns the view after %s",
      (movement) => {
        const reader = mountDetachedReader();
        const { node } = reader;
        fireNativeScroll(node);
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: 300 }));
        shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1700 });
        fireNativeScroll(node);
        expect(reader.onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(reader.listRef.scrollToEnd).not.toHaveBeenCalled();

        if (movement === "free restore") {
          reader.restoreAt(820);
        } else if (movement === "announced list adjustment") {
          fireAnnouncedListAdjust(node, { scrollTop: 820, scrollHeight: 1700 });
          fireNativeScroll(node);
        } else {
          shim.setGeometry(node, { scrollTop: 820 });
          if (movement === "native away report") fireNativeScroll(node);
          else reader.maintain();
        }
        reader.liftSuppression();
        reader.maintain();

        const follows = movement === "announced list adjustment";
        expect(reader.onFollowIntentChange.mock.calls).toEqual(
          follows ? [[true]] : [],
        );
        expect(reader.listRef.scrollToEnd).toHaveBeenCalledTimes(
          follows ? 1 : 0,
        );
      },
    );

    it("stays detached when the reader wheels away before the settle", () => {
      const reader = mountDetachedReader();
      reader.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
      shim.setGeometry(reader.node, { scrollTop: 1000 });
      fireNativeScroll(reader.node);
      reader.node.dispatchEvent(new WheelEvent("wheel", { deltaY: -180 }));

      settleAfterGrowth(reader);

      expect(reader.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(reader.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("stays detached at a clamp the reader did not ask for", () => {
      const reader = mountDetachedReader();
      reader.node.dispatchEvent(new WheelEvent("wheel", { deltaY: -180 }));
      shim.setGeometry(reader.node, { scrollTop: 1000 });
      fireNativeScroll(reader.node);

      settleAfterGrowth(reader);

      expect(reader.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(reader.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("follows an arrival that only a maintain call observed", () => {
      const reader = mountDetachedReader();
      reader.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));

      shim.setGeometry(reader.node, { scrollTop: 1000 });
      reader.maintain();
      expect(reader.listRef.scrollToEnd).not.toHaveBeenCalled();

      settleAfterGrowth(reader);

      expect(reader.onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(reader.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it.each([1500, 1700])(
      "keeps a proved arrival when its former target remeasures before recovery ends: %s",
      (scrollHeightAtArrival) => {
        const reader = mountDetachedReader();
        const { listRef, node } = reader;
        listRef.setRowSize(FAKE_LAST_ROW_KEY, 300);
        fireNativeScroll(node);
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: 300 }));
        shim.setGeometry(node, {
          scrollTop: 1000,
          scrollHeight: scrollHeightAtArrival,
        });
        fireNativeScroll(node);
        expect(reader.onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();

        listRef.setRowSize(FAKE_LAST_ROW_KEY, 350);
        shim.setGeometry(node, { scrollHeight: scrollHeightAtArrival + 50 });
        reader.liftSuppression();
        reader.maintain();

        expect(reader.onFollowIntentChange).toHaveBeenCalledWith(true);
        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe("a toward-end reader and rows that move the end", () => {
    function mountDetachedReader() {
      const node = shim.makeNode({
        scrollTop: 700,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );
      // The list has measured the last row, so the gesture records a size
      // to compare against; it has rendered no element for it, so the end
      // is tracked by the row rather than by a tail block.
      listRef.setRowSize(FAKE_LAST_ROW_KEY, 300);
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
      return { node, listRef, onFollowIntentChange, result };
    }

    it.each([
      ["key", 999, true],
      ["key", 998, false],
      ["wheel", 999, false],
    ] as const)(
      "judges a %s landing at %i with fractional row movement",
      (input, top, follows) => {
        const { node, listRef, result, onFollowIntentChange } =
          mountDetachedReader();
        if (input === "key") {
          result.current.noteReaderGesture({
            direction: "toward-end",
            stepPx: top - node.scrollTop,
            keyEndScrollTop: 1000,
            freezeInFlightScroll: true,
            publishesReaderPosition: true,
          });
        }
        listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + 0.25);
        // Growth below the tracked row makes the original end the only proof.
        shim.setGeometry(node, { scrollTop: top, scrollHeight: 1550 });
        fireNativeScroll(node);
        expect(onFollowIntentChange.mock.calls).toEqual(
          follows ? [[true]] : [],
        );
      },
    );

    // Rows above the reader remeasure by 300px: the list moves the last row
    // and the reader down with them, so the end the wheel headed for is now
    // 300px further down than the offset it recorded.
    const SHIFT_PX = 300;

    it.each(["below-tail growth", "viewport growth alone"] as const)(
      "review 4920628439 attributes a stationary wheel through %s",
      (change) => {
        const { node, listRef, onFollowIntentChange, result } =
          mountDetachedReader();
        if (change === "below-tail growth") {
          listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX - SHIFT_PX);
          shim.setGeometry(node, { clientHeight: 501 });
        } else {
          shim.setGeometry(node, { clientHeight: 800, scrollHeight: 1800 });
        }

        expect(node.scrollTop).toBe(700);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
        result.current.followEndIfPermitted();

        if (change === "below-tail growth") {
          expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
          expect(listRef.scrollToEnd).not.toHaveBeenCalled();
        } else {
          expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
          expect(result.current.takeFollowGrant()?.cause).toBe(
            "reader-end-candidate",
          );
          expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
        }
      },
    );

    it.each(["native report", "maintenance read"] as const)(
      "review 4920628439 credits actual travel to an older shifted end on a %s",
      (observation) => {
        const { node, listRef, onFollowIntentChange, result } =
          mountDetachedReader();
        listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + SHIFT_PX);
        fireAnnouncedListAdjust(node, {
          scrollTop: 700 + SHIFT_PX,
          scrollHeight: 1950,
        });
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

        shim.setGeometry(node, { scrollTop: 1000 + SHIFT_PX });
        expect(node.scrollHeight - node.clientHeight - node.scrollTop).toBe(
          150,
        );
        if (observation === "native report") fireNativeScroll(node);
        else result.current.followEndIfPermitted();

        expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
        expect(result.current.takeFollowGrant()?.cause).toBe(
          "reader-end-candidate",
        );
        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      },
    );

    it.each([false, true])(
      "review 4920628453 admits momentum only from a visible lift, concealed=%s",
      (concealed) => {
        const { node, listRef, onFollowIntentChange, result } =
          mountDetachedReader();
        fireTouch(node, "touchstart", 400);
        fireTouch(node, "touchmove", 360);
        shim.setGeometry(node, { scrollTop: 740 });
        fireNativeScroll(node);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

        if (concealed) result.current.setConcealed(true);
        fireTouch(node, "touchend", 360);
        if (concealed) result.current.setConcealed(false);

        shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1650 });
        fireNativeScroll(node);
        if (concealed) {
          expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
          expect(listRef.scrollToEnd).not.toHaveBeenCalled();
        } else {
          expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
          expect(result.current.takeFollowGrant()?.cause).toBe(
            "reader-momentum-arrival",
          );
          expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
        }
      },
    );

    it("does not reattach a reader still short of the end the rows moved", () => {
      const { node, listRef, onFollowIntentChange } = mountDetachedReader();

      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + SHIFT_PX);
      // The list moves the reader and the last row down together, and says
      // so; the reader then carries on under their own steam, short of the
      // end those rows moved.
      fireAnnouncedListAdjust(node, {
        scrollTop: 700 + SHIFT_PX,
        scrollHeight: 2100,
      });
      shim.setGeometry(node, { scrollTop: 1000 + SHIFT_PX - 100 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("reattaches a fresh wheel that reaches the end the rows moved", () => {
      const { node, listRef, onFollowIntentChange } = mountDetachedReader();

      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + SHIFT_PX);
      fireAnnouncedListAdjust(node, {
        scrollTop: 700 + SHIFT_PX,
        scrollHeight: 1800,
      });
      shim.setGeometry(node, { scrollTop: 1000 + SHIFT_PX - 100 });
      fireNativeScroll(node);
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 100 }));
      shim.setGeometry(node, { scrollTop: 1000 + SHIFT_PX });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it.each([false, true])(
      "credits a wheel reaching the end after rows shrink: readerTravel=%s",
      (readerTravel) => {
        const { node, listRef, onFollowIntentChange } = mountDetachedReader();
        listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX - 50);
        fireAnnouncedListAdjust(node, { scrollTop: 650, scrollHeight: 1450 });
        if (readerTravel) shim.setGeometry(node, { scrollTop: 950 });
        fireNativeScroll(node);
        expect(
          onFollowIntentChange.mock.calls.some(
            ([following]) => following === true,
          ),
        ).toBe(readerTravel);
      },
    );

    it("credits one first wheel report through announced tail growth", () => {
      const { node, listRef, onFollowIntentChange } = mountDetachedReader();

      // Rows grow above the reader. The list carries the reader and tail by
      // the same 300px before the original wheel reports its own travel.
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + SHIFT_PX);
      fireAnnouncedListAdjust(node, {
        scrollTop: 700 + SHIFT_PX,
        scrollHeight: 1500 + SHIFT_PX,
      });
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      shim.setGeometry(node, { scrollTop: 1000 + SHIFT_PX });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("retires unreported shifted wheel travel when a reader is concealed", () => {
      const { node, listRef, result, onFollowIntentChange } =
        mountDetachedReader();
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + SHIFT_PX);
      fireAnnouncedListAdjust(node, {
        scrollTop: 700 + SHIFT_PX,
        scrollHeight: 1500 + SHIFT_PX,
      });
      result.current.setConcealed(true);
      shim.setGeometry(node, {
        scrollTop: 0,
        scrollHeight: 0,
        clientHeight: 0,
      });
      fireNativeScroll(node);
      shim.setGeometry(node, {
        scrollTop: 1000 + SHIFT_PX,
        scrollHeight: 1500 + SHIFT_PX,
        clientHeight: 500,
      });
      result.current.setConcealed(false);
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      node.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 40, bubbles: true }),
      );
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it.each(["direct", "relayed"] as const)(
      "withholds a delayed %s wheel while a concealed node retains its dimensions",
      (source) => {
        const { node, listRef, result, onFollowIntentChange } =
          mountDetachedReader();
        listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + SHIFT_PX);
        fireAnnouncedListAdjust(node, {
          scrollTop: 1000 + SHIFT_PX,
          scrollHeight: 1500 + SHIFT_PX,
        });
        result.current.setConcealed(true);
        const send = () => {
          if (source === "direct")
            node.dispatchEvent(
              new WheelEvent("wheel", { deltaY: 120, bubbles: true }),
            );
          else
            node.dispatchEvent(
              new CustomEvent(SANDBOX_SCROLL_GESTURE_EVENT, {
                bubbles: true,
                detail: { direction: "toward-end", source: "wheel" },
              }),
            );
        };
        send();
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
        result.current.setConcealed(false);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
        send();
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      },
    );

    it.each([
      { offset: 50, tail: 300, proves: true },
      { offset: 100, tail: 300, proves: true },
      { offset: -50, tail: 300, proves: true },
      { offset: -50, tail: -50, proves: true },
      { offset: -20, tail: -50, proves: true },
      { offset: 200, tail: -50, proves: false },
      { offset: 300, tail: 50, proves: false },
      { offset: 350, tail: 50, proves: false },
    ])(
      "isolates reader travel with announced offset $offset and tail shift $tail",
      ({ offset, tail, proves }) => {
        const { node, listRef, onFollowIntentChange } = mountDetachedReader();
        listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX + tail);
        fireAnnouncedListAdjust(node, {
          scrollTop: 700 + offset,
          scrollHeight: 1500 + tail,
        });
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

        shim.setGeometry(node, { scrollTop: 1000 + tail });
        fireNativeScroll(node);

        expect(
          onFollowIntentChange.mock.calls.some(([value]) => value === true),
        ).toBe(proves);
      },
    );

    it("credits a wheel to the shifted tail when shrink does not move the viewport", () => {
      const { node, listRef, onFollowIntentChange } = mountDetachedReader();
      listRef.setLastRowTop(FAKE_LAST_ROW_TOP_PX - 50);
      shim.setGeometry(node, { scrollHeight: 1450, scrollTop: 950 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("does not reattach a reader at an end the list may have moved unreadably", () => {
      const { node, listRef, onFollowIntentChange } = mountDetachedReader();

      // The list lays the transcript out as different rows: the row the
      // end was recorded against is gone, and the rows now standing cannot
      // say how far the list moved that end. The offset the reader arrives
      // at cannot be said to be the end they left.
      listRef.removeRow(FAKE_LAST_ROW_KEY);
      listRef.setRowTop("rechunked-row", 300);
      listRef.setRowTop("rechunked-last-row", 700);
      shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1540 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("control: reattaches when the turn the end was recorded against is re-keyed where it stood", () => {
      const { node, listRef, onFollowIntentChange } = mountDetachedReader();

      // The turn takes the server's id in place of its optimistic one: the
      // same turn, standing where it stood and as tall as it was, so the
      // end it recorded is still an end the reader can be said to reach.
      listRef.removeRow(FAKE_LAST_ROW_KEY);
      listRef.setRowTop("server-keyed-last-row", FAKE_LAST_ROW_TOP_PX);
      listRef.setRowSize("server-keyed-last-row", 300);
      shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1540 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("does not reattach once the end went unreadable, though the row's size came back", () => {
      // The reattach twin of the momentum case: a block in the last row
      // collapsed and reopened while the wheel's reader was short of the
      // end. The end moved by an amount nothing could read back, and the
      // size returning does not make it readable again.
      const { node, listRef, onFollowIntentChange } = mountDetachedReader();

      listRef.setRowSize(FAKE_LAST_ROW_KEY, 360);
      shim.setGeometry(node, { scrollTop: 900, scrollHeight: 1560 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      listRef.setRowSize(FAKE_LAST_ROW_KEY, 300);
      shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1700 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("still reattaches at the old end when only the tail grew", () => {
      const { node, listRef, onFollowIntentChange } = mountDetachedReader();

      shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1700 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    // The wheel moved the view nothing - the viewport grows just enough
    // to bring the end (recorded at the wheel) up onto the view by itself -
    // so no scroll report is ever owed and the report path above
    // (`fireNativeScroll`) never gets a chance to judge the candidate. Then
    // the tail outgrows even that: `scrollHeight` climbs further, which
    // would read as "nowhere near the live end" to `isChatTimelineAtStrictBottom`,
    // but the candidate's target is fixed to the content height the wheel
    // saw, so it is unmoved by content that landed after. Only a maintenance
    // read (`followEndIfPermitted`, as a real resize/data-change maintain
    // trigger would call it) ever looks again - left unseen, this reader
    // would stay detached at an end they asked for and already reached.
    it("reattaches a reader whose end a maintenance read alone catches, with no scroll report of its own, after the tail outgrows it", () => {
      const { node, listRef, onFollowIntentChange, result } =
        mountDetachedReader();

      // Viewport growth puts the wheel's target at 1500 - 800 = 700,
      // right at the view. Tail growth puts the live end at 1900 - 800 = 1100.
      shim.setGeometry(node, { clientHeight: 800, scrollHeight: 1900 });

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });
  });

  // `noteReaderGesture` and `handleTouchStart` replace or clear
  // `readerEndCandidateRef` when they advance the gesture generation,
  // so a stale candidate cannot be set up independently.
  describe("a toward-end reader's end arrival a maintenance read sees, refused", () => {
    function mountDetachedReader(
      isCorrectionSuppressed: (() => boolean) | undefined,
    ) {
      const node = shim.makeNode({
        scrollTop: 700,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isCorrectionSuppressed,
        }),
      );
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: 180 }));
      return { node, listRef, onFollowIntentChange, result };
    }

    it("does not reattach once a touch contact clears the pending candidate", () => {
      const { node, onFollowIntentChange, result } =
        mountDetachedReader(undefined);

      // The touch clears `readerEndCandidateRef` outright (`handleTouchStart`).
      fireTouch(node, "touchstart", 400);

      shim.setGeometry(node, { clientHeight: 800, scrollHeight: 1900 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      fireTouch(node, "touchend", 400);
    });

    it("does not reattach a met candidate while correction is suppressed", () => {
      const { onFollowIntentChange, node, result } = mountDetachedReader(
        () => true,
      );

      shim.setGeometry(node, { clientHeight: 800, scrollHeight: 1900 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    // The candidate is read fresh every call, so a reader who
    // moves away for real between the clamp and the maintenance read is
    // judged by where they ended up, not by a momentary match the clamp
    // alone would have produced.
    it("does not reattach once the reader has genuinely moved further away since the clamp", () => {
      const { node, onFollowIntentChange, result } =
        mountDetachedReader(undefined);

      // The viewport grows to 800 (candidate threshold 1500-800=700,
      // exactly the wheel's own offset - momentarily "met" if read here).
      shim.setGeometry(node, { clientHeight: 800 });
      // Before any read, the reader's own further scroll away is reported.
      shim.setGeometry(node, { scrollTop: 600 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });
  });

  it("owns an animated go-live operation until its fresh-DOM landing resolves", () => {
    const node = shim.makeNode({
      scrollTop: 200,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.beginOwnedEndNavigation();
    shim.setGeometry(node, { scrollTop: 650 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).not.toHaveBeenLastCalledWith(false);

    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);
    result.current.completeOwnedEndNavigation(result.current.isAtStrictEnd());
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
  });

  it("lets owned end navigation supersede a gesture arm", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    result.current.beginOwnedEndNavigation();
    shim.setGeometry(node, { scrollTop: 700 });
    fireNativeScroll(node);

    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);
    result.current.completeOwnedEndNavigation(true);
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("yields an owned go-live operation to recognized reader input", () => {
    const node = shim.makeNode({
      scrollTop: 500,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.beginOwnedEndNavigation();
    shim.setGeometry(node, { scrollTop: 800 });
    fireNativeScroll(node);
    result.current.noteReaderGesture({
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    });
    shim.setGeometry(node, { scrollTop: 700 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("maintenance does not grant at a strict bottom without proof", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // Subsequent growth cannot pull the detached reader.
    shim.setGeometry(node, { scrollHeight: 1700 });
    fireResizeObservers();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("does not grant merely because unproven content no longer overflows", () => {
    const node = shim.makeNode({
      scrollTop: 0,
      scrollHeight: 320,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, false, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("keeps a suppressed hydration edge visibly detached", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: () => true,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("review regression: downward scroll that remains non-bottom cannot reacquire", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node); // confirm at edge

    // Detach far above.
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollTop: 200 });
    fireNativeScroll(node);
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // Scroll DOWNWARD again but still 200px short of the (grown) end -
    // exact counter-example against a numeric baseline.
    shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1700 });
    fireNativeScroll(node);
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("review regression: library catch-up then upward detach above the old numeric position", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node);

    // Catch-up scroll moves further down (still at the edge as content grew).
    shim.setGeometry(node, { scrollTop: 1200, scrollHeight: 1700 });
    fireNativeScroll(node);
    expect(
      isChatTimelineAtStrictBottom({
        scrollTop: 1200,
        scrollHeight: 1700,
        clientHeight: 500,
      }),
    ).toBe(true);

    // Reader detaches upward to 1100 - ABOVE the very first observed 1000,
    // but 400px from the true end. A numeric "hasn't decreased since 1000"
    // baseline would wrongly grant follow here; the latch must not.
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollTop: 1100 });
    fireNativeScroll(node);
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("review regression: sub-epsilon scrollTop change while distance remains >1px", () => {
    const node = shim.makeNode({
      scrollTop: 200,
      scrollHeight: 1700,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        false,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node);

    shim.setGeometry(node, { scrollTop: 200.4 }); // sub-1px nudge, still ~1000px away
    fireNativeScroll(node);
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("review regression: MVCP/virtualization remap without reader input retains permission", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node);

    // A real DOM scrollTop write matching MVCP's own coordinate remap,
    // announced as the list announces it. With no publishing reader input,
    // this layout-owned report cannot revoke the existing follow intent and
    // immediately starts correction.
    moveChatTimelineScroller(node, 300, () =>
      shim.setGeometry(node, { scrollTop: 300, scrollHeight: 1500 }),
    );
    fireNativeScroll(node);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("review regression: hidden 0x0 reveal does not overwrite a restored free-reading permission", () => {
    // Mount hidden (0x0) with a restored NON-bottom intent
    // (`initialScrollAtEnd=false`).
    const node = shim.makeNode({
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        false,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );

    // A resize/scroll event can still fire while hidden (0x0) - must be
    // ignored as unmeasurable, not treated as a confirmed edge.
    fireResizeObservers();
    fireNativeScroll(node);

    // Reveal at the restored free-reading coordinate - far from the end.
    shim.setGeometry(node, {
      scrollTop: 500,
      scrollHeight: 2000,
      clientHeight: 500,
    });
    fireResizeObservers();

    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // Immediate growth right after reveal must also stay pixel-stable.
    shim.setGeometry(node, { scrollHeight: 2200 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("review regression: silent detach then item-size/footer/viewport callbacks with no preparatory rerender do not follow", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node);

    // Recognized reader intent plus DOM-only detach - no React render
    // anywhere in this sequence.
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollTop: 200 });
    fireNativeScroll(node);

    // Item-size callback equivalent (component-level wiring calls
    // `followEndIfPermitted` directly from `onItemSizeChanged` - this proves
    // the latch itself denies it regardless of caller).
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // Footer/header measurement equivalent.
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // Viewport-layout trigger: the latch's OWN ResizeObserver fires with NO
    // React render at all.
    fireResizeObservers();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("confirms permission at the strict edge and follows on every real maintain trigger", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node);

    // Content grows past the confirmed edge - there is now something to
    // correct, so a maintain trigger must actually call `scrollToEnd`.
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);

    shim.setGeometry(node, { scrollHeight: 1900 });
    fireResizeObservers();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);
  });

  it("a viewport resize alone does not revoke permission (symmetric to content growth)", () => {
    // A container resize (clientHeight shrinking - composer growing taller,
    // eating into the list's height) moves the strict-edge distance exactly
    // like content growth does, with scrollTop untouched. Treating that as
    // "the reader detached" would be the same unsoundness content growth
    // already had to be protected against - the resize observer must only
    // TRIGGER a follow attempt against the EXISTING permission, never itself
    // decide permission from post-resize geometry.
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node); // confirm following

    // Shrink the viewport - distance is now > epsilon with NO scrollTop
    // change at all.
    shim.setGeometry(node, { clientHeight: 450 });
    fireResizeObservers();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1); // catches up

    // A LATER resize with no further scrollTop movement must still be
    // treated as following (permission was never revoked) - if the resize
    // itself had wrongly cleared permission, this would silently no-op.
    shim.setGeometry(node, { clientHeight: 400 });
    fireResizeObservers();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);
  });

  it("skips a redundant scrollToEnd when already exactly at the edge (no invented navigation)", () => {
    // A destructive mutation the UA itself already clamped to the new max
    // lands exactly at the edge with no reader-earned follow behind it -
    // `followEndIfPermitted` must not issue an imperative call that has
    // nothing to correct.
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node);

    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
  });

  it("re-acquires only after a fresh measured <=1px edge, not merely on any downward motion", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );
    fireNativeScroll(node);

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollTop: 200 });
    fireNativeScroll(node);
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // Move downward but still short of the edge.
    shim.setGeometry(node, { scrollTop: 900 });
    fireNativeScroll(node);
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // Finally reach the true edge - permission re-acquires, but there is
    // nothing to correct yet (already there), so no call happens here...
    shim.setGeometry(node, { scrollTop: 1000 });
    fireNativeScroll(node);
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // ...until growth actually needs catching up, which proves permission
    // really was re-acquired (not still denied from the earlier detach).
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("regression: a sub-epsilon bottom report cannot disarm an owned free navigation", () => {
    // Minimap/find/deep-link jump issued while latched at the strict bottom.
    // An ANIMATED jump's first smooth-scroll frame moves <1px, so its scroll
    // event still reads as strict-bottom geometry; that report must not
    // consume the armed departure, or every later (genuinely departing)
    // report is classified layout-owned and a correction burst yanks the
    // jump straight back to the tail.
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    // navigateToMessage's exact sequence for a minimap click:
    result.current.noteReaderGesture({
      direction: "indeterminate",
      freezeInFlightScroll: false,
      publishesReaderPosition: false,
    });
    result.current.beginOwnedFreeNavigation();

    // First animated frame: still inside the 1px strict-bottom epsilon.
    shim.setGeometry(node, { scrollTop: 999.5 });
    fireNativeScroll(node);

    // Streaming/layout maintenance in the gap must not create a competing
    // bottom correction before the navigation genuinely leaves the edge.
    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();

    // Subsequent frames genuinely leave the bottom.
    shim.setGeometry(node, { scrollTop: 900 });
    fireNativeScroll(node);
    shim.setGeometry(node, { scrollTop: 400 });
    fireNativeScroll(node);
    for (let i = 0; i < 12; i++) flushAnimationFrame();

    // Follow releases to the navigation; no corrective snap-back is issued.
    expect(listRef.scrollToEnd).not.toHaveBeenCalled();
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
  });

  it("corrects a toward-end wheel whose report lands short of a tail that grew while following", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );
    fireNativeScroll(node); // confirm following at the strict bottom

    // The tail grows while following; the reader is now 200px short of it.
    shim.setGeometry(node, { scrollHeight: 1700 });
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);

    // The wheel's native report lands short of the grown tail.
    shim.setGeometry(node, { scrollTop: 1100 });
    fireNativeScroll(node);

    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  it("replaces an unreported away-from-end arm with a toward-end wheel and corrects", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );
    fireNativeScroll(node); // confirm following at the strict bottom

    shim.setGeometry(node, { scrollHeight: 1700 });
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    // The away-from-end wheel's native scroll report has not arrived yet.
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  it("does not supersede a pending end correction with a toward-end wheel while following", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    listRef.scrollToEnd.mockImplementation(
      () => new Promise<void>(() => undefined),
    );
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    shim.setGeometry(node, { scrollHeight: 1700 });
    result.current.followEndIfPermitted();
    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: 120 }));

    expect(listRef.scrollToOffset).not.toHaveBeenCalled();
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
  });

  it("follows a toward-end wheel at the bottom when no scroll event arrives after it", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );
    fireNativeScroll(node); // confirm at the strict bottom

    node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    shim.setGeometry(node, { scrollTop: 200 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

    // Geometry returns to the strict bottom with no scroll event delivered.
    shim.setGeometry(node, { scrollTop: 1000 });
    node.dispatchEvent(new WheelEvent("wheel", { deltaY: 120, bubbles: true }));

    expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
  });

  it("also observes the legend-list content container child so its own resize follows", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const content = document.createElement("div");
    content.className = "legend-list-content-container";
    node.appendChild(content);
    const listRef = makeFakeListRef(node);
    renderHook(() =>
      useChatTimelineFollowLatch(
        listRef,
        true,
        true,
        DEFAULT_FOLLOW_LATCH_OPTIONS,
      ),
    );

    const [observer] = capturedResizeObservers;
    expect(observer.observedTargets).toContain(content);

    fireNativeScroll(node);
    shim.setGeometry(node, { scrollHeight: 1700 });
    fireResizeObservers();

    expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
  });

  describe("a detached reader with no scroll report of their own", () => {
    const VIEW_HEIGHT_PX = 500;
    const DETACHED_TOP_PX = 900;

    function mountDetached(options: {
      readonly initialScrollAtEnd: boolean;
      readonly scrollTop: number;
      readonly isCorrectionSuppressed: (() => boolean) | undefined;
    }) {
      const node = shim.makeNode({
        scrollTop: options.scrollTop,
        scrollHeight: 1500,
        clientHeight: VIEW_HEIGHT_PX,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, options.initialScrollAtEnd, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isCorrectionSuppressed: options.isCorrectionSuppressed,
        }),
      );
      return { node, listRef, onFollowIntentChange, result };
    }

    /** The end shrinks onto the reader at `offset`, then regrows past them. */
    function expectHeldThroughShrinkAndRegrowth(
      mounted: {
        readonly node: HTMLDivElement;
        readonly listRef: FakeListRef;
        readonly onFollowIntentChange: Mock<(follow: boolean) => void>;
        readonly result: { readonly current: ChatTimelineFollowLatch };
      },
      offset: number,
    ): void {
      const { node, listRef, onFollowIntentChange, result } = mounted;

      shim.setGeometry(node, { scrollHeight: offset + VIEW_HEIGHT_PX });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: offset + VIEW_HEIGHT_PX + 200 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);
      flushAnimationFrame();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(offset);
    }

    it("stays detached when the end shrinks onto an owned free navigation's landing and regrows", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: true,
        scrollTop: 1000,
        isCorrectionSuppressed: undefined,
      });
      const { node, result } = mounted;

      result.current.beginOwnedFreeNavigation();
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      result.current.completeOwnedFreeNavigation(undefined);

      expectHeldThroughShrinkAndRegrowth(mounted, DETACHED_TOP_PX);
    });

    it("stays detached when the end shrinks onto an explicit detach at a view off the end and regrows", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: true,
        scrollTop: 1000,
        isCorrectionSuppressed: undefined,
      });

      // A validated restore lands the view off the end, then detaches.
      shim.setGeometry(mounted.node, { scrollTop: DETACHED_TOP_PX });
      mounted.result.current.setFollowIntent(false);

      expectHeldThroughShrinkAndRegrowth(mounted, DETACHED_TOP_PX);
    });

    it("stays detached when the end shrinks onto a mount off the end, once a report takes the departure, and regrows", () => {
      let restoreHolds = true;
      const mounted = mountDetached({
        initialScrollAtEnd: false,
        scrollTop: DETACHED_TOP_PX,
        isCorrectionSuppressed: () => restoreHolds,
      });
      const { node } = mounted;

      // Nothing reads the view after the restore lifts: the report is the
      // first thing to see a view that is theirs.
      restoreHolds = false;
      shim.setGeometry(node, { scrollTop: 950 });
      fireNativeScroll(node);

      expectHeldThroughShrinkAndRegrowth(mounted, 950);
    });

    it("stays detached when the end shrinks onto a mount off the end, once a read takes the departure, and regrows", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: false,
        scrollTop: DETACHED_TOP_PX,
        isCorrectionSuppressed: undefined,
      });

      mounted.result.current.followEndIfPermitted();

      expectHeldThroughShrinkAndRegrowth(mounted, DETACHED_TOP_PX);
    });

    it("stays detached when the end shrinks onto an owned end navigation that landed off the end, and regrows", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: true,
        scrollTop: 1000,
        isCorrectionSuppressed: undefined,
      });
      const { node, result } = mounted;

      result.current.beginOwnedEndNavigation();
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      result.current.completeOwnedEndNavigation(false);

      expectHeldThroughShrinkAndRegrowth(mounted, DETACHED_TOP_PX);
    });

    it("takes no departure at a partial offset while a restore suppresses correction, and holds the reader at the validated landing", () => {
      let restoreHolds = true;
      const mounted = mountDetached({
        initialScrollAtEnd: false,
        scrollTop: 300,
        isCorrectionSuppressed: () => restoreHolds,
      });
      const { node, result } = mounted;

      // The restore is still moving the view: a read and a report at its
      // partial offset are not a departure.
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      // It lands higher up the end's reach, then validates and detaches.
      restoreHolds = false;
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      result.current.setFollowIntent(false);

      // The end meets the landing, not the partial offset the restore passed.
      expectHeldThroughShrinkAndRegrowth(mounted, DETACHED_TOP_PX);
    });

    it("takes nothing from an explicit detach on the strict bottom, then holds the reader a read finds off the end", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: true,
        scrollTop: 1000,
        isCorrectionSuppressed: undefined,
      });
      const { node, result } = mounted;

      result.current.setFollowIntent(false);
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      result.current.followEndIfPermitted();

      expectHeldThroughShrinkAndRegrowth(mounted, DETACHED_TOP_PX);
    });

    it("carries an owed-then-taken departure through an announced write, so the end meeting the carried offset holds them", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: false,
        scrollTop: DETACHED_TOP_PX,
        isCorrectionSuppressed: undefined,
      });
      const { node, result } = mounted;

      result.current.followEndIfPermitted();
      // The list inserts 400px above the reader and compensates.
      shim.setGeometry(node, { scrollHeight: 1900 });
      moveChatTimelineScroller(node, 1300, () => {
        shim.setGeometry(node, { scrollTop: 1300 });
      });

      expectHeldThroughShrinkAndRegrowth(mounted, 1300);
    });

    /** A reader whose strict-bottom reports a suppressed restore refuses to
     *  follow: it detaches them with no departure recorded. */
    function mountUnderRefusedRestore(options: {
      readonly initialScrollAtEnd: boolean;
      readonly scrollTop: number;
    }) {
      const node = shim.makeNode({
        scrollTop: options.scrollTop,
        scrollHeight: 1500,
        clientHeight: VIEW_HEIGHT_PX,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const restore = { holds: false };
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, options.initialScrollAtEnd, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isCorrectionSuppressed: () => restore.holds,
          resolveSuppressedEndLanding: () => false,
        }),
      );
      return { node, listRef, onFollowIntentChange, result, restore };
    }

    it("stays detached when a refused restore's strict-bottom report detached them, the view then left the end, and the end shrinks onto them and regrows", () => {
      const mounted = mountUnderRefusedRestore({
        initialScrollAtEnd: true,
        scrollTop: 1000,
      });
      const { node, onFollowIntentChange, result, restore } = mounted;

      restore.holds = true;
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      restore.holds = false;
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      result.current.followEndIfPermitted();

      expectHeldThroughShrinkAndRegrowth(mounted, DETACHED_TOP_PX);
    });

    /** A reader moves short of the end, which then shrinks onto them. */
    function followingReaderDepartedAndArrived(options: {
      readonly initialScrollAtEnd: boolean;
      readonly followBeforeDeparture: (result: {
        readonly current: ChatTimelineFollowLatch;
      }) => void;
    }): void {
      const restore = { holds: false };
      const mounted = mountDetached({
        initialScrollAtEnd: options.initialScrollAtEnd,
        scrollTop: 1000,
        isCorrectionSuppressed: () => restore.holds,
      });
      const { node, onFollowIntentChange, result } = mounted;
      options.followBeforeDeparture(result);

      restore.holds = true;
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      fireNativeScroll(node);
      restore.holds = false;
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollTop: 950 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 950 + VIEW_HEIGHT_PX });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    }

    it("keeps a short move detached after an explicit follow", () => {
      followingReaderDepartedAndArrived({
        initialScrollAtEnd: false,
        followBeforeDeparture: (result) => result.current.setFollowIntent(true),
      });
    });

    it("keeps a short move detached after an owned end navigation", () => {
      followingReaderDepartedAndArrived({
        initialScrollAtEnd: true,
        followBeforeDeparture: (result) => {
          result.current.beginOwnedEndNavigation();
          result.current.completeOwnedEndNavigation(true);
        },
      });
    });

    it("keeps a short move detached after an explicit following intent", () => {
      followingReaderDepartedAndArrived({
        initialScrollAtEnd: true,
        followBeforeDeparture: (result) => result.current.setFollowIntent(true),
      });
    });

    it("takes no partial offset from a read while a restore suppresses correction, so the view they settle on is taken", () => {
      let restoreHolds = true;
      const mounted = mountDetached({
        initialScrollAtEnd: false,
        scrollTop: 700,
        isCorrectionSuppressed: () => restoreHolds,
      });
      const { node, result } = mounted;

      result.current.followEndIfPermitted();
      // The restore carries the view to 900 without a report, then lifts with
      // no transition after it.
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      restoreHolds = false;
      result.current.followEndIfPermitted();

      expectHeldThroughShrinkAndRegrowth(mounted, DETACHED_TOP_PX);
    });

    it("replaces an older departure with the view a navigation settles them on", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: true,
        scrollTop: 1000,
        isCorrectionSuppressed: undefined,
      });
      const { node, result } = mounted;

      // Their wheel departs them at 900.
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      fireNativeScroll(node);

      // A navigation lands them 50px farther on, unreported.
      result.current.beginOwnedFreeNavigation();
      shim.setGeometry(node, { scrollTop: 950 });
      result.current.completeOwnedFreeNavigation(undefined);

      expectHeldThroughShrinkAndRegrowth(mounted, 950);
    });

    it("does not treat a later content shrink as an unreported arrival", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: true,
        scrollTop: 1000,
        isCorrectionSuppressed: undefined,
      });
      const { node, onFollowIntentChange, result } = mounted;

      result.current.beginOwnedFreeNavigation();
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
      result.current.completeOwnedFreeNavigation(undefined);

      shim.setGeometry(node, { scrollTop: 950 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 950 + VIEW_HEIGHT_PX });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("keeps a detach at the strict bottom until there is proof", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: true,
        scrollTop: 1000,
        isCorrectionSuppressed: undefined,
      });
      const { onFollowIntentChange, result } = mounted;

      result.current.setFollowIntent(false);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("takes no departure from a view that cannot be measured, so the first measurable view is theirs", () => {
      const mounted = mountDetached({
        initialScrollAtEnd: true,
        scrollTop: 1000,
        isCorrectionSuppressed: undefined,
      });
      const { node, result } = mounted;

      // A hidden pane reports no height, with the view at 900.
      shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX, clientHeight: 0 });
      result.current.setFollowIntent(false);

      shim.setGeometry(node, { scrollTop: 950, clientHeight: VIEW_HEIGHT_PX });
      result.current.followEndIfPermitted();

      expectHeldThroughShrinkAndRegrowth(mounted, 950);
    });

    describe("controls", () => {
      it("follows a navigated reader whose own scroll reaches the end past their departure", () => {
        const mounted = mountDetached({
          initialScrollAtEnd: true,
          scrollTop: 1000,
          isCorrectionSuppressed: undefined,
        });
        const { node, onFollowIntentChange, result } = mounted;
        result.current.beginOwnedFreeNavigation();
        shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
        result.current.completeOwnedFreeNavigation(undefined);

        node.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
        shim.setGeometry(node, { scrollTop: 1000 });
        fireNativeScroll(node);

        expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
      });

      it("keeps a navigated reader detached when the end meets them without proof", () => {
        const mounted = mountDetached({
          initialScrollAtEnd: true,
          scrollTop: 1000,
          isCorrectionSuppressed: undefined,
        });
        const { node, onFollowIntentChange, result } = mounted;
        result.current.beginOwnedFreeNavigation();
        shim.setGeometry(node, { scrollTop: DETACHED_TOP_PX });
        result.current.completeOwnedFreeNavigation(undefined);
        shim.setGeometry(node, {
          scrollHeight: DETACHED_TOP_PX + VIEW_HEIGHT_PX,
        });
        result.current.followEndIfPermitted();
        fireNativeScroll(node);

        result.current.reconcileTurnAtRest();

        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      });

      it("does not follow when a short wheel is met by a shrinking end", () => {
        let restoreHolds = true;
        const mounted = mountDetached({
          initialScrollAtEnd: false,
          scrollTop: DETACHED_TOP_PX,
          isCorrectionSuppressed: () => restoreHolds,
        });
        const { node, onFollowIntentChange, result } = mounted;

        // Neither the mount's read nor a report took what the mount owes.
        restoreHolds = false;
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: 40 }));
        shim.setGeometry(node, {
          scrollHeight: DETACHED_TOP_PX + VIEW_HEIGHT_PX,
        });
        result.current.followEndIfPermitted();

        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      });
    });
  });

  describe("completeOwnedFreeNavigation", () => {
    it("follows a strict-bottom landing even while reattach is suppressed", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          onFollowIntentChange,
          onReaderGesture: undefined,
          isCorrectionSuppressed: undefined,
          resolveSuppressedEndLanding: undefined,
          isReattachSuppressed: () => true,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );

      result.current.beginOwnedFreeNavigation();
      result.current.completeOwnedFreeNavigation(undefined);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("detaches when its landing is away from the bottom", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          onFollowIntentChange,
          onReaderGesture: undefined,
          isCorrectionSuppressed: undefined,
          resolveSuppressedEndLanding: undefined,
          isReattachSuppressed: undefined,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );

      result.current.beginOwnedFreeNavigation();
      shim.setGeometry(node, { scrollTop: 200 });
      result.current.completeOwnedFreeNavigation(undefined);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("follows when the navigation's own departure report already consumed its arm", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          onFollowIntentChange,
          onReaderGesture: undefined,
          isCorrectionSuppressed: undefined,
          resolveSuppressedEndLanding: undefined,
          isReattachSuppressed: undefined,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );

      result.current.beginOwnedFreeNavigation();
      // The navigation's own first report departs the strict bottom,
      // consuming its arm exactly as a reader gesture's report would.
      shim.setGeometry(node, { scrollTop: 400 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      // It then lands back at the strict bottom. That report is still the
      // navigation's: follow waits for its completion, so no correction can
      // start under it and outlive it.
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      result.current.completeOwnedFreeNavigation(undefined);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("is a no-op once reader input has abandoned the navigation", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          onFollowIntentChange,
          onReaderGesture: undefined,
          isCorrectionSuppressed: undefined,
          resolveSuppressedEndLanding: undefined,
          isReattachSuppressed: undefined,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );

      result.current.beginOwnedFreeNavigation();
      result.current.noteReaderGesture({
        direction: "indeterminate",
        freezeInFlightScroll: true,
        publishesReaderPosition: false,
      });
      // Land away from the bottom - a landing an owned navigation would
      // otherwise read as its own detaching landing.
      shim.setGeometry(node, { scrollTop: 300 });
      result.current.completeOwnedFreeNavigation(undefined);

      expect(onFollowIntentChange).not.toHaveBeenCalled();
    });

    it("is a no-op once a touch contact has begun", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          onFollowIntentChange,
          onReaderGesture: undefined,
          isCorrectionSuppressed: undefined,
          resolveSuppressedEndLanding: undefined,
          isReattachSuppressed: undefined,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );

      result.current.beginOwnedFreeNavigation();
      fireTouch(node, "touchstart", 100);
      shim.setGeometry(node, { scrollTop: 300 });
      result.current.completeOwnedFreeNavigation(undefined);

      expect(onFollowIntentChange).not.toHaveBeenCalled();
    });

    it("without a prior begin is a no-op", () => {
      const node = shim.makeNode({
        scrollTop: 300,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          onFollowIntentChange,
          onReaderGesture: undefined,
          isCorrectionSuppressed: undefined,
          resolveSuppressedEndLanding: undefined,
          isReattachSuppressed: undefined,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );

      result.current.completeOwnedFreeNavigation(undefined);

      expect(onFollowIntentChange).not.toHaveBeenCalled();
    });
  });

  it("cancelOwnedFreeNavigation does not grant from an unproven bottom report", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.beginOwnedFreeNavigation();
    shim.setGeometry(node, { scrollTop: 400 });
    fireNativeScroll(node);
    expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    onFollowIntentChange.mockClear();

    // Back at the strict bottom when cancelled: completing would follow here.
    shim.setGeometry(node, { scrollTop: 1000 });
    result.current.cancelOwnedFreeNavigation();
    expect(onFollowIntentChange).not.toHaveBeenCalled();

    fireNativeScroll(node);
    expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
  });

  it("beginOwnedFreeNavigation does not itself change follow intent", () => {
    const node = shim.makeNode({
      scrollTop: 1000,
      scrollHeight: 1500,
      clientHeight: 500,
    });
    const listRef = makeFakeListRef(node);
    const onFollowIntentChange = vi.fn();
    const { result } = renderHook(() =>
      useChatTimelineFollowLatch(listRef, true, true, {
        onFollowIntentChange,
        onReaderGesture: undefined,
        isCorrectionSuppressed: undefined,
        resolveSuppressedEndLanding: undefined,
        isReattachSuppressed: undefined,
        isTailOutsideList: undefined,
        onReaderContact: undefined,
      }),
    );

    result.current.beginOwnedFreeNavigation();

    expect(onFollowIntentChange).not.toHaveBeenCalled();
  });

  describe("while reattachment is suppressed", () => {
    interface SuppressedLatch {
      readonly node: HTMLDivElement;
      readonly listRef: FakeListRef;
      readonly onFollowIntentChange: Mock<(isFollowing: boolean) => void>;
      readonly latch: () => ChatTimelineFollowLatch;
      readonly setSuppressed: (suppressed: boolean) => void;
    }

    /** Mounts a following latch at the strict bottom whose reattachment
     *  suppression the test flips; `isCorrectionSuppressed` stays off. */
    function mountSuppressibleLatch(): SuppressedLatch {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(isFollowing: boolean) => void>();
      let suppressed = false;
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          onFollowIntentChange,
          onReaderGesture: undefined,
          isCorrectionSuppressed: undefined,
          resolveSuppressedEndLanding: undefined,
          isReattachSuppressed: () => suppressed,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );
      return {
        node,
        listRef,
        onFollowIntentChange,
        latch: () => result.current,
        setSuppressed: (next) => {
          suppressed = next;
        },
      };
    }

    /** The reader wheels away from the tail, then the transcript starts
     *  recovering underneath them. */
    function detachThenSuppress(mounted: SuppressedLatch): void {
      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
      shim.setGeometry(mounted.node, { scrollTop: 200 });
      fireNativeScroll(mounted.node);
      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(false);
      mounted.onFollowIntentChange.mockClear();
      mounted.setSuppressed(true);
    }

    /** A recovering commit shrinks the content and the browser clamps the
     *  reader's offset to the new end. */
    function clampToStrictBottom(node: HTMLDivElement): void {
      shim.setGeometry(node, { scrollTop: 150, scrollHeight: 650 });
    }

    it.each([
      ["a step to the new end", 700, true],
      ["a step short of it", 699, false],
    ] as const)(
      "checks %s after the tail remeasures before native wheel travel",
      (_, deltaY, follows) => {
        const mounted = mountSuppressibleLatch();
        detachThenSuppress(mounted);
        const { node, listRef } = mounted;
        listRef.setRowSize(FAKE_LAST_ROW_KEY, 300);
        node.dispatchEvent(new WheelEvent("wheel", { deltaY }));
        listRef.setRowSize(FAKE_LAST_ROW_KEY, 360);
        shim.setGeometry(node, { scrollHeight: 1560 });
        mounted.latch().followEndIfPermitted();
        listRef.setRowSize(FAKE_LAST_ROW_KEY, 200);
        shim.setGeometry(node, { scrollTop: 900, scrollHeight: 1400 });
        fireNativeScroll(node);
        shim.setGeometry(node, { scrollHeight: 1600 });
        mounted.setSuppressed(false);
        mounted.latch().followEndIfPermitted();
        expect(mounted.onFollowIntentChange.mock.calls).toEqual(
          follows ? [[true]] : [],
        );
      },
    );

    it.each([
      ["lands on it", 900, 800, true],
      ["stops short", 899, 800, false],
      ["passes it", 901, 800, false],
      ["could not reach it", 900, 699, false],
    ] as const)(
      "a wheel delivered after the shorter range grows again: %s",
      (_, top, deltaY, follows) => {
        const mounted = mountSuppressibleLatch();
        detachThenSuppress(mounted);
        const { node, listRef } = mounted;
        listRef.setRowSize(FAKE_LAST_ROW_KEY, 300);
        node.dispatchEvent(new WheelEvent("wheel", { deltaY }));
        // The inset falls away. The reply remeasures before Chromium
        // reports the wheel clamped to the shorter range.
        shim.setGeometry(node, { scrollHeight: 1400 });
        mounted.latch().followEndIfPermitted();
        listRef.setRowSize(FAKE_LAST_ROW_KEY, 500);
        shim.setGeometry(node, { scrollHeight: 1600 });
        mounted.latch().followEndIfPermitted();
        shim.setGeometry(node, { scrollTop: top });
        fireNativeScroll(node);
        mounted.setSuppressed(false);
        mounted.latch().followEndIfPermitted();
        expect(mounted.onFollowIntentChange.mock.calls).toEqual(
          follows ? [[true]] : [],
        );
      },
    );

    it("remembers End when maintenance sees the shorter landing first", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      mounted.latch().noteReaderGesture({
        direction: "toward-end",
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
        stepPx: 800,
      });
      shim.setGeometry(mounted.node, { scrollTop: 900, scrollHeight: 1400 });
      mounted.latch().followEndIfPermitted();
      shim.setGeometry(mounted.node, { scrollHeight: 1600 });
      mounted.setSuppressed(false);
      mounted.latch().followEndIfPermitted();
      expect(mounted.onFollowIntentChange.mock.calls).toEqual([[true]]);
    });

    it("does not count a list write to the shorter end as the wheel landing", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 800 }));
      fireAnnouncedListAdjust(mounted.node, {
        scrollTop: 900,
        scrollHeight: 1400,
      });
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollHeight: 1600 });
      mounted.setSuppressed(false);
      mounted.latch().followEndIfPermitted();
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it.each([
      ["wheel to the old end", 800, 900, true],
      ["wheel to the new end", 700, 900, true],
      ["short wheel", 699, 900, false],
      ["stationary reader", 0, 200, false],
      ["wheel up", -50, 150, false],
    ] as const)(
      "judges a shrinking end by the reader's step: %s",
      (_, delta, top, follows) => {
        const mounted = mountSuppressibleLatch();
        detachThenSuppress(mounted);
        const { node, onFollowIntentChange } = mounted;
        if (delta !== 0)
          node.dispatchEvent(new WheelEvent("wheel", { deltaY: delta }));
        shim.setGeometry(node, { scrollTop: top, scrollHeight: top + 500 });
        fireNativeScroll(node);
        shim.setGeometry(node, { scrollHeight: 1600 });
        mounted.setSuppressed(false);
        mounted.latch().followEndIfPermitted();
        expect(onFollowIntentChange.mock.calls).toEqual(
          follows ? [[true]] : [],
        );
      },
    );

    it.each(["reported", "maintenance", "coalesced"] as const)(
      "does not credit a list adjustment after short wheel travel (%s)",
      (ordering) => {
        const mounted = mountSuppressibleLatch();
        detachThenSuppress(mounted);
        mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
        shim.setGeometry(mounted.node, { scrollTop: 250 });
        if (ordering === "reported") fireNativeScroll(mounted.node);
        if (ordering === "maintenance") mounted.latch().followEndIfPermitted();
        fireAnnouncedListAdjust(mounted.node, {
          scrollTop: 1000,
          scrollHeight: 1500,
        });
        fireNativeScroll(mounted.node);
        shim.setGeometry(mounted.node, { scrollHeight: 1700 });
        mounted.setSuppressed(false);
        mounted.latch().followEndIfPermitted();
        expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
      },
    );

    it("does not credit a list move after viewport growth that stopped short", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
      shim.setGeometry(mounted.node, { clientHeight: 550 });
      fireAnnouncedListAdjust(mounted.node, {
        scrollTop: 950,
        scrollHeight: 1500,
      });
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      mounted.setSuppressed(false);
      mounted.latch().followEndIfPermitted();
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not treat a recovery clamp after a short wheel as the reader reaching the end", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);

      // The wheel travels toward the old end but stops well short of it.
      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
      shim.setGeometry(mounted.node, { scrollTop: 250 });
      fireNativeScroll(mounted.node);
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalled();

      // A recovery shrink brings the bottom to the reader, not vice versa.
      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);
      mounted.setSuppressed(false);
      mounted.latch().followEndIfPermitted();

      expect(mounted.onFollowIntentChange).not.toHaveBeenCalled();
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("does not revive a wheel whose first report was a recovery clamp", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);
      mounted.setSuppressed(false);
      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      fireNativeScroll(mounted.node);
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it.each([
      "announced move",
      "bare report",
      "bare maintenance",
      "bare strict bottom",
    ] as const)(
      "review recovery clamp does not reuse a wheel for a later %s",
      (observation) => {
        const mounted = mountSuppressibleLatch();
        detachThenSuppress(mounted);
        mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
        clampToStrictBottom(mounted.node);
        fireNativeScroll(mounted.node);
        expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);

        shim.setGeometry(mounted.node, { scrollHeight: 1700 });
        mounted.setSuppressed(false);
        mounted.latch().followEndIfPermitted();
        expect(mounted.node.scrollTop).toBe(150);
        expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);

        if (observation === "announced move") {
          fireAnnouncedListAdjust(mounted.node, {
            scrollTop: 1000,
            scrollHeight: 1700,
          });
          fireNativeScroll(mounted.node);
        } else {
          shim.setGeometry(mounted.node, {
            scrollTop: observation === "bare strict bottom" ? 1200 : 1000,
          });
          if (observation !== "bare maintenance")
            fireNativeScroll(mounted.node);
          else mounted.latch().followEndIfPermitted();
        }
        expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
      },
    );

    it("review recovery clamp credits fresh toward-end wheel travel after regrowth", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      mounted.setSuppressed(false);
      mounted.latch().followEndIfPermitted();
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);

      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 1050 }));
      shim.setGeometry(mounted.node, { scrollTop: 1200 });
      fireNativeScroll(mounted.node);
      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(true);
      expect(mounted.latch().takeFollowGrant()?.cause).toBe(
        "reader-end-candidate",
      );
    });

    it("does not credit a later layout jump as the short wheel's arrival", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      mounted.setSuppressed(false);
      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 50 }));
      shim.setGeometry(mounted.node, { scrollTop: 250 });
      fireNativeScroll(mounted.node);
      // The list's range and physical offset both change after the wheel stopped.
      shim.setGeometry(mounted.node, { scrollTop: 2000, scrollHeight: 2500 });
      fireNativeScroll(mounted.node);
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("requires fresh evidence after a reported short wheel while the tail grows", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      mounted.setSuppressed(false);
      mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 800 }));
      shim.setGeometry(mounted.node, { scrollTop: 250 });
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollTop: 1000, scrollHeight: 1700 });
      fireNativeScroll(mounted.node);
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      shim.setGeometry(mounted.node, { scrollTop: 1200 });
      fireNativeScroll(mounted.node);
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      mounted.node.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 30, bubbles: true }),
      );
      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it.each([false, true])(
      "does not revive a reported short wheel after separate range and offset changes: settled=%s",
      (settled) => {
        const mounted = mountSuppressibleLatch();
        detachThenSuppress(mounted);
        mounted.setSuppressed(false);
        mounted.node.dispatchEvent(new WheelEvent("wheel", { deltaY: 800 }));
        shim.setGeometry(mounted.node, { scrollTop: 250 });
        fireNativeScroll(mounted.node);
        if (settled) {
          mounted.node.dispatchEvent(
            new CustomEvent("legend-list-scroller-settled", {
              detail: "scroll",
            }),
          );
        }
        shim.setGeometry(mounted.node, { scrollHeight: 1700 });
        mounted.latch().followEndIfPermitted();
        shim.setGeometry(mounted.node, { scrollTop: 1000 });
        fireNativeScroll(mounted.node);
        expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      },
    );

    it("keeps a passive bottom detached when recovery ends without rendered-tail proof", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);

      mounted.setSuppressed(false);
      mounted.latch().followEndIfPermitted();
      for (let i = 0; i < 12; i++) flushAnimationFrame();

      expect(mounted.onFollowIntentChange).not.toHaveBeenCalled();
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("follows immediately when the reader wheels down at an unproven bottom", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);

      mounted.node.dispatchEvent(
        new WheelEvent("wheel", { deltaY: 100, bubbles: true }),
      );

      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("does not follow when an ancestor cancels the bottom wheel", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);
      const cancel = (event: WheelEvent): void => event.preventDefault();
      document.body.addEventListener("wheel", cancel, { passive: false });
      try {
        mounted.node.dispatchEvent(
          new WheelEvent("wheel", {
            deltaY: 100,
            bubbles: true,
            cancelable: true,
          }),
        );
      } finally {
        document.body.removeEventListener("wheel", cancel);
      }
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalled();
    });

    it("leaves a detached reader detached at a clamped native strict-bottom report, through the growth after it", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);

      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);

      // The recovery grows the transcript back away from the reader.
      shim.setGeometry(mounted.node, { scrollHeight: 1500 });
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      mounted.latch().followEndIfPermitted();
      fireResizeObservers();
      for (let i = 0; i < 12; i++) flushAnimationFrame();

      expect(mounted.onFollowIntentChange).not.toHaveBeenCalled();
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("leaves a detached reader detached when maintenance finds the clamped strict bottom", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);

      clampToStrictBottom(mounted.node);
      mounted.latch().followEndIfPermitted();
      fireResizeObservers();

      expect(mounted.onFollowIntentChange).not.toHaveBeenCalled();
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("follows a finger that moves the content to a shorter live tail", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      const { node } = mounted;
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);
      installEdgeLayout(node);
      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchmove", 230);
      shim.setGeometry(node, { scrollTop: 950, scrollHeight: 1450 });
      fireNativeScroll(node);
      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("follows a finger that reaches the tail", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);

      fireTouch(mounted.node, "touchstart", 300);
      shim.setGeometry(mounted.node, { scrollTop: 1000 });
      fireNativeScroll(mounted.node);

      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("does not treat a clamp under a stationary finger as an arrival", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      fireTouch(mounted.node, "touchstart", 300);
      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("follows an explicit go-live", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);

      mounted.latch().beginOwnedEndNavigation();
      shim.setGeometry(mounted.node, { scrollTop: 1000 });
      fireNativeScroll(mounted.node);
      mounted
        .latch()
        .completeOwnedEndNavigation(mounted.latch().isAtStrictEnd());

      expect(mounted.onFollowIntentChange).toHaveBeenCalledTimes(1);
      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("stays detached when it lifts with the reader settled away from the end", () => {
      const mounted = mountSuppressibleLatch();
      detachThenSuppress(mounted);
      clampToStrictBottom(mounted.node);
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollHeight: 1500 });

      mounted.setSuppressed(false);
      mounted.latch().followEndIfPermitted();

      expect(mounted.onFollowIntentChange).not.toHaveBeenCalled();
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("keeps a following reader following and correcting", () => {
      const mounted = mountSuppressibleLatch();
      mounted.setSuppressed(true);

      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      mounted.latch().followEndIfPermitted();

      expect(mounted.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalled();
    });
  });

  describe("a scroll report that nothing announced", () => {
    const AWAY_FROM_END_PUBLISHED = {
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
      viewportCanAnswer: true,
    } as const;

    // Following at the strict bottom with one report seen, so the latch knows
    // where the view should be.
    function followingWithLiveLedger() {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      const onReaderGesture = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          onReaderGesture,
        }),
      );
      fireNativeScroll(node);
      return { node, listRef, onFollowIntentChange, onReaderGesture, result };
    }

    function expectDeparted(mounted: {
      readonly onFollowIntentChange: Mock<(follow: boolean) => void>;
      readonly onReaderGesture: Mock;
    }): void {
      expect(mounted.onReaderGesture).toHaveBeenCalledTimes(1);
      expect(mounted.onReaderGesture).toHaveBeenCalledWith(
        AWAY_FROM_END_PUBLISHED,
      );
      expect(mounted.onFollowIntentChange).toHaveBeenLastCalledWith(false);
    }

    function expectNotDeparted(mounted: {
      readonly onFollowIntentChange: Mock<(follow: boolean) => void>;
      readonly onReaderGesture: Mock;
    }): void {
      expect(mounted.onReaderGesture).not.toHaveBeenCalled();
      expect(mounted.onFollowIntentChange).not.toHaveBeenCalledWith(false);
    }

    it("is the reader's silent pan: it publishes the departure", () => {
      const mounted = followingWithLiveLedger();

      shim.setGeometry(mounted.node, { scrollTop: 970 });
      fireNativeScroll(mounted.node);

      expectDeparted(mounted);
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("is not the reader's when the list announced the write it reports", () => {
      const mounted = followingWithLiveLedger();

      moveChatTimelineScroller(mounted.node, 900, () =>
        shim.setGeometry(mounted.node, { scrollTop: 900 }),
      );
      fireNativeScroll(mounted.node);

      expectNotDeparted(mounted);
    });

    it("is the reader's when it lands beyond what the list announced", () => {
      const mounted = followingWithLiveLedger();

      moveChatTimelineScroller(mounted.node, 900, () =>
        shim.setGeometry(mounted.node, { scrollTop: 900 }),
      );
      shim.setGeometry(mounted.node, { scrollTop: 870 });
      fireNativeScroll(mounted.node);

      expectDeparted(mounted);
    });

    it("is not the reader's when the browser clamped the view onto a lower end that an observation saw", () => {
      const mounted = followingWithLiveLedger();

      shim.setGeometry(mounted.node, { scrollHeight: 1460, scrollTop: 960 });
      mounted.result.current.followEndIfPermitted();
      // The end grows again before any report: the view is short of it.
      shim.setGeometry(mounted.node, { scrollHeight: 1520 });
      fireNativeScroll(mounted.node);

      expectNotDeparted(mounted);
    });

    it("is not the reader's when the browser clamped the view onto a lower end that only an announced write's start saw", () => {
      const mounted = followingWithLiveLedger();

      // The end dropped 9 and the browser clamped the view onto it; nothing
      // observed that.
      shim.setGeometry(mounted.node, { scrollHeight: 1491, scrollTop: 991 });
      moveChatTimelineScroller(mounted.node, 982, () =>
        shim.setGeometry(mounted.node, { scrollTop: 982 }),
      );
      fireNativeScroll(mounted.node);

      expectNotDeparted(mounted);
    });

    it("counts the latch's own correction write, so a pan after it departs unannounced", () => {
      const mounted = followingWithLiveLedger();

      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      mounted.result.current.followEndIfPermitted();
      expect(mounted.node.scrollTop).toBe(1200);

      shim.setGeometry(mounted.node, { scrollTop: 1150 });
      fireNativeScroll(mounted.node);

      expectDeparted(mounted);
    });

    // Retiring the end command can finish the list's first-paint scroll, and
    // the list then hands over the scroll report it held back while it
    // painted, inside the retirement.
    it("leaves the reader where they panned when retiring the end command reports their move again", () => {
      const mounted = followingWithLiveLedger();
      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      mounted.result.current.followEndIfPermitted();
      // The correction's write reaches the end, which ends the correction;
      // the end command it queued is still the list's.
      fireNativeScroll(mounted.node);
      mounted.listRef.cancelPendingScroll.mockImplementation((): boolean => {
        mounted.result.current.observeLiveGeometry();
        return true;
      });

      shim.setGeometry(mounted.node, { scrollTop: 1150 });
      fireNativeScroll(mounted.node);

      expect(mounted.listRef.cancelPendingScroll).toHaveBeenCalledTimes(1);
      expectDeparted(mounted);
      expect(mounted.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(mounted.node.scrollTop).toBe(1150);
    });

    it("does not depart a reader whose owned free navigation still owns the view", () => {
      const mounted = followingWithLiveLedger();
      shim.setGeometry(mounted.node, { scrollTop: 970 });
      fireNativeScroll(mounted.node);
      mounted.onReaderGesture.mockClear();
      mounted.result.current.beginOwnedFreeNavigation();
      // Follow resumes, which releases the navigation's arm; the navigation
      // is not over.
      mounted.result.current.completeOwnedEndNavigation(true);

      shim.setGeometry(mounted.node, { scrollTop: 940 });
      fireNativeScroll(mounted.node);

      expect(mounted.onReaderGesture).not.toHaveBeenCalled();
    });

    it("is not the reader's when an elastic overscroll sprang back after the content grew", () => {
      const mounted = followingWithLiveLedger();

      // iOS reports the rubber band past the end (max 1000).
      shim.setGeometry(mounted.node, { scrollTop: 1030 });
      fireNativeScroll(mounted.node);
      // Streaming grows the content before the spring-back report: 1000 is no
      // longer the strict bottom.
      shim.setGeometry(mounted.node, { scrollHeight: 1600 });
      shim.setGeometry(mounted.node, { scrollTop: 1000 });
      fireNativeScroll(mounted.node);

      expectNotDeparted(mounted);
    });

    it("is not the reader's when an observation saw the overscroll and the spring-back followed the growth", () => {
      const mounted = followingWithLiveLedger();

      shim.setGeometry(mounted.node, { scrollTop: 1030 });
      mounted.result.current.followEndIfPermitted();
      shim.setGeometry(mounted.node, { scrollHeight: 1600 });
      shim.setGeometry(mounted.node, { scrollTop: 1000 });
      fireNativeScroll(mounted.node);

      expectNotDeparted(mounted);
    });

    it("is not the reader's when the view bounced past the top of content that fits it", () => {
      const mounted = followingWithLiveLedger();

      // The content fits the view: the strict bottom is also the top.
      shim.setGeometry(mounted.node, {
        scrollHeight: 500,
        scrollTop: 0,
      });
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollTop: -30 });
      fireNativeScroll(mounted.node);

      expectNotDeparted(mounted);
    });

    // A drag toward the end announces itself (`touchmove`), which retires the
    // ledger until a report; the contact may lift before any report comes.
    function followingThroughAnAnnouncedDragThenLift() {
      const mounted = followingWithLiveLedger();
      fireTouch(mounted.node, "touchstart", 400);
      fireTouch(mounted.node, "touchmove", 380);
      fireTouch(mounted.node, "touchend", 380);
      mounted.onReaderGesture.mockClear();
      mounted.onFollowIntentChange.mockClear();
      return mounted;
    }

    it("is not the reader's when a contact lifted at the strict bottom moved nothing, and the end then grows", () => {
      const mounted = followingWithLiveLedger();

      fireTouch(mounted.node, "touchstart", 300);
      fireTouch(mounted.node, "touchend", 300);
      mounted.result.current.followEndIfPermitted();
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollHeight: 1540 });
      mounted.result.current.followEndIfPermitted();

      expectNotDeparted(mounted);
      expect(mounted.node.scrollTop).toBe(1040);
    });

    it("departs a pan that follows the lift of a contact that produced no report", () => {
      const mounted = followingThroughAnAnnouncedDragThenLift();

      // No touch or pointer event: the view just moves away from the end.
      shim.setGeometry(mounted.node, { scrollTop: 970 });
      fireNativeScroll(mounted.node);

      expectDeparted(mounted);
      expect(mounted.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    it("keeps following when the lifted contact's momentum reports move toward the end", () => {
      const mounted = followingThroughAnAnnouncedDragThenLift();

      // The content grows after the lift, so the end is 200 below the view and
      // momentum carries it toward that end, short of the strict bottom.
      shim.setGeometry(mounted.node, { scrollHeight: 1700 });
      shim.setGeometry(mounted.node, { scrollTop: 1100 });
      fireNativeScroll(mounted.node);

      expectNotDeparted(mounted);
    });

    it("publishes a detached reader's further pan once, not again", () => {
      const mounted = followingWithLiveLedger();
      shim.setGeometry(mounted.node, { scrollTop: 970 });
      fireNativeScroll(mounted.node);
      shim.setGeometry(mounted.node, { scrollTop: 900 });
      fireNativeScroll(mounted.node);

      expectDeparted(mounted);
    });
  });

  describe("a free reader's gesture away from the end, once its scroll lands", () => {
    // Mounting free at the strict bottom (the W4 state) must not let the
    // layout effect's own mount-time `followEndIfPermitted` reconcile it back
    // to following before the gesture ever arms: hold reattachment off
    // through the mount, as a restored reading position would, then settle.
    function freeReader(geometry: ControllableGeometry) {
      const node = shim.makeNode(geometry);
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn<(follow: boolean) => void>();
      let restoreHolds = true;
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
          isReattachSuppressed: () => restoreHolds,
          isTailOutsideList: undefined,
          onReaderContact: undefined,
        }),
      );
      restoreHolds = false;
      return { node, listRef, onFollowIntentChange, result };
    }

    it("carries the wheel's armed start through an announced write, so its own landing still releases it", () => {
      const { node, onFollowIntentChange, result } = freeReader({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));

      // The list inserts 400px above the reader and compensates, announcing
      // the write as it lands.
      shim.setGeometry(node, { scrollHeight: 1900 });
      moveChatTimelineScroller(node, 1400, () => {
        shim.setGeometry(node, { scrollTop: 1400 });
      });
      fireNativeScroll(node);

      // The wheel's own scroll now lands, 40 above where the list left them.
      shim.setGeometry(node, { scrollTop: 1360 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      // They reach the end with no input event of their own.
      shim.setGeometry(node, { scrollTop: 1400 });
      fireNativeScroll(node);
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("keeps a free landing detached through a pad clamp and turn rest", () => {
      const { node, onFollowIntentChange, result } = freeReader({
        scrollTop: 900,
        scrollHeight: 1500,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));

      // The wheel's own scroll lands, clearly away from the end.
      shim.setGeometry(node, { scrollTop: 860 });
      fireNativeScroll(node);

      // The end comes up to meet them: an end pad releasing, no farther than
      // where they landed.
      shim.setGeometry(node, { scrollHeight: 1360 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      // A later frame of the same wheel lands farther up, the pad still
      // releasing in step with it.
      shim.setGeometry(node, { scrollTop: 820, scrollHeight: 1320 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    // Their wheel's next frame lands farther up: the departure moves there,
    // so the end coming to them mid-turn still holds them.
    it("a free reader's wheel stays held when a shrinking end meets them", () => {
      const { node, listRef, onFollowIntentChange, result } = freeReader({
        scrollTop: 900,
        scrollHeight: 1500,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -80 }));
      shim.setGeometry(node, { scrollTop: 860 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 820 });
      fireNativeScroll(node);

      shim.setGeometry(node, { scrollHeight: 1320 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      shim.setGeometry(node, { scrollHeight: 1360 });
      result.current.followEndIfPermitted();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(820);

      shim.setGeometry(node, { scrollHeight: 1320 });
      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    // The landing's report is their departure, so the end meeting them where
    // they landed, with no turn running, is the list's.
    it("with no turn running, the end meeting a free reader where their wheel landed leaves them detached, and a regrowth does not pull them", () => {
      const { node, listRef, onFollowIntentChange, result } = freeReader({
        scrollTop: 900,
        scrollHeight: 1500,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: 860 });
      fireNativeScroll(node);

      shim.setGeometry(node, { scrollHeight: 1360 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 1460 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(860);
    });

    it("does not follow at turn rest after an unproven bottom report", () => {
      const { node, onFollowIntentChange, result } = freeReader({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));

      // The wheel's only report reads the strict bottom: its landing and an
      // end-pad release in the same step.
      shim.setGeometry(node, { scrollTop: 960, scrollHeight: 1460 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("leaves an arm with no report to follow held at the turn's rest, and nothing then corrects its departure", () => {
      const { node, onFollowIntentChange, result } = freeReader({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));

      // No report of the wheel's scroll has arrived yet.
      result.current.reconcileTurnAtRest();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      // The wheel's own scroll lands and departs them; nothing corrects it.
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("does not release an overscrolled wheel's arm on its spring-back to the clamped end", () => {
      const { node, onFollowIntentChange } = freeReader({
        scrollTop: 1010,
        scrollHeight: 1500,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));

      // The browser springs the elastic overscroll back to the real,
      // unpadded end.
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("row 23: a wheel up reported away from the end, then a silent arrival follows", () => {
      const { node, onFollowIntentChange, result } = freeReader({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    it("lands off the end though the arm's distance is stale from a pad drop while it waited", () => {
      const { node, onFollowIntentChange, result } = freeReader({
        scrollTop: 1000,
        scrollHeight: 1600,
        clientHeight: 500,
      });

      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));

      // The pad drops: the view is now on the end, though it has not moved.
      shim.setGeometry(node, { scrollHeight: 1500 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      // The wheel's own scroll lands off the end - 40 from it, less than the
      // 100 the arm recorded at the gesture, but still above its offset.
      shim.setGeometry(node, { scrollTop: 960 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

      // They reach the end with no input event of their own.
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);
    });

    describe("a clamp the end regrew over before its report retires the arm early, yet the wheel's delayed scroll still departs them and nothing corrects it", () => {
      // The browser's own clamp (scrollHeight 1500 -> 1400, scrollTop
      // clamped to 900) queues a scroll report; the end grows back to 1500
      // before that report is delivered, so it reads 900 OFF the end. No
      // observation can tell that from the wheel's own landing, and
      // `noteFreeReportAway` retires the arm on it. The retirement is still
      // harmless: this same report restarts `noteReportMovement`'s ledger
      // and records the reader's departure at 900.
      function armedThenClampedAndRegrown() {
        const { node, listRef, onFollowIntentChange, result } = freeReader({
          scrollTop: 1000,
          scrollHeight: 1500,
          clientHeight: 500,
        });

        node.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));

        shim.setGeometry(node, { scrollHeight: 1400, scrollTop: 900 });
        shim.setGeometry(node, { scrollHeight: 1500 });
        fireNativeScroll(node);

        return { node, listRef, onFollowIntentChange, result };
      }

      it("mid-turn: stays free through the end catching up to the clamp, and the wheel's delayed landing after it", () => {
        const { node, listRef, onFollowIntentChange } =
          armedThenClampedAndRegrown();

        // The end comes to them: a strict-bottom report at 900.
        shim.setGeometry(node, { scrollHeight: 1400 });
        fireNativeScroll(node);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();

        // The wheel's delayed scroll lands.
        shim.setGeometry(node, { scrollTop: 860 });
        fireNativeScroll(node);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      });

      it("at rest: stays free through the clamp's own strict bottom and the wheel's delayed landing, with nothing correcting it", () => {
        const { node, listRef, onFollowIntentChange } =
          armedThenClampedAndRegrown();

        // A strict-bottom report where the clamp itself moved scrollTop.
        shim.setGeometry(node, { scrollHeight: 1390, scrollTop: 890 });
        fireNativeScroll(node);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);

        // The wheel's delayed scroll lands.
        shim.setGeometry(node, { scrollTop: 850 });
        fireNativeScroll(node);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      });
    });

    // --- intentReplacesArm parity witnesses (Class 2: green on main AND on
    // the fix; teeth only from mutants) ----------------------------------

    describe("a standing arm's replacement by the next gesture", () => {
      it("Class 2.1: a toward-end intent with room to move still takes the arm from a standing press", () => {
        // Mount already at the strict bottom so the mount-time maintain
        // pass is a no-op and permission stays granted, then move off it
        // with no scroll report - the press itself is the first thing to
        // happen, before any report of the view having left the tail.
        const node = shim.makeNode({
          scrollTop: 1000,
          scrollHeight: 1500,
          clientHeight: 500,
        });
        const listRef = makeFakeListRef(node);
        const onFollowIntentChange = vi.fn();
        const { result } = renderHook(() =>
          useChatTimelineFollowLatch(listRef, true, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onFollowIntentChange,
          }),
        );
        listRef.scrollToEnd.mockClear();
        shim.setGeometry(node, { scrollTop: 600 });

        // A scrollbar press standing at scrollTop=600 (indeterminate).
        result.current.noteReaderGesture({
          direction: "indeterminate",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        // With 400px of room the toward-end intent replaces the press's arm.
        result.current.noteReaderGesture({
          direction: "toward-end",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });

        // A report back at the SAME offset (600, unchanged). An
        // indeterminate press's own hold (`indeterminateArmHoldsFollow`)
        // would read this as "not landed yet" and stay silent; a replaced
        // arm has no such hold, so nothing blocks the normal maintain
        // correction toward the end.
        fireNativeScroll(node);

        // The correction's own write to the end is what says it ran, rather
        // than the queued list command: a correction issued while the button
        // is still down leaves no queued copy at all, so that command is no
        // evidence either way here. An arm the press kept would have held this
        // write off and left the view at 600.
        expect(node.scrollTop).toBe(1000);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      });

      it("Class 2.1: a non-indeterminate standing gesture is replaced by a later toward-end intent with no room, exactly as on main", () => {
        const node = shim.makeNode({
          scrollTop: 1000,
          scrollHeight: 1500,
          clientHeight: 500,
        });
        const listRef = makeFakeListRef(node);
        const onFollowIntentChange = vi.fn();
        const { result } = renderHook(() =>
          useChatTimelineFollowLatch(listRef, true, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onFollowIntentChange,
          }),
        );
        listRef.scrollToEnd.mockClear();

        // A standing away-from-end gesture (a wheel up, say) at the strict
        // bottom - movable, so it blocks automatic correction, but it is
        // never a press: `armHoldsPressContact` only ever answers true for
        // an INDETERMINATE direction.
        result.current.noteReaderGesture({
          direction: "away-from-end",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        // A toward-end key at the strict bottom, with no room to move:
        // still replaces the standing arm, because it was never a press.
        result.current.noteReaderGesture({
          direction: "toward-end",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });

        shim.setGeometry(node, { scrollTop: 950 });
        fireNativeScroll(node);

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      });

      it("Class 2.3: a touch contact absorbs a same-offset report as a tap; a replaced arm would not", () => {
        // Mount at the strict bottom (so the mount-time maintain pass is a
        // no-op and never silently writes scrollTop back to the end), then
        // move off it with no scroll report, as the press-room test above
        // does.
        const node = shim.makeNode({
          scrollTop: 1000,
          scrollHeight: 1500,
          clientHeight: 500,
        });
        const listRef = makeFakeListRef(node);
        const onFollowIntentChange = vi.fn();
        renderHook(() =>
          useChatTimelineFollowLatch(listRef, true, true, {
            ...DEFAULT_FOLLOW_LATCH_OPTIONS,
            onFollowIntentChange,
          }),
        );
        listRef.scrollToEnd.mockClear();
        shim.setGeometry(node, { scrollTop: 900 });

        fireTouch(node, "touchstart", 100);
        // A touchmove reports a toward-end intent mid-contact (the real
        // production path: `handleTouchMove` itself calls
        // `noteReaderGesture`). It must not displace the touch arm.
        fireTouch(node, "touchmove", 80);

        // A report back at the exact step offset (900, unchanged) - a tap,
        // by the touch arm's own rule (`publishArmedDeparture`'s touch
        // branch). A plain gesture arm has no such exception and would
        // read this as its own one-shot departure.
        fireNativeScroll(node);

        expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      });
    });
  });

  // --- pressIsDownRef gates the held end-correction command -----------

  describe("a standing scrollbar press gates the correction's held command", () => {
    interface PressGateHarness {
      readonly node: HTMLDivElement;
      readonly listRef: FakeListRef;
      readonly result: { readonly current: ChatTimelineFollowLatch };
    }

    /** Mounted already at the strict bottom, so the mount-time maintain
     *  pass is a no-op and never confounds the press-arming below (see the
     *  PressKey suite's own note on this). */
    function mountPressGateHarness(): PressGateHarness {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(
          listRef,
          true,
          true,
          DEFAULT_FOLLOW_LATCH_OPTIONS,
        ),
      );
      listRef.scrollToEnd.mockClear();
      return { node, listRef, result };
    }

    /** Arms a press (indeterminate, publishing), then replaces it with a
     *  toward-end intent that has room to move: PressKey's Class 2.1 shape.
     *  `continuesFollow` is true (still following, toward-end, not touch),
     *  so the arm clears to null even though the button is still down -
     *  the one shape in which a correction can actually run while
     *  `pressIsDownRef` stays true. */
    function pressDownWithNoBlockingArm(harness: PressGateHarness): void {
      harness.result.current.noteReaderGesture({
        direction: "indeterminate",
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
      });
      shim.setGeometry(harness.node, { scrollHeight: 1900 });
      harness.result.current.noteReaderGesture({
        direction: "toward-end",
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
      });
    }

    it("Class 1 (the gate): a correction under a standing press writes the end immediately but creates no held command", () => {
      const harness = mountPressGateHarness();

      pressDownWithNoBlockingArm(harness);
      fireNativeScroll(harness.node);

      // The immediate announced write still lands the correction's end.
      expect(harness.node.scrollTop).toBe(1400);
      // The held list command, and its bookkeeping, are skipped outright.
      expect(harness.listRef.scrollToEnd).not.toHaveBeenCalled();
    });

    describe("five clear-only sources, each clearing the press and nothing else", () => {
      it("Class 2 (parity): a window pointerup (capture) clears the press; the standing arm still needs its own replacement before a correction can run", () => {
        const { node, listRef, result } = mountPressGateHarness();

        result.current.noteReaderGesture({
          direction: "indeterminate",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        // The node's own pointerup never arrives - delivered elsewhere
        // entirely. Only the window capture-phase listener sees it.
        window.dispatchEvent(new PointerEvent("pointerup"));
        shim.setGeometry(node, { scrollHeight: 1900 });
        result.current.noteReaderGesture({
          direction: "toward-end",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        fireNativeScroll(node);

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });

      it("Class 2 (parity): a window pointercancel (capture) clears the press; the standing arm still needs its own replacement before a correction can run", () => {
        const { node, listRef, result } = mountPressGateHarness();

        result.current.noteReaderGesture({
          direction: "indeterminate",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        window.dispatchEvent(new PointerEvent("pointercancel"));
        shim.setGeometry(node, { scrollHeight: 1900 });
        result.current.noteReaderGesture({
          direction: "toward-end",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        fireNativeScroll(node);

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });

      it("Class 2 (parity): a window blur clears the press (an OS drag/tab switch with the button still down); the standing arm still needs its own replacement", () => {
        const { node, listRef, result } = mountPressGateHarness();

        result.current.noteReaderGesture({
          direction: "indeterminate",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        window.dispatchEvent(new Event("blur"));
        shim.setGeometry(node, { scrollHeight: 1900 });
        result.current.noteReaderGesture({
          direction: "toward-end",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        fireNativeScroll(node);

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });

      it("Class 2 (parity): a window pointermove with buttons===0 proves a release this node never saw, clearing the press; the standing arm still needs its own replacement", () => {
        const { node, listRef, result } = mountPressGateHarness();

        result.current.noteReaderGesture({
          direction: "indeterminate",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        window.dispatchEvent(new PointerEvent("pointermove", { buttons: 0 }));
        shim.setGeometry(node, { scrollHeight: 1900 });
        result.current.noteReaderGesture({
          direction: "toward-end",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        fireNativeScroll(node);

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });

      it("Class 2 (parity): a fresh pointerdown (not itself publishing) clears both the press and its arm before being re-set", () => {
        const { node, listRef, result } = mountPressGateHarness();

        result.current.noteReaderGesture({
          direction: "indeterminate",
          freezeInFlightScroll: true,
          publishesReaderPosition: true,
        });
        // A fresh contact that is not itself a scrollbar press - a bare
        // content-tap preflight, `publishesReaderPosition: false` - ends
        // the standing press and its arm in the same call, before
        // `pressStandsAfterIntent` computes the (false) value it is reset
        // to.
        result.current.noteReaderGesture({
          direction: "indeterminate",
          freezeInFlightScroll: true,
          publishesReaderPosition: false,
        });
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });
    });

    it("Class 2 (parity): the growth-follow burst still reissues while the press is held, even though its held command is gated", () => {
      const harness = mountPressGateHarness();

      pressDownWithNoBlockingArm(harness);
      fireNativeScroll(harness.node);
      expect(harness.node.scrollTop).toBe(1400);

      // Content grows again before the burst's two-frame reissue - the
      // held command is not what follows this, since it was never created.
      shim.setGeometry(harness.node, { scrollHeight: 2100 });
      flushAnimationFrame();
      flushAnimationFrame();

      expect(harness.node.scrollTop).toBe(1600);
    });

    it("Class 1 (the gate): a correction under a standing press retires a command the press's own path could not", () => {
      const { node, listRef, result } = mountHeldFollowing();

      // A correction before any press leaves the list a held end command.
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(node.scrollTop).toBe(1200);

      // The press lands while the surface is unmeasurable - a collapsed or
      // hidden tile, `clientHeight` 0. `noteReaderGesture`'s own retirement
      // needs geometry, so this is the one shape in which a press starts with
      // a held end command still standing behind it.
      shim.setGeometry(node, { clientHeight: 0 });
      result.current.noteReaderGesture({
        direction: "indeterminate",
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
      });
      expect(listRef.cancelPendingScroll).not.toHaveBeenCalled();

      // Measured again, with room toward the end: the press's arm is replaced
      // (PressKey's rule) and `continuesFollow` clears it, so a correction can
      // run. The press itself still stands - a directional intent leaves it as
      // it was, the button being down through it.
      shim.setGeometry(node, { clientHeight: 500, scrollHeight: 1900 });
      result.current.noteReaderGesture({
        direction: "toward-end",
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
      });
      expect(listRef.cancelPendingScroll).not.toHaveBeenCalled();

      result.current.followEndIfPermitted();
      // The immediate write lands this correction's end, no new command is
      // queued, and the stale one is retired here or nowhere.
      expect(node.scrollTop).toBe(1400);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(listRef.cancelPendingScroll).toHaveBeenCalled();

      // The drag carries the view away with its report still queued, as a
      // drag's report always lags. A command that survived the correction
      // settles over the reader here.
      shim.setGeometry(node, { scrollTop: 467 });
      listRef.settle();
      expect(node.scrollTop).toBe(467);
    });
  });
  describe("the layout hold", () => {
    it("holds a layout-owned report's correction and issues it once at the close", () => {
      const { node, listRef, result } = mountHeldFollowing();

      result.current.openStructuralHold();
      // The tail grows under the reader and the list reports it: layout's
      // report, no reader input, off the end.
      shim.setGeometry(node, { scrollHeight: 1700 });
      fireNativeScroll(node);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(1000);

      result.current.closeStructuralHold();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(node.scrollTop).toBe(1200);
    });

    it("retires the queued end command when the hold opens after a strict-bottom report ended the correction", () => {
      const { node, listRef, result } = mountHeldFollowing();

      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      // The write reaches the end and is reported: the correction ends, the
      // list still holds its command.
      fireNativeScroll(node);
      expect(listRef.cancelPendingScroll).not.toHaveBeenCalled();

      result.current.openStructuralHold();
      expect(listRef.cancelPendingScroll).toHaveBeenCalledTimes(1);

      // The retired command does not land in the held frames.
      shim.setGeometry(node, { scrollHeight: 1900 });
      listRef.settle();
      expect(node.scrollTop).toBe(1200);
    });

    it("retires a correction in flight when the window is voided and owes it once", () => {
      const { node, listRef, result } = mountHeldFollowing();

      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(animationFrameCallbacks.size).toBe(1);

      result.current.setWindowInvalidated(true);
      expect(listRef.cancelPendingScroll).toHaveBeenCalledTimes(1);
      expect(animationFrameCallbacks.size).toBe(0);

      shim.setGeometry(node, { scrollHeight: 1900 });
      flushAnimationFrame();
      flushAnimationFrame();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      expect(node.scrollTop).toBe(1200);

      result.current.setWindowInvalidated(false);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);
      expect(node.scrollTop).toBe(1400);
      flushAnimationFrame();
      flushAnimationFrame();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);
    });

    it("drops the owed correction when a strict-bottom report arrives during the hold", () => {
      const { node, listRef, result } = mountHeldFollowing();

      result.current.openStructuralHold();
      fireNativeScroll(node);
      // The tail grows after that report with no trigger of its own.
      shim.setGeometry(node, { scrollHeight: 1700 });

      result.current.closeStructuralHold();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      expect(node.scrollTop).toBe(1000);
    });

    it("still judges the reader during the hold: a scroll the reader made publishes departure", () => {
      const { node, listRef, result, onFollowIntentChange } =
        mountHeldFollowing();

      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      // The write's own report: the correction is done, the ledger expects
      // the view at the end the latch wrote.
      fireNativeScroll(node);
      result.current.openStructuralHold();
      onFollowIntentChange.mockClear();

      // A scroll below where the latch's own write left the view, which no
      // write of the app or the list announced.
      shim.setGeometry(node, { scrollTop: 900 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    /** A send's voided window closes over a tail that grew: the one owed
     *  correction lands the view on the end (written from offset 1000) and
     *  the write's own report arrives. */
    function closeHoldOverGrownTail(): {
      readonly node: HTMLDivElement;
      readonly listRef: HeldCommandListRef;
      readonly result: { readonly current: ChatTimelineFollowLatch };
      readonly onFollowIntentChange: Mock<(isFollowing: boolean) => void>;
    } {
      const mounted = mountHeldFollowing();
      const { node, listRef, result, onFollowIntentChange } = mounted;
      fireNativeScroll(node);
      result.current.setWindowInvalidated(true);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.setWindowInvalidated(false);
      expect(node.scrollTop).toBe(1200);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      fireNativeScroll(node);
      onFollowIntentChange.mockClear();
      return mounted;
    }

    it("corrects again each time the browser drops the close write back to where it was written from", () => {
      const { node, listRef, onFollowIntentChange } = closeHoldOverGrownTail();

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1200);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);

      // The correction's own report, then the browser drops it too.
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1200);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(3);
    });

    it("corrects again when a maintenance read sees the close write dropped before its report arrives", () => {
      const { node, listRef, result, onFollowIntentChange } =
        closeHoldOverGrownTail();

      shim.setGeometry(node, { scrollTop: 1000 });
      result.current.followEndIfPermitted();

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1200);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);
    });

    it("publishes departure when the view falls back to the close write's origin over a content end that moved", () => {
      const { node, listRef, onFollowIntentChange } = closeHoldOverGrownTail();

      shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1750 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("publishes departure when the view falls back to an offset other than the close write's origin", () => {
      const { node, listRef, onFollowIntentChange } = closeHoldOverGrownTail();

      shim.setGeometry(node, { scrollTop: 1100 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("publishes departure for a fall-back to the close write's origin after the reader touched the list", () => {
      const { node, listRef, onFollowIntentChange } = closeHoldOverGrownTail();

      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchend", 300);
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    /** A reply's row enters below a following reader's view and the list
     *  itself lands the view on the new end, written from offset 1000. */
    function listLandsViewOnEnd(): {
      readonly node: HTMLDivElement;
      readonly listRef: HeldCommandListRef;
      readonly result: { readonly current: ChatTimelineFollowLatch };
      readonly onFollowIntentChange: Mock<(isFollowing: boolean) => void>;
    } {
      const mounted = mountHeldFollowing();
      const { node } = mounted;
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 2300 });
      fireListAdjust(node, { scrollTop: 1800, scrollHeight: 2300 });
      return mounted;
    }

    /** The row's height swings: the list moves the view up off the end over
     *  it, and the row settles back to the height the end write left. */
    function listMovesViewOffEndAndBack(node: HTMLDivElement): void {
      shim.setGeometry(node, { scrollHeight: 3100 });
      fireListAdjust(node, { scrollTop: 1010, scrollHeight: 3100 });
      shim.setGeometry(node, { scrollHeight: 2300 });
    }

    it("corrects again when the browser drops the list's end write and the report finds the view where it was written from", () => {
      const { node, listRef, onFollowIntentChange } = listLandsViewOnEnd();
      listMovesViewOffEndAndBack(node);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1800);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("keeps the list's end write for a read at other heights, so the fall-back after it is still corrected", () => {
      const { node, listRef, result, onFollowIntentChange } =
        listLandsViewOnEnd();

      shim.setGeometry(node, { scrollHeight: 2301 });
      result.current.followEndIfPermitted();
      shim.setGeometry(node, { scrollHeight: 2300 });
      listMovesViewOffEndAndBack(node);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1800);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("corrects again when the list's next write is the first to find the view back where its end write started", () => {
      const { node, listRef, onFollowIntentChange } = listLandsViewOnEnd();
      listMovesViewOffEndAndBack(node);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireListAdjust(node, { scrollTop: 1010, scrollHeight: 2300 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1800);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("keeps following and corrects again when the browser drops the correction issued over a fall-back back to the same offset", () => {
      const { node, listRef, onFollowIntentChange } = listLandsViewOnEnd();
      listMovesViewOffEndAndBack(node);
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(node.scrollTop).toBe(1800);
      fireNativeScroll(node);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1800);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);
    });

    /** The content shrinks 48 and the view is clamped onto the end; the
     *  latch then writes the view onto the grown end (written from 952), and
     *  the content shrinks back, the browser clamping the view onto that
     *  lower end. A read there writes nothing. */
    function clampedOntoShrunkenEndAfterWrite(): {
      readonly node: HTMLDivElement;
      readonly listRef: HeldCommandListRef;
      readonly result: { readonly current: ChatTimelineFollowLatch };
      readonly onFollowIntentChange: Mock<(isFollowing: boolean) => void>;
    } {
      const mounted = mountHeldFollowing();
      const { node, result } = mounted;
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1452, scrollTop: 952 });
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 2044 });
      result.current.followEndIfPermitted();
      expect(node.scrollTop).toBe(1544);
      shim.setGeometry(node, { scrollHeight: 1500, scrollTop: 1000 });
      result.current.followEndIfPermitted();
      return mounted;
    }

    it("corrects again when the view falls back to the write's origin over an end the content shrank under it", () => {
      const { node, onFollowIntentChange } = clampedOntoShrunkenEndAfterWrite();

      shim.setGeometry(node, { scrollTop: 952 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1000);
    });

    it("corrects again at the close of a window voided between the clamp and the fall-back", () => {
      const { node, result, onFollowIntentChange } =
        clampedOntoShrunkenEndAfterWrite();

      result.current.setWindowInvalidated(true);
      shim.setGeometry(node, { scrollTop: 952 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);

      // The browser lands the view on the end by itself.
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      // The reply grows during the void; the correction is held.
      shim.setGeometry(node, { scrollHeight: 1541 });
      result.current.followEndIfPermitted();
      expect(node.scrollTop).toBe(1000);

      result.current.setWindowInvalidated(false);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1041);
    });

    it("publishes departure when the view falls back to a correction's origin after the content grew past where it landed", () => {
      const { node, result, onFollowIntentChange } = mountHeldFollowing();
      fireNativeScroll(node);
      shim.setGeometry(node, { scrollHeight: 1600 });
      result.current.followEndIfPermitted();
      fireNativeScroll(node);

      shim.setGeometry(node, { scrollHeight: 1700, scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    /** The browser dropped the close write back to its origin (1000) and the
     *  correction over it landed the view on the end (1200); its report
     *  arrived. */
    function closeWriteDroppedAndCorrected(): {
      readonly node: HTMLDivElement;
      readonly listRef: HeldCommandListRef;
      readonly result: { readonly current: ChatTimelineFollowLatch };
      readonly onFollowIntentChange: Mock<(isFollowing: boolean) => void>;
    } {
      const mounted = closeHoldOverGrownTail();
      const { node } = mounted;
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(node.scrollTop).toBe(1200);
      fireNativeScroll(node);
      return mounted;
    }

    it("judges a fall-back to the held offset as any view is once the reader moved the view elsewhere and came back", () => {
      const { node, onFollowIntentChange } = closeWriteDroppedAndCorrected();

      shim.setGeometry(node, { scrollTop: 1100 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);

      shim.setGeometry(node, { scrollTop: 1200 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(true);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("publishes departure for a fall-back to the held offset after the reader touched the list", () => {
      const { node, onFollowIntentChange } = closeWriteDroppedAndCorrected();

      fireTouch(node, "touchstart", 300);
      fireTouch(node, "touchend", 300);
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("publishes departure for a fall-back to the held offset after the browser landed the view on the end itself", () => {
      const { node, result, onFollowIntentChange } = closeHoldOverGrownTail();

      // The fall-back arrives in a voided window, so its correction is held.
      result.current.setWindowInvalidated(true);
      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1000);

      // No write took the view there: the browser landed it on the end.
      shim.setGeometry(node, { scrollTop: 1200 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);
      expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
    });

    it("corrects again when the view falls back to the held offset over an end that grew since the write that was dropped", () => {
      const { node, listRef, result, onFollowIntentChange } =
        closeWriteDroppedAndCorrected();

      // The content grows and an ordinary correction lands on the new end.
      shim.setGeometry(node, { scrollHeight: 1900 });
      result.current.followEndIfPermitted();
      expect(node.scrollTop).toBe(1400);
      fireNativeScroll(node);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(3);

      shim.setGeometry(node, { scrollTop: 1000 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(node.scrollTop).toBe(1400);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(4);
    });
  });

  describe("the activity fold", () => {
    const exit = {
      row: "assistant:a:part:0",
      group: "activity:check",
      open: 64,
      grid: null,
    };

    it.each(["refusal", "successor"])(
      "retires only the original staged arrival on %s inside a write",
      (action) => {
        const { node, listRef, result } = mountHeldFollowing();
        const container = document.createElement("div");
        const steer = document.createElement("div");
        steer.dataset.rowKey = FAKE_LAST_ROW_KEY;
        container.appendChild(steer);
        node.appendChild(container);
        listRef.setRowElement(FAKE_LAST_ROW_KEY, container);
        const reveal = vi.fn(),
          nextReveal = vi.fn();
        const extent = {
          natural: 1600,
          committed: 1600,
          reserve: 0,
          adjusting: false,
        };
        const commits: Array<() => void> = [];
        const setRowReserve: LegendListRef["setRowReserve"] = (
          value,
          _owns,
          _measure,
          tracking,
        ) => {
          extent.reserve = value;
          if (tracking) commits.push(() => tracking.committed());
        };
        Object.assign(listRef.current, {
          getRowExtent: () => extent,
          setRowReserve,
        });
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
        shim.setGeometry(node, { scrollHeight: 1600 });
        const setter = vi.spyOn(node, "scrollTop", "set");
        let finishNext = () => {};
        if (action === "refusal") setter.mockImplementation(() => {});
        else
          setter.mockImplementationOnce(() => {
            result.current.setWindowInvalidated(true);
            extent.reserve = 24;
            finishNext = result.current.beginActivityFold(steer, true, {
              ...exit,
              reveal: nextReveal,
            });
          });
        const finish = result.current.beginActivityFold(steer, true, {
          ...exit,
          reveal,
        });
        for (let i = 0; i < 10; i++) flushAnimationFrame();
        expect(reveal).toHaveBeenCalledTimes(1);
        commits[0]();
        finish();
        finish();
        flushAnimationFrame();
        if (action === "refusal") {
          expect(steer.style.opacity).toBe("");
          expect(setter).toHaveBeenCalledTimes(
            CHAT_TIMELINE_FOLLOW_CORRECTION_MAX_ATTEMPTS,
          );
          expect(animationFrameCallbacks.size).toBe(0);
          return;
        }
        expect(commits).toHaveLength(2);
        expect(nextReveal).not.toHaveBeenCalled();
        expect(steer.style.opacity).toBe("0");
        expect(extent.reserve).toBe(24);
        result.current.setWindowInvalidated(false);
        expect(nextReveal).toHaveBeenCalledTimes(1);
        expect(steer.style.opacity).toBe("");
        finishNext();
      },
    );

    it.each(["commit", "hold", "padding", "refused write", "wheel"])(
      "keeps the open split staged until verified payment or cancellation after %s",
      (delay) => {
        const { node, listRef, result } = mountHeldFollowing();
        const container = document.createElement("div");
        const steer = document.createElement("div");
        steer.dataset.rowKey = FAKE_LAST_ROW_KEY;
        container.appendChild(steer);
        node.appendChild(container);
        listRef.setRowElement(FAKE_LAST_ROW_KEY, container);
        const reveal = vi.fn();
        const extent = {
          natural: 1600,
          committed: delay === "commit" ? 1500 : 1600,
          reserve: 0,
          committedReserve: 0,
          adjusting: delay === "padding" || delay === "wheel",
        };
        let onCommit: () => void = () => {
          throw new Error("missing commit callback");
        };
        const setRowReserve: LegendListRef["setRowReserve"] = (
          _size,
          _owns,
          _measure,
          tracking,
        ) => {
          if (tracking) onCommit = () => tracking.committed();
        };
        Object.assign(listRef.current, {
          getRowExtent: () => extent,
          setRowReserve,
        });
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
        if (delay === "hold") result.current.setWindowInvalidated(true);
        if (delay === "refused write")
          vi.spyOn(node, "scrollTop", "set").mockImplementationOnce(
            () => undefined,
          );
        shim.setGeometry(node, { scrollHeight: 1600 });
        const finish = result.current.beginActivityFold(steer, true, {
          ...exit,
          reveal,
        });
        expect(reveal).not.toHaveBeenCalled();
        expect(steer.style.opacity).toBe("0");
        if (delay === "wheel")
          node.dispatchEvent(new WheelEvent("wheel", { deltaY: -15 }));
        extent.committed = extent.natural;
        extent.adjusting = false;
        if (delay === "hold") result.current.setWindowInvalidated(false);
        else onCommit();
        expect(reveal).toHaveBeenCalledTimes(1);
        expect(steer.style.opacity).toBe("");
        expect(node.scrollTop).toBe(delay === "wheel" ? 1000 : 1100);
        onCommit();
        expect(reveal).toHaveBeenCalledTimes(1);
        finish();
      },
    );

    it.each(["hide", "width", "free navigation", "end navigation", "takeover"])(
      "restores staged presentation on %s even without another measurement",
      (mode) => {
        const { node, listRef, result } = mountHeldFollowing();
        const container = document.createElement("div");
        const steer = document.createElement("div");
        steer.dataset.rowKey = FAKE_LAST_ROW_KEY;
        steer.style.opacity = "0.8";
        container.appendChild(steer);
        node.appendChild(container);
        listRef.setRowElement(FAKE_LAST_ROW_KEY, container);
        const reveal = vi.fn();
        const extent = {
          natural: 1560,
          committed: 1500,
          reserve: 0,
          adjusting: false,
        };
        Object.assign(listRef.current, {
          getRowExtent: () => extent,
          setRowReserve: () => {},
        });
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
        const finish = result.current.beginActivityFold(steer, true, {
          ...exit,
          reveal,
        });
        expect(steer.style.opacity).toBe("0");
        if (mode === "hide") result.current.setConcealed(true);
        if (mode === "width")
          Object.defineProperty(node, "clientWidth", { value: 600 });
        if (mode === "free navigation")
          result.current.beginOwnedFreeNavigation();
        if (mode === "end navigation") result.current.beginOwnedEndNavigation();
        if (mode === "takeover")
          node.dispatchEvent(new WheelEvent("wheel", { deltaY: -10 }));
        flushAnimationFrame();
        expect(steer.style.opacity).toBe("0.8");
        expect(node.scrollTop).toBe(1000);
        finish();
        result.current.releaseActivityFold(false);
        expect(reveal).toHaveBeenCalledTimes(1);
      },
    );

    it.each([false, true])(
      "keeps a closing row still across a returning dock (carried %s)",
      (carried) => {
        const { node, steer, result, extent, commit, sizes } = measuredSplit();
        node.style.setProperty("--transcript-end-inset", "188px");
        shim.setGeometry(node, {
          scrollHeight: 1560,
          scrollTop: carried ? 1000 : 1060,
        });
        const finish = result.current.beginActivityFold(steer, carried, exit);
        const start = node.scrollTop;
        sizes.set(exit.row, 60);
        sizes.set("indicator", 190);
        extent.committed = extent.natural = 1634;
        const now = vi.spyOn(performance, "now");
        const layout = (inset: number, height: number) => {
          node.style.setProperty("--transcript-end-inset", inset + "px");
          shim.setGeometry(node, {
            clientHeight: height,
            scrollHeight: 1634 + inset - 188,
          });
          commit();
          result.current.followEndIfPermitted();
          flushAnimationFrame();
        };
        layout(162, 500);
        layout(188, 500);
        expect(node.scrollTop).toBe(start);
        layout(194, 506);
        expect(node.scrollTop).toBe(start);
        layout(194, 500);
        expect(node.scrollTop).toBe(start + 6);
        layout(194, 250);
        expect(node.scrollTop).toBe(start + 256);
        finish();
        for (let i = 0; i < 20; i++) {
          now.mockReturnValue(i * 33);
          const before = node.scrollTop;
          flushAnimationFrame();
          expect(node.scrollTop - before).toBeLessThanOrEqual(38);
        }
        expect(node.scrollTop).toBe(1390);
      },
    );

    it.each(["reported", "unreported", "reader"])(
      "restores only the %s clamp on an inset change",
      (mode) => {
        const { node, steer, result, extent, commit, sizes } = measuredSplit();
        node.style.setProperty("--transcript-end-inset", "188px");
        shim.setGeometry(node, { scrollHeight: 1560 });
        result.current.beginActivityFold(steer, true, exit);
        sizes.set(exit.row, 60);
        sizes.set("indicator", 126);
        extent.committed = extent.natural = 1570;
        shim.setGeometry(node, { scrollHeight: 1570 });
        commit();
        flushAnimationFrame();
        expect(node.scrollTop).toBe(1060);
        node.style.setProperty("--transcript-end-inset", "162px");
        shim.setGeometry(node, { scrollHeight: 1544, scrollTop: 1044 });
        if (mode === "reported") fireNativeScroll(node);
        result.current.followEndIfPermitted();
        flushAnimationFrame();
        expect(node.scrollTop).toBe(1044);
        node.style.setProperty("--transcript-end-inset", "188px");
        shim.setGeometry(node, {
          scrollHeight: 1570,
          scrollTop: mode === "reader" ? 1043 : 1044,
        });
        result.current.followEndIfPermitted();
        flushAnimationFrame();
        expect(node.scrollTop).toBe(mode === "reader" ? 1059 : 1060);
      },
    );

    it.each(["width", "back", "touch"])(
      "protects a detached reader inside the reserve across %s",
      (mode) => {
        const { node, steer, extent, result, sizes, commit } = measuredSplit();
        let width = 600;
        Object.defineProperty(node, "clientWidth", { get: () => width });
        const finish = result.current.beginActivityFold(steer, false, exit);
        sizes.set(exit.row, 60);
        sizes.set("indicator", 92);
        extent.natural = extent.committed = 1476;
        commit();
        finish();
        expect(extent.reserve).toBe(24);
        if (mode === "touch") {
          fireTouch(node, "touchstart", 300);
          fireTouch(node, "touchmove", 323);
        } else node.dispatchEvent(new WheelEvent("wheel", { deltaY: -23 }));
        shim.setGeometry(node, { scrollTop: 977 });
        fireNativeScroll(node);
        width++;
        commit();
        if (mode === "back") width--;
        flushAnimationFrame();
        expect(extent.reserve).toBe(24);
        if (mode === "touch") fireTouch(node, "touchend", 323);
        const rest = () =>
          node.dispatchEvent(
            new CustomEvent("legend-list-scroller-settled", {
              detail: mode === "touch" ? "touch" : "scroll",
            }),
          );
        rest();
        flushAnimationFrame();
        expect(node.scrollTop).toBe(977);
        expect(extent.reserve).toBe(24);
        shim.setGeometry(node, { scrollTop: 976 });
        fireNativeScroll(node);
        rest();
        flushAnimationFrame();
        expect(node.scrollTop).toBe(976);
        expect(extent.reserve).toBe(0);
        shim.setGeometry(node, { scrollHeight: 1700 });
        result.current.followEndIfPermitted();
        expect(node.scrollTop).toBe(976);
      },
    );

    for (const growth of [0, 138]) {
      it.each(["open", "mid", "last", "hold", "release"])(
        `keeps dock changes separate from %s motion with ${growth} px of growth`,
        (phase) => {
          const { node, steer, result, sizes, commit, extent } =
            measuredSplit();
          node.style.setProperty("--transcript-end-inset", "188px");
          shim.setGeometry(node, { scrollHeight: 1560 });
          const finish = result.current.beginActivityFold(steer, true, exit);
          expect(node.scrollTop).toBe(1060);
          const now = vi.spyOn(performance, "now");
          let t = 0;
          const layout = (inset: number) => {
            node.style.setProperty("--transcript-end-inset", inset + "px");
            const max =
              Math.round(extent.natural + extent.reserve + inset - 188) - 500;
            shim.setGeometry(node, {
              scrollHeight: max + 500,
              scrollTop: Math.min(max, node.scrollTop),
            });
            result.current.followEndIfPermitted();
            now.mockReturnValue((t += 17));
            flushAnimationFrame();
          };
          for (const left of [64, 26, 11, 1, 0]) {
            sizes.set(exit.row, 60 + left);
            sizes.set("indicator", 52 + growth);
            extent.natural = extent.committed = 1496 + left + growth;
            commit();
            layout(188);
            const hide =
              (phase === "open" && left === 64) ||
              (phase === "mid" && left === 26) ||
              (phase === "last" && left === 1);
            if (hide) {
              layout(162);
              expect(node.scrollTop).toBe(growth ? 1060 : 1034);
            }
            layout(188);
            expect(node.scrollTop).toBe(1060);
          }
          finish();
          if (phase === "release") result.current.releaseActivityFold(true);
          for (let i = 0; i < 30; i++) {
            const before = node.scrollTop;
            const hide = (phase === "hold" || phase === "release") && i === 2;
            layout(hide ? 162 : 188);
            expect(Math.abs(node.scrollTop - before)).toBeLessThanOrEqual(38);
          }
          const heldEnd = phase === "release" ? 996 : 1060;
          expect(node.scrollTop).toBe(growth ? 1134 : heldEnd);
        },
      );
    }

    it.each([1, 13])(
      "glides measured growth arriving at release tick %i",
      (tick) => {
        const { node, extent, now, result, setRowReserve } = heldReserve();
        const publish = () => {
          const scrollHeight = Math.round(extent.natural + extent.reserve);
          shim.setGeometry(node, {
            scrollHeight,
            scrollTop: Math.min(node.scrollTop, scrollHeight - 500),
          });
        };
        setRowReserve.mockImplementation((value) => {
          extent.reserve = value;
          publish();
        });
        result.current.releaseActivityFold(true);
        for (let i = 0; i < 36; i++) {
          if (i === tick) {
            expect(extent.reserve).toBeGreaterThan(0);
            extent.committed = extent.natural = 1550;
            publish();
            result.current.followEndIfPermitted();
          }
          const before = node.scrollTop;
          now.mockReturnValue(i * 17);
          flushAnimationFrame();
          expect(node.scrollTop - before).toBeLessThanOrEqual(38);
          expect(Math.round(node.scrollTop)).toBeLessThanOrEqual(1050);
        }
        expect(node.scrollTop).toBe(1050);
        expect(extent.reserve).toBe(0);
      },
    );

    it("preserves the same list's reserve across a handle change under a stationary finger", () => {
      const { node, extent, result, listRef } = heldReserve();
      const previous = listRef.current;
      const snapshot = previous.getState();
      vi.spyOn(previous, "getState").mockReturnValue(snapshot);
      fireTouch(node, "touchstart", 300);
      Object.assign(listRef, { current: { ...previous } });
      result.current.followEndIfPermitted();
      flushAnimationFrame();
      expect(extent.reserve).toBe(24);
      expect(node.scrollTop).toBe(1000);
      fireTouch(node, "touchend", 300);
      flushAnimationFrame();
      expect(extent.reserve).toBe(0);
    });

    it("carries the paid height through an overlapping exit while the strip is absent", () => {
      const { node, steer, result, extent, sizes, commit } = measuredSplit();
      node.style.setProperty("--transcript-end-inset", "188px");
      shim.setGeometry(node, { scrollHeight: 1560 });
      const finish = result.current.beginActivityFold(steer, true, exit);
      sizes.set("indicator", 126);
      extent.natural = extent.committed = 1634;
      node.style.setProperty("--transcript-end-inset", "0px");
      shim.setGeometry(node, { clientHeight: 312, scrollHeight: 1446 });
      commit();
      flushAnimationFrame();
      node.style.setProperty("--transcript-end-inset", "162px");
      shim.setGeometry(node, { clientHeight: 500, scrollHeight: 1608 });
      result.current.followEndIfPermitted();
      flushAnimationFrame();
      const finishNext = result.current.beginActivityFold(steer, false, {
        ...exit,
        group: "activity:next",
      });
      finish();
      for (const inset of [176.4, 180.6, 187.5, 188, 188.4, 188.6, 188.7]) {
        node.style.setProperty("--transcript-end-inset", inset + "px");
        shim.setGeometry(node, { scrollHeight: 1446 + Math.round(inset) });
        commit();
        flushAnimationFrame();
        expect(node.scrollTop).toBe(
          1060 + Math.max(0, Math.round(inset) - 188),
        );
      }
      finishNext();
    });

    for (const next of [false, true]) {
      it.each([
        "touch before",
        "touch after",
        "growth reported",
        "growth unreported",
      ])(
        `settles a partial dock clamp with %s and next command ${next}`,
        async (scenario) => {
          // Install the same style observer as the browser. The reserve setter
          // updates the row wrapper before a native scroll report can arrive.
          const content = document.createElement("div");
          content.className = "legend-list-content-container";
          const box = content.appendChild(document.createElement("div"));
          const { node, steer, result, extent, sizes, commit, listRef } =
            measuredSplit(content);
          const touch = scenario.startsWith("touch");
          const now = vi.spyOn(performance, "now").mockReturnValue(0);
          let time = 0;
          let inset = 188;
          let maxStep = 0;
          const publish = () => {
            const scrollHeight = Math.round(
              extent.natural + extent.reserve + inset - 188,
            );
            const height = scrollHeight + "px";
            if (box.style.height !== height) box.style.height = height;
            shim.setGeometry(node, {
              scrollHeight,
              scrollTop: Math.min(node.scrollTop, scrollHeight - 500),
            });
          };
          const set = listRef.current.setRowReserve;
          listRef.current.setRowReserve = (...args) => {
            set(...args);
            publish();
          };
          const tick = () => {
            const top = node.scrollTop;
            now.mockReturnValue((time += 17));
            flushAnimationFrame();
            maxStep = Math.max(maxStep, Math.abs(node.scrollTop - top));
          };
          const settle = async () => {
            for (let i = 0; i < 40; i++) {
              tick();
              await Promise.resolve();
            }
            expect(node.scrollTop).toBeGreaterThanOrEqual(extent.natural - 500);
            expect(result.current.canFoldActivity()).toBe(true);
          };
          const layout = (left: number, growth: number, dock: number) => {
            const before = node.scrollTop;
            inset = dock;
            node.style.setProperty("--transcript-end-inset", inset + "px");
            sizes.set(exit.row, 60 + left);
            sizes.set("indicator", 52 + growth);
            extent.natural = extent.committed = 1496 + left + growth;
            commit();
            publish();
            if (scenario !== "growth unreported") fireNativeScroll(node);
            result.current.followEndIfPermitted();
            tick();
            maxStep = Math.max(maxStep, Math.abs(node.scrollTop - before));
          };
          node.style.setProperty("--transcript-end-inset", "188px");
          publish();
          const finish = result.current.beginActivityFold(steer, true, exit);
          layout(26, 0, 188);
          expect(node.scrollTop).toBe(1060);
          expect(extent.reserve).toBe(38);
          const lift = () => {
            fireTouch(node, "touchend", 300);
            node.dispatchEvent(
              new CustomEvent("legend-list-scroller-settled", {
                detail: "touch",
              }),
            );
            tick();
          };
          if (touch) fireTouch(node, "touchstart", 300);
          const growth = touch ? 0 : 60;
          layout(11, growth, 162);
          expect(node.scrollTop).toBe(touch ? 1034 : 1041);
          if (scenario === "touch before") lift();
          layout(11, growth, 188);
          if (scenario === "touch after") {
            expect(node.scrollTop).toBe(1034);
            lift();
          }

          layout(0, growth, 188);
          finish();
          await settle();
          if (next) {
            layout(0, growth + 76, 188);
            await settle();
          }
          result.current.releaseActivityFold(true);
          await settle();
          expect(extent.reserve).toBe(0);
          expect(node.scrollTop).toBe(extent.natural - 500);
          expect(maxStep).toBeLessThanOrEqual(38);
        },
      );
    }

    function measuredSplit(...content: HTMLDivElement[]) {
      const view = mountHeldFollowing(...content);
      const { node, listRef } = view;
      const container = document.createElement("div");
      const steer = document.createElement("div");
      steer.dataset.rowKey = FAKE_LAST_ROW_KEY;
      container.appendChild(steer);
      node.appendChild(container);
      listRef.setRowElement(FAKE_LAST_ROW_KEY, container);
      const rows: TranscriptListRow[] = [
        {
          key: exit.row,
          kind: "hydrated",
          ordinal: 0,
          part: null,
          model: {
            ...assistantModel("a", ""),
            segments: [
              {
                id: "check",
                kind: "text",
                markdown: "check",
                isStreaming: false,
              },
            ],
          },
        },
        {
          key: FAKE_LAST_ROW_KEY,
          kind: "hydrated",
          ordinal: 1,
          part: null,
          model: {
            ...userModel("u", "continue"),
            steeredAfterRowId: "a",
          },
        },
        {
          key: "indicator",
          kind: "hydrated",
          ordinal: 2,
          part: null,
          model: assistantModel("indicator", ""),
        },
      ];
      const index = new Map(rows.map((item, i) => [item.key, i]));
      const sizes = new Map([
        [exit.row, 124],
        [FAKE_LAST_ROW_KEY, 60],
        ["indicator", 52],
      ]);
      const extent = {
        natural: 1560,
        committed: 1560,
        reserve: 0,
        adjusting: false,
      };
      let commit = () => {};
      const setRowReserve: typeof listRef.current.setRowReserve<
        TranscriptListRow
      > = (value, owns, measure, tracking) => {
        extent.reserve = value;
        if (!measure) {
          if (!owns) commit = () => {};
          return;
        }
        commit = () => {
          extent.reserve = measure(
            rows,
            index,
            (key) => sizes.get(key),
            () => 120,
          );
          tracking?.committed();
        };
        commit();
      };
      Object.assign(listRef.current, {
        getRowExtent: () => extent,
        setRowReserve,
      });
      vi.stubGlobal("matchMedia", () => ({ matches: false }));

      return {
        ...view,
        steer,
        extent,
        rows,
        sizes,
        index,
        commit: () => commit(),
      };
    }

    it("rechecks follow after an aborted carry without writing during mutation", async () => {
      const { node, result } = mountHeldFollowing();
      const lift = result.current.holdFoldArrival();
      shim.setGeometry(node, { scrollHeight: 1580 });
      result.current.followEndIfPermitted();
      lift();
      expect(node.scrollTop).toBe(1000);
      await Promise.resolve();
      expect(node.scrollTop).toBe(1080);
    });

    it.each(["grid", "message", "finish", "terminal", "no overflow"])(
      "restores the unmeasured split on loss of %s with the keys still present",
      (mode) => {
        const { node, result, steer, sizes, commit, extent, listRef } =
          measuredSplit();
        const grid = document.createElement("div");
        node.appendChild(grid);
        sizes.delete(mode === "message" ? FAKE_LAST_ROW_KEY : exit.row);
        const reveal = vi.fn();
        shim.setGeometry(node, { scrollHeight: 1560 });
        const finish = result.current.beginActivityFold(steer, true, {
          ...exit,
          grid,
          reveal,
        });
        expect(steer.style.opacity).toBe("0");
        if (mode === "grid") grid.remove();
        if (mode === "message") steer.remove();
        if (mode === "finish") finish();
        if (mode === "terminal") result.current.releaseActivityFold(true);
        if (mode === "no overflow")
          shim.setGeometry(node, { clientHeight: 1800, scrollTop: 0 });
        flushAnimationFrame();
        expect(steer.style.opacity).toBe("");
        expect(reveal).toHaveBeenCalledTimes(1);
        // A cancelled, unmeasured exit has no proven height to glide over.
        // The next size batch may be much later, or may never arrive.
        const before = performance.now();
        const clock = vi.spyOn(performance, "now");
        for (let frame = 1; frame <= 24; frame++) {
          clock.mockReturnValue(before + frame * 17);
          flushAnimationFrame();
          expect(node.scrollTop).toBe(mode === "no overflow" ? 0 : 1000);
        }
        expect(animationFrameCallbacks.size).toBe(0);
        clock.mockRestore();
        finish();
        sizes.set(exit.row, 60);
        sizes.set(FAKE_LAST_ROW_KEY, 60);
        extent.committed = extent.natural = 1700;
        shim.setGeometry(node, { clientHeight: 500, scrollHeight: 1700 });
        commit();
        result.current.followEndIfPermitted();
        listRef.settle();
        const start = performance.now();
        const now = vi.spyOn(performance, "now");
        for (let i = 0; i < 30; i++) {
          now.mockReturnValue(start + i * 17);
          flushAnimationFrame();
        }
        expect(node.scrollTop).toBe(1200);
        expect(animationFrameCallbacks.size).toBe(0);
      },
    );

    it.each([
      { wait: "none", tap: false, measure: "later" },
      { wait: "none", tap: true, measure: "later" },
      { wait: "commit", tap: false, measure: "later" },
      { wait: "commit", tap: true, measure: "later" },
      { wait: "commit", tap: false, measure: "during" },
      { wait: "commit", tap: true, measure: "during" },
      { wait: "adjust", tap: false, measure: "during" },
      { wait: "adjust", tap: true, measure: "during" },
      { wait: "commit", tap: false, measure: "before frame" },
      { wait: "commit", tap: true, measure: "before frame" },
    ])(
      "retires a lost split without moving through inherited space ($wait, tap $tap, size $measure)",
      ({ wait, tap, measure }) => {
        const { node, result, steer, sizes, extent, commit, listRef } =
          measuredSplit();
        extent.reserve = 8;
        extent.natural = 1500;
        extent.committed = wait === "commit" ? 1492 : 1500;
        extent.adjusting = wait === "adjust";
        sizes.delete(exit.row);
        const publish = () => {
          const scrollHeight = Math.round(extent.committed + extent.reserve);
          shim.setGeometry(node, {
            scrollHeight,
            scrollTop: Math.min(
              node.scrollTop,
              scrollHeight - node.clientHeight,
            ),
          });
        };
        const set = listRef.current.setRowReserve;
        listRef.current.setRowReserve = (...args) => {
          set(...args);
          publish();
        };
        publish();
        const writes = vi.spyOn(node, "scrollTop", "set");
        const grid = document.createElement("div");
        node.appendChild(grid);
        const reveal = vi.fn();
        const finish = result.current.beginActivityFold(steer, true, {
          ...exit,
          grid,
          reveal,
        });
        expect(steer.style.opacity).toBe("0");
        if (tap) fireTouch(node, "touchstart", 300);
        grid.remove();
        finish();
        if (tap) {
          result.current.releaseActivityFold(true);
          fireTouch(node, "touchend", 300);
        }
        if (measure === "before frame") {
          sizes.set(exit.row, 120);
          commit();
        }
        flushAnimationFrame();
        expect(steer.style.opacity).toBe("");
        expect(reveal).toHaveBeenCalledTimes(1);
        expect(node.scrollTop).toBe(1000);
        if (wait !== "none") {
          expect(extent.reserve).toBe(8);
          expect(writes).not.toHaveBeenCalled();
          if (measure === "during") sizes.set(exit.row, 120);
          extent.adjusting = false;
          extent.committed = extent.natural;
          publish();
          commit();
          flushAnimationFrame();
        }
        expect(writes).not.toHaveBeenCalled();
        expect(node.scrollTop).toBe(1000);
        expect(extent.reserve).toBe(0);
        expect(animationFrameCallbacks.size).toBe(0);

        sizes.set(exit.row, 120);
        extent.natural = extent.committed = 1700;
        publish();
        commit();
        result.current.followEndIfPermitted();
        listRef.settle();
        expect(node.scrollTop).toBe(1200);
      },
    );

    it.each(["before", "after", "departure", "width"])(
      "hands measured growth back to follow when a resize arrives %s retirement",
      (order) => {
        const {
          node,
          result,
          steer,
          extent,
          sizes,
          rows,
          index,
          commit,
          listRef,
        } = measuredSplit();
        if (order !== "width") sizes.delete(exit.row);
        else sizes.set(exit.row, 120);
        Object.assign(extent, { natural: 1500, committed: 1492, reserve: 8 });
        const grid = document.createElement("div");
        node.appendChild(grid);
        const finish = result.current.beginActivityFold(steer, true, {
          ...exit,
          grid,
        });
        grid.remove();
        finish();
        flushAnimationFrame();
        expect(steer.style.opacity).toBe("");
        expect(node.scrollTop).toBe(1000);
        expect(extent.reserve).toBe(8);

        rows.push({
          kind: "hydrated",
          key: "reply",
          ordinal: 3,
          part: null,
          model: {
            ...assistantModel("reply", "new content"),
            segments: [
              {
                id: "reply",
                kind: "text",
                markdown: "new content",
                isStreaming: false,
              },
            ],
          },
        });
        index.set("reply", 3);
        sizes.set(exit.row, 120);
        sizes.set("reply", 200);
        extent.natural = extent.committed = 1700;
        shim.setGeometry(node, { scrollHeight: 1700 });
        commit();
        if (order === "width")
          Object.defineProperty(node, "clientWidth", { value: 600 });
        expect(extent.reserve).toBe(0);
        if (order !== "after") fireResizeObservers();
        expect(node.scrollTop).toBe(1000);
        if (order === "departure") {
          node.dispatchEvent(new WheelEvent("wheel", { deltaY: -20 }));
          shim.setGeometry(node, { scrollTop: 980 });
          fireNativeScroll(node);
        }
        flushAnimationFrame();
        if (order === "after") fireResizeObservers();
        listRef.settle();
        expect(node.scrollTop).toBe(order === "departure" ? 980 : 1200);
        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(
          order === "departure" ? 0 : 1,
        );
      },
    );

    it.each([17, 34])(
      "cancels a glide for navigation at %i ms without paying the end first",
      (elapsed) => {
        const { node, result, steer, sizes, extent, commit, listRef } =
          measuredSplit();
        extent.natural = extent.committed = 1500;
        const finish = result.current.beginActivityFold(steer, false, exit);
        sizes.set(exit.row, 60);
        sizes.set("indicator", 146);
        extent.natural = extent.committed = 1530;
        shim.setGeometry(node, { scrollHeight: 1530 });
        commit();
        finish();
        fireResizeObservers();
        const start = performance.now();
        const now = vi.spyOn(performance, "now");
        for (let time = 0; time <= elapsed; time += 17) {
          now.mockReturnValue(start + time);
          flushAnimationFrame();
        }
        now.mockRestore();
        expect(extent.reserve).toBe(0);
        const top = node.scrollTop;
        expect(top).toBeGreaterThan(1000);
        expect(top).toBeLessThan(1030);
        const writes = vi.spyOn(node, "scrollTop", "set").mockClear();
        result.current.releaseActivityFold(false);
        expect(writes).not.toHaveBeenCalled();
        expect(listRef.scrollToEnd).not.toHaveBeenCalled();
        listRef.settle();
        expect(node.scrollTop).toBe(top);
      },
    );

    it("keeps inherited space after a lost split only until a detached reader has clearance", () => {
      const { node, result, steer, sizes, extent } = measuredSplit();
      extent.reserve = 8;
      extent.natural = extent.committed = 1492;
      sizes.delete(exit.row);
      const finish = result.current.beginActivityFold(steer, true, exit);
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -5 }));
      const scroll = (top: number) => {
        shim.setGeometry(node, { scrollTop: top });
        fireNativeScroll(node);
        node.dispatchEvent(
          new CustomEvent("legend-list-scroller-settled", { detail: "scroll" }),
        );
        flushAnimationFrame();
        expect(node.scrollTop).toBe(top);
      };
      finish();
      scroll(995);
      expect(steer.style.opacity).toBe("");
      expect(extent.reserve).toBe(8);
      scroll(992);
      expect(extent.reserve).toBe(0);
      expect(result.current.canFoldActivity()).toBe(false);
    });

    it.each([936, 937, 985, 0])(
      "discounts a live unmounted tail at detached offset %i across a handle swap",
      (top) => {
        const {
          node,
          steer,
          extent,
          rows,
          sizes,
          index,
          commit,
          result,
          listRef,
        } = measuredSplit();
        const finish = result.current.beginActivityFold(steer, false, exit);
        sizes.set(exit.row, 60);
        sizes.set("indicator", 92);
        rows.push({
          kind: "hydrated",
          model: assistantModel("fresh", ""),
          part: null,
          key: "fresh",
          ordinal: 3,
        });
        index.set("fresh", 3);
        extent.natural = extent.committed = 1556;
        commit();
        expect(extent.reserve).toBe(24);
        finish();
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: -15 }));
        shim.setGeometry(node, { scrollHeight: 1580, scrollTop: top });
        fireNativeScroll(node);
        if (!top) shim.setGeometry(node, { clientHeight: 1600 });
        node.dispatchEvent(
          new CustomEvent("legend-list-scroller-settled", { detail: "scroll" }),
        );
        flushAnimationFrame();
        expect(extent.reserve).toBe(top > 936 ? 24 : 0);
        expect(node.scrollTop).toBe(top);
        if (top !== 985) return;
        const nextExtent = { ...extent, reserve: 0 };
        let update = () => {};
        const setRowReserve: typeof listRef.current.setRowReserve<
          TranscriptListRow
        > = (value, _owns, measure) => {
          update = () => {
            nextExtent.reserve = measure
              ? measure(
                  rows,
                  index,
                  (k) => sizes.get(k),
                  () => 120,
                )
              : value;
          };
          update();
        };
        Object.assign(listRef, {
          current: {
            ...listRef.current,
            setRowReserve,
            getRowExtent: () => nextExtent,
          },
        });
        result.current.followEndIfPermitted();
        flushAnimationFrame();
        expect(nextExtent.reserve).toBe(24);
        sizes.set("fresh", 70);
        nextExtent.committed = nextExtent.natural = 1506;
        shim.setGeometry(node, { scrollHeight: 1530 });
        update();
        flushAnimationFrame();
        expect(nextExtent.reserve).toBe(0);
        expect(node.scrollTop).toBe(985);
        expect(result.current.canFoldActivity()).toBe(false);
      },
    );

    it.each([600, 400, 1700, 500])(
      "reveals a staged arrival without another event at height %i (500 has an unmounted tail)",
      (clientHeight) => {
        const { node, steer, result, rows, index, sizes, extent, commit } =
          measuredSplit();
        const reveal = vi.fn(() => node.scrollTop);
        const writes = vi.spyOn(node, "scrollTop", "set");
        result.current.setWindowInvalidated(true);
        shim.setGeometry(node, { scrollHeight: 1560 });
        const finish = result.current.beginActivityFold(steer, true, {
          ...exit,
          reveal,
        });
        expect(steer.style.opacity).toBe("0");
        sizes.set("indicator", 128);
        // This command initially lies beyond the draw distance. It cannot
        // pay for the arrival or keep the measured steer hidden.
        if (clientHeight === 500) {
          index.set("unmounted", rows.length);
          rows.push({
            key: "unmounted",
            kind: "hydrated",
            ordinal: 3,
            part: null,
            model: {
              ...assistantModel("after", ""),
              segments: [
                {
                  id: "after",
                  kind: "text",
                  markdown: "after",
                  isStreaming: true,
                },
              ],
            },
          });
        }
        const scrollHeight = clientHeight === 500 ? 1756 : 1636;
        extent.committed = extent.natural = scrollHeight;
        shim.setGeometry(node, {
          scrollHeight,
          clientHeight,
          scrollTop: Math.min(1000, Math.max(0, scrollHeight - clientHeight)),
        });
        commit();
        if (clientHeight < 1636) expect(reveal).not.toHaveBeenCalled();
        result.current.setWindowInvalidated(false);
        for (let i = 0; i < 60; i++) flushAnimationFrame();
        expect(steer.style.opacity).toBe("");
        expect(reveal).toHaveBeenCalledTimes(1);
        expect(animationFrameCallbacks.size).toBe(0);
        if (clientHeight === 600) {
          expect(reveal.mock.results[0].value).toBe(1000);
          expect(writes).not.toHaveBeenCalled();
          sizes.set(exit.row, 60);
          extent.committed = extent.natural = 1572;
          shim.setGeometry(node, { scrollHeight: 1572, scrollTop: 972 });
          commit();
          expect(extent.reserve).toBe(0);
          finish();
          flushAnimationFrame();
          expect(node.scrollTop).toBe(972);
          return;
        }
        finish();
        if (clientHeight === 500) {
          let tick = performance.now();
          const now = vi.spyOn(performance, "now");
          const settle = () => {
            for (let frame = 0; frame < 40; frame++) {
              now.mockReturnValue((tick += 17));
              flushAnimationFrame();
            }
            expect(animationFrameCallbacks.size).toBe(0);
          };
          const resize = (total: number) => {
            extent.committed = extent.natural = total;
            shim.setGeometry(node, { scrollHeight: total });
            commit();
            result.current.followEndIfPermitted();
            settle();
          };
          sizes.set(exit.row, 60);
          resize(1692);
          expect(node.scrollTop).toBe(1072);
          expect(extent.reserve).toBe(0);
          // A tall measured reply moves the window far enough to draw the next part.
          sizes.set("indicator", 4128);
          resize(5692);
          expect(node.scrollTop).toBe(5072);
          // A placeholder above a measured row is part of that row's position.
          // Only the still-undrawn suffix is excluded from the target.
          rows[1] = {
            kind: "placeholder",
            key: FAKE_LAST_ROW_KEY,
            ordinal: 1,
            entry: null,
            provenance: "index",
          };
          sizes.delete(FAKE_LAST_ROW_KEY);
          result.current.releaseActivityFold(true);
          sizes.set("unmounted", 72);
          resize(5644);
          expect(node.scrollTop).toBe(5144);
          index.set("another", rows.length);
          rows.push({
            kind: "hydrated",
            model: assistantModel("another", ""),
            part: null,
            key: "another",
            ordinal: 4,
          });
          sizes.set("another", 100);
          resize(5744);
          expect(node.scrollTop).toBe(5244);
          return;
        }
        if (clientHeight === 400) {
          // The arrival covered the viewport change, not the following reply.
          expect(node.scrollTop).toBe(1160);
          const now = vi.spyOn(performance, "now");
          for (let i = 0; i < 16; i++) {
            now.mockReturnValue(17 * i);
            flushAnimationFrame();
          }
        }
        const measuredTarget = Math.max(0, 1636 - clientHeight);
        expect(node.scrollTop).toBe(measuredTarget);
      },
    );

    it.each(["empty", "list", "node", "detached", "same node"])(
      "follows the second append only with permission after %s replacement with reserve",
      (mode) => {
        const makeList = () => {
          const node = shim.makeNode({
            scrollHeight: 1500,
            clientHeight: 500,
            scrollTop: 1000,
          });
          return { node, list: makeHeldCommandListRef(node, shim) };
        };
        const first = makeList();
        const ref: { current: LegendListRef | null } = {
          current: first.list.current,
        };
        const extent = {
          natural: 1476,
          committed: 1476,
          reserve: 24,
          adjusting: false,
        };
        Object.assign(first.list.current, {
          getRowExtent: () => extent,
          setRowReserve: (value: number) => {
            extent.reserve = value;
          },
        });
        vi.stubGlobal("matchMedia", () => ({ matches: false }));
        const { result, rerender } = renderHook(
          (hasRows: boolean) =>
            useChatTimelineFollowLatch(
              ref,
              true,
              hasRows,
              DEFAULT_FOLLOW_LATCH_OPTIONS,
            ),
          { initialProps: true },
        );
        const finish = result.current.beginActivityFold(
          first.node,
          false,
          exit,
        );
        finish();
        flushAnimationFrame();
        expect(extent.reserve).toBe(24);
        const detached = mode === "detached" || mode === "same node";
        if (detached) {
          first.node.dispatchEvent(new WheelEvent("wheel", { deltaY: -15 }));
          shim.setGeometry(first.node, { scrollTop: 985 });
          fireNativeScroll(first.node);
          expect(result.current.canFoldActivity()).toBe(false);
        }
        if (mode === "empty") {
          ref.current = null;
          rerender(false);
        }
        const next =
          mode === "same node"
            ? {
                node: first.node,
                list: makeHeldCommandListRef(first.node, shim),
              }
            : makeList();
        const nextExtent = { ...extent, reserve: 0 };
        Object.assign(next.list.current, {
          getRowExtent: () => nextExtent,
          setRowReserve: (value: number) => {
            nextExtent.reserve = value;
          },
        });
        if (mode === "node") {
          Object.assign(first.list.current, {
            getScrollableNode: () => next.node,
            scrollToEnd: next.list.scrollToEnd,
          });
        } else ref.current = next.list.current;
        rerender(true);
        if (mode === "same node") {
          expect(nextExtent.reserve).toBe(24);
          expect(next.node.scrollTop).toBe(985);
        }
        for (const scrollHeight of [1600, 1700]) {
          shim.setGeometry(next.node, { scrollHeight });
          result.current.followEndIfPermitted();
          next.list.settle();
          flushAnimationFrame();
        }
        if (detached) {
          expect(next.node.scrollTop).toBe(mode === "same node" ? 985 : 1000);
          expect(result.current.canFoldActivity()).toBe(false);
          expect(next.list.scrollToEnd).not.toHaveBeenCalled();
        } else expect(next.node.scrollTop).toBe(1200);
        expect(extent.reserve).toBe(0);
      },
    );

    function heldReserve() {
      const view = mountHeldFollowing();
      const extent = {
        natural: 1476,
        committed: 1476,
        reserve: 24,
        adjusting: false,
      };
      const setRowReserve = vi.fn((value: number) => {
        extent.reserve = value;
      });
      Object.assign(view.listRef.current, {
        getRowExtent: () => extent,
        setRowReserve,
      });
      vi.stubGlobal("matchMedia", () => ({ matches: false }));
      const now = vi.spyOn(performance, "now").mockReturnValue(0);
      const finish = view.result.current.beginActivityFold(
        view.node,
        false,
        exit,
      );
      finish();
      return { ...view, extent, setRowReserve, now };
    }

    it.each([1600, 1490])(
      "retires terminal space as the viewport loses overflow at height %i",
      (clientHeight) => {
        const { node, extent, now, result, setRowReserve } = heldReserve();
        const layout = () => {
          const scrollHeight = extent.natural + extent.reserve;
          shim.setGeometry(node, {
            clientHeight,
            scrollHeight,
            scrollTop: Math.max(0, scrollHeight - clientHeight),
          });
        };
        setRowReserve.mockImplementation((value) => {
          extent.reserve = value;
          layout();
        });
        layout();
        result.current.releaseActivityFold(true);
        for (let i = 0; i < 32; i++) {
          now.mockReturnValue(17 * i);
          flushAnimationFrame();
        }
        expect(extent.reserve).toBe(0);
        expect(setRowReserve).toHaveBeenLastCalledWith(0);
        expect(animationFrameCallbacks.size).toBe(0);
        shim.setGeometry(node, { clientHeight: 500, scrollHeight: 1800 });
        result.current.followEndIfPermitted();
        expect(node.scrollTop).toBe(1300);
      },
    );

    it("limits a stalled release and progresses through alternating pending commits", () => {
      const { extent, now, result } = heldReserve();
      result.current.releaseActivityFold(true);
      flushAnimationFrame();
      const tick = (time: number) => {
        now.mockReturnValue(time);
        flushAnimationFrame();
      };
      tick(225);
      expect(extent.reserve).toBeCloseTo(24 * (1 - 33.4 / 300) ** 3);
      const paid = extent.reserve;
      tick(225);
      expect(extent.reserve).toBe(paid);
      extent.adjusting = true;
      for (let i = 1; i <= 20; i++) tick(225 + 16 * i);
      expect(extent.reserve).toBe(paid);
      for (let i = 1; i <= 40; i++) {
        extent.adjusting = i % 2 === 0;
        const before = extent.reserve;
        tick(545 + 16 * i);
        if (extent.adjusting) expect(extent.reserve).toBe(before);
        else expect(before - extent.reserve).toBeLessThan(4);
      }
      expect(extent.reserve).toBe(0);
    });

    it.each([
      ["a stationary tap before terminal release", 0],
      ["a tap during terminal release", 100],
    ])("resumes terminal reserve release after %s", (_label, tapAt) => {
      const { node, extent, now, result } = heldReserve();
      if (tapAt > 0) {
        result.current.releaseActivityFold(true);
        flushAnimationFrame();
        now.mockReturnValue(tapAt);
        flushAnimationFrame();
        expect(extent.reserve).toBeLessThan(24);
      }
      const held = extent.reserve;
      fireTouch(node, "touchstart", 300);
      if (!tapAt) result.current.releaseActivityFold(true);
      flushAnimationFrame();
      expect(extent.reserve).toBe(held);
      fireTouch(node, "touchend", 300);

      expect(extent.reserve).toBeGreaterThan(0);
      flushAnimationFrame();
      expect(extent.reserve).toBeLessThanOrEqual(held);
      for (let i = 1; i <= 11; i++) {
        now.mockReturnValue(tapAt + i * 32);
        flushAnimationFrame();
      }

      expect(extent.reserve).toBe(0);
    });

    it("keeps tracking shrink when a wheel temporarily clears the unfinished exit", () => {
      const { node, extent, result } = heldReserve();
      const finish = result.current.beginActivityFold(node, false, exit);
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -45 }));
      shim.setGeometry(node, { scrollTop: 955 });
      fireNativeScroll(node);
      flushAnimationFrame();
      expect(extent.reserve).toBe(24);
      extent.reserve = 64;
      extent.natural = extent.committed = 1436;
      finish();
      flushAnimationFrame();
      expect(extent.reserve).toBe(64);
      expect(node.scrollTop).toBe(955);
    });

    it.each([
      { growth: 0, shell: false, top: 985 },
      { growth: 9, shell: false, top: 985 },
      { growth: 0, shell: true, top: 985 },
      { growth: 9, shell: true, top: 985 },
      { growth: -40, shell: true, top: 936 },
      { growth: -40, shell: true, top: 937 },
    ])(
      "checks clearance after losing the steer with shell=$shell, growth=$growth and top=$top",
      ({ growth, shell, top }) => {
        const replacement = shell ? 120 : undefined;
        const { node, extent, listRef, result } = heldReserve();
        const rows: TranscriptListRow[] = [exit.row, "replacement"].map(
          (key, ordinal) => ({
            key,
            kind: "hydrated",
            ordinal,
            part: null,
            model: anchorModel(key),
          }),
        );
        if (shell)
          rows[1] = {
            key: "replacement",
            ordinal: 1,
            kind: "placeholder",
            provenance: "index",
            entry: null,
          };
        type Measure = Parameters<
          typeof listRef.current.setRowReserve<TranscriptListRow>
        >[2];
        const setRowReserve = (
          size: number,
          _owns: (() => boolean) | undefined,
          measure: Measure,
        ) => {
          extent.reserve = measure
            ? measure(
                rows,
                new Map(rows.map((r, i) => [r.key, i])),
                (key) => (key === exit.row ? 60 : replacement),
                () => 120,
              )
            : size;
        };
        Object.assign(listRef.current, { setRowReserve });
        const finish = result.current.beginActivityFold(node, false, exit);
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: -15 }));
        shim.setGeometry(node, { scrollTop: top });
        fireNativeScroll(node);
        node.dispatchEvent(
          new CustomEvent("legend-list-scroller-settled", { detail: "scroll" }),
        );
        // A shell and an unmounted row must both be discounted once.
        extent.natural = extent.committed = 1476 + growth + 120;
        shim.setGeometry(node, {
          scrollHeight: extent.natural + extent.reserve,
        });
        finish();
        flushAnimationFrame();
        expect(extent.reserve).toBe(976 + growth >= top ? 0 : 24);
        expect(node.scrollTop).toBe(top);
      },
    );

    it.each([false, true])(
      "clears offscreen space after a passive wheel settles, terminal %s",
      (terminal) => {
        const { node, extent, result, onFollowIntentChange } = heldReserve();
        const rest = () =>
          node.dispatchEvent(
            new CustomEvent("legend-list-scroller-settled", {
              detail: "scroll",
            }),
          );
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: -15 }));
        shim.setGeometry(node, { scrollTop: 985 });
        fireNativeScroll(node);
        rest();
        if (terminal) result.current.releaseActivityFold(true);
        flushAnimationFrame();
        expect(extent.reserve).toBe(24);

        // Chromium can move the view before dispatching the passive wheel.
        shim.setGeometry(node, { scrollTop: 825 });
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: -160 }));
        fireNativeScroll(node);
        flushAnimationFrame();
        expect(extent.reserve).toBe(24);
        rest();
        flushAnimationFrame();
        expect(extent.reserve).toBe(0);
        expect(node.scrollTop).toBe(825);
        expect(onFollowIntentChange).toHaveBeenLastCalledWith(false);
      },
    );

    it("keeps the detached offset through temporary padding and a smaller replacement", () => {
      const { node, extent, result } = heldReserve();
      node.dispatchEvent(new WheelEvent("wheel", { deltaY: -15 }));
      shim.setGeometry(node, { scrollTop: 985 });
      fireNativeScroll(node);
      extent.adjusting = true;
      shim.setGeometry(node, { scrollHeight: 1580 });
      result.current.releaseActivityFold(true);
      flushAnimationFrame();
      expect(extent.reserve).toBe(24);
      extent.adjusting = false;
      shim.setGeometry(node, { scrollHeight: 1490 });
      flushAnimationFrame();
      expect(extent.reserve).toBe(24);
      expect(node.scrollTop).toBe(985);
    });

    it.each(["continuous", "settled", "short", "layout"])(
      "checks the reader's actual return during terminal release after %s wheel travel",
      (travel) => {
        const { node, extent, result, now } = heldReserve();
        const move = (top: number) => {
          shim.setGeometry(node, { scrollTop: top });
          fireNativeScroll(node);
          flushAnimationFrame();
        };
        const rest = () =>
          node.dispatchEvent(
            new CustomEvent("legend-list-scroller-settled", {
              detail: "scroll",
            }),
          );
        node.dispatchEvent(new WheelEvent("wheel", { deltaY: -15 }));
        move(985);
        rest();
        result.current.releaseActivityFold(true);
        flushAnimationFrame();
        node.dispatchEvent(
          new WheelEvent("wheel", { deltaY: travel === "short" ? 5 : 50 }),
        );
        move(990);
        expect(extent.reserve).toBe(24);
        if (travel === "settled") rest();
        if (travel === "layout") shim.setGeometry(node, { scrollHeight: 1495 });
        move(travel === "layout" ? 995 : 1000);
        rest();
        flushAnimationFrame();
        for (let i = 1; i <= 11; i++) {
          now.mockReturnValue(i * 32);
          flushAnimationFrame();
        }
        expect(extent.reserve).toBe(travel === "continuous" ? 0 : 24);
      },
    );

    it("retires a pending release before a new fold takes ownership", () => {
      const { node, extent, result, now } = heldReserve();
      result.current.releaseActivityFold(true);
      flushAnimationFrame();
      const done = result.current.beginActivityFold(node, false, exit);
      now.mockReturnValue(500);
      flushAnimationFrame();
      expect(extent.reserve).toBe(24);
      done();
    });

    it("retires only its pending automatic end promise when an explicit end jump replaces it in the same task", () => {
      const { node, listRef, result } = mountHeldFollowing();
      const extent = {
        natural: 1500,
        committed: 1500,
        reserve: 0,
        adjusting: false,
      };
      const floorWrites: number[] = [];
      const getRowExtent = vi.fn(() => ({ ...extent }));
      Object.assign(listRef.current, {
        getRowExtent,
        setRowReserve: vi.fn((floor: number) => {
          floorWrites.push(floor);
          extent.reserve = floor;
        }),
      });
      const cancelPendingEndScroll = vi.fn((expected: Promise<void>) => {
        const current: unknown = listRef.scrollToEnd.mock.results.at(-1)?.value;
        if (current !== expected) return false;
        return listRef.cancelPendingScroll();
      });
      Object.assign(listRef.current, { cancelPendingEndScroll });

      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      const automatic: unknown = listRef.scrollToEnd.mock.results[0]?.value;
      expect(automatic).toBeInstanceOf(Promise);
      // The navigation action replaces the pending automatic command before
      // its continuation can clear the latch's expected-promise record.
      const explicit = listRef.current.scrollToEnd({ animated: false });
      const finish = result.current.beginActivityFold(node, false, exit);

      expect(cancelPendingEndScroll).toHaveBeenCalledTimes(1);
      expect(cancelPendingEndScroll).toHaveBeenCalledWith(automatic);
      expect(listRef.cancelPendingScroll).not.toHaveBeenCalled();
      expect(getRowExtent).toHaveBeenCalled();
      expect(floorWrites.at(-1)).toBe(0);

      listRef.settle();
      expect(node.scrollTop).toBe(node.scrollHeight - node.clientHeight);
      finish();
      return explicit;
    });
  });

  describe("a detached reader's anchor", () => {
    const VIEWPORT_TOP = 100;
    const VIEWPORT_HEIGHT = 600;

    interface RectSpec {
      readonly top: number;
      readonly height: number;
    }

    function stubRect(element: Element, { top, height }: RectSpec): void {
      vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
        new DOMRect(0, top, 300, height),
      );
    }

    interface AnchorRowSpec {
      readonly item: unknown;
      /** Down from the viewport's top. */
      readonly screenTop: number;
      readonly height: number;
      /** Blocks inside the row, tops down from the viewport's top. */
      readonly blocks: ReadonlyArray<{
        readonly screenTop: number;
        readonly height: number;
        readonly text: string;
      }>;
    }

    function hydratedItem(key: string, id: string): unknown {
      return { kind: "hydrated", key, model: { id } };
    }

    function placeholderItem(key: string): unknown {
      return { kind: "placeholder", key };
    }

    /** A list whose rows are laid out in a real DOM with stubbed rects: the
     *  state the latch reads for a reader's anchor. */
    function mountAnchorList(
      node: HTMLDivElement,
      rows: ReadonlyArray<AnchorRowSpec>,
    ): FakeListRef & { readonly blockElements: ReadonlyArray<HTMLElement> } {
      stubRect(node, { top: VIEWPORT_TOP, height: VIEWPORT_HEIGHT });
      const blockElements: HTMLElement[] = [];
      const elements = rows.map((row) => {
        const element = document.createElement("div");
        node.appendChild(element);
        stubRect(element, {
          top: VIEWPORT_TOP + row.screenTop,
          height: row.height,
        });
        for (const block of row.blocks) {
          const child = document.createElement("p");
          child.textContent = block.text;
          element.appendChild(child);
          stubRect(child, {
            top: VIEWPORT_TOP + block.screenTop,
            height: block.height,
          });
          blockElements.push(child);
        }
        return element;
      });
      const fake = makeFakeListRef(node);
      const base = fake.current;
      return {
        ...fake,
        blockElements,
        current: {
          ...base,
          getState: () => ({
            ...base.getState(),
            data: rows.map((row) => row.item),
            startBuffered: 0,
            endBuffered: rows.length - 1,
            elementAtIndex: (index: number) => elements[index] ?? null,
          }),
        },
      };
    }

    const ROW_A: AnchorRowSpec = {
      item: hydratedItem("a", "a"),
      screenTop: 0,
      height: 300,
      blocks: [
        { screenTop: 5, height: 25, text: "Alpha heading" },
        {
          screenTop: 40,
          height: 80,
          text: "Alpha body: the reader is part way down this paragraph",
        },
      ],
    };
    const ROW_B: AnchorRowSpec = {
      item: hydratedItem("b", "b"),
      screenTop: 300,
      height: 200,
      blocks: [{ screenTop: 310, height: 60, text: "Beta" }],
    };

    interface MountOverrides {
      readonly following: boolean;
      readonly scrollTop: number;
      readonly scrollHeight: number;
      readonly isCorrectionSuppressed: (() => boolean) | undefined;
      readonly isReattachSuppressed: (() => boolean) | undefined;
      readonly onReaderContact: (() => void) | undefined;
      readonly onFollowIntentChange:
        | ((isFollowing: boolean) => void)
        | undefined;
      readonly isPassiveReattachProven: ((key: string) => boolean) | undefined;
    }

    const NO_OVERRIDES: MountOverrides = {
      following: false,
      scrollTop: 500,
      scrollHeight: 3000,
      isCorrectionSuppressed: undefined,
      isReattachSuppressed: undefined,
      onReaderContact: undefined,
      onFollowIntentChange: undefined,
      isPassiveReattachProven: undefined,
    };

    function mountDetached(
      rows: ReadonlyArray<AnchorRowSpec>,
      overrides: Partial<MountOverrides>,
    ) {
      const options = { ...NO_OVERRIDES, ...overrides };
      const node = shim.makeNode({
        scrollTop: options.scrollTop,
        scrollHeight: options.scrollHeight,
        clientHeight: VIEWPORT_HEIGHT,
      });
      const listRef = mountAnchorList(node, rows);
      const hook = renderHook(() =>
        useChatTimelineFollowLatch(listRef, options.following, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          isCorrectionSuppressed: options.isCorrectionSuppressed,
          isReattachSuppressed: options.isReattachSuppressed,
          onReaderContact: options.onReaderContact,
          onFollowIntentChange: options.onFollowIntentChange,
          isPassiveReattachProven: options.isPassiveReattachProven,
        }),
      );
      return { node, listRef, result: hook.result };
    }

    /** A detached reader whose anchor was taken and given to the list. */
    function mountCaptured(overrides: Partial<MountOverrides>) {
      const mounted = mountDetached([ROW_A, ROW_B], overrides);
      settleView(mounted.node);
      mounted.result.current.noteReaderAnchorSupplied(
        1,
        [
          { key: "a", captureKey: "a" },
          { key: "b", captureKey: "b" },
        ],
        undefined,
      );
      return mounted;
    }

    function supplyProjection(mounted: {
      readonly result: { readonly current: ChatTimelineFollowLatch };
    }) {
      const projection = {
        generation: 1,
        candidates: [
          { key: "a", node: null, offsetInRow: 0, screenOffset: 0 },
          { key: "b", node: null, offsetInRow: 0, screenOffset: 0 },
        ],
        canHold: () => mounted.result.current.canHoldReaderAnchor(1),
      };
      mounted.result.current.noteReaderAnchorSupplied(
        1,
        [
          { key: "a", captureKey: "a" },
          { key: "b", captureKey: "b" },
        ],
        projection,
      );
      return projection;
    }

    const READER_AWAY = {
      direction: "away-from-end",
      freezeInFlightScroll: true,
      publishesReaderPosition: true,
    } as const;

    /** A scroll report, then the frame it is consumed in, then the frame
     *  that finds no report since. */
    function settleView(node: HTMLDivElement): void {
      fireNativeScroll(node);
      flushAnimationFrame();
      flushAnimationFrame();
    }

    function settleReaderTravel(
      node: HTMLDivElement,
      source: "scroll" | "touch",
    ): void {
      node.dispatchEvent(
        new CustomEvent("legend-list-scroller-settled", { detail: source }),
      );
      flushAnimationFrame();
      flushAnimationFrame();
    }

    function captureOf(result: {
      readonly current: ChatTimelineFollowLatch;
    }): ChatTimelineReaderAnchorCapture | null {
      return result.current.readerAnchor.getSnapshot().capture;
    }

    it.each([true, false])(
      "follows the same record and paragraph across turns when old row survives=%s",
      (survives) => {
        const from = "assistant:a";
        const to = "assistant:b";
        const neighbour = "assistant:neighbor";
        const { node, result, listRef } = mountDetached(
          [
            { ...ROW_A, item: hydratedItem(from, from), height: 780 },
            {
              ...ROW_B,
              item: hydratedItem(neighbour, neighbour),
              screenTop: 780,
              blocks: [],
            },
          ],
          {},
        );
        const parent = listRef.blockElements[0].parentElement;
        if (!parent) throw new Error("missing paragraph");
        parent.dataset.blockId = "p";
        settleView(node);
        act(() =>
          result.current.captureBeforeTurnPublication(
            (id) => id !== from || survives,
            () => "original",
          ),
        );
        const capture = captureOf(result);
        if (!capture) throw new Error("lost reading position");
        const paragraph = (id: string, record: string) => ({
          ...anchorModel(id),
          persistentMessageId: record,
          segments: [
            {
              kind: "text" as const,
              id: "p",
              markdown: "Alpha heading",
              isStreaming: false,
            },
          ],
        });
        const messages = [
          ...(survives ? [paragraph(from, "different")] : []),
          paragraph("assistant:unrelated", "also different"),
          paragraph(to, "original"),
          anchorModel(neighbour),
        ];
        const rows = messages.map((model, ordinal) => ({
          kind: "hydrated" as const,
          model,
          ordinal,
          key: model.id,
          part: null,
        }));
        const listIndex = new Map(rows.map((row, index) => [row.key, index]));
        for (const focused of [true, false]) {
          const placements = placeChatReaderAnchor(
            capture,
            { rows, listIndex, focused },
            messages,
            true,
          );
          expect(placements[0]).toMatchObject({ key: to, screenOffset: 5 });
        }
      },
    );

    it.each(["Wrong text", "Right text"])(
      "matches the record on the segment when a steer splits two copies of p (%s)",
      (otherText) => {
        const paragraph = (
          sourceMessageId: string,
          markdown: string,
          part: number,
        ) => ({
          ...anchorModel("assistant:new:part:" + String(part)),
          turnMessageIds: ["other", "orig"],
          segments: [
            {
              kind: "text" as const,
              id: "p",
              sourceMessageId,
              markdown,
              isStreaming: false,
            },
          ],
        });
        const messages = [
          paragraph("other", otherText, 0),
          paragraph("orig", "Right text", 1),
        ];
        const rows = messages.map((model, ordinal) => ({
          kind: "hydrated" as const,
          model,
          ordinal,
          key: model.id,
          part: null,
        }));
        const listIndex = new Map(rows.map((row, i) => [row.key, i]));
        const capture = {
          generation: 1,
          reading: {
            row: { rowId: "assistant:old", segmentId: null, screenTop: -180 },
            blockId: "p",
            recordId: "orig",
            element: null,
            head: "Right text",
            offsetInRow: 190,
            screenOffset: 10,
            rowWidth: 300,
          },
          rows: [],
        };
        for (const focused of [true, false]) {
          const placements = placeChatReaderAnchor(
            capture,
            { rows, listIndex, focused },
            messages,
            true,
          );
          expect(placements[0]).toMatchObject({
            key: messages[1].id,
            screenOffset: 10,
          });
        }
      },
    );

    it("takes a measured neighbour when the sole visible published message is deleted", () => {
      const { result, node } = mountDetached(
        [
          { ...ROW_A, screenTop: -100, height: 900 },
          { ...ROW_B, screenTop: 800 },
        ],
        {},
      );
      settleView(node);
      expect(captureOf(result)?.rows.map((row) => row.rowId)).toEqual(["a"]);
      act(() =>
        result.current.captureBeforeTurnPublication((id) => id === "b", null),
      );
      expect(captureOf(result)?.rows.at(-1)).toMatchObject({
        rowId: "b",
        screenTop: 800,
      });
    });

    it("does not capture a reader while following through a turn publication", () => {
      const { result, node } = mountDetached([ROW_A, ROW_B], {
        following: true,
      });
      settleView(node);
      act(() =>
        result.current.captureBeforeTurnPublication((id) => id === "b", null),
      );
      expect(captureOf(result)).toBeNull();
    });

    it.each([
      {
        generation: 1,
        key: "a",
        pending: false,
        refused: false,
        follows: true,
      },
      {
        generation: 2,
        key: "a",
        pending: false,
        refused: false,
        follows: false,
      },
      {
        generation: 1,
        key: "other",
        pending: false,
        refused: false,
        follows: false,
      },
      {
        generation: 1,
        key: "a",
        pending: true,
        refused: false,
        follows: false,
      },
      {
        generation: 1,
        key: "a",
        pending: false,
        refused: true,
        follows: false,
      },
    ])(
      "accepts passive follow only with a current settled held reader: $generation $key $pending $refused",
      (held) => {
        const onFollowIntentChange = vi.fn();
        const mounted = mountCaptured({
          scrollTop: 500,
          scrollHeight: 1000,
          onFollowIntentChange,
          isPassiveReattachProven: (key) => key === "a",
        });
        mounted.node.dispatchEvent(
          new CustomEvent("legend-list-reader-anchor-held", {
            detail: { ...held, candidate: 0, remainder: 0 },
          }),
        );
        flushAnimationFrame();
        expect(
          onFollowIntentChange.mock.calls.some(([follows]) => follows === true),
        ).toBe(held.follows);
      },
    );

    it("does not reuse a held report after the geometry changes before its frame", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 500,
        scrollHeight: 1000,
        onFollowIntentChange,
        isPassiveReattachProven: () => true,
      });
      vi.spyOn(mounted.listRef.current, "recheckReaderAnchor").mockReturnValue(
        false,
      );
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      shim.setGeometry(mounted.node, { scrollHeight: 1100, scrollTop: 600 });
      flushAnimationFrame();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it.each([420, 1000])(
      "does not recheck a held anchor over unreported reader movement to %i",
      (offset) => {
        const mounted = mountCaptured({
          scrollTop: 500,
          scrollHeight: 1500,
          isPassiveReattachProven: () => true,
        });
        shim.setGeometry(mounted.node, { clientHeight: 500 });
        supplyProjection(mounted);
        const recheck = vi
          .spyOn(mounted.listRef.current, "recheckReaderAnchor")
          .mockImplementation(() => {
            mounted.node.scrollTop = 500;
            return true;
          });
        mounted.node.dispatchEvent(
          new CustomEvent("legend-list-reader-anchor-held", {
            detail: {
              generation: 1,
              key: "a",
              candidate: 0,
              remainder: 0,
              pending: false,
              refused: false,
            },
          }),
        );
        shim.setGeometry(mounted.node, { scrollTop: offset });
        flushAnimationFrame();
        expect(mounted.node.scrollTop).toBe(offset);
        expect(recheck).not.toHaveBeenCalled();
      },
    );

    it("keeps a held receipt across a matching late scroll report", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 400,
        scrollHeight: 1000,
        onFollowIntentChange,
        isPassiveReattachProven: () => true,
      });
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      fireNativeScroll(mounted.node);
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });

    function retainedAnchorAwaitingProof() {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 500,
        scrollHeight: 1100,
        onFollowIntentChange,
        isPassiveReattachProven: () => true,
      });
      const projection: LegendListReaderAnchor = {
        generation: 1,
        candidates: [
          {
            key: "a",
            captureKey: "a",
            node: null,
            offsetInRow: 49,
            screenOffset: 49,
          },
        ],
        canHold: () => mounted.result.current.canHoldReaderAnchor(1),
      };
      mounted.result.current.noteReaderAnchorSupplied(
        1,
        [{ key: "a", captureKey: "a" }],
        projection,
      );
      mounted.result.current.setConcealed(true);
      mounted.result.current.setConcealed(false);
      const report = (): void => {
        mounted.node.dispatchEvent(
          new CustomEvent("legend-list-reader-anchor-held", {
            detail: {
              generation: 1,
              key: "a",
              candidate: 0,
              remainder: 0,
              pending: false,
              refused: false,
            },
          }),
        );
      };
      return { ...mounted, onFollowIntentChange, projection, report };
    }

    it.each([
      { scrollTop: 420, deliverScrollFirst: false },
      { scrollTop: 600, deliverScrollFirst: false },
      { scrollTop: 420, deliverScrollFirst: true },
    ])(
      "keeps a revealed reader at $scrollTop with native report already delivered=$deliverScrollFirst",
      ({ scrollTop, deliverScrollFirst }) => {
        const { node, listRef, onFollowIntentChange, projection, report } =
          retainedAnchorAwaitingProof();
        vi.spyOn(listRef.current, "recheckReaderAnchor").mockImplementation(
          (generation, reportFor) => {
            if (
              generation !== projection.generation ||
              reportFor !== projection ||
              projection.canHold?.() !== true
            ) {
              return false;
            }
            shim.setGeometry(node, { scrollTop: 500 });
            return true;
          },
        );
        report();
        // Live native geometry can move before its scroll report is delivered.
        shim.setGeometry(node, { scrollTop });
        if (deliverScrollFirst) fireNativeScroll(node);
        flushAnimationFrame();

        expect(node.scrollTop).toBe(scrollTop);
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      },
    );

    it("rechecks the exact projection when a stationary revealed reader gains a larger viewport", () => {
      const { node, listRef, onFollowIntentChange, projection, report } =
        retainedAnchorAwaitingProof();
      const recheck = vi
        .spyOn(listRef.current, "recheckReaderAnchor")
        .mockImplementation((generation, reportFor) => {
          if (
            generation !== projection.generation ||
            reportFor !== projection ||
            projection.canHold?.() !== true
          ) {
            return false;
          }
          report();
          return true;
        });
      report();
      shim.setGeometry(node, { clientHeight: 600 });
      fireResizeObservers();
      flushAnimationFrame();

      expect(recheck).toHaveBeenCalledWith(1, projection);
      expect(node.scrollTop).toBe(500);
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });

    it("requires a fresh held report after a silent owned recheck", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 400,
        scrollHeight: 1000,
        onFollowIntentChange,
        isPassiveReattachProven: () => true,
      });
      const projection = supplyProjection(mounted);
      expect(projection.canHold()).toBe(true);
      const recheck = vi
        .spyOn(mounted.listRef.current, "recheckReaderAnchor")
        .mockReturnValue(true);
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      shim.setGeometry(mounted.node, { clientHeight: 700, scrollHeight: 1100 });
      expect(projection.canHold()).toBe(true);
      fireResizeObservers();
      flushAnimationFrame();
      expect(recheck).toHaveBeenCalledWith(1, projection);
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });

    it("does not revive a failed recheck when geometry returns to its old value", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 400,
        scrollHeight: 1000,
        onFollowIntentChange,
        isPassiveReattachProven: () => true,
      });
      supplyProjection(mounted);
      vi.spyOn(mounted.listRef.current, "recheckReaderAnchor").mockReturnValue(
        false,
      );
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      shim.setGeometry(mounted.node, { clientHeight: 700, scrollHeight: 1100 });
      fireResizeObservers();
      flushAnimationFrame();
      shim.setGeometry(mounted.node, { clientHeight: 600, scrollHeight: 1000 });
      fireResizeObservers();
      flushAnimationFrame();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it.each(["pending", "refused"] as const)(
      "does not reuse the old receipt when a recheck reports %s",
      (flag) => {
        const onFollowIntentChange = vi.fn();
        const mounted = mountCaptured({
          scrollTop: 400,
          scrollHeight: 1000,
          onFollowIntentChange,
          isPassiveReattachProven: () => true,
        });
        supplyProjection(mounted);
        const report = (pending: boolean, refused: boolean): void => {
          mounted.node.dispatchEvent(
            new CustomEvent("legend-list-reader-anchor-held", {
              detail: {
                generation: 1,
                key: "a",
                candidate: 0,
                remainder: 0,
                pending,
                refused,
              },
            }),
          );
        };
        report(false, false);
        vi.spyOn(
          mounted.listRef.current,
          "recheckReaderAnchor",
        ).mockImplementation(() => {
          report(flag === "pending", flag === "refused");
          return true;
        });
        shim.setGeometry(mounted.node, {
          clientHeight: 700,
          scrollHeight: 1100,
        });
        fireResizeObservers();
        flushAnimationFrame();
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      },
    );

    it("rejects a held report whose candidate index no longer names its key", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 500,
        scrollHeight: 1000,
        onFollowIntentChange,
        isPassiveReattachProven: () => true,
      });
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 1,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      flushAnimationFrame();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("does not follow from a held report clamped before the start", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 500,
        scrollHeight: 1000,
        onFollowIntentChange,
        isPassiveReattachProven: () => true,
      });
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: -15,
            pending: false,
            refused: false,
          },
        }),
      );
      flushAnimationFrame();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("accepts a settled positive remainder when shrinking the end clamps the held reader to the current tail", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 400,
        scrollHeight: 1100,
        onFollowIntentChange,
        isPassiveReattachProven: () => true,
      });
      shim.setGeometry(mounted.node, { scrollHeight: 1000, scrollTop: 400 });
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 60,
            pending: false,
            refused: false,
          },
        }),
      );
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });

    it("reconsiders a current held receipt after reattachment suppression lifts", () => {
      let suppressed = true;
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 400,
        scrollHeight: 1000,
        onFollowIntentChange,
        isReattachSuppressed: () => suppressed,
        isPassiveReattachProven: () => true,
      });
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      flushAnimationFrame();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      suppressed = false;
      mounted.result.current.followEndIfPermitted();
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });

    it("accepts a current list key remapped from the captured row", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 500,
        scrollHeight: 1000,
        onFollowIntentChange,
        isPassiveReattachProven: (key) => key === "live-a",
      });
      mounted.result.current.noteReaderAnchorSupplied(
        1,
        [{ key: "live-a", captureKey: "a" }],
        undefined,
      );
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "live-a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });

    it.each([null, ["b", "a"], ["a", "b"]])(
      "discards a held report when the supplied candidates change: %s",
      (nextCandidates) => {
        const onFollowIntentChange = vi.fn();
        const mounted = mountCaptured({
          scrollTop: 500,
          scrollHeight: 1000,
          onFollowIntentChange,
          isPassiveReattachProven: () => true,
        });
        mounted.node.dispatchEvent(
          new CustomEvent("legend-list-reader-anchor-held", {
            detail: {
              generation: 1,
              key: "a",
              candidate: 0,
              remainder: 0,
              pending: false,
              refused: false,
            },
          }),
        );
        mounted.result.current.noteReaderAnchorSupplied(
          nextCandidates === null ? null : 1,
          nextCandidates?.map((key) => ({ key, captureKey: key })),
          undefined,
        );
        flushAnimationFrame();
        expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      },
    );

    it("rechecks the same held reader when an unresolved image finishes", () => {
      const onFollowIntentChange = vi.fn();
      let ready = false;
      const mounted = mountCaptured({
        scrollTop: 500,
        scrollHeight: 1000,
        isPassiveReattachProven: () => ready,
        onFollowIntentChange,
      });
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      flushAnimationFrame();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
      ready = true;
      mounted.listRef.blockElements[0].dispatchEvent(new Event("load"));
      flushAnimationFrame();
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });

    it.each([false, true])(
      "replays only while the original reader gesture still owns the held view: superseded=%s",
      (superseded) => {
        const mounted = mountCaptured({
          scrollTop: 500,
          scrollHeight: 1000,
          isPassiveReattachProven: () => true,
        });
        const onGranted = vi.fn();
        mounted.result.current.requestPassiveReplay(
          "saved-anchor-gone",
          () => true,
          onGranted,
        );
        mounted.node.dispatchEvent(
          new CustomEvent("legend-list-reader-anchor-held", {
            detail: {
              generation: 1,
              key: "a",
              candidate: 0,
              remainder: 0,
              pending: false,
              refused: false,
            },
          }),
        );
        if (superseded) mounted.result.current.noteReaderGesture(READER_AWAY);
        flushAnimationFrame();
        expect(onGranted).toHaveBeenCalledTimes(superseded ? 0 : 1);
      },
    );

    it("keeps a current held anchor after a no-move gesture expires a replay", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 500,
        scrollHeight: 1000,
        isPassiveReattachProven: () => true,
        onFollowIntentChange,
      });
      const onGranted = vi.fn();
      mounted.result.current.requestPassiveReplay(
        "saved-anchor-gone",
        () => true,
        onGranted,
      );
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      mounted.result.current.noteReaderGesture({
        direction: "toward-end",
        freezeInFlightScroll: true,
        publishesReaderPosition: true,
      });
      flushAnimationFrame();
      expect(onGranted).not.toHaveBeenCalled();
      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
    });

    it("does not grant a queued replay after its restore owner changes", () => {
      const onFollowIntentChange = vi.fn();
      const mounted = mountCaptured({
        scrollTop: 500,
        scrollHeight: 1000,
        isPassiveReattachProven: () => true,
        onFollowIntentChange,
      });
      const onGranted = vi.fn();
      let current = true;
      mounted.result.current.requestPassiveReplay(
        "saved-anchor-gone",
        () => current,
        onGranted,
      );
      mounted.node.dispatchEvent(
        new CustomEvent("legend-list-reader-anchor-held", {
          detail: {
            generation: 1,
            key: "a",
            candidate: 0,
            remainder: 0,
            pending: false,
            refused: false,
          },
        }),
      );
      current = false;
      flushAnimationFrame();
      expect(onGranted).not.toHaveBeenCalled();
      expect(onFollowIntentChange).not.toHaveBeenCalledWith(true);
    });

    it("captures the row and the block at the top edge, and every row on screen top down", () => {
      const { node, result, listRef } = mountDetached([ROW_A, ROW_B], {});

      settleView(node);

      const capture = captureOf(result);
      expect(capture).toEqual({
        generation: 1,
        reading: {
          row: { rowId: "a", segmentId: null, screenTop: 0 },
          element: listRef.blockElements[0],
          blockId: null,
          head: "Alpha heading",
          offsetInRow: 5,
          screenOffset: 5,
          rowWidth: 300,
        },
        rows: [
          { rowId: "a", segmentId: null, screenTop: 0 },
          { rowId: "b", segmentId: null, screenTop: 300 },
        ],
      });
    });

    it("captures the body below a pinned segment header", () => {
      const { node, result, listRef } = mountDetached([ROW_A], {});
      const [header, body] = listRef.blockElements;
      header.setAttribute("data-legend-list-anchor-skip", "");

      settleView(node);

      expect(captureOf(result)?.reading?.element).toBe(body);
    });

    it("captures a bot row's message, not its day heading, from the space under the message", () => {
      const { node, result, listRef } = mountDetached(
        [
          {
            item: hydratedItem("a", "a"),
            screenTop: -100,
            height: 108,
            blocks: [
              { screenTop: -100, height: 42, text: "Jan 1, 1970" },
              { screenTop: -58, height: 50, text: "Alpha" },
            ],
          },
        ],
        {},
      );
      const [day, message] = listRef.blockElements;
      day.setAttribute("data-legend-list-anchor-skip", "");
      const box = message.parentElement;
      const row = document.createElement("div");
      row.setAttribute("data-row-key", "a");
      stubRect(row, { top: VIEWPORT_TOP - 100, height: 108 });
      box?.setAttribute("data-courier-row-box", "");
      row.append(day, message);
      box?.append(row);

      settleView(node);

      const reading = captureOf(result)?.reading;
      expect(reading?.element).toBe(message);
      expect(reading?.offsetInRow).toBe(42);
    });

    it.each([
      {
        name: "a navigation",
        land: (latch: ChatTimelineFollowLatch): void => {
          latch.beginOwnedFreeNavigation();
          latch.completeOwnedFreeNavigation(undefined);
        },
      },
      {
        name: "a restore",
        land: (latch: ChatTimelineFollowLatch): void => {
          latch.noteRestoreIssued();
          latch.noteRestoreLanded();
        },
      },
    ])(
      "reads where $name landed the block, and the top edge again once the reader scrolls",
      ({ land }) => {
        const { node, result } = mountDetached([ROW_A, ROW_B], {});

        land(result.current);

        expect(captureOf(result)?.reading?.screenOffset).toBe(40);
        result.current.noteReaderAnchorSupplied(
          captureOf(result)?.generation ?? 0,
          undefined,
          undefined,
        );
        result.current.noteReaderGesture(READER_AWAY);
        node.scrollTop -= 40;
        fireNativeScroll(node);
        settleReaderTravel(node, "scroll");
        expect(captureOf(result)?.reading?.screenOffset).toBe(5);
      },
    );

    it("holds the message under New when a skills line sits at the usual jump offset", () => {
      const { result, listRef } = mountDetached(
        [
          {
            item: hydratedItem("skills", "skills"),
            screenTop: -12,
            height: 84,
            blocks: [{ screenTop: 30, height: 34, text: "Updated notes" }],
          },
          {
            item: hydratedItem("reply", "reply"),
            screenTop: 72,
            height: 118,
            blocks: [
              { screenTop: 72, height: 28, text: "New" },
              { screenTop: 100, height: 82, text: "Reply" },
            ],
          },
        ],
        {},
      );
      const [, divider, reply] = listRef.blockElements;
      divider.setAttribute("data-legend-list-anchor-skip", "");

      result.current.beginOwnedFreeNavigation();
      result.current.completeOwnedFreeNavigation(73);

      expect(captureOf(result)?.reading?.element).toBe(reply);
    });

    it("takes the top-edge anchor after an unreported detached touch pan", () => {
      const { node, result } = mountDetached([ROW_A, ROW_B], {});
      result.current.beginOwnedFreeNavigation();
      result.current.completeOwnedFreeNavigation(undefined);
      const capture = captureOf(result);
      expect(capture?.reading?.screenOffset).toBe(40);
      result.current.noteReaderAnchorSupplied(
        capture?.generation ?? 0,
        undefined,
        undefined,
      );

      fireTouch(node, "touchstart", 300);
      node.scrollTop += 20;
      fireTouch(node, "touchend", 280);
      settleReaderTravel(node, "touch");
      expect(captureOf(result)?.reading?.screenOffset).toBe(5);
    });

    it("names each row by what a re-index keeps and skips the rows nothing names", () => {
      const rowAt = (item: unknown, screenTop: number): AnchorRowSpec => ({
        item,
        screenTop,
        height: 100,
        blocks: [],
      });
      const { node, result } = mountDetached(
        [
          rowAt(hydratedItem("a", "a"), 0),
          rowAt(hydratedItem("a#s2", "a"), 100),
          rowAt(placeholderItem("p1"), 200),
          rowAt(placeholderItem("unplaced-row:7"), 300),
          rowAt(hydratedItem("assistant:live", "assistant:live"), 400),
          rowAt(hydratedItem("z", "z"), 500),
        ],
        {},
      );

      settleView(node);

      expect(captureOf(result)?.rows).toEqual([
        { rowId: "a", segmentId: null, screenTop: 0 },
        { rowId: "a", segmentId: "s2", screenTop: 100 },
        { rowId: "p1", segmentId: null, screenTop: 200 },
        { rowId: "z", segmentId: null, screenTop: 500 },
      ]);
    });

    it("takes the anchor after one whole frame with no scroll report", () => {
      const { node, result } = mountDetached([ROW_A], {});
      const listener = vi.fn();
      result.current.readerAnchor.subscribe(listener);

      fireNativeScroll(node);
      flushAnimationFrame();
      fireNativeScroll(node);
      flushAnimationFrame();
      expect(captureOf(result)).toBeNull();

      flushAnimationFrame();
      expect(captureOf(result)?.generation).toBe(1);
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it("takes the anchor at once when the scroller itself ends a scroll, not a nested one", () => {
      const { node, result, listRef } = mountDetached([ROW_A], {});
      const nested = listRef.blockElements[0];

      nested.dispatchEvent(new Event("scrollend"));
      expect(captureOf(result)).toBeNull();

      node.dispatchEvent(new Event("scrollend"));
      expect(captureOf(result)?.generation).toBe(1);
    });
    it("resumes capture when a motionless touch lifts and the list settles", () => {
      const { node, result } = mountDetached([ROW_A], {});

      fireTouch(node, "touchstart", 300);
      settleView(node);
      expect(captureOf(result)).toBeNull();

      fireTouch(node, "touchend", 300);
      settleView(node);
      expect(captureOf(result)).toBeNull();
      settleReaderTravel(node, "touch");
      expect(captureOf(result)?.generation).toBe(1);
    });

    it("takes no anchor while a scrollbar press is held, and takes one once it is released", () => {
      const { node, result } = mountDetached([ROW_A], {});

      result.current.noteReaderGesture({
        direction: "indeterminate",
        freezeInFlightScroll: false,
        publishesReaderPosition: true,
      });
      settleView(node);
      expect(captureOf(result)).toBeNull();

      window.dispatchEvent(new Event("pointerup"));
      flushAnimationFrame();
      flushAnimationFrame();
      expect(captureOf(result)).not.toBeNull();
    });

    it("takes no anchor while an owned navigation runs, and takes one once it is cancelled", () => {
      const { node, result } = mountDetached([ROW_A], {});

      result.current.beginOwnedFreeNavigation();
      settleView(node);
      expect(captureOf(result)).toBeNull();

      result.current.cancelOwnedFreeNavigation();
      flushAnimationFrame();
      flushAnimationFrame();
      expect(captureOf(result)).not.toBeNull();
    });

    it("takes no anchor while corrections are suppressed, and takes one when the next read finds them lifted", () => {
      let suppressed = true;
      const { node, result } = mountDetached([ROW_A], {
        isCorrectionSuppressed: () => suppressed,
      });

      settleView(node);
      expect(captureOf(result)).toBeNull();

      suppressed = false;
      result.current.observeLiveGeometry();
      flushAnimationFrame();
      flushAnimationFrame();
      expect(captureOf(result)).not.toBeNull();
    });

    describe("retires the anchor the list was given", () => {
      it("when a wheel is reported late, and captures only after its own movement settles", () => {
        const { node, result, listRef } = mountCaptured({});

        result.current.noteReaderGesture(READER_AWAY);

        expect(listRef.retireReaderAnchor).toHaveBeenCalledTimes(1);
        expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
        node.dispatchEvent(new Event("scrollend"));
        settleReaderTravel(node, "scroll");
        expect(captureOf(result)).toBeNull();

        node.scrollTop -= 40;
        settleView(node);
        expect(captureOf(result)).toBeNull();
        settleReaderTravel(node, "scroll");
        expect(captureOf(result)?.generation).toBe(2);
        expect(node.scrollTop).toBe(460);
      });

      it("credits cumulative wheel travel across one-pixel scroll reports", () => {
        const { node, result } = mountCaptured({});
        result.current.noteReaderGesture(READER_AWAY);

        for (const top of [499, 498, 497]) {
          node.scrollTop = top;
          fireNativeScroll(node);
        }
        expect(captureOf(result)).toBeNull();
        settleReaderTravel(node, "scroll");

        expect(captureOf(result)?.generation).toBe(2);
        expect(node.scrollTop).toBe(497);
      });

      it.each([459, 461])(
        "captures after the final one-pixel wheel in a burst settles at %i",
        (finalTop) => {
          const { node, result } = mountCaptured({});
          node.dispatchEvent(
            new WheelEvent("wheel", { deltaY: -40, bubbles: true }),
          );
          node.scrollTop = 460;
          fireNativeScroll(node);

          node.dispatchEvent(
            new WheelEvent("wheel", { deltaY: -1, bubbles: true }),
          );
          settleReaderTravel(node, "scroll");
          expect(captureOf(result)).toBeNull();

          node.scrollTop = finalTop;
          fireNativeScroll(node);
          expect(captureOf(result)).toBeNull();
          settleReaderTravel(node, "scroll");

          expect(captureOf(result)?.generation).toBe(2);
          expect(node.scrollTop).toBe(finalTop);
        },
      );

      it.each(["wheel", "keyboard"] as const)(
        "credits a one-pixel %s departure from the bottom with the same scroll range",
        (input) => {
          const { node, result } = mountCaptured({
            scrollHeight: 1100,
            isReattachSuppressed: () => true,
          });
          expect(captureOf(result)?.generation).toBe(1);
          if (input === "wheel") {
            node.dispatchEvent(
              new WheelEvent("wheel", { deltaY: -1, bubbles: true }),
            );
          } else {
            result.current.noteReaderGesture(READER_AWAY);
          }

          node.scrollTop = 499;
          fireNativeScroll(node);
          expect(captureOf(result)).toBeNull();
          settleReaderTravel(node, "scroll");

          expect(captureOf(result)?.generation).toBe(2);
          expect(node.scrollTop).toBe(499);
        },
      );

      it("credits travel above the new maximum when the range shrinks during a wheel", () => {
        const { node, result } = mountCaptured({
          isReattachSuppressed: () => true,
        });
        result.current.noteReaderGesture(READER_AWAY);
        shim.setGeometry(node, { scrollTop: 497, scrollHeight: 1098 });
        fireNativeScroll(node);
        settleReaderTravel(node, "scroll");

        expect(captureOf(result)?.generation).toBe(2);
        expect(node.scrollTop).toBe(497);
      });

      it("does not credit a browser clamp when content grows back below the reader", () => {
        const { node, result } = mountCaptured({
          isReattachSuppressed: () => true,
        });
        result.current.noteReaderGesture(READER_AWAY);
        shim.setGeometry(node, { scrollTop: 497, scrollHeight: 1097 });
        fireNativeScroll(node);
        shim.setGeometry(node, { scrollHeight: 3000 });
        fireNativeScroll(node);
        settleReaderTravel(node, "scroll");

        expect(captureOf(result)).toBeNull();
      });

      it("accounts for a clamp seen by maintenance before the scroll range regrows", () => {
        const { node, result } = mountCaptured({
          isReattachSuppressed: () => true,
        });
        result.current.noteReaderGesture(READER_AWAY);
        shim.setGeometry(node, { scrollTop: 497, scrollHeight: 1097 });
        result.current.followEndIfPermitted();

        shim.setGeometry(node, { scrollHeight: 3000 });
        fireNativeScroll(node);
        settleReaderTravel(node, "scroll");
        expect(captureOf(result)).toBeNull();

        node.scrollTop = 496;
        fireNativeScroll(node);
        settleReaderTravel(node, "scroll");
        expect(captureOf(result)?.generation).toBe(2);
      });

      it.each(["maintenance read", "native report"] as const)(
        "does not credit a viewport-growth clamp hidden by content growth at the %s",
        (observation) => {
          const { node, result } = mountCaptured({
            scrollTop: 2300,
            scrollHeight: 2900,
            isReattachSuppressed: () => true,
          });
          expect(captureOf(result)?.generation).toBe(1);
          result.current.noteReaderGesture(READER_AWAY);
          // The viewport grew first and clamped the old range to 2200.
          // Content grew before this observation, so its new end is 2400.
          shim.setGeometry(node, {
            scrollTop: 2200,
            scrollHeight: 3100,
            clientHeight: 700,
          });
          if (observation === "maintenance read") {
            result.current.followEndIfPermitted();
          }
          fireNativeScroll(node);
          settleReaderTravel(node, "scroll");
          expect(captureOf(result)).toBeNull();

          node.scrollTop = 2199;
          fireNativeScroll(node);
          settleReaderTravel(node, "scroll");
          expect(captureOf(result)?.generation).toBe(2);
        },
      );

      it("accounts for a smaller range announced just before an offset write", () => {
        const { node, result } = mountCaptured({});
        result.current.noteReaderGesture(READER_AWAY);
        node.scrollTop = 507;
        node.dispatchEvent(
          new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
            detail: {
              from: 497,
              fromEnd: 497,
              to: 507,
              intended: 507,
              cause: "offset",
            },
          }),
        );

        fireNativeScroll(node);
        settleReaderTravel(node, "scroll");
        expect(captureOf(result)).toBeNull();
      });

      it("credits a passive wheel that moved the live view before the input handler ran", () => {
        const { node, result } = mountCaptured({});
        node.scrollTop = 460;
        node.dispatchEvent(
          new WheelEvent("wheel", { deltaY: -40, bubbles: true }),
        );
        expect(captureOf(result)).toBeNull();

        fireNativeScroll(node);
        settleReaderTravel(node, "scroll");

        expect(captureOf(result)?.generation).toBe(2);
      });

      it("does not credit an announced write or an earlier wheel's movement to the current input", () => {
        const { node, result } = mountCaptured({});
        result.current.noteReaderGesture(READER_AWAY);
        node.scrollTop -= 40;
        fireNativeScroll(node);
        result.current.noteReaderGesture(READER_AWAY);

        node.dispatchEvent(
          new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
            detail: {
              from: 460,
              fromEnd: 2400,
              to: 420,
              intended: 420,
              cause: "offset",
            },
          }),
        );
        node.scrollTop = 420;
        fireNativeScroll(node);
        settleReaderTravel(node, "scroll");
        expect(captureOf(result)).toBeNull();

        result.current.beginOwnedFreeNavigation();
        result.current.completeOwnedFreeNavigation(undefined);
        expect(captureOf(result)?.generation).toBe(2);
      });

      it("not for a wheel up at the head, which cannot move the viewport", () => {
        const { node, result, listRef } = mountCaptured({ scrollTop: 0 });
        const before = captureOf(result);

        node.dispatchEvent(
          new WheelEvent("wheel", { deltaY: -40, bubbles: true }),
        );
        flushAnimationFrame();
        flushAnimationFrame();

        expect(node.scrollTop).toBe(0);
        expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();
        expect(captureOf(result)).toBe(before);
        expect(result.current.canHoldReaderAnchor(1)).toBe(true);
      });

      describe("for a wheel of under a pixel", () => {
        it("not while the view stays where the wheel found it, and the list holds it meanwhile", () => {
          const { node, result, listRef } = mountCaptured({});
          const before = captureOf(result);

          node.dispatchEvent(
            new WheelEvent("wheel", { deltaY: -0.04, bubbles: true }),
          );
          flushAnimationFrame();
          flushAnimationFrame();

          expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();
          expect(captureOf(result)).toBe(before);
          expect(result.current.canHoldReaderAnchor(1)).toBe(true);
        });

        it("at the report that shows it moved the view, and captures where it settles", () => {
          const { node, result, listRef } = mountCaptured({});
          node.dispatchEvent(
            new WheelEvent("wheel", { deltaY: -0.6, bubbles: true }),
          );

          node.scrollTop = 499;
          expect(result.current.canHoldReaderAnchor(1)).toBe(true);
          fireNativeScroll(node);
          expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
          expect(captureOf(result)).toBeNull();

          settleReaderTravel(node, "scroll");
          expect(captureOf(result)?.generation).toBe(2);
          expect(node.scrollTop).toBe(499);
        });

        it("declining a hold once the view has moved past a pixel ahead of the report", () => {
          const { node, result, listRef } = mountCaptured({});
          node.dispatchEvent(
            new WheelEvent("wheel", { deltaY: -0.9, bubbles: true }),
          );
          node.dispatchEvent(
            new WheelEvent("wheel", { deltaY: -0.9, bubbles: true }),
          );

          node.scrollTop = 498;
          expect(result.current.canHoldReaderAnchor(1)).toBe(false);
          fireNativeScroll(node);
          expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
        });
      });

      it("not for a click on the content, which publishes no reading position", () => {
        const { result, listRef } = mountCaptured({});
        const before = captureOf(result);

        result.current.noteReaderGesture({
          direction: "indeterminate",
          freezeInFlightScroll: false,
          publishesReaderPosition: false,
        });

        expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();
        expect(captureOf(result)).toBe(before);
      });

      it("only after the list was given that generation", () => {
        const notGiven = mountDetached([ROW_A], {});
        settleView(notGiven.node);
        notGiven.result.current.noteReaderGesture(READER_AWAY);
        expect(notGiven.listRef.retireReaderAnchor).not.toHaveBeenCalled();

        const staleGiven = mountDetached([ROW_A], {});
        settleView(staleGiven.node);
        staleGiven.result.current.noteReaderAnchorSupplied(
          5,
          undefined,
          undefined,
        );
        staleGiven.result.current.noteReaderGesture(READER_AWAY);
        expect(staleGiven.listRef.retireReaderAnchor).not.toHaveBeenCalled();
      });

      it("when a finger lands, and tells the host about the contact", () => {
        const onReaderContact = vi.fn();
        const { node, listRef } = mountCaptured({ onReaderContact });

        fireTouch(node, "touchstart", 300);

        expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
        expect(onReaderContact).toHaveBeenCalledTimes(1);
      });

      it("when the app reveals an element inside the transcript", () => {
        const { listRef } = mountCaptured({});

        announceChatTimelineReveal(listRef.blockElements[0]);

        expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
      });

      it("when the app writes the view, and not for the list's own announced write", () => {
        const { node, listRef } = mountCaptured({});

        shim.setGeometry(node, { scrollTop: 540 });
        node.dispatchEvent(
          new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
            detail: {
              from: 500,
              fromEnd: 2400,
              to: 540,
              intended: 540,
              cause: "offset",
            },
          }),
        );
        fireNativeScroll(node);
        expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();

        moveChatTimelineScroller(node, 600, () => {
          shim.setGeometry(node, { scrollTop: 600 });
        });
        expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
      });

      it("when an owned navigation begins, and when a restore is issued", () => {
        const navigation = mountCaptured({});
        navigation.result.current.beginOwnedFreeNavigation();
        expect(navigation.listRef.retireReaderAnchor).toHaveBeenCalledWith(1);

        const restore = mountCaptured({});
        restore.result.current.noteRestoreIssued();
        expect(restore.listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
      });

      describe("on a Tab that moves focus into the transcript", () => {
        afterEach(() => {
          vi.useRealTimers();
        });

        function pressTab(): void {
          window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
        }

        function focusInside(element: HTMLElement): void {
          element.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
        }

        it("in the same task, and tells the host about the contact", () => {
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          const onReaderContact = vi.fn();
          const { listRef } = mountCaptured({ onReaderContact });
          const [, body] = listRef.blockElements;
          // Its foot is below the view, so the browser scrolls to it.
          stubRect(body, { top: VIEWPORT_TOP + 560, height: 80 });

          pressTab();
          focusInside(body);

          expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
          expect(onReaderContact).toHaveBeenCalledTimes(1);
        });

        it("not when the focus lands in full view, which scrolls nothing, but still tells the host about the contact", () => {
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          const onReaderContact = vi.fn();
          const { listRef } = mountCaptured({ onReaderContact });

          pressTab();
          focusInside(listRef.blockElements[0]);

          expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();
          expect(onReaderContact).toHaveBeenCalledTimes(1);
        });

        it("not for focus that arrives with no Tab", () => {
          const { listRef } = mountCaptured({});

          focusInside(listRef.blockElements[0]);

          expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();
        });

        it("not once the Tab's task has ended", () => {
          vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
          const { listRef } = mountCaptured({});

          pressTab();
          vi.advanceTimersByTime(0);
          focusInside(listRef.blockElements[0]);

          expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();
        });
      });

      describe("when the view is found away from where the ledger expects it", () => {
        it.each([
          ["above", 420],
          ["below", 580],
        ])(
          "%s it, and tells the host about the contact",
          (_label, scrollTop) => {
            const onReaderContact = vi.fn();
            const { node, listRef } = mountCaptured({ onReaderContact });

            shim.setGeometry(node, { scrollTop });
            fireNativeScroll(node);

            expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
            expect(onReaderContact).toHaveBeenCalledTimes(1);
          },
        );

        it("but not onto an end that came down to the view", () => {
          const onReaderContact = vi.fn();
          const { node, listRef, result } = mountDetached([ROW_A, ROW_B], {
            scrollTop: 2350,
            isReattachSuppressed: () => true,
            onReaderContact,
          });
          settleView(node);
          result.current.noteReaderAnchorSupplied(1, undefined, undefined);

          shim.setGeometry(node, { scrollHeight: 2900, scrollTop: 2300 });
          fireNativeScroll(node);

          expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();
          expect(onReaderContact).not.toHaveBeenCalled();
        });
      });
    });

    describe("grants and concealment", () => {
      it("a grant retires the anchor, publishes a following reader with none, and gives none while it follows", () => {
        const { node, result, listRef } = mountCaptured({});

        result.current.setFollowIntent(true);

        expect(listRef.retireReaderAnchor).toHaveBeenCalledWith(1);
        expect(result.current.readerAnchor.getSnapshot()).toEqual({
          detached: false,
          capture: null,
        });
        settleView(node);
        expect(captureOf(result)).toBeNull();
      });

      it("takes where a following reader is stopped, at once", () => {
        const { result } = mountDetached([ROW_A], { following: true });
        expect(captureOf(result)).toBeNull();

        result.current.setFollowIntent(false);

        expect(captureOf(result)?.generation).toBe(1);
      });

      it("a concealed detached reader's reports retire nothing and grant no follow, where a shown one's do", () => {
        function driveReports(concealed: boolean) {
          const onReaderContact = vi.fn();
          const onFollowIntentChange = vi.fn();
          const { node, result, listRef } = mountDetached([ROW_A], {
            onReaderContact,
            onFollowIntentChange,
          });
          settleView(node);
          result.current.noteReaderAnchorSupplied(1, undefined, undefined);
          result.current.setConcealed(concealed);

          shim.setGeometry(node, { scrollTop: 420 });
          fireNativeScroll(node);
          shim.setGeometry(node, { scrollTop: 2400 });
          fireNativeScroll(node);
          result.current.followEndIfPermitted();
          return { listRef, onReaderContact, onFollowIntentChange };
        }

        const shown = driveReports(false);
        expect(shown.listRef.retireReaderAnchor).toHaveBeenCalled();
        expect(shown.onReaderContact).toHaveBeenCalled();
        expect(shown.onFollowIntentChange).toHaveBeenCalledWith(true);

        const concealed = driveReports(true);
        expect(concealed.listRef.retireReaderAnchor).not.toHaveBeenCalled();
        expect(concealed.onReaderContact).not.toHaveBeenCalled();
        expect(concealed.onFollowIntentChange).not.toHaveBeenCalledWith(true);
      });

      it("shown again, the next report re-bases the ledger instead of being judged against the offset from before", () => {
        const { node, result, listRef } = mountCaptured({});
        result.current.setConcealed(true);
        shim.setGeometry(node, { scrollTop: 420 });
        fireNativeScroll(node);

        result.current.setConcealed(false);
        fireNativeScroll(node);

        expect(listRef.retireReaderAnchor).not.toHaveBeenCalled();
      });

      it("takes no anchor while concealed, and takes one when the tile is shown", () => {
        const { node, result } = mountDetached([ROW_A], {});
        result.current.setConcealed(true);

        settleView(node);
        expect(captureOf(result)).toBeNull();

        result.current.setConcealed(false);
        flushAnimationFrame();
        flushAnimationFrame();
        expect(captureOf(result)).not.toBeNull();
      });

      it("a concealed following reader is not affected", () => {
        const { node, listRef, result } = mountDetached([ROW_A], {
          following: true,
          scrollTop: 2400,
        });
        result.current.setConcealed(true);

        shim.setGeometry(node, { scrollHeight: 3400 });
        result.current.followEndIfPermitted();

        expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      });
    });

    describe("takes the anchor at once where a navigation or a restore lands", () => {
      it("a free navigation that ended off the end", () => {
        const { result } = mountDetached([ROW_A], {});

        result.current.beginOwnedFreeNavigation();
        result.current.completeOwnedFreeNavigation(undefined);

        expect(captureOf(result)).not.toBeNull();
      });

      it("an end navigation that landed short of it", () => {
        const { result } = mountDetached([ROW_A], {});

        result.current.beginOwnedEndNavigation();
        result.current.completeOwnedEndNavigation(false);

        expect(captureOf(result)).not.toBeNull();
      });

      it("a restore, even with corrections still suppressed", () => {
        const { result } = mountDetached([ROW_A], {
          isCorrectionSuppressed: () => true,
        });

        result.current.noteRestoreLanded();

        expect(captureOf(result)).not.toBeNull();
      });
    });

    describe("takes no contact from a viewport the reader cannot see", () => {
      interface MountedReader {
        readonly node: HTMLDivElement;
        readonly result: { readonly current: ChatTimelineFollowLatch };
      }

      afterEach(() => {
        vi.useRealTimers();
      });

      const UNSEEN = [
        {
          name: "a concealed tile",
          hide: (mounted: MountedReader): void => {
            mounted.result.current.setConcealed(true);
          },
        },
        {
          name: "a viewport with no height",
          hide: (mounted: MountedReader): void => {
            shim.setGeometry(mounted.node, { clientHeight: 0 });
          },
        },
      ];

      it.each(UNSEEN)("a touch on $name", ({ hide }) => {
        const onReaderContact = vi.fn();
        const mounted = mountCaptured({ onReaderContact });
        hide(mounted);

        fireTouch(mounted.node, "touchstart", 300);

        expect(mounted.listRef.retireReaderAnchor).not.toHaveBeenCalled();
        expect(onReaderContact).not.toHaveBeenCalled();
      });

      it.each(UNSEEN)("a Tab into $name", ({ hide }) => {
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
        const onReaderContact = vi.fn();
        const mounted = mountCaptured({ onReaderContact });
        hide(mounted);

        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
        mounted.listRef.blockElements[0].dispatchEvent(
          new FocusEvent("focusin", { bubbles: true }),
        );

        expect(mounted.listRef.retireReaderAnchor).not.toHaveBeenCalled();
        expect(onReaderContact).not.toHaveBeenCalled();
      });
    });

    it("takes an anchor after a restore that ended without landing", () => {
      let suppressed = true;
      const { result } = mountDetached([ROW_A], {
        isCorrectionSuppressed: () => suppressed,
      });
      result.current.noteRestoreIssued();
      flushAnimationFrame();
      flushAnimationFrame();
      suppressed = false;
      flushAnimationFrame();
      flushAnimationFrame();
      // Nothing re-reads the view on its own once the suppression lifts.
      expect(captureOf(result)).toBeNull();

      result.current.noteRestoreEnded();
      flushAnimationFrame();
      flushAnimationFrame();

      expect(captureOf(result)).not.toBeNull();
    });
  });

  describe("contact holders", () => {
    it("holds follow independently of a finger and resumes it when released", () => {
      const { node, listRef, result } = mountHeldFollowing();
      const release = result.current.holdContact();

      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      fireTouch(node, "touchstart", 100);
      fireTouch(node, "touchend", 100);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();

      release();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("the last release ends a held touch contact regardless of release order", () => {
      const first = mountHeldFollowing();
      const releaseFirst = first.result.current.holdContact();
      fireTouch(first.node, "touchstart", 100);
      shim.setGeometry(first.node, { scrollHeight: 1700 });
      first.result.current.followEndIfPermitted();
      expect(first.listRef.scrollToEnd).not.toHaveBeenCalled();
      releaseFirst();
      expect(first.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      fireTouch(first.node, "touchend", 100);
      expect(first.listRef.scrollToEnd).toHaveBeenCalledTimes(1);

      const second = mountHeldFollowing();
      fireTouch(second.node, "touchstart", 100);
      const releaseSecond = second.result.current.holdContact();
      shim.setGeometry(second.node, { scrollHeight: 1700 });
      second.result.current.followEndIfPermitted();
      expect(second.listRef.scrollToEnd).not.toHaveBeenCalled();
      releaseSecond();
      expect(second.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      fireTouch(second.node, "touchend", 100);
      expect(second.listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("re-arms touch hold when a still-down finger starts after the last hold releases", () => {
      const { node, listRef, result } = mountHeldFollowing();
      const release = result.current.holdContact();
      fireTouch(node, "touchstart", 100);
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();

      release();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);

      fireTouch(node, "touchstart", 100);
      shim.setGeometry(node, { scrollHeight: 1800 });
      result.current.followEndIfPermitted();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
      fireTouch(node, "touchend", 100);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(2);
    });

    it("releases once when called repeatedly and waits for every holder", () => {
      const { node, listRef, result } = mountHeldFollowing();
      const releaseFirst = result.current.holdContact();
      const releaseSecond = result.current.holdContact();
      shim.setGeometry(node, { scrollHeight: 1700 });
      result.current.followEndIfPermitted();

      releaseFirst();
      releaseFirst();
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();
      releaseSecond();
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });
  });

  describe("owned free navigation aimed at the end", () => {
    it("does not count an end-aimed follow-up correction as a reader departure when streaming grows the tail before its report", () => {
      const node = shim.makeNode({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );

      result.current.beginOwnedFreeNavigation();
      result.current.noteOwnedFreeNavigationTargetEnd(1000);

      // Passive -4 px shrink clamp at the strict bottom when streaming begins.
      shim.setGeometry(node, { scrollHeight: 1496, scrollTop: 996 });
      fireNativeScroll(node);

      // Stream grows to 1524 (maxScroll = 1024), and the navigation's follow-up
      // reissue writes 1024 aimed at the strict end.
      shim.setGeometry(node, { scrollHeight: 1524, scrollTop: 1024 });
      result.current.noteOwnedFreeNavigationTargetEnd(1024);
      node.dispatchEvent(
        new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
          detail: {
            from: 996,
            fromEnd: 1024,
            to: 1024,
            intended: 1024,
            cause: "offset",
          },
        }),
      );

      // Stream grows another line (scrollHeight = 1552, maxScroll = 1052)
      // before the browser's coalesced scroll report for 1024 fires.
      shim.setGeometry(node, { scrollHeight: 1552 });
      fireNativeScroll(node);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(listRef.scrollToEnd).not.toHaveBeenCalled();

      // Completing the navigation keeps follow and catches up to the grown end.
      result.current.completeOwnedFreeNavigation(undefined);

      expect(onFollowIntentChange).not.toHaveBeenCalledWith(false);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("grants follow and corrects when a detached reader's end-aimed free navigation settles after the tail grew past its landing", () => {
      const node = shim.makeNode({
        scrollTop: 300,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, false, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );

      result.current.beginOwnedFreeNavigation();
      result.current.noteOwnedFreeNavigationTargetEnd(1000);
      node.dispatchEvent(
        new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
          detail: {
            from: 300,
            fromEnd: 1000,
            to: 300,
            intended: 1000,
            cause: "offset",
          },
        }),
      );
      shim.setGeometry(node, { scrollTop: 1000, scrollHeight: 1556 });
      fireNativeScroll(node);

      result.current.completeOwnedFreeNavigation(undefined);

      expect(onFollowIntentChange).toHaveBeenCalledWith(true);
      expect(listRef.scrollToEnd).toHaveBeenCalledTimes(1);
    });

    it("still departs when MVCP or an approach write touches fromEnd during a non-end free navigation (900 px New chip)", () => {
      const node = shim.makeNode({
        scrollTop: 200,
        scrollHeight: 900,
        clientHeight: 700,
      });
      const listRef = makeFakeListRef(node);
      const onFollowIntentChange = vi.fn();
      const { result } = renderHook(() =>
        useChatTimelineFollowLatch(listRef, true, true, {
          ...DEFAULT_FOLLOW_LATCH_OPTIONS,
          onFollowIntentChange,
        }),
      );

      result.current.beginOwnedFreeNavigation();
      // MVCP or a glide approach write touches `fromEnd` before the upward
      // glide moves `scrollTop` away from the tail without announcing an offset.
      shim.setGeometry(node, { scrollHeight: 25_000, scrollTop: 24_300 });
      node.dispatchEvent(
        new CustomEvent(CHAT_TIMELINE_SCROLLER_MOVED_EVENT, {
          detail: {
            from: 200,
            fromEnd: 24_300,
            to: 24_300,
            intended: 24_300,
            cause: "offset",
          },
        }),
      );
      shim.setGeometry(node, { scrollTop: 2_500 });
      result.current.observeLiveGeometry();

      expect(onFollowIntentChange).toHaveBeenCalledWith(false);
    });
  });
});

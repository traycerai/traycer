import { cleanup, fireEvent } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import {
  NO_TOUCH_GESTURES,
  type ScreencastTouchGestures,
} from "@/lib/browser-view/sessions/screencast-controller";
import {
  armViaGesture,
  mountController,
  presentedAt,
  textFocusFrame,
  type MountedController,
} from "@/lib/browser-view/sessions/__tests__/screencast-controller-harness";
import {
  coarsePointer,
  field,
  mirroredPhone,
  physical,
  tap,
  timesTold,
  typingFrames,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";

type ServerFrame<K extends BrowserScreencastServerFrame["kind"]> = Extract<
  BrowserScreencastServerFrame,
  { readonly kind: K }
>;
type ClientFrame<K extends BrowserScreencastClientFrame["kind"]> = Extract<
  BrowserScreencastClientFrame,
  { readonly kind: K }
>;

const RECT = { x: 10, y: 20, width: 30, height: 40 } as const;

/** The view the tests latch: its viewport epoch, and the first document. */
const VIEW = { viewportEpoch: 4, documentRevision: 1 } as const;

interface TouchView {
  readonly viewportEpoch: number;
  readonly documentRevision: number;
}

function menuFrame(view: TouchView): ServerFrame<"touchContextMenu"> {
  return {
    kind: "touchContextMenu",
    hasBinaryPayload: false,
    ...view,
    target: "link",
    href: "https://example.com/a",
    linkText: "Example",
    src: null,
    rect: RECT,
  };
}

function selectionFrame(
  view: TouchView,
  selection: ServerFrame<"touchSelection">["selection"],
): ServerFrame<"touchSelection"> {
  return {
    kind: "touchSelection",
    hasBinaryPayload: false,
    ...view,
    selection,
  };
}

function dragFrame(
  view: TouchView,
  phase: ServerFrame<"touchDrag">["phase"],
  x: number,
  y: number,
): ServerFrame<"touchDrag"> {
  return {
    kind: "touchDrag",
    hasBinaryPayload: false,
    ...view,
    phase,
    target: "image",
    label: "Logo",
    src: "https://example.com/logo.png",
    x,
    y,
  };
}

const SELECTION = {
  start: { x: 100, y: 200, width: 2, height: 20 },
  end: { x: 300, y: 200, width: 2, height: 20 },
  editable: false,
} as const;

/** An armed tab on a coarse pointer, as a phone's native touch drives it. */
function mountPhone(): MountedController {
  coarsePointer();
  const mounted = mountController({
    readHostIsMac: () => false,
    readNativeTouch: () => true,
  });
  mounted.controller.notePresentedFrame(presentedAt(7));
  mounted.controller.noteViewportEpoch(VIEW.viewportEpoch);
  armViaGesture(mounted, 1);
  return mounted;
}

/** A finger down on the overlay, as a phone's native touch sends it. */
function fingerDown(
  mounted: MountedController,
  pointerId: number,
  point: { readonly clientX: number; readonly clientY: number },
): void {
  fireEvent.pointerDown(mounted.overlay, {
    pointerId,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    buttons: 1,
    ...point,
  });
}

function fingerUp(
  mounted: MountedController,
  pointerId: number,
  point: { readonly clientX: number; readonly clientY: number },
): void {
  fireEvent.pointerUp(mounted.overlay, {
    pointerId,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    buttons: 0,
    ...point,
  });
}

/** A second finger, which the page never sees while a handle is held. */
function secondFingerDown(mounted: MountedController, pointerId: number): void {
  fireEvent.pointerDown(mounted.overlay, {
    pointerId,
    pointerType: "touch",
    isPrimary: false,
    button: 0,
    buttons: 1,
    clientX: 200,
    clientY: 300,
  });
}

/** The host's answer to a copy-type action it was sent. */
function clipboardAnswer(
  sent: ClientFrame<"touchMenuAction">,
  text: string | null,
): ServerFrame<"clipboardText"> {
  return {
    kind: "clipboardText",
    hasBinaryPayload: false,
    armEpoch: sent.armEpoch,
    seq: sent.seq,
    text,
  };
}

function lastState(mounted: MountedController): ScreencastTouchGestures {
  const state = mounted.touchGestureReports.at(-1);
  if (state === undefined) throw new Error("no touch state was reported");
  return state;
}

function framesOf<K extends BrowserScreencastClientFrame["kind"]>(
  mounted: MountedController,
  kind: K,
): ClientFrame<K>[] {
  return mounted.sent.filter(
    (frame): frame is ClientFrame<K> => frame.kind === kind,
  );
}

/** A `ClipboardItem` whose items are the promises it was made with. */
class FakeClipboardItem {
  readonly items: Record<string, Promise<Blob>>;
  constructor(items: Record<string, Promise<Blob>>) {
    this.items = items;
  }
  getType(type: string): Promise<Blob> {
    return type in this.items
      ? this.items[type]
      : Promise.reject(new Error(`no ${type} item`));
  }
}

const originalClipboard = Object.getOwnPropertyDescriptor(
  navigator,
  "clipboard",
);

function stubClipboard(clipboard: {
  readonly writeText?: (text: string) => Promise<void>;
  readonly write?: (items: readonly ClipboardItem[]) => Promise<void>;
  readonly readText?: () => Promise<string>;
}): void {
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: clipboard,
  });
}

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  if (originalClipboard === undefined)
    Reflect.deleteProperty(navigator, "clipboard");
  else Object.defineProperty(navigator, "clipboard", originalClipboard);
});

describe("touch menu, selection and drag frames", () => {
  it("turns each server frame into the state the tile draws", () => {
    const mounted = mountPhone();
    const { controller } = mounted;

    controller.noteTouchGestureFrame(menuFrame(VIEW));
    expect(lastState(mounted)).toEqual({
      menu: {
        target: "link",
        href: "https://example.com/a",
        linkText: "Example",
        src: null,
        rect: RECT,
      },
      selection: null,
      drag: null,
      gesture: 0,
    });

    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toEqual(SELECTION);

    controller.noteTouchGestureFrame(selectionFrame(VIEW, null));
    expect(lastState(mounted).selection).toBeNull();
    expect(lastState(mounted).menu).not.toBeNull();

    controller.noteTouchGestureFrame(dragFrame(VIEW, "start", 5, 6));
    expect(lastState(mounted)).toEqual({
      menu: null,
      selection: null,
      drag: {
        target: "image",
        label: "Logo",
        src: "https://example.com/logo.png",
        x: 5,
        y: 6,
      },
      gesture: 0,
    });

    controller.noteTouchGestureFrame(dragFrame(VIEW, "move", 7, 8));
    expect(lastState(mounted).drag).toMatchObject({ x: 7, y: 8 });

    controller.noteTouchGestureFrame(dragFrame(VIEW, "end", 7, 8));
    expect(lastState(mounted).drag).toBeNull();
  });

  it("clears the menu and the selection, not the drag, at the next touchStart it sends", () => {
    const mounted = mountPhone();
    const { controller, overlay } = mounted;
    controller.noteTouchGestureFrame(menuFrame(VIEW));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.noteTouchGestureFrame(dragFrame(VIEW, "start", 5, 6));
    controller.noteTouchGestureFrame(menuFrame(VIEW));
    const drag = lastState(mounted).drag;
    expect(lastState(mounted).menu).not.toBeNull();

    fireEvent.pointerDown(overlay, {
      pointerId: 31,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: 200,
      clientY: 300,
    });

    expect(framesOf(mounted, "pointer").map((frame) => frame.type)).toContain(
      "touchStart",
    );
    expect(lastState(mounted)).toEqual({
      menu: null,
      selection: null,
      drag,
      gesture: 1,
    });
  });
});

describe("a view the tile no longer shows", () => {
  it("drops a frame of another viewport epoch", () => {
    const mounted = mountPhone();
    const reports = mounted.touchGestureReports.length;

    mounted.controller.noteTouchGestureFrame(
      menuFrame({ ...VIEW, viewportEpoch: VIEW.viewportEpoch + 1 }),
    );
    expect(mounted.touchGestureReports).toHaveLength(reports);

    mounted.controller.noteTouchGestureFrame(menuFrame(VIEW));
    expect(lastState(mounted).menu).not.toBeNull();
  });

  it("drops an older document's frame and clears at a newer one", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    const next = { ...VIEW, documentRevision: VIEW.documentRevision + 1 };
    controller.noteTouchGestureFrame(menuFrame(VIEW));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    controller.noteTouchGestureFrame(selectionFrame(next, null));
    expect(lastState(mounted)).toEqual(NO_TOUCH_GESTURES);

    const reports = mounted.touchGestureReports.length;
    controller.noteTouchGestureFrame(menuFrame(VIEW));
    expect(mounted.touchGestureReports).toHaveLength(reports);

    controller.noteTouchGestureFrame(selectionFrame(next, SELECTION));
    expect(lastState(mounted)).toEqual({
      menu: null,
      selection: SELECTION,
      drag: null,
      gesture: 0,
    });
  });

  it("clears the menu, selection and drag when the viewport epoch changes", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(dragFrame(VIEW, "start", 5, 6));
    controller.noteTouchGestureFrame(menuFrame(VIEW));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    const shown = lastState(mounted);
    expect(shown.menu).not.toBeNull();
    expect(shown.selection).not.toBeNull();
    expect(shown.drag).not.toBeNull();

    controller.noteViewportEpoch(VIEW.viewportEpoch + 1);

    expect(lastState(mounted)).toEqual(NO_TOUCH_GESTURES);
  });
});

describe("dismissing the menu", () => {
  it("closes it with no action, keeps the selection and sends nothing", () => {
    const mounted = mountPhone();
    mounted.controller.noteTouchGestureFrame(menuFrame(VIEW));
    mounted.controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    const sent = mounted.sent.length;

    mounted.controller.dismissTouchMenu();

    expect(lastState(mounted)).toEqual({
      menu: null,
      selection: SELECTION,
      drag: null,
      gesture: 0,
    });
    expect(mounted.sent).toHaveLength(sent);
  });
});

describe("dismissing the selection", () => {
  const NEXT_DOCUMENT = { ...VIEW, documentRevision: 2 } as const;

  it("clears it at once and asks the page to clear its own", () => {
    const mounted = mountPhone();
    mounted.controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    mounted.controller.dismissTouchSelection();

    expect(lastState(mounted).selection).toBeNull();
    expect(framesOf(mounted, "touchMenuAction")).toMatchObject([
      { action: "clearSelection", text: null, armEpoch: 1 },
    ]);
  });

  it("does nothing for a host without 2.8", () => {
    const mounted = mountPhone();
    mounted.controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    mounted.setTouchGestures(false);

    mounted.controller.dismissTouchSelection();

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    expect(lastState(mounted).selection).toEqual(SELECTION);
  });

  it("does nothing with no selection up", () => {
    const mounted = mountPhone();
    const reports = mounted.touchGestureReports.length;

    mounted.controller.dismissTouchSelection();

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    expect(mounted.touchGestureReports).toHaveLength(reports);
  });

  it("drops a selection that arrives before the page's answer, and shows one after it", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();

    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toBeNull();

    controller.noteTouchGestureFrame(selectionFrame(VIEW, null));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toEqual(SELECTION);
  });

  it("holds a selection back for each clear until that clear's own answer", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();
    controller.noteTouchGestureFrame(selectionFrame(VIEW, null));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toEqual(SELECTION);

    controller.dismissTouchSelection();
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toBeNull();

    controller.noteTouchGestureFrame(selectionFrame(VIEW, null));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toEqual(SELECTION);
    expect(framesOf(mounted, "touchMenuAction")).toHaveLength(2);
  });

  it("stops holding back at a newer document, with no answer", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();

    controller.noteTouchGestureFrame(selectionFrame(NEXT_DOCUMENT, SELECTION));

    expect(lastState(mounted).selection).toEqual(SELECTION);
  });
});

describe("opening a link", () => {
  it("sends only the openLink action, and closes the menu", () => {
    const mounted = mountPhone();
    mounted.controller.noteTouchGestureFrame(menuFrame(VIEW));
    const frames = mounted.sent.length;

    mounted.controller.chooseTouchMenuAction("openLink");

    expect(mounted.sent.slice(frames)).toMatchObject([
      { kind: "touchMenuAction", action: "openLink", text: null, armEpoch: 1 },
    ]);
    expect(lastState(mounted).menu).toBeNull();
  });
});

describe("a clear whose answer never comes", () => {
  it("is forgotten when the field's queue drops it", () => {
    const mounted = mirroredPhoneHoldingAnArrow();
    const { controller } = mounted;
    controller.noteViewportEpoch(VIEW.viewportEpoch);
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();
    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);

    controller.requestNav({
      kind: "navigate",
      url: "https://example.com/next",
    });
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    expect(lastState(mounted).selection).toEqual(SELECTION);
  });

  it("is forgotten when the arm is displaced and taken again", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();

    controller.noteArmDisplaced();
    armViaGesture(mounted, 2);
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    expect(lastState(mounted).selection).toEqual(SELECTION);
  });

  it("is forgotten when the host grants a new arm epoch", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();

    controller.noteArmed(2);
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    expect(lastState(mounted).selection).toEqual(SELECTION);
  });

  it("is forgotten when a menu arrives", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();

    controller.noteTouchGestureFrame(menuFrame(VIEW));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    expect(lastState(mounted).selection).toEqual(SELECTION);
  });
});

describe("a selection handle held", () => {
  it("keeps a second finger on the overlay from reaching the page until the handle is let go", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    const frames = mounted.sent.length;

    controller.beginTouchSelectionHandle("start", 7, {
      clientX: 101,
      clientY: 210,
    });
    secondFingerDown(mounted, 31);
    expect(mounted.sent).toHaveLength(frames);
    expect(lastState(mounted).selection).toEqual(SELECTION);

    controller.endTouchSelectionHandle(7);
    fingerDown(mounted, 32, { clientX: 200, clientY: 300 });
    expect(framesOf(mounted, "pointer").map((frame) => frame.type)).toContain(
      "touchStart",
    );
  });

  describe.each(["pointerup", "pointercancel"] as const)(
    "when its finger ends with %s on the window",
    (ending) => {
      const lift = (clientX: number): void => {
        fireEvent(
          window,
          new PointerEvent(ending, {
            pointerId: 7,
            clientX,
            clientY: 500,
            bubbles: true,
          }),
        );
      };

      it("sends the last move, not the lift's point, and lets the overlay take touches", () => {
        const mounted = mountPhone();
        const { controller } = mounted;
        controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
        controller.beginTouchSelectionHandle("start", 7, {
          clientX: 101,
          clientY: 210,
        });
        controller.moveTouchSelectionHandle(7, { clientX: 120, clientY: 220 });
        expect(framesOf(mounted, "touchSelectionHandle")).toEqual([]);

        lift(700);

        const handles = framesOf(mounted, "touchSelectionHandle");
        expect(handles).toHaveLength(1);
        expect(handles[0].normalizedX).toBeCloseTo(120 / 800, 10);
        expect(handles[0].normalizedY).toBeCloseTo(220 / 600, 10);
        fingerDown(mounted, 32, { clientX: 200, clientY: 300 });
        expect(
          framesOf(mounted, "pointer").map((frame) => frame.type),
        ).toContain("touchStart");
      });
    },
  );

  describe.each(["pointerup", "pointercancel"] as const)(
    "when another finger ends with %s on the window",
    (ending) => {
      it("keeps the hold, the gate and the handle's moves", () => {
        const mounted = mountPhone();
        const { controller } = mounted;
        controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
        controller.beginTouchSelectionHandle("start", 7, {
          clientX: 101,
          clientY: 210,
        });

        fireEvent(
          window,
          new PointerEvent(ending, { pointerId: 8, bubbles: true }),
        );
        const frames = mounted.sent.length;
        secondFingerDown(mounted, 31);
        expect(mounted.sent).toHaveLength(frames);

        controller.moveTouchSelectionHandle(7, { clientX: 120, clientY: 220 });
        vi.advanceTimersToNextFrame();
        expect(framesOf(mounted, "touchSelectionHandle")).toHaveLength(1);
      });
    },
  );

  it("ignores a move or an end from another finger", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.beginTouchSelectionHandle("start", 7, {
      clientX: 101,
      clientY: 210,
    });

    controller.moveTouchSelectionHandle(8, { clientX: 120, clientY: 220 });
    vi.advanceTimersToNextFrame();
    expect(framesOf(mounted, "touchSelectionHandle")).toEqual([]);

    controller.endTouchSelectionHandle(8);
    const frames = mounted.sent.length;
    secondFingerDown(mounted, 31);
    expect(mounted.sent).toHaveLength(frames);
  });

  it("ignores a second begin while a handle is held", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.beginTouchSelectionHandle("start", 7, {
      clientX: 101,
      clientY: 210,
    });

    controller.beginTouchSelectionHandle("end", 8, {
      clientX: 301,
      clientY: 210,
    });
    controller.moveTouchSelectionHandle(7, { clientX: 120, clientY: 220 });
    vi.advanceTimersToNextFrame();

    expect(framesOf(mounted, "touchSelectionHandle")).toMatchObject([
      { which: "start" },
    ]);
  });

  it("sends nothing more at an end after its finger lifted on the window", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.beginTouchSelectionHandle("start", 7, {
      clientX: 101,
      clientY: 210,
    });
    controller.moveTouchSelectionHandle(7, { clientX: 120, clientY: 220 });
    fireEvent(
      window,
      new PointerEvent("pointerup", { pointerId: 7, bubbles: true }),
    );
    const frames = mounted.sent.length;

    controller.endTouchSelectionHandle(7);
    vi.advanceTimersToNextFrame();

    expect(mounted.sent).toHaveLength(frames);
  });
});

describe("the count of touches the page has been sent", () => {
  it("rises with each touchStart and rides the states shown after it", () => {
    const mounted = mountPhone();
    const { controller } = mounted;

    fingerDown(mounted, 31, { clientX: 200, clientY: 300 });
    fingerUp(mounted, 31, { clientX: 200, clientY: 300 });
    controller.noteTouchGestureFrame(menuFrame(VIEW));
    expect(lastState(mounted).gesture).toBe(1);

    fingerDown(mounted, 32, { clientX: 220, clientY: 320 });
    fingerUp(mounted, 32, { clientX: 220, clientY: 320 });
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).gesture).toBe(2);
    expect(
      framesOf(mounted, "pointer").filter((f) => f.type === "touchStart"),
    ).toHaveLength(2);
  });

  it("is kept by a viewport clear and the menu sent again", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    fingerDown(mounted, 31, { clientX: 200, clientY: 300 });
    fingerUp(mounted, 31, { clientX: 200, clientY: 300 });
    controller.noteTouchGestureFrame(menuFrame(VIEW));

    controller.noteViewportEpoch(VIEW.viewportEpoch + 1);
    expect(lastState(mounted)).toEqual({ ...NO_TOUCH_GESTURES, gesture: 1 });

    controller.noteTouchGestureFrame(
      menuFrame({ ...VIEW, viewportEpoch: VIEW.viewportEpoch + 1 }),
    );
    expect(lastState(mounted).gesture).toBe(1);
  });
});

describe("selection handle drag", () => {
  it("sends one touchSelectionHandle per frame as shares of the frame, keeping the grab offset", () => {
    const mounted = mountPhone();
    const { controller, image } = mounted;
    // A surface half the frame's size: client points are half viewport points.
    image.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    // The start caret's centre is viewport (101, 210), client (50.5, 105); the
    // finger takes the handle 3 and 4 client px away from it.
    controller.beginTouchSelectionHandle("start", 7, {
      clientX: 53.5,
      clientY: 109,
    });
    controller.moveTouchSelectionHandle(7, { clientX: 60, clientY: 120 });
    controller.moveTouchSelectionHandle(7, { clientX: 70, clientY: 130 });
    expect(framesOf(mounted, "touchSelectionHandle")).toEqual([]);

    vi.advanceTimersToNextFrame();
    // The finger's share of the frame is (0.175, 0.4333...); the offset
    // is the caret centre's share (101/800, 210/600) less the grab's.
    const first = framesOf(mounted, "touchSelectionHandle");
    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      kind: "touchSelectionHandle",
      which: "start",
      armEpoch: 1,
      castSequence: 7,
      viewportEpoch: null,
    });
    expect(first[0]?.normalizedX).toBeCloseTo(0.1675, 10);
    expect(first[0]?.normalizedY).toBeCloseTo(0.42, 10);

    controller.moveTouchSelectionHandle(7, { clientX: 80, clientY: 140 });
    controller.endTouchSelectionHandle(7);
    const handles = framesOf(mounted, "touchSelectionHandle");
    expect(handles).toHaveLength(2);
    expect(handles[1]).toMatchObject({
      which: "start",
      castSequence: 7,
      viewportEpoch: null,
    });
    expect(handles[1]?.normalizedX).toBeCloseTo(0.1925, 10);
    expect(handles[1]?.normalizedY).toBeCloseTo(0.4533333333, 9);
    expect(handles[1]?.seq).toBeGreaterThan(handles[0]?.seq ?? Infinity);
  });
});

describe("clipboard", () => {
  it("writes the text a copy's clipboardText returns, and nothing unasked", async () => {
    const mounted = mountPhone();
    const written: string[] = [];
    let finishWrite: () => void = () => undefined;
    const writeDone = new Promise<void>((resolve) => {
      finishWrite = resolve;
    });
    stubClipboard({
      writeText: (text) => {
        written.push(text);
        finishWrite();
        return Promise.resolve();
      },
    });

    mounted.controller.noteTouchGestureFrame({
      kind: "clipboardText",
      hasBinaryPayload: false,
      armEpoch: 1,
      seq: 0,
      text: "unasked",
    });
    expect(written).toEqual([]);

    mounted.controller.chooseTouchMenuAction("copy");
    const [copy] = framesOf(mounted, "touchMenuAction");
    expect(copy).toMatchObject({ action: "copy", text: null, armEpoch: 1 });
    mounted.controller.noteTouchGestureFrame(clipboardAnswer(copy, "hello"));
    await writeDone;
    expect(written).toEqual(["hello"]);
  });

  it("starts the promised-text write at the press, before the text arrives", async () => {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const mounted = mountPhone();
    const writes: ClipboardItem[] = [];
    stubClipboard({
      write: (items) => {
        writes.push(...items);
        return Promise.resolve();
      },
    });

    mounted.controller.chooseTouchMenuAction("copy");
    expect(writes).toHaveLength(1);

    const [copy] = framesOf(mounted, "touchMenuAction");
    mounted.controller.noteTouchGestureFrame(clipboardAnswer(copy, "hello"));
    const blob = await writes[0].getType("text/plain");
    expect(await blob.text()).toBe("hello");
  });

  it("sends the clipboard's text with paste and closes the menu at the press", async () => {
    const mounted = mountPhone();
    stubClipboard({ readText: () => Promise.resolve("pasted") });
    mounted.controller.noteTouchGestureFrame(menuFrame(VIEW));

    mounted.controller.chooseTouchMenuAction("paste");
    expect(lastState(mounted).menu).toBeNull();
    await vi.waitFor(() =>
      expect(framesOf(mounted, "touchMenuAction")).toMatchObject([
        { action: "paste", text: "pasted", armEpoch: 1 },
      ]),
    );
  });
});

describe("a menu choice made behind held typing", () => {
  it("sends paste after the typing still queued for the field", async () => {
    const mounted = mirroredPhone();
    const base = mounted.sent.length;
    const wire = (): string[] =>
      mounted.sent
        .slice(base)
        .flatMap((frame) =>
          frame.kind === "touchMenuAction"
            ? [`menu ${frame.action} ${frame.text}`]
            : typingFrames([frame]),
        );
    const clipboardRead = Promise.resolve("pasted");
    const readText = vi.fn(() => clipboardRead);
    stubClipboard({ readText });

    // The first letter goes with a caret read; the second waits for its answer.
    physical(mounted, { key: "b", code: "KeyB", value: "ab", caret: 2 });
    physical(mounted, { key: "c", code: "KeyC", value: "abc", caret: 3 });
    const typedBeforeAnswer = [
      "key rawKeyDown KeyB",
      "key char KeyB",
      "read",
      "key keyUp KeyB",
    ];
    expect(wire()).toEqual(typedBeforeAnswer);

    mounted.controller.chooseTouchMenuAction("paste");
    expect(readText).toHaveBeenCalledOnce();
    await clipboardRead;
    expect(wire()).toEqual(typedBeforeAnswer);

    const answerRead = (text: string, sampleSeq: number): void => {
      const lastRead = mounted.sent.findLast(
        (frame) => frame.kind === "textRead",
      );
      if (lastRead?.kind !== "textRead") throw new Error("no caret read");
      mounted.controller.noteTextField(
        field({
          text,
          selectionStart: text.length,
          selectionEnd: text.length,
          sampleSeq,
          appliedSeq: lastRead.editSeq,
        }),
      );
    };
    const typedAfterAnswer = [
      "key rawKeyDown KeyC",
      "key char KeyC",
      "read",
      "key keyUp KeyC",
    ];

    // The held letter leaves with its own read, and the paste still waits
    // for that read's answer.
    answerRead("ab", 2);
    expect(wire()).toEqual([...typedBeforeAnswer, ...typedAfterAnswer]);

    answerRead("abc", 3);
    expect(wire()).toEqual([
      ...typedBeforeAnswer,
      ...typedAfterAnswer,
      "menu paste pasted",
    ]);
  });
});

/**
 * A phone whose caret read for a typed letter is unanswered, with an arrow
 * held behind it: the field's queue holds no text, so a menu choice made now
 * is the only text-changing input in it.
 */
function mirroredPhoneHoldingAnArrow(): MountedController {
  const mounted = mirroredPhone();
  physical(mounted, { key: "b", code: "KeyB", value: "ab", caret: 2 });
  tap(mounted, "ArrowLeft", "ArrowLeft");
  return mounted;
}

describe("a menu choice the field's queue drops", () => {
  it("tells the person once for a paste dropped alone, and never sends it", async () => {
    const mounted = mirroredPhoneHoldingAnArrow();
    const clipboardRead = Promise.resolve("pasted");
    stubClipboard({ readText: () => clipboardRead });
    mounted.controller.chooseTouchMenuAction("paste");
    await clipboardRead;
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([]);

    mounted.controller.noteArmDisplaced();

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([true]);
  });

  it("tells the person once for a cut dropped alone, and never sends it", () => {
    const mounted = mirroredPhoneHoldingAnArrow();
    stubClipboard({ writeText: () => Promise.resolve() });
    mounted.controller.chooseTouchMenuAction("cut");
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([]);

    mounted.controller.noteArmDisplaced();

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([true]);
  });

  it("leaves no clipboard write open for a cut a navigation drops from the queue", async () => {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const error = vi.spyOn(toast, "error");
    const mounted = mirroredPhoneHoldingAnArrow();
    const writes: ClipboardItem[] = [];
    stubClipboard({
      write: (items) => {
        writes.push(...items);
        return Promise.resolve();
      },
    });
    mounted.controller.chooseTouchMenuAction("cut");
    expect(writes).toHaveLength(1);

    mounted.controller.requestNav({
      kind: "navigate",
      url: "https://example.com/next",
    });

    await expect(writes[0].getType("text/plain")).rejects.toThrow();
    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    expect(error).not.toHaveBeenCalled();
  });
});

describe("a text focus of a newer document", () => {
  it("leaves the selection up", () => {
    const mounted = mountPhone();
    mounted.controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    const reports = mounted.touchGestureReports.length;

    mounted.controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 1,
        documentRevision: VIEW.documentRevision + 1,
        settledTapId: null,
        editable: true,
      }),
    );

    expect(lastState(mounted).selection).toEqual(SELECTION);
    expect(mounted.touchGestureReports).toHaveLength(reports);
  });
});

describe("a copy that fails", () => {
  it("tells the person once when the clipboard refuses the text", async () => {
    const mounted = mountPhone();
    let toasted: () => void = () => undefined;
    const told = new Promise<void>((resolve) => {
      toasted = resolve;
    });
    const error = vi.spyOn(toast, "error").mockImplementation(() => {
      toasted();
      return "toast";
    });
    stubClipboard({
      writeText: () => Promise.reject(new Error("refused")),
    });

    mounted.controller.chooseTouchMenuAction("copy");
    const [copy] = framesOf(mounted, "touchMenuAction");
    mounted.controller.noteTouchGestureFrame(clipboardAnswer(copy, "hello"));
    await told;

    expect(error).toHaveBeenCalledExactlyOnceWith("Could not copy text");
  });
});

describe("copies in flight", () => {
  function copyWrites(): ClipboardItem[] {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const writes: ClipboardItem[] = [];
    stubClipboard({
      write: (items) => {
        writes.push(...items);
        return Promise.resolve();
      },
    });
    return writes;
  }

  async function textOf(item: ClipboardItem): Promise<string> {
    return (await item.getType("text/plain")).text();
  }

  it("abandons the write for a null answer and tells the person once, with no toast", async () => {
    const writes = copyWrites();
    const error = vi.spyOn(toast, "error");
    const mounted = mountPhone();
    mounted.controller.chooseTouchMenuAction("copy");
    const [copy] = framesOf(mounted, "touchMenuAction");

    mounted.controller.noteTouchGestureFrame(clipboardAnswer(copy, null));

    await expect(writes[0].getType("text/plain")).rejects.toThrow();
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([true]);
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    { order: "B then A", answers: [1, 0] },
    { order: "A then B", answers: [0, 1] },
  ])(
    "gives each of two copies its own text, answered $order",
    async ({ answers }) => {
      const writes = copyWrites();
      const mounted = mountPhone();
      mounted.controller.chooseTouchMenuAction("copy");
      mounted.controller.chooseTouchMenuAction("cut");
      const sent = framesOf(mounted, "touchMenuAction");
      expect(sent).toHaveLength(2);
      expect(writes).toHaveLength(2);

      for (const index of answers)
        mounted.controller.noteTouchGestureFrame(
          clipboardAnswer(sent[index], `text ${index}`),
        );

      expect(await textOf(writes[0])).toBe("text 0");
      expect(await textOf(writes[1])).toBe("text 1");
    },
  );

  it("ignores an answer naming a copy it never sent", async () => {
    const writes = copyWrites();
    const mounted = mountPhone();
    mounted.controller.chooseTouchMenuAction("copy");
    const [copy] = framesOf(mounted, "touchMenuAction");

    mounted.controller.noteTouchGestureFrame(
      clipboardAnswer({ ...copy, seq: copy.seq + 100 }, "wrong"),
    );
    mounted.controller.noteTouchGestureFrame(clipboardAnswer(copy, "right"));

    expect(await textOf(writes[0])).toBe("right");
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([]);
  });

  it.each([true, false])(
    "abandons a waiting copy and tells the person once when the stream is lost (redials: %s)",
    async (redials) => {
      const writes = copyWrites();
      const error = vi.spyOn(toast, "error");
      const mounted = mountPhone();
      mounted.controller.chooseTouchMenuAction("copy");

      mounted.controller.noteStreamLost(redials);

      await expect(writes[0].getType("text/plain")).rejects.toThrow();
      expect(timesTold(mounted.fieldConflicts)).toBe(1);
      expect(error).not.toHaveBeenCalled();
    },
  );
});

describe("a host without 2.8", () => {
  it("sends no touch frame and touches no clipboard", () => {
    const mounted = mountPhone();
    const clipboard = {
      writeText: vi.fn(() => Promise.resolve()),
      readText: vi.fn(() => Promise.resolve("pasted")),
    };
    stubClipboard(clipboard);
    mounted.setTouchGestures(false);
    mounted.controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    mounted.controller.chooseTouchMenuAction("copy");
    mounted.controller.chooseTouchMenuAction("paste");
    mounted.controller.chooseTouchMenuAction("selectAll");
    mounted.controller.beginTouchSelectionHandle("start", 7, {
      clientX: 101,
      clientY: 210,
    });
    mounted.controller.moveTouchSelectionHandle(7, {
      clientX: 120,
      clientY: 220,
    });
    mounted.controller.endTouchSelectionHandle(7);
    vi.advanceTimersToNextFrame();

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    expect(framesOf(mounted, "touchSelectionHandle")).toEqual([]);
    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(clipboard.readText).not.toHaveBeenCalled();
  });
});

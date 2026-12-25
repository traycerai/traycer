import { cleanup, fireEvent } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  BrowserScreencastClientFrame,
  BrowserScreencastServerFrame,
} from "@traycer/protocol/host/browser/contracts";
import { BROWSER_CLIPBOARD_TEXT_MAX_LENGTH } from "@traycer/protocol/host/browser/contracts";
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
  loseStream,
  mirroredPhone,
  reopenStream,
  physical,
  tap,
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
    menu: {
      target: "link",
      href: "https://example.com/a",
      linkText: "Example",
      src: null,
      rect: RECT,
    },
  };
}

function editableMenuFrame(view: TouchView): ServerFrame<"touchContextMenu"> {
  return {
    ...menuFrame(view),
    menu: {
      target: "editable",
      href: null,
      linkText: null,
      src: null,
      rect: RECT,
    },
  };
}

/** The host closing the menu it showed. */
function closeMenuFrame(view: TouchView): ServerFrame<"touchContextMenu"> {
  return {
    kind: "touchContextMenu",
    hasBinaryPayload: false,
    ...view,
    menu: null,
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
  const mounted = mountUnarmedPhone();
  armViaGesture(mounted, 1);
  return mounted;
}

/** A phone's tab the host has not armed yet. */
function mountUnarmedPhone(): MountedController {
  coarsePointer();
  const mounted = mountController({
    readHostIsMac: () => false,
    readNativeTouch: () => true,
  });
  mounted.controller.notePresentedFrame(presentedAt(7));
  mounted.controller.noteViewportEpoch(VIEW.viewportEpoch);
  return mounted;
}

/** A finger down on the overlay, as a phone's native touch sends it. */
function fingerDown(
  mounted: MountedController,
  pointerId: number,
  point: { readonly clientX: number; readonly clientY: number },
): void {
  const event = new PointerEvent("pointerdown", {
    bubbles: true,
    cancelable: true,
    pointerId,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    buttons: 1,
    ...point,
  });
  Object.defineProperty(event, "timeStamp", { value: 100 });
  fireEvent(mounted.overlay, event);
}

function fingerUp(
  mounted: MountedController,
  pointerId: number,
  point: { readonly clientX: number; readonly clientY: number },
): void {
  const event = new PointerEvent("pointerup", {
    bubbles: true,
    cancelable: true,
    pointerId,
    pointerType: "touch",
    isPrimary: true,
    button: 0,
    buttons: 0,
    ...point,
  });
  Object.defineProperty(event, "timeStamp", { value: 500 });
  fireEvent(mounted.overlay, event);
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

/** The phases of the handle frames sent, in order. */
function handlePhases(mounted: MountedController): string[] {
  return framesOf(mounted, "touchSelectionHandle").map((frame) => frame.phase);
}

/** A finger of the handle's lifting anywhere on the window. */
function liftOnWindow(
  ending: "pointerup" | "pointercancel",
  pointerId: number,
  clientX: number,
): void {
  fireEvent(
    window,
    new PointerEvent(ending, {
      pointerId,
      clientX,
      clientY: 500,
      bubbles: true,
    }),
  );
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
      heldText: false,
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
      heldText: false,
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
      heldText: false,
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
      heldText: false,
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
      heldText: false,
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

  it("keeps holding back across a reconnect that keeps the field until the sent clear is answered", () => {
    const mounted = mirroredPhoneHoldingAnArrow();
    const { controller } = mounted;
    controller.noteViewportEpoch(VIEW.viewportEpoch);
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();
    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);

    loseStream(mounted);
    const resume = reopenStream(mounted);
    if (resume === null) throw new Error("the reconnect asked for no arm");
    controller.noteArmed(resume.armEpoch);
    controller.noteViewportEpoch(VIEW.viewportEpoch);
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toBeNull();

    controller.noteTextFieldReady(true);
    controller.noteTextField(
      field({
        text: "ab",
        selectionStart: 2,
        selectionEnd: 2,
        sampleSeq: 9,
        appliedSeq: 0,
      }),
    );
    expect(framesOf(mounted, "touchMenuAction")).toMatchObject([
      { action: "clearSelection", armEpoch: resume.armEpoch },
    ]);
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toBeNull();

    controller.noteTouchGestureFrame(selectionFrame(VIEW, null));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toEqual(SELECTION);
  });
});

describe("the host closing the menu", () => {
  it("closes it at the shown view with no frame, and drops one for another viewport epoch", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(menuFrame(VIEW));
    const frames = mounted.sent.length;

    controller.noteTouchGestureFrame(
      closeMenuFrame({ ...VIEW, viewportEpoch: VIEW.viewportEpoch + 1 }),
    );
    expect(lastState(mounted).menu).not.toBeNull();

    controller.noteTouchGestureFrame(closeMenuFrame(VIEW));
    expect(lastState(mounted).menu).toBeNull();
    expect(mounted.sent).toHaveLength(frames);
  });

  it("does not end a pending clear", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    controller.dismissTouchSelection();

    controller.noteTouchGestureFrame(closeMenuFrame(VIEW));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    expect(lastState(mounted).selection).toBeNull();

    controller.noteTouchGestureFrame(selectionFrame(VIEW, null));
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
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

  it("is forgotten when access narrows before the clear frame can leave", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    fireEvent.pointerMove(mounted.overlay, {
      pointerId: 1,
      pointerType: "mouse",
      clientX: 120,
      clientY: 160,
    });
    const originalPush = mounted.sent.push.bind(mounted.sent);
    mounted.sent.push = (...frames) => {
      const length = originalPush(...frames);
      if (
        frames.some(
          (frame) => frame.kind === "pointer" && frame.type === "move",
        )
      )
        controller.setInputAccess("navigation");
      return length;
    };

    controller.dismissTouchSelection();
    mounted.sent.push = originalPush;
    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);

    controller.setInputAccess("all");
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    expect(lastState(mounted).selection).toEqual(SELECTION);
  });
});

describe("a selection handle held", () => {
  function holdingStart(): MountedController {
    const mounted = mountPhone();
    mounted.controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));
    mounted.controller.beginTouchSelectionHandle("start", 7, {
      clientX: 101,
      clientY: 210,
    });
    return mounted;
  }

  it("keeps a second finger on the overlay from reaching the page until the handle is let go", () => {
    const mounted = holdingStart();
    const frames = mounted.sent.length;

    secondFingerDown(mounted, 31);
    expect(mounted.sent).toHaveLength(frames);
    expect(lastState(mounted).selection).toEqual(SELECTION);

    mounted.controller.endTouchSelectionHandle(7);
    fingerDown(mounted, 32, { clientX: 200, clientY: 300 });
    expect(framesOf(mounted, "pointer").map((frame) => frame.type)).toContain(
      "touchStart",
    );
  });

  it.each(["pointerup", "pointercancel"] as const)(
    "ends with the last move, not the %s's point, and lets the overlay take touches",
    (ending) => {
      const mounted = holdingStart();
      mounted.controller.moveTouchSelectionHandle(7, {
        clientX: 120,
        clientY: 220,
      });
      expect(handlePhases(mounted)).toEqual(["start"]);

      liftOnWindow(ending, 7, 700);

      const handles = framesOf(mounted, "touchSelectionHandle");
      expect(handlePhases(mounted)).toEqual(["start", "move", "end"]);
      for (const frame of handles.slice(1)) {
        expect(frame.normalizedX).toBeCloseTo(120 / 800, 10);
        expect(frame.normalizedY).toBeCloseTo(220 / 600, 10);
      }
      fingerDown(mounted, 32, { clientX: 200, clientY: 300 });
      expect(framesOf(mounted, "pointer").map((frame) => frame.type)).toContain(
        "touchStart",
      );
    },
  );

  it.each(["pointerup", "pointercancel"] as const)(
    "keeps the hold, the gate and the handle's moves when another finger ends with %s",
    (ending) => {
      const mounted = holdingStart();

      liftOnWindow(ending, 8, 0);
      const frames = mounted.sent.length;
      secondFingerDown(mounted, 31);
      expect(mounted.sent).toHaveLength(frames);

      mounted.controller.moveTouchSelectionHandle(7, {
        clientX: 120,
        clientY: 220,
      });
      vi.advanceTimersToNextFrame();
      expect(handlePhases(mounted)).toEqual(["start", "move"]);
    },
  );

  it("ignores a move or an end from another finger", () => {
    const mounted = holdingStart();

    mounted.controller.moveTouchSelectionHandle(8, {
      clientX: 120,
      clientY: 220,
    });
    vi.advanceTimersToNextFrame();
    mounted.controller.endTouchSelectionHandle(8);
    expect(handlePhases(mounted)).toEqual(["start"]);

    const frames = mounted.sent.length;
    secondFingerDown(mounted, 31);
    expect(mounted.sent).toHaveLength(frames);
  });

  it("ignores a second begin while a handle is held", () => {
    const mounted = holdingStart();

    mounted.controller.beginTouchSelectionHandle("end", 8, {
      clientX: 301,
      clientY: 210,
    });
    mounted.controller.moveTouchSelectionHandle(7, {
      clientX: 120,
      clientY: 220,
    });
    vi.advanceTimersToNextFrame();

    expect(framesOf(mounted, "touchSelectionHandle")).toMatchObject([
      { which: "start", phase: "start" },
      { which: "start", phase: "move" },
    ]);
  });

  it.each(["pointerup", "pointercancel"] as const)(
    "sends one end when the hold is ended and then its finger's %s arrives",
    (ending) => {
      const mounted = holdingStart();

      mounted.controller.endTouchSelectionHandle(7);
      liftOnWindow(ending, 7, 700);
      vi.advanceTimersToNextFrame();

      expect(handlePhases(mounted)).toEqual(["start", "end"]);
    },
  );

  it.each([
    {
      how: "the selection is dismissed",
      drop: (mounted: MountedController) =>
        mounted.controller.dismissTouchSelection(),
    },
    {
      how: "the page clears its selection",
      drop: (mounted: MountedController) =>
        mounted.controller.noteTouchGestureFrame(selectionFrame(VIEW, null)),
    },
    {
      how: "the viewport epoch changes",
      drop: (mounted: MountedController) =>
        mounted.controller.noteViewportEpoch(VIEW.viewportEpoch + 1),
    },
  ])("sends no end when $how", ({ drop }) => {
    const mounted = holdingStart();
    mounted.controller.moveTouchSelectionHandle(7, {
      clientX: 120,
      clientY: 220,
    });

    drop(mounted);
    liftOnWindow("pointerup", 7, 700);
    vi.advanceTimersToNextFrame();

    expect(handlePhases(mounted)).toEqual(["start"]);
  });

  it("refuses a handle press while access is narrowed and leaves the next press free", () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    controller.setInputAccess("navigation");
    controller.beginTouchSelectionHandle("start", 7, {
      clientX: 101,
      clientY: 210,
    });

    controller.setInputAccess("all");
    controller.moveTouchSelectionHandle(7, { clientX: 120, clientY: 220 });
    vi.advanceTimersToNextFrame();
    controller.endTouchSelectionHandle(7);

    expect(framesOf(mounted, "touchSelectionHandle")).toEqual([]);

    controller.beginTouchSelectionHandle("start", 8, {
      clientX: 101,
      clientY: 210,
    });
    controller.endTouchSelectionHandle(8);
    expect(handlePhases(mounted)).toEqual(["start", "end"]);

    fingerDown(mounted, 32, { clientX: 200, clientY: 300 });
    expect(framesOf(mounted, "pointer").map((frame) => frame.type)).toContain(
      "touchStart",
    );
  });
});

describe("a finger beside others still on the page", () => {
  const START = { clientX: 100, clientY: 100 } as const;

  /** Takes the first finger's gesture from the page, with it still down. */
  function holdInputAwhile(mounted: MountedController): void {
    mounted.controller.setInputEnabled(false);
    mounted.controller.setInputEnabled(true);
    armViaGesture(mounted, 2);
  }

  const pointerTypes = (mounted: MountedController): string[] =>
    framesOf(mounted, "pointer").map((frame) => frame.type);

  it("starts nothing when it joins a gesture the page has lost", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, START);
    holdInputAwhile(mounted);
    secondFingerDown(mounted, 2);

    expect(pointerTypes(mounted)).toEqual(["touchStart", "touchCancel"]);
  });

  /** A lift the overlay does not hear: the finger is over another element. */
  function liftElsewhere(
    ending: "pointerUp" | "pointerCancel",
    pointerId: number,
  ): void {
    const elsewhere = document.body.appendChild(document.createElement("div"));
    fireEvent[ending](elsewhere, { pointerId, pointerType: "touch" });
    elsewhere.remove();
  }

  it.each(["pointerUp", "pointerCancel"] as const)(
    "begins a gesture once a lost finger has ended with %s elsewhere in the app",
    (ending) => {
      const mounted = mountPhone();
      fingerDown(mounted, 1, START);
      holdInputAwhile(mounted);
      liftElsewhere(ending, 1);
      secondFingerDown(mounted, 2);

      expect(pointerTypes(mounted)).toEqual([
        "touchStart",
        "touchCancel",
        "touchStart",
      ]);
    },
  );

  it("still counts a lost finger when another finger lifts elsewhere", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, START);
    holdInputAwhile(mounted);
    liftElsewhere("pointerUp", 9);
    secondFingerDown(mounted, 2);

    expect(pointerTypes(mounted)).toEqual(["touchStart", "touchCancel"]);
  });

  it("listens on the window for lifts only while a finger is down", () => {
    const mounted = mountPhone();
    // Ids no earlier test leaves down: its controller still listens too.
    const added = vi.spyOn(window, "addEventListener");
    const removed = vi.spyOn(window, "removeEventListener");
    const liftListeners = (calls: typeof added.mock.calls) =>
      calls.filter(
        ([type]) => type === "pointerup" || type === "pointercancel",
      );
    fingerDown(mounted, 91, START);
    secondFingerDown(mounted, 92);

    fingerUp(mounted, 92, START);
    expect(liftListeners(removed.mock.calls)).toEqual([]);

    fingerUp(mounted, 91, START);
    // The second finger's adds repeat the first's, which the window drops.
    expect(liftListeners(removed.mock.calls)).toEqual(
      liftListeners(added.mock.calls).slice(0, 2),
    );
  });

  it("is not noted as a lost press when it joins a lost gesture while the page takes no input", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, START);
    fireEvent.pointerMove(mounted.overlay, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: 100,
      clientY: 160,
    });
    holdInputAwhile(mounted);
    mounted.controller.setOpening(true);
    secondFingerDown(mounted, 2);
    fingerUp(mounted, 2, { clientX: 200, clientY: 300 });
    mounted.controller.setOpening(false);
    fireEvent(
      mounted.imeInput,
      new InputEvent("input", {
        bubbles: true,
        inputType: "insertText",
        data: "typed after",
      }),
    );

    expect(framesOf(mounted, "insertText").map((frame) => frame.text)).toEqual([
      "typed after",
    ]);
  });

  it("starts nothing when the first one landed while input was off", () => {
    const mounted = mountPhone();
    mounted.controller.setInputEnabled(false);
    fingerDown(mounted, 1, START);
    mounted.controller.setInputEnabled(true);
    armViaGesture(mounted, 2);
    secondFingerDown(mounted, 2);

    expect(pointerTypes(mounted)).toEqual([]);

    fingerUp(mounted, 2, START);
    fingerUp(mounted, 1, START);
    fingerDown(mounted, 3, START);
    expect(pointerTypes(mounted)).toEqual(["touchStart"]);
  });

  it("does not hold back a new primary finger after a lift that never arrived", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, START);
    holdInputAwhile(mounted);

    fingerDown(mounted, 2, START);
    fireEvent.pointerMove(mounted.overlay, {
      pointerId: 2,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      buttons: 1,
      clientX: 100,
      clientY: 160,
    });
    fingerUp(mounted, 2, { clientX: 100, clientY: 160 });

    expect(pointerTypes(mounted)).toEqual([
      "touchStart",
      "touchCancel",
      "touchStart",
      "touchMove",
      "touchEnd",
    ]);
  });
});

describe("a finger held on text that then moves", () => {
  const LANDING = { clientX: 25, clientY: 40 } as const;
  const RIGHT = { clientX: 125, clientY: 40 } as const;
  const TEXT_MENU: ServerFrame<"touchContextMenu"> = {
    ...menuFrame(VIEW),
    menu: {
      target: "text",
      href: null,
      linkText: null,
      src: null,
      rect: RECT,
    },
  };
  const IMAGE_MENU: ServerFrame<"touchContextMenu"> = {
    ...menuFrame(VIEW),
    menu: {
      target: "image",
      href: null,
      linkText: null,
      src: "https://example.com/logo.png",
      rect: RECT,
    },
  };

  /** What the host reports while the finger rests. */
  function report(
    mounted: MountedController,
    menu: ServerFrame<"touchContextMenu">,
    selection: ServerFrame<"touchSelection">["selection"],
  ): void {
    mounted.controller.noteTouchGestureFrame(menu);
    mounted.controller.noteTouchGestureFrame(selectionFrame(VIEW, selection));
  }

  function moveFingerAt(
    mounted: MountedController,
    point: { readonly clientX: number; readonly clientY: number },
    afterMs: number,
  ): void {
    const event = new PointerEvent("pointermove", {
      bubbles: true,
      cancelable: true,
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      button: 0,
      buttons: 1,
      ...point,
    });
    Object.defineProperty(event, "timeStamp", { value: 100 + afterMs });
    fireEvent(mounted.overlay, event);
    vi.advanceTimersToNextFrame();
  }

  function moveFinger(
    mounted: MountedController,
    point: { readonly clientX: number; readonly clientY: number },
  ): void {
    moveFingerAt(mounted, point, 400);
  }

  const pointerTypes = (mounted: MountedController): string[] =>
    framesOf(mounted, "pointer").map((frame) => frame.type);

  /** Each handle frame, at its point in the tile's own pixels. */
  const handles = (mounted: MountedController) =>
    framesOf(mounted, "touchSelectionHandle").map((frame) => ({
      which: frame.which,
      phase: frame.phase,
      x: Math.round(frame.normalizedX * 800),
      y: Math.round(frame.normalizedY * 600),
    }));

  it.each([
    { how: "right", landing: LANDING, to: RIGHT },
    { how: "down", landing: LANDING, to: { clientX: 25, clientY: 140 } },
    {
      how: "right, having landed just beside the marked text",
      landing: { clientX: 45, clientY: 40 },
      to: RIGHT,
    },
  ])(
    "drags the selection's end from the landing point when it moves $how",
    ({ landing, to }) => {
      const mounted = mountPhone();
      fingerDown(mounted, 1, landing);
      report(mounted, TEXT_MENU, SELECTION);

      moveFinger(mounted, to);
      moveFinger(mounted, { clientX: 200, clientY: 160 });
      fingerUp(mounted, 1, { clientX: 200, clientY: 160 });

      const start = { x: landing.clientX, y: landing.clientY };
      expect(handles(mounted)).toEqual([
        { which: "end", phase: "start", ...start },
        { which: "end", phase: "move", x: to.clientX, y: to.clientY },
        { which: "end", phase: "move", x: 200, y: 160 },
        { which: "end", phase: "end", x: 200, y: 160 },
      ]);
      expect(pointerTypes(mounted)).toEqual(["touchStart", "touchCancel"]);
    },
  );

  it.each([
    { how: "left", to: { clientX: 0, clientY: 40 } },
    { how: "up", to: { clientX: 25, clientY: 5 } },
    { how: "more left than down", to: { clientX: 0, clientY: 52 } },
  ])("drags the selection's start when it moves $how", ({ to }) => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, LANDING);
    report(mounted, TEXT_MENU, SELECTION);
    moveFinger(mounted, to);

    expect(handles(mounted)[0]).toMatchObject({
      which: "start",
      phase: "start",
    });
  });

  it("drags the start of right-to-left text when it moves right", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, LANDING);
    report(mounted, TEXT_MENU, {
      ...SELECTION,
      start: SELECTION.end,
      end: SELECTION.start,
    });
    moveFinger(mounted, RIGHT);

    expect(handles(mounted)[0]).toMatchObject({
      which: "start",
      phase: "start",
    });
  });

  it.each([
    {
      when: "it landed away from the menu's text, beside an older selection",
      menu: TEXT_MENU,
      selection: SELECTION,
      landing: { clientX: 200, clientY: 300 },
    },
    {
      when: "there is a selection and no menu",
      menu: closeMenuFrame(VIEW),
      selection: SELECTION,
      landing: LANDING,
    },
    {
      when: "a text menu came with nothing selected",
      menu: TEXT_MENU,
      selection: null,
      landing: LANDING,
    },
    {
      when: "the selection is editable",
      menu: TEXT_MENU,
      selection: { ...SELECTION, editable: true },
      landing: LANDING,
    },
    {
      when: "a link's menu is up",
      menu: menuFrame(VIEW),
      selection: SELECTION,
      landing: LANDING,
    },
    {
      when: "a picture's menu is up",
      menu: IMAGE_MENU,
      selection: SELECTION,
      landing: LANDING,
    },
  ])("scrolls as before when $when", ({ menu, selection, landing }) => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, landing);
    report(mounted, menu, selection);
    moveFinger(mounted, {
      clientX: landing.clientX + 100,
      clientY: landing.clientY,
    });

    expect(handles(mounted)).toEqual([]);
    expect(pointerTypes(mounted)).toEqual(["touchStart", "touchMove"]);
  });

  const FIELD_SELECTION = { ...SELECTION, editable: true } as const;

  /** The page's own report of whether one of its fields has focus. */
  function reportFocus(mounted: MountedController, editable: boolean): void {
    mounted.controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 1,
        documentRevision: VIEW.documentRevision,
        settledTapId: null,
        editable,
      }),
    );
  }

  it("drags the selection's end in a field that its long press focused", () => {
    const mounted = mountPhone();
    mounted.controller.noteTextFocusReady(true);
    reportFocus(mounted, false);
    fingerDown(mounted, 1, LANDING);
    reportFocus(mounted, true);
    report(mounted, editableMenuFrame(VIEW), FIELD_SELECTION);
    moveFinger(mounted, RIGHT);

    expect(handles(mounted)).toEqual([
      { which: "end", phase: "start", x: 25, y: 40 },
      { which: "end", phase: "move", x: 125, y: 40 },
    ]);
    expect(pointerTypes(mounted)).toEqual(["touchStart", "touchCancel"]);
  });

  it.each([
    {
      when: "a field had focus as the finger landed",
      focus: true,
      menu: editableMenuFrame(VIEW),
      selection: FIELD_SELECTION,
    },
    {
      when: "the page has not said whether a field has focus",
      focus: null,
      menu: editableMenuFrame(VIEW),
      selection: FIELD_SELECTION,
    },
    {
      when: "a field's menu is up and the selection is not in a field",
      focus: false,
      menu: editableMenuFrame(VIEW),
      selection: SELECTION,
    },
    {
      when: "a text's menu is up and the selection is in a field",
      focus: false,
      menu: TEXT_MENU,
      selection: FIELD_SELECTION,
    },
  ])("scrolls as before when $when", ({ focus, menu, selection }) => {
    const mounted = mountPhone();
    mounted.controller.noteTextFocusReady(true);
    if (focus !== null) reportFocus(mounted, focus);
    fingerDown(mounted, 1, LANDING);
    report(mounted, menu, selection);
    moveFinger(mounted, RIGHT);

    expect(handles(mounted)).toEqual([]);
    expect(pointerTypes(mounted)).toEqual(["touchStart", "touchMove"]);
  });

  it("leaves both fingers on the page when a second one is down", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, LANDING);
    secondFingerDown(mounted, 2);
    report(mounted, TEXT_MENU, SELECTION);
    moveFinger(mounted, RIGHT);
    fingerUp(mounted, 1, RIGHT);

    expect(handles(mounted)).toEqual([]);
    expect(pointerTypes(mounted)).not.toContain("touchCancel");
    expect(pointerTypes(mounted)).toContain("touchMove");
  });

  it("goes on scrolling when the menu comes after it began to scroll", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, LANDING);
    moveFinger(mounted, RIGHT);
    report(mounted, TEXT_MENU, SELECTION);
    moveFinger(mounted, { clientX: 160, clientY: 40 });

    expect(handles(mounted)).toEqual([]);
    expect(pointerTypes(mounted)).toEqual([
      "touchStart",
      "touchMove",
      "touchMove",
    ]);
  });

  it("stays on the page while no handle can begin", () => {
    const mounted = mountUnarmedPhone();
    fingerDown(mounted, 1, LANDING);
    report(mounted, TEXT_MENU, SELECTION);
    moveFinger(mounted, RIGHT);

    expect(handles(mounted)).toEqual([]);
    expect(pointerTypes(mounted)).not.toContain("touchCancel");
  });

  it("is captured by the overlay again after the page's touch is cancelled", () => {
    const mounted = mountPhone();
    const taken = vi.fn<HTMLElement["setPointerCapture"]>();
    const released = vi.fn<HTMLElement["releasePointerCapture"]>();
    mounted.overlay.setPointerCapture = taken;
    mounted.overlay.releasePointerCapture = released;
    fingerDown(mounted, 1, LANDING);
    report(mounted, TEXT_MENU, SELECTION);
    moveFinger(mounted, RIGHT);

    expect(released).toHaveBeenCalledWith(1);
    expect(taken).toHaveBeenLastCalledWith(1);
    expect(Math.max(...taken.mock.invocationCallOrder)).toBeGreaterThan(
      Math.max(...released.mock.invocationCallOrder),
    );
  });

  it.each([
    { where: "on", x: 40 },
    { where: "just beside", x: 60 },
  ])(
    "compares a landing $where the marked text in the page's pixels on a page wider than the tile",
    ({ x }) => {
      const mounted = mountPhone();
      mounted.controller.setFrameSize({ width: 1600, height: 1200 });
      fingerDown(mounted, 1, LANDING);
      report(
        mounted,
        {
          ...TEXT_MENU,
          menu: {
            target: "text",
            href: null,
            linkText: null,
            src: null,
            rect: { x, y: 70, width: 30, height: 30 },
          },
        },
        SELECTION,
      );
      moveFinger(mounted, RIGHT);

      expect(handles(mounted)[0]).toMatchObject({
        which: "end",
        phase: "start",
      });
    },
  );

  it("says it holds text from the first handle move to the lift", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, LANDING);
    report(mounted, TEXT_MENU, SELECTION);
    expect(lastState(mounted).heldText).toBe(false);

    moveFinger(mounted, RIGHT);
    expect(lastState(mounted).heldText).toBe(true);
    moveFinger(mounted, { clientX: 200, clientY: 40 });
    expect(lastState(mounted).heldText).toBe(true);

    fingerUp(mounted, 1, { clientX: 200, clientY: 40 });
    expect(lastState(mounted).heldText).toBe(false);
  });

  it("scrolls without a handle when an older menu arrives and the finger swipes after 100 ms", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, LANDING);
    report(mounted, TEXT_MENU, SELECTION);
    moveFingerAt(mounted, RIGHT, 100);

    expect(handles(mounted)).toEqual([]);
    expect(pointerTypes(mounted)).toEqual(["touchStart", "touchMove"]);
  });

  it.each([
    {
      writing: "left-to-right broken over two rows",
      start: { x: 70, y: 20, width: 2, height: 20 },
      end: { x: 40, y: 40, width: 2, height: 20 },
      which: "end",
    },
    {
      writing: "right-to-left broken over two rows from the box's right edge",
      start: { x: 110, y: 20, width: 2, height: 20 },
      end: { x: 60, y: 40, width: 2, height: 20 },
      which: "start",
    },
    {
      writing: "right-to-left on one row inside a wider box",
      start: { x: 80, y: 20, width: 2, height: 20 },
      end: { x: 30, y: 20, width: 2, height: 20 },
      which: "start",
    },
  ])("drags $which when moving right on $writing", ({ start, end, which }) => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, LANDING);
    report(
      mounted,
      {
        ...TEXT_MENU,
        menu: {
          target: "text",
          href: null,
          linkText: null,
          src: null,
          rect: { x: 10, y: 20, width: 100, height: 40 },
        },
      },
      { start, end, editable: false },
    );
    moveFinger(mounted, RIGHT);

    expect(handles(mounted)[0]).toMatchObject({ which, phase: "start" });
  });

  it.each([
    {
      before: "no move came before the lift",
      nudge: null,
      expectedPointers: ["touchStart", "touchCancel"],
    },
    {
      before: "only a 2 px move came before the lift",
      nudge: { clientX: 27, clientY: 40 },
      expectedPointers: ["touchStart", "touchMove", "touchCancel"],
    },
  ])(
    "drags and releases the handle on the lift alone when $before",
    ({ nudge, expectedPointers }) => {
      const mounted = mountPhone();
      fingerDown(mounted, 1, LANDING);
      report(mounted, TEXT_MENU, SELECTION);
      if (nudge !== null) moveFinger(mounted, nudge);

      fingerUp(mounted, 1, RIGHT);

      expect(handles(mounted)).toEqual([
        {
          which: "end",
          phase: "start",
          x: LANDING.clientX,
          y: LANDING.clientY,
        },
        { which: "end", phase: "move", x: RIGHT.clientX, y: RIGHT.clientY },
        { which: "end", phase: "end", x: RIGHT.clientX, y: RIGHT.clientY },
      ]);
      expect(pointerTypes(mounted)).toEqual(expectedPointers);
      expect(lastState(mounted).heldText).toBe(false);
    },
  );

  it("keeps a lift without movement on held text as a lift", () => {
    const mounted = mountPhone();
    fingerDown(mounted, 1, LANDING);
    report(mounted, TEXT_MENU, SELECTION);

    fingerUp(mounted, 1, LANDING);

    expect(handles(mounted)).toEqual([]);
    expect(pointerTypes(mounted)).toEqual(["touchStart", "touchEnd"]);
    expect(lastState(mounted).heldText).toBe(false);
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
  it("sends start, one move per frame and an end, each at the finger's share of the frame", () => {
    const mounted = mountPhone();
    const { controller, image } = mounted;
    // A surface half the frame's size: client points are half viewport points.
    image.getBoundingClientRect = () => new DOMRect(0, 0, 400, 300);
    controller.noteTouchGestureFrame(selectionFrame(VIEW, SELECTION));

    controller.beginTouchSelectionHandle("start", 7, {
      clientX: 53.5,
      clientY: 109,
    });
    controller.moveTouchSelectionHandle(7, { clientX: 60, clientY: 120 });
    controller.moveTouchSelectionHandle(7, { clientX: 70, clientY: 130 });
    expect(handlePhases(mounted)).toEqual(["start"]);

    vi.advanceTimersToNextFrame();
    controller.moveTouchSelectionHandle(7, { clientX: 80, clientY: 140 });
    liftOnWindow("pointerup", 7, 390);

    const handles = framesOf(mounted, "touchSelectionHandle");
    expect(handlePhases(mounted)).toEqual(["start", "move", "move", "end"]);
    for (const frame of handles) {
      expect(frame).toMatchObject({
        which: "start",
        armEpoch: 1,
        castSequence: 7,
        viewportEpoch: null,
      });
    }
    const shares = handles.map((frame) => [
      frame.normalizedX,
      frame.normalizedY,
    ]);
    const expected = [
      [53.5 / 400, 109 / 300],
      [70 / 400, 130 / 300],
      [80 / 400, 140 / 300],
      [80 / 400, 140 / 300],
    ];
    shares.forEach(([x, y], index) => {
      expect(x).toBeCloseTo(expected[index][0], 10);
      expect(y).toBeCloseTo(expected[index][1], 10);
    });
    for (let index = 1; index < handles.length; index += 1)
      expect(handles[index].seq).toBeGreaterThan(handles[index - 1].seq);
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
    const clipboardRead = Promise.resolve("pasted");
    stubClipboard({ readText: () => clipboardRead });
    mounted.controller.noteTouchGestureFrame(editableMenuFrame(VIEW));

    mounted.controller.chooseTouchMenuAction("paste");
    expect(lastState(mounted).menu).toBeNull();
    await clipboardRead;
    expect(framesOf(mounted, "touchMenuAction")).toMatchObject([
      { action: "paste", text: "pasted", armEpoch: 1 },
    ]);
  });
});

describe("a delayed touch paste", () => {
  function openEditableTarget(
    mounted: MountedController,
    view: TouchView,
  ): void {
    mounted.controller.noteTouchGestureFrame(editableMenuFrame(view));
    mounted.controller.noteTouchGestureFrame(
      selectionFrame(view, { ...SELECTION, editable: true }),
    );
  }

  function startPaste(
    mounted: MountedController,
  ): PromiseWithResolvers<string> {
    const read = Promise.withResolvers<string>();
    const readText = vi.fn(() => read.promise);
    stubClipboard({ readText });
    mounted.controller.chooseTouchMenuAction("paste");
    expect(readText).toHaveBeenCalledOnce();
    return read;
  }

  it.each([
    {
      change: "another touch opens a fresh editable selection",
      retarget: (mounted: MountedController) => {
        fingerDown(mounted, 41, { clientX: 220, clientY: 260 });
        openEditableTarget(mounted, VIEW);
      },
    },
    {
      change: "the viewer loses control and arms again",
      retarget: (mounted: MountedController) => {
        mounted.controller.noteArmDisplaced();
        armViaGesture(mounted, 2);
        openEditableTarget(mounted, VIEW);
      },
    },
    {
      change: "a selection arrives from a newer document",
      retarget: (mounted: MountedController) =>
        openEditableTarget(mounted, {
          ...VIEW,
          documentRevision: VIEW.documentRevision + 1,
        }),
    },
    {
      change: "text focus reports a newer document before the selection does",
      retarget: ({ controller }: MountedController) => {
        controller.noteTextFocusReady(true);
        controller.noteTextFocus(
          textFocusFrame({
            armEpoch: 1,
            documentRevision: VIEW.documentRevision + 1,
            settledTapId: null,
            editable: true,
          }),
        );
      },
    },
  ])("does not paste after $change", async ({ retarget }) => {
    const mounted = mountPhone();
    openEditableTarget(mounted, VIEW);
    const read = startPaste(mounted);
    retarget(mounted);

    read.resolve("stale");
    await read.promise;
    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
  });

  it.each([
    { name: "document", change: { documentToken: "document-2" } },
    { name: "field", change: { targetToken: "field-2" } },
  ])(
    "does not paste when the $name changes without a touch",
    async ({ change }) => {
      const mounted = mirroredPhone();
      const read = startPaste(mounted);
      mounted.controller.noteTextField(field({ ...change, sampleSeq: 2 }));

      read.resolve("stale");
      await read.promise;
      expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    },
  );

  it("accepts a fresh paste when the resumed field's document revisions restart", async () => {
    const mounted = mountPhone();
    const { controller } = mounted;
    controller.setVisible(true);
    controller.noteTextFocusReady(true);
    const point = { clientX: 220, clientY: 260 };
    fingerDown(mounted, 41, point);
    fingerUp(mounted, 41, point);
    const tap = framesOf(mounted, "pointer").find(
      (frame) => frame.type === "touchEnd",
    );
    if (tap?.focusTapId === undefined) throw new Error("no focus tap");
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: 1,
        documentRevision: 2,
        settledTapId: tap.focusTapId,
        editable: true,
      }),
    );
    controller.noteTextFieldReady(true);
    const sample = field({ text: "a", selectionStart: 1, selectionEnd: 1 });
    controller.noteTextField(sample);
    openEditableTarget(mounted, { ...VIEW, documentRevision: 2 });
    const oldPaste = startPaste(mounted);

    loseStream(mounted);
    const resume = reopenStream(mounted);
    if (resume === null) throw new Error("the reconnect asked for no arm");
    expect(resume).toMatchObject({
      resumeField: {
        documentToken: sample.documentToken,
        targetToken: sample.targetToken,
      },
    });
    controller.noteArmed(resume.armEpoch);
    controller.noteTextFieldReady(true);
    controller.noteTextField({ ...sample, sampleSeq: 1 });
    controller.noteTextFocus(
      textFocusFrame({
        armEpoch: resume.armEpoch,
        documentRevision: VIEW.documentRevision,
        settledTapId: null,
        editable: true,
      }),
    );
    openEditableTarget(mounted, VIEW);
    const newPaste = startPaste(mounted);

    oldPaste.resolve("stale");
    await oldPaste.promise;
    newPaste.resolve("fresh");
    await newPaste.promise;
    expect(framesOf(mounted, "touchMenuAction")).toMatchObject([
      { action: "paste", text: "fresh", armEpoch: resume.armEpoch },
    ]);
  });

  it.each([
    {
      change: "a same-URL reload starts and ends",
      navigate: (mounted: MountedController) => {
        mounted.controller.noteNavState("https://example.com/a", true);
        mounted.controller.noteNavState("https://example.com/a", false);
      },
    },
    {
      change: "the URL changes without loading",
      navigate: (mounted: MountedController) =>
        mounted.controller.noteNavState("https://example.com/b", false),
    },
    {
      change: "an outbound reload has no host echo yet",
      navigate: (mounted: MountedController) => {
        mounted.controller.requestNav({ kind: "reload" });
        expect(framesOf(mounted, "reload")).toHaveLength(1);
      },
    },
  ])("drops a tokenless pending paste after $change", async ({ navigate }) => {
    const mounted = mountPhone();
    mounted.controller.noteNavState("https://example.com/a", false);
    mounted.controller.noteTouchGestureFrame(editableMenuFrame(VIEW));
    const read = startPaste(mounted);

    navigate(mounted);
    read.resolve("stale");
    await read.promise;

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
  });

  it("accepts a fresh sample of the same field", async () => {
    const mounted = mirroredPhone();
    const read = startPaste(mounted);
    mounted.controller.noteTextField(field({ text: "edited", sampleSeq: 2 }));

    read.resolve("pasted");
    await read.promise;
    expect(framesOf(mounted, "touchMenuAction")).toMatchObject([
      { action: "paste", text: "pasted" },
    ]);
  });
});

describe("a paste of a long clipboard", () => {
  it.each([
    { name: "over the limit", extra: 1, toasts: 1, sends: 0 },
    { name: "at the limit", extra: 0, toasts: 0, sends: 1 },
  ])(
    "$name tells the person $toasts times and sends $sends frames",
    async ({ extra, toasts, sends }) => {
      const error = vi.spyOn(toast, "error");
      const mounted = mountPhone();
      const text = "x".repeat(BROWSER_CLIPBOARD_TEXT_MAX_LENGTH + extra);
      const clipboardRead = Promise.resolve(text);
      stubClipboard({ readText: () => clipboardRead });

      mounted.controller.chooseTouchMenuAction("paste");
      await clipboardRead;

      expect(error).toHaveBeenCalledTimes(toasts);
      if (toasts === 1)
        expect(error).toHaveBeenCalledWith(
          "Text is too long to insert at once.",
        );
      expect(framesOf(mounted, "touchMenuAction")).toHaveLength(sends);
    },
  );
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
    const error = vi.spyOn(toast, "error");
    const mounted = mirroredPhoneHoldingAnArrow();
    const clipboardRead = Promise.resolve("pasted");
    stubClipboard({ readText: () => clipboardRead });
    mounted.controller.chooseTouchMenuAction("paste");
    await clipboardRead;
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([]);

    mounted.controller.noteArmDisplaced();

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([true]);
    expect(error).not.toHaveBeenCalled();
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
      // The browser's write fails when the item's text does.
      write: async (items) => {
        writes.push(...items);
        await items[0].getType("text/plain");
      },
    });
    return writes;
  }

  async function textOf(item: ClipboardItem): Promise<string> {
    return (await item.getType("text/plain")).text();
  }

  it.each(["copy", "cut"] as const)(
    "tells the person a %s failed, once, when the host answers null, and tells no lost typing",
    async (action) => {
      const writes = copyWrites();
      let toasted: () => void = () => undefined;
      const told = new Promise<void>((resolve) => {
        toasted = resolve;
      });
      const error = vi.spyOn(toast, "error").mockImplementation(() => {
        toasted();
        return "toast";
      });
      const mounted = mountPhone();
      mounted.controller.chooseTouchMenuAction(action);
      const [sent] = framesOf(mounted, "touchMenuAction");

      mounted.controller.noteTouchGestureFrame(clipboardAnswer(sent, null));
      await told;

      await expect(writes[0].getType("text/plain")).rejects.toThrow();
      expect(error).toHaveBeenCalledExactlyOnceWith("Could not copy text");
      expect(mounted.fieldConflicts.filter(Boolean)).toEqual([]);
    },
  );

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

  it("sends a copy still queued behind typing once after a reconnect that keeps the field, and lands its answer", async () => {
    const writes = copyWrites();
    const error = vi.spyOn(toast, "error");
    const mounted = mirroredPhoneHoldingAnArrow();
    mounted.controller.chooseTouchMenuAction("copy");
    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);

    loseStream(mounted);
    const resume = reopenStream(mounted);
    if (resume === null) throw new Error("the reconnect asked for no arm");
    mounted.controller.noteArmed(resume.armEpoch);
    mounted.controller.noteTextFieldReady(true);
    mounted.controller.noteTextField(
      field({
        text: "ab",
        selectionStart: 2,
        selectionEnd: 2,
        sampleSeq: 9,
        appliedSeq: 0,
      }),
    );

    const sent = framesOf(mounted, "touchMenuAction");
    expect(sent).toMatchObject([{ action: "copy", armEpoch: resume.armEpoch }]);
    mounted.controller.noteTouchGestureFrame(clipboardAnswer(sent[0], "kept"));
    expect(await textOf(writes[0])).toBe("kept");
    expect(error).not.toHaveBeenCalled();
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([]);
  });

  it("fails a queued copy, once and unsent, when a reconnect lands on a host without touch gestures", async () => {
    const writes = copyWrites();
    let toasted: () => void = () => undefined;
    const told = new Promise<void>((resolve) => {
      toasted = resolve;
    });
    const error = vi.spyOn(toast, "error").mockImplementation(() => {
      toasted();
      return "toast";
    });
    const mounted = mirroredPhoneHoldingAnArrow();
    mounted.controller.chooseTouchMenuAction("copy");

    loseStream(mounted);
    mounted.setTouchGestures(false);
    const resume = reopenStream(mounted);
    if (resume === null) throw new Error("the reconnect asked for no arm");
    mounted.controller.noteArmed(resume.armEpoch);
    mounted.controller.noteTextFieldReady(true);
    mounted.controller.noteTextField(
      field({
        text: "ab",
        selectionStart: 2,
        selectionEnd: 2,
        sampleSeq: 9,
        appliedSeq: 0,
      }),
    );

    expect(framesOf(mounted, "touchMenuAction")).toEqual([]);
    await expect(textOf(writes[0])).rejects.toThrow("Nothing was copied.");
    await told;
    expect(error).toHaveBeenCalledTimes(1);
  });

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
    "tells the person a sent copy failed, once, when the stream is lost (redials: %s), and tells no lost typing",
    async (redials) => {
      const writes = copyWrites();
      let toasted: () => void = () => undefined;
      const told = new Promise<void>((resolve) => {
        toasted = resolve;
      });
      const error = vi.spyOn(toast, "error").mockImplementation(() => {
        toasted();
        return "toast";
      });
      const mounted = mountPhone();
      mounted.controller.chooseTouchMenuAction("copy");

      mounted.controller.noteStreamLost(redials);
      await told;

      await expect(writes[0].getType("text/plain")).rejects.toThrow();
      expect(error).toHaveBeenCalledExactlyOnceWith("Could not copy text");
      expect(mounted.fieldConflicts.filter(Boolean)).toEqual([]);
    },
  );
});

describe("a cut sent before another viewer took the tab", () => {
  /**
   * A cut and then a copy are sent, and the tab is taken. The copy fails there
   * and then; its report is the signal that the takeover has been handled.
   */
  async function takenWhileCutting() {
    vi.stubGlobal("ClipboardItem", FakeClipboardItem);
    const writes: ClipboardItem[] = [];
    stubClipboard({
      write: async (items) => {
        writes.push(...items);
        await items[0].getType("text/plain");
      },
    });
    let toasted: () => void = () => undefined;
    const nextTold = (): Promise<void> =>
      new Promise<void>((resolve) => {
        toasted = resolve;
      });
    const error = vi.spyOn(toast, "error").mockImplementation(() => {
      toasted();
      return "toast";
    });
    const mounted = mountPhone();
    mounted.controller.chooseTouchMenuAction("cut");
    mounted.controller.chooseTouchMenuAction("copy");
    const [cut] = framesOf(mounted, "touchMenuAction");

    const copyFailed = nextTold();
    mounted.controller.noteArmDisplaced();
    await copyFailed;
    await expect(writes[1].getType("text/plain")).rejects.toThrow();
    expect(error).toHaveBeenCalledExactlyOnceWith("Could not copy text");

    const cutText = async (): Promise<string> =>
      (await writes[0].getType("text/plain")).text();
    return { mounted, cut, cutText, error, nextTold };
  }

  it("writes the text the host still answers with, and tells nobody", async () => {
    const { mounted, cut, cutText, error } = await takenWhileCutting();

    mounted.controller.noteTouchGestureFrame(clipboardAnswer(cut, "word"));

    expect(await cutText()).toBe("word");
    expect(error).toHaveBeenCalledTimes(1);
    expect(mounted.fieldConflicts.filter(Boolean)).toEqual([]);
  });

  it("tells the person once when the host answers null", async () => {
    const { mounted, cut, cutText, error, nextTold } =
      await takenWhileCutting();
    const told = nextTold();

    mounted.controller.noteTouchGestureFrame(clipboardAnswer(cut, null));
    mounted.controller.noteTouchGestureFrame(clipboardAnswer(cut, null));
    await told;

    await expect(cutText()).rejects.toThrow();
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("still writes the text, once, after the viewer took the tab back", async () => {
    const { mounted, cut, cutText, error } = await takenWhileCutting();
    armViaGesture(mounted, 2);

    mounted.controller.noteTouchGestureFrame(clipboardAnswer(cut, "word"));

    expect(await cutText()).toBe("word");
    expect(error).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      ending: "the host ends the viewer",
      end: (mounted: MountedController) => {
        mounted.controller.noteViewerEnded();
      },
    },
    {
      ending: "a new stream opens over the open one",
      end: (mounted: MountedController) => {
        mounted.controller.noteStreamOpened(false);
      },
    },
    {
      ending: "the stream is lost and redials",
      end: (mounted: MountedController) => {
        mounted.controller.noteStreamLost(true);
      },
    },
    {
      ending: "the stream is lost for good",
      end: (mounted: MountedController) => {
        mounted.controller.noteStreamLost(false);
      },
    },
  ])(
    "stops waiting and tells the person once when $ending",
    async ({ end }) => {
      const { mounted, cutText, error, nextTold } = await takenWhileCutting();
      const told = nextTold();

      end(mounted);
      await told;

      await expect(cutText()).rejects.toThrow();
      expect(error).toHaveBeenCalledTimes(2);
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

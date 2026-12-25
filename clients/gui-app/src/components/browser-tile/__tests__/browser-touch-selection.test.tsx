import "../../../../__tests__/test-browser-apis";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import type { IHapticsHost } from "@traycer-clients/shared/platform/runner-host";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { floatPlacement } from "@/components/browser-tile/browser-touch-placement";
import { BrowserTouchLayer } from "@/components/browser-tile/browser-touch-selection";
import {
  touchUiPlatform,
  type TouchUiPlatform,
} from "@/components/browser-tile/browser-touch-labels";
import {
  boxAround,
  fingerLiftsOn,
  secondFinger,
  secondFingerStartOn,
  touchCancelOn,
  touchEndOn,
  touchStartOn,
} from "@/components/browser-tile/__tests__/touch-press";
import {
  NO_TOUCH_GESTURES,
  type ScreencastClientPoint,
  type ScreencastSelectionHandle,
  type ScreencastTouchDrag,
  type ScreencastTouchGestures,
  type ScreencastTouchMenu,
  type ScreencastTouchMenuAction,
  type ScreencastTouchSelection,
} from "@/lib/browser-view/sessions/screencast-controller";
import type { ScreencastFrameSize } from "@/lib/browser-view/sessions/screencast-input-encoding";
import type { FrameRegion } from "@/lib/browser-view/tiles/frame-region-crop";
import { setMobileAppPlatform } from "@/lib/mobile-app";
import { RunnerHostProvider } from "@/providers/runner-host-provider";
import { createFakeRunnerHost } from "../../../../__tests__/create-fake-runner-host";

const FRAME: ScreencastFrameSize = { width: 400, height: 800 };

const SELECTION: ScreencastTouchSelection = {
  start: { x: 40, y: 200, width: 2, height: 20 },
  end: { x: 120, y: 240, width: 4, height: 24 },
  editable: false,
};

const HREF = "https://example.com/docs";
const SRC = "https://example.com/cat.png";

const LINK_MENU: ScreencastTouchMenu = {
  target: "link",
  href: HREF,
  linkText: "Docs",
  src: null,
  rect: { x: 100, y: 300, width: 80, height: 20 },
};

const IMAGE_MENU: ScreencastTouchMenu = {
  target: "image",
  href: null,
  linkText: null,
  src: SRC,
  rect: { x: 100, y: 300, width: 160, height: 120 },
};

const FIELD_MENU: ScreencastTouchMenu = {
  target: "editable",
  href: null,
  linkText: null,
  src: null,
  rect: { x: 200, y: 400, width: 100, height: 40 },
};

const TEXT_MENU: ScreencastTouchMenu = {
  target: "text",
  href: null,
  linkText: null,
  src: null,
  rect: { x: 60, y: 500, width: 120, height: 20 },
};

const LINK_DRAG: ScreencastTouchDrag = {
  target: "link",
  label: "Docs",
  src: null,
  x: 100,
  y: 200,
};

interface LayerCalls {
  readonly onBeginHandle: (
    which: ScreencastSelectionHandle,
    pointerId: number,
    point: ScreencastClientPoint,
  ) => void;
  readonly onMoveHandle: (
    pointerId: number,
    point: ScreencastClientPoint,
  ) => void;
  readonly onEndHandle: (pointerId: number) => void;
  readonly onAction: (action: ScreencastTouchMenuAction) => void;
  readonly onDismissMenu: () => void;
  readonly onDismissSelection: () => void;
  readonly cropShownFrame: (region: FrameRegion) => string | null;
}

function recordedCalls() {
  return {
    onBeginHandle: vi.fn<LayerCalls["onBeginHandle"]>(),
    onMoveHandle: vi.fn<LayerCalls["onMoveHandle"]>(),
    onEndHandle: vi.fn<LayerCalls["onEndHandle"]>(),
    onAction: vi.fn<LayerCalls["onAction"]>(),
    onDismissMenu: vi.fn<LayerCalls["onDismissMenu"]>(),
    onDismissSelection: vi.fn<LayerCalls["onDismissSelection"]>(),
    cropShownFrame: vi.fn<LayerCalls["cropShownFrame"]>(() => null),
  };
}

/** What the tile hands the layer besides the touch state and the calls. */
interface LayerSetup {
  readonly platform: TouchUiPlatform;
  readonly frameSize: ScreencastFrameSize | null;
  readonly interactive: boolean;
  readonly fieldCaret: FrameRegion | null;
}

function setupFor(platform: TouchUiPlatform): LayerSetup {
  return { platform, frameSize: FRAME, interactive: true, fieldCaret: null };
}

function layer(
  gestures: ScreencastTouchGestures,
  setup: LayerSetup,
  calls: LayerCalls,
): ReactElement {
  return <BrowserTouchLayer gestures={gestures} {...setup} {...calls} />;
}

function mountWith(gestures: ScreencastTouchGestures, setup: LayerSetup) {
  const calls = recordedCalls();
  const view = render(layer(gestures, setup, calls));
  const rerender = (next: ScreencastTouchGestures): void => {
    view.rerender(layer(next, setup, calls));
  };
  const rerenderWith = (
    next: ScreencastTouchGestures,
    nextSetup: LayerSetup,
  ): void => {
    view.rerender(layer(next, nextSetup, calls));
  };
  return { calls, rerender, rerenderWith, container: view.container };
}

function mount(gestures: ScreencastTouchGestures, platform: TouchUiPlatform) {
  return mountWith(gestures, setupFor(platform));
}

/** The touch state of long press number `gesture`. */
function pressed(
  gesture: number,
  state: Pick<ScreencastTouchGestures, "menu" | "selection" | "drag">,
): ScreencastTouchGestures {
  return { ...state, gesture, heldText: false };
}

function selected(
  selection: ScreencastTouchSelection,
): ScreencastTouchGestures {
  return pressed(1, { menu: null, selection, drag: null });
}

function restamped(
  selection: ScreencastTouchSelection,
): ScreencastTouchSelection {
  return {
    ...selection,
    start: { ...selection.start },
    end: { ...selection.end },
  };
}

function menuOpen(menu: ScreencastTouchMenu): ScreencastTouchGestures {
  return pressed(1, { menu, selection: null, drag: null });
}

function dragging(drag: ScreencastTouchDrag): ScreencastTouchGestures {
  return pressed(1, { menu: null, selection: null, drag });
}

function percent(value: number, of: number): string {
  return `${String((100 * value) / of)}%`;
}

function handle(container: HTMLElement, which: "start" | "end"): HTMLElement {
  const found = container.querySelector(`[data-selection-handle="${which}"]`);
  if (!(found instanceof HTMLElement)) {
    throw new Error(`expected the ${which} handle`);
  }
  return found;
}

function barLabels(): readonly string[] {
  return within(screen.getByRole("toolbar", { name: "Text selection" }))
    .getAllByRole("button")
    .map((button) => button.textContent);
}

function menuLabels(): readonly string[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((item) => item.textContent);
}

function barAnchor(): HTMLElement {
  const found = document.querySelector("[data-touch-bar-anchor]");
  if (!(found instanceof HTMLElement))
    throw new Error("expected the bar's anchor");
  return found;
}

afterEach(() => {
  cleanup();
});

describe("BrowserTouchLayer handles", () => {
  it("hangs Android's start handle from the start caret's foot and the end handle from the end caret's far foot", () => {
    const { container } = mount(selected(SELECTION), "android");
    const { start, end } = SELECTION;

    expect(handle(container, "start").style.left).toBe(
      percent(start.x, FRAME.width),
    );
    expect(handle(container, "start").style.top).toBe(
      percent(start.y + start.height, FRAME.height),
    );
    expect(handle(container, "end").style.left).toBe(
      percent(end.x + end.width, FRAME.width),
    );
    expect(handle(container, "end").style.top).toBe(
      percent(end.y + end.height, FRAME.height),
    );
  });

  it("lays iOS's handles along each caret, centred on it and as tall as it", () => {
    const { container } = mount(selected(SELECTION), "ios");

    for (const which of ["start", "end"] as const) {
      const rect = SELECTION[which];
      const drawn = handle(container, which);
      expect(drawn.style.left).toBe(
        percent(rect.x + rect.width / 2, FRAME.width),
      );
      expect(drawn.style.top).toBe(percent(rect.y, FRAME.height));
      expect(drawn.style.height).toBe(percent(rect.height, FRAME.height));
    }
  });

  it("gives iOS's handles a finger's reach on the knob's side", () => {
    const { container } = mount(selected(SELECTION), "ios");

    expect([...handle(container, "start").classList]).toEqual(
      expect.arrayContaining(["box-content", "-mt-11", "pt-11"]),
    );
    expect([...handle(container, "end").classList]).toEqual(
      expect.arrayContaining(["box-content", "-mb-11", "pb-11"]),
    );
  });

  it("clamps Android handles and teardrops inside the frame at left, right and bottom edges without altering pointer coordinates", () => {
    const widthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(390);
    const heightSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    onTestFinished(() => {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    });
    const frame: ScreencastFrameSize = { width: 520, height: 800 };
    const { calls, container } = mountWith(
      selected({
        start: { x: 0, y: 780, width: 2, height: 20 },
        end: { x: 518, y: 780, width: 2, height: 20 },
        editable: false,
      }),
      {
        platform: "android",
        frameSize: frame,
        interactive: true,
        fieldCaret: null,
      },
    );
    const startHandle = handle(container, "start");
    const endHandle = handle(container, "end");
    const startDrop = startHandle.firstElementChild;
    const endDrop = endHandle.firstElementChild;
    if (
      !(startDrop instanceof HTMLElement) ||
      !(endDrop instanceof HTMLElement)
    ) {
      throw new Error("expected handle teardrops");
    }

    expect(Number.parseFloat(startHandle.style.left)).toBe(0);
    expect(Number.parseFloat(startHandle.style.top)).toBe(600 - 44);
    expect(Number.parseFloat(startDrop.style.left)).toBe(0);
    expect(Number.parseFloat(startDrop.style.top)).toBe(44 - 20);
    expect(startDrop.classList.contains("rounded-tl-none")).toBe(true);

    expect(Number.parseFloat(endHandle.style.left)).toBe(390 - 44);
    expect(Number.parseFloat(endHandle.style.top)).toBe(600 - 44);
    expect(Number.parseFloat(endDrop.style.left)).toBe(44 - 20);
    expect(Number.parseFloat(endDrop.style.top)).toBe(44 - 20);
    expect(endDrop.classList.contains("rounded-tr-none")).toBe(true);

    fireEvent.pointerDown(startHandle, {
      pointerId: 11,
      clientX: 12,
      clientY: 590,
    });
    fireEvent.pointerMove(startHandle, {
      pointerId: 11,
      clientX: 18,
      clientY: 585,
    });
    expect(calls.onBeginHandle).toHaveBeenCalledExactlyOnceWith("start", 11, {
      clientX: 12,
      clientY: 590,
    });
    expect(calls.onMoveHandle).toHaveBeenCalledExactlyOnceWith(11, {
      clientX: 18,
      clientY: 585,
    });
  });

  it("partitions overlapping Android handle hit boxes on short edge selections so each knob center stays inside its own handle", () => {
    const widthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(390);
    const heightSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    onTestFinished(() => {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    });
    const frame: ScreencastFrameSize = { width: 520, height: 800 };

    for (const pair of [
      {
        start: { x: 492, y: 200, width: 2, height: 20 },
        end: { x: 518, y: 200, width: 2, height: 20 },
      },
      {
        start: { x: 0, y: 200, width: 2, height: 20 },
        end: { x: 10, y: 200, width: 2, height: 20 },
      },
    ] as const) {
      cleanup();
      const { container } = mountWith(
        selected({ start: pair.start, end: pair.end, editable: false }),
        {
          platform: "android",
          frameSize: frame,
          interactive: true,
          fieldCaret: null,
        },
      );
      const startHandle = handle(container, "start");
      const endHandle = handle(container, "end");
      const startDrop = startHandle.firstElementChild;
      const endDrop = endHandle.firstElementChild;
      if (
        !(startDrop instanceof HTMLElement) ||
        !(endDrop instanceof HTMLElement)
      ) {
        throw new Error("expected handle teardrops");
      }

      const startLeft = Number.parseFloat(startHandle.style.left);
      const startWidth = Number.parseFloat(startHandle.style.width);
      const endLeft = Number.parseFloat(endHandle.style.left);
      const endWidth = Number.parseFloat(endHandle.style.width);
      const startKnobCx =
        startLeft + Number.parseFloat(startDrop.style.left) + 10;
      const endKnobCx = endLeft + Number.parseFloat(endDrop.style.left) + 10;

      expect(startWidth).toBeGreaterThan(0);
      expect(endWidth).toBeGreaterThan(0);
      expect(startLeft + startWidth).toBeLessThanOrEqual(endLeft);
      expect(startKnobCx).toBeGreaterThanOrEqual(startLeft);
      expect(startKnobCx).toBeLessThanOrEqual(startLeft + startWidth);
      expect(endKnobCx).toBeGreaterThanOrEqual(endLeft);
      expect(endKnobCx).toBeLessThanOrEqual(endLeft + endWidth);
    }
  });

  it.each(["android", "ios"] as const)(
    "omits %s selection handles whose carets scrolled completely offscreen",
    (platform) => {
      const widthSpy = vi
        .spyOn(HTMLElement.prototype, "clientWidth", "get")
        .mockReturnValue(390);
      const heightSpy = vi
        .spyOn(HTMLElement.prototype, "clientHeight", "get")
        .mockReturnValue(600);
      onTestFinished(() => {
        widthSpy.mockRestore();
        heightSpy.mockRestore();
      });
      const frame: ScreencastFrameSize = { width: 520, height: 800 };
      const { rerender, container } = mountWith(
        selected({
          start: { x: 40, y: -100, width: 2, height: 20 },
          end: { x: 518, y: 200, width: 2, height: 20 },
          editable: false,
        }),
        { platform, frameSize: frame, interactive: true, fieldCaret: null },
      );

      expect(
        container.querySelector('[data-selection-handle="start"]'),
      ).toBeNull();
      expect(
        container.querySelector('[data-selection-handle="end"]'),
      ).not.toBeNull();

      rerender(
        selected({
          start: { x: 0, y: 200, width: 2, height: 20 },
          end: { x: 200, y: 850, width: 2, height: 20 },
          editable: false,
        }),
      );
      expect(
        container.querySelector('[data-selection-handle="start"]'),
      ).not.toBeNull();
      expect(
        container.querySelector('[data-selection-handle="end"]'),
      ).toBeNull();

      rerender(
        selected({
          start: { x: -40, y: 200, width: 2, height: 20 },
          end: { x: 560, y: 200, width: 2, height: 20 },
          editable: false,
        }),
      );
      expect(container.querySelector("[data-selection-handle]")).toBeNull();
    },
  );

  it("separates Android teardrops and hit boxes on reversed same-row and bottom-clamped multi-row carets", () => {
    const widthSpy = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(390);
    const heightSpy = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(600);
    onTestFinished(() => {
      widthSpy.mockRestore();
      heightSpy.mockRestore();
    });
    const frame: ScreencastFrameSize = { width: 390, height: 600 };

    for (const pair of [
      {
        start: { x: 200, y: 200, width: 2, height: 20 },
        end: { x: 178, y: 200, width: 2, height: 20 },
      },
      {
        start: { x: 200, y: 565, width: 2, height: 20 },
        end: { x: 178, y: 580, width: 2, height: 20 },
      },
    ] as const) {
      cleanup();
      const { container } = mountWith(
        selected({ start: pair.start, end: pair.end, editable: false }),
        {
          platform: "android",
          frameSize: frame,
          interactive: true,
          fieldCaret: null,
        },
      );
      const startHandle = handle(container, "start");
      const endHandle = handle(container, "end");
      const startDrop = startHandle.firstElementChild;
      const endDrop = endHandle.firstElementChild;
      if (
        !(startDrop instanceof HTMLElement) ||
        !(endDrop instanceof HTMLElement)
      ) {
        throw new Error("expected handle teardrops");
      }

      const startLeft = Number.parseFloat(startHandle.style.left);
      const startWidth = Number.parseFloat(startHandle.style.width);
      const endLeft = Number.parseFloat(endHandle.style.left);
      const endWidth = Number.parseFloat(endHandle.style.width);
      const startDropLeft = startLeft + Number.parseFloat(startDrop.style.left);
      const endDropLeft = endLeft + Number.parseFloat(endDrop.style.left);
      const startKnobCx = startDropLeft + 10;
      const endKnobCx = endDropLeft + 10;

      // Visible teardrops stay separated inside the frame, with end on the left.
      expect(endDropLeft).toBeGreaterThanOrEqual(0);
      expect(startDropLeft + 20).toBeLessThanOrEqual(390);
      expect(startDropLeft - endDropLeft).toBeGreaterThanOrEqual(20);

      // Hit boxes stay disjoint and each strictly encloses its own knob center.
      expect(endLeft + endWidth).toBeLessThanOrEqual(startLeft);
      expect(endKnobCx).toBeGreaterThan(endLeft);
      expect(endKnobCx).toBeLessThan(endLeft + endWidth);
      expect(startKnobCx).toBeGreaterThan(startLeft);
      expect(startKnobCx).toBeLessThan(startLeft + startWidth);
    }
  });

  it("keeps the vertical fallback anchor inside a short tile on iOS so a menu does not overflow vertically", () => {
    const placement = floatPlacement({
      anchor: { x: 500, y: 0, width: 20, height: 100 },
      frameSize: { width: 520, height: 220 },
      layer: { width: 390, height: 220 },
      floatHeight: 140,
      clearAbove: 0,
      clearBelow: 0,
      startHandle: null,
      platform: "ios",
    });

    // At scale 0.75 (frameTop = 27.5), the 140px menu centered at `anchor.y`
    // must keep its top >= 0: `frameTop + anchor.y * 0.75 + sideOffset >= 0`.
    const menuTop = 27.5 + placement.anchor.y * 0.75 + placement.sideOffset;
    expect(menuTop).toBeGreaterThanOrEqual(0);
    expect(menuTop + 140).toBeLessThanOrEqual(220);
  });

  it.each(["android", "ios"] as const)(
    "draws no handles on %s without a selection",
    (platform) => {
      const { container } = mount(menuOpen(FIELD_MENU), platform);

      expect(container.querySelector("[data-selection-handle]")).toBeNull();
    },
  );

  it.each(["android", "ios"] as const)(
    "keeps a field's focus when a %s handle is pressed",
    (platform) => {
      const { container } = mount(selected(SELECTION), platform);

      expect(fireEvent.mouseDown(handle(container, "start"))).toBe(false);
    },
  );
});

describe("BrowserTouchLayer handle drag", () => {
  it.each(["android", "ios"] as const)(
    "reports a %s handle's press, its own pointer's moves and its lift, hiding the bar while held",
    (platform) => {
      const { calls, container } = mount(selected(SELECTION), platform);
      const end = handle(container, "end");

      fireEvent.pointerDown(end, { pointerId: 7, clientX: 10, clientY: 20 });
      expect(calls.onBeginHandle).toHaveBeenCalledExactlyOnceWith("end", 7, {
        clientX: 10,
        clientY: 20,
      });
      expect(screen.queryByRole("toolbar")).toBeNull();

      fireEvent.pointerMove(end, { pointerId: 8, clientX: 90, clientY: 90 });
      fireEvent.pointerMove(end, { pointerId: 7, clientX: 30, clientY: 40 });
      expect(calls.onMoveHandle).toHaveBeenCalledExactlyOnceWith(7, {
        clientX: 30,
        clientY: 40,
      });

      // The lift, away from the last move, is not a sample of its own.
      fireEvent.pointerUp(end, { pointerId: 7, clientX: 35, clientY: 45 });
      expect(calls.onEndHandle).toHaveBeenCalledExactlyOnceWith(7);
      expect(calls.onMoveHandle).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("toolbar")).not.toBeNull();
    },
  );

  it.each([
    ["pointercancel", fireEvent.pointerCancel],
    ["lostpointercapture", fireEvent.lostPointerCapture],
  ] as const)(
    "ends the hold at the finger's last move on a %s, which carries no point of its own",
    (_event, end) => {
      const { calls, container } = mount(selected(SELECTION), "android");
      const start = handle(container, "start");

      fireEvent.pointerDown(start, { pointerId: 3, clientX: 5, clientY: 6 });
      fireEvent.pointerMove(start, { pointerId: 3, clientX: 15, clientY: 16 });
      end(start, { pointerId: 3, clientX: 0, clientY: 0 });

      expect(calls.onMoveHandle).toHaveBeenCalledExactlyOnceWith(3, {
        clientX: 15,
        clientY: 16,
      });
      expect(calls.onEndHandle).toHaveBeenCalledExactlyOnceWith(3);
      expect(screen.getByRole("toolbar")).not.toBeNull();
    },
  );

  it.each([
    ["touchend", touchEndOn],
    ["touchcancel", touchCancelOn],
  ] as const)(
    "ends a hold iOS left without a pointer ending on a late %s with no finger on the handle",
    (_event, lastTouch) => {
      const { calls, container } = mount(selected(SELECTION), "ios");
      const start = handle(container, "start");
      const finger = { identifier: 1, clientX: 5, clientY: 6 };

      fireEvent.pointerDown(start, { pointerId: 3, clientX: 5, clientY: 6 });
      act(() => {
        touchStartOn(start, finger);
      });
      expect(screen.queryByRole("toolbar")).toBeNull();

      act(() => {
        lastTouch(start, finger);
      });
      expect(calls.onEndHandle).toHaveBeenCalledExactlyOnceWith(3);
      expect(screen.getByRole("toolbar")).not.toBeNull();

      fireEvent.pointerDown(handle(container, "end"), {
        pointerId: 4,
        clientX: 50,
        clientY: 60,
      });
      expect(calls.onBeginHandle).toHaveBeenLastCalledWith("end", 4, {
        clientX: 50,
        clientY: 60,
      });
    },
  );

  it("ends an ordinary lift once: the touchend after its pointerup adds nothing", () => {
    const { calls, container } = mount(selected(SELECTION), "ios");
    const start = handle(container, "start");
    const finger = { identifier: 1, clientX: 5, clientY: 6 };

    fireEvent.pointerDown(start, { pointerId: 3, clientX: 5, clientY: 6 });
    act(() => {
      touchStartOn(start, finger);
    });
    fireEvent.pointerUp(start, { pointerId: 3, clientX: 5, clientY: 6 });
    act(() => {
      touchEndOn(start, finger);
    });

    expect(calls.onEndHandle).toHaveBeenCalledExactlyOnceWith(3);
  });

  it("keeps the hold while one of two fingers lifts and the other stays on the handle", () => {
    const { calls, container } = mount(selected(SELECTION), "ios");
    const start = handle(container, "start");
    const finger = { identifier: 1, clientX: 5, clientY: 6 };
    const other = secondFinger(finger);

    fireEvent.pointerDown(start, { pointerId: 3, clientX: 5, clientY: 6 });
    act(() => {
      touchStartOn(start, finger);
      secondFingerStartOn(start, finger, other);
      fingerLiftsOn(start, other, finger);
    });

    expect(calls.onEndHandle).not.toHaveBeenCalled();
    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("lets one finger hold one handle: a second finger on the other handle is ignored", () => {
    const { calls, container } = mount(selected(SELECTION), "android");

    fireEvent.pointerDown(handle(container, "start"), {
      pointerId: 1,
      clientX: 5,
      clientY: 6,
    });
    fireEvent.pointerDown(handle(container, "end"), {
      pointerId: 2,
      clientX: 50,
      clientY: 60,
    });
    fireEvent.pointerMove(handle(container, "end"), {
      pointerId: 2,
      clientX: 70,
      clientY: 80,
    });
    fireEvent.pointerUp(handle(container, "end"), {
      pointerId: 2,
      clientX: 70,
      clientY: 80,
    });
    fireEvent.pointerCancel(handle(container, "end"), { pointerId: 2 });

    expect(calls.onBeginHandle).toHaveBeenCalledExactlyOnceWith("start", 1, {
      clientX: 5,
      clientY: 6,
    });
    expect(calls.onMoveHandle).not.toHaveBeenCalled();
    expect(calls.onEndHandle).not.toHaveBeenCalled();
  });

  it.each([
    ["the page stops taking input", { interactive: false }],
    ["the frame's size is briefly unknown", { frameSize: null }],
  ] as const)(
    "releases a held handle that goes while %s, so the next press takes it",
    (_while, gone) => {
      const setup = setupFor("android");
      const { calls, rerenderWith, container } = mountWith(
        selected(SELECTION),
        setup,
      );

      fireEvent.pointerDown(handle(container, "start"), {
        pointerId: 5,
        clientX: 5,
        clientY: 6,
      });
      rerenderWith(selected(SELECTION), { ...setup, ...gone });
      expect(calls.onEndHandle).toHaveBeenCalledExactlyOnceWith(5);

      rerenderWith(selected(SELECTION), setup);
      fireEvent.pointerDown(handle(container, "start"), {
        pointerId: 6,
        clientX: 7,
        clientY: 8,
      });

      expect(calls.onBeginHandle.mock.calls).toEqual([
        ["start", 5, { clientX: 5, clientY: 6 }],
        ["start", 6, { clientX: 7, clientY: 8 }],
      ]);
      expect(calls.onEndHandle).toHaveBeenCalledTimes(1);
    },
  );

  it("releases the local hold immediately if setPointerCapture throws", () => {
    const { calls, container } = mount(selected(SELECTION), "android");
    const startHandle = handle(container, "start");
    const captureSpy = vi
      .spyOn(startHandle, "setPointerCapture")
      .mockImplementationOnce(() => {
        throw new DOMException("No active pointer", "NotFoundError");
      });

    fireEvent.pointerDown(startHandle, {
      pointerId: 9,
      clientX: 10,
      clientY: 20,
    });

    expect(captureSpy).toHaveBeenCalledWith(9);
    expect(calls.onBeginHandle).toHaveBeenCalledExactlyOnceWith("start", 9, {
      clientX: 10,
      clientY: 20,
    });
    expect(calls.onEndHandle).toHaveBeenCalledExactlyOnceWith(9);
    expect(screen.getByRole("toolbar")).not.toBeNull();

    // The layer is not stuck: the next press takes a fresh hold.
    fireEvent.pointerDown(startHandle, {
      pointerId: 10,
      clientX: 14,
      clientY: 24,
    });
    expect(calls.onBeginHandle).toHaveBeenCalledTimes(2);
    expect(calls.onBeginHandle).toHaveBeenLastCalledWith("start", 10, {
      clientX: 14,
      clientY: 24,
    });
  });

  it.each(["android", "ios"] as const)(
    "keeps an active %s handle drag alive when the opposite handle scrolls offscreen and unmounts",
    (platform) => {
      const { calls, rerender, container } = mount(
        selected(SELECTION),
        platform,
      );

      fireEvent.pointerDown(handle(container, "end"), {
        pointerId: 7,
        clientX: 120,
        clientY: 260,
      });

      rerender(
        selected({
          start: { x: 40, y: -100, width: 2, height: 20 },
          end: SELECTION.end,
          editable: false,
        }),
      );
      expect(
        container.querySelector('[data-selection-handle="start"]'),
      ).toBeNull();
      expect(calls.onEndHandle).not.toHaveBeenCalled();

      const endHandle = handle(container, "end");
      fireEvent.pointerMove(endHandle, {
        pointerId: 7,
        clientX: 150,
        clientY: 280,
      });
      expect(calls.onMoveHandle).toHaveBeenCalledExactlyOnceWith(7, {
        clientX: 150,
        clientY: 280,
      });

      fireEvent.pointerUp(endHandle, {
        pointerId: 7,
        clientX: 150,
        clientY: 280,
      });
      expect(calls.onEndHandle).toHaveBeenCalledExactlyOnceWith(7);
    },
  );

  it("shows the bar for the next selection when the held handle's selection went before its lift", () => {
    const { rerender, container } = mount(selected(SELECTION), "android");

    fireEvent.pointerDown(handle(container, "start"), {
      pointerId: 4,
      clientX: 5,
      clientY: 6,
    });
    rerender(NO_TOUCH_GESTURES);
    rerender(
      selected({
        start: { x: 200, y: 500, width: 2, height: 20 },
        end: { x: 260, y: 500, width: 2, height: 20 },
        editable: false,
      }),
    );

    expect(barLabels()).toEqual(["Copy", "Select all"]);
  });
});

describe("BrowserTouchLayer selection bar", () => {
  it.each([
    ["android", ["Copy", "Select all"]],
    ["ios", ["Copy", "Select All"]],
  ] as const)(
    "offers %s's copy items for read-only text",
    (platform, labels) => {
      mount(selected(SELECTION), platform);

      expect(barLabels()).toEqual(labels);
    },
  );

  it.each([
    ["android", ["Cut", "Copy", "Paste", "Select all"]],
    ["ios", ["Cut", "Copy", "Paste", "Select All"]],
  ] as const)(
    "offers %s's edit items for a selection in a field",
    (platform, labels) => {
      mount(selected({ ...SELECTION, editable: true }), platform);

      expect(barLabels()).toEqual(labels);
    },
  );

  it.each([
    ["android", ["Paste", "Select all"]],
    ["ios", ["Paste", "Select All"]],
  ] as const)(
    "offers %s's Paste at a pressed field with nothing selected",
    (platform, labels) => {
      mount(menuOpen(FIELD_MENU), platform);

      expect(barLabels()).toEqual(labels);
    },
  );

  it("is hidden while a held finger drags the selection", () => {
    mount({ ...selected(SELECTION), heldText: true }, "android");

    expect(screen.queryByRole("toolbar")).toBeNull();
  });

  it("anchors a field's Paste at its caret", () => {
    const caret = { x: 230, y: 410, width: 2, height: 18 };
    mountWith(menuOpen(FIELD_MENU), {
      ...setupFor("android"),
      fieldCaret: caret,
    });

    expect(barAnchor().style.left).toBe(percent(caret.x, FRAME.width));
    expect(barAnchor().style.top).toBe(percent(caret.y, FRAME.height));
    expect(barAnchor().style.width).toBe(percent(caret.width, FRAME.width));
  });

  it("anchors a field's Paste at the field before its caret is known", () => {
    mount(menuOpen(FIELD_MENU), "android");

    expect(barAnchor().style.left).toBe(
      percent(FIELD_MENU.rect.x, FRAME.width),
    );
    expect(barAnchor().style.width).toBe(
      percent(FIELD_MENU.rect.width, FRAME.width),
    );
  });

  it.each(["android", "ios"] as const)(
    "offers no bar on %s for a long press on plain text that selected nothing",
    (platform) => {
      mount(menuOpen(TEXT_MENU), platform);

      expect(screen.queryByRole("toolbar")).toBeNull();
    },
  );

  it.each([
    ["android", "Cut", "cut"],
    ["android", "Copy", "copy"],
    ["android", "Paste", "paste"],
    ["android", "Select all", "selectAll"],
    ["ios", "Cut", "cut"],
    ["ios", "Copy", "copy"],
    ["ios", "Paste", "paste"],
    ["ios", "Select All", "selectAll"],
  ] as const)("sends %s's %s as %s", (platform, label, action) => {
    const { calls } = mount(
      selected({ ...SELECTION, editable: true }),
      platform,
    );

    fireEvent.click(screen.getByRole("button", { name: label }));

    expect(calls.onAction).toHaveBeenCalledExactlyOnceWith(action);
  });

  it("runs an item from a finger's lift and leaves the page's typing input focused", () => {
    const typing = document.createElement("input");
    document.body.append(typing);
    typing.focus();
    const { calls } = mount(selected(SELECTION), "android");
    const copy = screen.getByRole("button", { name: "Copy" });
    const point = boxAround(copy);

    touchStartOn(copy, point);
    touchEndOn(copy, point);

    expect(calls.onAction).toHaveBeenCalledExactlyOnceWith("copy");
    expect(document.activeElement).toBe(typing);
  });

  it("keeps a field's focus when the bar itself is pressed", () => {
    mount(selected(SELECTION), "android");

    expect(fireEvent.mouseDown(screen.getByRole("toolbar"))).toBe(false);
  });

  it.each([
    ["android", "popover"],
    ["ios", "callout"],
  ] as const)("draws %s's bar as its %s", (platform, appearance) => {
    mount(selected(SELECTION), platform);

    expect(screen.getByRole("toolbar").dataset.appearance).toBe(appearance);
  });
});

describe("BrowserTouchLayer Copy on each phone", () => {
  it("ends the selection after Android's Copy, as Chrome does", () => {
    const { calls } = mount(selected(SELECTION), "android");

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    expect(calls.onAction).toHaveBeenCalledExactlyOnceWith("copy");
    expect(calls.onDismissSelection).toHaveBeenCalledTimes(1);
    expect(calls.onAction.mock.invocationCallOrder[0]).toBeLessThan(
      calls.onDismissSelection.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it("keeps the selection after iOS's Copy, as Safari does", () => {
    const { calls, container } = mount(selected(SELECTION), "ios");

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));

    expect(calls.onAction).toHaveBeenCalledExactlyOnceWith("copy");
    expect(calls.onDismissSelection).not.toHaveBeenCalled();
    expect(container.querySelectorAll("[data-selection-handle]")).toHaveLength(
      2,
    );
  });
});

describe("BrowserTouchLayer bar put away", () => {
  it("keeps iOS's bar away after Copy when the host resends the same selection", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { rerender } = mount(selected(SELECTION), "ios");

    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(screen.queryByRole("toolbar")).toBeNull();

    rerender(selected(restamped(SELECTION)));
    act(() => {
      vi.advanceTimersByTime(300);
    });

    expect(screen.queryByRole("toolbar")).toBeNull();

    const changedSelection = {
      ...SELECTION,
      end: { ...SELECTION.end, y: SELECTION.end.y + 1 },
    };
    rerender(selected(changedSelection));
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(screen.queryByRole("toolbar")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(barLabels()).toEqual(["Copy", "Select All"]);
  });

  it("keeps the bar up after Select all", () => {
    mount(selected(SELECTION), "android");

    fireEvent.click(screen.getByRole("button", { name: "Select all" }));

    expect(barLabels()).toEqual(["Copy", "Select all"]);
  });

  it("brings a field's Paste back for the next long press after a Paste", () => {
    const { rerender } = mount(menuOpen(FIELD_MENU), "android");

    fireEvent.click(screen.getByRole("button", { name: "Paste" }));
    expect(screen.queryByRole("toolbar")).toBeNull();

    rerender(pressed(2, { menu: FIELD_MENU, selection: null, drag: null }));

    expect(barLabels()).toEqual(["Paste", "Select all"]);
  });

  it("puts the bar away on Escape", () => {
    mount(selected(SELECTION), "android");

    fireEvent.keyDown(screen.getByRole("toolbar"), { key: "Escape" });

    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});

describe("BrowserTouchLayer Android link and image dialog", () => {
  it.each([
    ["link", LINK_MENU],
    ["image", IMAGE_MENU],
  ] as const)(
    "wraps arrow-key focus through the %s dialog's items",
    (_target, menu) => {
      mount(menuOpen(menu), "android");
      const dialog = screen.getByRole("dialog");
      const items = within(dialog).getAllByRole("menuitem");

      expect(items).toContain(document.activeElement);

      fireEvent.keyDown(document.activeElement ?? dialog, { key: "ArrowDown" });
      expect(document.activeElement).toBe(items[1]);

      fireEvent.keyDown(document.activeElement ?? dialog, { key: "ArrowUp" });
      expect(document.activeElement).toBe(items[0]);

      fireEvent.keyDown(document.activeElement ?? dialog, { key: "ArrowUp" });
      expect(document.activeElement).toBe(items[items.length - 1]);

      fireEvent.keyDown(document.activeElement ?? dialog, { key: "ArrowDown" });
      expect(document.activeElement).toBe(items[0]);
    },
  );

  it("heads a link's dialog with its text, shows its address, and sends each item's action", () => {
    const { calls } = mount(menuOpen(LINK_MENU), "android");
    const dialog = screen.getByRole("dialog", { name: "Docs" });

    expect(within(dialog).getByText(HREF)).not.toBeNull();
    expect(screen.getByRole("menu", { name: HREF })).not.toBeNull();
    expect(menuLabels()).toEqual([
      "Open in new tab",
      "Copy link address",
      "Copy link text",
    ]);
    for (const item of within(dialog).getAllByRole("menuitem")) {
      fireEvent.click(item);
    }
    expect(calls.onAction.mock.calls).toEqual([
      ["openInNewTab"],
      ["copyLinkAddress"],
      ["copyLinkText"],
    ]);
  });

  it("heads an image's dialog with its source and sends each item's action", () => {
    const { calls } = mount(menuOpen(IMAGE_MENU), "android");
    const dialog = screen.getByRole("dialog", { name: SRC });

    expect(menuLabels()).toEqual([
      "Open image in new tab",
      "Copy image address",
    ]);
    for (const item of within(dialog).getAllByRole("menuitem")) {
      fireEvent.click(item);
    }
    expect(calls.onAction.mock.calls).toEqual([
      ["openImageInNewTab"],
      ["copyImageAddress"],
    ]);
  });

  it("closes the dialog on Escape", () => {
    const { calls } = mount(menuOpen(LINK_MENU), "android");

    fireEvent.keyDown(screen.getByRole("dialog", { name: "Docs" }), {
      key: "Escape",
    });

    expect(calls.onDismissMenu).toHaveBeenCalledTimes(1);
  });

  it("heads the dialog of a link with no address with its text", () => {
    mount(menuOpen({ ...LINK_MENU, href: null, linkText: "Docs" }), "android");

    expect(screen.getByRole("dialog", { name: "Docs" })).not.toBeNull();
  });

  it("heads the dialog of a link with no text with its address alone", () => {
    mount(menuOpen({ ...LINK_MENU, linkText: null }), "android");

    const dialog = screen.getByRole("dialog", { name: HREF });
    expect(within(dialog).getByText(HREF)).not.toBeNull();
  });

  it("focuses the menu container on touch open, moves to the first item on ArrowDown, and dismisses on Escape", () => {
    const { calls, rerender } = mount(NO_TOUCH_GESTURES, "android");

    fireEvent.pointerDown(window, { pointerType: "touch" });
    rerender(menuOpen(LINK_MENU));

    const dialog = screen.getByRole("dialog");
    const menu = within(dialog).getByRole("menu");
    const items = within(dialog).getAllByRole("menuitem");

    expect(document.activeElement).toBe(menu);

    fireEvent.keyDown(document.activeElement ?? dialog, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(document.activeElement ?? dialog, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(calls.onDismissMenu).toHaveBeenCalledTimes(1);
  });

  it("focuses the first item again when a non-modifier keyDown follows a touch before opening", () => {
    const { rerender } = mount(NO_TOUCH_GESTURES, "android");

    fireEvent.pointerDown(window, { pointerType: "touch" });
    fireEvent.keyDown(window, { key: "Tab" });
    rerender(menuOpen(LINK_MENU));

    const items = within(screen.getByRole("dialog")).getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);
  });
});

describe("BrowserTouchLayer iOS link and image menu", () => {
  it("lists a link's items in iOS's order, in a menu named by its address", () => {
    mount(menuOpen(LINK_MENU), "ios");

    expect(screen.getByRole("menu", { name: HREF })).not.toBeNull();
    expect(menuLabels()).toEqual(["Open", "Open in New Tab", "Copy Link"]);
  });

  it("takes focus when it opens, and moves it through its items with the arrow keys", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    mount(menuOpen(LINK_MENU), "ios");
    const menu = screen.getByRole("menu");
    const items = screen.getAllByRole("menuitem");

    expect(menu.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document.activeElement ?? menu, { key: "ArrowDown" });
    const reached = document.activeElement;
    expect(items).toContain(reached);

    fireEvent.keyDown(document.activeElement ?? menu, { key: "ArrowDown" });

    // An item hands focus on in a task of its own (Radix's roving focus).
    act(() => {
      vi.advanceTimersByTime(0);
    });
    expect(document.activeElement).not.toBe(reached);
    expect(items).toContain(document.activeElement);
  });

  it("closes on Escape", () => {
    const { calls } = mount(menuOpen(LINK_MENU), "ios");

    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

    expect(calls.onDismissMenu).toHaveBeenCalledTimes(1);
  });

  it("asks the host to open the link from Open, reporting no dismissal", () => {
    const { calls } = mount(menuOpen(LINK_MENU), "ios");

    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));

    expect(calls.onAction).toHaveBeenCalledExactlyOnceWith("openLink");
    expect(calls.onDismissMenu).not.toHaveBeenCalled();
  });

  it("sends the link's new-tab and copy actions", () => {
    const { calls } = mount(menuOpen(LINK_MENU), "ios");

    fireEvent.click(screen.getByRole("menuitem", { name: "Open in New Tab" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy Link" }));

    expect(calls.onAction.mock.calls).toEqual([
      ["openInNewTab"],
      ["copyLinkAddress"],
    ]);
  });

  it("sends an image's actions", () => {
    const { calls } = mount(menuOpen(IMAGE_MENU), "ios");

    expect(menuLabels()).toEqual(["Open in New Tab", "Copy Image Address"]);
    for (const item of screen.getAllByRole("menuitem")) {
      fireEvent.click(item);
    }

    expect(calls.onAction.mock.calls).toEqual([
      ["openImageInNewTab"],
      ["copyImageAddress"],
    ]);
  });

  it.each([
    ["android", "link", LINK_MENU],
    ["android", "image", IMAGE_MENU],
    ["ios", "link", LINK_MENU],
    ["ios", "image", IMAGE_MENU],
  ] as const)(
    "shows no selection bar on %s while a %s menu is open",
    (platform, _target, menu) => {
      mount(pressed(1, { menu, selection: SELECTION, drag: null }), platform);

      expect(screen.getByRole("menu")).not.toBeNull();
      expect(screen.queryByRole("toolbar")).toBeNull();
    },
  );
});

describe("BrowserTouchLayer next touch", () => {
  it.each(["android", "ios"] as const)(
    "clears everything on %s when the gestures clear",
    (platform) => {
      const { rerender, container } = mount(
        pressed(1, { menu: LINK_MENU, selection: SELECTION, drag: LINK_DRAG }),
        platform,
      );
      expect(screen.getByRole("menu")).not.toBeNull();
      expect(container.querySelector("[data-drag-shadow]")).not.toBeNull();

      rerender(NO_TOUCH_GESTURES);

      expect(container.querySelector("[data-selection-handle]")).toBeNull();
      expect(screen.queryByRole("toolbar")).toBeNull();
      expect(screen.queryByRole("menu")).toBeNull();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(container.querySelector("[data-drag-shadow]")).toBeNull();
    },
  );
});

describe("BrowserTouchLayer drag shadow", () => {
  function shadow(container: HTMLElement): HTMLElement {
    const found = container.querySelector("[data-drag-shadow]");
    if (!(found instanceof HTMLElement)) {
      throw new Error("expected the drag shadow");
    }
    return found;
  }

  it("draws a link's chip under the finger and follows it", () => {
    const { rerender, container } = mount(dragging(LINK_DRAG), "android");

    expect(shadow(container).textContent).toBe("Docs");
    expect(shadow(container).style.left).toBe(
      percent(LINK_DRAG.x, FRAME.width),
    );
    expect(shadow(container).style.top).toBe(
      percent(LINK_DRAG.y, FRAME.height),
    );

    rerender(dragging({ ...LINK_DRAG, x: 300, y: 600 }));

    expect(shadow(container).style.left).toBe(percent(300, FRAME.width));
    expect(shadow(container).style.top).toBe(percent(600, FRAME.height));

    rerender(pressed(1, { menu: null, selection: null, drag: null }));

    expect(container.querySelector("[data-drag-shadow]")).toBeNull();
  });

  const IMAGE_DRAG: ScreencastTouchDrag = {
    target: "image",
    label: null,
    src: SRC,
    x: 150,
    y: 320,
  };

  const PICTURE = "data:image/png;base64,shown";

  it("draws a dragged image as cut from the picture on screen, never from its address", () => {
    const { calls, rerender, container } = mount(menuOpen(IMAGE_MENU), "ios");
    calls.cropShownFrame.mockReturnValue(PICTURE);

    rerender(dragging(IMAGE_DRAG));

    expect(calls.cropShownFrame).toHaveBeenCalledExactlyOnceWith(
      IMAGE_MENU.rect,
    );
    expect(shadow(container).querySelector("img")?.getAttribute("src")).toBe(
      PICTURE,
    );
    expect(
      Array.from(document.querySelectorAll("[src]")).filter(
        (element) => element.getAttribute("src") === SRC,
      ),
    ).toEqual([]);
  });

  it("cuts the picture once, at the drag's start", () => {
    const { calls, rerender, container } = mount(
      menuOpen(IMAGE_MENU),
      "android",
    );
    calls.cropShownFrame.mockReturnValue(PICTURE);

    rerender(dragging(IMAGE_DRAG));
    rerender(dragging({ ...IMAGE_DRAG, x: 200, y: 400 }));
    rerender(dragging({ ...IMAGE_DRAG, x: 260, y: 500 }));

    expect(calls.cropShownFrame).toHaveBeenCalledTimes(1);
    expect(shadow(container).style.left).toBe(percent(260, FRAME.width));
    expect(shadow(container).querySelector("img")?.getAttribute("src")).toBe(
      PICTURE,
    );
  });

  it("draws a chip for a dragged image other than the one pressed", () => {
    const other = "https://example.com/dog.png";
    const { calls, rerender, container } = mount(
      menuOpen(IMAGE_MENU),
      "android",
    );
    calls.cropShownFrame.mockReturnValue(PICTURE);

    rerender(dragging({ ...IMAGE_DRAG, src: other }));

    expect(calls.cropShownFrame).not.toHaveBeenCalled();
    expect(shadow(container).querySelector("img")).toBeNull();
    expect(shadow(container).textContent).toBe(other);
  });

  it("draws a chip when there is no picture to cut", () => {
    const { calls, rerender, container } = mount(
      menuOpen(IMAGE_MENU),
      "android",
    );

    rerender(dragging(IMAGE_DRAG));

    expect(calls.cropShownFrame).toHaveBeenCalledTimes(1);
    expect(shadow(container).querySelector("img")).toBeNull();
    expect(shadow(container).textContent).toBe(SRC);
  });
});

describe("BrowserTouchLayer bar while the selection moves", () => {
  it("shows the bar 300 ms after the last actual move despite equal selection resends", () => {
    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const { rerender } = mount(selected(SELECTION), "android");
    expect(screen.queryByRole("toolbar")).not.toBeNull();

    rerender(selected({ ...SELECTION, start: { ...SELECTION.start, y: 180 } }));
    expect(screen.queryByRole("toolbar")).toBeNull();

    act(() => {
      vi.advanceTimersByTime(200);
    });
    const lastSelection = {
      ...SELECTION,
      start: { ...SELECTION.start, y: 160 },
    };
    rerender(selected(lastSelection));
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(screen.queryByRole("toolbar")).toBeNull();

    rerender(selected(restamped(lastSelection)));
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole("toolbar")).not.toBeNull();
  });
});

describe("BrowserTouchLayer on a resized frame", () => {
  it("places the handles in the new frame when the tile rotates", () => {
    const calls = recordedCalls();
    const rotated: ScreencastFrameSize = { width: 800, height: 400 };
    const view = render(layer(selected(SELECTION), setupFor("android"), calls));

    view.rerender(
      layer(
        selected(SELECTION),
        { ...setupFor("android"), frameSize: rotated },
        calls,
      ),
    );

    const { start, end } = SELECTION;
    expect(handle(view.container, "start").style.left).toBe(
      percent(start.x, rotated.width),
    );
    expect(handle(view.container, "start").style.top).toBe(
      percent(start.y + start.height, rotated.height),
    );
    expect(handle(view.container, "end").style.left).toBe(
      percent(end.x + end.width, rotated.width),
    );
    expect(handle(view.container, "end").style.top).toBe(
      percent(end.y + end.height, rotated.height),
    );
  });
});

describe("BrowserTouchLayer long-press haptics", () => {
  function mountWithHaptics(
    interactive: boolean,
    atMount: ScreencastTouchGestures,
  ) {
    const longPress = vi.fn<IHapticsHost["longPress"]>();
    const runnerHost = createFakeRunnerHost({ haptics: { longPress } });
    const calls = recordedCalls();
    const setup: LayerSetup = { ...setupFor("android"), interactive };
    const withHost = (gestures: ScreencastTouchGestures): ReactElement => (
      <RunnerHostProvider runnerHost={runnerHost}>
        {layer(gestures, setup, calls)}
      </RunnerHostProvider>
    );
    const view = render(withHost(atMount));
    const rerender = (next: ScreencastTouchGestures): void => {
      view.rerender(withHost(next));
    };
    return { longPress, rerender };
  }

  const MOVED: ScreencastTouchSelection = {
    ...SELECTION,
    end: { x: 300, y: 260, width: 4, height: 24 },
  };

  it.each([
    ["a selection", { menu: null, selection: SELECTION, drag: null }],
    ["a link's menu", { menu: LINK_MENU, selection: null, drag: null }],
    ["a field's Paste", { menu: FIELD_MENU, selection: null, drag: null }],
  ] as const)("ticks once as %s appears", (_shown, state) => {
    const { longPress, rerender } = mountWithHaptics(true, NO_TOUCH_GESTURES);
    expect(longPress).not.toHaveBeenCalled();

    rerender(pressed(1, state));

    expect(longPress).toHaveBeenCalledTimes(1);
  });

  it("ticks no more for what the host resends under the same long press", () => {
    const { longPress, rerender } = mountWithHaptics(true, NO_TOUCH_GESTURES);

    rerender(pressed(1, { menu: null, selection: SELECTION, drag: null }));
    rerender(pressed(1, { menu: null, selection: MOVED, drag: null }));
    rerender(pressed(1, { menu: null, selection: null, drag: null }));
    rerender(pressed(1, { menu: null, selection: SELECTION, drag: null }));

    expect(longPress).toHaveBeenCalledTimes(1);
  });

  it("ticks again for the next long press", () => {
    const { longPress, rerender } = mountWithHaptics(true, NO_TOUCH_GESTURES);

    rerender(pressed(1, { menu: null, selection: SELECTION, drag: null }));
    rerender(pressed(2, { menu: null, selection: MOVED, drag: null }));

    expect(longPress).toHaveBeenCalledTimes(2);
  });

  it("does not tick for a selection shown before the tile's first long press", () => {
    const { longPress, rerender } = mountWithHaptics(true, NO_TOUCH_GESTURES);

    rerender(pressed(0, { menu: null, selection: SELECTION, drag: null }));
    expect(longPress).not.toHaveBeenCalled();

    rerender(pressed(1, { menu: null, selection: SELECTION, drag: null }));

    expect(longPress).toHaveBeenCalledTimes(1);
  });

  it("does not tick for a selection already up when the tile mounts, and ticks for the next long press", () => {
    const { longPress, rerender } = mountWithHaptics(
      true,
      pressed(5, { menu: null, selection: SELECTION, drag: null }),
    );
    expect(longPress).not.toHaveBeenCalled();

    rerender(pressed(6, { menu: null, selection: MOVED, drag: null }));

    expect(longPress).toHaveBeenCalledTimes(1);
  });

  it("does not tick for a long press on plain text that selected nothing", () => {
    const { longPress, rerender } = mountWithHaptics(true, NO_TOUCH_GESTURES);

    rerender(pressed(1, { menu: TEXT_MENU, selection: null, drag: null }));

    expect(longPress).not.toHaveBeenCalled();
  });

  it("does not tick while the page does not take this viewer's input", () => {
    const { longPress, rerender } = mountWithHaptics(false, NO_TOUCH_GESTURES);

    rerender(pressed(1, { menu: null, selection: SELECTION, drag: null }));

    expect(longPress).not.toHaveBeenCalled();
  });
});

describe("BrowserTouchLayer while the page does not take this viewer's input", () => {
  it.each(["android", "ios"] as const)("draws nothing on %s", (platform) => {
    const { container } = mountWith(
      pressed(1, { menu: LINK_MENU, selection: SELECTION, drag: LINK_DRAG }),
      { ...setupFor(platform), interactive: false },
    );

    expect(container.innerHTML).toBe("");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.queryByRole("toolbar")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("BrowserTouchLayer without a frame", () => {
  it("draws nothing before the first frame's size is known", () => {
    const { container } = mountWith(
      pressed(1, { menu: LINK_MENU, selection: SELECTION, drag: LINK_DRAG }),
      { ...setupFor("ios"), frameSize: null },
    );

    expect(container.innerHTML).toBe("");
  });
});

describe("touchUiPlatform", () => {
  it.each([
    ["ios", "ios"],
    ["android", "android"],
    [null, "android"],
  ] as const)(
    "draws the touch UI for a %s app as %s",
    (appPlatform, expected) => {
      setMobileAppPlatform(appPlatform);
      onTestFinished(() => {
        setMobileAppPlatform(null);
      });

      expect(touchUiPlatform()).toBe(expected);
    },
  );
});

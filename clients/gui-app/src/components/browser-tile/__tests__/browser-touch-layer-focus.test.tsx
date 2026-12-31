/**
 * A finger on the touch UI while the page's field is being typed in: the
 * phone app's own tap-to-dismiss (`useDragToDismissKeyboard`) must not take
 * the keyboard away, for a press on the selection bar or a drag of a handle.
 */
import "../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
  type Mock,
} from "vitest";
import { BrowserTouchLayer } from "@/components/browser-tile/browser-touch-selection";
import { TapToDismissKeyboard } from "@/components/browser-tile/__tests__/tap-to-dismiss-keyboard";
import {
  boxAround,
  touchEndOn,
  touchStartOn,
  type TouchPoint,
} from "@/components/browser-tile/__tests__/touch-press";
import type {
  ScreencastClientPoint,
  ScreencastTouchGestures,
} from "@/lib/browser-view/sessions/screencast-controller";
import { setMobileApp } from "@/lib/mobile-app";

const GESTURES: ScreencastTouchGestures = {
  gesture: 1,
  menu: null,
  selection: {
    start: { x: 40, y: 200, width: 2, height: 20 },
    end: { x: 120, y: 240, width: 4, height: 24 },
    editable: true,
  },
  drag: null,
  heldText: false,
};

afterEach(() => {
  cleanup();
});

/**
 * The phone app with the page's typing input focused and the touch UI over
 * the page. Tailwind's `touch-none` is given its real rule: jsdom applies no
 * Tailwind, and the hook reads the computed `touch-action`.
 */
function mountWhileTyping(): {
  readonly typing: HTMLTextAreaElement;
  readonly onMoveHandle: Mock<
    (pointerId: number, point: ScreencastClientPoint) => void
  >;
} {
  setMobileApp(true);
  onTestFinished(() => {
    setMobileApp(false);
  });
  const onMoveHandle =
    vi.fn<(pointerId: number, point: ScreencastClientPoint) => void>();
  render(
    <>
      <style>{".touch-none { touch-action: none; }"}</style>
      <TapToDismissKeyboard />
      <textarea aria-label="Typing input" />
      <p>Page text</p>
      <BrowserTouchLayer
        gestures={GESTURES}
        frameSize={{ width: 400, height: 800 }}
        platform="android"
        interactive
        fieldCaret={null}
        onBeginHandle={() => undefined}
        onMoveHandle={onMoveHandle}
        onEndHandle={() => undefined}
        onAction={() => undefined}
        onDismissMenu={() => undefined}
        onDismissSelection={() => undefined}
        cropShownFrame={() => null}
      />
    </>,
  );
  const typing = screen.getByLabelText<HTMLTextAreaElement>("Typing input");
  typing.focus();
  return { typing, onMoveHandle };
}

/** The one finger down moves to `point` on `target`. */
function touchMoveOn(target: Element, point: TouchPoint): void {
  const event = new Event("touchmove", { bubbles: true, cancelable: true });
  const list = Object.assign([point], {
    item: (index: number): TouchPoint | null => (index === 0 ? point : null),
  });
  Object.defineProperty(event, "touches", { value: list });
  Object.defineProperty(event, "changedTouches", { value: list });
  target.dispatchEvent(event);
}

describe("BrowserTouchLayer under the phone's tap-to-dismiss", () => {
  it("still puts the keyboard away for a tap elsewhere", () => {
    const { typing } = mountWhileTyping();
    const elsewhere = screen.getByText("Page text");
    const point = boxAround(elsewhere);

    touchStartOn(elsewhere, point);
    touchEndOn(elsewhere, point);
    fireEvent.click(elsewhere);

    expect(document.activeElement).not.toBe(typing);
  });

  it("keeps the page's field focused through a finger's press on the bar", () => {
    const { typing } = mountWhileTyping();
    const copy = screen.getByRole("button", { name: "Copy" });
    const point = boxAround(copy);

    fireEvent.pointerDown(copy, { pointerId: 1, pointerType: "touch" });
    touchStartOn(copy, point);
    fireEvent.pointerUp(copy, { pointerId: 1, pointerType: "touch" });
    touchEndOn(copy, point);
    // Had the tap counted as one elsewhere, its click would take the keyboard.
    fireEvent.click(copy);

    expect(document.activeElement).toBe(typing);
  });

  it("keeps the page's field focused through a handle dragged down the page", () => {
    const { typing, onMoveHandle } = mountWhileTyping();
    const end = document.querySelector('[data-selection-handle="end"]');
    if (end === null) throw new Error("expected the end handle");
    const down = { identifier: 1, clientX: 120, clientY: 300 };
    const dragged = { identifier: 1, clientX: 124, clientY: 380 };

    fireEvent.pointerDown(end, { pointerId: 1, pointerType: "touch", ...down });
    touchStartOn(end, down);
    fireEvent.pointerMove(end, {
      pointerId: 1,
      pointerType: "touch",
      ...dragged,
    });
    touchMoveOn(end, dragged);
    fireEvent.pointerUp(end, {
      pointerId: 1,
      pointerType: "touch",
      ...dragged,
    });
    touchEndOn(end, dragged);

    expect(onMoveHandle).toHaveBeenCalled();
    expect(document.activeElement).toBe(typing);
  });
});

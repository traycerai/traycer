import "../../../../../__tests__/test-browser-apis";

import { useImperativeHandle, useRef, useState } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SwitcherRowMenuPress } from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import type { SwitcherRowMenuHandle } from "@/components/epic-canvas/mobile/switcher-row-menu-press";
import { usePullToRefresh } from "@/components/epics/mobile/use-pull-to-refresh";
import { useNavDrawerClosePull } from "@/components/layout/shell/use-nav-drawer-close-pull";
import { MenuOpenMarker } from "@/components/ui/open-menus";
import { setMobileApp } from "@/lib/mobile-app";

interface TouchPoint {
  readonly identifier: number;
  readonly clientX: number;
  readonly clientY: number;
}

function touchList(
  points: ReadonlyArray<TouchPoint>,
): ReadonlyArray<TouchPoint> & { item(index: number): TouchPoint | null } {
  return Object.assign([...points], {
    item: (index: number): TouchPoint | null => points[index] ?? null,
  });
}

function dispatchTouch(
  target: Element,
  type: "touchstart" | "touchmove" | "touchcancel",
  point: TouchPoint | null,
  timeStamp: number,
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "touches", {
    value: touchList(point === null ? [] : [point]),
    configurable: true,
  });
  Object.defineProperty(event, "timeStamp", {
    value: timeStamp,
    configurable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function dispatchPointer(
  target: Element,
  type: "pointerdown" | "pointermove" | "pointerup",
  point: { readonly x: number; readonly y: number },
  timeStamp: number,
): void {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperties(event, {
    clientX: { value: point.x, configurable: true },
    clientY: { value: point.y, configurable: true },
    pointerId: { value: 1, configurable: true },
    pointerType: { value: "touch", configurable: true },
    isPrimary: { value: true, configurable: true },
    timeStamp: { value: timeStamp, configurable: true },
  });
  target.dispatchEvent(event);
}

function RowMenuGestureFixture(props: {
  readonly onActivate: (event: PointerEvent, travelPx: number) => void;
}) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<SwitcherRowMenuHandle | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  useImperativeHandle(menuRef, () => ({ open: () => setMenuOpen(true) }), []);
  const pull = usePullToRefresh({
    scrollRef: panelRef,
    onRefresh: () => Promise.resolve(undefined),
    disabled: false,
  });
  useNavDrawerClosePull({
    onActivate: props.onActivate,
    withinPanel: (target) =>
      target instanceof Node && panelRef.current?.contains(target) === true,
  });

  return (
    <div ref={panelRef} data-testid="panel">
      <SwitcherRowMenuPress menuRef={menuRef}>
        <div data-testid="row">Task row</div>
      </SwitcherRowMenuPress>
      <div
        data-testid="pull-state"
        data-pulling={String(pull.isPulling)}
        data-pull-px={String(pull.pullPx)}
      />
      <div data-testid="menu-state" data-open={String(menuOpen)}>
        {menuOpen ? <MenuOpenMarker /> : null}
      </div>
    </div>
  );
}

function rowElement(): HTMLElement {
  return screen.getByTestId("row");
}

function pullState(): HTMLElement {
  return screen.getByTestId("pull-state");
}

describe("row menu hold before its menu paints", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    setMobileApp(false);
  });

  it("keeps a pull gesture from starting after the hold timer opens the row menu", async () => {
    const onActivate = vi.fn<(event: PointerEvent, travelPx: number) => void>();
    render(<RowMenuGestureFixture onActivate={onActivate} />);
    const row = rowElement();

    fireEvent.pointerDown(row, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerUp(row, { pointerId: 1, pointerType: "touch" });
    dispatchTouch(
      row,
      "touchstart",
      { identifier: 1, clientX: 100, clientY: 100 },
      0,
    );
    const baselineMove = dispatchTouch(
      row,
      "touchmove",
      { identifier: 1, clientX: 100, clientY: 125 },
      20,
    );
    expect(baselineMove.defaultPrevented).toBe(true);
    await act(() => Promise.resolve());
    expect(pullState().getAttribute("data-pulling")).toBe("true");
    expect(Number(pullState().getAttribute("data-pull-px"))).toBeGreaterThan(0);
    act(() => {
      dispatchTouch(row, "touchcancel", null, 21);
    });

    fireEvent.pointerDown(row, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 100,
      clientY: 100,
    });
    dispatchTouch(
      row,
      "touchstart",
      { identifier: 2, clientX: 100, clientY: 100 },
      100,
    );
    vi.advanceTimersByTime(700);
    dispatchTouch(
      row,
      "touchmove",
      { identifier: 2, clientX: 100, clientY: 125 },
      120,
    );
    await act(() => Promise.resolve());

    expect(screen.getByTestId("menu-state").getAttribute("data-open")).toBe(
      "true",
    );
    expect(pullState().getAttribute("data-pulling")).toBe("false");
    expect(Number(pullState().getAttribute("data-pull-px"))).toBe(0);
  });

  it("keeps a leftward drawer pull from activating after the hold timer opens the row menu", async () => {
    setMobileApp(true);
    const onActivate = vi.fn<(event: PointerEvent, travelPx: number) => void>();
    render(<RowMenuGestureFixture onActivate={onActivate} />);
    const row = rowElement();

    fireEvent.pointerDown(row, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 200,
      clientY: 100,
    });
    fireEvent.pointerMove(row, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 170,
      clientY: 100,
    });
    fireEvent.pointerUp(row, { pointerId: 1, pointerType: "touch" });
    expect(onActivate).toHaveBeenCalledTimes(1);
    onActivate.mockClear();

    fireEvent.pointerDown(row, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 200,
      clientY: 100,
    });
    dispatchTouch(
      row,
      "touchstart",
      { identifier: 1, clientX: 200, clientY: 100 },
      100,
    );
    vi.advanceTimersByTime(700);
    dispatchPointer(row, "pointermove", { x: 170, y: 100 }, 120);
    await act(() => Promise.resolve());

    expect(screen.getByTestId("menu-state").getAttribute("data-open")).toBe(
      "true",
    );
    expect(onActivate).not.toHaveBeenCalled();
  });

  it("keeps the same touch from activating when its next move lands outside the row", () => {
    setMobileApp(true);
    const onActivate = vi.fn<(event: PointerEvent, travelPx: number) => void>();
    render(<RowMenuGestureFixture onActivate={onActivate} />);
    const row = rowElement();
    const outsideRow = screen.getByTestId("menu-state");

    fireEvent.pointerDown(outsideRow, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 200,
      clientY: 100,
    });
    dispatchPointer(outsideRow, "pointermove", { x: 170, y: 100 }, 20);
    expect(onActivate).toHaveBeenCalledTimes(1);
    onActivate.mockClear();

    fireEvent.pointerDown(row, {
      pointerId: 1,
      pointerType: "touch",
      isPrimary: true,
      clientX: 200,
      clientY: 100,
    });
    dispatchTouch(
      row,
      "touchstart",
      { identifier: 1, clientX: 200, clientY: 100 },
      100,
    );
    act(() => {
      vi.advanceTimersByTime(700);
    });
    expect(screen.getByTestId("menu-state").getAttribute("data-open")).toBe(
      "true",
    );
    dispatchPointer(outsideRow, "pointermove", { x: 170, y: 100 }, 120);

    expect(onActivate).not.toHaveBeenCalled();
  });
});

import { afterEach, expect, it, vi } from "vitest";
import type { JSX } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRowMenuPress } from "@/components/epic-canvas/sidebar/use-row-menu-press";

function PressTarget(props: { readonly onPress: () => boolean }): JSX.Element {
  const handlers = useRowMenuPress({
    disabled: false,
    oneFingerOnly: true,
    onPress: props.onPress,
  });
  return <div data-testid="row" {...handlers} />;
}

function dispatchTouchEnd(
  row: HTMLElement,
  touchesRemaining: number,
): TouchEvent {
  const event = new TouchEvent("touchend", {
    bubbles: true,
    cancelable: true,
  });
  Object.defineProperty(event, "touches", {
    value: { length: touchesRemaining },
  });
  row.dispatchEvent(event);
  return event;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("cancels the browser click after a touch hold spent on the menu", async () => {
  vi.useFakeTimers();
  render(<PressTarget onPress={() => true} />);
  const row = screen.getByTestId("row");
  fireEvent.pointerDown(row, {
    pointerType: "touch",
    isPrimary: true,
    clientX: 10,
    clientY: 10,
  });
  await vi.advanceTimersByTimeAsync(700);

  const touchEnd = dispatchTouchEnd(row, 0);

  expect(touchEnd.defaultPrevented).toBe(true);
});

it("keeps a spent hold through both fingers lifting, then releases the next tap", async () => {
  vi.useFakeTimers();
  const onPress = vi.fn(() => true);
  render(<PressTarget onPress={onPress} />);
  const row = screen.getByTestId("row");
  fireEvent.pointerDown(row, {
    pointerType: "touch",
    isPrimary: true,
    clientX: 10,
    clientY: 10,
  });
  await vi.advanceTimersByTimeAsync(700);
  expect(onPress).toHaveBeenCalledTimes(1);

  expect(dispatchTouchEnd(row, 1).defaultPrevented).toBe(true);
  expect(dispatchTouchEnd(row, 0).defaultPrevented).toBe(true);

  fireEvent.pointerDown(row, {
    pointerType: "touch",
    isPrimary: true,
    clientX: 10,
    clientY: 10,
  });
  fireEvent.pointerUp(row, {
    pointerType: "touch",
    isPrimary: true,
    clientX: 10,
    clientY: 10,
  });
  expect(dispatchTouchEnd(row, 0).defaultPrevented).toBe(false);
  expect(onPress).toHaveBeenCalledTimes(1);
});

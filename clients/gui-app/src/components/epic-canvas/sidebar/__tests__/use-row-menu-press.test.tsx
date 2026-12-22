import { afterEach, expect, it, vi } from "vitest";
import type { JSX } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRowMenuPress } from "@/components/epic-canvas/sidebar/use-row-menu-press";

function PressTarget(): JSX.Element {
  const handlers = useRowMenuPress({
    disabled: false,
    oneFingerOnly: true,
    onPress: () => true,
  });
  return <div data-testid="row" {...handlers} />;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it("cancels the browser click after a touch hold spent on the menu", async () => {
  vi.useFakeTimers();
  render(<PressTarget />);
  const row = screen.getByTestId("row");
  fireEvent.pointerDown(row, {
    pointerType: "touch",
    isPrimary: true,
    clientX: 10,
    clientY: 10,
  });
  await vi.advanceTimersByTimeAsync(700);

  const touchEnd = new TouchEvent("touchend", {
    bubbles: true,
    cancelable: true,
  });
  row.dispatchEvent(touchEnd);

  expect(touchEnd.defaultPrevented).toBe(true);
});

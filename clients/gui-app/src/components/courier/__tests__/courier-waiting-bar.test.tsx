import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CourierWaitingBar } from "@/components/courier/courier-waiting-bar";
import { resetStatusAnimationClockForTests } from "@/lib/animation/status-animation-clock";

/** The global test shim answers every media query with `matches: false`. */
function stubReducedMotion(): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)",
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  }));
}

function stretch(): HTMLElement {
  const lit = screen.getByTestId("courier-waiting-bar").firstElementChild;
  if (!(lit instanceof HTMLElement)) throw new Error("expected the stretch");
  return lit;
}

function travelPercent(): number {
  const match = /^translateX\((.+)%\)$/.exec(stretch().style.transform);
  if (match === null)
    throw new Error(`no translateX: ${stretch().style.transform}`);
  return Number(match[1]);
}

beforeEach(() => {
  vi.useFakeTimers();
  resetStatusAnimationClockForTests();
});

afterEach(() => {
  cleanup();
  resetStatusAnimationClockForTests();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("CourierWaitingBar", () => {
  it("travels from the left end to the right end in one trip and back in the next", () => {
    render(<CourierWaitingBar />);
    expect(screen.getByTestId("courier-waiting-bar").dataset.motion).toBe(
      "travel",
    );
    expect(travelPercent()).toBeCloseTo(0, 5);

    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(travelPercent()).toBeCloseTo(150, 5);

    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(travelPercent()).toBeCloseTo(0, 5);
  });

  it("writes no transform and lights the whole track when motion is off", () => {
    stubReducedMotion();
    render(<CourierWaitingBar />);
    expect(screen.getByTestId("courier-waiting-bar").dataset.motion).toBe(
      "still",
    );

    act(() => {
      vi.advanceTimersByTime(1400);
    });
    expect(stretch().style.transform).toBe("");
    expect(stretch().classList.contains("w-full")).toBe(true);
  });
});

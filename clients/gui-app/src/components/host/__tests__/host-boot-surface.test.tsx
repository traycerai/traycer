import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostBootSurface } from "@/components/host/host-boot-surface";
import { resetBootWaitForTests } from "@/components/host/use-boot-wait";

function surface(testId: string) {
  return <HostBootSurface key={testId} testId={testId} />;
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

function arrivalElapsed(testId: string): string {
  return screen
    .getByTestId(testId)
    .style.getPropertyValue("--brand-arrival-elapsed");
}

beforeEach(() => {
  vi.useFakeTimers();
  resetBootWaitForTests();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("<HostBootSurface />", () => {
  it("draws only the animated mark, however long the launch takes", () => {
    render(surface("first"));

    expect(screen.getByRole("status").textContent).toBe(
      "Starting Traycer…traycer",
    );
    expect(screen.getByTestId("brand-entrance-mark-shimmer")).toBeTruthy();

    advance(60_000);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("resumes the mark's arrival when the next surface takes over", () => {
    const { rerender } = render(surface("first"));
    expect(arrivalElapsed("first")).toBe("0ms");
    advance(600);

    rerender(surface("second"));
    expect(arrivalElapsed("second")).toBe("600ms");
  });

  it("starts over for a later launch", () => {
    const { unmount } = render(surface("first"));
    advance(600);
    unmount();
    advance(5_000);

    render(surface("later"));
    expect(arrivalElapsed("later")).toBe("0ms");
  });
});

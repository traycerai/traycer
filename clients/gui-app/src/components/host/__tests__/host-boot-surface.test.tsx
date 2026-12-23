import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostBootSurface } from "@/components/host/host-boot-surface";
import { LOCAL_HOST_SLOW_START_THRESHOLD_MS } from "@/components/host/host-provisioning-controller";
import { resetBootWaitForTests } from "@/components/host/use-boot-wait";

const noop = (): void => undefined;

function surface(testId: string, onRetry: (() => void) | null) {
  return (
    <HostBootSurface
      key={testId}
      testId={testId}
      onRetry={onRetry}
      retryPending={false}
      onOpenSettings={noop}
    />
  );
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
  it("draws only the animated mark until the wait is slow, then offers Open settings", () => {
    render(surface("first", null));

    expect(screen.getByRole("status").textContent).toBe(
      "Starting Traycer…traycer",
    );
    expect(screen.getByTestId("brand-entrance-mark-shimmer")).toBeTruthy();

    advance(LOCAL_HOST_SLOW_START_THRESHOLD_MS - 1);
    expect(screen.queryByRole("button")).toBeNull();

    advance(1);
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Open settings",
    ]);
  });

  it("offers Retry and Open settings as soon as there is something to retry", () => {
    const onRetry = vi.fn();
    render(surface("first", onRetry));

    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual([
      "Retry",
      "Open settings",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("counts a hand-off to the next surface as the same wait", () => {
    const { rerender } = render(surface("first", null));
    expect(arrivalElapsed("first")).toBe("0ms");
    advance(6_000);

    rerender(surface("second", null));
    expect(arrivalElapsed("second")).toBe("6000ms");
    advance(LOCAL_HOST_SLOW_START_THRESHOLD_MS - 6_000);
    expect(screen.getByRole("button", { name: "Open settings" })).toBeTruthy();

    // Already offered, so the next surface must not take it away again.
    rerender(surface("third", null));
    expect(screen.getByRole("button", { name: "Open settings" })).toBeTruthy();
  });

  it("starts over for a later wait", () => {
    const { unmount } = render(surface("first", null));
    advance(LOCAL_HOST_SLOW_START_THRESHOLD_MS);
    unmount();
    advance(5_000);

    render(surface("later", null));
    expect(arrivalElapsed("later")).toBe("0ms");
    expect(screen.queryByRole("button")).toBeNull();
  });
});

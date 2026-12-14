import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tanstack/react-router", () => ({
  useRouter: () => ({ navigate: vi.fn() }),
}));
vi.mock("@/lib/history-navigation/use-history-nav-state", () => ({
  useHistoryNavState: () => ({ canGoBack: false }),
}));

import { OpeningProgress } from "../opening-slot";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("OpeningProgress", () => {
  it("shows access progress at 300 ms and the delayed recovery at 2000 ms", async () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    render(
      <OpeningProgress
        startedAt={performance.now()}
        status="checking"
        kind="chat"
        hasContent={false}
        retry={retry}
      />,
    );

    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(299);
    });
    expect(screen.queryByRole("status")).toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByRole("status").textContent).toBe("Checking access…");

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_699);
    });
    expect(screen.getByRole("status").textContent).toBe("Checking access…");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(screen.getByRole("status").textContent).toBe("Checking access…");
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Back" })).toBeTruthy();
  });
});

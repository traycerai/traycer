import { act, renderHook, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLoadDeadline } from "../use-load-deadline";

const BUDGET_MS = 15_000;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// The epic's single loading deadline tracks the elapsed episode. Disarming
// and waiting for the same key starts a new episode. Resetting a boolean in
// an effect would flash the old timeout for one commit.
describe("useLoadDeadline", () => {
  it("answers false before the budget elapses", () => {
    const { result } = renderHook(() => useLoadDeadline("host-1", BUDGET_MS));
    expect(result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(BUDGET_MS - 1);
    });
    expect(result.current).toBe(false);
  });

  it("fires exactly at the budget", () => {
    const { result } = renderHook(() => useLoadDeadline("host-1", BUDGET_MS));

    act(() => {
      vi.advanceTimersByTime(BUDGET_MS);
    });
    expect(result.current).toBe(true);
  });

  it("re-arms on a key change and answers false on the very first render after it - never a stale true", () => {
    const { result, rerender } = renderHook(
      ({ key }: { readonly key: string | null }) =>
        useLoadDeadline(key, BUDGET_MS),
      { initialProps: { key: "host-1" } },
    );

    act(() => {
      vi.advanceTimersByTime(BUDGET_MS);
    });
    expect(result.current).toBe(true);

    // The first render for a different key must already be clear.
    rerender({ key: "host-2" });
    expect(result.current).toBe(false);

    // And it re-arms its own budget from zero rather than inheriting any
    // elapsed time from host-1's wait.
    act(() => {
      vi.advanceTimersByTime(BUDGET_MS - 1);
    });
    expect(result.current).toBe(false);

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(true);
  });

  it("disarms on null - nothing pending, nothing to time out", () => {
    const initialProps: { readonly key: string | null } = { key: "host-1" };
    const { result, rerender } = renderHook(
      ({ key }) => useLoadDeadline(key, BUDGET_MS),
      { initialProps },
    );

    rerender({ key: null });
    act(() => {
      vi.advanceTimersByTime(BUDGET_MS);
    });
    expect(result.current).toBe(false);
  });

  it("re-arms a repeated wait for the SAME key with a fresh budget", () => {
    const initialProps: { readonly key: string | null } = { key: "host-1" };
    const { result, rerender } = renderHook(
      ({ key }) => useLoadDeadline(key, BUDGET_MS),
      { initialProps },
    );
    act(() => {
      vi.advanceTimersByTime(BUDGET_MS);
    });
    expect(result.current).toBe(true);

    // Restarting the same host after disarming also gets a fresh budget.
    rerender({ key: null });
    rerender({ key: "host-1" });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(BUDGET_MS - 1);
    });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(true);
  });

  it("clears its timer on unmount", () => {
    const { unmount } = renderHook(() => useLoadDeadline("host-1", BUDGET_MS));

    // Inspect the queue directly. React 18 can silently ignore an update
    // after unmount, so advancing a leaked timer need not throw.
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

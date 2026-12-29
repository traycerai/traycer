import { act } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";

/** Advance the query's interval without changing the window's focus. */
export function startEnvironmentListClock(): (focused: boolean) => void {
  vi.useFakeTimers();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  onTestFinished(() => {
    focus.mockRestore();
    vi.useRealTimers();
  });
  return (focused) => {
    focus.mockReturnValue(focused);
    act(() => {
      window.dispatchEvent(new Event(focused ? "focus" : "blur"));
    });
  };
}

export async function advanceEnvironmentTime(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

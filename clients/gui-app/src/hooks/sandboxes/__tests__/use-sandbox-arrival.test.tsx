import "../../../../__tests__/test-browser-apis";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSandboxArrival } from "@/hooks/sandboxes/use-sandbox-arrival";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";

const HOST_ID = "host-sbx-1";
const AWAKE_AT = 1_800_000_000_000;

function wokeWith(awakeAt: number, reached: boolean): void {
  useWokenSandboxStore.setState({
    byHostId: { [HOST_ID]: { awakeAt, reached } },
  });
}

function pass(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(AWAKE_AT);
  useWokenSandboxStore.setState({ byHostId: {} });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useSandboxArrival", () => {
  it.each([
    { reached: false, after: "late" },
    { reached: true, after: null },
  ])(
    "is connecting for two minutes, then $after with reached $reached",
    ({ reached, after }) => {
      const { result } = renderHook(() => useSandboxArrival(HOST_ID));
      act(() => wokeWith(AWAKE_AT, reached));

      pass(119_000);
      expect(result.current).toBe("connecting");
      pass(1_000);

      expect(result.current).toBe(after);
    },
  );

  it("counts from its own start for a tile opened long after the wake", () => {
    wokeWith(AWAKE_AT, false);
    pass(600_000);
    const { result } = renderHook(() => useSandboxArrival(HOST_ID));

    pass(119_000);

    expect(result.current).toBe("connecting");
  });

  it("is over for a chat opened once the app has reached the sandbox, until the next wake", () => {
    wokeWith(AWAKE_AT, true);
    const { result } = renderHook(() => useSandboxArrival(HOST_ID));
    expect(result.current).toBeNull();

    act(() => wokeWith(AWAKE_AT + 600_000, false));

    expect(result.current).toBe("connecting");
  });

  it("is over for a chat that moves to a sandbox already reached", () => {
    wokeWith(AWAKE_AT, true);
    const { result, rerender } = renderHook(
      ({ hostId }) => useSandboxArrival(hostId),
      { initialProps: { hostId: "host-sbx-2" } },
    );

    rerender({ hostId: HOST_ID });

    expect(result.current).toBeNull();
  });
});

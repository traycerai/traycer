import "../../../../__tests__/test-browser-apis";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  useReachedBeforeOpening,
  useSandboxArrival,
} from "@/hooks/sandboxes/use-sandbox-arrival";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";

const HOST_ID = "host-sbx-1";
const AWAKE_AT = 1_800_000_000_000;

function wokeWith(reached: boolean): void {
  wokeAt(AWAKE_AT, reached);
}

function wokeAt(awakeAt: number, reached: boolean): void {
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
      wokeWith(reached);
      const { result } = renderHook(() => useSandboxArrival(HOST_ID));

      pass(119_000);
      expect(result.current).toBe("connecting");
      pass(1_000);

      expect(result.current).toBe(after);
    },
  );

  it("counts from its own start for a tile opened long after the wake", () => {
    wokeWith(false);
    pass(600_000);
    const { result } = renderHook(() => useSandboxArrival(HOST_ID));

    pass(119_000);

    expect(result.current).toBe("connecting");
  });
});

describe("useReachedBeforeOpening", () => {
  it("holds for a chat opened over the session, until the next wake", () => {
    wokeWith(true);
    const { result } = renderHook(() => useReachedBeforeOpening(HOST_ID));
    expect(result.current).toBe(true);

    act(() => wokeAt(AWAKE_AT + 600_000, true));

    expect(result.current).toBe(false);
  });

  it("does not hold for a chat that was open when the session came", () => {
    wokeWith(false);
    const { result } = renderHook(() => useReachedBeforeOpening(HOST_ID));

    act(() => wokeWith(true));

    expect(result.current).toBe(false);
  });

  it("holds for a chat that moves to a sandbox already reached", () => {
    wokeWith(true);
    const { result, rerender } = renderHook(
      ({ hostId }) => useReachedBeforeOpening(hostId),
      { initialProps: { hostId: "host-sbx-2" } },
    );
    expect(result.current).toBe(false);

    rerender({ hostId: HOST_ID });

    expect(result.current).toBe(true);
  });
});

import "../../../../__tests__/test-browser-apis";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSandboxArrival } from "@/hooks/sandboxes/use-sandbox-arrival";
import { useWokenSandboxStore } from "@/stores/sandboxes/woken-sandbox-store";

const HOST_ID = "host-sbx-1";
const AWAKE_AT = 1_800_000_000_000;

function wokeWith(reached: boolean): void {
  useWokenSandboxStore.setState({
    byHostId: { [HOST_ID]: { awakeAt: AWAKE_AT, reached } },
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

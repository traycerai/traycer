import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";

const START_MS = 1_774_000_000_000;

function Reader(props: {
  readonly active: boolean;
  readonly onRender: (nowMs: number) => void;
}) {
  props.onRender(useNowMs(1_000, props.active));
  return null;
}

function advanceClock(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START_MS);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useNowMs", () => {
  it("ticks every interval while active, stops while inactive, and returns the current time on the first render after it is active again", () => {
    const seen: number[] = [];
    const onRender = (nowMs: number): void => {
      seen.push(nowMs);
    };
    const { rerender } = render(<Reader active onRender={onRender} />);
    advanceClock(1_000);
    advanceClock(1_000);
    expect(seen).toEqual([START_MS, START_MS + 1_000, START_MS + 2_000]);

    rerender(<Reader active={false} onRender={onRender} />);
    expect(vi.getTimerCount()).toBe(0);
    seen.length = 0;
    advanceClock(15_000);
    expect(seen).toEqual([]);

    rerender(<Reader active onRender={onRender} />);
    expect(new Set(seen)).toEqual(new Set([START_MS + 17_000]));

    seen.length = 0;
    advanceClock(1_000);
    advanceClock(1_000);
    expect(seen).toEqual([START_MS + 18_000, START_MS + 19_000]);
  });

  it("mounted inactive, neither ticks nor re-renders, and returns the current time on the first render after it is activated", () => {
    const seen: number[] = [];
    const onRender = (nowMs: number): void => {
      seen.push(nowMs);
    };
    const { rerender } = render(<Reader active={false} onRender={onRender} />);
    expect(vi.getTimerCount()).toBe(0);
    advanceClock(15_000);
    expect(seen).toEqual([START_MS]);

    seen.length = 0;
    rerender(<Reader active onRender={onRender} />);
    expect(new Set(seen)).toEqual(new Set([START_MS + 15_000]));

    seen.length = 0;
    advanceClock(1_000);
    expect(seen).toEqual([START_MS + 16_000]);
  });

  it("activated within an interval of the time it holds, ticks when that interval ends", () => {
    const seen: number[] = [];
    const onRender = (nowMs: number): void => {
      seen.push(nowMs);
    };
    const { rerender } = render(<Reader active={false} onRender={onRender} />);
    advanceClock(999);
    rerender(<Reader active onRender={onRender} />);
    expect(seen.at(-1)).toBe(START_MS);

    seen.length = 0;
    advanceClock(1);
    expect(seen).toEqual([START_MS + 1_000]);

    seen.length = 0;
    advanceClock(1_000);
    expect(seen).toEqual([START_MS + 2_000]);
  });
});

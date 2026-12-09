import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNowMs } from "@/components/settings/panels/host-settings-panel-hooks";
import { __setBrowserDocumentHiddenForTests } from "@/lib/dom/document-visibility";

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
  __setBrowserDocumentHiddenForTests(false);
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

describe("useNowMs, window hidden before the first tick", () => {
  const INTERVAL_MS = 30_000;

  function renderLabelClock(): number[] {
    const seen: number[] = [];
    renderHook(() => {
      seen.push(useNowMs(INTERVAL_MS, true));
    });
    seen.length = 0;
    return seen;
  }

  function setWindowHidden(hidden: boolean): void {
    act(() => {
      __setBrowserDocumentHiddenForTests(hidden);
    });
  }

  it("reads the current time as soon as the window is shown again, and ticks an interval after that", () => {
    const seen = renderLabelClock();
    advanceClock(1_000);
    setWindowHidden(true);
    advanceClock(20_000);
    expect(seen).toEqual([]);

    setWindowHidden(false);
    expect(seen).toEqual([START_MS + 21_000]);

    seen.length = 0;
    advanceClock(INTERVAL_MS - 1);
    expect(seen).toEqual([]);
    advanceClock(1);
    expect(seen).toEqual([START_MS + 51_000]);
  });

  it("does not tick while hidden past the first tick's time, and ticks once on show", () => {
    const seen = renderLabelClock();
    advanceClock(1_000);
    setWindowHidden(true);
    advanceClock(44_000);
    expect(seen).toEqual([]);

    setWindowHidden(false);
    expect(seen).toEqual([START_MS + 45_000]);
  });
});

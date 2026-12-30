import "../../../../__tests__/test-browser-apis";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import type { OrdinalRange } from "@/stores/chats/transcript-window";
import { useVisibleRangeReports } from "../use-visible-range-reports";

afterEach(cleanup);

const one = { fromOrdinal: 100, toOrdinal: 110 };
const two = { fromOrdinal: 300, toOrdinal: 310 };

function transcript() {
  const scope = {};
  const sent: (OrdinalRange | null)[] = [];
  const onChange = (range: OrdinalRange | null) => {
    sent.push(range);
  };
  let window = { epoch: 1, skeleton: {}, spans: {}, records: {} };
  const pane = () => {
    const { result, unmount } = renderHook(() =>
      useVisibleRangeReports(scope, onChange),
    );
    return {
      close: unmount,
      report: (range: OrdinalRange | null) => result.current.report(range),
      redraw: (range: OrdinalRange | null) =>
        result.current.reportHeld(range && { ...range }, window),
    };
  };
  return {
    pane,
    take: () => sent.splice(0),
    // A report leaves a new window behind, with the same rows in it.
    change: (parts: Partial<typeof window> & { turnLayout?: object }) => {
      window = { ...window, ...parts };
    },
  };
}

function twoHeldPanes() {
  const { pane, take, change } = transcript();
  const left = pane();
  const right = pane();
  const redraw = () => {
    change({});
    left.redraw(one);
    right.redraw(two);
    return take();
  };
  redraw();
  return { left, right, take, change, redraw };
}

it("lets two held panes answer each other once", () => {
  const { redraw } = twoHeldPanes();
  expect(redraw()).toEqual([one, two]);
  // The store has this one already, so it redraws no pane.
  expect(redraw()).toEqual([two]);
  expect(redraw()).toEqual([two]);
});

it("lets a held pane ask again after each report of a pane that moves", () => {
  const { pane, take } = transcript();
  const held = pane();
  const moving = pane();
  held.redraw(one);
  for (let step = 0; step < 3; step++) {
    moving.report(two);
    held.redraw(one);
    held.redraw(one);
  }
  expect(take()).toEqual([one, two, one, one, two, one, one, two, one, one]);
});

it.each([
  ["rows of the index", {}, { spans: {} }],
  ["rows of a turn index", { turnLayout: {} }, { records: {} }],
  ["the index", {}, { skeleton: {} }],
] as const)(
  "lets both held panes ask again once %s change",
  (_, line, next) => {
    const { change, redraw } = twoHeldPanes();
    change(line);
    redraw();
    redraw();
    expect(redraw()).toEqual([two]);
    change(next);
    expect(redraw()).toEqual([one, two]);
  },
);

it("lets a held pane ask again once the other's read ahead changes", () => {
  const { left, right, take, redraw } = twoHeldPanes();
  redraw();
  redraw();
  const ahead = { ...two, readAheadFrom: 260 };
  right.redraw(ahead);
  left.redraw(one);
  expect(take()).toEqual([ahead, one]);
});

it("lets a held pane ask again once the other moves", () => {
  const { left, right, take, redraw } = twoHeldPanes();
  redraw();
  redraw();
  const moved = { fromOrdinal: 200, toOrdinal: 210 };
  right.report(moved);
  left.redraw(one);
  expect(take()).toEqual([moved, one]);
});

it("lets a held pane ask again once the other closes", () => {
  const { left, right, take, redraw } = twoHeldPanes();
  redraw();
  expect(redraw()).toEqual([two]);
  right.close();
  left.redraw(one);
  expect(take()).toEqual([one]);
});

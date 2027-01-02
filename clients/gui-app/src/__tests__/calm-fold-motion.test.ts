import { expect, test } from "vitest";
import {
  checkArrival,
  settledEnd,
  unexplainedStep,
} from "../../browser-tests/support/calm-fold-motion";

// Extracted from the forced 519 → 98 opening and the first typed draft's
// completion. A matching prefix adjustment alone cannot prove follow.
test("rejects a stranded end and a completion written by ordinary follow", () => {
  const before = {
    top: 15428,
    maxTop: 15492,
    prefix: 15760,
    upperRowTop: 332,
    upperHeight: 60,
    steerTop: 392,
  };
  const after = {
    ...before,
    top: 2108,
    maxTop: 2108,
    prefix: 2380,
    upperRowTop: 272,
    steerTop: 332,
  };
  const list = {
    frame: 31,
    order: 0,
    source: "list",
    path: "scrollAdjustBy",
    from: 15428,
    to: 2048,
  };
  const follow = {
    frame: 31,
    order: 1,
    source: "app",
    path: "issue",
    from: 2048,
    to: 2108,
  };
  expect(unexplainedStep(before, after, [list, follow])).toBe("end reissue");
  expect(unexplainedStep(before, after, [{ ...list, to: 2045 }])).toBe(
    "list remainder",
  );
  expect(settledEnd({ top: 17222, maxTop: 17643 })).toBe(false);
});

test("only the running command can settle its indicator or round the end before shrink", () => {
  const first = {
    frameTime: 16,
    sampledAt: 18,
    frame: 2,
    top: 15427,
    maxTop: 15480,
    end: 53,
    prefix: 15760,
    upperRowTop: 333,
    upperHeight: 124,
    liveHeight: 64,
    steerTop: 457,
    indicator: 52,
    endInset: "0px",
    rowKeys: [],
  };
  const paid = {
    ...first,
    frame: 3,
    top: 15480,
    end: 0,
    upperRowTop: 280,
    steerTop: 404,
  };
  const write = {
    frame: 2,
    order: 0,
    source: "app",
    path: "issue",
    from: first.top,
    to: paid.top,
  };
  const rounded = {
    ...first,
    top: 15481,
    maxTop: 15481,
    end: 0,
    upperRowTop: 279,
    steerTop: 403,
  };
  const list = {
    ...write,
    from: rounded.top,
    source: "list",
    path: "scrollToEnd",
  };
  const short = {
    ...first,
    top: 15479,
    end: 1,
    upperRowTop: 281,
    steerTop: 405,
  };
  const settle = { ...list, from: short.top };
  const running = { firstSteer: 1, runningWrites: 1 };
  const carried = { firstSteer: 1, runningWrites: 0 };
  const twice = { firstSteer: 1, runningWrites: 2 };
  expect(checkArrival("webkit", [short, paid], [settle], running)).toEqual([
    short,
    paid,
  ]);
  expect(() =>
    checkArrival("webkit", [short, paid], [settle], carried),
  ).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [short, paid],
      [{ ...settle, source: "app" }],
      running,
    ),
  ).toThrow();
  const frames = [rounded, paid];
  expect(checkArrival("webkit", frames, [list], running)).toEqual(frames);
  expect(() => checkArrival("webkit", frames, [list], carried)).toThrow();
  expect(() => checkArrival("webkit", frames, [list, list], twice)).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [rounded, { ...paid, maxTop: 15481 }],
      [list],
      running,
    ),
  ).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [rounded, { ...paid, liveHeight: 63 }],
      [list],
      running,
    ),
  ).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [{ ...rounded, top: 15482, maxTop: 15482 }, paid],
      [{ ...list, from: 15482 }],
      running,
    ),
  ).toThrow();
  const dock = { ...paid, frame: 2, indicator: 36, endInset: "130px" };
  const next = { ...short, frame: 3, indicator: 36, endInset: "130px" };
  const reissue = { ...list, from: dock.top, to: next.top };
  const docked = [dock, next];
  expect(() => checkArrival("chromium", docked, [reissue], running)).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      docked,
      [reissue, { ...reissue, from: next.top }],
      twice,
    ),
  ).toThrow();
  expect(checkArrival("webkit", docked, [reissue], running)).toEqual(docked);
  expect(() => checkArrival("webkit", docked, [reissue], carried)).toThrow();
  expect(() =>
    checkArrival("webkit", docked, [reissue, reissue], twice),
  ).toThrow();
  expect(() =>
    checkArrival("webkit", docked, [{ ...reissue, source: "app" }], running),
  ).toThrow();
  for (const change of [
    { endInset: "0px" },
    { indicator: 52 },
    { maxTop: next.maxTop + 1 },
    { liveHeight: 63 },
  ]) {
    expect(() =>
      checkArrival(
        "webkit",
        [dock, { ...next, ...change }],
        [reissue],
        running,
      ),
    ).toThrow();
  }
  const seen = [first, paid];
  expect(checkArrival("webkit", seen, [write], running)).toEqual([paid]);
  expect(() => checkArrival("webkit", seen, [write], carried)).toThrow();
  expect(() => checkArrival("webkit", seen, [write, write], twice)).toThrow();
  expect(() =>
    checkArrival("webkit", seen, [{ ...write, to: 15479 }], running),
  ).toThrow();
  expect(() =>
    checkArrival("webkit", seen, [{ ...write, source: "list" }], running),
  ).toThrow();
  expect(() =>
    checkArrival(
      "webkit",
      [first, { ...paid, liveHeight: 63 }],
      [write],
      running,
    ),
  ).toThrow();
});

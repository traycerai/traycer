import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import type { LegendListReaderAnchor } from "@legendapp/list/react";

import { isRecord } from "@/lib/editor/prosemirror-json";

/**
 * `patches/@legendapp%2Flist@<version>.patch` makes the web build's scroll
 * adjustments absolute writes. iOS WebKit applies a relative `scrollBy` twice
 * (the synchronous move, then the same delta again on the next scroll event),
 * so every `maintainVisibleContentPosition` compensation issued while a row
 * above the viewport is measured during a touch fling landed doubled, and the
 * library re-requested it: a flick through the chat transcript on the phone
 * bounced by whole screens. An absolute `scrollTo` lands once on every engine.
 *
 * `patchedDependencies` is keyed by the exact package version, so a bump of
 * the list silently drops the patch. This reads the installed web build, not
 * the patch file, so what it certifies is the code the renderer loads.
 */

interface SizedItem {
  type: string;
}

interface AverageEntry {
  avg: number;
  num: number;
}

/**
 * `updateOneItemSize` of the installed build, evaluated on its own: it is not
 * exported, and the two helpers it calls (`getItemSize`, `setSize`) are
 * stubbed, so what runs is the build's own averaging. The list state is a
 * proxy that answers a field the build adds to it (the patch records which
 * type each key's measurement is averaged under) with an empty map, as the
 * list's state creation does.
 */
function loadUpdateOneItemSize(
  source: string,
): (
  ctx: unknown,
  itemKey: string,
  sizeObj: { height: number; width: number },
  resolvedMeasurementItem: undefined,
) => unknown {
  const start = source.indexOf("function updateOneItemSize(");
  const end = source.indexOf("\n}\n", start);
  if (start === -1 || end === -1) {
    throw new Error("updateOneItemSize is not in the installed build");
  }
  const body = source.slice(start, end + 2);
  const factory: unknown = runInNewContext(
    `(function (getItemSize, setSize, noteReaderAnchorReplacement) { ${body}\n return updateOneItemSize; })`,
    {},
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const updateOneItemSize: unknown = Reflect.apply(factory, undefined, [
    () => 0,
    () => undefined,
    () => undefined,
  ]);
  if (typeof updateOneItemSize !== "function") {
    throw new Error("no updateOneItemSize");
  }
  return (ctx, itemKey, sizeObj, resolvedMeasurementItem) => {
    const result: unknown = Reflect.apply(updateOneItemSize, undefined, [
      ctx,
      itemKey,
      sizeObj,
      resolvedMeasurementItem,
    ]);
    return result;
  };
}

interface BatchState {
  itemTypeChangedInBatch: Set<string>;
  itemFirstMeasuredInBatch: Set<string>;
  mvcpDeferredFirstMeasured: Set<string> | undefined;
  scheduledWork: { has: (key: string) => boolean };
  mvcpDeferredReplaced: Set<string> | undefined;
  userScrollAnchorReset: undefined;
}

interface FlushCalls {
  readonly recalculated: Array<unknown>;
  readonly anchoredEndSpace: Array<unknown>;
  readonly maintainedAtEnd: Array<unknown>;
}

/**
 * `flushItemSizeUpdates` of the installed build, evaluated the way
 * `updateOneItemSize` is: sliced out of the source and run on its own, with
 * the three functions it calls stubbed to record that they ran.
 */
function loadFlushItemSizeUpdates(source: string): {
  readonly flush: (ctx: unknown, result: object) => void;
  readonly calls: FlushCalls;
} {
  const start = source.indexOf("function flushItemSizeUpdates(");
  const end = source.indexOf("\n}\n", start);
  if (start === -1 || end === -1) {
    throw new Error("flushItemSizeUpdates is not in the installed build");
  }
  const body = source.slice(start, end + 2);
  const calls: FlushCalls = {
    recalculated: [],
    anchoredEndSpace: [],
    maintainedAtEnd: [],
  };
  const factory: unknown = runInNewContext(
    `(function (runOrScheduleMVCPRecalculate, maybeUpdateAnchoredEndSpace, doMaintainScrollAtEnd) { ${body}\n return flushItemSizeUpdates; })`,
    {},
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const flushItemSizeUpdates: unknown = Reflect.apply(factory, undefined, [
    (...args: unknown[]) => calls.recalculated.push(args),
    (...args: unknown[]) => calls.anchoredEndSpace.push(args),
    (...args: unknown[]) => calls.maintainedAtEnd.push(args),
  ]);
  if (typeof flushItemSizeUpdates !== "function") {
    throw new Error("no flushItemSizeUpdates");
  }
  return {
    flush: (ctx, result) => {
      Reflect.apply(flushItemSizeUpdates, undefined, [ctx, result]);
    },
    calls,
  };
}

/** The installed `getReaderAnchor`, for a list with no command, deferred pass
 *  or first paint holding the view. */
function loadGetReaderAnchor(source: string): (ctx: object) => unknown {
  const bodies = ["readerAnchorHasOtherOwner", "getReaderAnchor"]
    .map((name) => sliceFunction(source, name))
    .join("\n");
  const factory: unknown = runInNewContext(
    `(function (hasActiveInitialScroll, peek$) { ${bodies}\n return getReaderAnchor; })`,
    {},
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const getReaderAnchor: unknown = Reflect.apply(factory, undefined, [
    () => false,
    () => true,
  ]);
  if (typeof getReaderAnchor !== "function") {
    throw new Error("no getReaderAnchor");
  }
  return (ctx): unknown => Reflect.apply(getReaderAnchor, undefined, [ctx]);
}

/** The installed `canReaderAnchorOwnFirstPaint`, with the helpers it
 *  calls from the same build. */
function loadCanOwnFirstPaint(
  source: string,
): (ctx: object, anchor: object) => unknown {
  const bodies = [
    "isReaderAnchorUsable",
    "canTransferFirstPaint",
    "readerAnchorCandidateSurvives",
    "canReaderAnchorOwnFirstPaint",
  ].map((name) => {
    const start = source.indexOf(`function ${name}(`);
    const end = source.indexOf("\n}\n", start);
    if (start === -1 || end === -1) {
      throw new Error(`${name} is not in the installed build`);
    }
    return source.slice(start, end + 2);
  });
  const canOwn: unknown = runInNewContext(
    `${bodies.join("\n")}\n canReaderAnchorOwnFirstPaint;`,
    { Set },
  );
  if (typeof canOwn !== "function") throw new Error("no function");
  return (ctx, anchor): unknown =>
    Reflect.apply(canOwn, undefined, [ctx, anchor]);
}

/** Runs the installed measurement entry point with its surrounding scheduling
 * and averaging boundaries stubbed; sizesKnown still changes between reports. */
function loadApplyItemSize(source: string): {
  apply: (
    ctx: unknown,
    key: string,
    height: number,
    measuredCross: number | undefined,
  ) => void;
  measure: (ctx: unknown) => void;
  observe: (params: unknown) => void;
} {
  const body = sliceFunction(source, "applyItemSize");
  const coordinator = [
    "updateItemSizesBatch",
    "mergeItemSizeUpdateResult",
    "measureContainersInLayoutEffect",
    "processContainerLayout",
    ...(source.includes("function readMeasuredListCross(")
      ? ["readMeasuredListCross"]
      : []),
  ]
    .map((name) => sliceFunction(source, name))
    .join("\n");
  const factory: unknown = runInNewContext(`(function (updateOneItemSize) {
    const isItemSizeOscillating = () => false;
    const updateOtherAxisSizeIfNeeded = () => {};
    const roundSize = (size) => size;
    const setContainerLayoutBaseline = () => {};
    const updateItemSizes = (ctx, measurement) => updateItemSizesBatch(ctx, [measurement]);
    const isInMVCPActiveMode = () => true;
    const cancelWebShrinkMeasurement = () => {};
    const flushItemSizeUpdates = () => {};
    const resolveContainerItemMetadata = () => undefined;
    const peek$ = (ctx, field) => ctx.signals.get(field);
    ${moduleVar(source, "CROSS_WIDTH_CHANGE_PX")}
    ${body}
    ${coordinator}
    return { apply: applyItemSize, measure: measureContainersInLayoutEffect, observe: processContainerLayout };
  })`);
  if (typeof factory !== "function") throw new Error("no factory");
  const functions: unknown = Reflect.apply(factory, undefined, [
    (
      ctx: {
        state: {
          sizesKnown: Map<string, number>;
          fixtureEstimates?: Map<string, number>;
        };
      },
      key: string,
      size: { height: number },
    ) => {
      const before =
        ctx.state.sizesKnown.get(key) ?? ctx.state.fixtureEstimates?.get(key);
      const rounded = Math.round(size.height);
      ctx.state.sizesKnown.set(key, rounded);
      return rounded - (before ?? 0);
    },
  ]);
  if (!isRecord(functions)) throw new Error("no measurement functions");
  const { apply, measure, observe } = functions;
  if (
    typeof apply !== "function" ||
    typeof measure !== "function" ||
    typeof observe !== "function"
  ) {
    throw new Error("no measurement functions");
  }
  return {
    apply: (ctx, key, height, measuredCross) => {
      Reflect.apply(apply, undefined, [
        ctx,
        key,
        { height, width: 300 },
        undefined,
        measuredCross,
      ]);
    },
    measure: (ctx) => {
      Reflect.apply(measure, undefined, [ctx]);
    },
    observe: (params) => {
      Reflect.apply(observe, undefined, [params]);
    },
  };
}

/** The installed measurement path from `applyItemSize` down to the record of
 *  which reader-anchor keys were replaced, with the layout around it stubbed. */
function loadMeasureForReaderAnchor(
  source: string,
): (ctx: object, key: string, height: number) => void {
  const bodies = [
    "isReaderAnchorUsable",
    "noteReaderAnchorReplacement",
    "updateOneItemSize",
    "applyItemSize",
  ].map((name) => sliceFunction(source, name));
  const apply: unknown = runInNewContext(
    `const getItemSize = (ctx, key) => ctx.state.sizesKnown.get(key);
    const setSize = () => {};
    const requestEdgeAnchorRetake = () => {};
    const isItemSizeOscillating = () => false;
    const updateOtherAxisSizeIfNeeded = () => {};
    const roundSize = (size) => size;
    const checkAllSizesKnown = () => true;
    ${moduleVar(source, "CROSS_WIDTH_CHANGE_PX")}
    ${bodies.join("\n")}
    applyItemSize;`,
    { Set, Map },
  );
  if (typeof apply !== "function") throw new Error("no applyItemSize");
  return (ctx, key, height) => {
    Reflect.apply(apply, undefined, [ctx, key, { height, width: 300 }]);
  };
}

interface ReplacedRowHold {
  readonly scroller: { scrollTop: number };
  /** The rows' positions, "a" then "b"; a test moves them for a reflow. */
  readonly positions: number[];
  readonly reports: unknown[];
  readonly hold: () => unknown;
}

/**
 * The installed `holdReaderAnchor`, with the candidate and report helpers of
 * the same build, holding generation 1 of an anchor whose first row ("a") a
 * load replaced at a new height and whose second ("b") is held in its place.
 * The scroller, its writer and the anchor's ownership are stubbed: the first
 * write lands a pixel past its target, which the hold accepts as landed, and
 * `readA` is row "a"'s node resolver, given the retirement of the anchor.
 */
function replacedRowHold(
  source: string,
  readA: (retire: () => void) => null,
): ReplacedRowHold {
  const bodies = [
    "readerAnchorCandidateSurvives",
    "readerAnchorScreenOffset",
    "rebaseReplacedReaderAnchorCandidates",
    "getReaderAnchorOffsetInRow",
    "rowExtent",
    "getUncommittedGrowth",
    "getReaderAnchorHoldReach",
    "reportReaderAnchorHeld",
    "holdReaderAnchor",
  ].map((name) => sliceFunction(source, name));
  const reports: unknown[] = [];
  const scroller = {
    scrollTop: 497,
    scrollHeight: 5000,
    clientHeight: 700,
    dispatchEvent: (event: unknown): boolean => {
      reports.push(isRecord(event) ? event.detail : undefined);
      return true;
    },
  };
  const positions = [480, 1000];
  const state = {
    indexByKey: new Map([
      ["a", 0],
      ["b", 1],
    ]),
    positions,
    containerItemKeys: new Map<string, number>(),
    readerAnchorReplaced: { generation: 1, keys: new Set(["a"]) },
    readerAnchorFence: undefined as number | undefined,
  };
  const retire = (): void => {
    state.readerAnchorFence = 1;
  };
  const anchor = {
    generation: 1,
    candidates: [
      {
        key: "a",
        captureKey: "a",
        node: () => readA(retire),
        offsetInRow: 0,
        screenOffset: -20,
      },
      {
        key: "b",
        captureKey: "b",
        node: null,
        offsetInRow: 0,
        screenOffset: 500,
      },
    ],
  };
  const hold: unknown = runInNewContext(
    `let overshoot = 1;
    const getReaderAnchorScroller = () => scroller;
    const getStartOffsetAdjustment = () => 0;
    const getReaderAnchor = (ctx) =>
      ctx.state.readerAnchorFence === undefined ? anchor : undefined;
    const readerAnchorPassHasSameOwner = () => true;
    const observeReaderAnchorRange = () => {};
    const getReaderAnchorReach = (ctx, node) => node.scrollHeight - node.clientHeight;
    const peek$ = () => 0;
    const requestAdjust = (ctx, diff) => {
      scroller.scrollTop += diff + overshoot;
      overshoot = 0;
    };
    const isReaderAnchorRangePending = () => false;
    const announcesScrollerMoves = () => true;
    class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init.detail;
      }
    }
    ${bodies.join("\n")}
    holdReaderAnchor;`,
    { Set, Map, scroller, anchor },
  );
  if (typeof hold !== "function") throw new Error("no holdReaderAnchor");
  return {
    scroller,
    positions,
    reports,
    hold: () => {
      const held: unknown = Reflect.apply(hold, undefined, [
        { state },
        anchor,
        false,
        {},
      ]);
      return held;
    },
  };
}

/** Run the installed container commit and imperative reserve setter together.
 * CSSOM can serialize both 15869.200227 and 15869.203386 as "15869.2px".
 * Keep the actual assigned number so the getter cannot mask the discrepancy.
 */
function loadReserveBox(source: string) {
  const start = source.indexOf(
    "  const [otherAxisSize, readyToRender, totalSize, pending, floor]",
  );
  const render = source.slice(
    start,
    source.indexOf("  if (!isVisible) {", start),
  );
  const setter = source.slice(
    source.indexOf("    setRowReserve: ("),
    source.indexOf("    // Generic cancellation also"),
  );
  const install: unknown = runInNewContext(`
    const state = { props: {}, touchScroll: { touching: true } }, ctx = {state};
    let value = 0, assigned;
    const box = { style: {
      get height() { return Number(assigned.toPrecision(6)) + "px"; },
      set height(px) { assigned = parseFloat(px); }
    }};
    const ref = {current:box};
    const peek$ = () => value, set$ = (_, key, size) => { value = size; };
    const cleanups = [];
    const useLayoutEffect = fn => { const cleanup = fn(); if (cleanup) cleanups.push(cleanup); };
    const React3 = {useLayoutEffect, useInsertionEffect:useLayoutEffect};
    const checkThresholds = () => {}, useDOMOrder = () => {};
    const freshDataTransitionEpoch = 0, useFreshDataTransitionVisibility = () => true;
    const horizontal = false;
    const unmount = () => cleanups.splice(0).forEach(fn => fn());
    ({
      commit(total, held) {
        unmount();
        const useArr$ = () => [0,true,total,-held,value];
        ${render}
        assigned = style.height;
        return assigned;
      },
      write(size) {
        ({${setter}}).setRowReserve(size);
        return assigned;
      },
      replace() { ctx.state = {}; },
      unmount
    })`);
  return install as {
    commit: (total: number, held: number) => number;
    write: (size: number) => number | undefined;
    replace: () => void;
    unmount: () => void;
  };
}

/** Runs the actual pass selection and observes its resulting adjustment. */
function loadPrepareEdgePass(source: string): {
  prepare: (ctx: unknown) => (() => void) | undefined;
  adjustments: number[];
  adjust: (ctx: unknown, mutate: () => void, header: number) => void;
  record: (ctx: unknown, before: number) => void;
  report: (ctx: unknown) => void;
} {
  const landing = source.slice(
    source.indexOf("    recordRowLanding: (before) => {"),
    source.indexOf("    setRowReserve: ("),
  );
  const stale = source.includes("function claimStaleEdgeAnchorRow(")
    ? sliceFunction(source, "claimStaleEdgeAnchorRow")
    : "function claimStaleEdgeAnchorRow() { return false; }";
  const body = [
    "edgeAnchorHead",
    "getEdgeAnchorRowRect",
    "claimEdgeAnchorRow",
    "measureEdgeAnchorShift",
    "prepareMVCP",
  ]
    .map((name) => sliceFunction(source, name))
    .join("\n");
  const factory: unknown = runInNewContext(
    `(function (adjustments) {
    ${sliceFunction(source, "deferredSizePassWaits")}
    ${sliceFunction(source, "resolveAnchorLock").replace("function resolveAnchorLock(", "function installedResolveAnchorLock(")}
    const resolveAnchorLock = (state, enabled, mvcpData, now, effect) => state.useInstalledLockResolver
      ? installedResolveAnchorLock(state, enabled, mvcpData, now, effect)
      : state.mvcpAnchorLock;
    const getStartOffsetAdjustment = (ctx) => ctx.startOffset ?? 0;
    ${sliceFunction(source, "commandHoldingScroller")}
    ${sliceFunction(source, "commandPlacedAtItsTarget")}
    ${sliceFunction(source, "getId")}
    ${sliceFunction(source, "getItemSize")}
    const getContentSize = (ctx) => ctx.contentSize ?? 10000;
    const EDGE_POSITION_EPSILON = 1;
    const releaseAnchorLockForReaderScroll = (ctx, _, pixels) => ctx.readerTravel.push(pixels);
    const beginReachedEdgeUserScroll = () => undefined;
    ${sliceFunction(source, "resolvePendingNativeMVCPAdjust")}
    const getScrollVelocity = () => 0;
    const updateAdaptiveRender = () => {};
    ${sliceFunction(source, "hasActiveMVCPAnchorLock")}
    ${sliceFunction(source, "isInMVCPActiveMode")}
    ${sliceFunction(source, "updateScroll")}
    const Platform = { OS: "web" };
    ${sliceFunction(source, "isEndScrollTarget")}
    ${sliceFunction(source, "getReaderAnchorScroller")}
    ${sliceFunction(source, "clampScrollOffset")}
    ${sliceFunction(source, "liveSizeAdjustBase")}
    ${sliceFunction(source, "accountListMove")}
    ${sliceFunction(source, "requestAdjust").replace("function requestAdjust(", "function installedAdjust(")}
    ${moduleVar(source, "MVCP_ANCHOR_LOCK_TTL_MS")}
    ${moduleVar(source, "MVCP_ANCHOR_LOCK_QUIET_PASSES_TO_RELEASE")}
    ${sliceFunction(source, "updateAnchorLock")}
    ${sliceFunction(source, "shouldQueueNativeMVCPAdjust")}
    ${moduleVar(source, "MVCP_POSITION_EPSILON")}
    const peek$ = (ctx, signal) => signal === "readyToRender" ? true : ctx[signal];
    const requestAdjust = (ctx, ...args) => ctx.scroller
      ? installedAdjust(ctx, ...args) : adjustments.push(args[0]);
    const requestEdgeAnchorRetake = () => {};
    ${moduleVar(source, "CROSS_WIDTH_CHANGE_PX")}
    ${stale}
    ${body}
    return (ctx, mode, before) => {
      const state = ctx.state;
      if (mode === "report") return updateScroll(ctx, ctx.scroller.scrollTop, false, {fromNativeScrollEvent:true, preserveDeferredEdge:true});
      if (mode === "record") return ({${landing}}).recordRowLanding(before);
      return prepareMVCP(ctx, mode);
    };
  })`,
    { Date: { now: () => 1000 } },
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const adjustments: number[] = [];
  const prepare: unknown = Reflect.apply(factory, undefined, [adjustments]);
  if (typeof prepare !== "function") throw new Error("no prepareMVCP");
  return {
    adjustments,
    report: (ctx) => {
      Reflect.apply(prepare, undefined, [ctx, "report"]);
    },
    record: (ctx, before) => {
      Reflect.apply(prepare, undefined, [ctx, "record", before]);
    },
    adjust: (ctx, mutate, header) => {
      const pass: unknown = Reflect.apply(prepare, undefined, [ctx, true]);
      if (typeof pass !== "function") throw new Error("missing anchor");
      mutate();
      Reflect.apply(pass, undefined, [header]);
    },
    prepare: (ctx) => {
      const pass: unknown = Reflect.apply(prepare, undefined, [ctx, false]);
      if (typeof pass !== "function") return undefined;
      return () => {
        Reflect.apply(pass, undefined, []);
      };
    },
  };
}

/** Drives the installed re-take scheduler, using real guards and edge capture. */
function loadRetakeScheduler(
  source: string,
  now: () => number,
): {
  cancelScroll: (ctx: unknown) => void;
  request: (ctx: unknown, anchor: unknown) => void;
  reset: (ctx: unknown) => void;
  record: (ctx: unknown) => void;
} {
  const body = [
    "deferredSizePassWaits",
    "commandPlacedAtItsTarget",
    "commandHoldingScroller",
    "peek$",
    "findEdgeContainer",
    "findEdgeElement",
    "findEdgeChild",
    "edgeAnchorHead",
    "getEdgeAnchorRowRect",
    "isEdgeAnchorAtEdge",
    "recordEdgeAnchor",
    "readMeasuredListCross",
    "clearEdgeAnchorRetake",
    "scheduleEdgeAnchorRetake",
    "requestEdgeAnchorRetake",
    "invalidateEdgeAnchorRetake",
    "checkResetContainers",
  ]
    .map((name) => sliceFunction(source, name))
    .join("\n");
  const cancelStart = source.indexOf("    cancelPendingScroll: () => {");
  const cancelEnd = source.indexOf("\n    },", cancelStart);
  const cancelBody = source.slice(cancelStart, cancelEnd + 6);
  const factory: unknown = runInNewContext(
    `(function () {
    const invalidateContainerFixedItemSizes = () => {};
    const calculateItemsInView = () => {};
    const checkThresholds = () => {};
    ${body}
    const cancelScroll = (ctx) => {
      const state = ctx.state;
      return ({ ${cancelBody} }).cancelPendingScroll();
    };
    return [requestEdgeAnchorRetake, checkResetContainers, recordEdgeAnchor, cancelScroll];
  })`,
    { Date: { now } },
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const handlers: unknown = Reflect.apply(factory, undefined, []);
  if (!Array.isArray(handlers)) throw new Error("no edge anchor handlers");
  const request: unknown = handlers[0];
  const reset: unknown = handlers[1];
  const record: unknown = handlers[2];
  const cancelScroll: unknown = handlers[3];
  if (
    typeof cancelScroll !== "function" ||
    typeof request !== "function" ||
    typeof reset !== "function" ||
    typeof record !== "function"
  ) {
    throw new Error("missing edge anchor handler");
  }
  return {
    cancelScroll: (ctx) => {
      Reflect.apply(cancelScroll, undefined, [ctx]);
    },
    record: (ctx) => {
      Reflect.apply(record, undefined, [ctx]);
    },
    request: (ctx, anchor) => {
      Reflect.apply(request, undefined, [ctx, anchor]);
    },
    reset: (ctx) => {
      Reflect.apply(reset, undefined, [ctx, [], { didColumnsChange: true }]);
    },
  };
}

interface AnnouncedMove {
  readonly from: number;
  readonly fromEnd: number;
  readonly to: number;
  readonly intended: number;
  // What moved the view: "offset" for a write of the offset itself, which
  // carried the content with it, and "range" for one that moved the view only
  // by taking away the end it rested on, which moved no content at all. A
  // consumer needs it to know whether its content-relative references have
  // already netted the move out.
  readonly cause: "offset" | "range";
}

interface ClampingScroller {
  scrollHeight: number;
  clientHeight: number;
  scrollTop: number;
  dispatchEvent: (event: CustomEvent<AnnouncedMove>) => boolean;
}

/**
 * A scroll node whose `scrollTop` jsdom does not clamp on its own: reading it
 * back clamps to the live range, as a real scroller's does the instant a
 * write (the test's own `write`, standing in for the pad restore) shrinks
 * `scrollHeight` out from under the stored offset.
 *
 * The clamp sticks, as the browser's does: it moves the offset the scroller
 * holds, so growing the range afterwards leaves the view where the clamp put
 * it rather than springing it back. The whole defect this patch fixes lives
 * on that: the restore's clamp and a commit that regrows the end land in one
 * frame, and the view stays down at the clamp while the end goes back up.
 */
function makeClampingScroller(initial: {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}): { scroller: ClampingScroller; announcements: AnnouncedMove[] } {
  let storedScrollTop = initial.scrollTop;
  const announcements: AnnouncedMove[] = [];
  const scroller: ClampingScroller = {
    scrollHeight: initial.scrollHeight,
    clientHeight: initial.clientHeight,
    get scrollTop(): number {
      storedScrollTop = Math.max(
        0,
        Math.min(
          storedScrollTop,
          scroller.scrollHeight - scroller.clientHeight,
        ),
      );
      return storedScrollTop;
    },
    set scrollTop(value: number) {
      storedScrollTop = value;
    },
    dispatchEvent(event: CustomEvent<AnnouncedMove>): boolean {
      announcements.push(event.detail);
      return true;
    },
  };
  return { scroller, announcements };
}

/**
 * `moveScrollerByRangeAnnounced` of the installed build, evaluated on its
 * own along with the two helpers it calls (`announcesScrollerMoves`,
 * `announceScrollerMove`) and the unrelated `moveScrollerAnnounced` the same
 * slice carries - the function is not exported, so there is nothing to
 * import. A bare vm context defines no DOM globals, so `CustomEvent` is
 * supplied as a factory argument; `window` is left undefined, which is what
 * lets `announcesScrollerMoves` see the fake scroller as "not window", as it
 * would in a browser.
 */
function loadMoveScrollerByRangeAnnounced(
  source: string,
): (target: ClampingScroller, write: () => void) => void {
  const start = source.indexOf("function announcesScrollerMoves(");
  const end = source.indexOf("function scrollAdjustBy(", start);
  if (start === -1 || end === -1) {
    throw new Error(
      "the announced-move helpers are not in the installed build",
    );
  }
  const body = source.slice(start, end);
  const factory: unknown = runInNewContext(
    `(function (CustomEvent) { ${body}\n return moveScrollerByRangeAnnounced; })`,
    {},
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const moveScrollerByRangeAnnounced: unknown = Reflect.apply(
    factory,
    undefined,
    [CustomEvent],
  );
  if (typeof moveScrollerByRangeAnnounced !== "function") {
    throw new Error("no moveScrollerByRangeAnnounced");
  }
  return (target, write) => {
    Reflect.apply(moveScrollerByRangeAnnounced, undefined, [target, write]);
  };
}

/**
 * Run the installed temporary padding calculation. The measured content
 * size already includes previous shortfalls from the current frame.
 */
function loadEndPad(source: string) {
  const start = source.indexOf(
    "            const pad = (ctx.state.scrollAdjustPadPx",
  );
  const body = source.slice(
    start,
    source.indexOf("            void contentNode.offsetHeight;", start),
  );
  const compute: unknown = runInNewContext(`
    ({nextScroll, viewportSize, totalSize, applied, previousPaddingEnd = ""}) => {
      const ctx = {state: {scrollAdjustPadPx: applied}};
      const contentNode = { style: {} };
      const axis = { paddingEndProp: "paddingBottom" };
      ${body}
      return {extra:ctx.state.scrollAdjustPadPx, css: contentNode.style.paddingBottom};
    }`);
  return compute as (input: {
    nextScroll: number;
    viewportSize: number;
    totalSize: number;
    applied?: number;
    previousPaddingEnd?: string;
  }) => { extra: number; css: string };
}

interface AdjustFixture {
  readonly ctx: {
    state: {
      scroll: number;
      scrollingTo: undefined;
      touchScroll: { touching: boolean; momentum: boolean } | undefined;
      adjustingFromInitialMount: number;
      refScroller: { current: { getCurrentScrollOffset: () => number } };
      scrollLength: number;
      scrollForNextCalculateItemsInView: undefined;
    };
    values: Map<string, unknown>;
  };
  readonly recalculations: { count: number };
}

/**
 * `ScrollAdjustHandler` and the gate beside it (`shouldAbsorbAdjustInLayout`),
 * evaluated from the installed build. The handler is the one object every
 * adjust of the list's reaches, and the patch decides there whether an adjust
 * is written to the scroller or waits in the pending term; this runs the
 * build's own decision and commit. The list helpers it calls are supplied:
 * the signal store is a map, and `clampScrollOffset` clamps to a content of
 * `contentSize` as the build's does from its own size state.
 */
function loadScrollAdjustHandler(
  source: string,
  contentSize: number,
): {
  make: (fixture: AdjustFixture) => {
    requestAdjust: (add: number) => void;
    commitPendingAdjust: () => void;
  };
} {
  const start = source.indexOf("function shouldAbsorbAdjustInLayout(");
  const end = source.indexOf(
    "\n};\n\n// src/core/updateContentInsetEndAdjustment.ts",
    start,
  );
  if (start === -1 || end === -1) {
    throw new Error("the adjust handler is not in the installed build");
  }
  // A reader anchor's move is bounded by the reach the build measures itself.
  const reach = [
    "getReaderAnchorScroller",
    "getReaderAnchorReach",
    "rowExtent",
    "getUncommittedGrowth",
    "getReaderAnchorHoldReach",
  ].map((name) => sliceFunction(source, name));
  const body = [...reach, source.slice(start, end + 3)].join("\n");
  const factory: unknown = runInNewContext(
    `(function (set$, peek$, clampScrollOffset, checkFinishedScroll, calculateItemsInView, calculateOffsetForIndex, calculateOffsetWithOffsetPosition) { ${body}\n return ScrollAdjustHandler; })`,
    {},
  );
  if (typeof factory !== "function") throw new Error("no factory");
  return {
    make(fixture) {
      const Handler: unknown = Reflect.apply(factory, undefined, [
        (ctx: AdjustFixture["ctx"], name: string, value: unknown) => {
          ctx.values.set(name, value);
        },
        (ctx: AdjustFixture["ctx"], name: string) => ctx.values.get(name),
        (ctx: AdjustFixture["ctx"], offset: number) =>
          Math.max(0, Math.min(offset, contentSize - ctx.state.scrollLength)),
        () => undefined,
        () => {
          fixture.recalculations.count += 1;
        },
        () => {
          throw new Error("no index target in these cases");
        },
        () => {
          throw new Error("no index target in these cases");
        },
      ]);
      if (typeof Handler !== "function") throw new Error("no handler class");
      const handler: unknown = Reflect.construct(Handler, [fixture.ctx]);
      const requestAdjust: unknown = Reflect.get(
        handler as object,
        "requestAdjust",
      );
      const commitPendingAdjust: unknown = Reflect.get(
        handler as object,
        "commitPendingAdjust",
      );
      if (
        typeof requestAdjust !== "function" ||
        typeof commitPendingAdjust !== "function"
      ) {
        throw new Error("handler methods missing");
      }
      return {
        requestAdjust: (add) => {
          Reflect.apply(requestAdjust, handler, [add]);
        },
        commitPendingAdjust: () => {
          Reflect.apply(commitPendingAdjust, handler, [undefined]);
        },
      };
    },
  };
}

/** A rendered list whose scroller holds `scrollTop`, with the view 700 tall. */
function adjustFixture(scrollTop: number): AdjustFixture {
  const scroller = { scrollTop };
  return {
    ctx: {
      state: {
        scroll: scrollTop,
        scrollingTo: undefined,
        touchScroll: undefined,
        adjustingFromInitialMount: 0,
        refScroller: {
          current: { getCurrentScrollOffset: () => scroller.scrollTop },
        },
        scrollLength: 700,
        scrollForNextCalculateItemsInView: undefined,
      },
      values: new Map<string, unknown>([
        ["readyToRender", true],
        ["scrollAdjustPending", 0],
      ]),
    },
    recalculations: { count: 0 },
  };
}

interface ReflowBatch {
  key: string;
  edgeIdentity: object;
  oldExtent: number;
  oldPosition: number;
  bases: number[];
  candidates: Array<{
    basisCross: number;
    targetCross: number | undefined;
    generation: number;
  }>;
}

interface LayoutState {
  columns: number[];
  columnSpans: number[];
  indexByKey: Map<string, number>;
  positions: number[];
  idCache: string[];
  sizesKnown: Map<string, number>;
  props: {
    data: string[];
    overrideItemLayout: undefined;
    snapToIndices: undefined;
  };
  scrollingTo: undefined;
  scrollAdjustHandler: { getAdjust: () => number };
  lastScrollDelta: number;
  scrollLength: number;
  positionsStaleFrom: number | undefined;
  scheduledWork: Pick<FrameScheduler, "frameData">;
  remeasuredKeys?: Map<
    string,
    { extent: number; cross?: number; reflow?: ReflowBatch }
  >;
}

const LAYOUT_ROWS = 40;

function layoutList(positionsStaleFrom: number | undefined) {
  const data = Array.from({ length: LAYOUT_ROWS }, (_, index) => `r${index}`);
  const state: LayoutState = {
    columns: [],
    columnSpans: [],
    indexByKey: new Map(),
    positions: data.map((_, index) => index * 100),
    idCache: [],
    sizesKnown: new Map(data.map((id) => [id, 100])),
    props: { data, overrideItemLayout: undefined, snapToIndices: undefined },
    scrollingTo: undefined,
    scrollAdjustHandler: { getAdjust: () => 0 },
    lastScrollDelta: 0,
    scrollLength: 0,
    positionsStaleFrom,
    scheduledWork: { frameData: () => undefined },
  };
  return { ctx: { state, positionListeners: new Set() }, state };
}

/**
 * `updateItemPositions` of the installed build, sliced out of the source and
 * run on its own with the functions it calls stubbed: every row is 100px, the
 * ids are `r<index>`, and no column count or extra data is set.
 */
function loadUpdateItemPositions(source: string): (
  ctx: unknown,
  options: {
    readonly scrollVelocity: number;
    readonly startIndex: number;
  },
) => void {
  const start = source.indexOf("function updateItemPositions(");
  const end = source.indexOf("\n}\n", start);
  if (start === -1 || end === -1) {
    throw new Error("updateItemPositions is not in the installed build");
  }
  const body = source.slice(start, end + 2);
  const factory: unknown = runInNewContext(
    `(function (peek$, getId, getItemSize, notifyPosition$, updateTotalSize, updateSnapToOffsets, getScrollVelocity, prepareColumnStartState, IS_DEV) { ${moduleVar(source, "CROSS_WIDTH_CHANGE_PX")} ${body}\n return updateItemPositions; })`,
    {},
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const updateItemPositions: unknown = Reflect.apply(factory, undefined, [
    () => undefined,
    (_state: unknown, index: number) => `r${String(index)}`,
    (
      ctx: {
        state: {
          fixtureSizes?: boolean;
          sizesKnown: Map<string, number>;
          fixtureEstimates?: Map<string, number>;
        };
      },
      key: string,
    ) =>
      ctx.state.fixtureSizes
        ? (ctx.state.sizesKnown.get(key) ??
          ctx.state.fixtureEstimates?.get(key) ??
          100)
        : 100,
    () => undefined,
    () => undefined,
    () => undefined,
    () => 0,
    () => undefined,
    false,
  ]);
  if (typeof updateItemPositions !== "function") {
    throw new Error("no updateItemPositions");
  }
  return (ctx, options) => {
    Reflect.apply(updateItemPositions, undefined, [
      ctx,
      false,
      {
        doMVCP: false,
        holdCachedEstimatesAbove: undefined,
        scrollBottomBuffered: 500,
        ...options,
      },
    ]);
  };
}

const LOCK_ROWS = 100;
const lockRowIds = Array.from({ length: LOCK_ROWS }, (_, index) => `r${index}`);

/** The slice of the list state the deferred size pass's baseline and the
 *  release of the anchor lock read and write: a hundred rows of 100px whose
 *  ids are `r<index>`. */
interface LockState {
  scroll: number;
  scrollLength: number;
  props: { data: string[]; keyExtractor: (item: string) => string };
  positions: number[];
  idCache: string[];
  indexByKey: Map<string, number>;
  sizesKnown: Map<string, number>;
  sizes: Map<string, number>;
  positionsStaleFrom: number | undefined;
  positionsLastItem: { id: string; top: number; end: number } | undefined;
  mvcpDeferredBaselineLastItem:
    | { id: string; top: number; end: number }
    | undefined;
  mvcpDeferredBaseline: Map<string, number> | undefined;
  mvcpDeferredBaselineNearCount: number | undefined;
  mvcpDeferredBaselineCurrentCount: number | undefined;
  mvcpDeferredReplaced: Set<string> | undefined;
  mvcpDeferredFirstMeasured: Set<string> | undefined;
  mvcpDeferredSizePassRunning: undefined;
  mvcpAnchorLock:
    | { id: string; position: number; releaseRequested: boolean }
    | undefined;
  scheduledWork: {
    has: (key: string) => boolean;
    cancel: (key: string) => void;
  };
  edgeAnchor: undefined;
}

function lockList(): { ctx: { state: LockState }; state: LockState } {
  const state: LockState = {
    scroll: 0,
    scrollLength: 400,
    props: { data: lockRowIds, keyExtractor: (item) => item },
    positions: lockRowIds.map((_, index) => index * 100),
    idCache: [],
    indexByKey: new Map(lockRowIds.map((id, index) => [id, index])),
    sizesKnown: new Map(lockRowIds.map((id) => [id, 100])),
    sizes: new Map(),
    positionsStaleFrom: undefined,
    positionsLastItem: undefined,
    mvcpDeferredBaselineLastItem: undefined,
    mvcpDeferredBaseline: undefined,
    mvcpDeferredBaselineNearCount: undefined,
    mvcpDeferredBaselineCurrentCount: undefined,
    mvcpDeferredReplaced: undefined,
    mvcpDeferredFirstMeasured: undefined,
    mvcpDeferredSizePassRunning: undefined,
    mvcpAnchorLock: undefined,
    scheduledWork: { has: () => true, cancel: () => undefined },
    edgeAnchor: undefined,
  };
  return { ctx: { state }, state };
}

/** A module-level `var` the lifted functions read, declared as the bundle
 *  declares it; empty for a bundle without it. */
function moduleVar(source: string, name: string): string {
  const match = new RegExp(`\\nvar ${name} = [^;\\n]+;`).exec(source);
  return match === null ? "" : match[0];
}

interface FrameScheduler {
  frame: (callback: () => void, key: string, data: object) => void;
  frameData: (key: string) => object | undefined;
  cancel: (key: string) => void;
  has: (key: string) => boolean;
}

function sliceScheduledWork(source: string): string {
  const start = source.indexOf("var ScheduledWork = class {");
  const end = source.indexOf("\n};", start);
  if (start < 0 || end < 0) throw new Error("missing ScheduledWork");
  return source.slice(start, end + 3);
}

function loadFrameScheduler(source: string) {
  const frames = new Map<number, () => void>();
  let id = 0;
  const build: unknown = runInNewContext(
    `${sliceScheduledWork(source)} new ScheduledWork();`,
    {
      requestAnimationFrame: (callback: () => void) => {
        id += 1;
        frames.set(id, callback);
        return id;
      },
      cancelAnimationFrame: (handle: number) => frames.delete(handle),
    },
  );
  if (!isRecord(build)) throw new Error("missing scheduler instance");
  const { frame, frameData, cancel, has } = build;
  if (
    typeof frame !== "function" ||
    typeof frameData !== "function" ||
    typeof cancel !== "function" ||
    typeof has !== "function"
  ) {
    throw new Error("incomplete ScheduledWork instance");
  }
  const scheduler: FrameScheduler = {
    frame: (callback, key, data) => {
      Reflect.apply(frame, build, [callback, key, data]);
    },
    frameData: (key) => {
      const data: unknown = Reflect.apply(frameData, build, [key]);
      return isRecord(data) ? data : undefined;
    },
    cancel: (key) => {
      Reflect.apply(cancel, build, [key]);
    },
    has: (key) => Reflect.apply(has, build, [key]) === true,
  };
  return {
    scheduler,
    dispatch: () => {
      const next = frames.entries().next().value;
      if (next === undefined) throw new Error("missing scheduled frame");
      const [handle, callback] = next;
      frames.delete(handle);
      callback();
    },
  };
}

function sliceFunction(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  const end = source.indexOf("\n}\n", start);
  if (start === -1 || end === -1) {
    throw new Error(`${name} is not in the installed build`);
  }
  return source.slice(start, end + 2);
}

function sliceObject(source: string, name: string): string {
  const start = source.indexOf(`var ${name} = {`);
  const end = source.indexOf("\n};\n", start);
  if (start === -1 || end === -1) {
    throw new Error(`${name} is not in the installed build`);
  }
  return source.slice(start, end + 3);
}

/** The installed `sortDOMElements`: puts the row elements into data order. */
function loadSortDOMElements(
  source: string,
): (container: Element, indexByElement: Map<Element, number>) => void {
  const body = ["sortDOMElements", "findLIS"]
    .map((name) => sliceFunction(source, name))
    .join("\n");
  const sort: unknown = runInNewContext(
    `(function () { ${body}\n return sortDOMElements; })()`,
    {},
  );
  if (typeof sort !== "function") throw new Error("no sortDOMElements");
  return (container, indexByElement) => {
    Reflect.apply(sort, undefined, [container, indexByElement]);
  };
}

/**
 * The installed build's own `recheckReaderAnchor` handle method, projection
 * publication, hold, scheduler and reporter, run over a one-row list. What the
 * list supplies around them (positions, scroller geometry, the offset write)
 * is the fixture's: geometry changes here move only the scroller, so a report
 * is the producer's own decision.
 */
function loadReaderAnchorRecheck(source: string) {
  const names = [
    "announcesScrollerMoves",
    "getReaderAnchor",
    "getReaderAnchorOffsetInRow",
    "getReaderAnchorHoldReach",
    "getReaderAnchorReach",
    "getReaderAnchorScroller",
    "rowExtent",
    "getUncommittedGrowth",
    "hasReaderAnchorCandidate",
    "holdReaderAnchor",
    "isReaderAnchorCurrent",
    "isReaderAnchorRangePending",
    "isReaderAnchorUsable",
    "readerAnchorCandidateSurvives",
    "readerAnchorHasOtherOwner",
    "readerAnchorPassHasSameOwner",
    "readerAnchorScreenOffset",
    "rebaseReplacedReaderAnchorCandidates",
    "recheckReaderAnchor",
    "reportReaderAnchorHeld",
    "resumeReaderAnchor",
    "scheduleReaderAnchorRecheck",
  ];
  const between = (start: string, end: string): string => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from === -1 || to === -1) {
      throw new Error(`${start} is not in the installed build`);
    }
    return source.slice(from, to);
  };
  const events: unknown[] = [];
  const node = {
    scrollTop: 100,
    scrollHeight: 200,
    clientHeight: 100,
    dispatchEvent: (event: unknown) => {
      events.push(isRecord(event) ? event.detail : undefined);
      return true;
    },
  };
  const scheduled = new Set<string>();
  const state = {
    props: { keyExtractor: (item: string) => item },
    indexByKey: new Map([["row", 0]]),
    positions: [100],
    containerItemKeys: new Map(),
    refScroller: { current: { getScrollableNode: () => node } },
    scheduledWork: {
      has: (name: string) => scheduled.has(name),
      cancel: (name: string) => scheduled.delete(name),
    },
    imperativeScrollGeneration: 0,
    readerAnchorCommittedTotalSize: 200,
    readerAnchorRendered: undefined as LegendListReaderAnchor | undefined,
    readerAnchorCommitted: undefined as LegendListReaderAnchor | undefined,
    readerAnchorReportRequest: undefined as LegendListReaderAnchor | undefined,
    scrollingTo: undefined as object | undefined,
  };
  const microtasks: Array<() => void> = [];
  const writes: number[] = [];
  const makeProjection = (generation: number): LegendListReaderAnchor => ({
    generation,
    candidates: [{ key: "row", node: null, offsetInRow: 0, screenOffset: 0 }],
  });
  const projection = makeProjection(4);
  state.readerAnchorRendered = projection;
  state.readerAnchorCommitted = projection;
  const control = { interruptWrite: false };
  const invoke: unknown = runInNewContext(
    `
let imperativeScrollToken = 0;
const signals = { readyToRender: true, scrollAdjustPending: 0, totalSize: 200 };
const ctx = { state, viewRefs: new Map() };
function queueMicrotask(callback) { microtasks.push(callback); }
function peek$(ctx, name) { return signals[name]; }
function hasActiveInitialScroll(listState) { return listState.initialScroll !== undefined; }
function initialScrollWasSuperseded() { return false; }
function endInitialScrollForReader() {}
function scheduleEdgeAnchorRetake() {}
function observeReaderAnchorRange() {}
function getStartOffsetAdjustment() { return 0; }
function requestAdjust(ctx, diff) {
  writes.push(diff);
  node.scrollTop += diff;
  if (control.interruptWrite) {
    state.imperativeScrollGeneration += 1;
    state.scrollingTo = {};
  }
}
function calculateItemsInView(ctx, params = {}) {
  const anchor = getReaderAnchor(ctx);
  const owner = { committed: state.readerAnchorCommitted, rendered: state.readerAnchorRendered, command: state.imperativeScrollGeneration };
  return anchor !== undefined && holdReaderAnchor(ctx, anchor, !!params.readerAnchorRecheck, owner);
}
${names.map((name) => sliceFunction(source, name)).join("\n")}
const handle = { cancelPendingScroll: () => false,
${between("    retireReaderAnchor: ", "    setVisibleContentAnchorOffset: ")}
};
function publishProjection(readerAnchor) {
  const commandAtRender = state.imperativeScrollGeneration;
  state.readerAnchorRendered = readerAnchor;
${between("    if (state.readerAnchorCommitted !== readerAnchor) {", "  }, [readerAnchor]);")}
}

const actions = { ...handle, publishProjection, resume: () => resumeReaderAnchor(ctx) };
(action, args) => actions[action](...args);
`,
    { state, node, writes, microtasks, control, CustomEvent },
  );
  if (typeof invoke !== "function") {
    throw new Error("Missing reader-anchor runtime entry points");
  }
  return {
    projection,
    node,
    state,
    scheduled,
    events,
    writes,
    control,
    makeProjection,
    recheck: (
      generation: number,
      anchor: LegendListReaderAnchor | undefined,
    ): unknown =>
      Reflect.apply(invoke, undefined, [
        "recheckReaderAnchor",
        anchor === undefined ? [generation] : [generation, anchor],
      ]),
    retire: (generation: number): unknown =>
      Reflect.apply(invoke, undefined, ["retireReaderAnchor", [generation]]),
    publishProjection: (next: LegendListReaderAnchor): void => {
      Reflect.apply(invoke, undefined, ["publishProjection", [next]]);
    },
    resumeAndFlush: (): void => {
      Reflect.apply(invoke, undefined, ["resume", []]);
      for (let pass = 0; microtasks.length > 0; pass++) {
        if (pass > 10)
          throw new Error("Reader-anchor microtasks did not settle");
        microtasks.shift()?.();
      }
    },
  };
}

interface HeldRow {
  readonly id: string;
  readonly position: number;
}

interface LockFunctions {
  readonly baseline: (ctx: unknown) => Array<[string, number]>;
  /** The row and kept position the release holds, read when it recalculates;
   *  undefined when it never does. */
  readonly release: (
    ctx: { state: LockState },
    newScroll: number,
    readerResidual: number,
  ) => HeldRow | undefined;
}

/**
 * `getDeferredSizePassBaseline` and `releaseAnchorLockForReaderScroll` of the
 * installed build, sliced out of the source and run on their own. The row
 * lookup and the id read are the build's own; what they call beyond the list
 * state is stubbed: the padding reads (the list has no padding or header
 * here), the edge-anchor check (no edge record), and the recalculation the
 * release ends with, which records the lock it is run for.
 */
function loadLockFunctions(
  source: string,
  onPass: ((options: unknown) => void) | undefined,
): LockFunctions {
  const names = [
    "findPositionIndexAtOrBeforeOffset",
    "getId",
    "getDeferredSizePassBaseline",
    "hasRetiredEdgeMeasurement",
    "releaseAnchorLockForReaderScroll",
  ];
  const body = names.map((name) => sliceFunction(source, name)).join("\n");
  const held: HeldRow[] = [];
  const factory: unknown = runInNewContext(
    `(function (peek$, getStartOffsetAdjustment, calculateItemsInView, isEdgeAnchorUnderReader) { ${body}\n return { baseline: (ctx) => JSON.stringify(Array.from(getDeferredSizePassBaseline(ctx))), release: releaseAnchorLockForReaderScroll }; })`,
    {},
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const built: unknown = Reflect.apply(factory, undefined, [
    () => undefined,
    () => 0,
    (ctx: { state: LockState }, options: unknown) => {
      onPass?.(options);
      const lock = ctx.state.mvcpAnchorLock;
      if (lock !== undefined) {
        held.push({ id: lock.id, position: lock.position });
      }
    },
    () => false,
  ]);
  if (!isRecord(built)) throw new Error("no functions");
  const { baseline, release } = built;
  if (typeof baseline !== "function" || typeof release !== "function") {
    throw new Error("the lock functions are not in the installed build");
  }
  return {
    baseline: (ctx) => {
      const json: unknown = Reflect.apply(baseline, undefined, [ctx]);
      if (typeof json !== "string") throw new Error("no baseline");
      const parsed: unknown = JSON.parse(json);
      if (!Array.isArray(parsed)) throw new Error("no baseline entries");
      return parsed.map((entry: unknown): [string, number] => {
        if (!Array.isArray(entry)) throw new Error("no baseline entry");
        const key: unknown = entry[0];
        const top: unknown = entry[1];
        if (typeof key !== "string" || typeof top !== "number") {
          throw new Error("no baseline entry");
        }
        return [key, top];
      });
    },
    release: (ctx, newScroll, readerResidual) => {
      held.length = 0;
      Reflect.apply(release, undefined, [ctx, newScroll, readerResidual]);
      return held[0];
    },
  };
}

/** A list of two rows, `a` and `k`, whose `k` changes item type as the chat's
 *  transcript does when a placeholder hydrates. */
function twoRowList(
  getFixedItemSize:
    | ((item: SizedItem, index: number, type: string) => number | undefined)
    | undefined,
) {
  const data: SizedItem[] = [{ type: "assistant" }, { type: "assistant" }];
  const averageSizes: Partial<Record<string, AverageEntry>> = {};
  const itemTypeChangedInBatch = new Set<string>();
  const state = {
    indexByKey: new Map([
      ["a", 0],
      ["k", 1],
    ]),
    sizesKnown: new Map<string, number>(),
    averageSizes,
    itemTypeChangedInBatch,
    itemFirstMeasuredInBatch: new Set<string>(),
    props: {
      data,
      horizontal: false,
      getItemType: (item: SizedItem) => item.type,
      getFixedItemSize,
    },
  };
  const extra = new Map<PropertyKey, unknown>();
  const proxy = new Proxy(state, {
    get(target, property) {
      if (property in target) {
        const present: unknown = Reflect.get(target, property);
        return present;
      }
      let value = extra.get(property);
      if (value === undefined) {
        value = new Map();
        extra.set(property, value);
      }
      return value;
    },
  });
  return { ctx: { state: proxy }, data, averageSizes, itemTypeChangedInBatch };
}

interface ScrollReport {
  nativeEvent: {
    contentOffset: { x: number; y: number };
    contentSize: { height: number; width: number };
  };
}

function scrollReport(y: number): ScrollReport {
  return {
    nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { height: 2000, width: 400 },
    },
  };
}

interface InitialScrollState {
  props: {
    horizontal: boolean;
    drawDistance: number;
    onLoad?: () => void;
    onScroll?: (report: ScrollReport) => void;
  };
  deferredPublicOnScrollEvent: ScrollReport | undefined;
  scrollHistory: unknown[];
  scroll: number;
  scrollPending: number;
  scheduledWork: {
    cancel: (name: string) => void;
    frame: (callback: () => void, name: string) => void;
  };
  refScroller: { current: { getCurrentScrollOffset: () => number } | null };
  didContainersLayout: boolean;
  didFinishInitialScroll: boolean;
  mvcpAnchorLock?: object | undefined;
  scrollTargetPinnedRange?: object | undefined;
  triggerCalculateItemsInView?: (() => void) | undefined;
  scrollingTo: { isInitialScroll?: boolean; offset: number } | undefined;
  initialScroll: { index: number } | undefined;
  initialScrollSession:
    | {
        kind: "bootstrap";
        bootstrap: object | undefined;
        completion: object;
        previousDataLength: number;
      }
    | undefined;
  preservedEndAnchorCorrection: object | undefined;
}

/**
 * A list whose rows are laid out and whose initial scroll to the end has been
 * dispatched and not finished, so they are still hidden (no `readyToRender`).
 */
function initialScrollInFlight(): {
  ctx: {
    state: InitialScrollState;
    values: Map<string, unknown>;
    listeners: Map<string, Set<(value: unknown) => void>>;
  };
  state: InitialScrollState;
  isReadyToRender: () => boolean;
  runFrames: () => void;
} {
  const frames: Array<() => void> = [];
  const state: InitialScrollState = {
    props: { horizontal: false, drawDistance: 0 },
    scrollHistory: [],
    scroll: 0,
    scrollPending: 900,
    scheduledWork: {
      cancel: () => undefined,
      frame: (callback) => {
        frames.push(callback);
      },
    },
    deferredPublicOnScrollEvent: undefined,
    refScroller: { current: null },
    didContainersLayout: true,
    didFinishInitialScroll: false,
    scrollingTo: { isInitialScroll: true, offset: 900 },
    initialScroll: { index: 9 },
    initialScrollSession: {
      kind: "bootstrap",
      bootstrap: {},
      completion: { watchdog: { startScroll: 0, targetOffset: 900 } },
      previousDataLength: 10,
    },
    preservedEndAnchorCorrection: {},
  };
  const values = new Map<string, unknown>();
  return {
    ctx: { state, values, listeners: new Map() },
    state,
    isReadyToRender: () => values.get("readyToRender") === true,
    runFrames: () => {
      for (const frame of frames.splice(0)) frame();
    },
  };
}

/**
 * `scrollTo` and `onScroll` of the installed build with the build's own
 * handling of the initial scroll: the yield, the session and preserved-target
 * bookkeeping, the native watchdog, the render-state flip and the held scroll
 * report. Stubbed: the offset math, the render-range pin, the layout update
 * (which only records the offset), the edge anchor, the completion check, what
 * first render sets off, and the scroller write, whose offsets are `writes`.
 */
function loadScrollRuntime(source: string): {
  scrollTo: (ctx: object, params: object) => void;
  onScroll: (ctx: object, report: ScrollReport) => void;
  writes: number[];
  updateScrollLocks: unknown[];
} {
  const functions = [
    "scrollTo",
    "releaseScrollSourceLock",
    "yieldInitialScrollToCommand",
    "setInitialRenderState",
    "syncInitialScrollNativeWatchdog",
    "setInitialScrollSession",
    "createInitialScrollSession",
    "clearInitialScrollSession",
    "hasInitialScrollSessionCompletion",
    "ensureInitialScrollSessionCompletion",
    "getBootstrapInitialScrollSession",
    "clearBootstrapInitialScrollSession",
    "clearPreservedInitialScrollTarget",
    "clearPreservedInitialScrollTargetTimeout",
    "peek$",
    "set$",
    "onScroll",
    "hasRetiredEdgeMeasurement",
    "shouldDeferPublicOnScroll",
    "cloneScrollEvent",
    "releaseDeferredPublicOnScroll",
    "withResolvedContentOffset",
    "trackInitialScrollNativeProgress",
    "clearFinishedBootstrapInitialScrollTargetIfMovedAway",
    // Only `react.*` finishes the initial scroll in the commit that wrote it.
    ...(source.includes("function finishArrivedInitialScroll(")
      ? ["finishArrivedInitialScroll"]
      : []),
  ].map((name) => sliceFunction(source, name));
  const objects = ["initialScrollCompletion", "initialScrollWatchdog"].map(
    (name) => sliceObject(source, name),
  );
  const writes: number[] = [];
  const updateScrollLocks: unknown[] = [];
  const built: unknown = runInNewContext(
    `const INITIAL_SCROLL_MIN_TARGET_OFFSET = 1;
    const INITIAL_DRAW_DISTANCE = 100;
    const Platform = { OS: "web" };
    const calculateOffsetWithOffsetPosition = (ctx, offset) => offset;
    const clampScrollOffset = (ctx, offset) => offset;
    const getAverageSizeSnapshot = () => undefined;
    const cancelScrollCompletionChecks = () => {};
    const pinScrollTargetRenderRange = () => {};
    const updateScroll = (ctx, offset) => {
      recordUpdateScrollLock(ctx.state.mvcpAnchorLock);
      ctx.state.scroll = offset;
    };
    const doScrollTo = (ctx, { offset }) => { recordWrite(offset); };
    const recordEdgeAnchor = () => {};
    const checkFinishedScroll = () => {};
    const resumeReaderAnchor = () => {};
    const setAdaptiveRender = () => {};
    const scheduleFullDrawDistancePrewarm = () => {};
    ${[...objects, ...functions].join("\n")}
    ({ scrollTo, onScroll })`,
    {
      recordWrite: (offset: number): void => {
        writes.push(offset);
      },
      recordUpdateScrollLock: (lock: unknown): void => {
        updateScrollLocks.push(lock);
      },
    },
  );
  if (!isRecord(built)) throw new Error("no scroll runtime");
  const { scrollTo, onScroll } = built;
  if (typeof scrollTo !== "function" || typeof onScroll !== "function") {
    throw new Error("scrollTo and onScroll are not in the installed build");
  }
  return {
    scrollTo: (ctx, params) => {
      Reflect.apply(scrollTo, undefined, [ctx, params]);
    },
    onScroll: (ctx, report) => {
      Reflect.apply(onScroll, undefined, [ctx, report]);
    },
    writes,
    updateScrollLocks,
  };
}

interface EndScrollHandle {
  /** The app's jump to an offset, with no animation. */
  scrollToOffset: (offset: number) => void;
  /** The app's own scroll to the end, committed at once. */
  scrollToEnd: () => unknown;
  /** The app's animated scroll to the end, which still waits for its commit. */
  queueScrollToEnd: () => unknown;
  cancelPendingEndScroll: (expected: unknown) => boolean;
  /** The reader's own input takes the view. */
  retireReaderAnchor: () => void;
}

interface EndScrollState {
  mvcpAnchorLock?: object;
  didContainersLayout: boolean;
  didDataChange: boolean;
  didFinishInitialScroll: boolean;
  scroll: number;
  scrollPending: number;
  scrollingTo: object | undefined;
  totalSize: number;
}

interface InitialScrollToEnd {
  state: EndScrollState;
  handle: EndScrollHandle;
  scroller: { scrollTop: number };
  /** The last offset the scroller can reach yet. */
  reach: (offset: number) => void;
  /** Dispatches the initial scroll to the end and writes it. */
  dispatch: (animated: boolean) => void;
  /** Ends the scroll the list has in flight, as a scroll report does. */
  finish: () => void;
  /** Runs once, inside the re-layout that ends the initial scroll. */
  onSettledLayout: (callback: () => void) => void;
  isReadyToRender: () => boolean;
  /** Commits a queued scroll to the end and runs the frames that wait. */
  settle: () => void;
}

const END_AT_DISPATCH = 1600;
const END_AFTER_FINISH = 4600;

/**
 * Ten rows with an initial scroll to the end, in the installed `react.*`
 * build's own code from the scroll's write to its finish: `scrollTo`,
 * `finishArrivedInitialScroll`, `finishScrollTo`, `finishInitialScroll`, the
 * list handle's commands and the queued scroll to the end. Stubbed: the row
 * geometry, the layout pass and the scroller. The first pass that may estimate
 * the rows above the view anew makes the first row 3000px taller, so the end
 * moves from `END_AT_DISPATCH` to `END_AFTER_FINISH`.
 */
function loadInitialScrollToEnd(source: string): InitialScrollToEnd {
  const functions = [
    "scrollTo",
    "scrollToIndex",
    "scrollToEnd",
    "clampScrollIndex",
    "clampScrollOffset",
    "calculateOffsetForIndex",
    "calculateOffsetWithOffsetPosition",
    "getCurrentTargetOffset",
    "isEndAlignedLastItemTarget",
    "isEndScrollTarget",
    "releaseScrollSourceLock",
    "cancelScrollCompletionChecks",
    "settlePendingImperativeScroll",
    "cancelImperativeScroll",
    "finishArrivedInitialScroll",
    "finishScrollTo",
    "finishInitialScroll",
    "syncInitialScrollOffset",
    "recalculateSettledScroll",
    "initialScrollWasSuperseded",
    "yieldInitialScrollToCommand",
    "endInitialScrollForReader",
    "hasActiveInitialScroll",
    "getObservedBootstrapInitialScrollOffset",
    "setInitialRenderState",
    "syncInitialScrollNativeWatchdog",
    "setInitialScrollSession",
    "createInitialScrollSession",
    "clearInitialScrollSession",
    "hasInitialScrollSessionCompletion",
    "ensureInitialScrollSessionCompletion",
    "getBootstrapInitialScrollSession",
    "clearBootstrapInitialScrollSession",
    "clearPreservedInitialScrollTarget",
    "clearPreservedInitialScrollTargetTimeout",
    "releaseDeferredPublicOnScroll",
    "createImperativeHandle",
    "peek$",
    "set$",
  ].map((name) => sliceFunction(source, name));
  const objects = ["initialScrollCompletion", "initialScrollWatchdog"].map(
    (name) => sliceObject(source, name),
  );
  const frames = new Map<number, () => void>();
  let frameId = 0;
  let settledLayout: (() => void) | undefined;
  let range = END_AT_DISPATCH;
  const scroller = { scrollTop: 0 };
  const built: unknown = runInNewContext(
    `const INITIAL_SCROLL_MIN_TARGET_OFFSET = 1;
    const INITIAL_DRAW_DISTANCE = 100;
    const EDGE_POSITION_EPSILON = 1;
    const SCROLL_END_TARGET_EPSILON = 1;
    const PRESERVED_INITIAL_SCROLL_FALLBACK_CLEAR_DELAY_MS = 2e3;
    const Platform = { OS: "web" };
    const getStartOffsetAdjustment = () => 0;
    const getItemSizeAtIndex = (ctx, index) => ctx.state.sizeAt(index);
    const getItemSize = (ctx, key, index) => ctx.state.sizeAt(index);
    const getId = (state, index) => index;
    const getContentInsetEnd = () => 0;
    const getContentSize = (ctx) => ctx.state.totalSize;
    const getAverageSizeSnapshot = () => undefined;
    const pinScrollTargetRenderRange = () => {};
    const updateScroll = (ctx, offset) => { ctx.state.scroll = offset; };
    const doScrollTo = (ctx, { offset }) => { writeScroller(offset); };
    const checkThresholds = () => {};
    const resumeReaderAnchor = () => {};
    const scheduleEdgeAnchorRetake = () => {};
    const getReaderAnchorScroller = () => undefined;
    ${sliceFunction(source, "deferredSizePassWaits")}
    const setAdaptiveRender = () => {};
    const scheduleFullDrawDistancePrewarm = () => {};
    ${sliceScheduledWork(source)}
    ${[...objects, ...functions].join("\n")}
    (() => {
      const positions = Array.from({ length: 10 }, (_, index) => index * 200);
      const state = {
        props: { data: positions.slice(), horizontal: false, drawDistance: 0 },
        positions,
        sizeAt: (index) => (index === 0 ? positions[1] : 200),
        totalSize: 2000,
        scrollLength: 400,
        scroll: 0,
        scrollPending: 0,
        scrollHistory: [],
        scheduledWork: new ScheduledWork(),
        scrollAdjustHandler: { commitPendingAdjust: () => {} },
        refScroller: { current: { getCurrentScrollOffset: readScroller } },
        didContainersLayout: true,
        didDataChange: false,
        didFinishInitialScroll: false,
        initialScroll: { index: 9, viewPosition: 1 },
      };
      state.triggerCalculateItemsInView = ({ doMVCP, refreshEstimatesAtEnd }) => {
        if (!doMVCP && !refreshEstimatesAtEnd) return;
        const callback = takeSettledLayout();
        if (callback === undefined) return;
        for (let index = 1; index < 10; index++) positions[index] += 3000;
        state.totalSize += 3000;
        callback();
      };
      const ctx = { state, scrollAxisGap: 0, values: new Map(), listeners: new Map() };
      // The list commits before it runs a queued scroll to the end.
      const handle = createImperativeHandle(ctx, () => {});
      return {
        state,
        scrollToOffset: (offset) => {
          void handle.scrollToOffset({ offset, animated: false });
        },
        scrollToEnd: () => {
          const pending = handle.scrollToEnd({ animated: false });
          state.runPendingScrollToEnd();
          return pending;
        },
        queueScrollToEnd: () => handle.scrollToEnd({ animated: true }),
        cancelPendingEndScroll: (expected) => handle.cancelPendingEndScroll(expected),
        retireReaderAnchor: () => { handle.retireReaderAnchor(1); },
        dispatch: (animated) => {
          scrollTo(ctx, {
            animated,
            forceScroll: true,
            index: 9,
            isInitialScroll: true,
            offset: ${String(END_AT_DISPATCH)},
            precomputedWithViewOffset: true,
            viewPosition: 1,
            waitForInitialScrollCompletionFrame: true,
          });
        },
        finish: () => { finishScrollTo(ctx); },
        isReadyToRender: () => peek$(ctx, "readyToRender") === true,
        commit: () => { state.runPendingScrollToEnd(); },
      };
    })()`,
    {
      requestAnimationFrame: (callback: () => void): number => {
        frameId += 1;
        frames.set(frameId, callback);
        return frameId;
      },
      cancelAnimationFrame: (id: number): boolean => frames.delete(id),
      setTimeout: (): number => 0,
      clearTimeout: (): void => undefined,
      readScroller: (): number => scroller.scrollTop,
      writeScroller: (offset: number): void => {
        scroller.scrollTop = Math.min(offset, range);
      },
      takeSettledLayout: (): (() => void) | undefined => {
        const callback = settledLayout;
        settledLayout = undefined;
        if (callback !== undefined) range = END_AFTER_FINISH;
        return callback;
      },
    },
  );
  if (!isRecord(built)) throw new Error("no initial scroll runtime");
  const { state } = built;
  if (!isEndScrollState(state)) throw new Error("no list state");
  const call = (name: string, args: readonly unknown[]): unknown => {
    const method = built[name];
    if (typeof method !== "function") throw new Error(`no ${name}`);
    const result: unknown = Reflect.apply(method, undefined, args);
    return result;
  };
  settledLayout = () => undefined;
  return {
    state,
    handle: {
      scrollToOffset: (offset) => {
        call("scrollToOffset", [offset]);
      },
      scrollToEnd: () => call("scrollToEnd", []),
      queueScrollToEnd: () => call("queueScrollToEnd", []),
      cancelPendingEndScroll: (expected) =>
        call("cancelPendingEndScroll", [expected]) === true,
      retireReaderAnchor: () => {
        call("retireReaderAnchor", []);
      },
    },
    scroller,
    reach: (offset) => {
      range = offset;
    },
    dispatch: (animated) => {
      call("dispatch", [animated]);
    },
    finish: () => {
      call("finish", []);
    },
    onSettledLayout: (callback) => {
      settledLayout = callback;
    },
    isReadyToRender: () => call("isReadyToRender", []) === true,
    settle: () => {
      // A command that waits for the layout wants two stable frames.
      for (let pass = 0; pass < 4; pass += 1) {
        const due = [...frames.values()];
        frames.clear();
        for (const frame of due) frame();
        call("commit", []);
      }
    },
  };
}

function isEndScrollState(value: unknown): value is EndScrollState {
  return (
    isRecord(value) &&
    typeof value.didFinishInitialScroll === "boolean" &&
    typeof value.scroll === "number"
  );
}

/** One size applied, with the list's `didDataChange` at that moment. */
interface AppliedSize {
  readonly itemKey: string;
  readonly didDataChange: boolean;
  readonly applyingMeasurementsAwaitingData: boolean | undefined;
}

/** The installed `updateItemSizesBatch`, with the application of one size
 *  and the flush stubbed to record that they ran. */
function loadUpdateItemSizesBatch(source: string): {
  readonly update: (ctx: object, measurements: readonly object[]) => void;
  readonly applied: AppliedSize[];
  readonly flushed: unknown[];
} {
  const body = sliceFunction(source, "updateItemSizesBatch");
  const applied: AppliedSize[] = [];
  const flushed: unknown[] = [];
  const factory: unknown = runInNewContext(
    `(function (applyItemSize, mergeItemSizeUpdateResult, flushItemSizeUpdates) { ${body}\n return updateItemSizesBatch; })`,
    {},
  );
  if (typeof factory !== "function") throw new Error("no factory");
  const updateItemSizesBatch: unknown = Reflect.apply(factory, undefined, [
    (
      ctx: {
        state: {
          didDataChange: boolean;
          applyingMeasurementsAwaitingData?: boolean;
        };
      },
      itemKey: string,
    ) =>
      applied.push({
        itemKey,
        didDataChange: ctx.state.didDataChange,
        applyingMeasurementsAwaitingData:
          ctx.state.applyingMeasurementsAwaitingData,
      }),
    () => undefined,
    (ctx: unknown) => flushed.push(ctx),
  ]);
  if (typeof updateItemSizesBatch !== "function") {
    throw new Error("no updateItemSizesBatch");
  }
  return {
    update: (ctx, measurements) => {
      Reflect.apply(updateItemSizesBatch, undefined, [ctx, measurements]);
    },
    applied,
    flushed,
  };
}

/**
 * The callback of `LegendListInner`'s data-change layout effect in the
 * installed build, cut out by its text. It is not a function of its own: it
 * reads `state` and `ctx` from the component, and calls the three given here.
 */
function loadDataChangeEffect(
  source: string,
): (scope: {
  readonly state: object;
  readonly ctx: object;
  readonly doInitialAllocateContainers: () => boolean;
  readonly checkResetContainers: () => void;
  readonly updateItemSizesBatch: (
    ctx: object,
    measurements: readonly object[],
  ) => void;
}) => void {
  const opening = "useLayoutEffect(() => {";
  const [start, end] = [
    `${opening}\n    const {\n      didColumnsChange,\n      didDataChange,\n      isFirst,`,
    "  }, [dataProp, dataKey, dataVersion, numColumnsProp, nextScrollAxisGap]);",
  ].map((marker) => {
    const parts = source.split(marker);
    if (parts.length !== 2) {
      throw new Error("the data-change effect is not in the installed build");
    }
    return parts[0].length;
  });
  const body = source.slice(start + opening.length, end);
  const effect: unknown = runInNewContext(
    `(function ({ state, ctx, doInitialAllocateContainers, checkResetContainers, updateItemSizesBatch }) {${body}})`,
    {},
  );
  if (typeof effect !== "function") throw new Error("no effect");
  return (scope) => {
    Reflect.apply(effect, undefined, [scope]);
  };
}

function releaseConnectedReader(
  source: string,
  ctx: object,
  onPass: () => void,
): void {
  const body = [
    "getId",
    "findPositionIndexAtOrBeforeOffset",
    "findEdgeContainer",
    "findEdgeElement",
    "findEdgeChild",
    "isEdgeAnchorUnderReader",
    "hasRetiredEdgeMeasurement",
    "releaseAnchorLockForReaderScroll",
  ]
    .map((name) => sliceFunction(source, name))
    .join("\n");
  const release: unknown = runInNewContext(`(function (calculateItemsInView) {
    const peek$ = () => undefined;
    const getStartOffsetAdjustment = () => 0;
    ${body}
    return releaseAnchorLockForReaderScroll;
  })`);
  if (typeof release !== "function") throw new Error("no release factory");
  const run: unknown = Reflect.apply(release, undefined, [onPass]);
  if (typeof run !== "function") throw new Error("no release");
  Reflect.apply(run, undefined, [ctx, 800, 50]);
}

function clearListCaches(source: string, ctx: object, mode: string): void {
  const start = source.indexOf("  const clearCaches = (options) => {");
  const end = source.indexOf("\n  };", start);
  if (start < 0 || end < 0) throw new Error("missing clearCaches");
  const body = source.slice(start, end + 5);
  const factory: unknown = runInNewContext(`(function (ctx) {
    const state = ctx.state;
    const invalidateEdgeAnchorRetake = () => {};
    const invalidateContainerFixedItemSizes = () => {};
    const triggerMountedContainerLayouts = () => {};
    const set$ = () => {};
    ${body}
    return clearCaches;
  })`);
  if (typeof factory !== "function")
    throw new Error("missing clearCaches factory");
  const clear: unknown = Reflect.apply(factory, undefined, [ctx]);
  if (typeof clear !== "function") throw new Error("missing clearCaches");
  Reflect.apply(clear, undefined, [{ mode }]);
}

function widthReflowFixture(source: string) {
  const { apply } = loadApplyItemSize(source);
  const update = loadUpdateItemPositions(source);
  const { prepare, adjustments } = loadPrepareEdgePass(source);
  const { ctx: layout, state } = layoutList(undefined);
  const row = document.createElement("div");
  const scroller = document.createElement("div");
  scroller.scrollTop = 1000;
  row.getBoundingClientRect = () => DOMRect.fromRect({ y: -400, height: 230 });
  scroller.getBoundingClientRect = () =>
    DOMRect.fromRect({ y: 0, height: 400, width: 900 });
  const edgeAnchor = {
    key: "r7",
    node: document.createElement("span"),
    head: "old",
    rowSize: 380,
    offset: 0,
    cross: 600,
    measuredCross: 600,
    measuredExtent: 380,
    measuredCrossUnverified: false,
  };
  const lock = {
    id: "r8",
    position: 1080,
    retainedReflows: undefined as ReflowBatch[] | undefined,
  };
  Object.assign(state, {
    fixtureSizes: true,
    idsInView: ["r8"],
    indexByKey: new Map(state.props.data.map((key, index) => [key, index])),
    props: {
      ...state.props,
      horizontal: false,
      maintainVisibleContentPosition: { data: true, size: true },
    },
    containerItemKeys: new Map([["r7", 1]]),
    refScroller: {
      current: {
        getScrollableNode: () => scroller,
        getCurrentScrollOffset: () => scroller.scrollTop,
      },
    },
    itemTypeChangedInBatch: new Set(),
    edgeAnchor,
    mvcpAnchorLock: lock,
    didContainersLayout: true,
    startBuffered: 0,
    endBuffered: 39,
    scroll: 1000,
    scrollLength: 400,
  });
  state.positions[6] = 500;
  state.positions[7] = 700;
  state.positions[8] = 1080;
  state.sizesKnown.set("r7", 380);
  const ctx = { ...layout, viewRefs: new Map([[1, { current: row }]]) };
  return { apply, update, prepare, adjustments, state, edgeAnchor, lock, ctx };
}

function foldedWidthFixture(source: string) {
  const fixture = widthReflowFixture(source);
  const { state, ctx } = fixture;
  const row = ctx.viewRefs.get(1)?.current;
  if (!row) throw new Error("missing reader row");
  row.getBoundingClientRect = () =>
    DOMRect.fromRect({ y: state.positions[7] - 780, height: 240 });
  const scroller = document.createElement("div");
  scroller.scrollTop = 780;
  scroller.getBoundingClientRect = () =>
    DOMRect.fromRect({ y: 0, height: 400, width: 600 });
  Object.assign(state, {
    scroll: 780,
    refScroller: {
      current: {
        getScrollableNode: () => scroller,
        getCurrentScrollOffset: () => scroller.scrollTop,
      },
    },
  });
  return fixture;
}

/** Exercises the installed scroll report, size batch and deferred handoff together. */
function tallRowScenario(source: string, mode: string): unknown {
  const factory: unknown = runInNewContext(
    String.raw`(function (source, mode) {
    function assert(value, message) { if (!value) throw new Error(message || "fixture invariant"); }
    assert.equal = (actual, expected, message) => { if (actual !== expected) throw new Error(message || "unexpected fixture value"); };
const functions = [
  'onScroll', 'updateScroll', 'hasRetiredEdgeMeasurement', 'clearEdgeAnchorRetake', 'recordEdgeAnchor', 'isEdgeAnchorAtEdge',
  'requestEdgeAnchorRetake', 'scheduleEdgeAnchorRetake', 'invalidateEdgeAnchorRetake', 'setPaddingTop',
  'readMeasuredListCross', 'releaseAnchorLockForReaderScroll', 'getDeferredSizePassBaseline',
  'getMeasuredRowInView', 'runOrScheduleMVCPRecalculate', 'flushItemSizeUpdates', 'hasActiveMVCPAnchorLock', 'isInMVCPActiveMode',
  'getStartOffsetAdjustment', 'commandHoldingScroller', 'commandPlacedAtItsTarget',
  'resolvePendingNativeMVCPAdjust', 'clampScrollOffset', 'shouldDeferPublicOnScroll',
  'cloneScrollEvent', 'clearFinishedBootstrapInitialScrollTargetIfMovedAway',
  'deferredSizePassWaits', 'resolveAnchorLock', 'updateAnchorLock', 'getId',
  'claimStaleEdgeAnchorRow', 'prepareMVCP', 'updateItemPositions',
  'applyItemSize', 'updateOneItemSize', 'updateOtherAxisSizeIfNeeded', 'requestAdjust',
  'findPositionIndexAtOrBeforeOffset', 'isEdgeAnchorUnderReader', 'findEdgeContainer',
  'findEdgeElement', 'findEdgeChild', 'getEdgeAnchorRowRect', 'edgeAnchorHead',
  'claimEdgeAnchorRow', 'measureEdgeAnchorShift',
];

function readFunction(source, name) {
  const start = source.indexOf('function ' + name + '(');
  const end = source.indexOf('\n}\n', start);
  assert(start >= 0 && end >= 0, name);
  return source.slice(start, end + 2);
}

function fold(runtime, ctx, options = {}) {
  runtime.updateItemPositions(ctx, false, {
    doMVCP: !!options.doMVCP,
    scrollBottomBuffered: 3000,
    scrollVelocity: 0,
    startIndex: 0,
  });
}

function loadRuntime(source) {
  const tolerance = source.match(/\nvar CROSS_WIDTH_CHANGE_PX = ([\d.]+);/)?.[1];
  const runtime = runInNewContext(
    functions.map((name) => readFunction(source, name)).join('\n') +
      '\n({ onScroll, updateScroll, recordEdgeAnchor, deferredSizePassWaits, runOrScheduleMVCPRecalculate, applyItemSize, flushItemSizeUpdates, updateAnchorLock, updateItemPositions, prepareMVCP, getDeferredSizePassBaseline, requestAdjust, setPaddingTop })',
    {
      peek$: (ctx, signal) => ctx.values.get(signal),
      set$: (ctx, signal, value) => ctx.values.set(signal, value),
      getItemSize: (ctx, key) => ctx.state.sizesKnown.get(key) ?? ctx.state.sizes.get(key),
      setSize: (ctx, key, size) => ctx.state.sizes.set(key, size),
      isItemSizeOscillating: () => false,
      roundSize: Math.round,
      getScrollVelocity: () => 0,
      updateTotalSize: () => {},
      getContentSize: (ctx) => ctx.contentHeight,
      calculateItemsInView: (ctx, options) => {
        ctx.layouts.push({
          anchored: !!options?.doMVCP,
          follows: ctx.state.mvcpAnchorLock?.followsEdge ?? null,
          handoff: !!ctx.state.mvcpAnchorLock?.readerScrollHandoff,
        });
        const duringLayout = ctx.duringLayout;
        if (duringLayout) {
          ctx.duringLayout = undefined;
          duringLayout();
        }
        const pass = options?.doMVCP ? runtime.prepareMVCP(ctx, false, undefined, options.deferredReplaced, options.handoffEdgeMeasured, options.measuredAnchor) : undefined;
        fold(runtime, ctx, options);
        pass?.();
      },
      getReaderAnchor: () => undefined,
      drawRowsUntilDeferredPass: () => {},
      maybeUpdateAnchoredEndSpace: () => {},
      resumeReaderAnchor: (ctx) => { ctx.resumes++; },
      updateAdaptiveRender: (ctx) => { ctx.adaptiveReports++; },
      checkThresholds: (ctx) => { ctx.thresholdChecks++; },
      checkFinishedScroll: (ctx) => { ctx.commandChecks++; },
      beginReachedEdgeUserScroll: () => undefined,
      scrollTo: (ctx, args) => ctx.commandWrites.push(args.offset),
      trackInitialScrollNativeProgress: () => {},
      shouldQueueNativeMVCPAdjust: () => false,
      scheduleFullDrawDistancePrewarm: () => {},
      ReactDOM: { flushSync: (run) => run() },
      flushSync: (run) => run(),
      Platform: { OS: 'web' },
      IS_DEV: false,
      CROSS_WIDTH_CHANGE_PX: Number(tolerance),
      NATIVE_END_CLAMP_EPSILON: 1,
      EDGE_POSITION_EPSILON: 1,
      MVCP_POSITION_EPSILON: 0.1,
      MVCP_ANCHOR_LOCK_TTL_MS: 300,
      MVCP_ANCHOR_LOCK_QUIET_PASSES_TO_RELEASE: 2,
    },
  );
  return runtime;
}

function freshContext(runtime, source) {
  const data = ['before', 'edge', 'next', 'after'];
  const { scheduler, dispatch } = loadFrameScheduler(source);
  const values = new Map([
    ['numColumns', 1], ['readyToRender', true], ['stylePaddingTop', 0],
    ['headerSize', 0], ['alignItemsAtEndPadding', 0], ['scrollAdjustPending', 0],
  ]);
  const scroller = {
    scrollTop: 800,
    offsetWidth: 600,
    getBoundingClientRect: () => ({ top: 0, bottom: 400, height: 400, width: 600 }),
  };
  const ctx = {
    values, scroller, contentHeight: 4450, layouts: [], adjustments: [], publicReports: [],
    commandChecks: 0, thresholdChecks: 0, resumes: 0, adaptiveReports: 0, commandWrites: [],
    positionListeners: new Map(),
    runFrame: dispatch,
  };
  const state = ctx.state = {
    props: {
      data, keyExtractor: (key) => key, horizontal: false,
      maintainVisibleContentPosition: { data: true, size: true },
      onScroll: (event) => ctx.publicReports.push(event.nativeEvent.contentOffset.y),
    },
    positions: [0, 700, 1350, 1450],
    columns: [], columnSpans: [], idCache: data.slice(),
    indexByKey: new Map(data.map((item, index) => [item, index])),
    sizes: new Map(), sizesKnown: new Map([['before', 700], ['edge', 650], ['next', 100], ['after', 3000]]),
    measuredItemTypeByKey: new Map(), averagedSizeByKey: new Map(), averageSizes: {},
    itemFirstMeasuredInBatch: new Set(), itemTypeChangedInBatch: new Set(),
    scheduledWork: scheduler,
    mvcpAnchorLock: { id: 'next', position: 1350, quietPasses: 0, expiresAt: Infinity },
    idsInView: ['edge', 'next'],
    didContainersLayout: true,
    containerItemKeys: new Map([['edge', 1]]),
    refScroller: { current: {
      getScrollableNode: () => scroller,
      getCurrentScrollOffset: () => scroller.scrollTop,
    } },
    scroll: 800, scrollLength: 400,
    scrollLastCalculate: 800, scrollHistory: [], otherAxisSize: 600,
    startBuffered: 0, endBuffered: 3,
    scrollAdjustHandler: {
      getAdjust: () => 0,
      requestAdjust: (delta) => {
        ctx.adjustments.push(delta);
        const max = ctx.maxLanding ?? (ctx.contentHeight - state.scrollLength);
        scroller.scrollTop = Math.max(0, Math.min(max, scroller.scrollTop + delta));
        state.listMoveTo = scroller.scrollTop;
        state.listMoveIsClamp = false;
      },
    },
    triggerCalculateItemsInView: (options) => ctx.triggerLayout(options),
  };
  // The viewport and the connected edge elements are modeled. The installed
  // functions choose their element and own all scroll/anchor transitions.
  let growth = 0;
  let innerShift = 0;
  let beforeGrowth = 0;
  const makeNode = (name, range, key = 'edge') => ({
    name, isConnected: true, hasAttribute: () => false, ownerDocument: {
      createTreeWalker: (node) => {
        let text = { data: node.name };
        return { nextNode: () => { const result = text; text = null; return result; } };
      },
    },
    getBoundingClientRect: () => {
      const rowTop = state.positions[state.indexByKey.get(key)] + values.get('stylePaddingTop') - scroller.scrollTop;
      const [start, end] = range();
      return { top: rowTop + start, bottom: rowTop + end, height: end - start };
    },
  });
  let split = false;
  const prefix = makeNode('prefix', () => [0, 20 + growth + innerShift - (split ? 60 : 0)]);
  const middle = makeNode('middle', () => [20 + growth - 60, 20 + growth]);
  const reading = makeNode('reading', () => [20 + growth + innerShift, 140 + growth + innerShift]);
  const row = makeNode('edge', () => [0, 650 + growth]);
  let replacement;
  prefix.nextElementSibling = reading;
  row.firstElementChild = prefix;
  row.contains = (node) => node === prefix || (node === middle && split) || (node === reading && reading.isConnected) || node === replacement || node === row;
  ctx.viewRefs = new Map([[1, { current: row }]]);
  const beforeBody = makeNode('before-body', () => [630 + beforeGrowth, 700 + beforeGrowth], 'before');
  const beforeRow = makeNode('before-row', () => [0, 700 + beforeGrowth], 'before');
  beforeRow.firstElementChild = beforeBody;
  beforeRow.contains = (node) => node === beforeBody || node === beforeRow;
  state.containerItemKeys.set('before', 0);
  ctx.viewRefs.set(0, { current: beforeRow });
  ctx.shiftReading = () => { innerShift = 35; };
  ctx.splitPrefix = () => {
    split = true;
    prefix.nextElementSibling = middle;
    middle.nextElementSibling = reading;
  };
  ctx.replaceOldElement = () => {
    reading.isConnected = false;
    replacement = makeNode('replacement', () => [20 + growth, 140 + growth]);
    (split ? middle : prefix).nextElementSibling = replacement;
  };
  ctx.grow = (delta, key = 'edge') => {
    if (key === 'edge') growth = delta;
    if (key === 'before') beforeGrowth += delta;
    const previous = key === 'edge' ? 650 : state.sizesKnown.get(key);
    runtime.applyItemSize(ctx, key, { height: previous + delta, width: 600 }, undefined, 600);
    runtime.runOrScheduleMVCPRecalculate(ctx);
  };
  ctx.report = (y, contentInset) => {
    scroller.scrollTop = y;
    runtime.onScroll(ctx, { nativeEvent: {
      contentOffset: { x: 0, y },
      contentSize: { height: ctx.contentHeight, width: 600 },
      contentInset,
    } });
  };
  ctx.triggerLayout = (options) => {
    ctx.layouts.push({ anchored: !!options.doMVCP, follows: null, handoff: false });
    const pass = options.doMVCP ? runtime.prepareMVCP(ctx, false) : undefined;
    fold(runtime, ctx, options);
    pass?.();
  };
  runtime.recordEdgeAnchor(ctx);
  assert.equal(state.edgeAnchor?.node.name, 'reading');
  return ctx;
}

function snapshot(ctx) {
  const { state } = ctx;
  return {
    edge: state.edgeAnchor?.node.name ?? null,
    edgeOffset: state.edgeAnchor?.offset ?? null,
    edgeRemeasured: !!state.remeasuredKeys?.has('edge'),
    pending: state.scheduledWork.has('mvcpRecalculate'),
    lock: state.mvcpAnchorLock?.id ?? null,
    calc: ctx.layouts.length,
    public: ctx.publicReports.length,
    thresholds: ctx.thresholdChecks,
    dataNeedsScrollUpdate: !!state.dataChangeNeedsScrollUpdate,
    readerJumpReset: !!state.userScrollAnchorReset,
    native: state.lastNativeScroll ?? null,
    logical: state.scroll,
    physical: ctx.scroller.scrollTop,
    listMoveTo: state.listMoveTo ?? null,
    isListMove: state.scrollReportIsListMove ?? null,
    isClamp: state.scrollReportIsClamp ?? null,
  };
}

function review(runtime, source, mode) {
  const ctx = freshContext(runtime, source);
  const state = ctx.state;
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  state.nativeContentInset = insets;
  if (mode.startsWith('evidence-')) {
    const key = 'mvcpRecalculate';
    ctx.grow(40);
    fold(runtime, ctx);
    const frame = state.scheduledWork.frameData(key);
    const lock = state.mvcpAnchorLock;
    assert(frame && lock && !state.remeasuredKeys?.has('edge'), 'measure folded while frame waits');
    const refreshLock = () => runtime.updateAnchorLock(state, {
      dataChanged: true, anchorId: 'next', anchorPosition: state.positions[2],
      now: Date.now(), positionDiff: 0,
    });
    if (mode === 'evidence-structural') {
      // Preparation consumes the batch before applying any scroll adjustment.
      const pass = runtime.prepareMVCP(ctx, true);
      assert(pass && state.mvcpAnchorLock === lock && !ctx.adjustments.length);
    } else if (mode === 'evidence-recapture') {
      runtime.recordEdgeAnchor(ctx);
    } else if (mode === 'evidence-refresh' || mode === 'evidence-fresh' ||
               mode === 'evidence-replacement') {
      const effects = mode === 'evidence-replacement' ? [] : undefined;
      if (effects) {
        runtime.prepareMVCP(ctx, true, effects);
        state.scheduledWork.frame(() => {}, key, {});
        assert(state.scheduledWork.frameData(key) !== frame);
      } else {
        refreshLock();
        assert(state.mvcpAnchorLock !== lock && state.scheduledWork.frameData(key) === frame);
      }
      if (mode !== 'evidence-refresh') {
        ctx.grow(55);
        fold(runtime, ctx);
      }
      if (effects) effects[0]();
    } else {
      if (mode === 'evidence-dispatch') {
        ctx.runFrame();
      } else {
        ctx.report(1300);
        assert(state.userScrollAnchorReset);
      }
      assert(!state.scheduledWork.has(key));
      state.mvcpAnchorLock = undefined;
      ctx.report(800);
      if (state.userScrollAnchorReset) runtime.runOrScheduleMVCPRecalculate(ctx);
      refreshLock();
    }
    if (mode !== 'evidence-fresh' && mode !== 'evidence-replacement') ctx.shiftReading();
    const start = ctx.adjustments.length;
    const layouts = ctx.layouts.length;
    ctx.grow(10, 'next');
    assert(state.scheduledWork.has(key) && !state.remeasuredKeys?.has('edge'));
    ctx.report(825);
    return {
      handoff: ctx.layouts.slice(layouts).some((pass) => pass.handoff && pass.follows),
      adjustments: ctx.adjustments.slice(start),
    };
  }
  if (mode.startsWith('far-jump-')) {
    ctx.report(1300);
    assert(state.userScrollAnchorReset && !state.mvcpAnchorLock);
    // The jump mounts 'before' at its estimate.
    state.sizesKnown.delete('before');
    state.sizes.set('before', 700);
    state.idsInView = mode === 'far-jump-none-measured' ? ['before'] : ['before', 'edge', 'next'];
    if (mode === 'far-jump-locked') {
      runtime.updateAnchorLock(state, { dataChanged: true, anchorId: 'next', anchorPosition: state.positions[2], now: Date.now(), positionDiff: 0 });
    }
    if (mode === 'far-jump-command') state.scrollingTo = { animated: true, index: 3, offset: 1450, targetOffset: 1450 };
    const start = ctx.adjustments.length;
    const result = runtime.applyItemSize(ctx, 'before', { height: 260, width: 600 }, undefined, 600);
    runtime.flushItemSizeUpdates(ctx, result);
    return { adjustments: ctx.adjustments.slice(start), reset: !!state.userScrollAnchorReset };
  }
  if (mode === 'padding-off-edge') {
    state.mvcpAnchorLock.id = 'edge';
    state.mvcpAnchorLock.position = 700;
    ctx.grow(100);
    runtime.setPaddingTop(ctx, { stylePaddingTop: 150 });
    assert.equal(ctx.viewRefs.get(1).current.getBoundingClientRect().top, 50);
    ctx.report(800, insets);
    const afterReport = snapshot(ctx);
    ctx.runFrame();
    runtime.updateAnchorLock(state, { dataChanged: true, anchorId: 'edge', anchorPosition: 700, now: Date.now(), positionDiff: 0 });
    ctx.grow(15, 'before');
    ctx.report(805, insets);
    return { afterReport, adjustments: ctx.adjustments };
  }
  if (mode === 'landing-next-size') {
    state.scroll = ctx.scroller.scrollTop = 740;
    ctx.maxLanding = 770;
    runtime.requestAdjust(ctx, 60, false);
    assert.equal(state.scroll, 800);
    assert.equal(state.listMoveTo, 770);
    ctx.splitPrefix();
    ctx.adjustments.length = 0;
  }
  ctx.grow(100);
  if (mode === 'two-sizes') ctx.grow(100, 'next');
  if (mode === 'detached-next-size') {
    state.mvcpAnchorLock.id = 'edge';
    state.mvcpAnchorLock.position = 700;
    ctx.splitPrefix();
    ctx.replaceOldElement();
  }
  if (mode === 'first-measured-in-callback') {
    state.sizesKnown.delete('next');
    state.sizes.set('next', 100);
    let inside;
    state.props.onItemSizeChanged = ({ itemKey }) => {
      assert.equal(itemKey, 'next');
      assert.equal(state.remeasuredKeys.size, 1);
      assert(state.itemFirstMeasuredInBatch.has('next'));
      assert.equal(state.mvcpDeferredFirstMeasured, undefined);
      ctx.report(800, insets);
      inside = snapshot(ctx);
    };
    const result = runtime.applyItemSize(ctx, 'next', { height: 150, width: 600 }, undefined, 600);
    runtime.flushItemSizeUpdates(ctx, result);
    assert(state.mvcpDeferredFirstMeasured.has('next'));
    return { inside, after: snapshot(ctx), adjustments: ctx.adjustments, layouts: ctx.layouts };
  }
  if (mode === 'running') {
    let inside;
    ctx.duringLayout = () => {
      const waits = runtime.deferredSizePassWaits(state);
      assert(!state.scheduledWork.has('mvcpRecalculate'));
      ctx.report(800);
      inside = { ...snapshot(ctx), waits, runningMVCP: !!state.mvcpDeferredSizePassRunning, runningReader: !!state.readerAnchorDeferredPass };
    };
    ctx.runFrame();
    return { inside, after: snapshot(ctx), adjustments: ctx.adjustments, layouts: ctx.layouts };
  }
  assert(state.scheduledWork.has('mvcpRecalculate'));
  const beforeReport = snapshot(ctx);
  ctx.report(800, insets);
  const afterReport = snapshot(ctx);
  if (mode === 'two-sizes') ctx.report(825);
  if (mode === 'landing-next-size' || mode === 'detached-next-size') {
    if (mode === 'detached-next-size') ctx.runFrame();
    runtime.updateAnchorLock(state, { dataChanged: true, anchorId: 'next', anchorPosition: state.positions[2], now: Date.now(), positionDiff: 0 });
    ctx.maxLanding = undefined;
    ctx.grow(115);
    ctx.report(805);
  }
  return { beforeReport, afterReport, after: snapshot(ctx), adjustments: ctx.adjustments, layouts: ctx.layouts };
}
    return review(loadRuntime(source), source, mode);
  })`,
    { runInNewContext, loadFrameScheduler },
  );
  if (typeof factory !== "function")
    throw new Error("missing tall-row runtime");
  const result: unknown = Reflect.apply(factory, undefined, [source, mode]);
  return result;
}

// Feed the real adjust signal through the installed handler and React writer.
// The DOM only records the actual scrollTo displacement.
function installFoldWriter(source: string, ctx: object) {
  const start = source.indexOf("var ScrollAdjustHandler = class");
  const end = source.indexOf("\n};", start);
  if (start < 0 || end < 0) throw new Error("missing adjust handler");
  runInNewContext(
    `
    const React3 = { useRef: current => ({ current }), useCallback: f => f };
    const React3__namespace = React3;
    const useStateContext = () => ctx;
    const listeners = new Map(), values = new Map();
    const useValueListener$ = (key, listener) => listeners.set(key, listener);
    const peek$ = (_, key) => values.get(key);
    const set$ = (_, key, value) => { values.set(key, value); listeners.get(key)?.(); };
    ${moduleVar(source, "LEGEND_LIST_CONTENT_CONTAINER_CLASS")}
    ${sliceFunction(source, "getScrollAdjustTarget")}
    ${sliceFunction(source, "announcesScrollerMoves")}
    ${sliceFunction(source, "moveScrollerAnnounced")}
    ctx.scroller.scrollTo = ({top}) => {
      ctx.writes.push(top - ctx.scroller.scrollTop);
      ctx.scroller.scrollTop = top;
    };
    ${source.slice(start, end + 3)}
    ${["shouldAbsorbAdjustInLayout", "getScrollAdjustAxis", "scrollAdjustBy", "liveSizeAdjustBase", "accountListMove", "ScrollAdjust"].map((name) => sliceFunction(source, name)).join("\n")}
    ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
    ScrollAdjust();
  `,
    { ctx },
  );
}

function foldAdjustment(top: number, max: number) {
  const scroller = {
    scrollTop: top,
    querySelector: () => null,
    scrollHeight: max + 400,
    clientHeight: 400,
  };
  const data = ["upper", "fold", "indicator"];
  const writes: number[] = [];
  const readerTravel: number[] = [];
  const state = {
    scrollHistory: [],
    listMoveTo: top,
    scroll: top,
    scrollLength: 400,
    committedRowSize: max + 400,
    idsInView: ["indicator"],
    didContainersLayout: true,
    positions: [top, top + 100, top + 224],
    scheduledWork: { frameData: () => undefined, has: () => false },
    itemTypeChangedInBatch: new Set<string>(),
    indexByKey: new Map(data.map((key, i) => [key, i])),
    props: {
      data,
      keyExtractor: (key: string) => key,
      maintainVisibleContentPosition: { data: true, size: true },
    },
    idCache: [],
    sizesKnown: new Map(data.map((key) => [key, 52])),
    rowExtentOwner: () => true,
    rowTracking: { anchor: () => "fold" },
    refScroller: { current: { getScrollableNode: () => scroller } },
    scrollAdjustHandler: {
      getAdjust: () => 0,
      requestAdjust: () => {
        const target = state.scroll;
        if (target === scroller.scrollTop) return;
        writes.push(target - scroller.scrollTop);
        scroller.scrollTop = target;
        state.listMoveTo = target;
      },
    },
  };
  return { state, scroller, writes, readerTravel, contentSize: max + 400 };
}

describe("@legendapp/list web patch", () => {
  const require = createRequire(import.meta.url);
  // The package's `exports` map hides `package.json` and has no main entry;
  // every entry point sits in the package root, so a subpath's directory is
  // that root.
  const packageDir = dirname(require.resolve("@legendapp/list/react"));

  // `react.*` is the `@legendapp/list/react` entry the chat timeline imports;
  // the `react-native.web.*` pair carries the same code for the other entry.
  for (const file of [
    "react.js",
    "react.mjs",
    "react-native.web.js",
    "react-native.web.mjs",
  ]) {
    it.each([
      [2, 1, false, false, 1000, 0],
      [2, 1, false, false, 999, 0],
      [2, 1, false, false, 998, -20],
      [1, 1, false, false, 1000, -20],
      [2, 0, false, false, 1000, -20],
      [2, 1, true, false, 1000, -20],
      [2, 1, false, true, 1000, -20],
    ] as const)(
      `${file} holds only the shrinking end command %i/%i animated %s data %s at %i`,
      (...[index, viewPosition, animated, changed, top, expected]) => {
        const { prepare, adjust } = loadPrepareEdgePass(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const command = {
          index,
          viewPosition,
          viewOffset: -5,
          animated,
          targetOffset: 1000,
          itemSize: 52,
        };
        const ctx = { ...foldAdjustment(top, 1200), rowReserve: 20 };
        Object.assign(ctx.state, { scrollingTo: command });
        const shrink = () => {
          ctx.state.positions[index] -= 20;
        };
        if (changed) adjust(ctx, shrink, 0);
        else {
          const apply = prepare(ctx);
          expect(apply).toBeDefined();
          shrink();
          apply?.();
        }
        expect(ctx.writes).toEqual(expected ? [expected] : []);
        // Only a placed command carries its target through an adjustment.
        expect(command.targetOffset).toBe(
          1000 + (animated || Math.abs(top - 1000) > 1 ? 0 : expected),
        );
      },
    );

    it(`${file} lets the fold handle a returning inset even with an opening correction queued`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const body = [
        "hasActiveInitialScroll",
        "readerAnchorHasOtherOwner",
        "getReaderAnchor",
        "readerAnchorCandidateSurvives",
        "hasReaderAnchorCandidate",
        "getContentInsetEndAdjustmentEnd",
        "getContentInsetEnd",
        "isOffsetInitialScrollSession",
        "getObservedBootstrapInitialScrollOffset",
        "getPreservedEndAnchorOffsetDiff",
        "schedulePreservedEndAnchorCorrection",
        "schedulePreservedEndAnchorCorrectionFrame",
        "retargetActiveInitialScrollAtEnd",
        "updateContentInsetEndAdjustment",
      ]
        .map((name) => sliceFunction(source, name))
        .join("\n");
      const requestAdjust = vi.fn();
      const recheck = vi.fn();
      const advance = vi.fn(() => true);
      const frames: Array<() => void> = [];
      const state = {
        props: {
          data: ["end"],
          keyExtractor: (key: string) => key,
          contentInsetEndAdjustment: 188,
        },
        indexByKey: new Map([["end", 0]]),
        refScroller: { current: null },
        scheduledWork: { has: () => false },
        didFinishInitialScroll: false,
        initialScroll: { viewPosition: 1 },
        scroll: 1060,
        scrollLength: 500,
      };
      const inset = () => {
        runInNewContext(
          body + "\nupdateContentInsetEndAdjustment({state},162)",
          {
            state,
            requestAdjust,
            advanceCurrentInitialScrollSession: advance,
            scheduleReaderAnchorRecheck: recheck,
            updateScroll: () => undefined,
            peek$: () => true,
            resolveInitialScrollOffset: () => 1160,
            getContentSize: () => 1660,
            DEFAULT_BOOTSTRAP_REVEAL_EPSILON: 1,
            requestAnimationFrame: (frame: () => void) => frames.push(frame),
          },
        );
      };
      inset();
      expect(advance).toHaveBeenCalledOnce();
      state.didFinishInitialScroll = true;
      inset();
      expect(frames).toHaveLength(1);
      Object.assign(state, { rowTracking: {}, rowExtentOwner: () => false });
      state.props.data.push("one", "two");
      frames.shift()?.();
      inset();
      Object.assign(state, {
        readerAnchorCommitted: { candidates: [{ key: "end" }] },
      });
      inset();
      expect(recheck).toHaveBeenCalledOnce();
      Object.assign(state, {
        readerAnchorCommitted: undefined,
        initialScroll: undefined,
      });
      inset();
      expect(frames).toHaveLength(0);
      expect(requestAdjust).not.toHaveBeenCalled();
      Object.assign(state, { rowTracking: undefined });
      inset();
      expect(requestAdjust).toHaveBeenCalledWith(expect.anything(), 26, true);
    });

    it(`${file} matches React throughout fractional release, including the last pixel`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      for (const total of [15868.5, 15868.125, 15868.703125]) {
        for (const held of [0, 12.375]) {
          const box = loadReserveBox(source);
          expect(box.write(64)).toBeUndefined();
          expect(box.commit(total, held)).toBe(total + 64 + held);
          const release = Array.from(
            { length: 14 },
            (_, i) => 64 * (1 - (i + 1) / 18) ** 3,
          );
          for (const size of [...release, 0.7033859863703793, 0]) {
            const height = box.write(size);
            expect(height).toBe(box.commit(total, held));
            expect(height).toBe(total + size + held);
          }
          box.write(5.125);
          expect(box.write(1.25)).toBe(box.commit(total, held));
          box.unmount();
          expect(box.write(0)).toBe(total + 1.25 + held);
          box.commit(total, held);
          box.replace();
          expect(box.write(12)).toBe(total + held);
        }
      }
    });

    it(`${file} carries the verified last step through two prefix adjustments before a report`, () => {
      const { record, adjust, report } = loadPrepareEdgePass(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const ctx = foldAdjustment(15489, 15500);
      ctx.scroller.scrollTop = 15492;
      record(ctx, 15489);
      ctx.state.rowExtentOwner = () => false;
      for (const delta of [-13380, 40]) {
        adjust(
          ctx,
          () => {
            ctx.state.positions[2] += delta;
            ctx.contentSize += delta;
          },
          0,
        );
      }
      expect(ctx.writes).toEqual([-13380, 40]);
      expect(ctx.scroller.scrollTop).toBe(2152);
      expect(ctx.state.scroll).toBe(2152);
      ctx.scroller.scrollTop += 1;
      report(ctx);
      expect(ctx.readerTravel).toEqual([1]);
    });

    it.each([-1, 0, 1])(
      `${file} keeps %i pending reader pixels through a clamp before prepare`,
      (pending) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const { adjust, report } = loadPrepareEdgePass(source);
        const ctx = foldAdjustment(2079, 2079);
        installFoldWriter(source, ctx);
        Object.assign(ctx.state.scheduledWork, { cancel: () => {} });
        Object.assign(ctx.state, {
          scroll: 2082,
          listMoveTo: 2082 - pending,
          liveSizeAdjustGeneration: 0,
        });
        adjust(
          ctx,
          () => {
            ctx.contentSize = ctx.scroller.scrollHeight = 16000;
            ctx.state.positions[1] += 13380;
            ctx.state.positions[2] += 13380;
          },
          0,
        );
        expect(ctx.scroller.scrollTop).toBe(15459);
        expect(ctx.state.listMoveTo).toBe(15459 - pending);
        report(ctx);
        report(ctx);
        expect(ctx.readerTravel).toEqual(pending ? [1] : []);
      },
    );

    it(`${file} preserves pending travel across a glide between prefix adjustments`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { adjust, record, report } = loadPrepareEdgePass(source);
      const ctx = foldAdjustment(15483, 15500);
      installFoldWriter(source, ctx);
      Object.assign(ctx.state.scheduledWork, { cancel: () => {} });
      Object.assign(ctx.state, {
        listMoveTo: 15484,
        liveSizeAdjustGeneration: 0,
      });
      for (const delta of [-13380, 13380]) {
        adjust(
          ctx,
          () => {
            ctx.contentSize += delta;
            ctx.scroller.scrollHeight = ctx.contentSize;
            ctx.state.positions[1] += delta;
            ctx.state.positions[2] += delta;
          },
          0,
        );
        expect(ctx.state.listMoveTo).toBe(ctx.scroller.scrollTop + 1);
        if (delta < 0) {
          const before = ctx.scroller.scrollTop;
          ctx.scroller.scrollTop += 3;
          record(ctx, before);
          ctx.state.rowExtentOwner = () => false;
        }
      }
      expect(ctx.scroller.scrollTop).toBe(15486);
      report(ctx);
      report(ctx);
      expect(ctx.readerTravel).toEqual([1]);
    });

    it.each([-1, 0, 1])(
      `${file} preserves %i px of unreported reader travel across size, glide and prefix changes`,
      (travel) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const { prepare, adjust, record, report } = loadPrepareEdgePass(source);
        const ctx = foldAdjustment(1000, 1200);
        installFoldWriter(source, ctx);
        Object.assign(ctx.state.scheduledWork, { cancel: () => {} });
        const shift = () => {
          ctx.state.positions[1] += 40;
          ctx.state.positions[2] += 40;
        };
        ctx.scroller.scrollTop += travel;
        const finish = prepare(ctx);
        if (!finish) throw new Error("missing size pass");
        shift();
        finish();
        const before = ctx.scroller.scrollTop;
        expect(before).toBe(1040 + travel);
        expect(ctx.state.listMoveTo).toBe(1040);
        ctx.scroller.scrollTop += 3;
        record(ctx, before);
        ctx.state.rowExtentOwner = () => false;
        adjust(ctx, shift, 0);
        expect(ctx.scroller.scrollTop).toBe(1083 + travel);
        expect(ctx.state.listMoveTo).toBe(1083);
        report(ctx);
        report(ctx);
        expect(ctx.readerTravel).toEqual(travel ? [1] : []);
      },
    );

    it.each([2098, 2104])(
      `${file} accounts for a native clamp at %i through the real writer`,
      (max) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        for (const pending of [-1, 0, 1]) {
          const { adjust, report } = loadPrepareEdgePass(source);
          const ctx = foldAdjustment(15483, 15500);
          installFoldWriter(source, ctx);
          Object.assign(ctx.state.scheduledWork, { cancel: () => {} });
          Object.assign(ctx.state, {
            listMoveTo: 15483 - pending,
            liveSizeAdjustGeneration: 0,
          });
          adjust(
            ctx,
            () => {
              ctx.scroller.scrollTop = max;
              ctx.contentSize = ctx.scroller.scrollHeight = max + 400;
              ctx.state.positions[1] -= 13380;
              ctx.state.positions[2] -= 13444;
            },
            0,
          );
          expect(ctx.writes).toEqual(max === 2104 ? [-1] : []);
          expect(ctx.state.scroll).toBe(ctx.scroller.scrollTop);
          report(ctx);
          expect(ctx.readerTravel).toEqual(pending ? [1] : []);
        }
      },
    );

    it.each(["matching", "pending", "before read-back", "after read-back"])(
      `${file} accounts for a full native clamp with a reader report %s`,
      (timing) => {
        const { adjust, record, report } = loadPrepareEdgePass(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const ctx = foldAdjustment(15483, 15500);
        Object.assign(ctx.state.scheduledWork, { cancel: () => {} });
        if (timing !== "pending") record(ctx, ctx.scroller.scrollTop);
        if (timing === "pending") {
          // An earlier live adjustment has accounted for all but one pixel.
          Object.assign(ctx.state, {
            listMoveTo: 15484,
            liveSizeAdjustGeneration: 0,
          });
        }
        const adjustScroll = ctx.state.scrollAdjustHandler.requestAdjust;
        if (timing === "before read-back") {
          ctx.state.scrollAdjustHandler.requestAdjust = () => {
            adjustScroll();
            ctx.scroller.scrollTop -= 1;
          };
        }
        adjust(
          ctx,
          () => {
            ctx.scroller.scrollTop = 2098;
            ctx.contentSize = ctx.scroller.scrollHeight = 2498;
            ctx.state.positions[1] -= 13380;
            ctx.state.positions[2] -= 13444;
          },
          0,
        );
        expect(ctx.writes).toEqual([]);
        expect(ctx.state.scroll).toBe(ctx.scroller.scrollTop);
        if (timing === "after read-back") ctx.scroller.scrollTop -= 1;
        report(ctx);
        expect(ctx.readerTravel).toEqual(timing === "matching" ? [] : [1]);
      },
    );

    it.each([
      "current",
      "stale",
      "replaced",
      "upper",
      "touch",
      "command",
      "reader",
    ])(
      `${file} preserves deferred prefix displacement after an unanchored layout with %s`,
      (mode) => {
        const { prepare } = loadPrepareEdgePass(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const ctx = foldAdjustment(1900, 2100);
        Object.assign(ctx.state, {
          useInstalledLockResolver: true,
          mvcpDeferredSizePassRunning: true,
          mvcpDeferredBaseline: new Map([
            ["upper", 1900],
            ["fold", 2000],
            ["indicator", 2124],
          ]),
          mvcpDeferredBaselineCurrentCount: 3,
          mvcpAnchorLock: {
            id: "indicator",
            position: 2124,
            expiresAt: 1500,
            quietPasses: 0,
          },
        });
        Object.assign(ctx.state.scheduledWork, { cancel: () => {} });
        ctx.state.positions[1] += 40;
        ctx.state.positions[2] += 20;
        if (mode === "stale")
          Object.assign(ctx.state, { mvcpDeferredBaselineCurrentCount: 1 });
        if (mode === "replaced") ctx.state.itemTypeChangedInBatch.add("fold");
        if (mode === "upper")
          Object.assign(ctx.state, {
            mvcpAnchorLock: {
              id: "upper",
              position: 1900,
              expiresAt: 1500,
              quietPasses: 0,
            },
          });
        if (mode === "touch")
          Object.assign(ctx.state, { touchScroll: { touching: true } });
        if (mode === "command")
          Object.assign(ctx.state, { scrollingTo: { offset: 1900 } });
        if (mode === "reader") ctx.state.rowExtentOwner = () => false;
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        pass?.();
        const expected = mode === "upper" || mode === "stale" ? [] : [20];
        if (mode === "current") expected[0] = 40;
        expect(ctx.writes).toEqual(expected);
        if (mode === "current") {
          Object.assign(ctx.state, {
            mvcpDeferredBaseline: new Map([
              ["upper", 1900],
              ["fold", 2040],
              ["indicator", 2144],
            ]),
          });
          prepare(ctx)?.();
          expect(ctx.writes).toEqual([40]);
        }
      },
    );

    it.each([
      { max: 2104, step: -1 },
      { max: 2098, step: 0 },
    ])(
      `${file} pays only the remaining displacement at a new maximum of $max`,
      ({ max, step }) => {
        const { adjust } = loadPrepareEdgePass(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const ctx = foldAdjustment(15483, 15500);
        adjust(
          ctx,
          () => {
            ctx.scroller.scrollTop = max;
            ctx.contentSize = max + 400;
            ctx.state.positions[1] -= 13380;
            ctx.state.positions[2] -= 13380 + 64;
          },
          0,
        );
        expect(ctx.writes).toEqual(step ? [step] : []);
      },
    );
    it.each([true, false])(
      `${file} respects a prior clamp with follow %s`,
      (follow) => {
        const { adjust } = loadPrepareEdgePass(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const ctx = foldAdjustment(2079, 2079);
        ctx.state.scroll = 2082;
        ctx.state.rowExtentOwner = () => follow;
        // The last end request can still be identifiable after its resolver
        // was retired. A later prefix restore must use the clamped offset.
        Object.assign(ctx.state, {
          pendingEnd: { promise: Promise.resolve(), resolve: () => {} },
        });
        adjust(
          ctx,
          () => {
            ctx.contentSize = 16000;
            ctx.state.positions[1] += 13380;
            ctx.state.positions[2] += 13380;
          },
          0,
        );
        expect(ctx.scroller.scrollTop).toBe(15459);
      },
    );
    it(`${file} counts a header once and preserves the upper anchor over a closing part`, () => {
      const { adjust } = loadPrepareEdgePass(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const ctx = foldAdjustment(900, 1200);
      ctx.state.idsInView = ["upper"];
      adjust(
        ctx,
        () => {
          ctx.state.positions[1] += 90;
          ctx.state.positions[2] += 26;
        },
        13,
      );
      expect(ctx.writes).toEqual([13]);
    });
    it(`${file} does not classify a reader one pixel away as a prior clamp`, () => {
      const { adjust } = loadPrepareEdgePass(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const ctx = foldAdjustment(2078, 2079);
      ctx.state.scroll = 2082;
      ctx.state.rowExtentOwner = () => false;
      adjust(
        ctx,
        () => {
          ctx.contentSize = 16000;
          ctx.state.positions[2] += 13380;
        },
        0,
      );
      // The pre-existing data pass still uses the reported offset.
      expect(ctx.scroller.scrollTop).toBe(15462);
    });
    it(`${file} reselects the closing row after a lower lock expires and on a deferred pass`, () => {
      const { adjust, prepare } = loadPrepareEdgePass(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const ctx = foldAdjustment(1900, 2100);
      Object.assign(ctx.state, { useInstalledLockResolver: true });
      adjust(
        ctx,
        () => {
          ctx.state.positions[2] -= 10;
        },
        0,
      );
      for (let i = 0; i < 2; i++) prepare(ctx)?.();
      expect(ctx.state).toHaveProperty("mvcpAnchorLock", undefined);
      Object.assign(ctx.state, {
        mvcpDeferredSizePassRunning: true,
        mvcpAnchorLock: {
          id: "indicator",
          position: ctx.state.positions[2],
          expiresAt: 999,
          quietPasses: 0,
        },
      });
      Object.assign(ctx.state.scheduledWork, { cancel: () => {} });
      adjust(
        ctx,
        () => {
          ctx.state.positions[1] += 40;
          ctx.state.positions[2] += 20;
        },
        0,
      );
      expect(ctx.writes).toEqual([40]);
    });
    it.each([
      { target: "an offset", command: { offset: 300, animated: false } },
      { target: "a row", command: { index: 3, offset: 300, animated: true } },
    ])(
      `${file} yields the initial scroll in flight to a command for $target`,
      ({ command }) => {
        const { scrollTo, writes } = loadScrollRuntime(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const { ctx, state, isReadyToRender } = initialScrollInFlight();

        scrollTo(ctx, command);

        expect(state.didFinishInitialScroll).toBe(true);
        expect(isReadyToRender()).toBe(true);
        expect(state.initialScrollSession).toBeUndefined();
        expect(state.initialScroll).toBeUndefined();
        expect(state.preservedEndAnchorCorrection).toBeUndefined();
        expect(state.scrollingTo).toMatchObject(command);
        expect(state.scrollingTo?.isInitialScroll).toBeUndefined();
        expect(writes).toEqual([command.offset]);
      },
    );

    it.each([
      {
        write: "the initial scroll's own next dispatch",
        arrange: (): void => undefined,
        params: { isInitialScroll: true, offset: 950 },
      },
      {
        write: "a write that records no command",
        arrange: (): void => undefined,
        params: { noScrollingTo: true, offset: 300 },
      },
      {
        write: "a command after the initial scroll has finished",
        arrange: (state: InitialScrollState): void => {
          state.didFinishInitialScroll = true;
        },
        params: { offset: 300 },
      },
      {
        write: "a command with no initial scroll in flight",
        arrange: (state: InitialScrollState): void => {
          state.scrollingTo = undefined;
        },
        params: { offset: 300 },
      },
    ])(`${file} does not yield the initial scroll to $write`, (row) => {
      const { scrollTo } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state, isReadyToRender } = initialScrollInFlight();
      row.arrange(state);
      const finished = state.didFinishInitialScroll;
      const target = state.initialScroll;
      const correction = state.preservedEndAnchorCorrection;

      scrollTo(ctx, row.params);

      expect(state.didFinishInitialScroll).toBe(finished);
      expect(isReadyToRender()).toBe(false);
      expect(state.initialScroll).toBe(target);
      expect(state.preservedEndAnchorCorrection).toBe(correction);
      expect(state.initialScrollSession?.bootstrap).toBeDefined();
    });

    if (file.startsWith("react.")) {
      describe(`${file} the finish of the initial scroll to the end`, () => {
        const load = (): InitialScrollToEnd =>
          loadInitialScrollToEnd(readFileSync(join(packageDir, file), "utf8"));

        it("comes with its write when the rows are measured and the scroller has arrived, and follows the end its re-layout moves", () => {
          const list = load();

          list.dispatch(false);

          expect(list.state.didFinishInitialScroll).toBe(true);
          expect(list.isReadyToRender()).toBe(true);
          list.settle();
          expect(list.scroller.scrollTop).toBe(END_AFTER_FINISH);
        });

        it.each([
          {
            reason: "the scroller stops short of the target",
            arrange: (list: InitialScrollToEnd): void => {
              list.reach(END_AT_DISPATCH - 100);
            },
            animated: false,
          },
          {
            reason: "the rows are not measured",
            arrange: (list: InitialScrollToEnd): void => {
              list.state.didContainersLayout = false;
            },
            animated: false,
          },
          {
            reason: "the scroll is animated",
            arrange: (): void => undefined,
            animated: true,
          },
        ])("does not come with its write while $reason", (row) => {
          const list = load();
          row.arrange(list);

          list.dispatch(row.animated);

          expect(list.state.didFinishInitialScroll).toBe(false);
          expect(list.isReadyToRender()).toBe(false);
          expect(list.state.scrollingTo).toMatchObject({
            isInitialScroll: true,
          });
        });

        const takeovers = [
          {
            who: "a jump",
            take: (list: InitialScrollToEnd): void => {
              list.handle.scrollToOffset(300);
            },
            lands: 300,
          },
          {
            who: "a jump that waits for the layout",
            take: (list: InitialScrollToEnd): void => {
              list.state.didDataChange = true;
              list.handle.scrollToOffset(300);
              list.state.didDataChange = false;
            },
            lands: 300,
          },
          {
            who: "a jump that has settled",
            take: (list: InitialScrollToEnd): void => {
              list.handle.scrollToOffset(300);
              list.finish();
            },
            lands: 300,
          },
          {
            who: "the reader's input",
            take: (list: InitialScrollToEnd): void => {
              list.handle.retireReaderAnchor();
            },
            lands: END_AT_DISPATCH,
          },
        ];

        it.each(takeovers)(
          "leaves the view to $who in its re-layout",
          (row) => {
            const list = load();
            list.onSettledLayout(() => {
              row.take(list);
            });

            list.dispatch(false);
            list.settle();

            expect(list.isReadyToRender()).toBe(true);
            expect(list.scroller.scrollTop).toBe(row.lands);
          },
        );

        it.each([
          {
            view: "a scroller at the target, unreported",
            stands: END_AT_DISPATCH,
            inFrame: (): void => undefined,
          },
          {
            view: "a scroller short of the target",
            stands: END_AT_DISPATCH - 100,
            inFrame: (): void => undefined,
          },
          {
            view: "a scroller that arrives in that frame",
            stands: END_AT_DISPATCH - 100,
            inFrame: (list: InitialScrollToEnd): void => {
              list.scroller.scrollTop = END_AT_DISPATCH;
            },
          },
          {
            view: "the app's scroll to the end in flight",
            stands: END_AT_DISPATCH,
            inFrame: (list: InitialScrollToEnd): void => {
              list.handle.scrollToEnd();
            },
          },
          {
            view: "the app's settled scroll to the end",
            stands: END_AT_DISPATCH,
            inFrame: (list: InitialScrollToEnd): void => {
              list.handle.scrollToEnd();
              list.finish();
            },
          },
        ])("takes $view to the end its re-layout moves", (row) => {
          const list = load();
          list.reach(END_AT_DISPATCH - 100);
          list.dispatch(false);
          list.reach(END_AT_DISPATCH);
          list.scroller.scrollTop = row.stands;
          list.finish();
          expect(list.state.didFinishInitialScroll).toBe(false);

          row.inFrame(list);
          list.settle();

          expect(list.isReadyToRender()).toBe(true);
          expect(list.scroller.scrollTop).toBe(END_AFTER_FINISH);
        });

        it("leaves the end to the app's own command that waits behind a scroll to the end in flight", () => {
          const list = load();
          list.reach(END_AT_DISPATCH - 100);
          list.dispatch(false);
          list.reach(END_AT_DISPATCH);
          list.scroller.scrollTop = END_AT_DISPATCH;
          list.finish();

          list.handle.scrollToEnd();
          list.handle.queueScrollToEnd();
          list.settle();

          expect(list.state.scrollingTo).toMatchObject({ animated: true });
          expect(list.scroller.scrollTop).toBe(END_AFTER_FINISH);
        });

        it("cancels only the matching queued end promise and preserves a newer reader lock", () => {
          const list = load();
          const first: unknown = list.handle.queueScrollToEnd();
          const second: unknown = list.handle.queueScrollToEnd();

          expect(list.handle.cancelPendingEndScroll(first)).toBe(false);
          expect(list.handle.cancelPendingEndScroll(second)).toBe(true);
          const lock = { id: "fresh-reader-anchor" };
          list.state.mvcpAnchorLock = lock;

          expect(list.handle.cancelPendingEndScroll(second)).toBe(false);
          expect(list.state.mvcpAnchorLock).toBe(lock);
        });

        it("does not let a finished end promise cancel work or clear a fresh anchor lock", () => {
          const list = load();
          const finished: unknown = list.handle.scrollToEnd();
          list.finish();
          const lock = { id: "post-finish-reader-anchor" };
          list.state.mvcpAnchorLock = lock;

          expect(list.handle.cancelPendingEndScroll(finished)).toBe(false);
          expect(list.state.mvcpAnchorLock).toBe(lock);
        });

        it("keeps the heights above the reader's view when their input ends it in the frame it waits for", () => {
          const list = load();
          list.reach(END_AT_DISPATCH - 100);
          list.dispatch(false);
          list.reach(END_AT_DISPATCH);
          list.scroller.scrollTop = END_AT_DISPATCH;
          list.finish();
          const { totalSize } = list.state;

          list.handle.retireReaderAnchor();
          list.settle();

          expect(list.state.totalSize).toBe(totalSize);
        });

        it.each([
          ...takeovers,
          {
            who: "a jump that waits for the layout behind a scroll to the end in flight",
            take: (list: InitialScrollToEnd): void => {
              list.handle.scrollToEnd();
              list.state.didDataChange = true;
              list.handle.scrollToOffset(300);
              list.state.didDataChange = false;
            },
            lands: 300,
          },
          {
            who: "the reader's scroll",
            take: (list: InitialScrollToEnd): void => {
              list.scroller.scrollTop = 900;
              list.state.scroll = 900;
              list.state.scrollPending = 900;
            },
            lands: 900,
          },
        ])("leaves the view to $who in the frame it waits for", (row) => {
          const list = load();
          list.reach(END_AT_DISPATCH - 100);
          list.dispatch(false);
          // The rest of the range comes with the next layout.
          list.reach(END_AT_DISPATCH);
          list.scroller.scrollTop = END_AT_DISPATCH;
          list.finish();
          expect(list.state.didFinishInitialScroll).toBe(false);

          row.take(list);
          list.settle();

          expect(list.isReadyToRender()).toBe(true);
          expect(list.scroller.scrollTop).toBe(row.lands);
        });
      });
    }

    it(`${file} leaves the scroller to a command issued while the initial scroll yields`, () => {
      const { scrollTo, writes } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state } = initialScrollInFlight();
      state.props.onLoad = () => {
        scrollTo(ctx, { offset: 600, animated: false });
      };

      scrollTo(ctx, { offset: 300, animated: false });

      expect(state.scrollingTo?.offset).toBe(600);
      expect(state.scrollPending).toBe(600);
      expect(writes).toEqual([600]);
    });

    it(`${file} delivers the report held at the yield at the offset the scroller holds on the next frame`, () => {
      const { scrollTo } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state, runFrames } = initialScrollInFlight();
      const delivered: number[] = [];
      state.props.onScroll = (report) => {
        delivered.push(report.nativeEvent.contentOffset.y);
      };
      state.deferredPublicOnScrollEvent = scrollReport(900);
      // The scroller clamps the command's write short of its target.
      state.refScroller.current = { getCurrentScrollOffset: () => 250 };

      scrollTo(ctx, { offset: 300, animated: false });
      expect(state.scroll).toBe(300);
      runFrames();

      expect(delivered).toEqual([250]);
    });

    it(`${file} clears prior mvcpAnchorLock on a moving offset command before animated recalc while keeping initial, noScrollingTo, and same-offset locks`, () => {
      const { scrollTo, writes, updateScrollLocks } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state } = initialScrollInFlight();
      state.didFinishInitialScroll = true;
      state.scrollingTo = undefined;
      state.scroll = 1400;

      const tailLock = {
        id: "tail",
        position: 1400,
        quietPasses: 0,
        expiresAt: 2000,
      };
      state.mvcpAnchorLock = tailLock;
      scrollTo(ctx, { offset: 400, animated: false });
      expect(updateScrollLocks).toEqual([undefined]);
      expect(state.mvcpAnchorLock).toBeUndefined();
      expect(writes).toEqual([400]);

      let lockSeenByAnimatedRecalc: object | undefined = tailLock;
      state.scrollingTo = undefined;
      state.mvcpAnchorLock = tailLock;
      state.scrollTargetPinnedRange = {};
      state.triggerCalculateItemsInView = () => {
        lockSeenByAnimatedRecalc = state.mvcpAnchorLock;
      };
      scrollTo(ctx, { offset: 900, animated: true });
      expect(lockSeenByAnimatedRecalc).toBeUndefined();
      expect(state.mvcpAnchorLock).toBeUndefined();

      state.scrollingTo = undefined;
      state.mvcpAnchorLock = tailLock;
      state.scroll = 900;
      scrollTo(ctx, { offset: 900.5, animated: false });
      expect(state.mvcpAnchorLock).toBe(tailLock);
      scrollTo(ctx, { offset: 1200, isInitialScroll: true, forceScroll: true });
      expect(state.mvcpAnchorLock).toBe(tailLock);
      scrollTo(ctx, { offset: 1200, noScrollingTo: true });
      expect(state.mvcpAnchorLock).toBe(tailLock);
    });

    it(`${file} retires only the source lock when an indexed command is replaced at the same offset`, () => {
      const { scrollTo, writes, updateScrollLocks } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state } = initialScrollInFlight();
      state.didFinishInitialScroll = true;
      state.scrollingTo = undefined;
      state.scroll = 1400;

      const tailLock = {
        id: "tail",
        position: 1400,
        quietPasses: 0,
        expiresAt: 2000,
      };
      state.mvcpAnchorLock = tailLock;
      scrollTo(ctx, { index: 20, offset: 400, animated: false });
      expect(updateScrollLocks).toEqual([tailLock]);
      expect(state.mvcpAnchorLock).toBe(tailLock);
      expect(writes).toEqual([400]);

      scrollTo(ctx, { offset: 400, animated: false });
      expect(state.mvcpAnchorLock).toBeUndefined();

      const middleLock = { ...tailLock, id: "middle", position: 400 };
      state.mvcpAnchorLock = middleLock;
      scrollTo(ctx, { index: 0, offset: 0, animated: false });
      expect(updateScrollLocks).toEqual([tailLock, middleLock]);
      expect(state.mvcpAnchorLock).toBe(middleLock);

      // The reader can reclaim the same row with a fresh lock.
      const readerLock = { ...middleLock };
      state.mvcpAnchorLock = readerLock;
      scrollTo(ctx, { offset: 0, animated: false });
      expect(state.mvcpAnchorLock).toBe(readerLock);
      expect(writes).toEqual([400, 400, 0, 0]);
    });

    it(`${file} leaves a takeover owner's mvcpAnchorLock intact when yielding an initial scroll`, () => {
      const { scrollTo, writes } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state } = initialScrollInFlight();
      const priorLock = {
        id: "prior",
        position: 900,
        quietPasses: 0,
        expiresAt: 2000,
      };
      const ownerLock = {
        id: "owner",
        position: 600,
        quietPasses: 0,
        expiresAt: 2000,
      };
      state.mvcpAnchorLock = priorLock;
      let lockSeenBeforeYieldDecision: object | undefined;
      state.props.onLoad = () => {
        lockSeenBeforeYieldDecision = state.mvcpAnchorLock;
        scrollTo(ctx, { offset: 600, animated: false });
        state.mvcpAnchorLock = ownerLock;
      };

      scrollTo(ctx, { offset: 300, animated: false });

      expect(lockSeenBeforeYieldDecision).toBe(priorLock);
      expect(state.mvcpAnchorLock).toBe(ownerLock);
      expect(state.scrollingTo?.offset).toBe(600);
      expect(writes).toEqual([600]);
    });

    it(`${file} delivers the report held at the yield on the next frame, at the list's offset when there is no scroller`, () => {
      const { scrollTo } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state, runFrames } = initialScrollInFlight();
      const delivered: number[] = [];
      state.props.onScroll = (report) => {
        delivered.push(report.nativeEvent.contentOffset.y);
      };
      state.deferredPublicOnScrollEvent = scrollReport(900);

      scrollTo(ctx, { offset: 300, animated: false });
      expect(delivered).toEqual([]);
      // The list's offset moves off the command's target before the frame.
      state.scroll = 280;
      runFrames();

      expect(delivered).toEqual([280]);
    });

    it(`${file} drops the report held at the yield once a fresher one arrives before the frame`, () => {
      const { scrollTo, onScroll } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state, runFrames } = initialScrollInFlight();
      const delivered: number[] = [];
      state.props.onScroll = (report) => {
        delivered.push(report.nativeEvent.contentOffset.y);
      };
      state.deferredPublicOnScrollEvent = scrollReport(900);

      scrollTo(ctx, { offset: 300, animated: false });
      onScroll(ctx, scrollReport(500));
      runFrames();

      expect(delivered).toEqual([500]);
    });

    it(`${file} retires a held report before it delivers a fresh one`, () => {
      const { onScroll } = loadScrollRuntime(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const { ctx, state } = initialScrollInFlight();
      state.didFinishInitialScroll = true;
      state.scrollingTo = undefined;
      state.deferredPublicOnScrollEvent = scrollReport(900);
      const heldAtDelivery: Array<ScrollReport | undefined> = [];
      state.props.onScroll = () => {
        heldAtDelivery.push(state.deferredPublicOnScrollEvent);
      };

      onScroll(ctx, scrollReport(500));

      expect(heldAtDelivery).toEqual([undefined]);
    });

    it(`${file} renders the requested key while the index belongs to the previous slice`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const body = sliceFunction(source, "getRenderedItem");
      const getRenderedItem: unknown = runInNewContext(
        `${body}\ngetRenderedItem`,
        {
          peek$: () => undefined,
          isNullOrUndefined: (value: unknown) =>
            value === null || value === undefined,
        },
      );
      if (typeof getRenderedItem !== "function") {
        throw new Error("no getRenderedItem");
      }
      const previousData = Array.from({ length: 20 }, (_, index) => ({
        key: `row-${140 + index}`,
      }));
      const data = previousData.slice(9);
      const indexByKey = new Map(
        previousData.map(({ key }, index) => [key, index]),
      );
      const ctx = {
        state: {
          indexByKey,
          props: {
            data,
            keyExtractor: ({ key }: { key: string }) => key,
            renderItem: ({ item }: { item: { key: string } }) => item.key,
          },
        },
      };
      // One stale index is out of range and one points at a different row.
      expect(
        Reflect.apply(getRenderedItem, undefined, [ctx, "row-156"]),
      ).toEqual({
        index: 7,
        item: data[7],
        renderedItem: "row-156",
      });
      expect(
        Reflect.apply(getRenderedItem, undefined, [ctx, "row-150"]),
      ).toEqual({
        index: 1,
        item: data[1],
        renderedItem: "row-150",
      });
      expect(
        Reflect.apply(getRenderedItem, undefined, [ctx, "row-140"]),
      ).toBeNull();
      expect(indexByKey.get("row-156")).toBe(16);
      const indexKeyed = {
        state: {
          indexByKey: new Map([
            [7, 7],
            [16, 16],
          ]),
          props: { data, renderItem: ctx.state.props.renderItem },
        },
      };
      expect(
        Reflect.apply(getRenderedItem, undefined, [indexKeyed, 7]),
      ).toEqual({
        index: 7,
        item: data[7],
        renderedItem: "row-156",
      });
      expect(
        Reflect.apply(getRenderedItem, undefined, [indexKeyed, 16]),
      ).toBeNull();
    });

    it(`${file} declares the size-only data flag in the pass that reads it`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const calculate = sliceFunction(source, "calculateItemsInView");
      const name = "size-only-binding.js";
      const options = {
        allowJs: true,
        checkJs: true,
        noLib: true,
        noResolve: true,
      };
      const host = ts.createCompilerHost(options);
      const sourceFile = ts.createSourceFile(
        name,
        calculate,
        ts.ScriptTarget.Latest,
      );
      host.getSourceFile = (path) => (path === name ? sourceFile : undefined);
      const program = ts.createProgram([name], options, host);
      const read =
        calculate.indexOf("prepareMVCP(ctx, sizeOnlyDataUpdate ?") +
        "prepareMVCP(ctx, ".length;
      expect(calculate.slice(read, read + "sizeOnlyDataUpdate".length)).toBe(
        "sizeOnlyDataUpdate",
      );
      const findRead = (node: ts.Node): ts.Identifier | undefined =>
        ts.isIdentifier(node) && node.getStart(sourceFile) === read
          ? node
          : ts.forEachChild(node, findRead);
      const token = findRead(sourceFile);
      const binding =
        token && program.getTypeChecker().getSymbolAtLocation(token);
      expect(binding?.valueDeclaration?.getSourceFile()).toBe(sourceFile);
    });

    it(`${file} reports whether a reader anchor took the recheck pass`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const recheck = sliceFunction(source, "recheckReaderAnchor");
      const calculate = sliceFunction(source, "calculateItemsInView");
      const ctx = { state: { props: { data: [] }, scrollLength: 0 } };
      const helpers = {
        ctx,
        isReaderAnchorCurrent: () => true,
        getReaderAnchor: () => ({}),
        hasReaderAnchorCandidate: () => true,
        batchedUpdates: (callback: () => void) => callback(),
        getEffectiveDrawDistance: () => 0,
        peek$: () => 1,
      };

      expect(
        runInNewContext(
          `${calculate}
${recheck}
recheckReaderAnchor(ctx);`,
          helpers,
        ),
      ).toBe(false);
      expect(
        runInNewContext(
          `${recheck}
recheckReaderAnchor(ctx);`,
          {
            ...helpers,
            calculateItemsInView: () => true,
          },
        ),
      ).toBe(true);
    });

    describe(`${file} reader-anchor report request`, () => {
      // A held pass at rest over one row. The first hold records the receipt
      // that later quiet holds compare against.
      const settled = () => {
        const model = loadReaderAnchorRecheck(
          readFileSync(join(packageDir, file), "utf8"),
        );
        expect(model.recheck(4, undefined)).toBe(true);
        expect(model.events).toHaveLength(1);
        return model;
      };
      it("reports an unchanged result once when asked and stays quiet otherwise", () => {
        const model = settled();
        // The scroller and content shorten together: the geometry changed,
        // the receipt's signature did not.
        model.node.clientHeight = 90;
        model.node.scrollHeight = 190;
        expect(model.recheck(4, undefined)).toBe(true);
        expect(model.events).toHaveLength(1);
        expect(model.recheck(4, model.projection)).toBe(true);
        expect(model.events).toHaveLength(2);
        expect(model.events[1]).toMatchObject({
          pending: false,
          refused: false,
          remainder: 0,
        });
        expect(model.recheck(4, undefined)).toBe(true);
        expect(model.events).toHaveLength(2);
        expect(model.writes).toEqual([]);
      });

      it("keeps a blocked request until a real resume reports it", () => {
        const model = settled();
        model.scheduled.add("mvcpRecalculate");
        expect(model.recheck(4, model.projection)).toBe(false);
        expect(model.events).toHaveLength(1);
        model.scheduled.delete("mvcpRecalculate");
        model.resumeAndFlush();
        expect(model.events).toHaveLength(2);
        model.resumeAndFlush();
        expect(model.events).toHaveLength(2);
      });

      it("drops a request when another projection of its generation is committed or the generation retires", () => {
        const model = settled();
        model.scheduled.add("mvcpRecalculate");
        expect(model.recheck(4, model.projection)).toBe(false);
        const replacement = model.makeProjection(4);
        model.publishProjection(replacement);
        expect(model.state.readerAnchorReportRequest).toBeUndefined();
        model.scheduled.delete("mvcpRecalculate");
        model.resumeAndFlush();
        expect(model.events).toHaveLength(2);
        // Only the object the list now holds can ask.
        expect(model.recheck(4, model.projection)).toBe(false);
        expect(model.recheck(5, replacement)).toBe(false);
        expect(model.events).toHaveLength(2);

        model.scheduled.add("mvcpRecalculate");
        expect(model.recheck(4, replacement)).toBe(false);
        expect(model.retire(3)).toBe(false);
        expect(model.state.readerAnchorReportRequest).toBe(replacement);
        expect(model.retire(4)).toBe(false);
        expect(model.state.readerAnchorReportRequest).toBeUndefined();
        model.scheduled.delete("mvcpRecalculate");
        model.resumeAndFlush();
        expect(model.events).toHaveLength(2);
      });

      it("returns true after an interrupted write but reports only once a hold runs", () => {
        const model = settled();
        model.node.scrollHeight = 220;
        model.state.positions[0] = 120;
        model.control.interruptWrite = true;
        expect(model.recheck(4, model.projection)).toBe(true);
        expect(model.node.scrollTop).toBe(120);
        expect(model.events).toHaveLength(1);
        model.state.scrollingTo = undefined;
        model.control.interruptWrite = false;
        model.resumeAndFlush();
        expect(model.events).toHaveLength(2);
        expect(model.events[1]).toMatchObject({
          pending: false,
          refused: false,
          remainder: 0,
        });
        expect(model.writes).toEqual([20]);
      });
    });

    it(`${file} keeps exclusions when a capture is re-keyed`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const body = ["readerAnchorCandidateSurvives", "hasReaderAnchorCandidate"]
        .map((name) => sliceFunction(source, name))
        .join("\n");
      const candidates = [{ key: "g1-40", captureKey: "g0-40" }];
      const state = {
        indexByKey: new Map([["g1-40", 0]]),
        readerAnchorReplaced: { generation: 1, keys: new Set(["g0-40"]) },
      };
      const run = (generation: number): unknown =>
        runInNewContext(
          `${body}\nhasReaderAnchorCandidate({ state }, { generation, candidates });`,
          { state, generation, candidates },
        );
      expect(run(1)).toBe(false);
      expect(run(2)).toBe(true);
    });

    it(`${file} places a replaced row it passed over where the landed view shows it, so a later hold keeps it there`, () => {
      const run = replacedRowHold(
        readFileSync(join(packageDir, file), "utf8"),
        () => null,
      );
      run.hold();
      expect(run.scroller.scrollTop).toBe(501);
      const shown = run.positions[0] - run.scroller.scrollTop;
      run.positions[0] += 2;
      run.positions[1] += 2;
      run.hold();
      expect(run.positions[0] - run.scroller.scrollTop).toBe(shown);
      expect(run.reports.at(-1)).toMatchObject({ candidate: 0, key: "a" });
    });

    it(`${file} gives an anchor its resolver retires while a passed-over row is read no write and no report`, () => {
      const run = replacedRowHold(
        readFileSync(join(packageDir, file), "utf8"),
        (retire) => {
          retire();
          return null;
        },
      );
      expect(run.hold()).toBe(false);
      expect(run.scroller.scrollTop).toBe(497);
      expect(run.reports).toEqual([]);
    });

    it(`${file} adds the inset at the live offset when no reader candidate owns the view`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const body = [
        "readerAnchorCandidateSurvives",
        "hasReaderAnchorCandidate",
        "retargetActiveInitialScrollAtEnd",
        "updateContentInsetEndAdjustment",
      ]
        .map((name) => sliceFunction(source, name))
        .join("\n");
      const run = (key: string) => {
        const requestAdjust = vi.fn();
        const scheduleReaderAnchorRecheck = vi.fn();
        const anchor = { generation: 1, candidates: [{ key }] };
        const state = {
          props: { horizontal: false },
          didFinishInitialScroll: true,
          indexByKey: new Map([["row", 0]]),
          scroll: 400,
        };
        runInNewContext(
          `${body}\nupdateContentInsetEndAdjustment({ state }, 0);`,
          {
            state,
            getReaderAnchor: () => anchor,
            getContentInsetEnd: (_ctx: unknown, previous: number | undefined) =>
              previous ?? 50,
            peek$: () => true,
            updateScroll: () => undefined,
            schedulePreservedEndAnchorCorrection: () => false,
            scheduleReaderAnchorRecheck,
            requestAdjust,
          },
        );
        return { requestAdjust, scheduleReaderAnchorRecheck };
      };
      const absent = run("absent");
      expect(absent.requestAdjust).toHaveBeenCalledWith(
        expect.anything(),
        50,
        true,
      );
      expect(absent.scheduleReaderAnchorRecheck).not.toHaveBeenCalled();
      const present = run("row");
      expect(present.requestAdjust).not.toHaveBeenCalled();
      expect(present.scheduleReaderAnchorRecheck).toHaveBeenCalledOnce();
    });

    it(`${file} asks the caller's canHold before a reader anchor takes a pass`, () => {
      const getReaderAnchor = loadGetReaderAnchor(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const anchored = (canHold: (() => boolean) | undefined) => {
        const anchor = { generation: 2, candidates: [], canHold };
        const state = {
          readerAnchorCommitted: anchor,
          pendingScrollToEnd: undefined as object | undefined,
          imperativeScrollGeneration: 0,
          readerAnchorFence: undefined as number | undefined,
          props: { horizontal: false, keyExtractor: () => "k" },
          scheduledWork: { has: () => false },
        };
        return { anchor, state };
      };

      const silent = anchored(undefined);
      expect(getReaderAnchor({ state: silent.state })).toBe(silent.anchor);
      const refusing = anchored(() => false);
      expect(getReaderAnchor({ state: refusing.state })).toBeUndefined();
      const retiring = anchored(() => {
        retiring.state.readerAnchorFence = 2;
        return true;
      });
      expect(getReaderAnchor({ state: retiring.state })).toBeUndefined();
      const commanding = anchored(() => {
        commanding.state.pendingScrollToEnd = {};
        return true;
      });
      expect(getReaderAnchor({ state: commanding.state })).toBeUndefined();
      const finishedDuringCallback = anchored(() => {
        finishedDuringCallback.state.imperativeScrollGeneration += 1;
        return true;
      });
      expect(
        getReaderAnchor({ state: finishedDuringCallback.state }),
      ).toBeUndefined();
    });

    it(`${file} does not re-arm the initial target after a command takes a fresh refill`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const bodies = [
        "isReaderAnchorUsable",
        "canTransferFirstPaint",
        "readerAnchorCandidateSurvives",
        "canReaderAnchorOwnFirstPaint",
        ...["initialScrollWasSuperseded", "yieldInitialScrollToCommand"].filter(
          (name) => source.includes(`function ${name}(`),
        ),
        "handleInitialScrollDataChange",
      ]
        .map((name) => sliceFunction(source, name))
        .join("\n");
      const run = (startsCommand: boolean) => {
        const state = {
          props: { data: ["row"], keyExtractor: (key: string) => key },
          scheduledWork: { has: () => false },
          imperativeScrollGeneration: 0,
          pendingScrollToEnd: undefined as object | undefined,
          readerAnchorCommitted: {
            generation: 1,
            candidates: [{ key: "row" }],
            canHold: () => {
              if (startsCommand) {
                state.imperativeScrollGeneration += 1;
                state.pendingScrollToEnd = {};
              }
              return false;
            },
          },
        };
        const setInitialScrollTarget = vi.fn();
        const setInitialRenderState = vi.fn();
        runInNewContext(
          `${bodies}\nhandleInitialScrollDataChange({ state }, {
            commandAtRender: 0, dataLength: 1, didStartFreshData: true,
            latestInitialScroll: { index: 0 }, useBootstrapInitialScroll: true
          });`,
          {
            state,
            initialScrollWatchdog: { clear: () => undefined },
            clearBootstrapInitialScrollSession: () => undefined,
            clearPreservedInitialScrollTarget: () => undefined,
            setInitialRenderState,
            setInitialScrollTarget,
            setInitialScrollSession: () => undefined,
            handleBootstrapInitialScrollDataChange: () => undefined,
          },
        );
        return { state, setInitialScrollTarget, setInitialRenderState };
      };
      expect(run(false).setInitialScrollTarget).toHaveBeenCalledOnce();
      const successor = run(true);
      expect(successor.setInitialScrollTarget).not.toHaveBeenCalled();
      expect(successor.setInitialRenderState).toHaveBeenCalledWith(
        expect.anything(),
        { didInitialScroll: true },
      );
      expect(successor.state.pendingScrollToEnd).toEqual({});
    });

    it(`${file} gives a first paint only to a reader anchor that can take it`, () => {
      const canOwn = loadCanOwnFirstPaint(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const owns = (change: {
        readonly key: string;
        readonly canHold: boolean;
        readonly keyExtractor: boolean;
        readonly scrollingTo: { isInitialScroll: boolean } | undefined;
        readonly replaced: boolean;
      }) => {
        const anchor = {
          generation: 1,
          candidates: [{ key: change.key }],
          canHold: () => change.canHold,
        };
        const state = {
          readerAnchorCommitted: anchor,
          readerAnchorFence: undefined,
          props: {
            data: ["row"],
            horizontal: false,
            keyExtractor: change.keyExtractor
              ? (item: string) => item
              : undefined,
          },
          scheduledWork: { has: () => false },
          scrollingTo: change.scrollingTo,
          pendingScrollToEnd: undefined,
          readerAnchorReplaced: change.replaced
            ? { generation: 1, keys: new Set([change.key]) }
            : undefined,
        };
        return canOwn({ state }, anchor);
      };
      const usable = {
        key: "row",
        canHold: true,
        keyExtractor: true,
        scrollingTo: undefined,
        replaced: false,
      };

      expect(owns(usable)).toBe(true);
      // The list's own first-paint scroll is what the anchor takes over from.
      expect(owns({ ...usable, scrollingTo: { isInitialScroll: true } })).toBe(
        true,
      );
      expect(owns({ ...usable, key: "absent" })).toBe(false);
      // A row replaced under this generation no longer stands for the point.
      expect(owns({ ...usable, replaced: true })).toBe(false);
      expect(owns({ ...usable, canHold: false })).toBe(false);
      expect(owns({ ...usable, keyExtractor: false })).toBe(false);
      expect(owns({ ...usable, scrollingTo: { isInitialScroll: false } })).toBe(
        false,
      );
    });

    it(`${file} keeps the first known size across measurements before layout`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { apply } = loadApplyItemSize(source);
      const state = {
        sizesKnown: new Map([["k", 0]]),
        remeasuredKeys: undefined as LayoutState["remeasuredKeys"],
        indexByKey: new Map([["k", 0]]),
        containerItemKeys: new Map<string, number>(),
        didContainersLayout: true,
        startBuffered: 0,
        endBuffered: 1,
        props: { data: [{}], horizontal: false },
      };
      const ctx = { state };
      apply(ctx, "k", 20, undefined);
      apply(ctx, "k", 40, undefined);
      expect(Array.from(state.remeasuredKeys ?? [])).toEqual([
        ["k", { extent: 0 }],
      ]);
    });

    it(`${file} keeps the width sampled before an earlier row's size callback`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { measure } = loadApplyItemSize(source);
      let width = 900;
      const scroller = {
        get offsetWidth() {
          return width;
        },
        getBoundingClientRect: () => DOMRect.fromRect({ width }),
      };
      const edgeAnchor = {
        key: "edge",
        measuredExtent: 240,
        measuredCross: 900,
      };
      const ctx = {
        state: {
          edgeAnchor,
          sizesKnown: new Map([
            ["earlier", 100],
            ["edge", 240],
          ]),
          indexByKey: new Map([
            ["earlier", 0],
            ["edge", 1],
          ]),
          containerItemKeys: new Map([
            ["earlier", 0],
            ["edge", 1],
          ]),
          didContainersLayout: true,
          startBuffered: 0,
          endBuffered: 1,
          refScroller: { current: { getScrollableNode: () => scroller } },
          props: {
            data: [{}, {}],
            horizontal: false,
            onItemSizeChanged: (info: { itemKey: string }) => {
              if (info.itemKey === "earlier") width = 600;
            },
          },
        },
        signals: new Map([
          ["containerItemKey0", "earlier"],
          ["containerItemKey1", "edge"],
        ]),
        viewRefs: new Map(
          [0, 1].map((id) => [
            id,
            {
              current: {
                getBoundingClientRect: () =>
                  DOMRect.fromRect({
                    height: width === 900 ? 150 : 250,
                    width,
                  }),
              },
            },
          ]),
        ),
      };
      measure(ctx);
      expect(width).toBe(600);
      expect(ctx.state.sizesKnown.get("edge")).toBe(150);
      expect(edgeAnchor.measuredCross).toBe(900);
    });

    it.each([
      { verified: true, height: 200.25 },
      { verified: false, height: 200.25 },
      { verified: false, height: 240 },
    ])(
      `${file} checks observer layout units before retaining width evidence ($verified, height $height)`,
      ({ verified, height }) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const { apply, observe } = loadApplyItemSize(source);
        const edgeAnchor = {
          key: "edge",
          measuredExtent: 240,
          measuredCross: 599.75,
        };
        const ctx = {
          state: {
            edgeAnchor,
            remeasuredKeys: undefined as LayoutState["remeasuredKeys"],
            sizesKnown: new Map([["edge", 240]]),
            indexByKey: new Map([["edge", 0]]),
            containerItemKeys: new Map([["edge", 0]]),
            didContainersLayout: true,
            startBuffered: 0,
            endBuffered: 0,
            props: { data: [{}], horizontal: false },
            refScroller: {
              current: {
                getScrollableNode: () => ({
                  offsetWidth: 600,
                  ownerDocument: {
                    defaultView: {
                      getComputedStyle: () => ({
                        width: "600.25px",
                        boxSizing: "border-box",
                      }),
                    },
                  },
                  getBoundingClientRect: () => DOMRect.fromRect({ width: 480 }),
                }),
              },
            },
          },
          signals: new Map([["containerItemKey0", "edge"]]),
        };
        observe({
          containerId: 0,
          ctx,
          rectangle: { width: 599.75, height },
          state: { itemKey: "edge", horizontal: false },
          ref: {
            current: {
              offsetWidth: 600,
              offsetHeight: verified ? 200 : height + 20,
              getBoundingClientRect: () =>
                DOMRect.fromRect({ width: 480, height: 160.2 }),
            },
          },
        });
        expect(edgeAnchor.measuredCross).toBe(verified ? 600.25 : 599.75);
        ctx.state.remeasuredKeys = undefined;
        apply(ctx, "edge", 180, 550);
        const records = (ctx.state as Pick<LayoutState, "remeasuredKeys">)
          .remeasuredKeys;
        expect(records?.get("edge")?.reflow?.bases).toEqual(
          verified ? [600.25] : undefined,
        );
      },
    );

    it.each([
      {
        name: "a verified width within tolerance",
        reports: [900.4],
        retained: true,
      },
      {
        name: "an unverified report followed by verification",
        reports: [undefined, 900],
        retained: true,
      },
      {
        name: "a materially different verified width",
        reports: [901],
        retained: false,
      },
    ])(
      `${file} handles pending width reflow after $name`,
      ({ reports, retained }) => {
        const { apply, update, edgeAnchor, lock, ctx } = widthReflowFixture(
          readFileSync(join(packageDir, file), "utf8"),
        );
        apply(ctx, "r7", 240, 900);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        for (const width of reports) {
          apply(ctx, "r7", 240, width);
          if (width === undefined)
            expect(edgeAnchor.measuredCrossUnverified).toBe(true);
        }
        const candidates =
          lock.retainedReflows?.flatMap((batch) => batch.candidates) ?? [];
        expect(
          candidates.some((candidate) => candidate.targetCross !== undefined),
        ).toBe(retained);
        if (reports.length > 1)
          expect(edgeAnchor.measuredCrossUnverified).toBe(false);
      },
    );

    it.each([
      {
        change: "detached element",
        detached: true,
        adjustment: 30,
        fractional: false,
      },
      {
        change: "a detached placeholder measured as loaded in the same batch",
        detached: true,
        adjustment: 80,
        fractional: false,
        typeChanged: true,
      },
      {
        change: "a detached loaded row remeasured at the same width",
        detached: true,
        adjustment: 80,
        fractional: false,
        sameWidth: true,
      },
      {
        change:
          "a detached loaded row with a width difference within tolerance",
        detached: true,
        adjustment: 80,
        fractional: false,
        priorCross: 899.5,
      },
      {
        change:
          "a detached loaded row with a width difference beyond tolerance",
        detached: true,
        adjustment: 30,
        fractional: false,
        priorCross: 899.25,
      },
      {
        change: "fractional detached extent",
        detached: true,
        adjustment: 30,
        fractional: true,
      },
      {
        change: "changed text in the same element",
        detached: false,
        adjustment: 80,
        fractional: false,
      },
    ])(
      `${file} preserves the expected anchor after $change`,
      ({
        detached,
        adjustment,
        fractional,
        typeChanged,
        sameWidth,
        priorCross,
      }) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const { prepare, adjustments } = loadPrepareEdgePass(source);
        const row = document.createElement("div");
        const oldNode = document.createElement("span");
        if (!detached) {
          oldNode.textContent = "replacement text";
          row.append(oldNode);
          document.body.append(row);
        }
        const scroller = document.createElement("div");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: fractional ? 19.875 : 90, height: 200 });
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 100, height: 400, width: 900 });
        const state = {
          scheduledWork: { frameData: () => undefined },
          idsInView: ["next"],
          positions: [0, 200],
          props: {
            data: ["edge", "next"],
            maintainVisibleContentPosition: { data: true, size: true },
          },
          indexByKey: new Map([
            ["edge", 0],
            ["next", 1],
          ]),
          containerItemKeys: new Map([["edge", 1]]),
          refScroller: { current: { getScrollableNode: () => scroller } },
          remeasuredKeys: fractional
            ? undefined
            : new Map([
                [
                  "edge",
                  { extent: 100, cross: priorCross ?? (sameWidth ? 900 : 600) },
                ],
              ]),
          itemTypeChangedInBatch: new Set(typeChanged ? ["edge"] : []),
          sizesKnown: new Map([["edge", 80]]),
          startBuffered: 0,
          endBuffered: 1,
          edgeAnchor: {
            key: "edge",
            node: oldNode,
            head: "old",
            rowSize: detached ? 1 : 100,
            reflowIdentity: {},
            offset: 0,
            cross: 900,
            measuredCross: fractional ? 600 : 900,
            measuredExtent: 80.375,
          },
          didContainersLayout: true,
          scroll: 100,
          scrollLength: 400,
        };
        const ctx = { state, viewRefs: new Map([[1, { current: row }]]) };
        const prior = state.remeasuredKeys?.get("edge");
        if (prior)
          Object.assign(prior, {
            reflow: {
              key: "edge",
              edgeIdentity: state.edgeAnchor.reflowIdentity,
              oldExtent: prior.extent,
              oldPosition: 0,
              bases: [prior.cross],
              candidates: [
                { basisCross: prior.cross, targetCross: 900, generation: 1 },
              ],
            },
          });
        if (fractional) {
          const { apply } = loadApplyItemSize(source);
          apply(ctx, "edge", 200, 900);
          apply(ctx, "edge", 210, 900);
        }
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[0] += 30;
        state.positions[1] += 80;
        pass?.();
        row.remove();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys).toBeUndefined();
      },
    );

    it.each([
      {
        name: "saved row crosses the edge",
        liveTop: -300,
        positions: [600, 840],
        saved: 700,
        locked: 1080,
        adjustment: -100,
      },
      {
        name: "only the live row crosses the edge",
        liveTop: -200,
        positions: [700, 940],
        saved: 500,
        locked: 1180,
        adjustment: -240,
      },
    ])(
      `${file} uses saved reader geometry after a position-only commit: $name`,
      ({ liveTop, positions, saved, locked, adjustment }) => {
        const { prepare, adjustments } = loadPrepareEdgePass(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const row = document.createElement("div");
        const oldNode = document.createElement("span");
        const scroller = document.createElement("div");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: liveTop, height: 240 });
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 100, height: 400, width: 600 });
        const state = {
          scheduledWork: { frameData: () => undefined },
          idsInView: ["next"],
          positions,
          props: {
            data: ["edge", "next"],
            maintainVisibleContentPosition: { data: true, size: true },
          },
          indexByKey: new Map([
            ["edge", 0],
            ["next", 1],
          ]),
          containerItemKeys: new Map([["edge", 1]]),
          refScroller: { current: { getScrollableNode: () => scroller } },
          remeasuredKeys: undefined,
          itemTypeChangedInBatch: new Set<string>(),
          sizesKnown: new Map([["edge", 240]]),
          startBuffered: 0,
          endBuffered: 1,
          edgeAnchor: {
            key: "edge",
            node: oldNode,
            head: "old",
            rowSize: 380,
            reflowIdentity: {},
            offset: 0,
            cross: 900,
            measuredCross: 600,
            measuredExtent: 240,
          },
          mvcpAnchorLock: { id: "next", position: locked },
          didContainersLayout: true,
          scroll: 1000,
          scrollLength: 400,
        };
        Object.assign(state.mvcpAnchorLock, {
          retainedReflows: [
            {
              key: "edge",
              edgeIdentity: state.edgeAnchor.reflowIdentity,
              oldExtent: 380,
              oldPosition: saved,
              bases: [900],
              candidates: [
                { basisCross: 900, targetCross: 600, generation: 1 },
              ],
            },
          ],
        });
        const pass = prepare({
          state,
          viewRefs: new Map([[1, { current: row }]]),
        });
        expect(pass).toBeDefined();
        pass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it(`${file} keeps the first width snapshot through a second position-only layout`, () => {
      const { apply, update, prepare, adjustments, lock, ctx } =
        widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
      apply(ctx, "r7", 240, 900);
      update(ctx, { startIndex: 7, scrollVelocity: 0 });
      expect(lock.retainedReflows).toMatchObject([
        { oldPosition: 700, oldExtent: 380, bases: [600] },
      ]);
      apply(ctx, "r7", 230, 900.25);
      expect(lock.retainedReflows?.[0]?.candidates.length).toBeGreaterThan(0);
      update(ctx, { startIndex: 7, scrollVelocity: 0 });
      const pass = prepare(ctx);
      expect(pass).toBeDefined();
      pass?.();
      expect(adjustments).toEqual([-100]);
    });

    it.each([
      { width: 900, adjustment: -100 },
      { width: 600, adjustment: -240 },
    ])(
      `${file} resolves an unverified width after positions commit at $width`,
      ({ width, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 240, undefined);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, width);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it(`${file} holds the reading row through two verified widths in one deferred frame`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { apply, update, prepare, adjustments, state, ctx } =
        widthReflowFixture(source);
      const { scheduler, dispatch } = loadFrameScheduler(source);
      const row = ctx.viewRefs.get(1)?.current;
      if (!row) throw new Error("missing reading row");
      const scroller = document.createElement("div");
      scroller.scrollTop = 780;
      scroller.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: 0, height: 400 });
      row.getBoundingClientRect = () =>
        DOMRect.fromRect({
          y: state.positions[7] - scroller.scrollTop,
          height: state.sizesKnown.get("r7") ?? 0,
        });
      Object.assign(state, {
        scheduledWork: scheduler,
        scroll: 780,
        refScroller: { current: { getScrollableNode: () => scroller } },
      });
      state.positions[6] = 600;
      const layout = () => update(ctx, { startIndex: 7, scrollVelocity: 0 });
      apply(ctx, "r7", 240, 900);
      scheduler.frame(
        () => {
          const pass = prepare(ctx);
          if (pass === undefined)
            throw new Error("missing deferred compensation");
          layout();
          pass();
        },
        "mvcpRecalculate",
        {},
      );
      layout();
      apply(ctx, "r7", 230, 600);
      dispatch();
      expect(state.positions.slice(7, 9)).toEqual([700, 930]);
      expect(adjustments).toEqual([]);
    });

    it.each([
      { beforeLayout: true, lastWidth: 899.625, adjustment: -100 },
      { beforeLayout: false, lastWidth: 899.625, adjustment: -100 },
      { beforeLayout: true, lastWidth: 1000, adjustment: -240 },
      { beforeLayout: false, lastWidth: 1000, adjustment: -240 },
    ])(
      `${file} preserves the verified width across suspension before layout $beforeLayout and final width $lastWidth`,
      ({ beforeLayout, lastWidth, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 240, 900);
        if (beforeLayout) apply(ctx, "r7", 240, undefined);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        if (!beforeLayout) apply(ctx, "r7", 240, undefined);
        if (lastWidth === 899.625) {
          apply(ctx, "r7", 240, 900.375);
          apply(ctx, "r7", 240, undefined);
        }
        apply(ctx, "r7", 240, lastWidth);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      {
        sequence: "compatible",
        layoutAt: 0,
        widths: [undefined, 900.375, undefined, 899.625],
        adjustment: -100,
      },
      {
        sequence: "compatible",
        layoutAt: 1,
        widths: [undefined, 900.375, undefined, 899.625],
        adjustment: -100,
      },
      {
        sequence: "compatible",
        layoutAt: 2,
        widths: [undefined, 900.375, undefined, 899.625],
        adjustment: -100,
      },
      {
        sequence: "compatible",
        layoutAt: 3,
        widths: [undefined, 900.375, undefined, 899.625],
        adjustment: -100,
      },
      {
        sequence: "compatible",
        layoutAt: 4,
        widths: [undefined, 900.375, undefined, 899.625],
        adjustment: -100,
      },
      {
        sequence: "incompatible then return",
        layoutAt: 0,
        widths: [undefined, 1000, 900],
        adjustment: -240,
      },
      {
        sequence: "incompatible then return",
        layoutAt: 1,
        widths: [undefined, 1000, 900],
        adjustment: -240,
      },
      {
        sequence: "incompatible then return",
        layoutAt: 2,
        widths: [undefined, 1000, 900],
        adjustment: -240,
      },
      {
        sequence: "incompatible then return",
        layoutAt: 3,
        widths: [undefined, 1000, 900],
        adjustment: -240,
      },
    ])(
      `${file} handles $sequence with position layout after report $layoutAt`,
      ({ layoutAt, widths, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 240, 900);
        if (layoutAt === 0) update(ctx, { startIndex: 7, scrollVelocity: 0 });
        for (const [index, width] of widths.entries()) {
          apply(ctx, "r7", 240, width);
          if (layoutAt === index + 1)
            update(ctx, { startIndex: 7, scrollVelocity: 0 });
        }
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      { incompatible: false, adjustment: -100 },
      { incompatible: true, adjustment: -240 },
    ])(
      `${file} handles a neighboring lock acquired after measurement, incompatible $incompatible`,
      ({ incompatible, adjustment }) => {
        const { apply, update, prepare, adjustments, state, lock, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        Object.assign(state, { mvcpAnchorLock: undefined });
        apply(ctx, "r7", 240, 900);
        Object.assign(state, { mvcpAnchorLock: lock });
        apply(ctx, "r7", 240, undefined);
        if (incompatible) {
          apply(ctx, "r7", 240, 1000);
          apply(ctx, "r7", 240, 900);
        } else {
          apply(ctx, "r7", 240, 900);
        }
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it(`${file} releases an expired requested lock when no deferred pass runs`, () => {
      const { prepare, adjustments, state, lock, ctx } = widthReflowFixture(
        readFileSync(join(packageDir, file), "utf8"),
      );
      Object.assign(lock, {
        expiresAt: 900,
        releaseRequested: true,
        quietPasses: 0,
      });
      Object.assign(state, {
        useInstalledLockResolver: true,
        mvcpDeferredSizePassRunning: false,
        scheduledWork: {
          has: () => false,
          cancel: () => undefined,
          frameData: () => undefined,
        },
      });
      const pass = prepare(ctx);
      expect(pass).toBeDefined();
      expect(Reflect.get(state, "mvcpAnchorLock")).toBeUndefined();
      state.positions[8] -= 50;
      pass?.();
      expect(adjustments).toEqual([-50]);
    });

    it.each([
      { scenario: "suspended prior", adjustment: -240 },
      { scenario: "verified transition before suspension", adjustment: -100 },
      { scenario: "verified transition with expired lock", adjustment: -240 },
      {
        scenario: "verified transition with repeated suspension",
        adjustment: -100,
      },
    ])(
      `${file} handles a detached reader with $scenario`,
      ({ scenario, adjustment }) => {
        const { apply, prepare, adjustments, state, lock, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        Object.assign(lock, {
          expiresAt:
            scenario === "verified transition with expired lock" ? 900 : 1100,
          quietPasses: 0,
        });
        Object.assign(state, {
          useInstalledLockResolver: true,
          scheduledWork: {
            has: () => false,
            cancel: () => undefined,
            frameData: () => undefined,
          },
        });
        if (scenario === "suspended prior") apply(ctx, "r7", 380, undefined);
        apply(ctx, "r7", 240, 900);
        if (scenario !== "suspended prior") {
          apply(ctx, "r7", 240, undefined);
          if (scenario === "verified transition with repeated suspension") {
            apply(ctx, "r7", 240, 900);
            apply(ctx, "r7", 240, undefined);
          }
          apply(ctx, "r7", 240, 900);
        }
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 600;
        state.positions[8] = 840;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      {
        scenario: "suspended then verified width and later reflow",
        suspend: true,
        verified: true,
        shrinkWidth: 1000,
        adjustment: -100,
      },
      {
        scenario: "verified width-only then later reflow",
        suspend: false,
        verified: true,
        shrinkWidth: 1000,
        adjustment: -100,
      },
      {
        scenario: "verified fresh width then same-width shrink",
        suspend: true,
        verified: true,
        shrinkWidth: 900,
        adjustment: -240,
      },
      {
        scenario: "suspended origin without verification",
        suspend: true,
        verified: false,
        shrinkWidth: 900,
        adjustment: -240,
      },
    ])(
      `${file} handles $scenario for a detached reader`,
      ({ suspend, verified, shrinkWidth, adjustment }) => {
        const { apply, prepare, adjustments, state, lock, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        Object.assign(lock, { expiresAt: 1100, quietPasses: 0 });
        Object.assign(state, {
          useInstalledLockResolver: true,
          scheduledWork: {
            has: () => false,
            cancel: () => undefined,
            frameData: () => undefined,
          },
        });
        if (suspend) apply(ctx, "r7", 380, undefined);
        if (verified) apply(ctx, "r7", 380, 900);
        apply(ctx, "r7", 240, shrinkWidth);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 600;
        state.positions[8] = 840;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      { accepted: true, adjustment: -135 },
      { accepted: false, adjustment: -35 },
    ])(
      `${file} handles connected reader handoff with resolver acceptance $accepted`,
      ({ accepted, adjustment }) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const { apply, prepare, adjustments, state, edgeAnchor, lock, ctx } =
          widthReflowFixture(source);
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        const node = edgeAnchor.node;
        node.textContent = "old";
        row.append(node);
        document.body.append(row);
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: -100, height: 240 });
        node.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: -35, height: 80 });
        edgeAnchor.offset = 100;
        let framePending = true;
        const nativeWeb = file.startsWith("react-native.");
        Object.assign(lock, {
          expiresAt: nativeWeb && accepted ? 1100 : 900,
          quietPasses: 0,
        });
        Object.assign(state, {
          useInstalledLockResolver: true,
          props: { ...state.props, keyExtractor: (item: string) => item },
          sizes: new Map(),
          scroll: 800,
          mvcpDeferredBaseline: new Map([["r7", 700]]),
          mvcpDeferredBaselineNearCount: 1,
          mvcpDeferredReplaced: undefined,
          mvcpDeferredFirstMeasured: undefined,
          scheduledWork: {
            frameData: () => undefined,
            has: () => framePending,
            cancel: () => {
              framePending = false;
            },
          },
        });
        try {
          apply(ctx, "r7", 240, 900);
          apply(ctx, "r7", 240, 1000);
          const priorAfterInvalidation = state.remeasuredKeys?.get("r7");
          releaseConnectedReader(source, ctx, () => {
            expect(framePending).toBe(false);
            expect(
              Reflect.get(
                state,
                nativeWeb
                  ? "readerAnchorDeferredPass"
                  : "mvcpDeferredSizePassRunning",
              ),
            ).toBe(true);
            state.positions[7] = 600;
            if (!accepted) {
              Reflect.set(
                state,
                nativeWeb
                  ? "readerAnchorDeferredPass"
                  : "mvcpDeferredSizePassRunning",
                false,
              );
            }
            const pass = prepare(ctx);
            expect(pass).toBeDefined();
            pass?.();
          });
          expect(adjustments).toEqual([adjustment]);
          expect(priorAfterInvalidation).toMatchObject({
            extent: 380,
            reflow: { bases: [600] },
          });
          expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
          const nextPass = prepare(ctx);
          expect(nextPass).toBeDefined();
          nextPass?.();
          expect(adjustments).toEqual([adjustment]);
        } finally {
          row.remove();
        }
      },
    );

    it.each([
      { beforeLayout: true, incompatible: false, adjustment: -100 },
      { beforeLayout: false, incompatible: false, adjustment: -100 },
      { beforeLayout: true, incompatible: true, adjustment: -250 },
      { beforeLayout: false, incompatible: true, adjustment: -240 },
    ])(
      `${file} handles changed-height late-lock confirmation before layout $beforeLayout, incompatible $incompatible`,
      ({ beforeLayout, incompatible, adjustment }) => {
        const { apply, update, prepare, adjustments, state, lock, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        Object.assign(state, { mvcpAnchorLock: undefined });
        apply(ctx, "r7", 240, 900);
        Object.assign(state, { mvcpAnchorLock: lock });
        if (!beforeLayout) update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 230, incompatible ? 1000 : 900.375);
        apply(ctx, "r7", 230, undefined);
        apply(ctx, "r7", 230, 899.625);
        if (beforeLayout) update(ctx, { startIndex: 7, scrollVelocity: 0 });
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      { newerBatch: true, adjustment: [] as number[] },
      { newerBatch: false, adjustment: [] as number[] },
    ])(
      `${file} invalidates only the snapshot batch when a newer batch exists: $newerBatch`,
      ({ newerBatch, adjustment }) => {
        const { apply, update, prepare, adjustments, state, lock, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: -200, height: 230 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 800;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 900 });
        Object.assign(state, {
          scroll: 800,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        apply(ctx, "r7", 240, 900);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        expect(lock.retainedReflows).toMatchObject([
          { oldPosition: 700, oldExtent: 380 },
        ]);
        const originalSnapshot = lock.retainedReflows?.[0];
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        if (newerBatch) apply(ctx, "r7", 235, 900);
        apply(ctx, "r7", 230, 1000);
        expect(
          originalSnapshot?.candidates.some(
            (candidate) => candidate.targetCross === 900,
          ),
        ).toBe(false);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[8] = 830;
        pass?.();
        expect(adjustments).toEqual(adjustment);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual(adjustment);
      },
    );

    it.each([
      {
        change: "incompatible width only",
        width: 1000,
        height: 235,
        positionPass: "none",
        adjustment: -295,
      },
      {
        change: "incompatible width only",
        width: 1000,
        height: 235,
        positionPass: "after",
        adjustment: -295,
      },
      {
        change: "compatible width only",
        width: 899.25,
        height: 235,
        positionPass: "none",
        adjustment: -50,
      },
      {
        change: "compatible width only",
        width: 899.25,
        height: 235,
        positionPass: "after",
        adjustment: -50,
      },
      {
        change: "new width and extent",
        width: 1000,
        height: 230,
        positionPass: "none",
        adjustment: -50,
      },
      {
        change: "new width and extent",
        width: 1000,
        height: 230,
        positionPass: "after",
        adjustment: -50,
      },
      {
        change: "incompatible width only",
        width: 1000,
        height: 235,
        positionPass: "before",
        adjustment: -295,
      },
      {
        change: "compatible width only",
        width: 899.25,
        height: 235,
        positionPass: "before",
        adjustment: -50,
      },
    ])(
      `${file} handles a newer batch with $change, position pass $positionPass`,
      ({ width, height, positionPass, adjustment }) => {
        const { apply, update, prepare, adjustments, state, lock, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 900 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        apply(ctx, "r7", 240, 900);
        apply(ctx, "r7", 240, undefined);
        apply(ctx, "r7", 240, 900.375);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        expect(lock.retainedReflows).toMatchObject([
          { oldPosition: 700, oldExtent: 380 },
        ]);
        apply(ctx, "r7", 235, 899.625);
        if (positionPass === "before")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", height, width);
        if (positionPass === "after") {
          state.positions[6] = 450;
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        }
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        if (positionPass !== "after") {
          state.positions[7] = 550;
          state.positions[8] = 785;
        }
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      { batches: 2, layout: "outstanding" },
      { batches: 2, layout: "before-verification" },
      { batches: 2, layout: "after-verification" },
      { batches: 3, layout: "outstanding" },
      { batches: 3, layout: "before-verification" },
      { batches: 3, layout: "after-verification" },
      { batches: 4, layout: "outstanding" },
      { batches: 4, layout: "before-verification" },
      { batches: 4, layout: "after-verification" },
    ])(
      `${file} holds the newest of $batches batches with $layout layout`,
      ({ batches, layout }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height: 230 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 900 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        apply(ctx, "r7", 240, 900);
        apply(ctx, "r7", 240, undefined);
        apply(ctx, "r7", 240, 900.375);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 235, 899.625);
        if (batches >= 3) {
          apply(ctx, "r7", 235, 900.1);
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
          apply(ctx, "r7", 230, 899.575);
          if (batches === 4) {
            apply(ctx, "r7", 230, 899.9);
            update(ctx, { startIndex: 7, scrollVelocity: 0 });
            apply(ctx, "r7", 225, 899.375);
          }
        } else {
          apply(ctx, "r7", 235, undefined);
        }
        if (layout === "before-verification")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        const finalReports: Record<
          number,
          { height: number; width: number; successor: number }
        > = {
          2: { height: 235, width: 899.25, successor: 785 },
          3: { height: 230, width: 899.1, successor: 780 },
          4: { height: 225, width: 898.9, successor: 775 },
        };
        const finalReport = finalReports[batches];
        apply(ctx, "r7", finalReport.height, finalReport.width);
        if (layout === "after-verification")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = finalReport.successor;
        pass?.();
        expect(adjustments).toEqual([-50]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-50]);
      },
    );

    it.each([
      { layout: "before-width", adjustment: -50 },
      { layout: "after-width", adjustment: -50 },
      { layout: "outstanding", adjustment: -150 },
    ])(
      `${file} preserves the width-only report after same-width growth, layout $layout`,
      ({ layout, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height: 240 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 900 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        apply(ctx, "r7", 400, 600);
        if (layout === "before-width")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 400, 900);
        if (layout === "after-width")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, 900);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      {
        report: "eligible",
        height: 235,
        width: 599.625,
        layout: "before",
        adjustment: -50,
      },
      {
        report: "eligible",
        height: 235,
        width: 599.625,
        layout: "after",
        adjustment: -50,
      },
      {
        report: "new extent",
        height: 230,
        width: 599.625,
        layout: "before",
        adjustment: -50,
      },
      {
        report: "incompatible",
        height: 235,
        width: 700,
        layout: "before",
        adjustment: -295,
      },
    ])(
      `${file} chooses a later $report batch after provisional same-width verification, layout $layout`,
      ({ height, width, layout, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 600 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        apply(ctx, "r7", 240, undefined);
        apply(ctx, "r7", 240, 600);
        apply(ctx, "r7", 240, 600.375);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 235, 599.625);
        if (layout === "before")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        if (height !== 235 || width !== 599.625)
          apply(ctx, "r7", height, width);
        if (layout === "after")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 785;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each(["after-growth", "after-first-width", "after-second-width"])(
      `${file} holds ordinary growth through accumulated width drift with layout %s`,
      (layout) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height: 240 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 600 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        apply(ctx, "r7", 400, 600);
        if (layout === "after-growth")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 400, 600.375);
        if (layout === "after-first-width")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 400, 600.75);
        if (layout === "after-second-width")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, 600.75);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([-50]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-50]);
      },
    );

    it.each([
      { finalWidth: 899.875, oldCrosses: true },
      { finalWidth: 899.5625, oldCrosses: true },
      { finalWidth: 899.6, oldCrosses: false },
    ])(
      `${file} selects an eligible later snapshot at $finalWidth, older geometry crosses $oldCrosses`,
      ({ finalWidth, oldCrosses }) => {
        const { apply, update, prepare, adjustments, state, edgeAnchor, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height: 235 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 900 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        edgeAnchor.measuredCross = oldCrosses ? 899.625 : 899;
        edgeAnchor.cross = edgeAnchor.measuredCross;
        if (!oldCrosses) state.positions[7] = 300;
        apply(ctx, "r7", 240, oldCrosses ? 900.25 : 900);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, oldCrosses ? 900.6875 : 900.4);
        apply(ctx, "r7", 235, finalWidth);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 785;
        pass?.();
        expect(adjustments).toEqual([-50]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-50]);
      },
    );

    it.each([
      { fold: "before-hint", finalWidth: 600.75, adjustment: -50 },
      { fold: "after-hint", finalWidth: 600.75, adjustment: -50 },
      { fold: "before-hint", finalWidth: 599.625, adjustment: -290 },
      { fold: "after-hint", finalWidth: 599.625, adjustment: -50 },
    ])(
      `${file} folds verified formerly unverified growth $fold, final width $finalWidth`,
      ({ fold, finalWidth, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height: 240 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 600 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        apply(ctx, "r7", 400, undefined);
        apply(ctx, "r7", 400, 600);
        if (fold === "before-hint")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 400, 600.375);
        if (fold === "after-hint")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, finalWidth);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it(`${file} retains the verified width across an extra unverified same-size report before a fold`, () => {
      const { apply, update, prepare, adjustments, state, ctx } =
        widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
      const row = ctx.viewRefs.get(1)?.current;
      if (!row) throw new Error("missing reader row");
      row.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: state.positions[7] - 780, height: 240 });
      const scroller = document.createElement("div");
      scroller.scrollTop = 780;
      scroller.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: 0, height: 400, width: 600 });
      Object.assign(state, {
        scroll: 780,
        refScroller: {
          current: {
            getScrollableNode: () => scroller,
            getCurrentScrollOffset: () => scroller.scrollTop,
          },
        },
      });
      apply(ctx, "r7", 400, undefined);
      apply(ctx, "r7", 400, 600);
      apply(ctx, "r7", 400, undefined);
      apply(ctx, "r7", 400, 600.375);
      update(ctx, { startIndex: 7, scrollVelocity: 0 });
      apply(ctx, "r7", 240, 600.75);
      const pass = prepare(ctx);
      expect(pass).toBeDefined();
      state.positions[7] = 550;
      state.positions[8] = 790;
      pass?.();
      expect(adjustments).toEqual([-50]);
      expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
      const nextPass = prepare(ctx);
      expect(nextPass).toBeDefined();
      nextPass?.();
      expect(adjustments).toEqual([-50]);
    });

    it.each([
      "active",
      "after-unverified",
      "after-verification",
      "before-fold",
      "after-fold",
      "unlocked",
    ])(
      `${file} retains compatible folded width with lock timing %s`,
      (timing) => {
        const { apply, update, prepare, adjustments, state, lock, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height: 240 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 600 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        if (timing !== "active")
          Object.assign(state, { mvcpAnchorLock: undefined });
        apply(ctx, "r7", 400, undefined);
        if (timing === "after-unverified")
          Object.assign(state, { mvcpAnchorLock: lock });
        apply(ctx, "r7", 400, 600);
        if (timing === "after-verification")
          Object.assign(state, { mvcpAnchorLock: lock });
        apply(ctx, "r7", 400, 600.375);
        if (timing === "before-fold")
          Object.assign(state, { mvcpAnchorLock: lock });
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        if (timing === "after-fold")
          Object.assign(state, { mvcpAnchorLock: lock });
        apply(ctx, "r7", 240, 599.625);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([-50]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-50]);
      },
    );

    it.each([
      { initialUnverified: true, fold: "before-confirmation" },
      { initialUnverified: true, fold: "after-confirmation" },
      { initialUnverified: false, fold: "before-confirmation" },
      { initialUnverified: false, fold: "after-confirmation" },
    ])(
      `${file} handles first verified width 600.375 with unverified $initialUnverified and fold $fold`,
      ({ initialUnverified, fold }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 780, height: 240 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 780;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 600 });
        Object.assign(state, {
          scroll: 780,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        apply(ctx, "r7", 400, initialUnverified ? undefined : 600.375);
        if (fold === "before-confirmation")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 400, 600.375);
        if (fold === "after-confirmation")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, 600.75);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([-290]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-290]);
      },
    );

    it.each([
      { secondUnverified: true, fold: "before-confirmation" },
      { secondUnverified: true, fold: "after-confirmation" },
      { secondUnverified: false, fold: "after-confirmation" },
    ])(
      `${file} handles first verification of a second growth, unverified $secondUnverified fold $fold`,
      ({ secondUnverified, fold }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          foldedWidthFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 400, undefined);
        apply(ctx, "r7", 400, 600);
        apply(ctx, "r7", 410, secondUnverified ? undefined : 600.375);
        if (fold === "before-confirmation")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 410, 600.375);
        if (fold === "after-confirmation")
          update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, 600.75);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([-290]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-290]);
      },
    );

    it.each([
      { sequence: "changed extent", fold: false },
      { sequence: "changed extent", fold: true },
      { sequence: "suspended verification", fold: true },
    ])(
      `${file} retains folded compatible hint through $sequence, intermediate fold $fold`,
      ({ sequence, fold }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          foldedWidthFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 400, undefined);
        apply(ctx, "r7", 400, 600);
        apply(ctx, "r7", 400, 600.375);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, 599.625);
        if (sequence === "changed extent") {
          apply(ctx, "r7", 235, 599.375);
        } else {
          apply(ctx, "r7", 240, undefined);
          apply(ctx, "r7", 240, 599.375);
        }
        if (fold) update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", sequence === "changed extent" ? 235 : 240, 599);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = sequence === "changed extent" ? 785 : 790;
        pass?.();
        expect(adjustments).toEqual([-50]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-50]);
      },
    );

    it.each([
      { finalWidth: 600.375, adjustment: -210 },
      { finalWidth: 599.75, adjustment: -50 },
    ])(
      `${file} handles unlocked folded hint followed by $finalWidth`,
      ({ finalWidth, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          foldedWidthFixture(readFileSync(join(packageDir, file), "utf8"));
        Object.assign(state, { mvcpAnchorLock: undefined });
        apply(ctx, "r7", 400, undefined);
        apply(ctx, "r7", 400, 600);
        apply(ctx, "r7", 400, 600.375);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, 599.625);
        apply(ctx, "r7", 240, finalWidth);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      { width: 600.499, adjustment: -290 },
      { width: 600.5, adjustment: -290 },
      { width: 600.501, adjustment: -50 },
      { width: 599.501, adjustment: -290 },
      { width: 599.5, adjustment: -290 },
      { width: 599.499, adjustment: -50 },
    ])(
      `${file} handles paired extent width $width at the reflow threshold`,
      ({ width, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          foldedWidthFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 400, 600);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, width);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([false, true])(
      `${file} preserves a restored second extent with first-size fold %s`,
      (firstFold) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          foldedWidthFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 400, 600);
        if (firstFold) update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 410, undefined);
        apply(ctx, "r7", 410, 600);
        apply(ctx, "r7", 410, undefined);
        apply(ctx, "r7", 410, 600.375);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, 600.75);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([-50]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-50]);
      },
    );

    it.each([
      { trace: "stable target retires", arrival: "early", fold: false },
      { trace: "stable target retires", arrival: "before-report", fold: false },
      { trace: "stable target retires", arrival: "after-report", fold: false },
      { trace: "stable target retires", arrival: "unlocked", fold: false },
      { trace: "stable target retires", arrival: "early", fold: true },
      { trace: "repeated hint target", arrival: "early", fold: false },
      { trace: "repeated hint target", arrival: "before-report", fold: false },
      { trace: "repeated hint target", arrival: "after-report", fold: false },
      { trace: "repeated hint target", arrival: "unlocked", fold: false },
      { trace: "repeated hint target", arrival: "early", fold: true },
    ])(
      `${file} handles $trace with lock $arrival and intervening fold $fold`,
      ({ trace, arrival, fold }) => {
        const { apply, update, prepare, adjustments, state, lock, ctx } =
          foldedWidthFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 400, undefined);
        apply(ctx, "r7", 400, 600);
        apply(ctx, "r7", 400, 600.375);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        lock.position = state.positions[8];
        if (arrival !== "early")
          Object.assign(state, { mvcpAnchorLock: undefined });
        apply(
          ctx,
          "r7",
          240,
          trace === "stable target retires" ? 599.625 : 600.75,
        );
        apply(
          ctx,
          "r7",
          235,
          trace === "stable target retires" ? 599.375 : 599.625,
        );
        if (arrival === "before-report")
          Object.assign(state, { mvcpAnchorLock: lock });
        if (fold) update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(
          ctx,
          "r7",
          235,
          trace === "stable target retires" ? 600 : 599.625,
        );
        if (arrival === "after-report")
          Object.assign(state, { mvcpAnchorLock: lock });
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 785;
        pass?.();
        expect(adjustments).toEqual([-50]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-50]);
      },
    );

    it(`${file} retains width evidence when the reader edge is projected`, () => {
      const {
        apply,
        update,
        prepare,
        adjustments,
        state,
        edgeAnchor,
        lock,
        ctx,
      } = widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
      apply(ctx, "r7", 240, 900);
      update(ctx, { startIndex: 7, scrollVelocity: 0 });
      const token: unknown = Reflect.get(edgeAnchor, "reflowIdentity");
      expect(token).toBeDefined();
      expect(lock.retainedReflows?.[0]?.edgeIdentity).toBe(token);
      Object.assign(state, { edgeAnchor: { ...edgeAnchor } });
      apply(ctx, "r7", 235, 900.25);
      const pass = prepare(ctx);
      expect(pass).toBeDefined();
      pass?.();
      expect(adjustments).toEqual([-100]);
    });

    it(`${file} does not give a fresh same-key edge old width evidence`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const {
        apply,
        update,
        prepare,
        adjustments,
        state,
        edgeAnchor,
        lock,
        ctx,
      } = widthReflowFixture(source);
      apply(ctx, "r7", 240, 900);
      update(ctx, { startIndex: 7, scrollVelocity: 0 });
      const oldToken: unknown = Reflect.get(edgeAnchor, "reflowIdentity");
      expect(lock.retainedReflows?.[0]?.edgeIdentity).toBe(oldToken);
      const row = ctx.viewRefs.get(1)?.current;
      if (!row) throw new Error("missing reader row");
      row.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: -200, height: 240 });
      edgeAnchor.node.textContent = "old";
      edgeAnchor.node.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: -100, height: 150 });
      row.append(edgeAnchor.node);
      document.body.append(row);
      Object.assign(state, {
        otherAxisSize: 900,
        scheduledWork: { cancel: () => undefined, frameData: () => undefined },
      });
      try {
        loadRetakeScheduler(source, () => 0).record(ctx);
        const fresh: unknown = Reflect.get(state, "edgeAnchor");
        expect(isRecord(fresh) && fresh.key).toBe("r7");
        expect(isRecord(fresh) ? fresh.reflowIdentity : undefined).not.toBe(
          oldToken,
        );
        row.remove();
        apply(ctx, "r7", 240, 900.25);
        expect(lock.retainedReflows ?? []).toEqual([]);
        const current: unknown = Reflect.get(state, "edgeAnchor");
        const extent = isRecord(current) ? current.reflowExtent : undefined;
        expect(isRecord(extent) ? extent.hintCross : undefined).toBeUndefined();
        apply(ctx, "r7", 235, 900.25);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[8] = 835;
        pass?.();
        expect(adjustments).toEqual([-245]);
      } finally {
        row.remove();
      }
    });

    it(`${file} rejects a foreign outstanding batch after a fresh same-key retake`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { apply, prepare, adjustments, state, edgeAnchor, lock, ctx } =
        widthReflowFixture(source);
      apply(ctx, "r7", 240, 900);
      expect(state.remeasuredKeys?.get("r7")?.reflow).toBeDefined();
      const row = ctx.viewRefs.get(1)?.current;
      if (!row) throw new Error("missing reader row");
      row.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: -200, height: 240 });
      edgeAnchor.node.textContent = "old";
      edgeAnchor.node.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: -100, height: 150 });
      row.append(edgeAnchor.node);
      document.body.append(row);
      Object.assign(state, {
        otherAxisSize: 900,
        scheduledWork: { cancel: () => undefined, frameData: () => undefined },
      });
      try {
        loadRetakeScheduler(source, () => 0).record(ctx);
        const fresh: unknown = Reflect.get(state, "edgeAnchor");
        if (!isRecord(fresh)) throw new Error("missing fresh reader edge");
        expect(fresh.key).toBe("r7");
        Object.assign(fresh, {
          measuredCross: 900,
          measuredExtent: 240,
          measuredCrossUnverified: false,
        });
        row.remove();
        apply(ctx, "r7", 240, 900.25);
        const extent: unknown = fresh.reflowExtent;
        expect(isRecord(extent) ? extent.hintCross : undefined).toBeUndefined();
        expect(lock.retainedReflows ?? []).toEqual([]);
        apply(ctx, "r7", 235, 900.25);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[8] = 835;
        pass?.();
        expect(adjustments).toEqual([-245]);
      } finally {
        row.remove();
      }
    });

    it(`${file} rejects unowned width evidence when both edge tokens are undefined`, () => {
      const { prepare, adjustments, state, edgeAnchor, lock, ctx } =
        widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
      Object.assign(edgeAnchor, { measuredCross: 900, measuredExtent: 240 });
      Object.assign(lock, {
        retainedReflows: [
          {
            key: "r7",
            edgeIdentity: undefined,
            oldExtent: 380,
            oldPosition: 700,
            bases: [600],
            candidates: [{ basisCross: 600, targetCross: 900, generation: 1 }],
          },
        ],
      });
      state.positions[7] = 600;
      const pass = prepare(ctx);
      expect(pass).toBeDefined();
      state.positions[7] = 550;
      state.positions[8] = 785;
      pass?.();
      expect(adjustments).toEqual([-295]);
    });

    it.each(["sizes", "full"])(
      `${file} clears edge identity and width evidence on %s cache reset`,
      (mode) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const edge = {
          reflowIdentity: {} as object | undefined,
          reflowExtent: {} as object | undefined,
        };
        const lock = { retainedReflows: [{}] as object[] | undefined };
        const state = {
          edgeAnchor: edge,
          mvcpAnchorLock: lock,
          scheduledWork: { frameData: () => undefined },
          remeasuredKeys: new Map([["r7", {}]]),
          sizes: new Map(),
          sizesKnown: new Map(),
          measuredItemTypeByKey: new Map(),
          averagedSizeByKey: new Map(),
          averageSizes: {},
          indexByKey: new Map(),
          idCache: [],
          positions: [],
          columns: [],
          columnSpans: [],
        };
        clearListCaches(source, { state }, mode);
        expect(edge.reflowIdentity).toBeUndefined();
        expect(edge.reflowExtent).toBeUndefined();
        expect(lock.retainedReflows).toBeUndefined();
        expect(state.remeasuredKeys).toBeUndefined();
      },
    );

    it.each([
      { incompatible: true, shrinkWidth: 599.625, adjustment: -290 },
      { incompatible: false, shrinkWidth: 599.625, adjustment: -50 },
      { incompatible: true, shrinkWidth: 900, adjustment: -50 },
    ])(
      `${file} handles an open extent hint after incompatible $incompatible and shrink at $shrinkWidth`,
      ({ incompatible, shrinkWidth, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          foldedWidthFixture(readFileSync(join(packageDir, file), "utf8"));
        apply(ctx, "r7", 400, undefined);
        apply(ctx, "r7", 400, 600);
        apply(ctx, "r7", 400, 600.375);
        if (incompatible) apply(ctx, "r7", 400, 900);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        apply(ctx, "r7", 240, shrinkWidth);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 790;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      { revoked: false, adjustment: -50 },
      { revoked: true, adjustment: -295 },
    ])(
      `${file} admits retained width hints only while the target survives, revoked $revoked`,
      ({ revoked, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 660, height: 235 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 720;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 900 });
        Object.assign(state, {
          scroll: 720,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        const offsetCtx = { ...ctx, startOffset: 60 };
        apply(offsetCtx, "r7", 240, 900);
        update(offsetCtx, { startIndex: 7, scrollVelocity: 0 });
        apply(offsetCtx, "r7", 240, 900.375);
        if (revoked) apply(offsetCtx, "r7", 240, 1000);
        apply(offsetCtx, "r7", 235, 899.625);
        const pass = prepare(offsetCtx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 785;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(offsetCtx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      { hint: "after-fold", finalHint: 900.6251, adjustment: -295 },
      { hint: "after-fold", finalHint: 900.625, adjustment: -50 },
      { hint: "none", finalHint: 900.6251, adjustment: -295 },
      { hint: "before-fold", finalHint: 900.6251, adjustment: -295 },
    ])(
      `${file} retires a disproved $hint hint at $finalHint`,
      ({ hint, finalHint, adjustment }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 660, height: 235 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 720;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 900 });
        Object.assign(state, {
          scroll: 720,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        const offsetCtx = { ...ctx, startOffset: 60 };
        apply(offsetCtx, "r7", 240, 900);
        update(offsetCtx, { startIndex: 7, scrollVelocity: 0 });
        apply(offsetCtx, "r7", 238, 900.375);
        if (hint === "before-fold") apply(offsetCtx, "r7", 238, 900.125);
        update(offsetCtx, { startIndex: 7, scrollVelocity: 0 });
        if (hint === "after-fold") apply(offsetCtx, "r7", 238, 900.125);
        apply(offsetCtx, "r7", 238, finalHint);
        apply(offsetCtx, "r7", 235, 900.65);
        const pass = prepare(offsetCtx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 785;
        pass?.();
        expect(adjustments).toEqual([adjustment]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(offsetCtx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([adjustment]);
      },
    );

    it.each([
      { mode: "column", estimate: 240, unverified: false },
      { mode: "column", estimate: 240, unverified: true },
      { mode: "column", estimate: 241, unverified: false },
      { mode: "sizes", estimate: 240, unverified: false },
      { mode: "sizes", estimate: 240, unverified: true },
      { mode: "full", estimate: 240, unverified: false },
      { mode: "full", estimate: 240, unverified: true },
    ])(
      `${file} measures an estimated first extent after $mode reset, estimate $estimate, unverified $unverified`,
      ({ mode, estimate, unverified }) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const { apply, update, prepare, adjustments, state, lock, ctx } =
          foldedWidthFixture(source);
        const estimates = new Map(state.props.data.map((key) => [key, 100]));
        estimates.set("r7", estimate);
        Object.assign(state, {
          fixtureEstimates: estimates,
          sizes: new Map(),
          measuredItemTypeByKey: new Map(),
          averagedSizeByKey: new Map(),
          averageSizes: {},
          scheduledWork: {
            cancel: () => undefined,
            frameData: () => undefined,
          },
        });
        if (mode === "column") loadRetakeScheduler(source, () => 0).reset(ctx);
        else clearListCaches(source, ctx, mode);
        update(ctx, { startIndex: 0, scrollVelocity: 0 });
        if (unverified) apply(ctx, "r7", 240, undefined);
        apply(ctx, "r7", 240, 900);
        update(ctx, { startIndex: 7, scrollVelocity: 0 });
        lock.position = state.positions[8];
        apply(ctx, "r7", 140, 900);
        const pass = prepare(ctx);
        expect(pass).toBeDefined();
        state.positions[7] -= 50;
        state.positions[8] -= 150;
        pass?.();
        expect(adjustments).toEqual([-150]);
        const nextPass = prepare(ctx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-150]);
      },
    );

    it.each([
      { suspension: true, fold: false },
      { suspension: false, fold: false },
      { suspension: true, fold: true },
    ])(
      `${file} does not revive retired open geometry after verification, suspended $suspension and fold $fold`,
      ({ suspension, fold }) => {
        const { apply, update, prepare, adjustments, state, ctx } =
          widthReflowFixture(readFileSync(join(packageDir, file), "utf8"));
        const row = ctx.viewRefs.get(1)?.current;
        if (!row) throw new Error("missing reader row");
        row.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: state.positions[7] - 660, height: 235 });
        const scroller = document.createElement("div");
        scroller.scrollTop = 720;
        scroller.getBoundingClientRect = () =>
          DOMRect.fromRect({ y: 0, height: 400, width: 900 });
        Object.assign(state, {
          scroll: 720,
          refScroller: {
            current: {
              getScrollableNode: () => scroller,
              getCurrentScrollOffset: () => scroller.scrollTop,
            },
          },
        });
        const offsetCtx = { ...ctx, startOffset: 60 };
        apply(offsetCtx, "r7", 240, 900);
        update(offsetCtx, { startIndex: 7, scrollVelocity: 0 });
        apply(offsetCtx, "r7", 240, 899.625);
        apply(offsetCtx, "r7", 235, 900.375);
        apply(offsetCtx, "r7", 235, 899.75);
        if (fold) update(offsetCtx, { startIndex: 7, scrollVelocity: 0 });
        if (suspension) apply(offsetCtx, "r7", 235, undefined);
        apply(offsetCtx, "r7", 235, 900.375);
        const pass = prepare(offsetCtx);
        expect(pass).toBeDefined();
        state.positions[7] = 550;
        state.positions[8] = 785;
        pass?.();
        expect(adjustments).toEqual([-295]);
        expect(state.remeasuredKeys?.has("r7") ?? false).toBe(false);
        const nextPass = prepare(offsetCtx);
        expect(nextPass).toBeDefined();
        nextPass?.();
        expect(adjustments).toEqual([-295]);
      },
    );

    it(`${file} selects the saved row using unreported native scroll`, () => {
      const { prepare, adjustments } = loadPrepareEdgePass(
        readFileSync(join(packageDir, file), "utf8"),
      );
      const row = document.createElement("div");
      const scroller = document.createElement("div");
      scroller.scrollTop = 1100;
      row.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: -500, height: 240 });
      scroller.getBoundingClientRect = () =>
        DOMRect.fromRect({ y: 0, height: 400, width: 900 });
      const state = {
        scheduledWork: { frameData: () => undefined },
        idsInView: ["next"],
        positions: [600, 840],
        props: {
          data: ["edge", "next"],
          maintainVisibleContentPosition: { data: true, size: true },
        },
        indexByKey: new Map([
          ["edge", 0],
          ["next", 1],
        ]),
        containerItemKeys: new Map([["edge", 1]]),
        refScroller: {
          current: {
            getScrollableNode: () => scroller,
            getCurrentScrollOffset: () => scroller.scrollTop,
          },
        },
        remeasuredKeys: undefined,
        itemTypeChangedInBatch: new Set<string>(),
        sizesKnown: new Map([["edge", 240]]),
        startBuffered: 0,
        endBuffered: 1,
        edgeAnchor: {
          key: "edge",
          node: document.createElement("span"),
          head: "old",
          rowSize: 380,
          reflowIdentity: {},
          offset: 0,
          cross: 600,
          measuredCross: 900,
          measuredExtent: 240,
        },
        mvcpAnchorLock: { id: "next", position: 1080 },
        didContainersLayout: true,
        scroll: 1000,
        scrollLength: 400,
      };
      Object.assign(state.mvcpAnchorLock, {
        retainedReflows: [
          {
            key: "edge",
            edgeIdentity: state.edgeAnchor.reflowIdentity,
            oldExtent: 380,
            oldPosition: 700,
            bases: [600],
            candidates: [{ basisCross: 600, targetCross: 900, generation: 1 }],
          },
        ],
      });
      const pass = prepare({
        state,
        viewRefs: new Map([[1, { current: row }]]),
      });
      expect(pass).toBeDefined();
      pass?.();
      expect(adjustments).toEqual([-240]);
    });

    it(`${file} retires only prior extents applied by an unanchored layout`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const update = loadUpdateItemPositions(source);
      const { ctx, state } = layoutList(undefined);
      state.sizesKnown.set("r1", 60);
      state.sizesKnown.set("r2", 70);
      state.remeasuredKeys = new Map([
        ["r0", { extent: 95, cross: 900 }],
        ["r1", { extent: 100, cross: 900 }],
        ["r2", { extent: 100, cross: 900 }],
        ["r39", { extent: 100, cross: 900 }],
      ]);
      update(ctx, { scrollVelocity: 1, startIndex: 2 });
      expect(state.positions[2]).toBe(160);
      expect(state.positions[3]).toBe(230);
      expect(state.remeasuredKeys).toEqual(
        new Map([
          ["r0", { extent: 95, cross: 900 }],
          ["r39", { extent: 100, cross: 900 }],
        ]),
      );
    });

    it(`${file} retries a re-take only after its layout and scroll gates clear`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      let time = 0;
      const { request, reset, cancelScroll } = loadRetakeScheduler(
        source,
        () => time,
      );
      const timers = new Map<string, { due: number; callback: () => void }>();
      const advanceClock = (now: number) => {
        time = now;
        for (const [key, timer] of timers) {
          if (timer.due <= now) {
            timers.delete(key);
            timer.callback();
          }
        }
      };
      const anchor = { key: "edge", cross: 300, retakeInvalidated: false };
      const row = document.createElement("div");
      row.getBoundingClientRect = () => new DOMRect(0, -10, 300, 200);
      row.style.top = "100px";
      const scroller = document.createElement("div");
      scroller.scrollTop = 200;
      let renderedWidth = 300;
      scroller.getBoundingClientRect = () =>
        new DOMRect(0, 0, renderedWidth, 400);
      const frames = new Map<string, () => void>();
      const runRetakeFrame = () => {
        const frame = frames.get("edgeAnchorRetake");
        frames.delete("edgeAnchorRetake");
        frame?.();
      };
      let pendingSizeFrame = false;
      const state = {
        edgeAnchor: anchor,
        edgeAnchorRetake: undefined as
          | { anchor: typeof anchor; cross: number }
          | undefined,
        otherAxisSize: 300,
        props: {},
        sizes: new Map(),
        sizesKnown: new Map(),
        measuredItemTypeByKey: new Map(),
        averageSizes: {},
        averagedSizeByKey: new Map(),
        indexByKey: new Map([["edge", 0]]),
        containerItemKeys: new Map([["edge", 1]]),
        refScroller: { current: { getScrollableNode: () => scroller } },
        mvcpAnchorLock: undefined as
          | { expiresAt: number; retainedReflows?: object[] }
          | undefined,
        mvcpDeferredSizePassRunning: false,
        scrollingTo: undefined as
          | { animated: boolean; targetOffset: number }
          | undefined,
        scrollReportIsListMove: false,
        scrollReportIsClamp: false,
        scroll: 200,
        scheduledWork: {
          frameData: () => undefined,
          has: (key: string) =>
            (key === "mvcpRecalculate" && pendingSizeFrame) ||
            frames.has(key) ||
            timers.has(key),
          frame: (callback: () => void, key: string) => {
            frames.set(key, callback);
          },
          timeout: (callback: () => void, delay: number, key: string) => {
            timers.set(key, { due: time + delay, callback });
          },
          cancel: (key: string) => {
            frames.delete(key);
            timers.delete(key);
          },
        },
      };
      const values = new Map([
        ["containerPosition1", 100],
        ["containerPosition2", 100],
      ]);
      const ctx = { state, values, viewRefs: new Map([[1, { current: row }]]) };
      for (const blocked of [
        "lock",
        "size",
        "running",
        "command",
        "top",
        "scroll",
      ] as const) {
        state.mvcpAnchorLock =
          blocked === "lock" ? { expiresAt: 300 } : undefined;
        pendingSizeFrame = blocked === "size";
        state.mvcpDeferredSizePassRunning = blocked === "running";
        state.scrollingTo =
          blocked === "command"
            ? { animated: false, targetOffset: 200 }
            : undefined;
        values.set("containerPosition1", blocked === "top" ? 101 : 100);
        state.scroll = blocked === "scroll" ? 202 : 200;
        request(ctx, anchor);
        expect(frames.has("edgeAnchorRetake")).toBe(true);
        runRetakeFrame();
        expect(state.edgeAnchor).toBe(anchor);
        expect(state.edgeAnchorRetake).toBeDefined();
        expect(frames.size).toBe(0);
      }
      state.scroll = 201;
      request(ctx, anchor);
      expect(frames.has("edgeAnchorRetake")).toBe(true);
      runRetakeFrame();
      expect(state.edgeAnchor).toMatchObject({ key: "edge", node: row });
      expect(state.edgeAnchor).not.toBe(anchor);

      const beforeCancel = { ...anchor };
      state.edgeAnchor = beforeCancel;
      state.mvcpAnchorLock = { expiresAt: 300 };
      request(ctx, beforeCancel);
      runRetakeFrame();
      cancelScroll(ctx);
      runRetakeFrame();
      const wokeOnCancel = state.edgeAnchor !== beforeCancel;

      const beforeExpiry = { ...anchor };
      state.edgeAnchor = beforeExpiry;
      state.edgeAnchorRetake = undefined;
      state.mvcpAnchorLock = { expiresAt: 300 };
      request(ctx, beforeExpiry);
      runRetakeFrame();
      advanceClock(300);
      expect(frames.size).toBe(0);
      expect(state.edgeAnchor).toBe(beforeExpiry);
      advanceClock(301);
      expect(frames.has("edgeAnchorRetake")).toBe(true);
      expect(state.edgeAnchor).toBe(beforeExpiry);
      runRetakeFrame();
      expect({
        wokeOnCancel,
        wokeOnExpiry: state.edgeAnchor !== beforeExpiry,
      }).toEqual({
        wokeOnCancel: true,
        wokeOnExpiry: true,
      });
      state.mvcpAnchorLock = undefined;

      const beforeResize = { ...anchor };
      state.edgeAnchor = beforeResize;
      state.edgeAnchorRetake = undefined;
      request(ctx, beforeResize);
      renderedWidth = 200;
      runRetakeFrame();
      expect(state.otherAxisSize).toBe(300);
      const resizeResult = {
        recorded: state.edgeAnchor !== beforeResize,
        invalidated: beforeResize.retakeInvalidated,
        pending: state.edgeAnchorRetake,
      };

      const beforeReset = {
        ...anchor,
        reflowIdentity: {} as object | undefined,
        reflowExtent: {
          generation: 1,
          extent: 400,
          firstCross: 600,
          pairedCross: 600,
          suspended: false,
          hintCross: 600.375,
        } as object | undefined,
      };
      state.edgeAnchor = beforeReset;
      renderedWidth = 300;
      state.edgeAnchorRetake = undefined;
      request(ctx, beforeReset);
      expect(state.edgeAnchorRetake).toBeDefined();
      const resetLock = {
        expiresAt: 300,
        retainedReflows: [{}] as object[] | undefined,
      };
      state.mvcpAnchorLock = resetLock;
      reset(ctx);
      expect(resetLock.retainedReflows).toBeUndefined();
      expect(beforeReset.reflowExtent).toBeUndefined();
      expect(beforeReset.reflowIdentity).toBeUndefined();
      runRetakeFrame();
      expect(timers.size).toBe(0);
      const resetResult = {
        recorded: state.edgeAnchor !== beforeReset,
        invalidated: beforeReset.retakeInvalidated,
        pending: state.edgeAnchorRetake,
      };
      expect({ resizeResult, resetResult }).toEqual({
        resizeResult: {
          recorded: false,
          invalidated: true,
          pending: undefined,
        },
        resetResult: { recorded: false, invalidated: true, pending: undefined },
      });
      request(ctx, beforeReset);
      expect(frames.size).toBe(0);
    });

    it(`${file} replaces an invalidated edge record on a clamp report`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { record } = loadRetakeScheduler(source, () => 0);
      const oldRecord = { key: "old", retakeInvalidated: true };
      const row = document.createElement("div");
      let rowTop = -10;
      row.getBoundingClientRect = () => new DOMRect(0, rowTop, 300, 100);
      const scroller = document.createElement("div");
      const state = {
        edgeAnchor: oldRecord,
        scrollReportIsListMove: true,
        scrollReportIsClamp: false,
        props: {},
        otherAxisSize: 300,
        containerItemKeys: new Map([["new", 1]]),
        refScroller: { current: { getScrollableNode: () => scroller } },
      };
      const ctx = { state, viewRefs: new Map([[1, { current: row }]]) };
      record(ctx);
      expect(state.edgeAnchor).toBe(oldRecord);

      state.scrollReportIsClamp = true;
      record(ctx);
      expect(state.edgeAnchor).toMatchObject({
        key: "new",
        node: row,
        cross: 300,
      });

      state.edgeAnchor = oldRecord;
      rowTop = 10;
      record(ctx);
      expect(state.edgeAnchor).toBeUndefined();
    });

    it.each([
      {
        mode: "landing-next-size",
        expected: {
          beforeReport: { logical: 800, physical: 770, listMoveTo: 770 },
          afterReport: { edge: "middle", isListMove: false },
          adjustments: [15],
        },
      },
      {
        mode: "detached-next-size",
        expected: { afterReport: { edge: "middle" }, adjustments: [15] },
      },
      {
        mode: "padding-off-edge",
        expected: { afterReport: { edge: "before-body" }, adjustments: [15] },
      },
      {
        mode: "two-sizes",
        expected: {
          afterReport: { edge: "reading", pending: true },
          adjustments: [100],
        },
      },
      {
        mode: "first-measured-in-callback",
        expected: {
          inside: { calc: 1, pending: true },
          adjustments: [],
          layouts: [{ anchored: false }],
        },
      },
    ])(
      `${file} preserves tall-reader behavior for $mode`,
      ({ mode, expected }) => {
        const result = tallRowScenario(
          readFileSync(join(packageDir, file), "utf8"),
          mode,
        );
        expect(result).toMatchObject(expected);
      },
    );

    // The browser scrolls more than a view by itself, to a row drawn before;
    // the rows it mounts above that row turn out 440px shorter than estimated.
    it.each([
      { rows: "held", mode: "far-jump-measured", adjustments: [-440] },
      { rows: "none", mode: "far-jump-none-measured", adjustments: [] },
      { rows: "locked", mode: "far-jump-locked", adjustments: [] },
      { rows: "command", mode: "far-jump-command", adjustments: [] },
    ])(
      `${file} holds a row measured before a far jump, unless there is none or another owner ($rows)`,
      ({ mode, adjustments }) => {
        expect(
          tallRowScenario(readFileSync(join(packageDir, file), "utf8"), mode),
        ).toEqual({ adjustments, reset: false });
      },
    );

    it.each([
      { end: "dispatch", adjustments: [] },
      { end: "jump", adjustments: [] },
      { end: "structural", adjustments: [] },
      { end: "recapture", adjustments: [] },
      { end: "refresh", adjustments: [] },
      { end: "fresh", adjustments: [55] },
      { end: "replacement", adjustments: [55] },
    ])(
      `${file} uses only current measured edge evidence at handoff after $end`,
      ({ end, adjustments }) => {
        expect(
          tallRowScenario(
            readFileSync(join(packageDir, file), "utf8"),
            `evidence-${end}`,
          ),
        ).toEqual({ handoff: true, adjustments });
      },
    );

    it(`${file} keeps the deferred pass visible during its running layout`, () => {
      const result = tallRowScenario(
        readFileSync(join(packageDir, file), "utf8"),
        "running",
      );
      const nativeWeb = file.startsWith("react-native.");
      expect(result).toMatchObject({
        inside: {
          waits: !nativeWeb,
          calc: 1,
          runningMVCP: !nativeWeb,
          runningReader: nativeWeb,
          edge: "reading",
          edgeOffset: 20,
          edgeRemeasured: true,
        },
        adjustments: [100],
        layouts: [{ anchored: true }],
      });
    });

    it(`${file} writes the scroll adjustment as an absolute offset`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        'el.scrollTo({ behavior: "auto", left: el.scrollLeft + left, top: el.scrollTop + top });',
      );
      expect(source).not.toContain(
        'el.scrollBy({ behavior: "auto", left, top });',
      );
      expect(source).not.toContain(
        'target.scrollBy({ behavior: "auto", left: x, top: y });',
      );
    });

    // The chat restores a saved row with `viewPosition: 0`, its top at the
    // viewport's top. Unpatched, any defined `viewPosition` on the last row
    // added the footer's height, so each restore of a reading position on the
    // last turn landed one footer lower than saved, and every remount moved
    // it again.
    it(`${file} adds the footer only when the last row aligns below the top`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        "if (!isOutOfBounds && index === state.props.data.length - 1 && viewPosition > 0) {",
      );
      expect(source).not.toContain(
        "if (!isOutOfBounds && index === state.props.data.length - 1) {",
      );
    });

    // Unpatched, a re-measured row cut by the viewport's top edge moved the
    // view by all of its growth: a card opened in a reply read from its middle
    // threw its own header off screen, and a narrower window drifted the
    // reading row. The patch holds the element at that edge instead.
    it(`${file} anchors a re-measured row at the element on the top edge`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        "updateScroll(ctx, newScroll, insetChanged, { fromNativeScrollEvent: true, preserveDeferredEdge: keepDeferredEdge });\n  if (!keepDeferredEdge) recordEdgeAnchor(ctx);",
      );
      expect(source).toContain("positionDiff += edgeAnchorShift;");
    });

    // The anchor looks for the element on the viewport's top edge inside the
    // row. Markdown and component wrappers are `display: contents` and have no
    // box, so the search stopped at the row's content wrapper and missed the
    // element the reader was looking at; a re-measured row then drifted by
    // whole lines. A child with no box is searched in its children's stead.
    it(`${file} searches through a child with no box for the edge element`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain("function findEdgeChild(parent, edgeY) {");
      expect(source).toContain(
        "if (rect.height === 0) {\n      const inner = findEdgeChild(child, edgeY);",
      );
      expect(source).toContain("const next = findEdgeChild(node, edgeY);");
    });

    // A renderer that reuses an element for other content (blocks inserted
    // above it, keyed by position) leaves a node whose movement says nothing
    // about the reader's text, so the anchor remembers what the node held.
    it(`${file} records what the anchored element held`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain("head: edgeAnchorHead(node)\n  };");
    });

    // The anchor is recorded on every scroll event, and the element on the
    // edge can be a whole code block: reading its `textContent` built the
    // block's entire text each frame to keep 64 characters of it. The head
    // walks the text nodes and stops once it has them.
    it(`${file} reads only the head of the anchored element's text`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        'const walker = node.ownerDocument.createTreeWalker(node, 4 | 8);\n  let head = "";\n  for (let part = walker.nextNode(); part !== null && head.length < 64; part = walker.nextNode()) {\n    head += part.data;\n  }\n  return head.slice(0, 64);',
      );
      expect(source).not.toContain("const text = node.textContent;");
    });

    it(`${file} gives up an anchor whose element now holds other content`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        "edgeAnchorHead(anchor.node) !== anchor.head) {\n    return void 0;",
      );
    });

    // The chat cancels a restore's or navigation's command the list still
    // holds when the reader scrolls: left alone, it lands after the reader's
    // own scroll and undoes it. The cancel lets the adjusts a scroll in flight
    // deferred land, and reports false when nothing was held. It keeps the
    // runner later `scrollToEnd` commands need: the unmount's cancel drops it,
    // and without it every later one never ran.
    it(`${file} lets a held scroll command be cancelled and settled`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        'if (!state.scheduledWork.has("imperativeScrollReady") && state.pendingScrollToEnd === void 0 && state.scrollingTo === void 0) {\n        return false;\n      }\n      const isInitialScrollInFlight = !!(state.scrollingTo && state.scrollingTo.isInitialScroll);\n      ++imperativeScrollToken;\n      const runPendingScrollToEnd = state.runPendingScrollToEnd;\n      cancelImperativeScroll(state);\n      state.runPendingScrollToEnd = runPendingScrollToEnd;\n      state.scrollAdjustHandler.commitPendingAdjust(void 0);\n',
      );
      expect(source).toContain(
        "      return true;\n    },\n    setScrollProcessingEnabled:",
      );
    });

    // A restore's first-paint scroll the list has issued and not finished is
    // held in `scrollingTo` with `isInitialScroll`. Cancelling it for the
    // reader's gesture used to clear that, so the next measurement re-issued
    // the first-paint scroll over the reader and the list withheld its scroll
    // reports until it finished: hiding then saved the restored row, not the
    // one the reader had scrolled to. The cancel finishes the initial scroll
    // at the observed offset instead; one not yet issued is left alone. In
    // `react.*` that finish's re-layout anchors nothing (`readerTookView`):
    // the rows the list last drew are the first paint's, and holding them
    // carried a reader who had wheeled to the top back down by every
    // re-estimate above them.
    it(`${file} finishes an in-flight first-paint scroll where the reader is when it is cancelled`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        "const isInitialScrollInFlight = !!(state.scrollingTo && state.scrollingTo.isInitialScroll);\n      ++imperativeScrollToken;\n      const runPendingScrollToEnd = state.runPendingScrollToEnd;\n      cancelImperativeScroll(state);\n      state.runPendingScrollToEnd = runPendingScrollToEnd;",
      );
      expect(source).toContain(
        file.startsWith("react.")
          ? "        clearBootstrapInitialScrollSession(state);\n        finishInitialScroll(ctx, {\n          readerTookView: true,\n          recalculateItems: true,\n          resolvedOffset: getObservedBootstrapInitialScrollOffset(state)\n        });\n      }\n      return true;"
          : "        clearBootstrapInitialScrollSession(state);\n        finishInitialScroll(ctx, {\n          recalculateItems: true,\n          resolvedOffset: getObservedBootstrapInitialScrollOffset(state)\n        });\n      }\n      return true;",
      );
    });

    // The end pad's rAF restore shrinks the scroll range it grew, and the
    // browser clamps the view down with it in the same layout the restore's
    // own forced read lands in. Left unannounced, that clamp reads to the
    // chat's follow latch as the reader scrolling up. The announced helper is
    // what makes it land through the same channel as every other write of the
    // list's.
    it(`${file} announces a write that clamps the view, and nothing for a write that leaves it reachable`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const moveScrollerByRangeAnnounced =
        loadMoveScrollerByRangeAnnounced(source);

      // The range shrinks under the view: the browser clamps the stored 1000
      // down to the new end, 900, and that clamp is announced.
      const shrinks = makeClampingScroller({
        scrollTop: 1000,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      moveScrollerByRangeAnnounced(shrinks.scroller, () => {
        shrinks.scroller.scrollHeight = 1400;
      });
      // `cause: "range"`: the view moved only because the end it rested on
      // went away. No row moved, so nothing nets this out for a consumer.
      expect(shrinks.announcements).toEqual([
        { from: 1000, fromEnd: 1000, to: 900, intended: 900, cause: "range" },
      ]);

      // The frame the defect lives in: a commit regrows the end right after
      // the clamp. The view stays where the clamp left it, so the offset the
      // announcement carried is still the reader's - and the regrowth, moving
      // no view, announces nothing of its own.
      shrinks.scroller.scrollHeight = 1450;
      expect(shrinks.scroller.scrollTop).toBe(900);
      expect(shrinks.announcements).toHaveLength(1);

      // The common restore: the range shrinks by as much, but the content has
      // grown past the view since the pad went up, so the end stays above it
      // and the view never moves. Nothing is announced.
      const staysReachable = makeClampingScroller({
        scrollTop: 500,
        scrollHeight: 1500,
        clientHeight: 500,
      });
      moveScrollerByRangeAnnounced(staysReachable.scroller, () => {
        staysReachable.scroller.scrollHeight = 1400;
      });
      expect(staysReachable.announcements).toEqual([]);
    });

    // The behavioural case above proves the range helper declares its cause.
    // The offset helper's cannot be read off a slice of it - it writes
    // `target.scrollTop` and reports what landed - and it is the half that
    // must NOT move a consumer's content-relative references, so the call
    // site is pinned here. A regenerated patch that dropped it would make the
    // chat latch carry a finger's reference through every compensation of the
    // list's, and on iOS, where the list compensates all through a fling
    // while the finger's own scroll arrives only by report, the finger would
    // never be detected at all.
    it(`${file} declares a write of the offset itself as one`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        'announceScrollerMove(target, from, fromEnd, target.scrollTop, intendedTop, "offset");',
      );
      expect(source).not.toContain(
        "announceScrollerMove(target, from, fromEnd, target.scrollTop, intendedTop);",
      );
    });

    // A downward adjustment past the content's current end pads that end so
    // the write is not clamped, and the next frame takes the pad away. Twice
    // the shortfall leaves the shortfall itself scrollable on the frame the
    // pad is visible. Browser job 126446321582 painted that: content 16658,
    // viewport 700, the adjustment at 15972, 12px off the padded end after
    // the content box shrank 2px. One shortfall puts the padded end on the
    // adjustment.
    it(`${file} sizes the temporary end pad to the shortfall once`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const pad = loadEndPad(source)({
        nextScroll: 15972,
        viewportSize: 700,
        totalSize: 16658,
      });
      expect(16658 + pad.extra - 700).toBe(15972);
      expect(pad.css).toBe("14px");
    });

    // The reset frame is cancelled and rescheduled when another adjustment
    // arrives first. The content height then includes the pad, so a new
    // shortfall of 3px on top of the 14px already applied has to leave 17px.
    // Assigning 3px would drop the end from 15972 to 15961.
    it(`${file} adds a later adjustment's shortfall to the pad still applied`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const pad = loadEndPad(source)({
        nextScroll: 15975,
        viewportSize: 700,
        totalSize: 16672,
        applied: 14,
      });
      expect(16658 + pad.extra - 700).toBe(15975);
      expect(pad.css).toBe("17px");
    });

    it(`${file} keeps the original CSS padding separate from fractional adjustments`, () => {
      const pad = loadEndPad(readFileSync(join(packageDir, file), "utf8"))({
        nextScroll: 15975.125,
        viewportSize: 700,
        totalSize: 16672,
        applied: 14.0625,
        previousPaddingEnd: "8.5px",
      });
      expect(pad.extra).toBe(17.1875);
      expect(pad.css).toBe("calc(8.5px + 17.1875px)");
    });

    // The restore cannot be sliced out of the build on its own (it closes
    // over `resetPaddingRafRef`/`contentNode`/`axis`), so this pins the call
    // site instead: the restore's write goes through the announced helper,
    // forces the same layout read the pad's own growth does, and the bare
    // unannounced assignment the patch replaced is gone.
    it(`${file} routes the pad restore through the announced write, forcing the clamp into this frame`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        "moveScrollerByRangeAnnounced(el, () => {\n                contentNode.style[axis.paddingEndProp] = previousPaddingEnd;",
      );
      expect(source).toContain(
        "void contentNode.offsetHeight;\n              });\n            });",
      );
      expect(source).not.toContain(
        "contentNode.style[axis.paddingEndProp] = previousPaddingEnd;\n            });",
      );
    });

    it(`${file} reads the list-relative viewport during an unreported size adjustment`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const start = source.indexOf("const readLiveRangeOffset =");
      const end = source.indexOf("const liveRangeAtStart =", start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      const context = {
        suppressInitialScrollSideEffects: false,
        liveSizeAdjustBase: vi.fn(() => 540),
        state: {
          scrollingTo: undefined,
          refScroller: {
            current: {
              getScrollableNode: () => ({ scrollTop: 1040 }),
              getCurrentScrollOffset: () => 440,
            },
          },
        },
      };
      expect(
        runInNewContext(
          `${source.slice(start, end)} readLiveRangeOffset();`,
          context,
        ),
      ).toBe(440);
    });

    it(`${file} keeps a no-write hold on the live range and publishes final sticky geometry`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const start = source.indexOf("const pendingHold =");
      const liveStart = source.indexOf("const liveRangeAfterLayout =", start);
      const end = source.indexOf("let startBuffered = null;", start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(liveStart).toBeGreaterThan(start);
      expect(end).toBeGreaterThan(liveStart);
      const lookup = source.indexOf("const resolveStickyState =");
      const cachedRange = source.indexOf(
        "if (!isInMVCPActiveMode(state))",
        lookup,
      );
      expect(lookup).toBeGreaterThanOrEqual(0);
      expect(cachedRange).toBeGreaterThan(lookup);
      expect(source.slice(lookup, cachedRange)).not.toContain(
        "resolveStickyState()",
      );
      expect(source.slice(cachedRange, start)).toContain(
        "const stickyState = resolveStickyState();",
      );
      for (const scenario of [
        { readerTookPass: true, didMVCPAdjustScroll: false, expected: 940 },
        { readerTookPass: false, didMVCPAdjustScroll: false, expected: 940 },
        { readerTookPass: true, didMVCPAdjustScroll: true, expected: 540 },
      ]) {
        const updateScroll2 = vi.fn();
        const resolveStickyState = vi.fn();
        runInNewContext(source.slice(start, end), {
          ...scenario,
          readerPassOwner: undefined,
          params: {},
          state: { scroll: 540 },
          nativeScrollState: 940,
          liveRangeAtStart: 940,
          readLiveRangeOffset: () => 940,
          dataChanged: false,
          updateScroll2,
          updateScrollRange: vi.fn(),
          resolveStickyState,
        });
        expect(updateScroll2).toHaveBeenCalledWith(scenario.expected);
        expect(resolveStickyState).toHaveBeenCalledOnce();
      }
    });

    it(`${file} projects an active pending hold onto the live range only while ownership, hold identity, and reach hold`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const start = source.indexOf("const pendingHold =");
      const end = source.indexOf("let startBuffered = null;", start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      const hold = {
        candidate: 0,
        generation: 1,
        key: "row-51",
        wanted: 42715,
      };
      const anchor = { generation: 1, candidates: [] };
      const slice = source.slice(start, end);
      const base = {
        readerTookPass: true,
        sameHold: true,
        sameOwner: true,
        sameAnchor: true,
        clampLimit: 50000,
        scrollAdjustPending: 538,
        expectedScroll: 42177,
        expectedExtendBottom: 43565 as number | undefined,
      };
      for (const delta of [
        {},
        // reach (32144) < clampLimit (40000) < wanted (42715) with pending 538:
        // requires clamp(wanted) - pending (39462), not clamp(wanted - pending).
        {
          clampLimit: 40000,
          expectedScroll: 39462,
          expectedExtendBottom: 40850,
        },
        {
          readerTookPass: false,
          expectedScroll: 32144,
          expectedExtendBottom: undefined,
        },
        {
          sameHold: false,
          expectedScroll: 32144,
          expectedExtendBottom: undefined,
        },
        {
          sameOwner: false,
          expectedScroll: 32144,
          expectedExtendBottom: undefined,
        },
        {
          sameAnchor: false,
          expectedScroll: 32144,
          expectedExtendBottom: undefined,
        },
        {
          clampLimit: 32144,
          expectedScroll: 32144,
          expectedExtendBottom: undefined,
        },
      ]) {
        const scenario = { ...base, ...delta };
        const updateScroll2 = vi.fn();
        const updateScrollRange = vi.fn();
        const updateItemPositions = vi.fn();
        runInNewContext(slice, {
          ctx: {},
          readerTookPass: scenario.readerTookPass,
          params: {},
          didMVCPAdjustScroll: true,
          readerPassOwner: {
            committed: {},
            rendered: {},
            command: 1,
            pendingHold: { hold, reach: 32144 },
          },
          readerAnchor: anchor,
          state: {
            scroll: 32144,
            positionsStaleFrom: 120,
            readerAnchorHold: scenario.sameHold ? hold : { ...hold },
          },
          nativeScrollState: 32144,
          liveRangeAtStart: 32144,
          readLiveRangeOffset: () => 32144,
          dataChanged: true,
          scrollBottomBuffered: 33532,
          scrollAdjustPad: scenario.scrollAdjustPending,
          scrollLength: 700,
          scrollBufferBottom: 150,
          projectedBufferAdjustment: 0,
          positions: Array.from({ length: 120 }, (_, i) => i * 290),
          positionPass: { doMVCP: true },
          totalSize: scenario.clampLimit,
          getContentSize: () => scenario.clampLimit,
          clampScrollOffset: (_ctx: unknown, offset: number) =>
            Math.min(offset, scenario.clampLimit),
          readerAnchorPassHasSameOwner: () => scenario.sameOwner,
          getReaderAnchor: () => (scenario.sameAnchor ? anchor : undefined),
          peek$: (_ctx: unknown, key: string) =>
            key === "scrollAdjustPending" ? scenario.scrollAdjustPending : 0,
          updateItemPositions,
          updateScroll2,
          updateScrollRange,
          resolveStickyState: vi.fn(),
        });
        expect(updateScroll2).toHaveBeenCalledWith(scenario.expectedScroll);
        expect(updateScrollRange).toHaveBeenCalled();
        if (scenario.expectedExtendBottom !== undefined) {
          expect(updateItemPositions).toHaveBeenCalledExactlyOnceWith(
            expect.anything(),
            false,
            {
              doMVCP: true,
              scrollBottomBuffered: scenario.expectedExtendBottom,
              startIndex: 120,
            },
          );
        } else {
          expect(updateItemPositions).not.toHaveBeenCalled();
        }
      }
    });

    it(`${file} records passOwner.pendingHold only for unrefused range-pending holds independently of touch debt and sync invalidation`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const bodies = [
        "getReaderAnchorReach",
        "rowExtent",
        "getUncommittedGrowth",
        "getReaderAnchorHoldReach",
        "isReaderAnchorRangePending",
        "reportReaderAnchorHeld",
        "holdReaderAnchor",
      ].map((name) => sliceFunction(source, name));
      const reports: unknown[] = [];
      const scroller = {
        scrollTop: 31606,
        scrollHeight: 32844,
        clientHeight: 700,
        dispatchEvent: (event: unknown): boolean => {
          reports.push(isRecord(event) ? event.detail : undefined);
          return true;
        },
      };
      const anchor = {
        generation: 1,
        candidates: [
          { key: "row", node: null, offsetInRow: 0, screenOffset: 0 },
        ],
      };
      const signals: Record<string, number> = {
        scrollAdjustPending: 0,
        totalSize: 50000,
      };
      const control = {
        writeLands: true,
        retireOnWrite: false,
        absorbed: false,
      };
      const state: Record<string, unknown> = {
        indexByKey: new Map([["row", 0]]),
        positions: [42715],
        containerItemKeys: new Map<string, number>(),
        scrollAdjustPadPx: 0,
      };
      const holdFn: unknown = runInNewContext(
        `const getReaderAnchorScroller = () => scroller;
        const readerAnchorCandidateSurvives = () => true;
        const getStartOffsetAdjustment = () => 0;
        const getReaderAnchorOffsetInRow = (_ctx, candidate) => candidate.offsetInRow;
        const readerAnchorScreenOffset = (_state, _anchor, candidate) => candidate.screenOffset;
        const getReaderAnchor = (ctx) => ctx.state.readerAnchorFence === undefined ? anchor : undefined;
        const readerAnchorPassHasSameOwner = () => true;
        const observeReaderAnchorRange = () => {};
        const peek$ = (_ctx, key) => signals[key];
        const requestAdjust = (_ctx, diff) => {
          if (control.absorbed) signals.scrollAdjustPending += diff;
          else if (control.writeLands) scroller.scrollTop += diff;
          if (control.retireOnWrite) state.readerAnchorFence = 1;
        };
        const announcesScrollerMoves = () => true;
        class CustomEvent {
          constructor(type, init) {
            this.type = type;
            this.detail = init.detail;
          }
        }
        ${bodies.join("\n")}
        holdReaderAnchor;`,
        { Map, scroller, anchor, signals, state, control },
      );
      if (typeof holdFn !== "function") throw new Error("no holdReaderAnchor");
      // The scroller reaches 32144 now, and 17156 more once React commits the
      // published 50000 over the 32844 it has committed.
      const base = {
        touchOwed: undefined as { generation: number } | undefined,
        position: 42715,
        committedTotalSize: 32844 as number | undefined,
        // Where the view stands, with the correction a touch keeps in the layout.
        expectView: 42715,
        expectReach: 49300,
        absorbed: false,
        writeLands: true,
        retireOnWrite: false,
        expectPendingHold: true,
        expectAwaitingCommit: true as boolean | undefined,
        expectReport: { pending: true, refused: false } as
          | { pending: boolean; refused: boolean }
          | undefined,
      };
      for (const delta of [
        {},
        {
          touchOwed: { generation: 1 },
          absorbed: true,
        },
        // Past the published height too: the rest waits for a later commit.
        { position: 60000, expectView: 49300 },
        // A height about to shrink takes nothing off what is reached now.
        {
          committedTotalSize: 60000,
          expectView: 32144,
          expectReach: 32144,
        },
        {
          committedTotalSize: undefined,
          expectView: 32144,
          expectPendingHold: false,
          expectAwaitingCommit: undefined,
          expectReport: { pending: false, refused: false },
        },
        {
          committedTotalSize: 50000,
          expectView: 32144,
          expectPendingHold: false,
          expectAwaitingCommit: undefined,
          expectReport: { pending: false, refused: false },
        },
        {
          writeLands: false,
          expectView: 31606,
          expectPendingHold: false,
          expectReport: { pending: true, refused: true },
        },
        {
          retireOnWrite: true,
          expectPendingHold: false,
          expectAwaitingCommit: undefined,
          expectReport: undefined,
        },
      ]) {
        const scenario = { ...base, ...delta };
        reports.length = 0;
        scroller.scrollTop = 31606;
        signals.scrollAdjustPending =
          scenario.touchOwed !== undefined ? 538 : 0;
        control.writeLands = scenario.writeLands;
        control.retireOnWrite = scenario.retireOnWrite;
        control.absorbed = scenario.absorbed;
        Object.assign(state, {
          scroll: 31606,
          scrollPending: 31606,
          positions: [scenario.position],
          readerAnchorTouchOwed: scenario.touchOwed,
          readerAnchorCommittedTotalSize: scenario.committedTotalSize,
          readerAnchorAwaitingCommit: undefined,
          readerAnchorFence: undefined,
          readerAnchorHold: undefined,
          readerAnchorFailedAttempt: undefined,
          readerAnchorReported: undefined,
        });
        const passOwner: { pendingHold?: { hold: unknown; reach: number } } =
          {};
        Reflect.apply(holdFn, undefined, [{ state }, anchor, false, passOwner]);
        expect(scroller.scrollTop + signals.scrollAdjustPending).toBe(
          scenario.expectView,
        );
        expect(passOwner.pendingHold).toEqual(
          scenario.expectPendingHold
            ? { hold: state.readerAnchorHold, reach: scenario.expectReach }
            : undefined,
        );
        expect(state.readerAnchorAwaitingCommit).toBe(
          scenario.expectAwaitingCommit,
        );
        if (scenario.expectReport !== undefined) {
          expect(reports.at(-1)).toMatchObject(scenario.expectReport);
        } else {
          expect(reports).toHaveLength(0);
        }
      }
    });

    it(`${file} lays out the unreported viewport before scanning visible rows`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const start = source.indexOf("const liveLayoutOffset =");
      const end = source.indexOf("const positionPass = ", start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      expect(
        runInNewContext(`${source.slice(start, end)} positionPassBottom;`, {
          checkMVCP: () => {},
          dataChanged: false,
          peek$: () => true,
          ctx: {},
          scrollBottomBuffered: 1100,
          nativeScrollState: 500,
          state: {
            props: {},
            refScroller: {
              current: { getCurrentScrollOffset: () => 4080 },
            },
          },
        }),
      ).toBe(4680);
    });

    it(`${file} extends stale positions through the final range after live or MVCP compensation`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const layout = source.indexOf("const liveRangeAfterLayout =");
      const start = source.indexOf(
        "const staleFrom = state.positionsStaleFrom;",
        layout,
      );
      const end = source.indexOf(
        "const stickyState = resolveStickyState();",
        layout,
      );
      expect(start).toBeGreaterThan(layout);
      expect(end).toBeGreaterThan(start);
      for (const scenario of [
        {
          liveRangeAfterLayout: 10000 as number | undefined,
          didMVCPAdjustScroll: false,
          scroll: 5000,
        },
        {
          liveRangeAfterLayout: undefined,
          didMVCPAdjustScroll: true,
          scroll: 10000,
        },
      ]) {
        const updateItemPositions = vi.fn();
        const updateScroll2 = vi.fn();
        const ctx = {};
        runInNewContext(source.slice(start, end), {
          ctx,
          state: { positionsStaleFrom: 28, scroll: scenario.scroll },
          positions: Array.from(
            { length: 28 },
            (_, index) => index * 100 + 5000,
          ),
          liveRangeAfterLayout: scenario.liveRangeAfterLayout,
          didMVCPAdjustScroll: scenario.didMVCPAdjustScroll,
          scrollBottomBuffered: 10550,
          scrollAdjustPad: 0,
          scrollLength: 400,
          scrollBufferBottom: 150,
          projectedBufferAdjustment: 0,
          positionPass: { doMVCP: true },
          updateItemPositions,
          getContentSize: () => 20000,
          updateScroll2,
          updateScrollRange: vi.fn(),
          totalSize: 15000,
        });
        expect(updateItemPositions).toHaveBeenCalledExactlyOnceWith(
          ctx,
          false,
          {
            doMVCP: true,
            scrollBottomBuffered: 10550,
            startIndex: 28,
          },
        );
        expect(updateScroll2).toHaveBeenCalledExactlyOnceWith(10000);
      }
    });

    it(`${file} parks unrecycled spare containers, viewability, and sticky lookups past positionsStaleFrom`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const bodies = [
        "syncMountedContainer",
        "areViewabilityAmountTokensEqual",
        "computeViewability",
        "findCurrentStickyIndex",
      ]
        .map((name) => sliceFunction(source, name))
        .join("\n");
      const signals = new Map<string, unknown>();
      const state = {
        columns: [] as number[],
        columnSpans: [] as number[],
        positions: Array.from({ length: 40 }, (_, index) =>
          index < 28 ? 12000 + index * 100 : 12059 + (index - 28) * 100,
        ),
        idCache: Array.from({ length: 40 }, (_, index) => `r${String(index)}`),
        sizes: new Map<string, number>(
          Array.from({ length: 40 }, (_, index) => [`r${String(index)}`, 80]),
        ),
        positionsStaleFrom: 28 as number | undefined,
        scroll: 12085,
        props: {
          data: Array.from({ length: 40 }, (_, index) => ({
            id: `r${String(index)}`,
          })),
          itemsAreEqual: undefined,
          keyExtractor: (item: { id: string }) => item.id,
        },
        pendingDataComparison: undefined,
        previousData: undefined,
      };
      const ctx = {
        state,
        mapViewabilityAmountValues: new Map<number, unknown>(),
        mapViewabilityAmountCallbacks: new Map<number, unknown>(),
      };
      signals.set("containerPosition7", 12759);
      signals.set("containerItemIndex7", 35);
      signals.set("containerItemKey7", "r35");
      signals.set("containerItemData7", state.props.data[35]);
      signals.set("containerPosition3", 9000);
      signals.set("containerItemIndex3", 27);
      signals.set("containerItemKey3", "r27");
      signals.set("containerItemData3", state.props.data[27]);

      const harness: unknown = runInNewContext(
        `(function () {
          ${moduleVar(source, "POSITION_OUT_OF_VIEW")}
          const peek$ = (_ctx, key) => signals.get(key);
          const set$ = (_ctx, key, value) => { signals.set(key, value); };
          const getId = (_state, index) => _state.idCache[index];
          const getItemSize = () => 80;
          const toPhysicalHorizontalItemPosition = (_state, logical) => logical;
          ${bodies}
          return { syncMountedContainer, computeViewability, findCurrentStickyIndex, outOfView: POSITION_OUT_OF_VIEW };
        })()`,
        { signals },
      );
      if (!isRecord(harness)) throw new Error("missing staleFrom harness");
      const {
        syncMountedContainer,
        computeViewability,
        findCurrentStickyIndex,
        outOfView,
      } = harness;
      if (
        typeof syncMountedContainer !== "function" ||
        typeof computeViewability !== "function" ||
        typeof findCurrentStickyIndex !== "function" ||
        typeof outOfView !== "number"
      ) {
        throw new Error("missing staleFrom functions");
      }

      // Row 35 >= positionsStaleFrom (28) holds a stale pre-growth coordinate
      // (12759) inside the compensated [12085, 12785] viewport: it must be
      // parked out of view, while row 27 (< 28) stays placed at 14700.
      Reflect.apply(syncMountedContainer, undefined, [
        ctx,
        7,
        35,
        { scrollAdjustPending: 0, updateLayout: true },
      ]);
      Reflect.apply(syncMountedContainer, undefined, [
        ctx,
        3,
        27,
        { scrollAdjustPending: 0, updateLayout: true },
      ]);
      expect(signals.get("containerPosition7")).toBe(outOfView);
      expect(signals.get("containerPosition3")).toBe(14700);

      const viewToken: unknown = Reflect.apply(computeViewability, undefined, [
        state,
        ctx,
        { itemVisiblePercentThreshold: 1 },
        7,
        "r35",
        700,
        state.props.data[35],
        35,
      ]);
      expect(viewToken).toMatchObject({ isViewable: false, sizeVisible: -1 });
      expect(
        Reflect.apply(findCurrentStickyIndex, undefined, [
          [10, 35],
          14000,
          state,
        ]),
      ).toBe(0);

      // Once a later layout extends past row 35, the container returns to its
      // current coordinate.
      state.positions[35] = 15500;
      state.positionsStaleFrom = undefined;
      Reflect.apply(syncMountedContainer, undefined, [
        ctx,
        7,
        35,
        { scrollAdjustPending: 0, updateLayout: true },
      ]);
      expect(signals.get("containerPosition7")).toBe(15500);
    });

    it(`${file} does not repeat a sticky selection published during layout`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const start = source.indexOf("const resolveStickyState =");
      const end = source.indexOf("let scrollBufferTop =", start);
      expect(start).toBeGreaterThanOrEqual(0);
      expect(end).toBeGreaterThan(start);
      const selection = vi.fn();
      runInNewContext(
        `let activeIndex = 0; const peek$ = () => activeIndex; ${source.slice(start, end)} activeIndex = 1; resolveStickyState().finishCalculateItemsInView?.();`,
        {
          ctx: {},
          stickyHeaderIndicesArr: [0, 1],
          findCurrentStickyIndex: () => 1,
          scroll: 500,
          state: {},
          data: ["A", "B"],
          onStickyHeaderChange: selection,
          set$: vi.fn(),
        },
      );
      expect(selection).not.toHaveBeenCalled();
    });

    // While an animated scroll runs, the list defers the visible-content
    // adjusts into `pendingAdjust`. A new command replaces the one the list
    // holds, and nothing committed them: the new end target was then computed
    // from positions the screen had not taken, and landed short.
    it(`${file} commits the adjusts a replaced scroll command deferred`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        "const startImperativeScroll = (resolve) => {\n    // Patched: a new command replaces the one the list holds.",
      );
      expect(source).toContain(
        'if (state.scrollingTo !== void 0) {\n      state.scrollAdjustHandler.commitPendingAdjust(void 0);\n    }\n    state.scheduledWork.cancel("imperativeScrollReady");\n    const token = ++imperativeScrollToken;',
      );
    });

    // A finished scroll re-estimates every unmeasured row, which can move the
    // rows above the view by tens of thousands of pixels after a long jump.
    // Anchoring that re-layout keeps the rows the scroll left on screen there,
    // except at the end, where anchoring inflates the content for a frame.
    // `react.*` alone holds the estimates above the view in that pass, and
    // releases them only after the initial scroll to the end. After the reader
    // took the view from the scroll, it neither anchors nor releases them.
    it(`${file} recalculates a settled scroll with MVCP unless it finished at the end${file.startsWith("react.") ? " or the reader took the view from it" : ""}`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        "const finishedAtEnd = contentSize < state.scrollLength || distanceFromEnd <= EDGE_POSITION_EPSILON;",
      );
      expect(source).toContain(
        file.startsWith("react.")
          ? "state.triggerCalculateItemsInView) == null ? void 0 : _b.call(state, { doMVCP: !finishedAtEnd && !readerTookView, forceFullItemPositions: true, refreshEstimatesAtEnd: finishedAtEnd && !!initialScrollToEnd && liveAtEnd && !readerTookView });"
          : "state.triggerCalculateItemsInView) == null ? void 0 : _b.call(state, { doMVCP: !finishedAtEnd, forceFullItemPositions: true });",
      );
    });

    // A placeholder row and the hydrated row that replaces it share a key and
    // differ in item type. The list averaged the hydrated measurement against
    // the placeholder's, in a type that never counted the key: measuring `k`
    // as a 700px placeholder and then as a 100px row, with one 100px row in
    // the type, left an average of -500, and every evict-and-rehydrate cycle
    // took another turn's height off. Unmeasured rows of that type were then
    // placed at negative sizes, over the rows on screen.
    it(`${file} counts a key's size once, under the item type it was measured as`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const updateOneItemSize = loadUpdateOneItemSize(source);
      const { ctx, data, averageSizes, itemTypeChangedInBatch } =
        twoRowList(undefined);
      const measure = (key: string, height: number) =>
        updateOneItemSize(ctx, key, { height, width: 0 }, undefined);

      measure("a", 100);
      expect(averageSizes.assistant).toMatchObject({ avg: 100, num: 1 });
      expect([...itemTypeChangedInBatch]).toEqual([]);

      // A key's first measurement is no change of type, whatever type it has.
      data[1].type = "placeholder:assistant";
      measure("k", 700);
      expect([...itemTypeChangedInBatch]).toEqual([]);

      for (let cycle = 0; cycle < 3; cycle += 1) {
        itemTypeChangedInBatch.clear();
        data[1].type = "assistant";
        measure("k", 100);
        expect([...itemTypeChangedInBatch]).toEqual(["k"]);
        expect(averageSizes.assistant).toMatchObject({ avg: 100, num: 2 });
        expect(averageSizes["placeholder:assistant"]?.num ?? 0).toBe(0);

        itemTypeChangedInBatch.clear();
        data[1].type = "placeholder:assistant";
        measure("k", 700);
        expect([...itemTypeChangedInBatch]).toEqual(["k"]);
      }
    });

    for (const { name, loadedHeights, replaced } of [
      {
        name: "keeps a reader-anchor key through a same-height type change that later grows",
        loadedHeights: [100, 120],
        replaced: [],
      },
      {
        name: "drops a reader-anchor key whose type changed with its size",
        loadedHeights: [80],
        replaced: ["k"],
      },
    ]) {
      it(`${file} ${name}, in one size batch`, () => {
        const measure = loadMeasureForReaderAnchor(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const { ctx, data } = twoRowList(undefined);
        Object.assign(ctx.state, {
          readerAnchorCommitted: { generation: 1, candidates: [{ key: "k" }] },
          readerAnchorFence: undefined,
          readerAnchorReplaced: undefined,
          edgeAnchor: undefined,
          userScrollAnchorReset: undefined,
          remeasuredKeys: undefined,
          minIndexSizeChanged: undefined,
          didContainersLayout: true,
          startBuffered: 0,
          endBuffered: 1,
        });
        data[1].type = "placeholder:assistant";
        measure(ctx, "k", 100);
        data[1].type = "assistant";
        for (const height of loadedHeights) measure(ctx, "k", height);

        const record: unknown = Reflect.get(ctx.state, "readerAnchorReplaced");
        const keys: unknown = isRecord(record) ? record.keys : undefined;
        // The record's set is from the build's own realm, so no `instanceof`.
        expect(
          typeof keys === "object" && keys !== null && Symbol.iterator in keys
            ? Array.from(keys as Iterable<string>)
            : [],
        ).toEqual(replaced);
      });
    }

    // The type a measurement was taken under is known whether or not the
    // average takes it: a row with a fixed size for its type is never
    // averaged, and a row measured at no height is not either.
    it(`${file} sees a type change of a row whose size is fixed for its type`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const updateOneItemSize = loadUpdateOneItemSize(source);
      const { ctx, data, itemTypeChangedInBatch } = twoRowList(
        (_item, _index, type) => (type === "assistant" ? 100 : undefined),
      );
      const measure = (key: string, height: number) =>
        updateOneItemSize(ctx, key, { height, width: 0 }, undefined);

      data[1].type = "placeholder:assistant";
      measure("k", 200);
      expect([...itemTypeChangedInBatch]).toEqual([]);

      data[1].type = "assistant";
      measure("k", 100);

      expect([...itemTypeChangedInBatch]).toEqual(["k"]);
    });

    it(`${file} sees a type change of a row measured at no height, and does not average it`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const updateOneItemSize = loadUpdateOneItemSize(source);
      const { ctx, data, averageSizes, itemTypeChangedInBatch } =
        twoRowList(undefined);
      const measure = (key: string, height: number) =>
        updateOneItemSize(ctx, key, { height, width: 300 }, undefined);

      measure("a", 100);
      data[1].type = "placeholder:assistant";
      measure("k", 200);
      expect([...itemTypeChangedInBatch]).toEqual([]);

      data[1].type = "assistant";
      measure("k", 0);

      expect([...itemTypeChangedInBatch]).toEqual(["k"]);
      expect(averageSizes.assistant).toMatchObject({ avg: 100, num: 1 });
    });

    // A commit that brings new data runs the containers' layout effects before
    // the list's data pass, while the key and index caches still describe the
    // old rows.
    it(`${file} holds the sizes measured while new data waits for its pass`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { update, applied, flushed } = loadUpdateItemSizesBatch(source);
      const state = {
        didDataChange: true,
        indexByKey: new Map([
          ["a", 0],
          ["b", 1],
        ]),
        props: { data: ["a", "b"] },
        measurementsAwaitingData: undefined,
      };
      const first = { itemKey: "a", size: { height: 100, width: 300 } };
      const second = { itemKey: "b", size: { height: 200, width: 300 } };

      update({ state }, [first]);
      update({ state }, [second]);

      expect(applied).toEqual([]);
      expect(flushed).toEqual([]);
      expect(state.measurementsAwaitingData).toEqual([first, second]);
    });

    it(`${file} applies the sizes measured with no data pass waiting`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { update, applied, flushed } = loadUpdateItemSizesBatch(source);
      const ctx = {
        state: {
          didDataChange: false,
          indexByKey: new Map([["a", 0]]),
          props: { data: ["a"] },
          measurementsAwaitingData: undefined,
        },
      };

      update(ctx, [{ itemKey: "a", size: { height: 100, width: 300 } }]);

      expect(applied).toEqual([
        {
          itemKey: "a",
          didDataChange: false,
          applyingMeasurementsAwaitingData: undefined,
        },
      ]);
      expect(flushed).toEqual([ctx]);
      expect(ctx.state.measurementsAwaitingData).toBeUndefined();
    });

    it(`${file} applies the held sizes once the data pass has run`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { update, applied } = loadUpdateItemSizesBatch(source);
      const runDataChangeEffect = loadDataChangeEffect(source);
      const state = {
        didDataChange: true,
        didColumnsChange: false,
        isFirst: false,
        indexByKey: new Map([["a", 0]]),
        props: { data: ["a"] },
        measurementsAwaitingData: undefined,
        applyingMeasurementsAwaitingData: undefined,
      };
      const ctx = { state };
      const appliedBeforeDataPass: number[] = [];

      update(ctx, [{ itemKey: "a", size: { height: 100, width: 300 } }]);
      runDataChangeEffect({
        state,
        ctx,
        doInitialAllocateContainers: () => false,
        checkResetContainers: () => appliedBeforeDataPass.push(applied.length),
        updateItemSizesBatch: update,
      });

      expect(appliedBeforeDataPass).toEqual([0]);
      expect(applied).toEqual([
        {
          itemKey: "a",
          didDataChange: false,
          applyingMeasurementsAwaitingData: true,
        },
      ]);
      expect(state.measurementsAwaitingData).toBeUndefined();
      expect(state.applyingMeasurementsAwaitingData).toBeUndefined();
    });

    it.each([
      { name: "at the end", override: {}, offset: 5703, immediate: true },
      {
        name: "above the end before the scroll report",
        override: {},
        offset: 5670,
        immediate: false,
      },
      {
        name: "with a finger down",
        override: { touchScroll: { touching: true } },
        offset: 5703,
        immediate: false,
      },
      {
        name: "during momentum",
        override: { touchScroll: { momentum: true } },
        offset: 5703,
        immediate: false,
      },
      {
        name: "at the end with a shrink held under a finger",
        override: { touchScroll: { touching: true }, totalSize: 6111 },
        pending: -360,
        offset: 5703,
        immediate: true,
      },
      {
        name: "at the end with a shrink held through momentum",
        override: { touchScroll: { momentum: true }, totalSize: 6111 },
        pending: -360,
        offset: 5703,
        immediate: true,
      },
      {
        name: "during a pan away from the end with a held shrink",
        override: { touchScroll: { touching: true }, totalSize: 6111 },
        pending: -360,
        offset: 5600,
        immediate: false,
      },
      {
        name: "when the held shrink already covers the measurement",
        override: { touchScroll: { touching: true }, totalSize: 6143 },
        pending: -360,
        offset: 5703,
        immediate: false,
      },
      {
        name: "with a reader anchor awaiting its row",
        override: { readerAnchorCommitted: {} },
        offset: 5703,
        immediate: false,
      },
      {
        name: "during a scroll command to another row",
        override: { scrollingTo: { index: 3, viewPosition: 1 } },
        offset: 5703,
        immediate: false,
      },
      {
        name: "during an animated scroll to the end",
        override: {
          scrollingTo: { animated: true, index: 68, viewPosition: 1 },
        },
        offset: 5703,
        immediate: false,
      },
      {
        name: "with a scroll to the end placed there",
        override: { scrollingTo: { index: 68, viewPosition: 1 } },
        offset: 5703,
        immediate: true,
      },
      {
        name: "with a scroll to the end still waiting for the layout",
        override: { pendingScrollToEnd: {} },
        offset: 5703,
        immediate: true,
      },
      {
        name: "during a deferred size pass",
        override: { mvcpDeferredSizePassRunning: true },
        offset: 5703,
        immediate: false,
      },
      {
        name: "without a clamp",
        override: { totalSize: 6503 },
        offset: 5703,
        immediate: false,
      },
    ])(`${file} schedules a locked measurement $name`, (scenario) => {
      const { override, offset, immediate } = scenario;
      const pending = "pending" in scenario ? scenario.pending : 0;
      const source = readFileSync(join(packageDir, file), "utf8");
      const frame = vi.fn();
      const layout = vi.fn();
      const lock = { id: "question" };
      const ctx = {
        state: {
          props: { data: { length: 69 } },
          scroll: 5703,
          scrollLength: 800,
          totalSize: 6471,
          mvcpAnchorLock: lock,
          scheduledWork: { has: () => false, frame },
          ...override,
        },
      };
      const run: unknown = runInNewContext(
        `${sliceFunction(source, "commandYieldsToEndClamp")}
        ${sliceFunction(source, "runOrScheduleMVCPRecalculate")}
        runOrScheduleMVCPRecalculate`,
        {
          EDGE_POSITION_EPSILON: 1,
          getReaderAnchor: () => undefined,
          peek$: (_ctx: unknown, key: string) =>
            key === "scrollAdjustPending" ? pending : key === "isAtEnd",
          hasActiveInitialScroll: () => false,
          getContentSize: () => ctx.state.totalSize,
          getReaderAnchorScroller: () => ({
            clientHeight: 800,
            scrollHeight: 6503,
            scrollTop: offset,
          }),
          calculateItemsInView: layout,
          getDeferredSizePassBaseline: () => 0,
          drawRowsUntilDeferredPass: () => undefined,
        },
      );
      if (typeof run !== "function") throw new Error("no recalculation");
      Reflect.apply(run, undefined, [ctx]);
      expect(ctx.state.mvcpAnchorLock).toBe(immediate ? undefined : lock);
      expect(layout.mock.calls).toEqual(
        immediate ? [[ctx, { doMVCP: true }]] : [],
      );
      expect(frame).toHaveBeenCalledTimes(immediate ? 0 : 1);
    });

    // Rows of 100 px each, drawn where the list last placed them, a view of
    // 300 px at 1000 and one row whose measured size no pass has laid out yet.
    // `drawn` is every row drawn elsewhere, by index.
    it.each([
      {
        name: "a row in view grew",
        sizes: [[11, 160]],
        drawn: { 12: 1260, 13: 1360, 14: 1460 },
      },
      {
        name: "a row in view shrank",
        sizes: [[11, 40]],
        drawn: { 12: 1140, 13: 1240, 14: 1340 },
      },
      {
        name: "a row above the view grew",
        sizes: [[9, 160]],
        drawn: { 7: 640, 8: 740, 9: 840 },
      },
      {
        name: "rows on both sides of the view's top changed",
        sizes: [
          [8, 70],
          [10, 130],
        ],
        drawn: { 7: 730, 8: 830, 11: 1130, 12: 1230, 13: 1330, 14: 1430 },
      },
      { name: "a row settled within a pixel", sizes: [[11, 100.5]], drawn: {} },
      {
        name: "a row grew below a header the view's top is in",
        sizes: [[1, 160]],
        scroll: -16,
        rows: [0, 1, 2, 3],
        drawn: { 2: 260, 3: 360 },
      },
      {
        // Row 0 grew to 1500 px and the pass for that stopped after row 6, so
        // rows from 7 on still have places above rows 1 to 6.
        name: "a row in view grew before rows whose positions are older",
        sizes: [
          [0, 1500],
          [2, 160],
        ],
        scroll: 1550,
        rows: [1, 2, 3, 4],
        staleFrom: 7,
        drawn: { 3: 1760, 4: 1860 },
      },
      {
        name: "a row in view grew above a row with no container",
        sizes: [[11, 160]],
        unmounted: 13,
        drawn: { 12: 1260, 14: 1460 },
      },
      {
        name: "a row in view grew above a pinned row",
        sizes: [[11, 160]],
        pinned: 13,
        drawn: { 12: 1260, 14: 1460 },
      },
      {
        name: "a row in view grew above a row parked out of view",
        sizes: [[11, 160]],
        parked: 13,
        drawn: { 12: 1260, 14: 1460 },
      },
      {
        name: "a row in view grew above a row not measured yet",
        sizes: [[11, 160]],
        estimated: 13,
        drawn: { 12: 1260, 13: 1360, 14: 1440 },
      },
      {
        name: "a row in view grew above a row with no size",
        sizes: [[11, 160]],
        unsized: 13,
        drawn: { 12: 1260, 13: 1360 },
      },
      { name: "a grid", sizes: [[11, 160]], columns: 2, drawn: {} },
      {
        name: "a horizontal list",
        sizes: [[11, 160]],
        horizontal: true,
        drawn: {},
      },
      {
        name: "no size pass waits",
        sizes: [[11, 160]],
        settled: true,
        drawn: {},
      },
    ])(
      `${file} draws the mounted rows end to end while a size pass waits: $name`,
      (scenario) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const parkedAt = -1e7;
        const keys = Array.from({ length: 20 }, (_, i) => `row-${String(i)}`);
        const staleFrom =
          "staleFrom" in scenario ? scenario.staleFrom : undefined;
        const positions = keys.map((_, i) =>
          staleFrom !== undefined && i > 0 && i < staleFrom
            ? 1400 + i * 100
            : i * 100,
        );
        const rows = ("rows" in scenario ? scenario.rows : undefined) ?? [
          7, 8, 9, 10, 11, 12, 13, 14,
        ];
        const mounted = rows.filter(
          (index) => !("unmounted" in scenario) || index !== scenario.unmounted,
        );
        const signals = new Map<string, unknown>(
          mounted.map((index) => [
            `containerPosition${String(index)}`,
            "parked" in scenario && index === scenario.parked
              ? parkedAt
              : positions[index],
          ]),
        );
        signals.set("numColumns", "columns" in scenario ? scenario.columns : 1);
        const sizes = new Map(keys.map((key) => [key, 100]));
        for (const [index, size] of scenario.sizes) {
          sizes.set(`row-${String(index)}`, size);
        }
        const estimates = new Map<string, number>();
        if ("estimated" in scenario) {
          sizes.delete(`row-${String(scenario.estimated)}`);
          estimates.set(`row-${String(scenario.estimated)}`, 80);
        }
        if ("unsized" in scenario) {
          sizes.delete(`row-${String(scenario.unsized)}`);
        }
        const drawn: Record<string, unknown> = {};
        const layout = vi.fn();
        const ctx = {
          state: {
            props: {
              data: keys,
              keyExtractor: (key: string) => key,
              horizontal: "horizontal" in scenario,
            },
            idCache: keys,
            positions: [...positions],
            positionsStaleFrom: staleFrom,
            sizesKnown: sizes,
            sizes: estimates,
            startBuffered: mounted[0],
            endBuffered: mounted.at(-1),
            containerItemKeys: new Map(
              mounted.map((index) => [`row-${String(index)}`, index]),
            ),
            stickyContainerPool: new Set(
              "pinned" in scenario ? [scenario.pinned] : [],
            ),
            scroll: "scroll" in scenario ? scenario.scroll : 1000,
            scrollLength: 300,
            // A pass put off by an earlier batch still waits: this one's rows
            // are drawn too.
            mvcpAnchorLock:
              "settled" in scenario ? undefined : { id: "row-10" },
            scheduledWork: {
              has: () => !("settled" in scenario),
              frame: vi.fn(),
              cancel: vi.fn(),
            },
          },
        };
        const run: unknown = runInNewContext(
          `${sliceFunction(source, "getId")}
          ${sliceFunction(source, "findPositionIndexAtOrBeforeOffset")}
          ${sliceFunction(source, "drawRowsUntilDeferredPass")}
          ${sliceFunction(source, "runOrScheduleMVCPRecalculate")}
          runOrScheduleMVCPRecalculate`,
          {
            POSITION_OUT_OF_VIEW: parkedAt,
            getReaderAnchor: () => undefined,
            getStartOffsetAdjustment: () => 0,
            peek$: (_ctx: unknown, signal: string) => signals.get(signal),
            set$: (_ctx: unknown, signal: string, value: unknown) => {
              drawn[signal.replace("containerPosition", "")] = value;
            },
            calculateItemsInView: layout,
          },
        );
        if (typeof run !== "function") throw new Error("no recalculation");
        Reflect.apply(run, undefined, [ctx]);

        expect(drawn).toEqual(scenario.drawn);
        // The waiting pass compensates from the positions it was left with.
        expect(ctx.state.positions).toEqual(positions);
        expect(layout).toHaveBeenCalledTimes("settled" in scenario ? 1 : 0);
      },
    );

    it.each([true, false])(
      `${file} handles a locked size pass with replay flag %s`,
      (replaying) => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const body = sliceFunction(source, "runOrScheduleMVCPRecalculate");
        const calls: unknown[][] = [];
        const frames: string[] = [];
        const factory: unknown = runInNewContext(
          `(function (getReaderAnchor, calculateItemsInView, getDeferredSizePassBaseline) { ${body}\n return runOrScheduleMVCPRecalculate; })`,
          { drawRowsUntilDeferredPass: () => undefined },
        );
        if (typeof factory !== "function") throw new Error("no factory");
        const run: unknown = Reflect.apply(factory, undefined, [
          () => undefined,
          (...args: unknown[]) => calls.push(args),
          () => 0,
        ]);
        if (typeof run !== "function") throw new Error("no recalculation");
        const ctx = {
          state: {
            mvcpAnchorLock: {},
            applyingMeasurementsAwaitingData: replaying,
            userScrollAnchorReset: undefined,
            scheduledWork: {
              has: () => false,
              frame: (_callback: () => void, key: string) => frames.push(key),
            },
          },
        };
        Reflect.apply(run, undefined, [ctx]);
        expect(calls).toEqual(replaying ? [[ctx, { doMVCP: true }]] : []);
        expect(frames).toEqual(replaying ? [] : ["mvcpRecalculate"]);
        const deferredReplaced = new Set(["reader"]);
        const withoutLock = {
          state: {
            ...ctx.state,
            mvcpAnchorLock: undefined,
            mvcpDeferredReplaced: deferredReplaced,
            scheduledWork: { ...ctx.state.scheduledWork, cancel: vi.fn() },
          },
        };
        calls.length = 0;
        Reflect.apply(run, undefined, [withoutLock]);
        expect(calls).toEqual([
          [withoutLock, { doMVCP: true, deferredReplaced }],
        ]);
        expect(withoutLock.state.mvcpDeferredReplaced).toBeUndefined();
      },
    );

    // A size batch that changes a type but recalculates nothing still leaves
    // its keys for a pass already waiting for its frame: they are rows that
    // loaded, and the pass must not hold them. Without a frame waiting the
    // keys have nothing to be told to.
    it(`${file} keeps the keys of a batch that recalculates nothing for a pending frame`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { flush, calls } = loadFlushItemSizeUpdates(source);
      const stateFor = (pending: boolean): BatchState => ({
        itemTypeChangedInBatch: new Set(["k"]),
        itemFirstMeasuredInBatch: new Set<string>(),
        mvcpDeferredFirstMeasured: undefined,
        scheduledWork: {
          has: (key: string) => key === "mvcpRecalculate" && pending,
        },
        mvcpDeferredReplaced: undefined,
        userScrollAnchorReset: undefined,
      });

      const waiting = stateFor(true);
      flush({ state: waiting }, { needsRecalculate: false });
      expect(waiting.mvcpDeferredReplaced?.has("k")).toBe(true);
      expect(waiting.itemTypeChangedInBatch.size).toBe(0);

      const idle = stateFor(false);
      flush({ state: idle }, { needsRecalculate: false });
      expect(idle.mvcpDeferredReplaced).toBeUndefined();
      expect(idle.itemTypeChangedInBatch.size).toBe(0);
      expect(calls.recalculated).toEqual([]);
    });

    it(`${file} keeps the rows a batch measured first for a pending frame only`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { flush } = loadFlushItemSizeUpdates(source);
      const stateFor = (pending: boolean): BatchState => ({
        itemTypeChangedInBatch: new Set<string>(),
        itemFirstMeasuredInBatch: new Set(["k"]),
        mvcpDeferredFirstMeasured: undefined,
        scheduledWork: {
          has: (key: string) => key === "mvcpRecalculate" && pending,
        },
        mvcpDeferredReplaced: undefined,
        userScrollAnchorReset: undefined,
      });

      const waiting = stateFor(true);
      flush({ state: waiting }, { needsRecalculate: false });
      expect(waiting.mvcpDeferredFirstMeasured?.has("k")).toBe(true);
      expect(waiting.itemFirstMeasuredInBatch.size).toBe(0);

      const idle = stateFor(false);
      flush({ state: idle }, { needsRecalculate: false });
      expect(idle.mvcpDeferredFirstMeasured).toBeUndefined();
      expect(idle.itemFirstMeasuredInBatch.size).toBe(0);
    });

    it(`${file} marks the first row an early layout leaves unreached`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const update = loadUpdateItemPositions(source);
      const { ctx, state } = layoutList(undefined);
      state.positions.length = 0;

      // Moving, 1500 is the bottom of what is laid: the pass reaches the row
      // past it, then eleven more, and stops.
      update(ctx, { scrollVelocity: 1, startIndex: 0 });

      expect(state.positions[27]).toBe(2700);
      expect(state.positions[28]).toBeUndefined();
      expect(state.positionsStaleFrom).toBe(28);
    });

    it(`${file} clears the mark when a pass from before it reaches the last row`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const update = loadUpdateItemPositions(source);
      const { ctx, state } = layoutList(28);

      update(ctx, { scrollVelocity: 0, startIndex: 5 });

      expect(state.positionsStaleFrom).toBeUndefined();
    });

    it(`${file} keeps the mark when a pass starts past it`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const update = loadUpdateItemPositions(source);
      const { ctx, state } = layoutList(28);

      update(ctx, { scrollVelocity: 0, startIndex: 30 });

      expect(state.positionsStaleFrom).toBe(28);
    });

    it(`${file} moves the mark to where a later pass from before it stops`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const update = loadUpdateItemPositions(source);
      const { ctx, state } = layoutList(10);

      // A pass that starts at or before the mark makes every row it reaches
      // current, so the mark is where that pass stops, even past the old one.
      update(ctx, { scrollVelocity: 1, startIndex: 0 });

      expect(state.positionsStaleFrom).toBe(28);
    });

    it(`${file} records how many kept rows were current at capture`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { baseline } = loadLockFunctions(source, undefined);
      const { ctx, state } = lockList();
      state.positionsStaleFrom = 55;
      state.scroll = 5300;

      const captured = baseline(ctx);

      expect(captured.map(([key]) => key)).toEqual(
        Array.from({ length: 14 }, (_, index) => `r${49 + index}`),
      );
      expect(state.mvcpDeferredBaselineCurrentCount).toBe(6);
    });

    it(`${file} stops the scan at the captured current count`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { release } = loadLockFunctions(source, undefined);
      const { ctx, state } = lockList();
      state.mvcpDeferredReplaced = new Set(["r10", "r11"]);
      state.mvcpDeferredBaseline = new Map([
        ["r10", 1000],
        ["r11", 1100],
        ["r12", 1200],
        ["r13", 1300],
      ]);
      state.mvcpDeferredBaselineNearCount = 4;
      state.mvcpDeferredBaselineCurrentCount = 2;
      state.positionsStaleFrom = undefined;

      expect(release(ctx, 1000, 50)).toEqual({ id: "r10", position: 1000 });
    });

    it(`${file} holds the kept top when no captured rows were current`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { release } = loadLockFunctions(source, undefined);
      const { ctx, state } = lockList();
      state.mvcpDeferredReplaced = new Set(["r10"]);
      state.mvcpDeferredBaseline = new Map([
        ["r10", 980],
        ["r11", 1100],
        ["r12", 1200],
      ]);
      state.mvcpDeferredBaselineNearCount = 3;
      state.mvcpDeferredBaselineCurrentCount = 0;

      expect(release(ctx, 1000, 50)).toEqual({ id: "r10", position: 980 });
    });

    it(`${file} does not hold a last kept row that the data does not end with`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const onPass = vi.fn();
      const { release } = loadLockFunctions(source, onPass);
      const { ctx, state } = lockList();
      // r10-r13 loaded and moved r14 down by 20 since capture. The reader
      // has not seen that new position painted. r14 is the last kept row;
      // without the next top its captured height cannot be judged, so the
      // scan cannot hold it in place of the rows that loaded.
      state.mvcpDeferredReplaced = new Set(["r10", "r11", "r12", "r13"]);
      state.mvcpDeferredBaseline = new Map([
        ["r10", 1000],
        ["r11", 1100],
        ["r12", 1200],
        ["r13", 1300],
        ["r14", 1380],
      ]);
      state.mvcpDeferredBaselineNearCount = 5;
      state.mvcpDeferredBaselineCurrentCount = 5;

      const deferredReplaced = state.mvcpDeferredReplaced;
      const held = release(ctx, 1000, 50);
      expect(onPass).toHaveBeenCalledWith({
        doMVCP: true,
        deferredReplaced,
        handoffEdgeMeasured: false,
      });

      // The row under the view's top is held where it stands, so the hold
      // writes nothing.
      expect(held).toEqual({ id: "r10", position: 1000 });
    });

    it(`${file} can hold the measured last row of the data`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { release } = loadLockFunctions(source, undefined);
      const { ctx, state } = lockList();
      state.mvcpDeferredReplaced = new Set(["r98"]);
      state.mvcpDeferredBaseline = new Map([
        ["r98", 9800],
        ["r99", 9900],
      ]);
      state.mvcpDeferredBaselineNearCount = 2;
      state.mvcpDeferredBaselineCurrentCount = 2;
      state.mvcpDeferredBaselineLastItem = { id: "r99", top: 9900, end: 10000 };

      expect(release(ctx, 9800, 50)).toEqual({ id: "r99", position: 9900 });
    });

    for (const extent of [0, 100]) {
      it(`${file} uses the captured final row extent ${extent} after it grows`, () => {
        const source = readFileSync(join(packageDir, file), "utf8");
        const { baseline, release } = loadLockFunctions(source, undefined);
        const { ctx, state } = lockList();
        state.scroll = 9800;
        state.sizesKnown.set("r99", extent);
        state.positionsLastItem = { id: "r99", top: 9900, end: 9900 + extent };
        state.mvcpDeferredBaseline = new Map(baseline(ctx));
        expect(state.mvcpDeferredBaselineLastItem).toEqual({
          id: "r99",
          top: 9900,
          end: 9900 + extent,
        });
        state.mvcpDeferredReplaced = new Set(["r98"]);

        // The same row grows while the frame waits; the captured extent says
        // whether it occupied space when the view was painted.
        state.sizesKnown.set("r99", 200);
        state.positionsLastItem = { id: "r99", top: 9900, end: 10100 };

        expect(release(ctx, 9800, 50)).toEqual(
          extent === 0
            ? { id: "r98", position: 9800 }
            : { id: "r99", position: 9900 },
        );
      });
    }

    it(`${file} does not hold a row that was first measured while the frame waited`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { release } = loadLockFunctions(source, undefined);
      const { ctx, state } = lockList();
      // r10 loaded, and r11 came in with it: it was laid out at an estimate
      // and measured for the first time while the frame waited, so its kept
      // top of 1100 was never where the reader saw it. r12 was measured
      // before and did not load.
      state.mvcpDeferredReplaced = new Set(["r10"]);
      state.mvcpDeferredFirstMeasured = new Set(["r11"]);
      state.mvcpDeferredBaseline = new Map([
        ["r10", 1000],
        ["r11", 1100],
        ["r12", 1150],
        ["r13", 1250],
      ]);
      state.mvcpDeferredBaselineNearCount = 4;
      state.mvcpDeferredBaselineCurrentCount = 4;

      const held = release(ctx, 1000, 50);

      expect(held).toEqual({ id: "r12", position: 1150 });
    });

    it(`${file} holds the row under the top when that row was first measured, not loaded`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { release } = loadLockFunctions(source, undefined);
      const { ctx, state } = lockList();
      // r10 is new to the list, so its type did not change: the scan does not
      // run, and the row under the top is held as it always was.
      state.mvcpDeferredFirstMeasured = new Set(["r10"]);
      state.mvcpDeferredBaseline = new Map([
        ["r10", 1000],
        ["r11", 1100],
        ["r12", 1200],
      ]);
      state.mvcpDeferredBaselineNearCount = 3;
      state.mvcpDeferredBaselineCurrentCount = 3;

      const held = release(ctx, 1000, 50);

      expect(held).toEqual({ id: "r10", position: 1000 });
    });

    it(`${file} does not hold the last row of the data when it was first measured while the frame waited`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const { baseline, release } = loadLockFunctions(source, undefined);
      const { ctx, state } = lockList();
      state.scroll = 9800;
      state.sizesKnown.delete("r99");
      // The estimated final row had positive extent inside the captured view.
      state.positionsLastItem = { id: "r99", top: 9900, end: 10000 };
      state.mvcpDeferredBaseline = new Map(baseline(ctx));

      state.sizesKnown.set("r99", 100);
      state.mvcpDeferredReplaced = new Set(["r98"]);
      state.mvcpDeferredFirstMeasured = new Set(["r99"]);

      const held = release(ctx, 9800, 50);

      // No row after the loaded one qualifies: the row under the top is held.
      expect(held).toEqual({ id: "r98", position: 9800 });
    });

    // A row measured above the view during a touch fling asks for an adjust.
    // Written to the scroller, it ended the fling (iOS WebKit through 26 stops
    // momentum on any offset write) and painted a step: on the phone every
    // flick through older messages died within a second. While a touch scroll
    // owns the scroller the adjust waits in the pending term instead, which
    // the build already lays out without moving anything on screen; the end
    // of the touch scroll commits it as one write. The caller
    // (`requestAdjust`) has already stepped `state.scroll` by the adjust when
    // the handler runs, and the handler gives that step back, since the
    // pending term now carries it.
    it(`${file} holds a touch fling's adjust in the pending term and commits it at rest`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const handlers = loadScrollAdjustHandler(source, 5000);
      const fixture = adjustFixture(500);
      fixture.ctx.state.touchScroll = { touching: false, momentum: true };
      const handler = handlers.make(fixture);

      fixture.ctx.state.scroll = 800;
      handler.requestAdjust(300);
      expect(fixture.ctx.values.get("scrollAdjustPending")).toBe(300);
      expect(fixture.ctx.values.has("scrollAdjust")).toBe(false);
      expect(fixture.ctx.state.scroll).toBe(500);

      fixture.ctx.state.touchScroll = { touching: true, momentum: false };
      fixture.ctx.state.scroll = 450;
      handler.requestAdjust(-50);
      expect(fixture.ctx.values.get("scrollAdjustPending")).toBe(250);
      expect(fixture.ctx.values.has("scrollAdjust")).toBe(false);
      expect(fixture.ctx.state.scroll).toBe(500);

      // At rest: one write of the whole, the pending term cleared, and the
      // containers re-laid in the same step.
      fixture.ctx.state.touchScroll = { touching: false, momentum: false };
      handler.commitPendingAdjust();
      expect(fixture.ctx.values.get("scrollAdjust")).toBe(250);
      expect(fixture.ctx.state.scroll).toBe(750);
      expect(fixture.ctx.values.get("scrollAdjustPending")).toBe(0);
      expect(fixture.recalculations.count).toBe(1);
    });

    // Without a touch scroll (a wheel, a trackpad, a keyboard) the adjust is
    // written as before: the pending term is for a scroller that cannot be
    // written, and a desktop fling takes a write without stopping.
    it(`${file} writes an adjust at once when no touch scroll owns the scroller`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const fixture = adjustFixture(500);
      const handler = loadScrollAdjustHandler(source, 5000).make(fixture);

      fixture.ctx.state.scroll = 800;
      handler.requestAdjust(300);
      expect(fixture.ctx.values.get("scrollAdjust")).toBe(300);
      expect(fixture.ctx.values.get("scrollAdjustPending")).toBe(0);
      expect(fixture.ctx.state.scroll).toBe(800);
    });

    // Near an edge the commit would be clamped: the pending term would hold a
    // gap on screen that the clamped commit then closes with a visible step,
    // where a write now moves the view by the adjust alone. The content is
    // 5000 tall and the view 700, so the far end is 4300: an adjust that
    // would carry the offset past it is written now, during the fling.
    it(`${file} writes a touch fling's adjust at once when its commit would be clamped`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const fixture = adjustFixture(4200);
      fixture.ctx.state.touchScroll = { touching: false, momentum: true };
      const handler = loadScrollAdjustHandler(source, 5000).make(fixture);

      fixture.ctx.state.scroll = 4500;
      handler.requestAdjust(300);
      expect(fixture.ctx.values.get("scrollAdjust")).toBe(300);
      expect(fixture.ctx.values.get("scrollAdjustPending")).toBe(0);
      expect(fixture.ctx.state.scroll).toBe(4500);
    });

    // A hold's move can end in height the list has published and React has yet
    // to commit. Under a finger it waits in the layout like any other adjust,
    // whole: cut off at the old end, the commit could replace the row the rest
    // was meant for. The scroller reaches 4300 now, and 8300 with the 4000
    // still to commit.
    it(`${file} keeps a reader hold's move into uncommitted height under the finger, and lands it whole at the lift`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const run = (add: number) => {
        const fixture = adjustFixture(4200);
        const node = { scrollTop: 4200, scrollHeight: 5000, clientHeight: 700 };
        const { state, values } = fixture.ctx;
        state.touchScroll = { touching: true, momentum: false };
        Object.assign(state.refScroller.current, {
          getScrollableNode: () => node,
        });
        Object.assign(state, {
          readerAnchorWrite: true,
          readerAnchorCommittedTotalSize: 5000,
        });
        values.set("totalSize", 9000);
        const handler = loadScrollAdjustHandler(source, 9000).make(fixture);
        handler.requestAdjust(add);
        return { handler, state, values };
      };

      const { handler, state, values } = run(3000);
      expect(values.get("scrollAdjustPending")).toBe(3000);
      expect(values.has("scrollAdjust")).toBe(false);

      // The finger lifts before React has committed the height.
      Object.assign(state, {
        readerAnchorWrite: undefined,
        readerAnchorPendingLive: true,
        scroll: 4200,
        touchScroll: { touching: false, momentum: false },
      });
      handler.commitPendingAdjust();
      expect(values.get("scrollAdjust")).toBe(3000);

      // Past the published height it could not land, so it is written at once.
      const past = run(4500);
      expect(past.values.get("scrollAdjustPending")).toBe(0);
      expect(past.values.get("scrollAdjust")).toBe(4500);
    });

    // Chrome scrolls an element that holds the focus into view when it is
    // moved with `moveBefore`, and any other move takes the focus from it.
    it.each([
      { data: "4 0 1 2 3", focus: "4" },
      { data: "1 2 3 4 0", focus: "0" },
      { data: "4 3 2 1 0", focus: "1" },
      { data: "4 0 1 2 3", focus: null },
    ])(
      `${file} sorts the rows into $data and leaves the row with the focus ($focus) in place`,
      ({ data, focus }) => {
        const sort = loadSortDOMElements(
          readFileSync(join(packageDir, file), "utf8"),
        );
        const container = document.createElement("div");
        container.innerHTML = [..."01234"]
          .map((row) => `<div><button>${row}</button></div>`)
          .join("");
        document.body.replaceChildren(container);
        const order = data.split(" ");
        const button = Array.from(container.querySelectorAll("button")).find(
          (node) => node.textContent === focus,
        );
        button?.focus();
        const lost = vi.fn();
        container.addEventListener("focusout", lost);

        sort(
          container,
          new Map(
            Array.from(container.children, (row) => [
              row,
              order.indexOf(row.textContent),
            ]),
          ),
        );

        expect(
          Array.from(container.children, (row) => row.textContent),
        ).toEqual(order);
        expect(document.activeElement).toBe(button ?? document.body);
        expect(lost).not.toHaveBeenCalled();
      },
    );

    // The scroller shim is where the touch scroll is known, and its behaviour
    // (touch input, scroll reports, the quiet timer, the commit at rest and
    // the early commit before an edge) runs through the real list in
    // `browser-tests/legend-list-touch-fling-adjust.spec.ts`. What is pinned
    // here is the one piece the browser spec cannot tell apart: that the
    // shim's settle is the handler's commit, not a write of its own.
    it(`${file} settles a touch scroll through the handler's commit`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        "touchScroll.momentum = false;\n    const scrollingTo = state.scrollingTo;\n    if (!(scrollingTo && scrollingTo.animated && !scrollingTo.isInitialScroll)) {\n      state.scrollAdjustHandler.commitPendingAdjust(void 0);\n    }",
      );
    });

    it(`${file} finishes a non-initial doScrollTo at once only for end-aligned last-item targets when the laid-out scroller already stands at its target`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      const factory: unknown = runInNewContext(
        `(function () {
          ${moduleVar(source, "SCROLL_END_TARGET_EPSILON")}
          const getContentSize = () => 5000;
          const toNativeHorizontalOffset = (_state, offset) => offset;
          ${sliceFunction(source, "isEndAlignedLastItemTarget")}
          ${sliceFunction(source, "doScrollTo")}
          return (ctx, params, hooks) => {
            globalThis.listenForScrollEnd = hooks.listenForScrollEnd;
            globalThis.finishScrollTo = hooks.finishScrollTo;
            doScrollTo(ctx, params);
          };
        })`,
        {},
      );
      if (typeof factory !== "function") throw new Error("no factory");
      const runDoScrollTo: unknown = Reflect.apply(factory, undefined, []);
      if (typeof runDoScrollTo !== "function") throw new Error("no doScrollTo");

      const invoke = (options: {
        liveOffset: number;
        targetOffset: number;
        animated: boolean;
        didContainersLayout: boolean;
        isInitialScroll: boolean;
        noScrollingTo: boolean;
        index?: number;
        viewPosition?: number;
      }) => {
        let currentOffset = options.liveOffset;
        const writes: Array<{ animated: boolean; x: number; y: number }> = [];
        const timeouts: number[] = [];
        let listened = 0;
        let finished = 0;
        const command = {
          index: options.index ?? 9,
          isInitialScroll: options.isInitialScroll,
          targetOffset: options.targetOffset,
          viewPosition: options.viewPosition ?? 1,
        };
        const state = {
          didContainersLayout: options.didContainersLayout,
          listMoveIsClamp: true,
          listMoveTo: undefined as number | undefined,
          props: { data: Array.from({ length: 10 }, (_unused, i) => i) },
          refScroller: {
            current: {
              getCurrentScrollOffset: () => currentOffset,
              getScrollEventTarget: () => ({}),
              getScrollableNode: () => ({}),
              scrollTo: (write: {
                animated: boolean;
                x: number;
                y: number;
              }) => {
                writes.push(write);
                if (!write.animated) currentOffset = write.y;
              },
            },
          },
          scheduledWork: {
            cancel: () => undefined,
            timeout: (_fn: () => void, ms: number) => {
              timeouts.push(ms);
            },
          },
          scroll: 0,
          scrollingTo: options.noScrollingTo ? undefined : command,
        };
        Reflect.apply(runDoScrollTo, undefined, [
          { state },
          {
            animated: options.animated,
            horizontal: false,
            noScrollingTo: options.noScrollingTo,
            offset: options.targetOffset,
          },
          {
            finishScrollTo: () => {
              finished += 1;
              state.scrollingTo = undefined;
            },
            listenForScrollEnd: () => {
              listened += 1;
            },
          },
        ]);
        return { finished, listened, state, timeouts, writes };
      };

      const arrived = invoke({
        animated: true,
        didContainersLayout: true,
        isInitialScroll: false,
        liveOffset: 20178,
        noScrollingTo: false,
        targetOffset: 20178,
      });
      expect(arrived.finished).toBe(1);
      expect(arrived.listened).toBe(0);
      expect(arrived.timeouts).toEqual([]);
      expect(arrived.writes).toEqual([{ animated: false, x: 0, y: 20178 }]);
      expect(arrived.state.scroll).toBe(20178);
      expect(arrived.state.listMoveTo).toBe(20178);
      expect(arrived.state.listMoveIsClamp).toBe(false);

      // The instant one stays held, so it can follow a last row that grows.
      const instant = invoke({
        animated: false,
        didContainersLayout: true,
        isInitialScroll: false,
        liveOffset: 20178,
        noScrollingTo: false,
        targetOffset: 20178,
      });
      expect(instant.finished).toBe(0);
      expect(instant.timeouts).toEqual([100]);

      // Non-end 0 px commands (earlier index or non-end viewPosition) keep
      // their normal completion timing so row-geometry / unread-line settles
      // never finish prematurely.
      expect(
        invoke({
          animated: true,
          didContainersLayout: true,
          index: 4,
          isInitialScroll: false,
          liveOffset: 20178,
          noScrollingTo: false,
          targetOffset: 20178,
          viewPosition: 0,
        }).listened,
      ).toBe(1);
      expect(
        invoke({
          animated: false,
          didContainersLayout: true,
          index: 9,
          isInitialScroll: false,
          liveOffset: 20178,
          noScrollingTo: false,
          targetOffset: 20178,
          viewPosition: 0,
        }).timeouts,
      ).toEqual([100]);

      // Travel remaining (> 1 px): animated still waits for scrollend; instant
      // still arms the 100ms platformScrollCompletion timer.
      const movingAnimated = invoke({
        animated: true,
        didContainersLayout: true,
        isInitialScroll: false,
        liveOffset: 20100,
        noScrollingTo: false,
        targetOffset: 20178,
      });
      expect(movingAnimated.finished).toBe(0);
      expect(movingAnimated.listened).toBe(1);
      expect(movingAnimated.writes).toEqual([
        { animated: true, x: 0, y: 20178 },
      ]);

      // Guards: initial scroll, unlaid containers, or noScrollingTo keep their
      // existing completion paths untouched.
      expect(
        invoke({
          animated: true,
          didContainersLayout: false,
          isInitialScroll: false,
          liveOffset: 20178,
          noScrollingTo: false,
          targetOffset: 20178,
        }).listened,
      ).toBe(1);
      expect(
        invoke({
          animated: false,
          didContainersLayout: true,
          isInitialScroll: true,
          liveOffset: 20178,
          noScrollingTo: false,
          targetOffset: 20178,
        }).timeouts,
      ).toEqual([100]);
      expect(
        invoke({
          animated: false,
          didContainersLayout: true,
          isInitialScroll: false,
          liveOffset: 20178,
          noScrollingTo: true,
          targetOffset: 20178,
        }).timeouts,
      ).toEqual([100]);
    });
  }

  // Only the `react.*` entries hold the anchor lock for a size pass deferred to
  // a frame: the cancel leaves such a lock for that pass to release once it has
  // compensated, and drops any other. The `react-native.web.*` pair lacks the
  // size-only data pass this relies on.
  for (const file of ["react.js", "react.mjs"]) {
    it(`${file} leaves a lock a deferred size pass waits on to that pass`, () => {
      const source = readFileSync(join(packageDir, file), "utf8");
      expect(source).toContain(
        'cancelPendingScroll: () => {\n      // Patched: a lock that a deferred size pass waits on is released by that\n      // pass, once it has compensated (`resolveAnchorLock`), rather than here\n      // with the size change still uncompensated.\n      if (state.mvcpAnchorLock !== void 0 && deferredSizePassWaits(state)) {\n        state.mvcpAnchorLock.releaseRequested = true;\n      } else {\n        state.mvcpAnchorLock = void 0;\n      }\n      scheduleEdgeAnchorRetake(ctx);\n      if (!state.scheduledWork.has("imperativeScrollReady")',
      );
    });
  }
});

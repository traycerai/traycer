/**
 * The focus window across orders, for a native touch start: its press kind's
 * share of the sweep that `focusWindowOrderCases` builds, one file per kind
 * (`screencast-typing-focus-window-orders-*.test.tsx`), the last taking any
 * kind added after these.
 */
import { cleanup } from "@testing-library/react";
import { afterEach, describe, it, vi } from "vitest";
import {
  PRESS_KINDS,
  expectOneOrder,
  runSchedule,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-places-kit";
import {
  expectProbeWindowsQuiet,
  focusWindowOrderCases,
} from "@/lib/browser-view/sessions/__tests__/screencast-typing-focus-window-test-support";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("the focus window across orders of presses, Tabs, typing and a held picture", () => {
  it.each(focusWindowOrderCases(PRESS_KINDS.slice(1, 2)))(
    "$name",
    ({ kind, order }) => {
      const run = runSchedule(kind, "honoured", order);
      expectProbeWindowsQuiet(run.world);
      expectOneOrder(order, run);
    },
  );
});

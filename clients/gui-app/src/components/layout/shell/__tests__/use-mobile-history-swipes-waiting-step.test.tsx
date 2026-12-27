/** A swipe onto a history step that waits shows no screen travelling. */
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useMobileHistorySwipes } from "@/components/layout/shell/use-mobile-history-swipes";
import type { EdgeNavDirection } from "@/components/layout/shell/use-edge-nav-swipe";

type ResolveDestination = (direction: EdgeNavDirection) => string | null;

const harness = vi.hoisted(
  (): {
    resolveDestination: ResolveDestination | null;
    waits: (direction: -1 | 1) => boolean;
  } => ({ resolveDestination: null, waits: () => false }),
);

vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({}) }));

vi.mock("@/lib/commands/actions", () => ({
  goBack: () => undefined,
  goForward: () => undefined,
  historyStepWaits: (_router: unknown, direction: -1 | 1) =>
    harness.waits(direction),
  resolveEligibleHistoryTarget: (_router: unknown, direction: -1 | 1) => ({
    index: 0,
    key: `entry${direction}`,
  }),
}));

vi.mock("@/components/layout/shell/use-swipe-nav-transition", () => ({
  useSwipeNavTransition: (
    _router: unknown,
    _navigate: unknown,
    resolveDestination: ResolveDestination,
  ) => {
    harness.resolveDestination = resolveDestination;
    return { view: null };
  },
}));

vi.mock("@/components/layout/shell/use-edge-nav-swipe", () => ({
  useEdgeNavSwipe: () => undefined,
}));

vi.mock("@/components/layout/tabs/mobile-strip-form-context", () => ({
  useMobileStripForm: () => "compact",
  useMobileSidebarButton: () => null,
  useSetMobileSidebarDocked: () => () => undefined,
}));

afterEach(() => {
  cleanup();
  harness.resolveDestination = null;
});

describe("useMobileHistorySwipes destinations", () => {
  it.each([
    ["back", -1],
    ["forward", 1],
  ] as const)("names no screen for a %s step that waits", (direction, step) => {
    harness.waits = (asked) => asked === step;
    renderHook(() => useMobileHistorySwipes());

    expect(harness.resolveDestination?.(direction)).toBeNull();
  });

  it("names the landing screen for a step that does not wait", () => {
    harness.waits = () => false;
    renderHook(() => useMobileHistorySwipes());

    expect(harness.resolveDestination?.("back")).toBe("entry-1");
    expect(harness.resolveDestination?.("forward")).toBe("entry1");
  });
});

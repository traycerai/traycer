import "../../../../../__tests__/test-browser-apis";

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { NotificationBellState } from "@/stores/notifications/merged-notifications";
import type { StatusColumn } from "@/lib/layout/status-column";

const testState = vi.hoisted(
  (): {
    bellState: NotificationBellState;
    needsYou: number;
    column: StatusColumn | null;
  } => ({ bellState: { kind: "clear" }, needsYou: 0, column: null }),
);
vi.mock("@/stores/notifications/needs-you-task-count-store", () => ({
  useBellState: () => testState.bellState,
  useNotificationsNeedsYouCount: () => testState.needsYou,
}));
vi.mock("@/lib/layout/status-column", () => ({
  useStatusColumn: () => testState.column,
}));

import { MobileMenuButton } from "@/components/layout/header/mobile-menu-button";

describe("MobileMenuButton", () => {
  afterEach(cleanup);

  it.each<{
    readonly when: string;
    readonly bellState: NotificationBellState;
    readonly needsYou: number;
    readonly column: StatusColumn | null;
    readonly dot: boolean;
  }>([
    {
      when: "nothing is unread",
      bellState: { kind: "clear" },
      needsYou: 0,
      column: null,
      dot: false,
    },
    {
      when: "something is unread",
      bellState: { kind: "quietDot" },
      needsYou: 0,
      column: null,
      dot: true,
    },
    {
      when: "a bot waits on the person",
      bellState: { kind: "clear" },
      needsYou: 1,
      column: null,
      dot: true,
    },
    {
      when: "the status cannot be read",
      bellState: { kind: "unknown" },
      needsYou: 0,
      column: null,
      dot: false,
    },
    {
      when: "the bell is on the Duo's rail",
      bellState: { kind: "quietDot" },
      needsYou: 0,
      column: "open",
      dot: false,
    },
  ])("dot $dot when $when", ({ bellState, needsYou, column, dot }) => {
    Object.assign(testState, { bellState, needsYou, column });
    render(
      <MobileMenuButton
        label="Open menu"
        testId="menu"
        onClick={() => undefined}
      />,
    );

    expect(screen.queryByTestId("mobile-menu-unread-dot") !== null).toBe(dot);
    expect(screen.getByTestId("menu").getAttribute("aria-label")).toBe(
      dot ? "Open menu, unread notifications" : "Open menu",
    );
  });
});

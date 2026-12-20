import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { EMPTY_NOTIFICATION_INDICATOR_STATE } from "@/stores/notifications/notification-indicator-state";
import { sideTabStatusOf } from "../side-tab-status";
import { FLAGGED_FAILURE } from "../task-failures";

afterEach(() => cleanup());

// The strip's harness mounts no host directory, so the plane's coverage is
// always `indeterminate` there; a floor (agents known, a machine unseen) can
// only be handed to the status function directly.
describe("sideTabStatusOf", () => {
  const glyph = <span data-testid="glyph" />;

  it("shows the meter, with its floor mark, for one agent on a plane that misses a machine", () => {
    const status = sideTabStatusOf({
      indicator: EMPTY_NOTIFICATION_INDICATOR_STATE,
      agents: { turn: 1, background: 0, coverage: "unserved" },
      needsYou: null,
      failed: null,
      meterYields: false,
      glyph,
    });
    render(status.node);

    expect(status.yieldsToClose).toBe(false);
    expect(screen.getByTestId("side-tab-meter-floor")).not.toBeNull();
    expect(screen.queryByTestId("glyph")).toBeNull();
  });

  it("leaves a plane that misses a machine but has no agent to the glyph", () => {
    const status = sideTabStatusOf({
      indicator: EMPTY_NOTIFICATION_INDICATOR_STATE,
      agents: { turn: 0, background: 0, coverage: "unserved" },
      needsYou: null,
      failed: null,
      meterYields: false,
      glyph,
    });
    expect(status.yieldsToClose).toBe(true);
    expect(status.node).toBe(glyph);
  });

  it("shows the shared needs-you count as an amber ping", () => {
    const status = sideTabStatusOf({
      indicator: EMPTY_NOTIFICATION_INDICATOR_STATE,
      agents: { turn: 0, background: 0, coverage: "indeterminate" },
      needsYou: { count: 3, counted: true },
      failed: null,
      meterYields: false,
      glyph,
    });
    render(status.node);

    expect(screen.getByTestId("side-tab-needs-you-ping").textContent).toContain(
      "3 need you",
    );
    expect(screen.queryByTestId("side-tab-waiting-chip")).toBeNull();
  });

  it("shows needs-you and failed pings together", () => {
    const status = sideTabStatusOf({
      indicator: {
        ...EMPTY_NOTIFICATION_INDICATOR_STATE,
        unreadFailure: true,
        unreadNonTerminalFailure: true,
      },
      agents: { turn: 0, background: 0, coverage: "indeterminate" },
      needsYou: { count: 2, counted: true },
      failed: FLAGGED_FAILURE,
      meterYields: false,
      glyph,
    });
    render(status.node);

    const needs = screen.getByTestId("side-tab-needs-you-ping");
    expect(needs.querySelector("[aria-hidden]")?.textContent).toBe("2");
    expect(needs.querySelector(".sr-only")?.textContent).toBe("2 need you");
    const failed = screen.getByTestId("side-tab-failed-ping");
    expect(failed.querySelector("[aria-hidden]")?.textContent).toBe("1");
    expect(failed.querySelector(".sr-only")?.textContent).toBe("Failed");
  });
});

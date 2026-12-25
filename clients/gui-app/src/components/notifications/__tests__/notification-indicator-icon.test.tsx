import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { anyTooltipHasText } from "@/components/ui/__tests__/tooltip-probe";
import {
  NotificationIndicatorIcon,
  type IndicatorRunningKind,
} from "@/components/notifications/notification-indicator-icon";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import {
  contrastRatio,
  DARK_THEME_SURFACES,
  DESTRUCTIVE_FOREGROUND,
  LIGHT_THEME_SURFACES,
  SUCCESS_FOREGROUND,
} from "../../../../__tests__/contrast";

const DEFAULT_STATE = {
  unreadFailure: false,
  pendingApproval: false,
  pendingInterview: false,
  unreadDone: false,
};

afterEach(cleanup);

/**
 * The tone/status a testid's `StatusGlyph` draws. The testId sits on the
 * glyph itself for a tone icon, and on the spinner nested inside the
 * `data-status-glyph="running"` span for the running case - `closest` covers
 * both, since it matches the element itself before climbing.
 */
function glyphKind(testId: string): string | null {
  return (
    screen
      .getByTestId(testId)
      .closest("[data-status-glyph]")
      ?.getAttribute("data-status-glyph") ?? null
  );
}

describe("<NotificationIndicatorIcon />", () => {
  it("draws nothing for unserved activity in dot mode when no state is reported", () => {
    render(
      <NotificationIndicatorIcon
        state={DEFAULT_STATE}
        running={false}
        activityCoverage="unserved"
        subjectId="subject-1"
        testIdPrefix="indicator"
        className={undefined}
        style={undefined}
        runningTitle="Task activity in progress"
        defaultIcon={null}
        agentSurface="gui"
        presentation="dot"
      />,
    );

    expect(document.querySelector("[data-status-dot]")).toBeNull();
    expect(
      screen.queryByTestId("indicator-unknown-activity-subject-1"),
    ).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("keeps the unknown activity glyph for unserved activity in glyph mode", () => {
    render(
      <NotificationIndicatorIcon
        state={DEFAULT_STATE}
        running={false}
        activityCoverage="unserved"
        subjectId="subject-1"
        testIdPrefix="indicator"
        className={undefined}
        style={undefined}
        runningTitle="Task activity in progress"
        defaultIcon={null}
        agentSurface="gui"
        presentation="glyph"
      />,
    );

    expect(
      screen.getByTestId("indicator-unknown-activity-subject-1"),
    ).toBeDefined();
  });

  it("draws a failed dot with its accessible name", () => {
    render(
      <NotificationIndicatorIcon
        state={{ ...DEFAULT_STATE, unreadFailure: true }}
        running={false}
        activityCoverage="indeterminate"
        subjectId="subject-1"
        testIdPrefix="indicator"
        className={undefined}
        style={undefined}
        runningTitle="Task activity in progress"
        defaultIcon={null}
        agentSurface="gui"
        presentation="dot"
      />,
    );

    expect(
      screen.getByRole("status", { name: "Failed" }).getAttribute("aria-label"),
    ).toBe("Failed");
    expect(
      screen
        .getByTestId("indicator-failure-subject-1")
        .getAttribute("data-status-dot"),
    ).toBe("failure");
  });

  it("says the same state in words as in a glyph", () => {
    const states: ReadonlyArray<{
      readonly state: Partial<NotificationIndicatorState>;
      readonly running: IndicatorRunningKind;
      readonly testId: string;
      readonly name: string;
      readonly wordsName: string;
      /** What `words` prints; empty where it draws only a mark. */
      readonly text: string;
    }> = [
      {
        state: { unreadFailure: true },
        running: false,
        testId: "failure",
        name: "Task needs attention",
        wordsName: "Task needs attention",
        text: "Failed",
      },
      {
        state: { pendingApproval: true },
        running: false,
        testId: "approval",
        name: "Task waiting for your approval",
        wordsName: "Task waiting for your approval",
        text: "Needs you",
      },
      {
        state: { pendingInterview: true },
        running: false,
        testId: "interview",
        name: "Task waiting for your interview response",
        wordsName: "Task waiting for your interview response",
        text: "Needs you",
      },
      {
        state: { unreadDone: true },
        running: false,
        testId: "done",
        name: "Task completed",
        wordsName: "Unread",
        text: "",
      },
      {
        state: {},
        running: "turn",
        testId: "activity",
        name: "Task activity in progress",
        wordsName: "Task activity in progress",
        text: "",
      },
      {
        state: {},
        running: "background",
        testId: "background-activity",
        name: "Background activity — agent idle",
        wordsName: "Background activity — agent idle",
        text: "",
      },
    ];

    for (const row of states) {
      for (const presentation of ["glyph", "words"] as const) {
        render(
          <NotificationIndicatorIcon
            state={{ ...DEFAULT_STATE, ...row.state }}
            running={row.running}
            activityCoverage="indeterminate"
            subjectId="subject-1"
            testIdPrefix="indicator"
            className={undefined}
            style={undefined}
            runningTitle="Task activity in progress"
            defaultIcon={null}
            agentSurface="gui"
            presentation={presentation}
          />,
        );
        const status = screen.getByRole("status");
        const words = presentation === "words";
        expect(status.getAttribute("aria-label")).toBe(
          words ? row.wordsName : row.name,
        );
        expect(
          screen.getByTestId(`indicator-${row.testId}-subject-1`),
        ).toBeDefined();
        if (words) expect(status.textContent).toBe(row.text);
        cleanup();
      }
    }
  });

  it("renders status icons ahead of running, then running ahead of completion", () => {
    const { rerender } = renderIcon(
      {
        unreadFailure: true,
        pendingApproval: true,
        pendingInterview: true,
        unreadDone: false,
      },
      "turn",
    );

    expect(glyphKind("indicator-failure-subject-1")).toBe("failure");
    expect(
      screen.getByTestId("indicator-failure-subject-1").getAttribute("class"),
    ).toContain("text-destructive");
    expect(anyTooltipHasText("Task needs attention")).toBe(true);
    expect(screen.queryByTestId("indicator-activity-subject-1")).toBeNull();

    rerender(
      renderIconContent(
        {
          unreadFailure: false,
          pendingApproval: true,
          pendingInterview: true,
          unreadDone: true,
        },
        "turn",
      ),
    );
    expect(glyphKind("indicator-interview-subject-1")).toBe("interview");

    rerender(
      renderIconContent(
        {
          unreadFailure: false,
          pendingApproval: true,
          pendingInterview: false,
          unreadDone: true,
        },
        "turn",
      ),
    );
    expect(glyphKind("indicator-approval-subject-1")).toBe("approval");
    expect(
      screen.getByTestId("indicator-approval-subject-1").getAttribute("class"),
    ).toContain("text-warning-foreground");

    rerender(
      renderIconContent(
        {
          unreadFailure: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: true,
        },
        "turn",
      ),
    );
    expect(screen.getByTestId("indicator-activity-subject-1")).toBeDefined();
    expect(screen.queryByTestId("indicator-done-subject-1")).toBeNull();

    rerender(
      renderIconContent(
        {
          unreadFailure: false,
          pendingApproval: false,
          pendingInterview: false,
          unreadDone: true,
        },
        false,
      ),
    );
    expect(glyphKind("indicator-done-subject-1")).toBe("done");
    expect(
      screen.getByTestId("indicator-done-subject-1").getAttribute("class"),
    ).toContain("text-success-foreground");

    rerender(renderIconContent(DEFAULT_STATE, "turn"));
    expect(glyphKind("indicator-activity-subject-1")).toBe("running");

    rerender(
      <NotificationIndicatorIcon
        state={DEFAULT_STATE}
        running={false}
        activityCoverage="indeterminate"
        subjectId="subject-1"
        testIdPrefix="indicator"
        className={undefined}
        style={undefined}
        runningTitle="Task activity in progress"
        defaultIcon={<span data-testid="default-icon" />}
        agentSurface="gui"
        presentation="glyph"
      />,
    );
    expect(screen.getByTestId("default-icon")).toBeDefined();
  });

  it("keeps failure above a done tone retained from another descendant", () => {
    renderIcon(
      {
        unreadFailure: true,
        pendingApproval: false,
        pendingInterview: false,
        unreadDone: true,
      },
      false,
    );

    expect(screen.getByTestId("indicator-failure-subject-1")).toBeDefined();
    expect(screen.queryByTestId("indicator-done-subject-1")).toBeNull();
  });

  it("shows completion above a terminal-only failure", () => {
    renderIcon(
      {
        unreadFailure: true,
        unreadTerminalFailure: true,
        pendingApproval: false,
        pendingInterview: false,
        unreadDone: true,
      },
      false,
    );

    expect(glyphKind("indicator-done-subject-1")).toBe("done");
    expect(screen.queryByTestId("indicator-failure-subject-1")).toBeNull();
  });

  it("shows a running turn above a historical terminal failure", () => {
    renderIcon(
      {
        unreadFailure: true,
        unreadTerminalFailure: true,
        pendingApproval: false,
        pendingInterview: false,
        unreadDone: false,
      },
      "turn",
    );

    expect(screen.getByTestId("indicator-activity-subject-1")).toBeDefined();
    expect(screen.queryByTestId("indicator-failure-subject-1")).toBeNull();
  });

  it("shows a chat failure above a coexisting terminal failure", () => {
    renderIcon(
      {
        unreadFailure: true,
        unreadNonTerminalFailure: true,
        unreadTerminalFailure: true,
        pendingApproval: false,
        pendingInterview: false,
        unreadDone: true,
      },
      false,
    );

    expect(glyphKind("indicator-failure-subject-1")).toBe("failure");
    expect(screen.queryByTestId("indicator-done-subject-1")).toBeNull();
  });

  // The GUI-vs-TUI split (a terminal-specific lucide icon on the TUI surface)
  // is `terminalFailureTone`'s own distinction, exercised through the
  // `agentSurface` prop - see notification-indicator-icon-glyph.test.tsx.

  it("renders the background tier as a muted waiting chat distinct from the turn spinner", () => {
    renderIcon(DEFAULT_STATE, "background");

    expect(
      screen.getByRole("status", {
        name: "Background activity — agent idle",
      }),
    ).toBeDefined();
    expect(
      screen.queryByRole("status", { name: "Task activity in progress" }),
    ).toBeNull();
    const glyph = screen.getByTestId("indicator-background-activity-subject-1");
    expect(glyph.tagName).toBe("svg");
    expect(glyph.getAttribute("data-status-glyph")).toBe("background");
    expect(glyph.getAttribute("class")).toContain(
      "lucide-message-square-clock",
    );
    expect(glyph.getAttribute("class")).toContain("size-3.5");
    expect(glyph.getAttribute("class")).toContain("text-muted-foreground");
  });

  it("renders status icons ahead of the background tier", () => {
    renderIcon({ ...DEFAULT_STATE, pendingApproval: true }, "background");

    expect(
      screen.getByRole("status", { name: "Task waiting for your approval" }),
    ).toBeDefined();
    expect(
      screen.queryByRole("status", {
        name: "Background activity — agent idle",
      }),
    ).toBeNull();
  });

  it("keeps the failure and completion status colors at >=3:1 against every theme preset's background and canvas", () => {
    for (const surfaces of Object.values(LIGHT_THEME_SURFACES)) {
      expect(
        contrastRatio(DESTRUCTIVE_FOREGROUND.light, surfaces.background),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(DESTRUCTIVE_FOREGROUND.light, surfaces.canvas),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(SUCCESS_FOREGROUND.light, surfaces.background),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(SUCCESS_FOREGROUND.light, surfaces.canvas),
      ).toBeGreaterThanOrEqual(3);
    }
    for (const surfaces of Object.values(DARK_THEME_SURFACES)) {
      expect(
        contrastRatio(DESTRUCTIVE_FOREGROUND.dark, surfaces.background),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(DESTRUCTIVE_FOREGROUND.dark, surfaces.canvas),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(SUCCESS_FOREGROUND.dark, surfaces.background),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrastRatio(SUCCESS_FOREGROUND.dark, surfaces.canvas),
      ).toBeGreaterThanOrEqual(3);
    }
  });
});

function renderIcon(
  state: NotificationIndicatorState,
  running: IndicatorRunningKind,
) {
  return render(renderIconContent(state, running));
}

function renderIconContent(
  state: NotificationIndicatorState,
  running: IndicatorRunningKind,
) {
  return (
    <NotificationIndicatorIcon
      state={state}
      running={running}
      activityCoverage="indeterminate"
      subjectId="subject-1"
      testIdPrefix="indicator"
      className={undefined}
      style={undefined}
      runningTitle="Task activity in progress"
      defaultIcon={<span data-testid="default-icon" />}
      agentSurface="gui"
      presentation="glyph"
    />
  );
}

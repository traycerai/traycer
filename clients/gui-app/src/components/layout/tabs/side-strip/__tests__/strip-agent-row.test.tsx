import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { StripAgentRow } from "../strip-agent-row";
import type { StripAgent } from "../strip-task-agents";

const NOW = Date.UTC(2026, 8, 30, 12, 0, 0);
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function runningAgent(since: number): StripAgent {
  return {
    id: "a1",
    title: "Runs",
    titleKind: "agent",
    status: "turn",
    kind: "running",
    since,
    unread: false,
  };
}

/** The row's name and, when it has one, its elapsed time: everything after the glyph. */
function shownAfterGlyph(since: number): ReadonlyArray<string | null> {
  render(
    <StripAgentRow
      agent={runningAgent(since)}
      onScreen={false}
      onClick={undefined}
      onHoverChange={undefined}
    />,
  );
  return Array.from(screen.getByTestId("strip-agent-a1").children)
    .slice(1)
    .map((node) => node.textContent);
}

describe("StripAgentRow's elapsed time", () => {
  it.each([
    ["under a minute", 30_000, "<1m"],
    ["minutes", 12 * MINUTE_MS, "12m"],
    ["hours and minutes", 2 * HOUR_MS + 5 * MINUTE_MS, "2h 5m"],
    ["a day, not 24 hours", 24 * HOUR_MS, "1d"],
    ["days, the minutes dropped", 3 * 24 * HOUR_MS + 5 * HOUR_MS, "3d"],
  ])("reads %s as %s", (_name, elapsedMs, expected) => {
    expect(shownAfterGlyph(NOW - elapsedMs)).toEqual(["Runs", expected]);
  });

  it("shows a short wait before Reply and its full duration in the tooltip", async () => {
    render(
      <TooltipProvider delayDuration={0}>
        <StripAgentRow
          agent={{
            ...runningAgent(NOW - 13 * HOUR_MS - 40 * MINUTE_MS),
            status: "waiting",
            kind: "interview",
          }}
          onScreen={false}
          onClick={undefined}
          onHoverChange={undefined}
        />
      </TooltipProvider>,
    );
    const row = screen.getByTestId("strip-agent-a1");
    expect(row.textContent).toContain("13hReply");
    fireEvent.pointerMove(screen.getByText("13h"), { pointerType: "mouse" });
    expect((await screen.findByRole("tooltip")).textContent).toContain(
      "Waiting 13h 40m",
    );
  });

  it("shows no time when the agent has no start time, not an epoch's worth of hours", () => {
    expect(shownAfterGlyph(0)).toEqual(["Runs"]);
  });
});

describe("StripAgentRow's status glyph", () => {
  it.each([
    ["running", "running"],
    ["background", "background"],
    ["failure", "failure"],
    ["terminal-failure", "failure"],
    ["interview", "interview"],
    ["approval", "approval"],
    ["done", "done"],
  ] as const)("draws a %s agent with the %s glyph", (kind, glyph) => {
    render(
      <StripAgentRow
        agent={{ ...runningAgent(0), kind }}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );

    expect(
      screen
        .getByTestId("strip-agent-a1")
        .querySelector("[data-status-glyph]")
        ?.getAttribute("data-status-glyph"),
    ).toBe(glyph);
  });

  it("bolds and names an unread agent, then clears only those cues when read", () => {
    const agent = { ...runningAgent(0), unread: true };
    const { rerender } = render(
      <StripAgentRow
        agent={agent}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );

    const row = screen.getByTestId("strip-agent-a1");
    const name = row.querySelector(".header-tab-title-text");
    expect(row.getAttribute("aria-label")).toBe("Runs, unread, running");
    expect(name?.className).toContain("font-bold");
    expect(name?.className).not.toContain("font-semibold");
    expect(row.dataset.status).toBe("turn");

    rerender(
      <StripAgentRow
        agent={runningAgent(0)}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );

    expect(row.getAttribute("aria-label")).toBe("Runs, running");
    expect(name?.className).not.toContain("font-bold");
    expect(name?.className).not.toContain("font-semibold");
    expect(row.dataset.status).toBe("turn");
  });
});

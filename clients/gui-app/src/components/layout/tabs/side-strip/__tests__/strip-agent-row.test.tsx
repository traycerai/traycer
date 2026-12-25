import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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

/** The text the row draws: its name and, when it has one, its elapsed time. */
function shownText(since: number): ReadonlyArray<string | null> {
  render(
    <StripAgentRow
      agent={runningAgent(since)}
      onScreen={false}
      onClick={undefined}
      onHoverChange={undefined}
    />,
  );
  return Array.from(screen.getByTestId("strip-agent-a1").children)
    .map((node) => node.textContent)
    .filter((text) => text !== "");
}

describe("StripAgentRow's elapsed time", () => {
  it.each([
    ["under a minute", 30_000, "<1m"],
    ["minutes", 12 * MINUTE_MS, "12m"],
    ["hours and minutes", 2 * HOUR_MS + 5 * MINUTE_MS, "2h 5m"],
    ["a day, not 24 hours", 24 * HOUR_MS, "1d"],
    ["days, the minutes dropped", 3 * 24 * HOUR_MS + 5 * HOUR_MS, "3d"],
  ])("reads %s as %s", (_name, elapsedMs, expected) => {
    expect(shownText(NOW - elapsedMs)).toEqual(["Runs", expected]);
  });

  it("shows no time when the agent has no start time, not an epoch's worth of hours", () => {
    expect(shownText(0)).toEqual(["Runs"]);
  });
});

describe("StripAgentRow's marks", () => {
  function renderRow(agent: StripAgent): HTMLElement {
    render(
      <StripAgentRow
        agent={agent}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );
    return screen.getByTestId("strip-agent-a1");
  }

  it("draws a running agent's typing dots and no status glyph", () => {
    const row = renderRow(runningAgent(0));

    expect(row.querySelector(".working-dots")).not.toBeNull();
    expect(row.querySelector("[data-status-glyph]")).toBeNull();
  });

  it("draws a waiting agent's amber dot beside what it asks", () => {
    const row = renderRow({
      ...runningAgent(0),
      status: "waiting",
      kind: "interview",
    });

    expect(
      screen.getByText("Reply").querySelector(".bg-warning"),
    ).not.toBeNull();
    expect(row.querySelector(".working-dots")).toBeNull();
  });

  it("draws a failed agent's icon beside the word", () => {
    renderRow({ ...runningAgent(0), status: "failed", kind: "failure" });

    expect(screen.getByText("failed").querySelector("svg")).not.toBeNull();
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

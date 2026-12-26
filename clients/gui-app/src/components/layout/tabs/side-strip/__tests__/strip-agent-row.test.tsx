import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import { StripAgentRow } from "../strip-agent-row";
import type { StripAgent } from "../strip-task-agents";

const WORKING_AGENT: StripAgent = {
  id: "a1",
  openId: "a1",
  title: "Runs",
  titleKind: "agent",
  status: "turn",
  marks: { activity: "working", needsYou: null, failed: false },
  since: 0,
  unread: false,
};

afterEach(cleanup);

describe("StripAgentRow's marks", () => {
  function renderRow(
    agent: StripAgent,
    pausedService: string | null,
  ): HTMLElement {
    render(
      <StripAgentRow
        agent={agent}
        pausedService={pausedService}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );
    return screen.getByTestId("strip-agent-a1");
  }

  it("says Working beside the typing dots for an agent in a turn", () => {
    const row = renderRow(WORKING_AGENT, null);

    expect(within(row).getByTestId("bot-activity-word").textContent).toBe(
      "Working",
    );
    expect(row.querySelector(".working-dots")).not.toBeNull();
    expect(within(row).queryByTestId("bot-needs-you-label")).toBeNull();
    expect(row.getAttribute("aria-label")).toBe("Runs, working");
  });

  it("names a paused service in the task strip as in the Bots panel", () => {
    const row = renderRow(WORKING_AGENT, "Slack");
    expect(within(row).getByTestId("bot-paused-label").textContent).toContain(
      "Slack paused",
    );
    expect(row.getAttribute("aria-label")).toBe("Runs, working, Slack paused");
  });

  it("draws the Needs you label for a waiting agent, without the word Reply", () => {
    const row = renderRow(
      {
        ...WORKING_AGENT,
        status: "waiting",
        marks: { activity: "idle", needsYou: "reply", failed: false },
      },
      null,
    );

    expect(
      within(row).getByTestId("bot-needs-you-label").textContent,
    ).toContain("Needs you");
    expect(within(row).queryByText("Reply")).toBeNull();
    expect(row.querySelector(".working-dots")).toBeNull();
    expect(within(row).queryByTestId("bot-activity-word")).toBeNull();
    expect(row.getAttribute("aria-label")).toBe("Runs, needs you: a question");
  });

  it("draws the Failed mark for a failed agent", () => {
    const row = renderRow(
      {
        ...WORKING_AGENT,
        status: "failed",
        marks: { activity: "idle", needsYou: null, failed: true },
      },
      null,
    );

    expect(within(row).getByTestId("bot-failed-ping")).toBeTruthy();
    expect(row.getAttribute("aria-label")).toBe("Runs, failed");
  });

  it("bolds and names an unread agent, then clears only those cues when read", () => {
    const { rerender } = render(
      <StripAgentRow
        agent={{ ...WORKING_AGENT, unread: true }}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );

    const row = screen.getByTestId("strip-agent-a1");
    const name = within(row).getByText("Runs");
    expect(row.getAttribute("aria-label")).toBe("Runs, unread, working");
    expect(name.className).toContain("font-bold");
    expect(name.className).not.toContain("font-semibold");
    expect(row.dataset.status).toBe("turn");

    rerender(
      <StripAgentRow
        agent={WORKING_AGENT}
        onScreen={false}
        onClick={undefined}
        onHoverChange={undefined}
      />,
    );

    expect(row.getAttribute("aria-label")).toBe("Runs, working");
    expect(name.className).not.toContain("font-bold");
    expect(name.className).not.toContain("font-semibold");
    expect(row.dataset.status).toBe("turn");
  });
});

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { StripAgentRow } from "../strip-agent-row";
import type { StripAgent } from "../strip-task-agents";

afterEach(cleanup);

function agentOf(
  title: string | null,
  titleKind: StripAgent["titleKind"],
): StripAgent {
  return {
    id: "a1",
    openId: "a1",
    title,
    titleKind,
    status: "turn",
    marks: { activity: "working", needsYou: null, failed: false },
    since: 0,
    unread: false,
  };
}

function rowText(agent: StripAgent): {
  readonly name: string | null | undefined;
  readonly label: string | null;
} {
  render(
    <StripAgentRow
      agent={agent}
      onScreen={false}
      onClick={undefined}
      onHoverChange={undefined}
    />,
  );
  const row = screen.getByTestId("strip-agent-a1");
  return {
    name: row.querySelector("span.truncate")?.textContent,
    label: row.getAttribute("aria-label"),
  };
}

describe("StripAgentRow names an untitled agent by its kind", () => {
  it("shows New bot for a bot", () => {
    const shown = rowText(agentOf(null, "bot"));
    expect(shown.name).toBe("New bot");
    expect(shown.label ?? "").toContain("New bot");
  });

  it("shows New thread for a thread", () => {
    expect(rowText(agentOf("", "thread")).name).toBe("New thread");
  });

  it.each([
    ["agent", "Untitled worker"],
    ["chat", "Untitled agent"],
  ] as const)("shows the %s kind as %s", (kind, expected) => {
    expect(rowText(agentOf(null, kind)).name).toBe(expected);
  });

  it("shows a real title whatever the kind", () => {
    expect(rowText(agentOf("Fix login", "bot")).name).toBe("Fix login");
  });
});

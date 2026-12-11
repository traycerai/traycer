import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The guide has its own suite; here it is a marker, so the page's title and
// caption are what is under test.
vi.mock("@/components/settings/panels/agent-selection-guide-section", () => ({
  AgentSelectionGuideSection: () => <div data-testid="guide-body" />,
}));

import { AgentsSettingsPanel } from "@/components/settings/panels/agents-settings-panel";

afterEach(() => {
  cleanup();
});

describe("<AgentsSettingsPanel />", () => {
  it("is titled Agents and shows the Selection guide with no tabs", () => {
    render(<AgentsSettingsPanel />);

    expect(screen.getByRole("heading", { name: "Agents" })).toBeTruthy();
    expect(screen.getByText("How agents are picked.")).toBeTruthy();
    expect(screen.getByTestId("guide-body")).toBeTruthy();
    expect(screen.queryByTestId("agents-tab-guide")).toBeNull();
    expect(screen.queryByTestId("agents-tab-definitions")).toBeNull();
  });

  it("captions the Selection guide with what agents read", () => {
    render(<AgentsSettingsPanel />);

    expect(screen.getByTestId("agents-guide-caption").textContent).toBe(
      "The guide agents read when they pick a coding agent, model and effort for work they hand off.",
    );
  });
});

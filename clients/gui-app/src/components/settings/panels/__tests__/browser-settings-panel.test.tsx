import "../../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSettingsPanel } from "@/components/settings/panels/browser-settings-panel";
import { navigateToSettingsSection } from "@/lib/settings-navigation";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Settings > Browser, rendered the same way as
 * `browser-settings-section-no-host-runtime.test.tsx` (no `<HostRuntimeProvider>`
 * above it): the rows under test have nothing to do with the host-gated
 * website-sessions group.
 */

vi.mock("@/lib/settings-navigation", () => ({
  navigateToSettingsSection: vi.fn(),
}));

vi.mock("@/providers/use-runner-host", () => ({
  useRunnerHostOrNull: () => ({ browserView: {} }),
}));

vi.mock("@/lib/browser-view/use-browser-save-logins", () => ({
  useBrowserSaveLogins: () => ({
    enabled: true,
    pending: false,
    setEnabled: () => undefined,
  }),
}));

afterEach(() => {
  cleanup();
  useSettingsStore.setState(useSettingsStore.getInitialState(), true);
});

function choose(control: string, option: string): void {
  fireEvent.keyDown(screen.getByRole("combobox", { name: control }), {
    key: "ArrowDown",
  });
  const item = screen.getByRole("option", { name: option });
  fireEvent.focus(item);
  fireEvent.keyDown(item, { key: "Enter" });
}

describe("<BrowserSettingsPanel /> browser placement", () => {
  it("states where browser tabs open and links to the page that sets it", () => {
    useSettingsStore.setState({
      tilePlacement: {
        default: "per-category",
        content: "tab",
        conversation: "tab",
        browser: "pip",
        sideChat: "tab",
      },
    });
    render(<BrowserSettingsPanel />);

    expect(
      screen.getByText("Picture in picture. Set in Opening behavior."),
    ).not.toBeNull();
    fireEvent.click(
      screen.getByRole("button", { name: "Change where browser tabs open" }),
    );

    expect(navigateToSettingsSection).toHaveBeenCalledWith("opening-behavior");
  });
});

// Moved from opening-behavior-panel.test.tsx - Agent-opened tabs lives on this
// panel now, in the Agents group rather than Links.
describe("<BrowserSettingsPanel /> agent-opened tabs", () => {
  it("writes the surfacing mode", () => {
    render(<BrowserSettingsPanel />);

    expect(useSettingsStore.getState().agentTabSurfacing).toBe("off");

    choose("Agent-opened tabs", "Like any browser tile");

    expect(useSettingsStore.getState().agentTabSurfacing).toBe("surface");
  });

  it("lives in the Agents group, not under Browsing", () => {
    render(<BrowserSettingsPanel />);

    const control = screen.getByRole("combobox", { name: "Agent-opened tabs" });
    expect(
      screen.getByTestId("settings-browser-agents").contains(control),
    ).toBe(true);
    expect(
      screen.getByTestId("settings-browser-browsing").contains(control),
    ).toBe(false);
  });

  it("stays put when the placement default hides the per-type rows", () => {
    useSettingsStore.setState({
      tilePlacement: {
        default: "tab",
        content: "tab",
        conversation: "tab",
        browser: "split",
        sideChat: "split",
      },
    });
    render(<BrowserSettingsPanel />);

    expect(
      screen.getByRole("combobox", { name: "Agent-opened tabs" }),
    ).not.toBeNull();
  });
});

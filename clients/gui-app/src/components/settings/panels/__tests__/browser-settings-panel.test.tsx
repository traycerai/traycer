import "../../../../../__tests__/test-browser-apis";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserSettingsPanel } from "@/components/settings/panels/browser-settings-panel";
import { SINGLE_TILE_VIEWPORT_NOTE } from "@/lib/settings/browser-tile-placement";
import { useSettingsStore } from "@/stores/settings/settings-store";

/**
 * Settings > Browser, rendered the same way as
 * `browser-settings-section-no-host-runtime.test.tsx` (no `<HostRuntimeProvider>`
 * above it): the rows under test have nothing to do with the host-gated
 * website-sessions group.
 */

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
  it("writes where browser tabs open, leaving the other categories where they open now", () => {
    useSettingsStore.setState({
      tilePlacement: {
        default: "split",
        content: "tab",
        conversation: "tab",
        browser: "tab",
        sideChat: "tab",
      },
    });
    render(<BrowserSettingsPanel />);

    choose("Open browser tabs", "Picture in picture");

    expect(useSettingsStore.getState().tilePlacement).toEqual({
      default: "per-category",
      browser: "pip",
      content: "split",
      conversation: "split",
      sideChat: "split",
    });
  });

  it("says on the row that a narrow window opens everything in this pane", () => {
    const width = window.innerWidth;
    window.innerWidth = 390;
    render(<BrowserSettingsPanel />);
    window.innerWidth = width;

    expect(screen.getByText(SINGLE_TILE_VIEWPORT_NOTE)).not.toBeNull();
  });
});

describe("<BrowserSettingsPanel /> agent-opened tabs", () => {
  it("writes the surfacing mode", () => {
    render(<BrowserSettingsPanel />);

    expect(useSettingsStore.getState().agentTabSurfacing).toBe("off");

    choose("Agent-opened tabs", "Open as a tile");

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

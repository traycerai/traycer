import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { PanelAnimationRows } from "@/components/settings/appearance/look-sections";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

function resetThemeLibrary(): void {
  window.localStorage.clear();
  useThemeLibraryStore.setState({
    version: 2,
    themes: [],
    selected: { light: null, dark: null },
    promptFontFamily: null,
    promptFontSize: 14,
    fontLigatures: true,
    panelAnimations: true,
    panelAnimationDuration: 100,
    contrast: 100,
    draft: null,
    error: null,
  });
}

beforeEach(resetThemeLibrary);
afterEach(() => {
  cleanup();
  resetThemeLibrary();
});

describe("<PanelAnimationRows />", () => {
  it("offers a duration only while panels animate", async () => {
    render(<PanelAnimationRows />);
    const duration = screen.getByLabelText("Animation duration");
    expect(duration.matches(":disabled")).toBe(false);

    fireEvent.click(screen.getByRole("switch", { name: "Panel animations" }));

    await waitFor(() => {
      expect(useThemeLibraryStore.getState().panelAnimations).toBe(false);
      expect(duration.matches(":disabled")).toBe(true);
    });
  });
});

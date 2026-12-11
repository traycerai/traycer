import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppearanceMotionRows } from "@/components/settings/themes/appearance-details";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

vi.mock("@/hooks/runner/use-runner-installed-fonts-query", () => ({
  useRunnerInstalledFontsQuery: () => ({ data: [] }),
}));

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

describe("AppearanceMotionRows", () => {
  it("keeps motion and contrast controls visible and gates duration on animations", async () => {
    render(<AppearanceMotionRows />);

    expect(
      screen.queryByRole("heading", {
        level: 2,
        name: "Motion and readability",
      }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Advanced options" }),
    ).toBeNull();
    expect(
      screen.queryByRole("switch", { name: "Use font ligatures" }),
    ).toBeNull();
    expect(screen.queryByText("Prompt font")).toBeNull();

    const animations = screen.getByRole("switch", { name: "Panel animations" });
    const duration = screen.getByLabelText("Animation duration");
    expect(duration.matches(":disabled")).toBe(false);
    expect(screen.getByLabelText("Text and border contrast")).toBeTruthy();

    fireEvent.click(animations);

    await waitFor(() => {
      expect(useThemeLibraryStore.getState().panelAnimations).toBe(false);
      const durationFieldset = screen
        .getByLabelText("Animation duration")
        .closest("fieldset");
      expect(durationFieldset).not.toBeNull();
      expect((durationFieldset as HTMLFieldSetElement).disabled).toBe(true);
    });
  });
});

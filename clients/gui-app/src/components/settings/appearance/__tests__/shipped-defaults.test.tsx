import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  FontRows,
  PanelAnimationRows,
} from "@/components/settings/appearance/look-sections";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

vi.mock("@/hooks/runner/use-runner-installed-fonts-query", () => ({
  useRunnerInstalledFontsQuery: () => ({ data: [] }),
}));

// An app that ships other values than today's: a reset follows what ships.
vi.mock("@/lib/themes/theme-library-operations", async (importOriginal) => {
  const original =
    await importOriginal<
      typeof import("@/lib/themes/theme-library-operations")
    >();
  return {
    ...original,
    EMPTY_THEME_LIBRARY: {
      ...original.EMPTY_THEME_LIBRARY,
      promptFontSize: 15,
      panelAnimationDuration: 120,
    },
  };
});

afterEach(cleanup);

it("resets the prompt size and the animation duration to what ships", async () => {
  useThemeLibraryStore.setState({
    promptFontSize: 20,
    panelAnimationDuration: 300,
  });
  render(
    <>
      <FontRows />
      <PanelAnimationRows />
    </>,
  );

  fireEvent.click(screen.getByRole("button", { name: "Reset prompt size" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Reset animation duration" }),
  );

  await waitFor(() => {
    expect(useThemeLibraryStore.getState()).toMatchObject({
      promptFontSize: 15,
      panelAnimationDuration: 120,
    });
  });
});

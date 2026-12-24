import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { APPEARANCE } from "@/components/settings/panels/appearance-settings.definitions";
import { ThemeGallery } from "@/components/settings/themes/theme-gallery";
import { ThemeProvider } from "@/providers/theme-provider";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

/**
 * A device whose colour scheme can change: the shared `matchMedia` stand-in
 * tells nobody when it does. The theme applier subscribes as it loads, so this
 * is in place before the imports.
 */
const device = vi.hoisted(() => {
  const standIn = window.matchMedia;
  const scheme = Object.assign(new EventTarget(), { matches: false });
  window.matchMedia = new Proxy(standIn, {
    apply: (target, self, [query]: [string]) =>
      query === "(prefers-color-scheme: dark)"
        ? scheme
        : Reflect.apply(target, self, [query]),
  });
  return {
    setDark: (dark: boolean): void => {
      scheme.matches = dark;
      scheme.dispatchEvent(new Event("change"));
    },
    restore: (): void => {
      window.matchMedia = standIn;
    },
  };
});

function resetStores(): void {
  window.localStorage.clear();
  useThemeLibraryStore.setState(useThemeLibraryStore.getInitialState(), true);
  useSettingsStore.setState({ theme: "light", themePreset: "neutral" });
}

function renderGallery(): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <ThemeProvider>
          <ThemeGallery />
        </ThemeProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

function press(name: string): void {
  fireEvent.click(screen.getByRole("button", { name }));
}

/** The labels over the two selects, as they read now. */
function labels(): ReadonlyArray<string | null> {
  return screen
    .getAllByText(/^(Light|Dark) theme/)
    .map((label) => label.textContent);
}

describe("the theme tiles", () => {
  beforeEach(resetStores);
  afterEach(() => {
    cleanup();
    act(() => device.setDark(false));
    resetStores();
  });
  afterAll(device.restore);

  it("says which theme is in use, in each mode and as the device changes", () => {
    const light = ["Light theme · Active", "Dark theme"];
    const dark = ["Light theme", "Dark theme · Active"];
    renderGallery();
    expect(labels()).toEqual(light);
    press("Dark");
    expect(labels()).toEqual(dark);
    press("Follow device");
    expect(labels()).toEqual(light);
    act(() => device.setDark(true));
    expect(labels()).toEqual(dark);
    press("Light");
    expect(labels()).toEqual(light);
  });

  it("opens a picture's own list, closes it again, and changes no choice", () => {
    const selected = { light: "traycer-green", dark: "github" };
    useSettingsStore.setState({ theme: "dark" });
    useThemeLibraryStore.setState({ selected });
    renderGallery();
    for (const mode of ["light", "dark"]) {
      press(`Choose the ${mode} theme`);
      expect(
        screen.getAllByRole("combobox").map((search) => search.ariaLabel),
      ).toEqual([`Search ${mode} themes`]);
      press(`Choose the ${mode} theme`);
      expect(screen.queryByRole("combobox")).toBeNull();
    }
    expect(useSettingsStore.getState().theme).toBe("dark");
    expect(useThemeLibraryStore.getState().selected).toEqual(selected);
  });

  it("is what a search for its theme lands on", () => {
    renderGallery();
    for (const { anchor, label } of [
      APPEARANCE.definitions.lightTheme,
      APPEARANCE.definitions.darkTheme,
    ]) {
      const tile = screen
        .getByRole("button", { name: label })
        .closest("[data-settings-anchor]");
      expect(tile?.getAttribute("data-settings-anchor")).toBe(anchor);
    }
  });
});

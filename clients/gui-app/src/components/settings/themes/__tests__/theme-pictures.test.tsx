import { useLayoutEffect, useRef, type ReactNode } from "react";
import { act, cleanup, render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeGallery } from "@/components/settings/themes/theme-gallery";
import { createThemeFromPreset } from "@/lib/themes/theme-library";
import { ThemeProvider } from "@/providers/theme-provider";
import { useLayoutStore } from "@/stores/layout/layout-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

const drawn = vi.hoisted(() => ({ light: 0, dark: 0 }));

vi.mock("@/components/layout-editor/inspector/app-miniature", () => ({
  AppMiniature: (): ReactNode => {
    const ref = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const scope = ref.current
        ?.closest("[data-theme-scope]")
        ?.getAttribute("data-theme-scope");
      if (scope === "light" || scope === "dark") drawn[scope] += 1;
    });
    return <div ref={ref} />;
  },
}));

function counts(): { readonly light: number; readonly dark: number } {
  return { light: drawn.light, dark: drawn.dark };
}

function reset(): void {
  drawn.light = 0;
  drawn.dark = 0;
  window.localStorage.clear();
  useThemeLibraryStore.setState(useThemeLibraryStore.getInitialState(), true);
  useSettingsStore.setState({ theme: "light", themePreset: "neutral" });
  useLayoutStore.setState(useLayoutStore.getInitialState(), true);
}

describe("the theme pictures", () => {
  beforeEach(reset);
  afterEach(() => {
    cleanup();
    reset();
  });

  it("draws again for a pick or a layout change, and not for a name or another preference", async () => {
    const saved = createThemeFromPreset("github", "light");
    expect(await useThemeLibraryStore.getState().saveTheme(saved)).toBe(true);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <ThemeProvider>
            <ThemeGallery />
          </ThemeProvider>
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const first = counts();
    expect(first.light).toBeGreaterThan(0);
    expect(first.dark).toBeGreaterThan(0);

    const draft = createThemeFromPreset("nord", "dark");
    act(() => {
      useThemeLibraryStore.getState().setDraft({ ...draft, name: "One" });
    });
    act(() => {
      useThemeLibraryStore.getState().setDraft({ ...draft, name: "Two" });
    });
    expect(counts()).toEqual(first);

    await act(async () => {
      expect(
        await useThemeLibraryStore
          .getState()
          .setAppearancePreference({ contrast: 120 }),
      ).toBe(true);
    });
    expect(useThemeLibraryStore.getState().themes[0]).not.toBe(saved);
    expect(counts()).toEqual(first);

    await act(async () => {
      expect(
        await useThemeLibraryStore.getState().selectTheme("dark", "dracula"),
      ).toBe(true);
    });
    expect(counts()).toEqual({ light: first.light, dark: first.dark + 1 });

    act(() => {
      useLayoutStore.getState().applyPreset("compact");
    });
    expect(counts()).toEqual({ light: first.light + 1, dark: first.dark + 2 });
  });
});

import type { ReactNode } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { useTerminalTheme } from "@/lib/terminal-theme";
import { useTerminalThemeHint } from "@/lib/terminal-theme-hint";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { useThemeLibraryStore } from "@/stores/settings/theme-library-store";

const theme = {
  resolvedTheme: "dark",
  themePreset: DEFAULT_THEME_PRESET,
} as const;

function Dark({ children }: { readonly children: ReactNode }) {
  return <ResolvedThemeContext value={theme}>{children}</ResolvedThemeContext>;
}

function paint(foreground: string, background: string) {
  useThemeLibraryStore.getState().setDraft({
    id: "preview",
    name: "Preview",
    version: 1,
    appearance: theme.resolvedTheme,
    base: theme.themePreset,
    syntax: null,
    colors: { "term-foreground": foreground, "term-background": background },
  });
}

afterEach(() => {
  cleanup();
  useThemeLibraryStore.getState().cancelDraft();
});

for (const [name, usePalette] of [
  ["xterm palette", useTerminalTheme],
  ["terminal creation hint", useTerminalThemeHint],
] as const) {
  it(`updates the ${name} while editing colors in the same dark preset`, () => {
    paint("#eeeeee", "#112233");
    const { result } = renderHook(() => usePalette(), { wrapper: Dark });
    expect(result.current).toMatchObject({
      foreground: "#eeeeee",
      background: "#112233",
    });
    act(() => paint("#abcdef", "#123456"));
    const css = getComputedStyle(document.documentElement);
    expect(css.getPropertyValue("--term-foreground").trim()).toBe("#abcdef");
    expect(css.getPropertyValue("--term-background").trim()).toBe("#123456");
    expect(result.current).toMatchObject({
      foreground: "#abcdef",
      background: "#123456",
    });
  });
}

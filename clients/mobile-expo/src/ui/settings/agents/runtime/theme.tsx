import { useMemo, type ReactNode } from "react";
import { DEFAULT_THEME_PRESET } from "@/lib/theme-presets";
import { ResolvedThemeContext } from "@/providers/use-resolved-theme";
import { useAppearance } from "../../../appearance";

/** Tells the reference app's parts whether this app is light or dark. */
export function ReferenceTheme({ children }: { children: ReactNode }) {
  const { dark } = useAppearance();
  const value = useMemo(
    () => ({
      resolvedTheme: dark ? ("dark" as const) : ("light" as const),
      themePreset: DEFAULT_THEME_PRESET,
    }),
    [dark],
  );
  return (
    <ResolvedThemeContext.Provider value={value}>
      {children}
    </ResolvedThemeContext.Provider>
  );
}

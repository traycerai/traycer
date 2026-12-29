import { useMemo, useSyncExternalStore } from "react";
import type { ResolvedThemeContextValue } from "@/providers/use-resolved-theme";
import { getThemeRevision, subscribeResolvedTheme } from "@/lib/theme-applier";

// The same preset can acquire new colors. Cache the actual values read from
// the cascade for one application of that palette, including its first draw.
function paletteReader<T>(
  theme: ResolvedThemeContextValue | null,
  read: (doc: Document, theme: ResolvedThemeContextValue | null) => T,
) {
  let cached: { revision: number; value: T } | undefined;
  return () => {
    const revision = getThemeRevision();
    if (cached === undefined || cached.revision !== revision) {
      cached = { revision, value: read(document, theme) };
    }
    return cached.value;
  };
}

export function useTerminalPalette<T>(
  theme: ResolvedThemeContextValue | null,
  read: (doc: Document, theme: ResolvedThemeContextValue | null) => T,
): T {
  const snapshot = useMemo(() => paletteReader(theme, read), [theme, read]);
  return useSyncExternalStore(subscribeResolvedTheme, snapshot);
}

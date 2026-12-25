import { useCallback } from "react";
import { useAppearance } from "../../appearance";
import { seriesColor } from "../../settings/account/usageColors";

/** The kinds of work, which the usage palette does not hold. */
const KINDS: Readonly<
  Record<string, { readonly light: string; readonly dark: string }>
> = {
  "--work-kind-pull-request": { light: "#4a3aa7", dark: "#9085e9" },
  "--work-kind-review": { light: "#0f8a68", dark: "#199e70" },
  "--work-kind-artifact": { light: "#9d174d", dark: "#b83a6b" },
  "--work-kind-answer": { light: "#b87a00", dark: "#c98500" },
};

/** What a `var(--…)` of a series scale is in the app's theme. */
export function useSeriesColor(): (variable: string) => string {
  const { colors, dark } = useAppearance();
  return useCallback(
    (variable) => {
      const name = /--[a-z0-9-]+/.exec(variable)?.[0] ?? "";
      const kind = KINDS[name];
      return kind === undefined
        ? seriesColor(variable, dark, colors.muted)
        : kind[dark ? "dark" : "light"];
    },
    [colors, dark],
  );
}

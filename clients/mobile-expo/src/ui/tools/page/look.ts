import { useMemo } from "react";
import { useAppearance } from "../../appearance";
import type { Look } from "./types";

export function useLook(): Look {
  const { colors, dark } = useAppearance();
  return useMemo(
    () => ({
      dark,
      background: colors.background,
      text: colors.text,
      muted: colors.muted,
      fill: colors.fill,
      surface: colors.row,
      border: colors.border,
      primary: colors.primary,
      onPrimary: colors.onPrimary,
      accent: colors.accent,
      error: colors.error,
    }),
    [colors, dark],
  );
}

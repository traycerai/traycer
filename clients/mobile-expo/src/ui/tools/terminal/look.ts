import { useMemo } from "react";
import { useEffectiveTerminalFont } from "@/hooks/settings/use-effective-terminal-font";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { useAppearance } from "../../appearance";
import type { Look } from "./page/protocol";

const lightAnsi = {
  black: "#18181b",
  red: "#b91c1c",
  green: "#166534",
  yellow: "#854d0e",
  blue: "#1d4ed8",
  magenta: "#7e22ce",
  cyan: "#0e7490",
  white: "#71717a",
  brightBlack: "#52525b",
  brightRed: "#991b1b",
  brightGreen: "#15803d",
  brightYellow: "#a16207",
  brightBlue: "#1e40af",
  brightMagenta: "#6b21a8",
  brightCyan: "#155e75",
  brightWhite: "#d4d4d8",
};
const darkAnsi = {
  black: "#18181b",
  red: "#ef4444",
  green: "#22c55e",
  yellow: "#eab308",
  blue: "#3b82f6",
  magenta: "#a855f7",
  cyan: "#06b6d4",
  white: "#d4d4d8",
  brightBlack: "#52525b",
  brightRed: "#f87171",
  brightGreen: "#4ade80",
  brightYellow: "#facc15",
  brightBlue: "#60a5fa",
  brightMagenta: "#c084fc",
  brightCyan: "#22d3ee",
  brightWhite: "#fafafa",
};

export function useLook(): Look {
  const { colors, dark } = useAppearance();
  const { fontFamily, fontSize } = useEffectiveTerminalFont();
  const cursorStyle = useSettingsStore((s) => s.terminalCursorStyle);
  const cursorBlink = useSettingsStore((s) => s.terminalCursorBlink);
  return useMemo(
    () => ({
      fontFamily,
      fontSize,
      cursorStyle,
      cursorBlink,
      theme: {
        ...(dark ? darkAnsi : lightAnsi),
        background: colors.background,
        foreground: colors.text,
        cursor: colors.text,
        cursorAccent: colors.background,
        selectionBackground: colors.accent + "4d",
        scrollbarSliderBackground: colors.muted + "59",
        scrollbarSliderHoverBackground: colors.muted + "99",
        scrollbarSliderActiveBackground: colors.muted + "bf",
        overviewRulerBorder: "transparent",
      },
    }),
    [colors, dark, fontFamily, fontSize, cursorStyle, cursorBlink],
  );
}

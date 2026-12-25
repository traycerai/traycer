import { sandboxTheme, type SandboxTheme } from "@/lib/sandbox/theme-map";
import { useMemo } from "react";
import { useAppearance } from "../../../appearance";

interface Colors {
  readonly background: string;
  readonly text: string;
  readonly muted: string;
  readonly card: string;
  readonly surface: string;
  readonly border: string;
  readonly accent: string;
  readonly danger: string;
  readonly success: string;
  readonly notice: string;
}

/** The app's colours under the names the reference hands its pages. */
function tokens(colors: Colors, dark: boolean): Record<string, string> {
  return {
    "--background": colors.background,
    "--foreground": colors.text,
    "--muted-foreground": colors.muted,
    "--card": colors.card,
    "--muted": colors.surface,
    "--border": colors.border,
    "--input": colors.border,
    "--ring": colors.accent,
    "--destructive": colors.danger,
    "--success": colors.success,
    "--warning": colors.notice,
    "--info": colors.accent,
    "--radius": "10px",
    "--traycer-font-ui": "-apple-system, system-ui, sans-serif",
    "--traycer-font-mono": "ui-monospace, Menlo, monospace",
    "--term-ansi-blue": dark ? "#6cb2ff" : "#2563eb",
    "--term-ansi-green": dark ? "#7cca78" : "#248241",
    "--term-ansi-yellow": dark ? "#e9b64f" : "#a16207",
    "--term-ansi-magenta": dark ? "#d59bf6" : "#9333ea",
    "--term-ansi-cyan": dark ? "#5cc8d7" : "#0e7490",
    "--term-ansi-red": dark ? "#ff9691" : "#b42318",
  };
}

export function useSandboxTheme(): SandboxTheme {
  const { colors, dark } = useAppearance();
  return useMemo(() => {
    const values = tokens(colors, dark);
    return sandboxTheme(
      "page",
      dark ? "dark" : "light",
      (token) => values[token] ?? "",
    );
  }, [colors, dark]);
}

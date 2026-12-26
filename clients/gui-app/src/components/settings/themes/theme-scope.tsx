import type { CSSProperties, ReactNode } from "react";
import type { ThemeColors } from "@/lib/themes/theme-definition";

/**
 * Paints its subtree in one theme, whatever theme the window is in. The colour
 * utilities read a token from the nearest element that declares it, so the
 * theme's tokens on this one are enough, and `index.css` gives it the scheme
 * and the colours worked out from them.
 *
 * `dark:` styles still follow the window. A part drawn in here says its two
 * colours in one token instead (`light-dark()`).
 */
export function ThemeScope(props: {
  readonly appearance: "light" | "dark";
  readonly colors: ThemeColors;
  readonly children: ReactNode;
}): ReactNode {
  const tokens = Object.fromEntries(
    Object.entries(props.colors).map(([token, color]) => [`--${token}`, color]),
  ) as CSSProperties;
  return (
    <div
      data-theme-scope={props.appearance}
      // Text colour is inherited as a colour, not as the token behind it. The
      // corners are the picture's: the scope has a fill of its own.
      className="rounded text-foreground"
      style={tokens}
    >
      {props.children}
    </div>
  );
}

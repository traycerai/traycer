import { useAppearance } from "../../../appearance";
import type { Side } from "./Bubble";

/** The colours of what stands inside a bubble. */
export interface Ink {
  readonly text: string;
  readonly quiet: string;
  /** The bar beside a quote. */
  readonly line: string;
  /** Behind inline code and names. */
  readonly ground: string;
}

const LIGHT_ON_DARK = {
  quiet: "#ffffffb8",
  line: "#ffffff66",
  ground: "#ffffff24",
};

export function useInk(side: Side): Ink {
  const { colors, dark } = useAppearance();
  if (side === "sent") return { text: "#ffffff", ...LIGHT_ON_DARK };
  if (dark) return { text: colors.text, ...LIGHT_ON_DARK };
  return {
    text: colors.text,
    quiet: colors.muted,
    line: "#00000040",
    ground: "#00000012",
  };
}

import { useWindowDimensions, type TextStyle } from "react-native";
import {
  DEFAULT_CODE_FONT_SIZE,
  useSettingsStore,
} from "@/stores/settings/settings-store";
import { useAppearance } from "../../appearance";

/**
 * The ground the text stands on: the screen, a reply's bubble, a sent bubble.
 * `quiet` is the screen with secondary words, as for an agent's thinking.
 */
export type Tone = "plain" | "received" | "sent" | "quiet";
/** `document` has the larger headings of a page, `compact` suits a card. */
export type Size = "chat" | "document" | "compact";

export const MONO = "ui-monospace";
/** A match of a search, the same on every ground as in the system's apps. */
export const FOUND_STYLE = { backgroundColor: "#ffd60a", color: "#000000" };

interface Scale {
  readonly body: TextStyle;
  readonly code: { readonly fontSize: number; readonly lineHeight: number };
  readonly cell: TextStyle;
  readonly headings: readonly TextStyle[];
  /** Between two paragraphs, two list items, and above a heading. */
  readonly gap: number;
  readonly itemGap: number;
  readonly headingGap: readonly number[];
}

function heading(
  fontSize: number,
  lineHeight: number,
  fontWeight: TextStyle["fontWeight"],
): TextStyle {
  return { fontSize, lineHeight, fontWeight };
}

// Apple's text styles: body 17, callout 16, subheadline 15, footnote 13, and
// the title sizes for headings.
const SCALES: Record<Size, Scale> = {
  chat: {
    body: { fontSize: 17, lineHeight: 24 },
    code: { fontSize: 13, lineHeight: 19 },
    cell: { fontSize: 15, lineHeight: 20 },
    headings: [
      heading(22, 28, "700"),
      heading(20, 26, "700"),
      heading(18, 24, "600"),
      heading(17, 24, "600"),
      heading(15, 21, "600"),
      heading(13, 18, "600"),
    ],
    gap: 12,
    itemGap: 6,
    headingGap: [22, 20, 18, 16, 14, 14],
  },
  document: {
    body: { fontSize: 17, lineHeight: 25 },
    code: { fontSize: 13, lineHeight: 19 },
    cell: { fontSize: 15, lineHeight: 21 },
    headings: [
      heading(28, 34, "700"),
      heading(22, 28, "700"),
      heading(20, 25, "600"),
      heading(17, 24, "600"),
      heading(15, 21, "600"),
      heading(13, 18, "600"),
    ],
    gap: 14,
    itemGap: 7,
    headingGap: [30, 28, 22, 18, 16, 16],
  },
  compact: {
    body: { fontSize: 15, lineHeight: 21 },
    code: { fontSize: 12, lineHeight: 17 },
    cell: { fontSize: 13, lineHeight: 18 },
    headings: [
      heading(18, 24, "600"),
      heading(17, 22, "600"),
      heading(16, 21, "600"),
      heading(15, 21, "600"),
      heading(14, 19, "600"),
      heading(13, 18, "600"),
    ],
    gap: 9,
    itemGap: 4,
    headingGap: [16, 15, 14, 12, 11, 11],
  },
};

export interface Look extends Scale {
  readonly dark: boolean;
  readonly text: string;
  readonly muted: string;
  readonly link: string;
  readonly underline: boolean;
  /** The words of inline code, and the ground of code blocks and tables. */
  readonly inlineCode: string;
  readonly surface: string;
  readonly raised: string;
  readonly border: string;
  /** The words of a code block that have no colour of their own. */
  readonly codeText: string;
  /** Behind words a comment is about. */
  readonly comment: string;
  /** How much larger than its default size text is drawn on this phone. */
  readonly fontScale: number;
}

const looks = new Map<string, Look>();

/**
 * How much Apple's body text grows at a text size. React Native multiplies by
 * more at the five largest sizes: 61 points where Apple's own body has 53.
 */
function growth(fontScale: number): number {
  return fontScale <= 1.353 ? fontScale : 1.353 + (fontScale - 1.353) * 0.795;
}

function sized<Style extends { fontSize?: number; lineHeight?: number }>(
  style: Style,
  factor: number,
): Style {
  const { fontSize = 17, lineHeight = 24 } = style;
  return {
    ...style,
    fontSize: fontSize * factor,
    lineHeight: lineHeight * factor,
  };
}

/**
 * A heading for text that is drawn `scale` times as large. As Apple's title
 * sizes do, it stays a step above the body and does not grow by the same
 * factor: a page title would otherwise break inside its words.
 */
function headingFactor(style: TextStyle, body: TextStyle, scale: number) {
  const { fontSize = 17 } = style;
  const step = fontSize - (body.fontSize ?? 17);
  if (scale <= 1 || step <= 0) return 1;
  const drawn = step / Math.max(1, scale / 1.5);
  return (fontSize - step + drawn / scale) / fontSize;
}

/** Colours and sizes for one place. The same place gives the same object. */
export function useLook(tone: Tone, size: Size): Look {
  const { colors, dark } = useAppearance();
  const system = useWindowDimensions().fontScale;
  const fontScale = growth(system);
  const codeSize = useSettingsStore((state) => state.codeFontSize);
  const key = [colors.background, tone, size, fontScale, codeSize].join();
  const known = looks.get(key);
  if (known) return known;
  const inverse = tone === "sent";
  const onDark = dark || inverse;
  const scale = SCALES[size];
  // The setting is in the desktop app's sizes, so only its ratio counts here.
  const codeScale = codeSize / DEFAULT_CODE_FONT_SIZE;
  // What makes the system's factor come out as `fontScale`.
  const fit = fontScale / system;
  const look: Look = {
    ...scale,
    body: sized(scale.body, fit),
    cell: sized(scale.cell, fit),
    headings: scale.headings.map((style) =>
      sized(style, fit * headingFactor(style, scale.body, fontScale)),
    ),
    code: sized(
      {
        fontSize: Math.round(scale.code.fontSize * codeScale),
        lineHeight: Math.round(scale.code.lineHeight * codeScale),
      },
      fit,
    ),
    dark: onDark,
    fontScale,
    text: inverse ? "#ffffff" : tone === "quiet" ? colors.muted : colors.text,
    codeText: inverse ? "#ffffff" : colors.text,
    muted: inverse ? "#ffffffb8" : colors.muted,
    link: inverse ? "#ffffff" : colors.accent,
    underline: inverse,
    inlineCode: inverse ? "#ffe0b8" : dark ? "#e8b98a" : "#9a4a12",
    surface: inverse
      ? "#ffffff17"
      : tone === "received"
        ? dark
          ? "#ffffff0d"
          : "#ffffff"
        : colors.surface,
    raised: onDark ? "#ffffff0f" : "#0000000a",
    border: inverse
      ? "#ffffff30"
      : tone === "received"
        ? dark
          ? "#ffffff1c"
          : "#00000014"
        : colors.border,
    comment: colors.notice + "38",
  };
  if (looks.size > 24) looks.clear();
  looks.set(key, look);
  return look;
}

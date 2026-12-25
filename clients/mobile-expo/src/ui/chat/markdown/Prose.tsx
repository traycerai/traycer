import Feather from "@expo/vector-icons/Feather";
import * as Clipboard from "expo-clipboard";
import { memo, useMemo, type ComponentProps, type ReactNode } from "react";
import {
  ActionSheetIOS,
  Platform,
  Share,
  Text,
  type TextStyle,
} from "react-native";
import { artifactReferenceLabel } from "@/markdown/components/artifact-reference-label";
import { useMarkdownHost, type MarkdownHost } from "./host";
import { openable } from "./links";
import { markFound, useFindSearch } from "./find";
import { FOUND_STYLE, MONO, type Look } from "./look";
import {
  BOLD,
  CODE,
  COMMENTED,
  FOUND,
  ITALIC,
  LOWERED,
  RAISED,
  STRIKE,
  UNDERLINE,
  type Align,
  type Inline,
  type Mention,
} from "./types";

const INCOMPLETE = "streamdown:";

function sizeOf(base: TextStyle): number {
  return base.fontSize ?? 17;
}

const DECORATION = {
  [STRIKE]: "line-through",
  [UNDERLINE]: "underline",
  [STRIKE | UNDERLINE]: "underline line-through",
} as const;

export function runStyle(
  marks: number,
  look: Look,
  base: TextStyle,
): TextStyle {
  if (!marks) return {};
  const size = sizeOf(base);
  const line = marks & (STRIKE | UNDERLINE);
  return {
    ...(marks & ITALIC && { fontStyle: "italic" }),
    ...(line && { textDecorationLine: DECORATION[line] }),
    ...(marks & CODE && {
      fontFamily: MONO,
      fontSize: Math.round(size * 0.88),
      fontWeight: "500",
      color: look.inlineCode,
    }),
    ...(marks & BOLD && { fontWeight: "700" }),
    ...(marks & COMMENTED && { backgroundColor: look.comment }),
    ...(marks & FOUND && FOUND_STYLE),
    ...(marks & (RAISED | LOWERED) && { fontSize: Math.round(size * 0.72) }),
  };
}

const RAISED_DIGITS = "⁰¹²³⁴⁵⁶⁷⁸⁹";
const LOWERED_DIGITS = "₀₁₂₃₄₅₆₇₈₉";
/** Digits have real raised and lowered forms, which keep the line's rhythm. */
function shifted(text: string, marks: number): string | null {
  if (!(marks & (RAISED | LOWERED)) || !/^\d+$/.test(text)) return null;
  const digits = marks & RAISED ? RAISED_DIGITS : LOWERED_DIGITS;
  return text.replace(/\d/g, (digit) => digits[Number(digit)]);
}

function linkMenu(href: string, host: MarkdownHost) {
  if (Platform.OS !== "ios") return;
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: href.length > 120 ? href.slice(0, 119) + "…" : href,
      options: ["Open Link", "Copy Link", "Share…", "Cancel"],
      cancelButtonIndex: 3,
    },
    (index) => {
      if (index === 0) host.openLink(href);
      else if (index === 1) void Clipboard.setStringAsync(href);
      else if (index === 2) void Share.share({ url: href });
    },
  );
}

type IconName = ComponentProps<typeof Feather>["name"];
const MENTION_ICONS: Record<Mention["kind"], IconName> = {
  "artifact-path": "file-text",
  artifact: "file-text",
  agent: "message-square",
  chat: "message-square",
  task: "layers",
};

function MentionText({
  mention,
  text,
  look,
  base,
  style,
}: {
  mention: Mention;
  text: string;
  look: Look;
  base: TextStyle;
  style: TextStyle;
}) {
  const host = useMarkdownHost();
  const title = host.title(mention);
  const open = host.openMention;
  const written =
    mention.kind === "artifact-path"
      ? artifactReferenceLabel(mention.path, text)
      : text || (mention.kind === "chat" ? "Agent" : "");
  // An id that names nothing here is only an id.
  if (
    !open ||
    (mention.kind === "agent" && title === null) ||
    (mention.kind === "artifact-path" && !host.openFile)
  )
    return (
      <Text
        style={
          mention.kind === "agent" && mention.code
            ? [style, runStyle(CODE, look, base)]
            : style
        }
      >
        {title ?? written}
      </Text>
    );
  return (
    <Text
      accessibilityRole="link"
      onPress={() => open(mention)}
      style={[style, { color: look.link, fontWeight: "500" }]}
    >
      <Feather
        name={MENTION_ICONS[mention.kind]}
        size={Math.round(sizeOf(base) * 0.82)}
        color={look.link}
      />
      {"\u00a0" + (title ?? written)}
    </Text>
  );
}

function run(
  part: Extract<Inline, { kind: "text" }>,
  index: number,
  look: Look,
  base: TextStyle,
  host: MarkdownHost,
): ReactNode {
  const { href, marks } = part;
  const digits = shifted(part.text, marks);
  const text = digits ?? part.text;
  const style = runStyle(digits ? 0 : marks, look, base);
  if (href !== null) {
    const link = openable(href, host);
    const { url = null, open } = link ?? {};
    if (link || href.startsWith(INCOMPLETE))
      return (
        <Text
          key={index}
          accessibilityRole="link"
          onPress={open}
          onLongPress={url === null ? undefined : () => linkMenu(url, host)}
          style={[
            { color: look.link },
            look.underline && { textDecorationLine: "underline" },
            style,
            part.marks & CODE && !(part.marks & FOUND)
              ? { color: look.link }
              : undefined,
          ]}
        >
          {text}
        </Text>
      );
  }
  if (!marks || digits) return text;
  const { openThread } = host;
  const { thread } = part;
  return (
    <Text
      key={index}
      accessibilityRole={openThread && thread ? "button" : undefined}
      onPress={openThread && thread ? () => openThread(thread) : undefined}
      style={style}
    >
      {text}
    </Text>
  );
}

export function inlineChildren(
  inlines: readonly Inline[],
  look: Look,
  base: TextStyle,
  host: MarkdownHost,
): ReactNode {
  if (inlines.length === 1) {
    const [only] = inlines;
    if (only.kind === "text" && !only.marks && only.href === null)
      return only.text;
  }
  return inlines.map((part, index) =>
    part.kind === "mention" ? (
      <MentionText
        key={index}
        mention={part.mention}
        text={part.text}
        look={look}
        base={base}
        style={runStyle(part.marks, look, base)}
      />
    ) : (
      run(part, index, look, base, host)
    ),
  );
}

/** One paragraph, heading or table cell as a single native text. */
export const Prose = memo(function Prose({
  inlines,
  look,
  base,
  color,
  align,
  rtl,
  heading,
  selectable,
}: {
  inlines: readonly Inline[];
  look: Look;
  base: TextStyle;
  color: string;
  align: Align;
  rtl: boolean;
  heading: boolean;
  selectable: boolean;
}) {
  const host = useMarkdownHost();
  const search = useFindSearch();
  const shown = useMemo(() => markFound(inlines, search), [inlines, search]);
  return (
    <Text
      accessibilityRole={heading ? "header" : undefined}
      selectable={selectable}
      style={[
        base,
        { color },
        align && { textAlign: align },
        rtl && {
          writingDirection: "rtl",
          textAlign: align ?? "right",
        },
      ]}
    >
      {inlineChildren(shown, look, base, host)}
    </Text>
  );
});

import * as Clipboard from "expo-clipboard";
import { memo, use, useEffect, useMemo, useRef, useState } from "react";
import {
  FlatList,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { haptic, Symbol } from "../../parts";
import { useBar } from "../../shell/bar";
import { NavigatorContext } from "../../shell/navigator";
import {
  knownLines,
  requestHighlight,
  syntaxColor,
  type Line,
  type Span,
} from "./highlight";
import { foundPieces, useFindSearch } from "./find";
import { FOUND_STYLE, MONO, useLook, type Look, type Tone } from "./look";

// iOS draws one text as one picture, so its size on screen is its memory. A
// block in a reply is cut in both directions, and drawn a few lines at a time.
const SHOWN_LINES = 60;
const SHOWN_COLUMNS = 200;
const CHUNK = 15;
/** Where a line folds on its own screen, and the most one text holds there. */
const SCREEN_COLUMNS = 400;
const STREAMING_INTERVAL = 150;

function sameLine(line: Line | undefined, text: string): boolean {
  if (!line) return false;
  let at = 0;
  for (const span of line) {
    if (!text.startsWith(span.text, at)) return false;
    at += span.text.length;
  }
  return at === text.length;
}

/** The part of a block drawn in the reply, and how many lines it has. */
function excerpt(code: string): { text: string; total: number; cut: boolean } {
  const lines = code.split("\n");
  const total = lines.length;
  // A few lines over the limit are not worth a second screen.
  const long = total > SHOWN_LINES + 10;
  const wide = lines.some((line) => line.length > SHOWN_COLUMNS);
  if (!long && !wide) return { text: code, total, cut: false };
  const text = (long ? lines.slice(0, SHOWN_LINES) : lines)
    .map((line) =>
      line.length > SHOWN_COLUMNS ? line.slice(0, SHOWN_COLUMNS) + "…" : line,
    )
    .join("\n");
  return { text, total, cut: true };
}

/**
 * The lines of `code`, coloured as soon as there is an idle moment. Until then
 * each line keeps the colours it had, and a new line shows plain.
 */
function useHighlighted(
  code: string,
  language: string,
  streaming: boolean,
): readonly Line[] {
  const [coloured, setColoured] = useState<readonly Line[]>([]);
  const last = useRef(0);
  const known = useMemo(() => knownLines(code, language), [code, language]);
  useEffect(() => {
    if (known) return;
    let cancel: (() => void) | null = null;
    const wait = streaming
      ? Math.max(0, STREAMING_INTERVAL - (Date.now() - last.current))
      : 0;
    const timer = setTimeout(() => {
      last.current = Date.now();
      cancel = requestHighlight(code, language, setColoured);
    }, wait);
    return () => {
      clearTimeout(timer);
      cancel?.();
    };
  }, [code, known, language, streaming]);
  return useMemo(
    () =>
      known ??
      code
        .split("\n")
        .map((text, index): Line =>
          sameLine(coloured[index], text)
            ? coloured[index]
            : text
              ? [{ text, scope: null }]
              : [],
        ),
    [code, coloured, known],
  );
}

function sameLines(a: readonly Line[], b: readonly Line[]): boolean {
  return a.length === b.length && a.every((line, index) => line === b[index]);
}

const Chunk = memo(
  function Chunk({
    lines,
    look,
    selectable,
  }: {
    lines: readonly Line[];
    look: Look;
    selectable: boolean;
  }) {
    const search = useFindSearch();
    const spans: Span[] = [];
    lines.forEach((line, index) => {
      const parts: readonly Span[] = index
        ? [{ text: "\n", scope: null }, ...line]
        : line;
      for (const part of parts) {
        const before = spans.at(-1);
        if (before && (before.scope === part.scope || part.text === "\n"))
          spans[spans.length - 1] = {
            text: before.text + part.text,
            scope: before.scope,
          };
        else spans.push(part);
      }
    });
    const found = foundPieces(
      spans.map((span) => span.text),
      search,
    );
    return (
      <Text
        selectable={selectable}
        style={[styles.code, look.code, { color: look.codeText }]}
      >
        {spans.map((span, index) => {
          const color = syntaxColor(span.scope, look.dark);
          const pieces = found?.[index] ?? [{ text: span.text, found: false }];
          return pieces.map((piece, at) => {
            const text = piece.text.replace(/\t/g, "  ");
            return color || piece.found ? (
              <Text
                key={`${index}.${at}`}
                style={piece.found ? FOUND_STYLE : { color }}
              >
                {text}
              </Text>
            ) : (
              text
            );
          });
        })}
      </Text>
    );
  },
  (a, b) =>
    a.look === b.look &&
    a.selectable === b.selectable &&
    sameLines(a.lines, b.lines),
);

export function CopyButton({
  text,
  label,
  color,
}: {
  text: string;
  label: string;
  color: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={copied ? "Copied" : label}
      hitSlop={10}
      onPress={() => {
        void Clipboard.setStringAsync(text).then(() => {
          setCopied(true);
          haptic("success");
        });
      }}
      style={({ pressed }) => [styles.copy, pressed && { opacity: 0.5 }]}
    >
      <Symbol
        name={copied ? "checkmark" : "square.on.square"}
        size={14}
        color={color}
      />
    </Pressable>
  );
}

export const CodeBlock = memo(function CodeBlock({
  code,
  language,
  streaming,
  look,
  selectable,
}: {
  code: string;
  language: string;
  streaming: boolean;
  look: Look;
  selectable: boolean;
}) {
  const navigator = use(NavigatorContext);
  // Without a screen to push, the rest would be out of reach.
  const shown = useMemo(
    () => (navigator ? excerpt(code) : { text: code, total: 0, cut: false }),
    [code, navigator],
  );
  const lines = useHighlighted(shown.text, language, streaming);
  const chunks: (readonly Line[])[] = [];
  for (let at = 0; at < lines.length; at += CHUNK)
    chunks.push(lines.slice(at, at + CHUNK));
  // The language is still being written while no line of code has come.
  const label = streaming && !code ? "" : language || "text";
  return (
    <View
      style={[
        styles.frame,
        { backgroundColor: look.surface, borderColor: look.border },
      ]}
    >
      <View style={styles.head}>
        <Text
          numberOfLines={1}
          style={[styles.language, { color: look.muted }]}
        >
          {label}
        </Text>
        <CopyButton text={code} label="Copy code" color={look.muted} />
      </View>
      <ScrollView
        horizontal
        directionalLockEnabled
        nestedScrollEnabled
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.lines}
      >
        <View>
          {chunks.map((chunk, index) => (
            <Chunk
              key={index}
              lines={chunk}
              look={look}
              selectable={selectable}
            />
          ))}
        </View>
      </ScrollView>
      {navigator && shown.cut && (
        <ShowAll
          label={
            shown.total > 1
              ? `Show all ${shown.total.toLocaleString()} lines`
              : "Show the whole line"
          }
          look={look}
          onPress={() =>
            navigator.present({
              title: language || "Code",
              detents: "full",
              render: () => <CodeScreen code={code} language={language} />,
            })
          }
        />
      )}
    </View>
  );
});

export function ShowAll({
  label,
  look,
  onPress,
}: {
  label: string;
  look: Look;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [
        styles.more,
        { borderColor: look.border },
        pressed && { backgroundColor: look.raised },
      ]}
    >
      <Text style={[styles.moreText, { color: look.link }]}>{label}</Text>
      <Symbol
        name="arrow.up.left.and.arrow.down.right"
        size={12}
        color={look.link}
      />
    </Pressable>
  );
}

interface Row {
  /** `null` where a long line goes on. */
  readonly number: number | null;
  readonly line: Line;
}

/** Folds each long line into pieces a phone can draw. */
function foldLines(lines: readonly Line[]): readonly Row[] {
  return lines.flatMap((line, index): Row[] => {
    if (lengthOf(line) <= SCREEN_COLUMNS) return [{ number: index + 1, line }];
    const pieces: Span[][] = [[]];
    let room = SCREEN_COLUMNS;
    for (const span of line) {
      let text = span.text;
      while (text.length > room) {
        pieces[pieces.length - 1].push({ ...span, text: text.slice(0, room) });
        pieces.push([]);
        text = text.slice(room);
        room = SCREEN_COLUMNS;
      }
      pieces[pieces.length - 1].push({ ...span, text });
      room -= text.length;
    }
    return pieces.map((piece, at) => ({
      number: at === 0 ? index + 1 : null,
      line: piece,
    }));
  });
}

/** All of a long block on its own screen. Only the lines in view are drawn. */
export function CodeScreen({
  code,
  language,
}: {
  code: string;
  language: string;
}) {
  const look = useLook("plain", "chat");
  const lines = useHighlighted(code, language, false);
  const rows = useMemo(() => foldLines(lines), [lines]);
  const longest = useMemo(
    () => rows.reduce((most, row) => Math.max(most, lengthOf(row.line)), 0),
    [rows],
  );
  const [wrap, setWrap] = useState(longest > SHOWN_COLUMNS);
  useBar({
    title: `${lines.length.toLocaleString()} ${lines.length === 1 ? "line" : "lines"}`,
    right: [
      {
        label: wrap ? "Don’t wrap lines" : "Wrap lines",
        symbol: wrap ? "arrow.left.and.right" : "text.append",
        onPress: () => setWrap((value) => !value),
      },
      {
        label: "Copy code",
        symbol: "square.on.square",
        onPress: () => {
          void Clipboard.setStringAsync(code).then(() => haptic("success"));
        },
      },
    ],
  });
  const height = Math.ceil(look.code.lineHeight * look.fontScale);
  const digits = String(lines.length).length;
  // SF Mono is 0.6 em wide.
  const letter = look.code.fontSize * look.fontScale * 0.61;
  const list = (
    <FlatList
      key={String(wrap)}
      data={rows}
      keyExtractor={(_, index) => String(index)}
      getItemLayout={
        wrap
          ? undefined
          : (_, index) => ({ length: height, offset: height * index, index })
      }
      initialNumToRender={40}
      windowSize={5}
      style={
        wrap
          ? { flex: 1 }
          : { minWidth: "100%", width: (longest + digits + 3) * letter + 32 }
      }
      contentInsetAdjustmentBehavior="automatic"
      contentContainerStyle={styles.screen}
      renderItem={({ item }) => (
        <View style={[styles.line, !wrap && { height }]}>
          <Text
            style={[
              styles.code,
              look.code,
              styles.number,
              { width: (digits + 2) * letter, color: look.muted },
            ]}
          >
            {item.number ?? ""}
          </Text>
          <View style={styles.words}>
            <Chunk lines={[item.line]} look={look} selectable />
          </View>
        </View>
      )}
    />
  );
  return wrap ? (
    list
  ) : (
    <ScrollView
      horizontal
      directionalLockEnabled
      bounces={false}
      contentContainerStyle={{ minWidth: "100%" }}
    >
      {list}
    </ScrollView>
  );
}
function lengthOf(line: Line): number {
  return line.reduce((sum, span) => sum + span.text.length, 0);
}

/** A code block for any screen: the same one a reply shows. */
export function Code({
  code,
  language,
  tone,
}: {
  code: string;
  /** A fence's language or a name from `languageFor`; "" for plain text. */
  language: string;
  tone: Tone;
}) {
  return (
    <CodeBlock
      code={code}
      language={language}
      streaming={false}
      look={useLook(tone, "chat")}
      selectable={false}
    />
  );
}

const styles = StyleSheet.create({
  frame: {
    width: "100%",
    borderRadius: 12,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 36,
    paddingLeft: 14,
    paddingRight: 8,
  },
  language: { flex: 1, fontSize: 12, fontWeight: "500" },
  copy: {
    width: 32,
    height: 32,
    alignItems: "center",
    justifyContent: "center",
  },
  lines: { paddingHorizontal: 14, paddingBottom: 13, paddingTop: 1 },
  code: { fontFamily: MONO },
  more: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 7,
    minHeight: 44,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  moreText: { fontSize: 15, fontWeight: "500" },
  screen: { paddingVertical: 12 },
  words: { flexShrink: 1 },
  line: { flexDirection: "row", paddingHorizontal: 12 },
  number: { opacity: 0.6, paddingRight: 14, textAlign: "right" },
});

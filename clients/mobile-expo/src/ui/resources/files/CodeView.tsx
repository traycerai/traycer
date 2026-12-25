import {
  languageFor,
  requestHighlight,
  syntaxColor,
  type Span,
} from "../../chat/markdown/highlight";
import {
  createContext,
  memo,
  use,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import {
  Animated,
  FlatList,
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type GestureResponderEvent,
  type ListRenderItem,
  type ListViewToken,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { common, useAppearance } from "../../appearance";
import {
  chunkSpans,
  markSpans,
  type MarkedSpan,
  type Match,
  type TextSpan,
} from "./find";
import { TAB } from "./caret";
import { setCodeSize, useCodeSize } from "./preferences";

export const MONO = Platform.OS === "ios" ? "Menlo" : "monospace";
/** Menlo's advance width, as a share of its size. */
const ADVANCE = 0.603;
/** iOS draws each Text as one bitmap, and one this long still fits in it. */
const CHUNK = 400;
const LINE_LIMIT = 2_000;
const MORE_ROOM = 32;

export function lineHeightOf(size: number) {
  return Math.round(size * 1.5);
}
export function displayText(text: string) {
  return text.includes("\t") ? text.replaceAll("\t", TAB) : text;
}
export function gutterWidth(lastNumber: number, size: number) {
  return Math.ceil(
    Math.max(2, String(lastNumber).length) * size * ADVANCE + 18,
  );
}

/** Coloured lines, once they are ready. Plain text shows until then. */
export function useHighlight(
  code: string | null,
  path: string,
): readonly (readonly Span[])[] | null {
  const language = languageFor(path);
  const [done, setDone] = useState<{
    code: string;
    language: string | null;
    lines: readonly (readonly Span[])[];
  } | null>(null);
  useEffect(() => {
    if (code === null || language === null) return;
    return requestHighlight(code, language, (lines) =>
      setDone({ code, language, lines }),
    );
  }, [code, language]);
  return done?.code === code && done.language === language ? done.lines : null;
}

export function colorSpans(
  spans: readonly Span[] | undefined,
  text: string,
  dark: boolean,
): readonly TextSpan[] {
  return spans === undefined
    ? [{ text: displayText(text), color: undefined }]
    : spans.map((span) => ({
        text: displayText(span.text),
        color: syntaxColor(span.scope, dark),
      }));
}

export function SpanText({
  spans,
  matches,
  current,
  size,
  color,
  wrap,
}: {
  spans: readonly TextSpan[];
  matches: readonly Match[] | undefined;
  current: Match | null;
  size: number;
  color: string;
  wrap: boolean;
}) {
  const { colors } = useAppearance();
  const marked = matches
    ? markSpans(spans, matches, current)
    : spans.map((span) => ({ ...span, mark: null }));
  const length = spans.reduce((sum, span) => sum + span.text.length, 0);
  const type = { color, fontSize: size, lineHeight: lineHeightOf(size) };
  const more =
    length > LINE_LIMIT ? (
      <Text style={{ color: colors.muted }}>
        {` … ${(length - LINE_LIMIT).toLocaleString()} more characters`}
      </Text>
    ) : null;
  if (wrap || length <= CHUNK)
    return (
      <Text
        selectable
        allowFontScaling={false}
        numberOfLines={wrap ? undefined : 1}
        ellipsizeMode="clip"
        style={[styles.code, wrap && common.fill, type]}
      >
        <Marked
          spans={
            length > LINE_LIMIT
              ? chunkSpans(marked, LINE_LIMIT, LINE_LIMIT)[0]
              : marked
          }
        />
        {length === 0 ? " " : more}
      </Text>
    );
  const chunks = chunkSpans(marked, CHUNK, LINE_LIMIT);
  return (
    <View style={styles.chunks}>
      {chunks.map((chunk, index) => (
        <Text
          key={index}
          selectable
          allowFontScaling={false}
          numberOfLines={1}
          ellipsizeMode="clip"
          style={[styles.code, type]}
        >
          <Marked spans={chunk} />
          {index === chunks.length - 1 ? more : null}
        </Text>
      ))}
    </View>
  );
}

function Marked({ spans }: { spans: readonly MarkedSpan[] }) {
  const { dark } = useAppearance();
  return spans.map((span, index) => (
    <Text
      key={index}
      style={{
        color: span.mark === "current" ? "#171717" : span.color,
        backgroundColor:
          span.mark === "current"
            ? "#ffb224"
            : span.mark === "match"
              ? dark
                ? "#7a5a0f"
                : "#ffe5a3"
              : undefined,
      }}
    >
      {span.text}
    </Text>
  ));
}

/** Pinching changes the text size everywhere code is shown. */
export function PinchToSize({ children }: { children: ReactElement }) {
  const size = useCodeSize();
  const latest = useRef(size);
  const from = useRef(size);
  useEffect(() => {
    latest.current = size;
  }, [size]);
  // One gesture for the life of the view: replacing it would end a pinch.
  const [pinch] = useState(() =>
    Gesture.Pinch()
      .runOnJS(true)
      .onStart(() => {
        from.current = latest.current;
      })
      .onUpdate((event) => setCodeSize(from.current * event.scale)),
  );
  return <GestureDetector gesture={pinch}>{children}</GestureDetector>;
}

/** Told the line, from 1, and the character of it that were tapped. */
export type LineTap = (line: number, column: number) => void;

/** What a tap on a line of a file does. Null does nothing. */
export const LineTapContext = createContext<LineTap | null>(null);

/** A longer touch is for the system's copy menu. */
const TAP_MS = 400;
const LINE_END = 12;
let touchedAt = 0;

/** Lets a row of code be tapped. `edge` is what is drawn before its text. */
export function tapProps(
  onTap: ((column: number) => void) | null,
  edge: number,
  size: number,
  wrap: boolean,
) {
  if (onTap === null) return null;
  return {
    onStartShouldSetResponder: () => true,
    onResponderGrant: ({ nativeEvent }: GestureResponderEvent) => {
      touchedAt = nativeEvent.timestamp;
    },
    onResponderRelease: (event: GestureResponderEvent) => {
      const { currentTarget, nativeEvent } = event;
      const { pageX, pageY, timestamp } = nativeEvent;
      if (typeof currentTarget === "number" || timestamp - touchedAt > TAP_MS)
        return;
      const row = currentTarget.getBoundingClientRect();
      const advance = size * ADVANCE;
      const along = Math.max(
        0,
        Math.round((pageX - row.left - edge) / advance),
      );
      if (!wrap) return onTap(along);
      const height = lineHeightOf(size);
      const above = Math.min(
        Math.max(0, Math.floor((pageY - row.top) / height)),
        Math.round(row.height / height) - 1,
      );
      const across = Math.floor((row.width - edge - LINE_END) / advance);
      onTap(above * across + Math.min(along, across));
    },
  };
}

/** How far the lines are scrolled sideways. Null where they wrap. */
const Sideways = createContext<Animated.AnimatedInterpolation<number> | null>(
  null,
);

/** Stays at the left edge while the lines scroll sideways beneath it. */
export function Pinned({
  style,
  children,
}: {
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const x = use(Sideways);
  return (
    <Animated.View
      style={[
        styles.pinned,
        style,
        x !== null && { transform: [{ translateX: x }] },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/**
 * Lines of one height in a list that scrolls both ways, or wrapped lines in one
 * that scrolls down. Only the lines near the screen exist.
 */
export function LineList<T>({
  data,
  renderItem,
  keyOf,
  columns,
  gutter,
  wrap,
  header,
  empty,
  sticky,
  uniform,
  extraData,
  focus,
  onRefresh,
  onShown,
}: {
  data: readonly T[];
  renderItem: ListRenderItem<T>;
  keyOf: (item: T, index: number) => string;
  /** Characters in the longest line. */
  columns: number;
  gutter: number;
  wrap: boolean;
  header: ReactElement | null;
  empty: ReactElement | null;
  /** Rows that stay at the top until the next one arrives. */
  sticky: number[] | undefined;
  /** Every row is one line of code high, so none has to be measured. */
  uniform: boolean;
  extraData: unknown;
  /** The row to bring into view. A new object scrolls again. */
  focus: { row: number; column: number } | null;
  onRefresh: (() => void) | null;
  /** Told the first and last row on screen. Fixed for the list's life. */
  onShown: ((first: number, last: number) => void) | null;
}) {
  const { colors } = useAppearance();
  const size = useCodeSize();
  const list = useRef<FlatList<T>>(null);
  const across = useRef<ScrollViewInstance>(null);
  const { width } = useWindowDimensions();
  const height = lineHeightOf(size);
  const [{ onScroll, x }] = useState(() => {
    const offset = new Animated.Value(0);
    return {
      onScroll: Animated.event(
        [{ nativeEvent: { contentOffset: { x: offset } } }],
        { useNativeDriver: true },
      ),
      // The bounce at the left edge moves everything together.
      x: offset.interpolate({
        inputRange: [0, 1],
        outputRange: [0, 1],
        extrapolateLeft: "clamp",
      }),
    };
  });
  const [viewable] = useState(
    () =>
      onShown &&
      (({ viewableItems }: { viewableItems: ListViewToken[] }) => {
        const shown = viewableItems.flatMap((item) => item.index ?? []);
        if (shown.length) onShown(Math.min(...shown), Math.max(...shown));
      }),
  );
  const inner = Math.max(
    width,
    Math.ceil(
      gutter +
        (columns > LINE_LIMIT ? LINE_LIMIT + MORE_ROOM : columns) *
          size *
          ADVANCE +
        24,
    ),
  );
  useEffect(() => {
    if (!focus || focus.row < 0) return;
    list.current?.scrollToIndex({
      index: focus.row,
      viewPosition: 0.35,
      animated: false,
    });
    const x = gutter + focus.column * size * ADVANCE;
    across.current?.scrollTo({
      x: x > width * 0.7 ? x - width * 0.4 : 0,
      animated: false,
    });
  }, [focus]);
  const lines = (
    <FlatList
      ref={list}
      data={data}
      extraData={extraData}
      keyExtractor={keyOf}
      renderItem={renderItem}
      ListHeaderComponent={header ?? undefined}
      ListEmptyComponent={empty ?? undefined}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      initialNumToRender={50}
      maxToRenderPerBatch={60}
      windowSize={9}
      refreshing={false}
      onRefresh={onRefresh ?? undefined}
      stickyHeaderIndices={sticky}
      onViewableItemsChanged={viewable ?? undefined}
      contentContainerStyle={styles.content}
      style={wrap ? common.fill : { width: inner }}
      getItemLayout={
        wrap || header || !uniform
          ? undefined
          : (_items, index) => ({
              length: height,
              offset: height * index,
              index,
            })
      }
      onScrollToIndexFailed={({ index, averageItemLength }) => {
        list.current?.scrollToOffset({
          offset: index * averageItemLength,
          animated: false,
        });
        setTimeout(
          () =>
            list.current?.scrollToIndex({
              index,
              viewPosition: 0.35,
              animated: false,
            }),
          80,
        );
      }}
    />
  );
  return (
    <PinchToSize>
      <View style={[common.fill, { backgroundColor: colors.background }]}>
        <Sideways value={wrap ? null : x}>
          {wrap ? (
            lines
          ) : (
            <Animated.ScrollView
              ref={across}
              horizontal
              directionalLockEnabled
              onScroll={onScroll}
              scrollEventThrottle={16}
              style={common.fill}
              contentContainerStyle={{ width: inner }}
            >
              {lines}
            </Animated.ScrollView>
          )}
        </Sideways>
      </View>
    </PinchToSize>
  );
}

const CodeLine = memo(function CodeLine({
  text,
  spans,
  number,
  gutter,
  size,
  wrap,
  matches,
  current,
}: {
  text: string;
  spans: readonly Span[] | undefined;
  number: number;
  gutter: number;
  size: number;
  wrap: boolean;
  matches: readonly Match[] | undefined;
  current: Match | null;
}) {
  const { colors, dark } = useAppearance();
  const onLine = use(LineTapContext);
  return (
    <View
      style={styles.line}
      {...tapProps(
        onLine && ((column) => onLine(number, column)),
        gutter,
        size,
        wrap,
      )}
    >
      <Pinned style={{ backgroundColor: colors.background }}>
        <LineNumber value={number} width={gutter} size={size} />
      </Pinned>
      <SpanText
        spans={colorSpans(spans, text, dark)}
        matches={matches}
        current={current}
        size={size}
        color={colors.text}
        wrap={wrap}
      />
    </View>
  );
});

export function LineNumber({
  value,
  width,
  size,
}: {
  value: number | null;
  width: number;
  size: number;
}): ReactNode {
  const { colors } = useAppearance();
  return (
    <Text
      allowFontScaling={false}
      accessibilityElementsHidden
      importantForAccessibility="no"
      style={[
        styles.code,
        styles.number,
        {
          width,
          color: colors.muted,
          fontSize: size,
          lineHeight: lineHeightOf(size),
        },
      ]}
    >
      {value ?? ""}
    </Text>
  );
}

export function CodeView({
  lines,
  highlighted,
  wrap,
  matches,
  current,
  focus,
  header,
  onRefresh,
}: {
  /** The text by line, with tabs as they will be drawn. */
  lines: readonly string[];
  highlighted: readonly (readonly Span[])[] | null;
  wrap: boolean;
  matches: ReadonlyMap<number, readonly Match[]>;
  current: Match | null;
  focus: { row: number; column: number } | null;
  header: ReactElement | null;
  onRefresh: () => void;
}) {
  const size = useCodeSize();
  const gutter = gutterWidth(lines.length, size);
  const columns = useMemo(
    () => lines.reduce((most, line) => Math.max(most, line.length), 0),
    [lines],
  );
  return (
    <LineList
      data={lines}
      keyOf={(_line, index) => String(index)}
      columns={columns}
      gutter={gutter}
      wrap={wrap}
      header={header}
      empty={null}
      sticky={undefined}
      uniform
      focus={focus}
      onRefresh={onRefresh}
      onShown={null}
      extraData={[highlighted, size, wrap, matches, current]}
      renderItem={({ item, index }) => (
        <CodeLine
          text={item}
          spans={highlighted?.[index]}
          number={index + 1}
          gutter={gutter}
          size={size}
          wrap={wrap}
          matches={matches.get(index)}
          current={current?.line === index ? current : null}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 8, paddingBottom: 40 },
  line: { flexDirection: "row", paddingRight: LINE_END },
  pinned: { zIndex: 1 },
  code: { fontFamily: MONO },
  chunks: { flexDirection: "row" },
  number: {
    textAlign: "right",
    paddingRight: 12,
    fontVariant: ["tabular-nums"],
  },
});

import { useCallback, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useAppearance } from "../../appearance";
import { AppText, IconButton, SearchField } from "../../parts";
import { findMatches, matchesByLine, MATCH_LIMIT, type Match } from "./find";

const NO_MATCHES: readonly Match[] = [];

/** The state behind "Find" in a file or a diff. */
export function useFind(lines: readonly string[]): Find {
  return useFindIn(useCallback(() => lines, [lines]));
}

/**
 * `useFind` for text that takes work to make: `read` is called only while the
 * bar is open, and again when it is another function.
 */
export function useFindIn(read: () => readonly string[]): Find {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const lines = useMemo(() => (open ? read() : []), [open, read]);
  const matches = useMemo(
    () => (query === "" ? NO_MATCHES : findMatches(lines, query)),
    [lines, query],
  );
  const byLine = useMemo(() => matchesByLine(matches), [matches]);
  const current: Match | null = matches.length
    ? matches[Math.min(index, matches.length - 1)]
    : null;
  return {
    open,
    query,
    matches,
    byLine,
    current,
    position: matches.length ? Math.min(index, matches.length - 1) + 1 : 0,
    start: () => setOpen(true),
    stop: () => {
      setOpen(false);
      setQuery("");
      setIndex(0);
    },
    search: (text: string) => {
      setQuery(text);
      setIndex(0);
    },
    step: (by: 1 | -1) =>
      setIndex((at) =>
        matches.length ? (at + by + matches.length) % matches.length : 0,
      ),
  };
}
export interface Find {
  open: boolean;
  query: string;
  matches: readonly Match[];
  byLine: ReadonlyMap<number, readonly Match[]>;
  current: Match | null;
  /** From 1, or 0 without a match. */
  position: number;
  start: () => void;
  stop: () => void;
  search: (text: string) => void;
  step: (by: 1 | -1) => void;
}

export function FindBar({
  find,
  label,
  note,
}: {
  find: Find;
  label: string;
  /** What the find didn't look through. */
  note: string | null;
}) {
  const { colors } = useAppearance();
  const { bottom } = useSafeAreaInsets();
  const keyboard = useReanimatedKeyboardAnimation();
  // The bar takes the keyboard's room too, so the last lines stay in reach.
  const under = useAnimatedStyle(() => ({
    height: Math.max(8 - keyboard.height.get(), bottom),
  }));
  if (!find.open) return null;
  const total = find.matches.length;
  return (
    <View
      style={[
        styles.foot,
        { backgroundColor: colors.card, borderColor: colors.border },
      ]}
    >
      {note !== null && find.query !== "" && (
        <AppText kind="caption" tone="muted" style={styles.note}>
          {note}
        </AppText>
      )}
      <View style={styles.bar}>
        <View style={styles.field}>
          <SearchField
            autoFocus
            value={find.query}
            onChange={find.search}
            placeholder={label}
          />
        </View>
        {find.query !== "" && (
          <AppText
            kind="footnote"
            tone="muted"
            accessibilityLiveRegion="polite"
          >
            {total
              ? `${find.position} of ${total}${total === MATCH_LIMIT ? "+" : ""}`
              : "None"}
          </AppText>
        )}
        <IconButton
          symbol="chevron.up"
          label="Previous match"
          disabled={!total}
          onPress={() => find.step(-1)}
        />
        <IconButton
          symbol="chevron.down"
          label="Next match"
          disabled={!total}
          onPress={() => find.step(1)}
        />
        <IconButton symbol="xmark" label="Close find" onPress={find.stop} />
      </View>
      <Animated.View style={under} />
    </View>
  );
}

const styles = StyleSheet.create({
  foot: { paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth },
  bar: { flexDirection: "row", alignItems: "center", paddingLeft: 12 },
  note: { paddingHorizontal: 16, paddingBottom: 8 },
  field: { flex: 1, marginRight: 8 },
});

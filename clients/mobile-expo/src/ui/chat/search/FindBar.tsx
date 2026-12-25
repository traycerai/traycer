import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { useStore } from "zustand";
import { type, useAppearance } from "../../appearance";
import { AppText, haptic, IconButton, Symbol } from "../../parts";
import { Surface } from "../Chrome";
import { closeFind, findStore, type FindResult, type Toward } from "./store";

/** The field that searches the open chat, with its steps between matches. */
export function FindBar({ chatId }: { chatId: string }) {
  const { colors, dark } = useAppearance();
  const { query, matchCase, result, step } = useStore(findStore);
  const words = query.trim() === "" ? null : wordsOf(result);
  const none = result.count === 0;
  const go = (toward: Toward) => {
    haptic("selection");
    step(toward);
  };
  return (
    <View style={styles.bar} accessibilityRole="search">
      <Surface style={styles.field}>
        <Symbol name="magnifyingglass" size={15} color={colors.muted} />
        <TextInput
          accessibilityLabel="Find in chat"
          autoCapitalize="none"
          autoCorrect={false}
          autoFocus
          keyboardAppearance={dark ? "dark" : "light"}
          maxFontSizeMultiplier={1.4}
          onChangeText={(text) => findStore.setState({ query: text })}
          onSubmitEditing={() => step("older")}
          placeholder="Find in chat"
          placeholderTextColor={colors.muted}
          returnKeyType="search"
          submitBehavior="submit"
          style={[type.body, styles.input, { color: colors.text }]}
          value={query}
        />
        {words !== null && (
          <AppText
            kind="footnote"
            tone="muted"
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            accessibilityLiveRegion="polite"
            style={styles.count}
          >
            {words}
          </AppText>
        )}
        <Pressable
          accessibilityRole="switch"
          accessibilityLabel="Match case"
          accessibilityState={{ checked: matchCase }}
          hitSlop={8}
          onPress={() => {
            haptic("selection");
            findStore.setState({ matchCase: !matchCase });
          }}
          style={[
            styles.case,
            matchCase && { backgroundColor: colors.selected },
          ]}
        >
          <AppText
            kind="subhead"
            weight="600"
            tone={matchCase ? "accent" : "muted"}
            maxFontSizeMultiplier={1.3}
          >
            Aa
          </AppText>
        </Pressable>
      </Surface>
      <Surface style={styles.steps} interactive>
        <IconButton
          symbol="chevron.up"
          size={16}
          label="Older match"
          disabled={none}
          onPress={() => go("older")}
        />
        <IconButton
          symbol="chevron.down"
          size={16}
          label="Newer match"
          disabled={none}
          onPress={() => go("newer")}
        />
      </Surface>
      <Surface style={styles.close} interactive>
        <IconButton
          symbol="xmark"
          size={16}
          label="Close find"
          onPress={() => closeFind(chatId)}
        />
      </Surface>
    </View>
  );
}

function wordsOf({ at, count, more, searching }: FindResult): string {
  if (count === 0) return searching || more ? "Searching…" : "No matches";
  const all = `${count}${more ? "+" : ""}`;
  return at === null ? all : `${at} of ${all}`;
}

const styles = StyleSheet.create({
  bar: { flex: 1, flexDirection: "row", alignItems: "center", gap: 7 },
  field: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 48,
    borderRadius: 24,
    paddingLeft: 14,
    paddingRight: 8,
  },
  input: { flex: 1, paddingVertical: 8 },
  case: { borderRadius: 8, paddingHorizontal: 5, paddingVertical: 3 },
  count: { fontVariant: ["tabular-nums"] },
  steps: { flexDirection: "row", borderRadius: 22 },
  close: { borderRadius: 22 },
});

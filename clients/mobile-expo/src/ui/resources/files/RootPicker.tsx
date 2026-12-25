import { useEffect, useState, useSyncExternalStore } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { useAppearance } from "../../appearance";
import { AppText, EmptyState, haptic, Row, Symbol } from "../../parts";
import { useBar } from "../../shell/bar";
import { useNavigator } from "../../shell/navigator";
import type { CountSource } from "../diff/folder-counts";
import {
  matchRoots,
  rootLabel,
  rootStateLabel,
  rootUsable,
  type Root,
} from "./roots";

/** The folder a page shows. A tap opens the list of the task's folders. */
export function RootButton({
  roots,
  root,
  counts,
  onSelect,
}: {
  roots: readonly Root[];
  root: Root;
  counts: CountSource;
  onSelect: (root: Root) => void;
}) {
  const { colors } = useAppearance();
  const navigator = useNavigator();
  const known = useSyncExternalStore(counts.subscribe, counts.get);
  const count = known.get(root.path) ?? 0;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Folder, ${rootLabel(root)}`}
      accessibilityHint="Opens the list of folders"
      onPress={() =>
        navigator.present({
          title: "Folders",
          detents: "half",
          render: () => (
            <RootList
              roots={roots}
              selected={root.path}
              counts={counts}
              onSelect={onSelect}
            />
          ),
        })
      }
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: pressed ? colors.selected : colors.row },
      ]}
    >
      <Symbol
        name={root.isGitRepo ? "arrow.triangle.branch" : "folder"}
        size={17}
        color={colors.muted}
      />
      <View style={styles.words}>
        <AppText kind="subhead" weight="600" numberOfLines={1}>
          {rootLabel(root)}
        </AppText>
        <AppText
          kind="caption"
          tone="muted"
          numberOfLines={1}
          ellipsizeMode="head"
        >
          {root.path}
        </AppText>
      </View>
      {count > 0 && (
        <AppText kind="footnote" tone="muted">
          {count}
        </AppText>
      )}
      <Symbol name="chevron.up.chevron.down" size={13} color={colors.muted} />
    </Pressable>
  );
}

function RootList({
  roots,
  selected,
  counts,
  onSelect,
}: {
  roots: readonly Root[];
  selected: string;
  counts: CountSource;
  onSelect: (root: Root) => void;
}) {
  const navigator = useNavigator();
  const [query, setQuery] = useState("");
  const known = useSyncExternalStore(counts.subscribe, counts.get);
  useEffect(
    () => counts.ask(roots.filter(rootUsable).map(({ path }) => path)),
    [counts, roots],
  );
  useBar({
    search:
      roots.length > 6
        ? { placeholder: "Search folders", onChange: setQuery }
        : undefined,
  });
  return (
    <FlatList
      data={matchRoots(roots, query)}
      extraData={known}
      keyExtractor={(root) => root.path}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      ListEmptyComponent={
        <EmptyState symbol="folder" title="No folders found." />
      }
      renderItem={({ item }) => {
        const count = known.get(item.path) ?? 0;
        return (
          <Row
            symbol={item.isGitRepo ? "arrow.triangle.branch" : "folder"}
            title={rootLabel(item)}
            subtitle={item.path}
            value={
              rootStateLabel[item.state] ?? (count ? String(count) : undefined)
            }
            disabled={!rootUsable(item)}
            trailing={item.path === selected ? "check" : undefined}
            onPress={() => {
              haptic("selection");
              onSelect(item);
              navigator.back();
            }}
          />
        );
      }}
    />
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: 16,
    paddingHorizontal: 14,
    minHeight: 52,
    borderRadius: 16,
    borderCurve: "continuous",
  },
  words: { flex: 1 },
});

import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { AppText, IconButton, SearchField } from "../../parts";

export interface Found {
  index: number;
  total: number;
}

/** Find in terminal text. An empty query ends the search. */
export function FindBar({
  placeholder,
  found,
  search,
  step,
  close,
}: {
  placeholder: string;
  found: Found | null;
  search: (query: string) => void;
  step: (query: string, forward: boolean) => void;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  useEffect(() => () => search(""), []);
  const total = query ? (found?.total ?? 0) : 0;
  return (
    <View style={styles.bar}>
      <SearchField
        autoFocus
        placeholder={placeholder}
        value={query}
        onChange={(text) => {
          setQuery(text);
          search(text);
        }}
        style={{ flex: 1 }}
      />
      {!!query && (
        <AppText kind="footnote" tone="muted" accessibilityLiveRegion="polite">
          {total === 0
            ? "None"
            : found && found.index >= 0
              ? `${found.index + 1} of ${total}`
              : `${total}`}
        </AppText>
      )}
      <IconButton
        symbol="chevron.up"
        label="Previous match"
        disabled={total === 0}
        onPress={() => step(query, false)}
      />
      <IconButton
        symbol="chevron.down"
        label="Next match"
        disabled={total === 0}
        onPress={() => step(query, true)}
      />
      <IconButton label="Done" onPress={close} />
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    paddingRight: 6,
    paddingTop: 6,
  },
});

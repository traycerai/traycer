import { useMemo, useState } from "react";
import { FlatList, StyleSheet, Text, View } from "react-native";
import { SymbolView, type SFSymbol } from "expo-symbols";
import { useAppearance } from "../../ui/appearance";
import {
  Card,
  Group,
  Note,
  Row,
  useListProps,
} from "../../ui/settings/controls";
import { copyText } from "../clipboard";
import { shareText } from "../files";
import { readRecord, type Entry, type EntryKind } from "./record";
import { wholeReport } from "./report";

const symbols: Readonly<Record<EntryKind, SFSymbol>> = {
  launch: "power",
  step: "circle",
  warning: "exclamationmark.circle",
  failure: "exclamationmark.triangle.fill",
};

const time = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

function EntryRow({
  entry,
  first,
  last,
}: {
  readonly entry: Entry;
  readonly first: boolean;
  readonly last: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <Card first={first} last={last}>
      <View style={styles.entry} accessible>
        <SymbolView
          name={symbols[entry.kind]}
          size={14}
          tintColor={entry.kind === "failure" ? colors.danger : colors.muted}
          style={styles.symbol}
        />
        <View style={styles.words}>
          <Text selectable style={[styles.text, { color: colors.text }]}>
            {entry.text}
          </Text>
          <Text style={[styles.time, { color: colors.muted }]}>
            {time.format(new Date(entry.at))}
          </Text>
        </View>
      </View>
    </Card>
  );
}

export function DiagnosticsPage() {
  const list = useListProps();
  const entries = useMemo(() => [...readRecord()].reverse(), []);
  const [said, setSaid] = useState<string | null>(null);
  return (
    <FlatList
      {...list}
      data={entries}
      keyExtractor={(entry, index) => `${entry.at}/${index}`}
      ListHeaderComponent={
        <View style={styles.header}>
          <Group footer="What went wrong on this phone and how signing in and connecting went. It stays here until you copy or share it. Signing out deletes it.">
            <Row
              label="Copy"
              symbol="doc.on.doc"
              value={said ?? undefined}
              chevron={false}
              onPress={() => {
                copyText(wholeReport()).then(
                  () => setSaid("Copied"),
                  () => setSaid("Couldn’t copy"),
                );
              }}
            />
            <Row
              label="Share"
              symbol="square.and.arrow.up"
              chevron={false}
              onPress={() => {
                shareText({
                  name: "Traycer Lab diagnostics.txt",
                  text: wholeReport(),
                }).catch(() => setSaid("Couldn’t share"));
              }}
            />
          </Group>
        </View>
      }
      ListEmptyComponent={<Note>Nothing recorded yet.</Note>}
      renderItem={({ item, index }) => (
        <EntryRow
          entry={item}
          first={index === 0}
          last={index === entries.length - 1}
        />
      )}
    />
  );
}

const styles = StyleSheet.create({
  header: { paddingBottom: 24 },
  entry: {
    flexDirection: "row",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 10,
  },
  symbol: { marginTop: 3 },
  words: { flex: 1, gap: 2 },
  text: { fontSize: 15, lineHeight: 20 },
  time: { fontSize: 13, fontVariant: ["tabular-nums"] },
});

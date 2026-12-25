import { selectionAsync } from "expo-haptics";
import { useContext, useEffect, useRef, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  type ScrollViewInstance,
} from "react-native";
import { CollectContext, useCollector, type Entry } from "../collect";
import { useWholeRows } from "../content";
import { usePalette } from "../context";

/** Tabs too many or too long for a segmented control: a line of them to swipe. */
export function Pills({
  label,
  entries,
  onPick,
}: {
  label: string | undefined;
  entries: readonly Entry[];
  onPick: (entry: Entry) => void;
}) {
  const { colors } = usePalette();
  const scroll = useRef<ScrollViewInstance>(null);
  const starts = useRef(new Map<string | null, number>());
  const selected = entries.find((entry) => entry.selected)?.value ?? null;
  const reveal = (value: string | null) => {
    const x = starts.current.get(value);
    if (x !== undefined)
      scroll.current?.scrollTo({ x: Math.max(0, x - 48), animated: true });
  };
  useEffect(() => reveal(selected), [selected]);
  return (
    <ScrollView
      ref={scroll}
      horizontal
      accessibilityRole="tablist"
      accessibilityLabel={label}
      showsHorizontalScrollIndicator={false}
      style={{ marginHorizontal: -16, flexGrow: 0 }}
      contentContainerStyle={{ gap: 8, paddingHorizontal: 16 }}
    >
      {entries.map((entry) => (
        <Pressable
          key={entry.value}
          accessibilityRole="tab"
          accessibilityState={{
            selected: entry.selected,
            disabled: entry.disabled,
            busy: entry.busy,
          }}
          disabled={entry.disabled}
          onLayout={({ nativeEvent }) => {
            const first = !starts.current.has(entry.value);
            starts.current.set(entry.value, nativeEvent.layout.x);
            if (first && entry.selected) reveal(entry.value);
          }}
          onPress={() => {
            if (entry.selected) return;
            void selectionAsync();
            onPick(entry);
          }}
          style={{
            minHeight: 36,
            justifyContent: "center",
            paddingHorizontal: 15,
            borderRadius: 18,
            backgroundColor: entry.selected ? colors.primary : colors.fill,
            opacity: entry.disabled ? 0.45 : 1,
          }}
        >
          <Text
            style={{
              color: entry.selected ? colors.onPrimary : colors.text,
              fontSize: 15,
              fontWeight: "500",
            }}
          >
            {entry.title}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}

/** A page's column of tabs beside its content, as a strip above it. */
export function TabStrip({
  label,
  children,
}: {
  label: string | undefined;
  children: ReactNode;
}) {
  const { collector, entries } = useCollector();
  useWholeRows();
  if (useContext(CollectContext) !== null) return null;
  return (
    <>
      <CollectContext.Provider value={collector}>
        {children}
      </CollectContext.Provider>
      {entries.length > 1 && (
        <Pills
          label={label}
          entries={entries}
          onPick={(entry) => collector.press(entry)}
        />
      )}
    </>
  );
}

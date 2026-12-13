import Feather from "@expo/vector-icons/Feather";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";
import {
  FlatList,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Action, Loading, common, useAppearance } from "../appearance";
import { Markdown } from "../chat/Markdown";
import { Button, Search as SearchField, type Icon } from "../parts";
import type { Live } from "./read";

export function Empty({ text, retry }: { text: string; retry?: () => void }) {
  const { colors } = useAppearance();
  return (
    <View style={common.center}>
      <Text style={[common.body, { color: colors.muted }]}>{text}</Text>
      {retry && <Action label="Retry" onPress={retry} />}
    </View>
  );
}

// Each screen keys its read by the selected record or search. A late answer
// from a previous selection must never populate the new page.
export function Read<T>({
  remote,
  load,
  children,
}: {
  remote: Live | null;
  load: (source: Live | null) => Promise<T>;
  children: (result: T, refresh: () => void) => ReactNode;
}) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ data: T } | "error" | null>(null);
  const run = useEffectEvent(load);
  useEffect(() => {
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort();
    remote?.signal.addEventListener("abort", cancel);
    if (remote?.signal.aborted) cancel();
    if (!lifetime.signal.aborted) {
      void run(remote && { ...remote, signal: lifetime.signal }).then(
        (data) => {
          if (!lifetime.signal.aborted) setResult({ data });
        },
        () => {
          if (!lifetime.signal.aborted) setResult("error");
        },
      );
    }
    return () => {
      remote?.signal.removeEventListener("abort", cancel);
      cancel();
    };
  }, [remote, attempt]);
  function refresh() {
    setResult(null);
    setAttempt((n) => n + 1);
  }
  if (result === null) return <Loading label="Loading…" />;
  if (result === "error")
    return (
      <Empty text="Couldn’t load this on your computer." retry={refresh} />
    );
  return children(result.data, refresh);
}

export function Row({
  icon,
  label,
  description,
  tail,
  onPress,
  depth,
  active,
}: {
  icon: Icon;
  label: string;
  description?: string;
  tail?: ReactNode;
  onPress?: () => void;
  depth?: number;
  active?: boolean;
}) {
  const { colors } = useAppearance();
  return (
    <Pressable
      disabled={!onPress}
      accessibilityRole={onPress ? "button" : undefined}
      accessibilityState={
        active === undefined ? undefined : { selected: active }
      }
      onPress={onPress}
      style={({ pressed }) => [
        s.row,
        {
          paddingLeft: 14 + Math.min(9, depth ?? 0) * 16,
          backgroundColor: pressed || active ? colors.sent : undefined,
        },
      ]}
    >
      <Feather
        name={icon}
        size={17}
        color={active ? colors.primary : colors.muted}
      />
      <View style={common.fill}>
        <Text
          numberOfLines={2}
          style={{
            fontSize: 15,
            color: colors.text,
            fontWeight: active ? "600" : "400",
          }}
        >
          {label}
        </Text>
        {!!description && (
          <Text
            numberOfLines={2}
            style={{ fontSize: 13, marginTop: 3, color: colors.muted }}
          >
            {description}
          </Text>
        )}
      </View>
      {tail}
    </Pressable>
  );
}
export function Tool({
  icon,
  label,
  onPress,
  active,
}: {
  icon: Icon;
  label: string;
  onPress: () => void;
  active?: boolean;
}) {
  const { colors } = useAppearance();
  if (active === undefined)
    return <Button icon={icon} label={label} onPress={onPress} />;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active }}
      onPress={onPress}
      style={({ pressed }) => [common.action, pressed && common.pressed]}
    >
      <Feather
        name={icon}
        size={18}
        color={active ? colors.primary : colors.muted}
      />
    </Pressable>
  );
}
export function Bar({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <View style={[s.bar, { borderColor: colors.border }]}>{children}</View>
  );
}
export function Detail({
  title,
  back,
  children,
  actions,
}: {
  title: string;
  back: () => void;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const { colors } = useAppearance();
  return (
    <View style={common.fill}>
      <Bar>
        <Tool icon="chevron-left" label="Back to list" onPress={back} />
        <Text
          accessibilityRole="header"
          style={[
            common.fill,
            { fontSize: 15, color: colors.text, fontWeight: "600" },
          ]}
          numberOfLines={1}
          ellipsizeMode="middle"
        >
          {title}
        </Text>
        {actions}
      </Bar>
      {children}
    </View>
  );
}
export function Search({
  value,
  set,
  placeholder,
}: {
  value: string;
  set: (value: string) => void;
  placeholder: string;
}) {
  return (
    <View style={common.fill}>
      <SearchField value={value} change={set} placeholder={placeholder} />
    </View>
  );
}
export function Note({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <Text selectable style={[s.note, { color: colors.muted }]}>
      {children}
    </Text>
  );
}
export function Heading({ children }: { children: ReactNode }) {
  const { colors } = useAppearance();
  return (
    <Text
      accessibilityRole="header"
      style={[s.heading, { color: colors.text }]}
    >
      {children}
    </Text>
  );
}
export function Choices<T extends string>({
  items,
  value,
  onSelect,
}: {
  items: readonly T[];
  value: T;
  onSelect: (v: T) => void;
}) {
  const { colors } = useAppearance();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={{ flexGrow: 0 }}
      contentContainerStyle={{ paddingHorizontal: 10, gap: 4 }}
    >
      {items.map((item) => (
        <Pressable
          key={item}
          accessibilityRole="button"
          accessibilityState={{ selected: item === value }}
          onPress={() => onSelect(item)}
          style={common.action}
        >
          <Text
            style={{
              paddingHorizontal: 10,
              paddingVertical: 6,
              borderRadius: 8,
              overflow: "hidden",
              color: item === value ? colors.text : colors.muted,
              backgroundColor: item === value ? colors.sent : undefined,
              fontWeight: item === value ? "600" : "400",
            }}
          >
            {item}
          </Text>
        </Pressable>
      ))}
    </ScrollView>
  );
}
export function Counts({
  added,
  removed,
}: {
  added: number | null;
  removed: number | null;
}) {
  const { colors } = useAppearance();
  return (
    <Text style={{ fontVariant: ["tabular-nums"], fontSize: 13 }}>
      {added !== null && (
        <Text style={{ color: colors.success }}>+{added} </Text>
      )}
      {removed !== null && (
        <Text style={{ color: colors.error }}>−{removed}</Text>
      )}
    </Text>
  );
}

export function Code({
  content,
  diff,
  truncated,
}: {
  content: string;
  diff: boolean;
  truncated: boolean;
}) {
  const { colors } = useAppearance();
  const [query, setQuery] = useState("");
  const [find, setFind] = useState(false);
  const lines = content
    .split("\n")
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.toLowerCase().includes(query.toLowerCase()));
  return (
    <>
      <Bar>
        {find ? (
          <Search value={query} set={setQuery} placeholder="Find in file" />
        ) : (
          <View style={common.fill}>
            <Note>
              {truncated
                ? "Partial preview"
                : diff
                  ? "Unified diff"
                  : lines.length + " lines"}
            </Note>
          </View>
        )}
        <Tool
          icon={find ? "x" : "search"}
          label={find ? "Close search" : "Find in file"}
          onPress={() => {
            setFind(!find);
            setQuery("");
          }}
        />
      </Bar>
      <FlatList
        data={lines}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(item) => String(item.index)}
        style={common.fill}
        ListEmptyComponent={<Empty text="No matching lines." />}
        renderItem={({ item: { line, index } }) => {
          const add = diff && line.startsWith("+") && !line.startsWith("+++ ");
          const del = diff && line.startsWith("-") && !line.startsWith("--- ");
          const hunk = diff && line.startsWith("@@");
          return (
            <View
              style={{
                flexDirection: "row",
                backgroundColor: add
                  ? "#28a74520"
                  : del
                    ? "#d74d4820"
                    : hunk
                      ? colors.sent
                      : undefined,
              }}
            >
              {!diff && (
                <Text
                  style={[
                    s.code,
                    {
                      width: 55,
                      textAlign: "right",
                      paddingRight: 10,
                      color: colors.muted,
                    },
                  ]}
                >
                  {index + 1}
                </Text>
              )}
              <Text
                selectable
                style={[
                  s.code,
                  common.fill,
                  {
                    paddingHorizontal: diff ? 10 : 0,
                    color: add
                      ? colors.success
                      : del
                        ? colors.error
                        : hunk
                          ? colors.primary
                          : colors.text,
                  },
                ]}
              >
                {line || " "}
              </Text>
            </View>
          );
        }}
      />
    </>
  );
}
export function Prose({ text }: { text: string }) {
  return (
    <View style={{ paddingHorizontal: 16, paddingVertical: 14 }}>
      <Markdown text={text} />
    </View>
  );
}

const s = StyleSheet.create({
  row: {
    minHeight: 44,
    paddingRight: 14,
    paddingVertical: 8,
    flexDirection: "row",
    gap: 10,
    alignItems: "center",
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 4,
    minHeight: 46,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  note: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    fontSize: 13,
    lineHeight: 19,
  },
  heading: {
    fontSize: 15,
    fontWeight: "600",
    paddingHorizontal: 14,
    paddingTop: 16,
    paddingBottom: 8,
  },
  code: {
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontSize: 13,
    lineHeight: 20,
  },
});

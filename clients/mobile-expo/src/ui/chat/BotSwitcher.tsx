import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { Chat, ComputerClient, Task } from "../../client";
import { Action, common, useAppearance } from "../appearance";
import { Mascot } from "../Mascot";
import { sectionFor } from "../navigation";
import { Search } from "../parts";
import { Control, Glyph, selection } from "./Chrome";

export function BotSwitcher({
  computer,
  task,
  chat,
  recent,
  close,
  open,
  edit,
  create,
}: {
  computer: ComputerClient;
  task: Task;
  chat: Chat;
  recent: readonly Chat[];
  close: () => void;
  open: (chat: Chat) => void;
  edit: () => void;
  create: () => void;
}) {
  const { colors } = useAppearance();
  const { top, bottom } = useSafeAreaInsets();
  const [rows, setRows] = useState<readonly Chat[] | null>(null);
  const [query, filter] = useState("");
  const [attempt, retry] = useState(0);
  const [failed, fail] = useState(false);
  useEffect(() => {
    let current = true;
    void computer.chats(task.id).then(
      (items) => {
        if (current) setRows(items);
      },
      () => {
        if (current) fail(true);
      },
    );
    return () => {
      current = false;
    };
  }, [computer, task.id, attempt]);
  // Resolve the recently opened workers and threads against the same live list.
  const openIds = new Set(recent.map((item) => item.id));
  const active = rows?.filter((item) => !item.archived) ?? [];
  const bots = active.filter((item) => sectionFor(item) === "bots");
  const others = active.filter(
    (item) => openIds.has(item.id) && sectionFor(item) !== "bots",
  );
  const all = [...bots, ...others];
  const found = all.filter((item) =>
    item.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const showSearch = all.length > 6;
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      keyboardVerticalOffset={top}
      style={[styles.container, { marginBottom: bottom }]}
      pointerEvents="box-none"
    >
      <View
        style={[
          styles.menu,
          { backgroundColor: colors.card, borderColor: colors.border },
        ]}
      >
        {showSearch && (
          <Search placeholder="Search chats" value={query} change={filter} />
        )}
        {failed ? (
          <Action
            label="Try loading bots again"
            onPress={() => {
              fail(false);
              retry((n) => n + 1);
            }}
          />
        ) : rows === null ? (
          <ActivityIndicator
            style={styles.empty}
            accessibilityLabel="Loading bots"
            color={colors.muted}
          />
        ) : (
          <FlatList
            data={found}
            keyExtractor={(item) => item.id}
            keyboardShouldPersistTaps="handled"
            style={{ flexGrow: 0, flexShrink: 1 }}
            ListEmptyComponent={
              <Text style={[styles.empty, { color: colors.muted }]}>
                {query ? "No matches" : "No active bots"}
              </Text>
            }
            renderItem={({ item, index }) => {
              const selected = item.id === chat.id;
              const bot = sectionFor(item) === "bots";
              const previous = found[index - 1];
              return (
                <>
                  {!bot && (!previous || sectionFor(previous) === "bots") && (
                    <Text style={[styles.empty, { color: colors.muted }]}>
                      Other open chats
                    </Text>
                  )}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={item.title}
                    accessibilityState={{ selected }}
                    onPress={() => {
                      selection();
                      if (selected) close();
                      else open(item);
                    }}
                    style={({ pressed }) => [
                      styles.row,
                      (selected || pressed) && {
                        backgroundColor: colors.selected,
                      },
                    ]}
                  >
                    <Mascot chat={item} />
                    <Text
                      numberOfLines={2}
                      style={[
                        styles.label,
                        {
                          color: colors.text,
                          fontWeight: selected ? "600" : "400",
                        },
                      ]}
                    >
                      {item.title}
                    </Text>
                    {selected && (
                      <Glyph
                        name="checkmark"
                        fallback="check"
                        size={17}
                        color={colors.text}
                      />
                    )}
                  </Pressable>
                </>
              );
            }}
          />
        )}
        <View style={[styles.footer, { borderColor: colors.border }]}>
          <Pressable
            accessibilityRole="button"
            style={({ pressed }) => [
              styles.row,
              common.fill,
              pressed && common.pressed,
            ]}
            onPress={create}
          >
            <Glyph name="plus" fallback="plus" size={18} color={colors.text} />
            <Text
              numberOfLines={1}
              style={[styles.label, { color: colors.text }]}
            >
              New bot
            </Text>
          </Pressable>
          <Control
            label={chat.kind === "bot" ? "Bot settings" : "Rename chat"}
            symbol="gearshape"
            icon="settings"
            press={edit}
          />
        </View>
      </View>
    </KeyboardAvoidingView>
  );
}
const styles = StyleSheet.create({
  container: {
    flexShrink: 1,
    maxHeight: "80%",
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 5 },
    shadowRadius: 16,
    shadowOpacity: 0.18,
  },
  menu: {
    flexShrink: 1,
    padding: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 23,
    borderCurve: "continuous",
    overflow: "hidden",
    elevation: 6,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 3,
  },
  row: {
    flexDirection: "row",
    gap: 9,
    alignItems: "center",
    paddingHorizontal: 10,
    paddingVertical: 9,
    minHeight: 44,
    borderRadius: 16,
  },
  label: { fontSize: 15, letterSpacing: -0.2, flex: 1 },
  empty: { padding: 14, fontSize: 14 },
});

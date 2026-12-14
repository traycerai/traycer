import { useEffect, useState } from "react";
import {
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import type { Chat, ComputerClient, Task } from "../../client";
import { Action, common, Loading, useAppearance } from "../appearance";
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
    <Modal transparent visible animationType="fade" onRequestClose={close}>
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={common.fill}
      >
        <Pressable
          accessibilityLabel="Dismiss switcher"
          accessibilityRole="button"
          style={[StyleSheet.absoluteFill, { backgroundColor: "#0005" }]}
          onPress={close}
        />
        <SafeAreaView pointerEvents="box-none" style={common.fill}>
          <View
            accessibilityViewIsModal
            style={[
              styles.menu,
              { backgroundColor: colors.card, borderColor: colors.border },
            ]}
          >
            <View style={styles.head}>
              <Text
                accessibilityRole="header"
                style={[styles.title, { color: colors.text }]}
                numberOfLines={2}
              >
                {task.title}
              </Text>
              <Control
                label={chat.kind === "bot" ? "Bot settings" : "Rename chat"}
                symbol="gearshape"
                icon="settings"
                press={edit}
              />
              <Control
                label="Close switcher"
                symbol="xmark"
                icon="x"
                press={close}
              />
            </View>
            {showSearch && (
              <Search
                placeholder="Search chats"
                value={query}
                change={filter}
              />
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
              <Loading label="Loading bots…" />
            ) : (
              <FlatList
                data={found}
                keyExtractor={(item) => item.id}
                keyboardShouldPersistTaps="handled"
                style={{ flexGrow: 0 }}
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
                      {!bot &&
                        (!previous || sectionFor(previous) === "bots") && (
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
            <Pressable
              accessibilityRole="button"
              style={[
                styles.row,
                {
                  borderTopWidth: StyleSheet.hairlineWidth,
                  borderColor: colors.border,
                },
              ]}
              onPress={create}
            >
              <Glyph
                name="plus"
                fallback="plus"
                size={19}
                color={colors.text}
              />
              <Text style={[styles.label, { color: colors.text }]}>
                New bot
              </Text>
            </Pressable>
          </View>
        </SafeAreaView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
const styles = StyleSheet.create({
  menu: {
    maxHeight: "80%",
    width: "87%",
    alignSelf: "center",
    marginTop: 6,
    padding: 8,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 27,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  head: {
    flexDirection: "row",
    alignItems: "center",
    paddingLeft: 12,
    paddingBottom: 6,
  },
  title: { fontSize: 15, fontWeight: "600", flex: 1, letterSpacing: -0.2 },
  row: {
    flexDirection: "row",
    gap: 12,
    alignItems: "center",
    paddingHorizontal: 13,
    paddingVertical: 10,
    minHeight: 48,
    borderRadius: 14,
  },
  label: { fontSize: 16, letterSpacing: -0.2, flex: 1 },
  empty: { padding: 14, fontSize: 14 },
});

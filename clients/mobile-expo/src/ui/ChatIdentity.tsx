import { useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  drawsSameMascot,
  MASCOT_ACCESSORIES,
  MASCOT_COLOR_LINE_UP,
  MASCOT_EYEWEAR,
  MASCOT_SHAPES,
  rolledChatAppearance,
  savedChatAppearance,
} from "../../../gui-app/src/lib/task-bots/mascot-mark";
import type { Chat, ComputerClient, Task } from "../client";
import { common, Action, useAppearance } from "./appearance";
import { request } from "./create/creation";
import { Mascot } from "./Mascot";
import { layout } from "./parts";

export function ChatIdentity({
  computer,
  task,
  chat,
  onSave,
  close,
}: {
  computer: ComputerClient;
  task: Task;
  chat: Chat;
  onSave: (updated: Chat) => void;
  close: () => void;
}) {
  const { colors } = useAppearance();
  const [name, rename] = useState(chat.title);
  const [appearance, setLook] = useState(() =>
    savedChatAppearance(chat.id, chat.appearance ?? null),
  );
  const [busy, wait] = useState(false);
  const [error, fail] = useState("");
  const bot = chat.kind === "bot";
  const changed =
    bot && !drawsSameMascot(chat.id, chat.appearance ?? null, appearance);
  async function save() {
    const title = name.trim();
    if (!title || busy) return;
    wait(true);
    fail("");
    const { remote } = computer;
    const ids = { epicId: task.id, chatId: chat.id };
    let renamed = false;
    try {
      if (remote && title !== chat.title) {
        const answer = await request(remote, "epic.renameChat", {
          ...ids,
          title,
        });
        if (!answer.updated) throw new Error();
        renamed = true;
      }
      if (remote && changed) {
        const answer = await request(remote, "epic.setChatAppearance", {
          ...ids,
          appearance,
        });
        if (!answer.updated) throw new Error();
      }
      onSave({ ...chat, title, ...(changed ? { appearance } : {}) });
      close();
    } catch {
      if (renamed) onSave({ ...chat, title });
      fail(
        renamed
          ? "Name saved. Couldn’t update the mascot."
          : "Couldn’t save changes. Check this chat on your computer.",
      );
    } finally {
      wait(false);
    }
  }
  function chips(
    heading: string,
    parts: readonly string[],
    value: string | null | undefined,
    select: (part: string) => void,
  ) {
    return (
      <View style={{ gap: 8 }}>
        <Text style={[layout.caption, { color: colors.muted }]}>{heading}</Text>
        <View style={[layout.row, { flexWrap: "wrap" }]}>
          {parts.map((part) => (
            <Pressable
              key={part}
              accessibilityRole="button"
              accessibilityState={{ selected: part === value }}
              onPress={() => select(part)}
              style={[
                common.action,
                {
                  paddingHorizontal: 12,
                  backgroundColor:
                    value === part ? colors.text : colors.surface,
                  borderRadius: 10,
                },
              ]}
            >
              <Text
                style={{
                  color: value === part ? colors.background : colors.text,
                  textTransform: "capitalize",
                }}
              >
                {part}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
    );
  }
  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={() => {
        if (!busy) close();
      }}
    >
      <SafeAreaView
        edges={["left", "right", "bottom"]}
        style={[common.fill, { backgroundColor: colors.background }]}
      >
        <KeyboardAvoidingView
          style={common.fill}
          behavior={Platform.OS === "ios" ? "padding" : undefined}
        >
          <View pointerEvents={busy ? "none" : "auto"} style={common.fill}>
            <View
              style={[
                layout.line,
                { justifyContent: "space-between", paddingTop: 10 },
              ]}
            >
              <Action label="Cancel" onPress={close} />
              <Text style={[layout.title, { color: colors.text }]}>
                {bot ? "Bot settings" : "Rename"}
              </Text>
              <Action
                label={busy ? "Saving…" : "Save"}
                onPress={() => void save()}
              />
            </View>
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{ padding: 18, gap: 22 }}
            >
              {error && (
                <Text accessibilityRole="alert" style={{ color: colors.error }}>
                  {error}
                </Text>
              )}
              {bot && (
                <View style={{ alignItems: "center", gap: 20, paddingTop: 25 }}>
                  <View style={{ transform: [{ scale: 3 }] }}>
                    <Mascot chat={{ ...chat, appearance }} />
                  </View>
                  <Action
                    label="Shuffle mascot"
                    onPress={() =>
                      setLook(
                        rolledChatAppearance(chat.id, appearance, Math.random),
                      )
                    }
                  />
                </View>
              )}
              <View style={{ gap: 8 }}>
                <Text style={[layout.caption, { color: colors.muted }]}>
                  Name
                </Text>
                <TextInput
                  value={name}
                  onChangeText={rename}
                  autoFocus={!bot}
                  accessibilityLabel="Name"
                  placeholder="Name"
                  placeholderTextColor={colors.muted}
                  style={{
                    color: colors.text,
                    fontSize: 16,
                    padding: 14,
                    backgroundColor: colors.surface,
                    borderRadius: 10,
                  }}
                />
              </View>
              {bot && (
                <>
                  <View style={[layout.row, { flexWrap: "wrap" }]}>
                    {MASCOT_COLOR_LINE_UP.map((c) => (
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={c.name}
                        key={c.hex}
                        accessibilityState={{
                          selected: appearance.color === c.hex,
                        }}
                        onPress={() => setLook({ ...appearance, color: c.hex })}
                        style={[
                          common.action,
                          {
                            borderColor:
                              appearance.color === c.hex
                                ? colors.text
                                : "transparent",
                            borderRadius: 22,
                            borderWidth: 2,
                          },
                        ]}
                      >
                        <View
                          style={{
                            backgroundColor: c.hex,
                            width: 29,
                            height: 29,
                            borderRadius: 15,
                          }}
                        />
                      </Pressable>
                    ))}
                  </View>
                  {chips(
                    "Shape",
                    MASCOT_SHAPES,
                    appearance.mark?.shape,
                    (shape) =>
                      setLook({
                        ...appearance,
                        mark: { kind: "mascot", shape },
                      }),
                  )}
                  {chips(
                    "Eyewear",
                    MASCOT_EYEWEAR,
                    appearance.eyewear,
                    (eyewear) => setLook({ ...appearance, eyewear }),
                  )}
                  {chips(
                    "Accessory",
                    MASCOT_ACCESSORIES,
                    appearance.accessory,
                    (accessory) => setLook({ ...appearance, accessory }),
                  )}
                </>
              )}
            </ScrollView>
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </Modal>
  );
}

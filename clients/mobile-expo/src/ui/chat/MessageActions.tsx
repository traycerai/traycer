import { useState } from "react";
import {
  Clipboard,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  PERSON_REACTION_EMOJI,
  type PersonReactionEmoji,
} from "@traycer/protocol/host/courier/person-reaction";
import type { Message } from "../../client";
import { common, useAppearance } from "../appearance";
import { Glyph, selection, Surface } from "./Chrome";
import { Markdown } from "./Markdown";
import { splitReply } from "./reply";

interface Props {
  message: Message;
  anchor: number;
  author: string;
  close: () => void;
  reply: (() => void) | null;
  detailed: (() => void) | null;
  react: ((emoji: PersonReactionEmoji | null) => void) | null;
}

export function MessageActions({
  message,
  anchor,
  author,
  reply,
  detailed,
  react,
  close,
}: Props) {
  const { colors, dark } = useAppearance();
  const { height, width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [size, measure] = useState(0);
  const [previewHeight, setPreviewHeight] = useState<number>();
  const [mode, change] = useState<"menu" | "details" | "selection">("menu");
  const sent = message.role === "user";
  const text =
    message.text || message.attachments?.map((a) => a.name).join(", ") || "";
  const body = sent ? (splitReply(text)?.body ?? text) : text;
  const limit = height - insets.top - insets.bottom - 24;
  const top = Math.max(
    insets.top + 12,
    Math.min(anchor - (react ? 97 : 38), height - insets.bottom - size - 12),
  );
  const menu = mode === "menu";
  const back = () => (menu ? close() : change("menu"));
  function action(
    label: string,
    name: React.ComponentProps<typeof Glyph>["name"],
    icon: React.ComponentProps<typeof Glyph>["fallback"],
    perform: () => void,
  ) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={perform}
        style={({ pressed }) => [
          styles.row,
          pressed && { backgroundColor: colors.selected },
        ]}
      >
        <Glyph name={name} fallback={icon} size={18} color={colors.text} />
        <Text style={[styles.title, { color: colors.text }]}>{label}</Text>
      </Pressable>
    );
  }
  const divider = (
    <View
      style={[
        styles.rule,
        { backgroundColor: dark ? "#ffffff28" : "#00000020" },
      ]}
    />
  );
  return (
    <Modal
      visible
      animationType="fade"
      transparent
      statusBarTranslucent
      onRequestClose={back}
    >
      <View
        accessibilityViewIsModal
        onAccessibilityEscape={back}
        style={[
          common.fill,
          { backgroundColor: dark ? "#000000d6" : "#16161c73" },
        ]}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Dismiss message actions"
          onPress={close}
          style={StyleSheet.absoluteFill}
        />
        <View
          pointerEvents="box-none"
          onLayout={(e) => measure(e.nativeEvent.layout.height)}
          style={[
            styles.stack,
            {
              top: !size ? insets.top + 12 : top,
              maxHeight: limit,
              alignItems: sent ? "flex-end" : "flex-start",
              opacity: size ? 1 : 0,
            },
          ]}
        >
          {menu && react && (
            <Surface style={styles.reactions}>
              {PERSON_REACTION_EMOJI.map((emoji) => {
                const selected = message.reaction === emoji;
                return (
                  <Pressable
                    key={emoji}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    accessibilityLabel={
                      (selected ? "Remove reaction " : "React ") + emoji
                    }
                    style={({ pressed }) => [
                      styles.emoji,
                      (selected || pressed) && {
                        backgroundColor: colors.selected,
                      },
                    ]}
                    onPress={() => {
                      selection();
                      close();
                      react(selected ? null : emoji);
                    }}
                  >
                    <Text style={{ fontSize: Math.min(25, width * 0.065) }}>
                      {emoji}
                    </Text>
                  </Pressable>
                );
              })}
            </Surface>
          )}
          <View
            style={[
              styles.bubble,
              {
                height: previewHeight,
                maxHeight: menu ? Math.max(62, limit * 0.49) : limit * 0.68,
                backgroundColor: sent
                  ? "#505054"
                  : dark
                    ? "#222224"
                    : "#f8f8fa",
                maxWidth: menu ? "88%" : "100%",
              },
            ]}
          >
            <ScrollView
              style={{ flexGrow: 0 }}
              onContentSizeChange={(_, h) => setPreviewHeight(Math.ceil(h))}
              contentContainerStyle={styles.content}
              showsVerticalScrollIndicator
            >
              {mode === "details" && (
                <Text
                  style={[
                    styles.metadata,
                    { color: sent ? "white" : colors.muted },
                  ]}
                >
                  {[
                    author,
                    message.timestamp
                      ? new Date(message.timestamp).toLocaleString()
                      : null,
                  ]
                    .filter(Boolean)
                    .join("  ·  ")}
                </Text>
              )}
              {sent || !menu ? (
                <Text
                  selectable={mode === "selection"}
                  style={[
                    styles.body,
                    { color: sent ? "#ffffff" : colors.text },
                  ]}
                >
                  {mode === "selection" ? text : body}
                </Text>
              ) : (
                <View pointerEvents="none">
                  <Markdown text={body} selectable={false} />
                </View>
              )}
            </ScrollView>
          </View>
          <Surface
            style={[styles.actions, { width: Math.min(width * 0.63, 300) }]}
          >
            <ScrollView
              bounces={false}
              contentContainerStyle={{ paddingVertical: 6 }}
            >
              {menu ? (
                <>
                  {reply &&
                    action(
                      "Reply",
                      "arrowshape.turn.up.left",
                      "corner-up-left",
                      () => {
                        close();
                        reply();
                      },
                    )}
                  {reply && divider}
                  {action("Copy", "doc.on.doc", "copy", () => {
                    Clipboard.setString(text);
                    close();
                  })}
                  {action("Select text", "text.cursor", "type", () =>
                    change("selection"),
                  )}
                  {divider}
                  {action("Message details", "info.circle", "info", () =>
                    change("details"),
                  )}
                </>
              ) : (
                <>
                  {mode === "details" &&
                    detailed &&
                    action("Detailed view", "list.bullet", "list", () => {
                      close();
                      detailed();
                    })}
                  {mode === "details" &&
                    message.recordId &&
                    action("Copy message ID", "doc.on.doc", "copy", () => {
                      if (message.recordId)
                        Clipboard.setString(message.recordId);
                      close();
                    })}
                  {mode === "selection" &&
                    action("Copy all", "doc.on.doc", "copy", () => {
                      Clipboard.setString(text);
                      close();
                    })}
                  {action("Done", "checkmark", "check", close)}
                </>
              )}
            </ScrollView>
          </Surface>
        </View>
      </View>
    </Modal>
  );
}
const styles = StyleSheet.create({
  stack: { position: "absolute", left: 16, right: 16, gap: 11 },
  bubble: {
    borderRadius: 21,
    borderCurve: "continuous",
    overflow: "hidden",
    flexShrink: 2,
  },
  content: { paddingHorizontal: 14, paddingVertical: 11, gap: 8 },
  body: { fontSize: 17, lineHeight: 23, letterSpacing: -0.24 },
  metadata: { fontSize: 13, lineHeight: 18 },
  reactions: {
    flexDirection: "row",
    alignItems: "center",
    width: "93%",
    maxWidth: 342,
    borderRadius: 32,
    padding: 5,
  },
  emoji: {
    flex: 1,
    minHeight: 44,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: 24,
  },
  actions: {
    borderRadius: 27,
    borderCurve: "continuous",
    overflow: "hidden",
    flexShrink: 1,
  },
  row: {
    flexDirection: "row",
    gap: 13,
    minHeight: 46,
    paddingVertical: 8,
    paddingHorizontal: 19,
    alignItems: "center",
  },
  rule: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 18,
    marginVertical: 3,
  },
  title: { fontSize: 17, lineHeight: 22, letterSpacing: -0.24, flexShrink: 1 },
});

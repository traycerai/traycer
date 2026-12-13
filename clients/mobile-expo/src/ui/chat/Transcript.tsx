import Feather from "@expo/vector-icons/Feather";
import { memo, useState } from "react";
import {
  Alert,
  Clipboard,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import {
  courierClockLabel,
  courierDayLabel,
} from "../../../../gui-app/src/components/courier/courier-time-label";
import { parseTraycerNextStepsMarkdown } from "../../../../gui-app/src/markdown/traycer-next-steps";
import { Mascot } from "../Mascot";
import type { Chat, Message } from "../../client";
import { useAppearance } from "../appearance";
import { Markdown } from "./Markdown";
import { splitReply } from "./reply";

export function Introduction({
  chat,
  empty,
  now,
}: {
  chat: Chat;
  empty: boolean;
  now: number;
}) {
  const { colors } = useAppearance();
  if (!empty)
    return chat.kind === "thread" ? (
      <View
        style={{
          gap: 10,
          borderBottomWidth: 1,
          borderColor: colors.border,
          paddingVertical: 16,
        }}
      >
        <Feather name="message-circle" color={colors.muted} size={22} />
        <Text
          accessibilityRole="header"
          style={{ color: colors.text, fontSize: 20, fontWeight: "700" }}
        >
          {chat.title}
        </Text>
        {chat.createdAt != null && (
          <Text style={{ color: colors.muted }}>
            Started {courierDayLabel(chat.createdAt, now)} at{" "}
            {courierClockLabel(chat.createdAt)}
          </Text>
        )}
      </View>
    ) : null;

  return (
    <View style={styles.empty}>
      <View style={{ margin: 10, transform: [{ scale: 2 }] }}>
        <Mascot chat={chat} />
      </View>
      <Text
        style={{
          fontWeight: "700",
          color: colors.text,
          fontSize: 16,
          textAlign: "center",
        }}
      >
        {chat.title}
      </Text>
      {chat.kind === "thread" && (
        <Text
          style={{ fontSize: 14, textAlign: "center", color: colors.muted }}
        >
          The same bot, in a side conversation. It starts without the messages
          from your other threads.
        </Text>
      )}
    </View>
  );
}

export function QuoteStrip({
  author,
  text,
  onRemove,
}: {
  author: string;
  text: string;
  onRemove: (() => void) | null;
}) {
  const { colors } = useAppearance();
  return (
    <View
      style={[
        styles.quote,
        { backgroundColor: colors.surface, borderColor: colors.muted },
      ]}
    >
      <View style={{ flex: 1 }}>
        <Text
          numberOfLines={1}
          style={{ color: colors.text, fontWeight: "600", fontSize: 14 }}
        >
          {author}
        </Text>
        <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 14 }}>
          {text}
        </Text>
      </View>
      {onRemove && (
        <Pressable
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Cancel reply"
          onPress={onRemove}
        >
          <Feather name="x" color={colors.muted} size={18} />
        </Pressable>
      )}
    </View>
  );
}

interface RowProps {
  now: number;
  message: Message;
  previous: Message | undefined;
  chat: Chat;
  focused: boolean;
  expanded: boolean;
  onToggle: (id: string) => void;
  onReply: ((message: Message) => void) | null;
  onDetails: () => void;
  onStep: ((prompt: string) => boolean) | null;
  streaming: boolean;
}

export const MessageRow = memo(function MessageRow({
  now,
  message,
  previous,
  chat,
  focused,
  expanded,
  onToggle,
  onReply,
  onDetails,
  onStep,
  streaming,
}: RowProps) {
  const { colors } = useAppearance();
  const [copied, setCopied] = useState(false);
  const sent = message.role === "user";
  const author = sent ? "You" : chat.title;
  const timestamp = message.timestamp;
  const clock = timestamp == null ? "" : courierClockLabel(timestamp);
  const day = timestamp == null ? "" : courierDayLabel(timestamp, now);
  const showDay =
    focused &&
    !!day &&
    (previous?.timestamp == null ||
      courierDayLabel(previous.timestamp, now) !== day);
  const quote = sent ? splitReply(message.text) : null;
  const body = quote?.body ?? message.text;
  const parts = sent ? [] : parseTraycerNextStepsMarkdown(body, streaming);
  const [locked, setLocked] = useState<readonly string[]>([]);
  const copy = () => {
    Clipboard.setString(message.text);
    setCopied(true);
  };
  const details = () => {
    const date = timestamp == null ? "" : new Date(timestamp).toLocaleString();
    Alert.alert("Message details", [author, date].filter(Boolean).join("\n"), [
      ...(focused
        ? [{ text: "Open in Detailed view", onPress: onDetails }]
        : []),
      { text: "Done", style: "cancel" },
    ]);
  };
  if (message.role === "system") {
    return (
      <Text selectable style={[styles.system, { color: colors.muted }]}>
        {message.text}
      </Text>
    );
  }
  const plain =
    sent ||
    (parts.length === 1 &&
      parts[0].kind === "markdown" &&
      !/^(?:[-+]|\d+[.)])\s|[\n#>`*~]|https?:\/\//i.test(body));
  return (
    <View style={{ marginTop: previous?.role === message.role ? 8 : 15 }}>
      {showDay && (
        <Text style={[styles.day, { color: colors.muted }]}>{day}</Text>
      )}
      <View style={{ alignItems: sent ? "flex-end" : "flex-start" }}>
        <Pressable
          accessible={plain}
          accessibilityRole="button"
          accessibilityLabel={
            author + ", " + message.text + (clock ? ", " + clock : "")
          }
          accessibilityState={{ expanded }}
          accessibilityHint="Show message actions"
          onPress={() => {
            setCopied(false);
            onToggle(message.id);
          }}
          onLongPress={() => details()}
          style={[
            sent
              ? [styles.sent, { backgroundColor: colors.sent }]
              : focused
                ? [styles.received, { borderColor: colors.border }]
                : styles.detailed,
          ]}
        >
          {quote && (
            <QuoteStrip
              author={quote.author}
              text={quote.quote}
              onRemove={null}
            />
          )}
          {plain ? (
            <Text selectable style={[styles.body, { color: colors.text }]}>
              {body}
              {clock !== "" && (sent || focused) && (
                <Text style={[styles.clock, { color: "transparent" }]}>
                  {"   " + clock}
                </Text>
              )}
            </Text>
          ) : (
            parts.map((part) => {
              if (part.kind === "markdown")
                return <Markdown key={part.id} text={part.markdown} />;
              return (
                <View key={part.id} style={{ gap: 8, marginTop: 8 }}>
                  {!!part.prose && <Markdown text={part.prose} />}
                  {part.options.map((option) => {
                    const key = part.id + ":" + option.id;
                    const disabled =
                      !part.complete || !onStep || locked.includes(key);
                    return (
                      <View
                        key={key}
                        style={[styles.step, { borderColor: colors.border }]}
                      >
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={"Send " + option.prompt}
                          disabled={disabled}
                          style={[
                            styles.prompt,
                            { opacity: disabled ? 0.55 : 1 },
                          ]}
                          onPress={() => {
                            if (onStep?.(option.prompt))
                              setLocked((prev) => [...prev, key]);
                          }}
                        >
                          <Feather
                            name="arrow-right"
                            size={16}
                            color={colors.text}
                          />
                          <Text
                            style={{
                              flexShrink: 1,
                              color: colors.text,
                              fontSize: 14,
                              lineHeight: 20,
                            }}
                          >
                            {option.prompt}
                          </Text>
                        </Pressable>
                        <Pressable
                          accessibilityLabel="Copy next step"
                          accessibilityRole="button"
                          style={styles.action}
                          disabled={!part.complete}
                          onPress={() => Clipboard.setString(option.prompt)}
                        >
                          <Feather name="copy" size={15} color={colors.muted} />
                        </Pressable>
                      </View>
                    );
                  })}
                </View>
              );
            })
          )}
          {!!clock && (
            <Text
              style={[
                styles.clock,
                { color: sent ? colors.text : colors.muted },
                plain && (sent || focused) && styles.corner,
              ]}
            >
              {clock}
            </Text>
          )}
        </Pressable>
        {(expanded || (!focused && !sent)) && (
          <View style={styles.buttons}>
            {expanded && onReply && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Reply"
                onPress={() => onReply(message)}
                style={styles.action}
              >
                <Feather name="corner-up-left" size={16} color={colors.muted} />
              </Pressable>
            )}
            {expanded && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Message details"
                onPress={details}
                style={styles.action}
              >
                <Feather name="info" size={16} color={colors.muted} />
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={copied ? "Copied" : "Copy text"}
              onPress={copy}
              style={styles.action}
            >
              <Feather
                name={copied ? "check" : "copy"}
                size={16}
                color={colors.muted}
              />
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  empty: {
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 40,
  },
  quote: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 9,
    borderLeftWidth: 3,
    borderRadius: 8,
    marginBottom: 6,
  },
  day: { fontSize: 12, textAlign: "center", marginVertical: 14 },
  system: {
    textAlign: "center",
    fontSize: 14,
    lineHeight: 20,
    paddingVertical: 6,
  },
  sent: {
    borderRadius: 16,
    paddingVertical: 12,
    paddingHorizontal: 16,
    maxWidth: "86%",
  },
  received: {
    borderWidth: 1,
    borderRadius: 16,
    paddingVertical: 11,
    paddingHorizontal: 15,
    maxWidth: "100%",
  },
  detailed: { width: "100%", paddingVertical: 4 },
  clock: {
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ["tabular-nums"],
    alignSelf: "flex-end",
    marginTop: 3,
  },
  corner: { position: "absolute", right: 15, bottom: 9 },
  body: { fontSize: 16, lineHeight: 24 },
  step: {
    borderWidth: 1,
    borderRadius: 8,
    flexDirection: "row",
    alignItems: "center",
  },
  prompt: {
    flexDirection: "row",
    flex: 1,
    alignItems: "center",
    gap: 6,
    minHeight: 42,
    padding: 8,
  },
  buttons: { flexDirection: "row", gap: 3, alignItems: "center" },
  action: {
    width: 40,
    height: 36,
    alignItems: "center",
    justifyContent: "center",
  },
});

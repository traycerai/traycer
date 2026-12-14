import Feather from "@expo/vector-icons/Feather";
import { memo, useState } from "react";
import {
  Alert,
  Clipboard,
  Platform,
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
import type { Chat, ChatAttachment, Message } from "../../client";
import { useAppearance } from "../appearance";
import { Markdown } from "./Markdown";
import { selection, nativeActions, Glyph } from "./Chrome";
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
  next: Message | undefined;
  chat: Chat;
  focused: boolean;
  expanded: boolean;
  onToggle: (id: string) => void;
  onReply: ((message: Message) => void) | null;
  openArtifact: (id: string) => void;
  openImage: (image: ChatAttachment) => void;
  onDetails: () => void;
  onStep: ((prompt: string) => boolean) | null;
  streaming: boolean;
}

export const MessageRow = memo(function MessageRow({
  now,
  message,
  previous,
  next,
  chat,
  focused,
  expanded,
  onToggle,
  onReply,
  onDetails,
  openArtifact,
  openImage,
  onStep,
  streaming,
}: RowProps) {
  const { colors, dark } = useAppearance();
  const [copied, setCopied] = useState(false);
  const sent = message.role === "user";
  const author = sent ? "You" : (message.author ?? chat.title);
  const timestamp = message.timestamp;
  const clock = timestamp == null ? "" : courierClockLabel(timestamp);
  const day = timestamp == null ? "" : courierDayLabel(timestamp, now);
  const showDay =
    focused &&
    !!day &&
    (previous?.timestamp == null ||
      courierDayLabel(previous.timestamp, now) !== day ||
      (timestamp != null && timestamp - previous.timestamp >= 15 * 60000));
  const quote = sent ? splitReply(message.text) : null;
  const quoted = quote ?? message.quoted;
  const body = quote?.body ?? message.text;
  const parts = sent
    ? []
    : message.role === "assistant"
      ? parseTraycerNextStepsMarkdown(body, streaming)
      : [{ kind: "markdown" as const, id: message.id, markdown: body }];
  const [locked, setLocked] = useState<readonly string[]>([]);
  const copy = () => {
    Clipboard.setString(
      message.text || message.attachments?.map((a) => a.name).join(", ") || "",
    );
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
  const isReport = message.role === "activity" && !!message.author;
  const [reportOpen, setReportOpen] = useState(false);
  if (message.card) {
    const artifactId = message.artifactId;
    return (
      <View style={{ marginTop: 10 }}>
        {showDay && (
          <Text style={[styles.day, { color: colors.muted }]}>
            {day} {clock}
          </Text>
        )}
        <Pressable
          accessibilityRole={artifactId ? "button" : undefined}
          onLongPress={details}
          onPress={artifactId ? () => openArtifact(artifactId) : undefined}
          style={{
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: colors.border,
            borderRadius: 16,
            paddingHorizontal: 14,
            paddingVertical: 12,
            backgroundColor: colors.surface,
            flexDirection: "row",
            alignItems: "center",
            gap: 10,
          }}
        >
          <Feather
            name={message.card}
            size={17}
            color={
              message.card === "alert-circle" ? colors.error : colors.muted
            }
          />
          <View style={{ flex: 1, gap: 4 }}>
            <Text style={{ fontSize: 12, color: colors.muted }}>
              {author}
              {clock ? " · " + clock : ""}
            </Text>
            <Text
              selectable={!artifactId}
              style={{
                fontSize: 15,
                lineHeight: 21,
                fontWeight: artifactId ? "500" : "400",
                color: colors.text,
              }}
            >
              {body}
            </Text>
          </View>
          {artifactId && (
            <Feather name="chevron-right" size={15} color={colors.muted} />
          )}
        </Pressable>
      </View>
    );
  }
  if (isReport) {
    return (
      <View style={[styles.report, { backgroundColor: colors.surface }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: reportOpen }}
          onPress={() => setReportOpen((value) => !value)}
          style={styles.reportHead}
        >
          <Feather name="cpu" size={15} color={colors.muted} />
          <Text
            style={{
              fontSize: 14,
              fontWeight: "600",
              color: colors.text,
              flex: 1,
            }}
            numberOfLines={1}
          >
            {author}
          </Text>
          <Text style={{ fontSize: 12, color: colors.muted }}>{clock}</Text>
          <Feather
            name={reportOpen ? "chevron-up" : "chevron-down"}
            color={colors.muted}
            size={16}
          />
        </Pressable>
        {reportOpen ? (
          <Markdown text={body} />
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Read full update"
            onPress={() => setReportOpen(true)}
          >
            <Text
              style={{ fontSize: 15, lineHeight: 21, color: colors.text }}
              numberOfLines={2}
            >
              {body.trim().replace(/\s+/g, " ")}
            </Text>
          </Pressable>
        )}
      </View>
    );
  }
  const grouped = focused && !showDay && sameGroup(previous, message, now);
  const continued = focused && sameGroup(message, next, now);
  function actions() {
    if (Platform.OS !== "ios") return details();
    selection();
    nativeActions(
      [author, timestamp == null ? "" : new Date(timestamp).toLocaleString()]
        .filter(Boolean)
        .join(" · "),
      [
        ...(onReply
          ? [{ title: "Reply", action: () => onReply(message) }]
          : []),
        { title: "Copy text", action: copy },
        ...(focused
          ? [{ title: "Open in Detailed view", action: onDetails }]
          : []),
        { title: "Message details", action: details },
      ],
      dark,
    );
  }
  const plain =
    sent ||
    (parts.length === 1 &&
      parts[0].kind === "markdown" &&
      !/^(?:[-+]|\d+[.)])\s|[\n#>`*~]|__|https?:\/\//i.test(body));
  return (
    <View
      style={{
        marginTop: grouped ? 3 : focused ? 10 : 12,
      }}
    >
      {showDay && (
        <Text style={[styles.day, { color: colors.muted }]}>
          {day} {clock}
        </Text>
      )}
      {!!message.author && !grouped && (
        <Text
          style={{
            color: colors.muted,
            fontSize: 13,
            fontWeight: "600",
            marginBottom: 5,
          }}
        >
          {author}
        </Text>
      )}
      <View style={{ alignItems: sent ? "flex-end" : "flex-start" }}>
        <Pressable
          accessible={plain && !message.attachments?.length}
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
          onLongPress={actions}
          style={[
            sent
              ? [styles.sent, { backgroundColor: dark ? "#57575b" : "#3d3d42" }]
              : focused
                ? [
                    styles.received,
                    !plain &&
                      (body.includes("```") ||
                        body.includes("~~~") ||
                        body.includes("|")) && { width: "86%" },
                    {
                      backgroundColor: dark ? "#212123" : "#efeff1",
                    },
                  ]
                : styles.detailed,
            grouped &&
              (sent ? { borderTopRightRadius: 6 } : { borderTopLeftRadius: 6 }),
            focused &&
              (sent
                ? { borderBottomRightRadius: continued ? 6 : 14 }
                : { borderBottomLeftRadius: continued ? 6 : 14 }),
            focused &&
              expanded && {
                borderColor: dark ? "#91bcfa" : "#386ead",
                borderWidth: 1,
              },
          ]}
        >
          {quoted && (
            <QuoteStrip
              author={quoted.author}
              text={quoted.quote}
              onRemove={null}
            />
          )}
          {message.attachments?.map((item, index) => {
            const canOpen = !!(item.image && (item.uri || item.hash));
            const color = sent ? "#fff" : colors.text;
            return (
              <Pressable
                key={index}
                accessibilityRole={canOpen ? "button" : "text"}
                accessibilityLabel={item.name}
                disabled={!canOpen}
                onPress={() => openImage(item)}
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  gap: 8,
                  minHeight: 36,
                  marginBottom: body ? 4 : 0,
                }}
              >
                <Glyph
                  name={item.image ? "photo" : "doc"}
                  fallback={item.image ? "image" : "file"}
                  color={color}
                  size={18}
                />
                <Text
                  numberOfLines={1}
                  style={{
                    color,
                    fontWeight: "500",
                    fontSize: 15,
                    flexShrink: 1,
                  }}
                >
                  {item.name}
                </Text>
                {canOpen && (
                  <Glyph
                    name="chevron.right"
                    fallback="chevron-right"
                    size={11}
                    color={color}
                  />
                )}
              </Pressable>
            );
          })}
          {!body ? null : plain ? (
            <Text
              selectable={Platform.OS !== "ios"}
              style={[styles.body, { color: sent ? "#ffffff" : colors.text }]}
            >
              {body}
            </Text>
          ) : (
            parts.map((part) => {
              if (part.kind === "markdown")
                return (
                  <Markdown
                    selectable={Platform.OS !== "ios"}
                    key={part.id}
                    text={part.markdown}
                  />
                );
              return (
                <View key={part.id} style={{ gap: 8, marginTop: 8 }}>
                  {!!part.prose && (
                    <Markdown
                      selectable={Platform.OS !== "ios"}
                      text={part.prose}
                    />
                  )}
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
        </Pressable>
        {!!clock && (expanded || message.queued || !focused) && (
          <Text style={[styles.clock, { color: colors.muted }]}>
            {message.queued ? "Queued · " : ""}
            {clock}
          </Text>
        )}
        {!!message.reaction && (
          <Text
            style={{
              fontSize: 15,
              borderRadius: 14,
              overflow: "hidden",
              backgroundColor: colors.sent,
              paddingVertical: 3,
              paddingHorizontal: 8,
              marginTop: -4,
            }}
          >
            {message.reaction}
          </Text>
        )}
        {(expanded || (!focused && message.role === "assistant")) && (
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

function sameGroup(
  a: Message | undefined,
  b: Message | undefined,
  now: number,
) {
  if (
    !a ||
    !b ||
    a.card ||
    b.card ||
    a.role !== b.role ||
    a.author !== b.author
  )
    return false;
  if (a.timestamp == null || b.timestamp == null) return false;
  return (
    Math.abs(b.timestamp - a.timestamp) < 5 * 60 * 1000 &&
    courierDayLabel(a.timestamp, now) === courierDayLabel(b.timestamp, now)
  );
}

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
  day: { fontSize: 13, textAlign: "center", marginVertical: 16 },
  report: {
    marginTop: 12,
    paddingHorizontal: 14,
    paddingBottom: 12,
    borderRadius: 16,
    gap: 4,
  },
  reportHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 42,
  },
  sent: {
    borderRadius: 21,
    paddingVertical: 9,
    paddingHorizontal: 14,
    maxWidth: "80%",
  },
  received: {
    maxWidth: "86%",
    paddingVertical: 9,
    paddingHorizontal: 14,
    borderRadius: 21,
  },
  detailed: { width: "100%", paddingVertical: 4 },
  clock: {
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ["tabular-nums"],
    marginTop: 3,
    marginHorizontal: 8,
  },
  body: { fontSize: 17, lineHeight: 22, letterSpacing: -0.32 },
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

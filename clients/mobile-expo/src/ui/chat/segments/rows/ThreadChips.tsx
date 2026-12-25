import { memo } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { courierClockLabel } from "@/components/courier/courier-time-label";
import type { TaskChatRow } from "@/components/task-bots/task-panel/task-bots-model";
import {
  threadPreviewLine,
  threadPreviewTitle,
} from "@/lib/bots-in-tasks/thread-title";
import { mentionNamesInText } from "@/lib/composer/mentions/mention-names-in-text";
import { displayTitle } from "@/lib/display-title";
import {
  useCourierThreadSummary,
  type CourierThreadNewest,
} from "@/stores/courier/courier-thread-summary-store";
import { useAppearance } from "../../../appearance";
import { AppText, haptic, Symbol } from "../../../parts";
import { useChatName, useLiveTranscript, useTranscript } from "../context";
import type { Side } from "./Bubble";
import { useThreadsAt } from "./threads-at";

/** The person's threads that began at this message, under its bubble. */
export const ThreadChips = memo(function ThreadChips({
  anchorId,
  side,
}: {
  anchorId: string;
  side: Side;
}) {
  const threads = useThreadsAt(anchorId);
  return threads.map((thread) => (
    <ThreadChip key={thread.id} thread={thread} side={side} />
  ));
});

/**
 * A thread's title and, once it was open on this phone, how many messages it
 * holds and the newest of them. A tap opens it.
 */
function ThreadChip({ thread, side }: { thread: TaskChatRow; side: Side }) {
  const { colors } = useAppearance();
  const { openChat } = useTranscript();
  const live = useLiveTranscript();
  const summary = useCourierThreadSummary({
    hostId: thread.hostId,
    chatId: thread.id,
  });
  const newest = summary?.newest ?? null;
  const { names } = live.get();
  const title = displayTitle(thread.title, "thread");
  const words = threadPreviewTitle(
    mentionNamesInText(
      threadPreviewLine(newest?.text ?? ""),
      {
        chatTitle: (_taskId, chatId) => names.get(chatId) ?? null,
        artifactTitle: () => null,
        taskTitle: () => null,
      },
      "dropped",
    ),
  );
  const count = summary?.count ?? null;
  const counted =
    count === null || count === 0
      ? null
      : `${count} ${count === 1 ? "message" : "messages"}`;
  const end = side === "sent";
  return (
    <View style={[styles.row, end && styles.end]}>
      <View
        style={[
          styles.elbow,
          { borderColor: colors.border },
          end ? styles.elbowEnd : styles.elbowStart,
        ]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[`Thread, ${title}`, counted, words]
          .filter(Boolean)
          .join(", ")}
        onPress={() => {
          haptic("tap");
          openChat(thread.id);
        }}
        style={({ pressed }) => [
          styles.chip,
          {
            borderColor: colors.border,
            backgroundColor: pressed ? colors.selected : colors.card,
          },
        ]}
      >
        <View style={styles.head}>
          <AppText
            kind="subhead"
            weight="600"
            numberOfLines={1}
            style={styles.title}
          >
            {title}
          </AppText>
          {counted !== null && (
            <AppText kind="footnote" tone="accent" weight="600">
              {counted}
            </AppText>
          )}
          <Symbol
            name="chevron.right"
            size={11}
            weight="semibold"
            color={colors.muted}
          />
        </View>
        {newest !== null ? (
          <Newest newest={newest} words={words} />
        ) : count === 0 ? (
          <AppText kind="footnote" tone="muted" numberOfLines={1}>
            Started by you. No replies yet.
          </AppText>
        ) : null}
      </Pressable>
    </View>
  );
}

function Newest({
  newest,
  words,
}: {
  newest: CourierThreadNewest;
  words: string;
}) {
  const { chat } = useTranscript();
  const bot = useChatName(chat.threadOf ?? chat.id) ?? chat.title;
  const name =
    newest.author === "bot"
      ? bot
      : newest.author === "you"
        ? "You"
        : (newest.sender?.name ?? "");
  return (
    <View style={styles.newest}>
      <AppText
        kind="footnote"
        tone="muted"
        numberOfLines={1}
        style={styles.title}
      >
        {name !== "" && (
          <AppText kind="footnote" tone="muted" weight="600">
            {`${name}  `}
          </AppText>
        )}
        {words}
      </AppText>
      {newest.at !== null && (
        <AppText kind="caption" tone="muted">
          {courierClockLabel(newest.at)}
        </AppText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignSelf: "stretch", marginTop: 2 },
  end: { flexDirection: "row-reverse" },
  elbow: { width: 16, height: 24, marginTop: -6, borderBottomWidth: 1.5 },
  elbowStart: {
    marginLeft: 14,
    borderLeftWidth: 1.5,
    borderBottomLeftRadius: 9,
  },
  elbowEnd: {
    marginRight: 14,
    borderRightWidth: 1.5,
    borderBottomRightRadius: 9,
  },
  chip: {
    flexShrink: 1,
    maxWidth: "82%",
    minHeight: 40,
    justifyContent: "center",
    gap: 2,
    marginHorizontal: 5,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 14,
    borderCurve: "continuous",
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  head: { flexDirection: "row", alignItems: "center", gap: 7 },
  title: { flexShrink: 1 },
  newest: { flexDirection: "row", alignItems: "baseline", gap: 8 },
});

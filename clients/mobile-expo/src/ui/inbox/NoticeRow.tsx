import { memo, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { notificationBody } from "@/lib/notifications/reply-body";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { useAppearance } from "../appearance";
import {
  age,
  AppText,
  ContextMenu,
  Dot,
  PrimaryButton,
  SwipeRow,
  swipeAccessibility,
  Symbol,
  type MenuItem,
  type SwipeAction,
} from "../parts";
import { Face } from "../task/Face";
import type { FeedbackSend } from "./feedback";
import { noticeBadge, noticeLook } from "./look";
import { canOpen } from "./open";
import type { SkillNotice } from "./skills/derive";

export interface NoticeHandlers {
  readonly open: (row: MergedNotificationRow) => void;
  readonly read: (row: MergedNotificationRow) => void;
  readonly sendFeedback: (row: MergedNotificationRow) => void;
}

export const NoticeRow = memo(function NoticeRow({
  row,
  stranded,
  feedback,
  handlers,
}: {
  row: MergedNotificationRow;
  /** Only the computer it came from can show it, and that one is offline. */
  stranded: boolean;
  feedback: FeedbackSend | null;
  handlers: NoticeHandlers;
}) {
  const unread = row.readAt === null;
  const opens = canOpen(row.payload) && !stranded;
  const body = useAgentActivityStore((state) =>
    notificationBody(row, state.byHost),
  );
  return (
    <NoticeCard
      title={row.title}
      body={body}
      createdAt={row.createdAt}
      unread={unread}
      face={<NoticeFace row={row} />}
      note={stranded ? "The originating host is unavailable." : null}
      onOpen={opens ? () => handlers.open(row) : null}
      onRead={() => handlers.read(row)}
    >
      {row.payload?.kind === "feedbackDraft" && !stranded && (
        <SendFeedback row={row} feedback={feedback} handlers={handlers} />
      )}
    </NoticeCard>
  );
});

export const SkillNoticeRow = memo(function SkillNoticeRow({
  notice,
  open,
  read,
}: {
  notice: SkillNotice;
  open: (notice: SkillNotice) => void;
  read: (notice: SkillNotice) => void;
}) {
  const { colors } = useAppearance();
  return (
    <NoticeCard
      title={notice.title}
      body={notice.detail}
      createdAt={notice.createdAt}
      unread={notice.readAt === null}
      face={
        <View style={[styles.face, { backgroundColor: colors.fill }]}>
          <Symbol name="sparkles" size={17} color={colors.muted} />
        </View>
      }
      note={null}
      onOpen={() => open(notice)}
      onRead={() => read(notice)}
    >
      {null}
    </NoticeCard>
  );
});

function NoticeCard({
  title,
  body,
  createdAt,
  unread,
  face,
  note,
  onOpen,
  onRead,
  children,
}: {
  title: string;
  /** Null gives the title the room to say everything. */
  body: string | null;
  createdAt: number;
  unread: boolean;
  face: ReactNode;
  note: string | null;
  /** Null when it names nothing this phone can show. */
  onOpen: (() => void) | null;
  onRead: () => void;
  children: ReactNode;
}) {
  const { colors } = useAppearance();
  const readTitle = onOpen ? "Mark as read" : "Acknowledge";
  const swipes: SwipeAction[] = unread
    ? [
        {
          title: onOpen ? "Read" : readTitle,
          symbol: "envelope.open",
          onPress: onRead,
        },
      ]
    : [];
  const menu: MenuItem[] = [
    ...(onOpen
      ? [
          {
            title: "Open",
            symbol: "arrow.up.forward" as const,
            onPress: onOpen,
          },
        ]
      : []),
    ...(unread
      ? [
          {
            title: readTitle,
            symbol: "envelope.open" as const,
            onPress: onRead,
          },
        ]
      : []),
  ];
  return (
    <SwipeRow trailing={swipes}>
      <ContextMenu items={menu}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={[
            unread ? "Unread" : null,
            title,
            body,
            age(createdAt),
            note,
          ]
            .filter(Boolean)
            .join(", ")}
          accessibilityState={{ disabled: !onOpen }}
          {...swipeAccessibility(swipes)}
          onPress={onOpen ?? undefined}
          style={({ pressed }) => [
            styles.row,
            {
              backgroundColor:
                pressed && onOpen ? colors.selected : colors.sheet,
            },
          ]}
        >
          <View style={styles.unread}>{unread && <Dot tone="accent" />}</View>
          {face}
          <View style={styles.words}>
            <View style={styles.top}>
              <AppText
                kind="callout"
                weight={unread ? "600" : "500"}
                numberOfLines={body === null ? 3 : 1}
                style={styles.title}
              >
                {title}
              </AppText>
              <AppText kind="footnote" tone="muted" style={styles.time}>
                {age(createdAt)}
              </AppText>
            </View>
            {body !== null && (
              <AppText kind="subhead" tone="muted" numberOfLines={2}>
                {body}
              </AppText>
            )}
            {note !== null && (
              <AppText kind="footnote" tone="muted">
                {note}
              </AppText>
            )}
            {children}
          </View>
        </Pressable>
      </ContextMenu>
    </SwipeRow>
  );
}

function SendFeedback({
  row,
  feedback,
  handlers,
}: {
  row: MergedNotificationRow;
  feedback: FeedbackSend | null;
  handlers: NoticeHandlers;
}) {
  const stamp = feedback?.stamp ?? null;
  if (stamp?.state === "sent")
    return (
      <AppText kind="footnote" tone="muted">
        Sent to the Traycer team.
      </AppText>
    );
  if (row.resolvedAt !== null || stamp?.state === "skipped") return null;
  return (
    <View style={styles.send}>
      {stamp?.state === "failed" && (
        <AppText kind="footnote" tone="error">
          {stamp.failureReason === null
            ? "Not sent. You can try again."
            : `Not sent: ${stamp.failureReason}. You can try again.`}
        </AppText>
      )}
      <PrimaryButton
        kind="secondary"
        label="Send"
        busy={feedback?.busy ?? false}
        onPress={() => handlers.sendFeedback(row)}
      />
    </View>
  );
}

export function NoticeFace({ row }: { row: MergedNotificationRow }) {
  const { colors } = useAppearance();
  const look = noticeLook(row);
  const badge = noticeBadge(row);
  const sender = row.chatSender ?? null;
  const bot = sender?.chatKind === "bot" ? sender.bot : null;
  const kind = sender?.chatKind === "bot" ? null : sender?.chatKind;
  return (
    <View style={[styles.face, { backgroundColor: colors.fill }]}>
      {bot ? (
        <Face chatId={bot.chatId} appearance={bot.appearance} size={24} />
      ) : (
        <Symbol
          name={
            kind === "thread"
              ? "bubble.left.and.bubble.right"
              : kind === "agent"
                ? "cpu"
                : look.symbol
          }
          size={17}
          color={kind ? colors.muted : colors[look.tone]}
        />
      )}
      {(bot || kind) && badge && (
        <View style={[styles.badge, { borderColor: colors.sheet }]}>
          <Dot tone={badge} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    minHeight: 64,
    paddingLeft: 22,
    paddingRight: 16,
    paddingVertical: 10,
  },
  unread: { position: "absolute", left: 8, top: 24 },
  face: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  badge: {
    position: "absolute",
    right: -2,
    bottom: -2,
    borderWidth: 2,
    borderRadius: 6,
  },
  words: { flex: 1, gap: 1 },
  top: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  title: { flex: 1 },
  send: { alignItems: "flex-start", gap: 6, paddingTop: 6 },
  time: { fontVariant: ["tabular-nums"] },
});

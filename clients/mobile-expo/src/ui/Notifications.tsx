import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  SectionList,
  StyleSheet,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated";
import {
  ALL_NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import {
  NOTIFICATION_SEVERITIES,
  NOTIFICATION_SEVERITY_LABELS,
} from "@/lib/notifications/notification-severity";
import type { MergedNotificationRow } from "@/stores/notifications/merged-notifications";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import type { NotificationFeedState } from "../live/directory/notifications";
import { useReadable } from "../live/directory/use-readable";
import { useAppearance } from "./appearance";
import { feedOf } from "./inbox/feed";
import { useFeedbackSends } from "./inbox/feedback";
import { useHosts } from "./inbox/hosts";
import { NoticeRow, SkillNoticeRow } from "./inbox/NoticeRow";
import { isStranded } from "./inbox/open";
import {
  isFiltered,
  isSkillNotice,
  noticeSections,
  withSkillNews,
  type Notice,
  type NoticeSection,
} from "./inbox/sections";
import type { SkillNotice } from "./inbox/skills/derive";
import { openSkillNotice } from "./inbox/skills/open";
import { useSkillNews } from "./inbox/skills/useSkillNews";
import { useOpenNotice } from "./inbox/useOpenNotice";
import {
  AppText,
  Chip,
  EmptyState,
  PrimaryButton,
  SkeletonRows,
  Symbol,
  toast,
  type MenuItem,
} from "./parts";
import { useBar } from "./shell/bar";
import { useNavigator, useStage } from "./shell/navigator";

const categoryLabels: Readonly<Record<NotificationCategory, string>> = {
  task: "Task activity",
  collaboration: "Collaboration",
  system: "System issues",
};
const DAY_CHECK_MS = 60_000;
const waitsForTeam = ({ payload }: MergedNotificationRow) =>
  payload?.kind === "a2aReviewQueue";

/** The Notifications sheet. */
export function Notifications() {
  const { computer } = useStage();
  const go = useNavigator();
  const { colors } = useAppearance();
  const feed = feedOf(computer);
  const state = useReadable(feed);
  const unreadOnly = useNotificationsPopoverStore((s) => s.unreadOnly);
  const severities = useNotificationsPopoverStore((s) => s.severities);
  const categories = useNotificationsPopoverStore((s) => s.categories);
  const today = useToday();
  const filters = useMemo(
    () => ({ unreadOnly, severities, categories }),
    [unreadOnly, severities, categories],
  );
  const skills = useSkillNews(computer);
  const news = useReadable(skills);
  const recent = useMemo(
    () => withSkillNews(state.recent, news),
    [state.recent, news],
  );
  const sections = useMemo(
    () => noticeSections(state.attention, recent, filters, today),
    [state.attention, recent, filters, today],
  );
  const filtered = isFiltered(filters);

  const run = useCallback((work: Promise<void>, failure: string) => {
    work.catch(() => toast({ message: failure, tone: "error" }));
  }, []);
  const hosts = useHosts(computer);
  const { sent, send } = useFeedbackSends(computer);
  const [opening, setOpening] = useState<string | null>(null);
  const openNotice = useOpenNotice();
  const handlers = useMemo(
    () => ({
      sendFeedback: send,
      read: (row: MergedNotificationRow) =>
        run(feed.markRead(row), "Couldn’t mark this as read."),
      open: (row: MergedNotificationRow) => {
        if (!row.payload) return;
        setOpening(row.feedId);
        void openNotice(row.payload, row.originHostId).then((opened) => {
          setOpening(null);
          if (opened) void feed.markRead(row);
          else toast({ message: "This can’t be opened here." });
        });
      },
    }),
    [feed, openNotice, run, send],
  );

  const readSkill = useCallback(
    (notice: SkillNotice) =>
      run(skills.read(notice), "Couldn’t mark these changes as read."),
    [run, skills],
  );
  const openSkill = useCallback(
    (notice: SkillNotice) => {
      openSkillNotice(go, computer, notice);
      if (notice.readAt === null) readSkill(notice);
    },
    [go, computer, readSkill],
  );

  const list = useRef<SectionList<Notice, NoticeSection>>(null);
  const [atTop, setAtTop] = useState(true);
  const newest = Math.max(
    0,
    state.attention[0]?.createdAt ?? 0,
    recent[0]?.createdAt ?? 0,
  );
  const [seen, setSeen] = useState(newest);
  if (atTop && seen !== newest) setSeen(newest);
  const arrived = useMemo(
    () =>
      atTop
        ? 0
        : sections.reduce(
            (sum, section) =>
              sum + section.data.filter((row) => row.createdAt > seen).length,
            0,
          ),
    [atTop, sections, seen],
  );
  const onScroll = ({
    nativeEvent: { contentInset, contentOffset },
  }: NativeSyntheticEvent<NativeScrollEvent>) => {
    setAtTop(contentOffset.y + contentInset.top < 24);
  };

  const unreadSkills = news.some((notice) => notice.readAt === null);
  const readSkills = () => {
    if (unreadSkills)
      run(skills.readAll(), "Couldn’t mark these changes as read.");
  };
  const clearAll = () =>
    Alert.alert(
      "Clear all notifications?",
      state.status === "live"
        ? "This permanently clears every notification currently visible in this feed." +
            (state.recent.some(waitsForTeam) ||
            state.attention.some(waitsForTeam)
              ? " Messages waiting for your team’s review stay until they’re reviewed."
              : "")
        : "This permanently clears every notification except the ones that can’t be reached right now. Those stay in the list.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear all",
          style: "destructive",
          onPress: () => {
            run(feed.clearAll(), "Couldn’t clear notifications.");
            readSkills();
          },
        },
      ],
    );
  const empty = !state.attention.length && !recent.length;
  const loading = state.status === "connecting" && empty;

  const store = useNotificationsPopoverStore.getState;
  const filterMenu: MenuItem[] = [
    {
      title: "Unread only",
      selected: unreadOnly,
      onPress: () => store().setUnreadOnly(!unreadOnly),
    },
    {
      title: "Kind",
      inline: true,
      children: NOTIFICATION_SEVERITIES.map((severity) => ({
        title: NOTIFICATION_SEVERITY_LABELS[severity],
        selected: severities.has(severity),
        onPress: () => store().toggleSeverity(severity),
      })),
    },
    {
      title: "Categories",
      inline: true,
      children: [...ALL_NOTIFICATION_CATEGORIES].map((category) => ({
        title: categoryLabels[category],
        selected: categories.has(category),
        onPress: () => store().toggleCategory(category),
      })),
    },
    ...(filtered
      ? [{ title: "Reset filters", onPress: () => store().resetFilters() }]
      : []),
  ];
  useBar({
    title: "Notifications",
    right: [
      {
        label: filtered ? "Filter notifications, on" : "Filter notifications",
        symbol: filtered
          ? "line.3.horizontal.decrease.circle.fill"
          : "line.3.horizontal.decrease.circle",
        menu: filterMenu,
      },
      {
        label: "More",
        symbol: "ellipsis",
        menu: [
          {
            title: "Mark all as read",
            symbol: "envelope.open",
            disabled:
              state.unreadCount === 0 &&
              state.attentionCount === 0 &&
              !unreadSkills,
            onPress: () => {
              run(feed.markAllRead(), "Couldn’t mark everything as read.");
              readSkills();
            },
          },
          {
            title: "Notification settings",
            symbol: "gearshape",
            onPress: () => go.openSettings("alerts"),
          },
          {
            title: "Clear all…",
            symbol: "trash",
            destructive: true,
            disabled: empty,
            onPress: clearAll,
          },
        ],
      },
    ],
  });

  const [refreshing, setRefreshing] = useState(false);
  const refresh = () => {
    setRefreshing(true);
    void skills.refresh().catch(() => undefined);
    feed
      .refresh()
      .catch(() =>
        toast({ message: "Couldn’t refresh notifications.", tone: "error" }),
      )
      .finally(() => setRefreshing(false));
  };
  const every = usePage(feed.loadOlder);
  const unread = usePage(feed.loadOlderUnread);
  const older = unreadOnly ? unread : every;
  const hasOlder = unreadOnly ? state.hasOlderUnread : state.hasOlder;
  const attention = usePage(feed.loadMoreAttention);

  return (
    <View style={styles.fill}>
      <SectionList<Notice, NoticeSection>
        ref={list}
        sections={sections}
        keyExtractor={(row) => row.feedId}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={styles.content}
        stickySectionHeadersEnabled
        initialNumToRender={12}
        windowSize={7}
        onScroll={onScroll}
        scrollEventThrottle={64}
        refreshing={refreshing}
        onRefresh={refresh}
        onEndReachedThreshold={0.6}
        onEndReached={() => {
          if (hasOlder && !older.failed) older.load();
        }}
        ListHeaderComponent={
          empty ? undefined : <FeedStatus status={state.status} />
        }
        renderSectionHeader={({ section }) => (
          <View style={[styles.header, { backgroundColor: colors.sheet }]}>
            <AppText
              kind="footnote"
              tone="muted"
              weight="600"
              accessibilityRole="header"
            >
              {section.title}
            </AppText>
          </View>
        )}
        renderItem={({ item }) =>
          isSkillNotice(item) ? (
            <SkillNoticeRow notice={item} open={openSkill} read={readSkill} />
          ) : (
            <View style={opening === item.feedId && styles.opening}>
              <NoticeRow
                row={item}
                stranded={computer.remote !== null && isStranded(item, hosts)}
                feedback={sent.get(item.feedId) ?? null}
                handlers={handlers}
              />
            </View>
          )
        }
        renderSectionFooter={({ section }) =>
          section.key === "attention" && state.hasMoreAttention ? (
            <PrimaryButton
              kind="secondary"
              label={
                attention.failed
                  ? "Couldn’t load more. Try again"
                  : "Load more attention"
              }
              busy={attention.busy}
              onPress={attention.load}
              style={styles.more}
            />
          ) : null
        }
        ListEmptyComponent={
          loading ? (
            <SkeletonRows count={8} />
          ) : state.status === "failed" && empty ? (
            <EmptyState
              symbol="bell.slash"
              title="Notifications unavailable"
              detail="Update Traycer to reconnect to your notification feed."
              action={{
                label: "Try again",
                onPress: refresh,
                busy: refreshing,
              }}
            />
          ) : filtered && !empty ? (
            <EmptyState
              symbol="line.3.horizontal.decrease.circle"
              title="No notifications match these filters"
              action={{
                label: "Reset filters",
                onPress: () => store().resetFilters(),
              }}
            />
          ) : (
            <EmptyState
              symbol="bell"
              title="You’re all caught up"
              detail="New notifications will appear here."
            />
          )
        }
        ListFooterComponent={
          older.busy ? (
            <ActivityIndicator color={colors.muted} style={styles.more} />
          ) : hasOlder ? (
            // A page the filters hide adds nothing to scroll to, so the next
            // one needs a press.
            <PrimaryButton
              kind="secondary"
              label={
                older.failed
                  ? "Couldn’t load older activity. Try again"
                  : "Load older activity"
              }
              onPress={older.load}
              style={styles.more}
            />
          ) : undefined
        }
      />
      {arrived > 0 && (
        <Animated.View
          entering={FadeInUp.duration(180)}
          exiting={FadeOutUp.duration(140)}
          pointerEvents="box-none"
          style={styles.pill}
        >
          <Chip
            selected
            symbol="arrow.up"
            label={
              arrived === 1
                ? "1 new notification"
                : `${arrived} new notifications`
            }
            onPress={() =>
              list.current?.scrollToLocation({
                sectionIndex: 0,
                itemIndex: 0,
                viewOffset: 200,
              })
            }
          />
        </Animated.View>
      )}
    </View>
  );
}

function FeedStatus({ status }: { status: NotificationFeedState["status"] }) {
  const { colors } = useAppearance();
  if (status === "live") return null;
  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.status, { backgroundColor: colors.fill }]}
    >
      <Symbol name="wifi.exclamationmark" size={15} color={colors.notice} />
      <AppText kind="footnote" tone="muted" style={styles.fill}>
        {status === "failed"
          ? "Notifications unavailable. Showing the ones already on this device."
          : "Reconnecting. Showing notifications already on this device."}
      </AppText>
    </View>
  );
}

/** A clock that only matters at midnight, so the day headings stay right. */
function useToday() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const day = new Date(now).toDateString();
    const timer = setInterval(() => {
      if (new Date().toDateString() !== day) setNow(Date.now());
    }, DAY_CHECK_MS);
    return () => clearInterval(timer);
  }, [now]);
  return now;
}

function usePage(load: () => Promise<void>) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return {
    busy,
    failed,
    load: () => {
      if (busy) return;
      setBusy(true);
      setFailed(false);
      load()
        .catch(() => setFailed(true))
        .finally(() => setBusy(false));
    },
  };
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1, paddingBottom: 32 },
  header: { paddingHorizontal: 22, paddingTop: 14, paddingBottom: 6 },
  opening: { opacity: 0.5 },
  more: { marginHorizontal: 22, marginVertical: 10 },
  status: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 16,
    marginTop: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderCurve: "continuous",
  },
  pill: {
    position: "absolute",
    top: 10,
    left: 0,
    right: 0,
    alignItems: "center",
  },
});

import { useIsMobileViewport } from "@/hooks/ui/use-mobile-viewport";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import {
  AnimatePresence,
  LayoutGroup,
  m,
  useReducedMotion,
} from "motion/react";
import { BellOff, CheckCheck, SearchX, Settings, Trash2 } from "lucide-react";
import { useMutation, type Mutation } from "@tanstack/react-query";
import { toast } from "sonner";
import type { StreamMethodSupport } from "@traycer-clients/shared/host-transport/ws-stream-client";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { ConfirmDestructiveDialog } from "@/components/ui/confirm-destructive-dialog";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { TooltipProvider } from "@/components/ui/tooltip";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { NotificationFilterMenu } from "@/components/notifications/notification-filter-menu";
import {
  NeedsYouFeedWindow,
  NotificationFeedWindow,
  type NotificationFeedWindowBindings,
} from "@/components/notifications/notification-feed-window";
import {
  useAttentionFeedItems,
  useRecentFeedItems,
} from "@/hooks/notifications/use-notification-feed-items";
import {
  feedItemIds,
  type NotificationFeedItem,
  type TimedFeedRow,
} from "@/lib/notifications/notification-feed-window-model";
import { SkillChangeLineItem } from "@/components/notifications/skill-change-line-item";
import {
  useSkillSeenMutation,
  type SkillSeenMove,
} from "@/hooks/skill-store/use-skill-seen-mutation";
import { useSkillStoreViewer } from "@/hooks/skill-store/use-skill-store-reads";
import {
  useIsMutatingOf,
  useMutationStateOf,
} from "@/hooks/use-mutation-state-of";
import {
  notificationsMutationKeys,
  skillStoreMutationKeys,
} from "@/lib/query-keys";
import {
  SkillReviewEnvironmentItem,
  SkillReviewItem,
} from "@/components/notifications/skill-review-item";
import {
  openSkill,
  openSkillActivity,
  openSkillsNeedsApproval,
} from "@/components/settings/skill-store/open-skills-page";
import { PERSONAL_CONFIGURATION_ID } from "@/lib/settings-environment-pages";
import type { SkillsPickEnvironment } from "@/lib/skill-store/skills-pick";
import {
  skillChangeFeedId,
  useSkillChangeLines,
  type SkillChangeLine,
} from "@/stores/notifications/skill-change-lines-store";
import {
  skillReviewRowAt,
  skillReviewRowEnvironmentId,
  skillReviewRowFeedId,
  useBellSkillReviewRows,
  type SkillReviewEnvironmentRow,
  type SkillReviewRequest,
  WAITING_ROWS_IN_RECENT,
  type BellSkillReviewRows,
  type SkillReviewRow,
} from "@/stores/notifications/skill-review-requests-store";
import {
  useNeedsYouItems,
  type NeedsYouItem as NeedsYouItemData,
} from "@/stores/notifications/needs-you-items";
import { useNotificationResolveHostId } from "@/hooks/notifications/use-notification-host";
import { useNotificationActivation } from "@/hooks/notifications/use-notification-activation";
import { useNotificationCenterArrivals } from "@/hooks/notifications/use-notification-center-arrivals";
import { useNotificationCenterScrollAnchor } from "@/hooks/notifications/use-notification-center-scroll-anchor";
import { useStreamMethodSupport } from "@/lib/host/stream-runtime-context";
import {
  useNotificationFeedMode,
  type NotificationFeedMode,
} from "@/lib/notifications/notification-feed-mode";
import {
  Analytics,
  AnalyticsEvent,
  analyticsCountBucket,
} from "@/lib/analytics";
import type { HostNotificationSeverity } from "@traycer/protocol/host/notifications/contracts";
import {
  ALL_NOTIFICATION_CATEGORIES,
  type NotificationCategory,
} from "@/lib/notifications/notification-category";
import { ALL_NOTIFICATION_SEVERITIES } from "@/lib/notifications/notification-severity";
import { classifyNotificationLifecycle } from "@/lib/notifications/notification-lifecycle";
import { useNotificationFeedKeyboardNavigation } from "@/hooks/notifications/use-notification-feed-keyboard-navigation";
import { activationResultHandler } from "@/lib/notifications/notification-activation-result";
import { cn } from "@/lib/utils";
import {
  isSameRowState,
  type MergedNotificationRow,
  useAttentionNotificationIds,
  useCloudModeHostUnreadCount,
  useFilteredNotificationTargets,
  useLoadedHostAttentionCount,
  useMergedNotificationOccurrenceEntries,
  useMergedNotificationUnreadCount,
  useMergedNotificationsActions,
  useNotificationCenterHostState,
  useRecentNotificationIds,
  useListedNotificationUnreadCounts,
  type ListedNotificationUnreadCounts,
} from "@/stores/notifications/merged-notifications";
import {
  type CloudNotificationsConnectionState,
  isServerEndedCloudNotificationKind,
  useCloudNotificationsStore,
} from "@/stores/notifications/cloud-notifications-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useNotificationsPopoverStore } from "@/stores/notifications/notifications-popover-store";
import { useSystemTabModalActions } from "@/stores/tabs/use-system-tab-modal";
import { redialHostForRetry } from "@/lib/host/session-connectivity";

/** What differs between the bell's center and the strip's Notifications drawer. */
const VARIANT_CHROME: Readonly<
  Record<
    NotificationsPopoverProps["variant"],
    {
      readonly title: string;
      readonly attentionLabel: string;
      readonly shellClassName: string;
    }
  >
> = {
  center: {
    title: "Notifications",
    attentionLabel: "Needs attention",
    shellClassName: "w-[min(90vw,34rem)]",
  },
  inbox: {
    title: "Notifications",
    attentionLabel: "Updates",
    shellClassName:
      "h-full max-h-(--radix-popover-content-available-height,100dvh) w-[min(90vw,24rem)]",
  },
};

interface NotificationsPopoverProps {
  /**
   * `center` is the bell's notification center, with no Needs you group: its
   * prompts stay among the rows below. `inbox` is the strip's Notifications
   * drawer: titled "Notifications", filling the drawer's height, with the
   * prompts in the Needs you group on top and their rows left out of the
   * sections below.
   */
  readonly variant: "center" | "inbox";
  readonly onNavigate: () => void;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly shellRef: RefObject<HTMLDivElement | null>;
  readonly shellStyle: CSSProperties;
  /** Forwarded verbatim to `NotificationFilterMenu`'s `onOpenChange` - see
   * that prop's doc for why the ancestor Popover's outside-dismissal guard
   * needs it. */
  readonly onFilterMenuOpenChange: (open: boolean) => void;
}

interface NotificationFeedStatusPresentation {
  readonly title: string;
  readonly detail: string;
  readonly isPending: boolean;
  /**
   * `degraded` is the amber reading: the cloud feed is not delivering, but
   * the popover is still usable - rows already on this device (the retained
   * cloud snapshot, app-local and collaboration rows) keep rendering. It is
   * never red: nothing is lost, and the relay retries on its own.
   * `neutral` is bootstrap, which claims nothing about health.
   */
  readonly tone: "neutral" | "degraded";
}

// A cursor with more attention rows to load must keep the section (and its
// Load-more control) visible even once every currently loaded row has left
// Attention - otherwise the continuation is unreachable until reopen.
function isAttentionSectionVisible(input: {
  readonly loadedAttentionCount: number;
  readonly canLoadMoreAttention: boolean;
}): boolean {
  return input.loadedAttentionCount > 0 || input.canLoadMoreAttention;
}

/**
 * Mark all acts on what is listed, not on what is counted: the counted
 * `unreadCount` leaves invitations and app-local rows out
 * (`notificationCountsTowardUnread`), and a control disabled beside an
 * unread row would be broken. So every leg reads the listed unread rows
 * (`useListedNotificationUnreadCounts`); `unreadCount` adds the cloud's
 * unread rows this client lists none of (kinds it cannot render), and
 * `cloudModeHostUnread` the host's unread rows past the loaded page
 * (`useCloudModeHostUnreadCount`).
 */
function isMarkAllReadDisabled(input: {
  readonly unreadCount: number;
  readonly loadedHostAttentionCount: number;
  readonly listedUnread: ListedNotificationUnreadCounts;
  readonly cloudModeHostUnread: number;
  readonly hasActiveHost: boolean;
  readonly cloudConnectionState: CloudNotificationsConnectionState | null;
}): boolean {
  const listed = input.listedUnread;
  const actionableHostAttention = input.hasActiveHost
    ? input.loadedHostAttentionCount
    : 0;
  if (input.cloudConnectionState !== null) {
    // Mixed mode fans the action out over BOTH planes - the cloud call plus
    // the host mark-all and its blocking-attention resolve - so the local
    // Attention rows count here exactly as they do in local mode. Reading
    // `unreadCount` alone disabled the control in precisely the case the
    // fan-out was added for: a local `needs_action` row already read via
    // navigation, still dismissable, and the only thing left to act on.
    //
    // Everything on the CLOUD-INDEPENDENT side of the fan-out counts here:
    // the host plane's own unread rows (its liveness is the notification
    // host's, not the relay's), plus the app-local and collaboration rows,
    // which are client-side state.
    const cloudIndependentWork =
      actionableHostAttention +
      (input.hasActiveHost ? listed.host + input.cloudModeHostUnread : 0) +
      listed.appLocal +
      listed.global;
    const cloudWork = input.unreadCount + listed.cloud;
    if (cloudWork === 0 && cloudIndependentWork === 0) return true;
    // Only the cloud LEG needs its connection: with no cloud-independent work
    // left, a disconnected relay is the one thing standing between the click
    // and a no-op.
    return (
      cloudIndependentWork === 0 && input.cloudConnectionState !== "connected"
    );
  }
  return (
    input.unreadCount === 0 &&
    actionableHostAttention === 0 &&
    listed.host === 0 &&
    listed.appLocal === 0 &&
    listed.global === 0
  );
}

/** The feed a pending Clear all confirmation was asked over. */
interface ShownFeed {
  readonly accountId: string | null;
  readonly sessionEpoch: number;
  readonly feedMode: NotificationFeedMode;
}

/** What a Clear asked over a filtered list takes, and leaves. */
interface FilteredClear {
  readonly rows: readonly MergedNotificationRow[];
  /** How many rows the filter shows that a clear cannot take. */
  readonly staying: number;
}

interface ClearAllConfirmation extends ShownFeed {
  /** False once answered: what it asked stays on screen while it closes. */
  readonly open: boolean;
  /** `null` asks about the whole feed. */
  readonly filtered: FilteredClear | null;
}

/**
 * Whether a pending confirmation was asked over the feed shown now. Another
 * account or feed session dismisses it, and the epoch never repeats, so it
 * cannot come back to clear a feed the person did not see.
 */
function confirmsShownFeed(
  confirmation: ClearAllConfirmation | null,
  shown: ShownFeed,
): boolean {
  return (
    confirmation?.open === true &&
    confirmation.accountId === shown.accountId &&
    confirmation.sessionEpoch === shown.sessionEpoch &&
    confirmation.feedMode === shown.feedMode
  );
}

/**
 * What "Clear all" is about to do, which since the mixed-mode fan-out is not
 * always what the old unconditional sentence claimed.
 *
 * The fan-out clears every lane the feed renders, but the CLOUD leg needs a
 * snapshot this session received (it names that snapshot's version) and the
 * relay. Without a snapshot it sends nothing: the rows on screen came from the
 * replica or were kept through a reconnect. An `unavailable` response is
 * neither queued nor retried - it just marks the feed unavailable and leaves
 * the rows on screen. {@link isClearAllDisabled} keeps the button live in
 * both cases ON PURPOSE, so the reachable lanes stay clearable, and that
 * decision is what makes the copy rather than the gate the thing to fix:
 * narrowing the button back down would take the working lanes with it.
 *
 * Conditioned on there being cloud rows on screen, not merely on the
 * connection: with none the original sentence is still exactly true and a
 * warning about nothing is its own noise.
 */
function clearAllConfirmDescription(input: {
  readonly feedMode: NotificationFeedMode;
  readonly cloudHasSnapshot: boolean;
  readonly cloudConnectionState: CloudNotificationsConnectionState;
  readonly cloudHasRowsOnScreen: boolean;
  readonly cloudHasReviewNoticeOnScreen: boolean;
  readonly hasRetainedHostRows: boolean;
}): string {
  const cloudRowsStayBehind =
    input.feedMode === "cloud" &&
    input.cloudHasRowsOnScreen &&
    (!input.cloudHasSnapshot || input.cloudConnectionState !== "connected");
  // Only the cloud ends a team's review notice, so it stays through a clear.
  // When every cloud row stays behind anyway, the sentences below say so.
  const reviewNoticeStays =
    input.feedMode === "cloud" && input.cloudHasReviewNoticeOnScreen
      ? " Messages waiting for your team's review stay until they're reviewed."
      : "";
  if (cloudRowsStayBehind && input.hasRetainedHostRows) {
    return (
      "This permanently clears every notification except the cloud ones and " +
      "notifications retained from an unavailable host. Those stay in the list. " +
      "Cleared notifications can include filtered and older items."
    );
  }
  if (cloudRowsStayBehind) {
    return (
      "This permanently clears every notification except the cloud ones, " +
      "which stay in the list. Clear all again once the cloud feed is " +
      "connected and has loaded to remove them. Cleared notifications can include filtered and older items."
    );
  }
  if (input.hasRetainedHostRows) {
    return (
      "This permanently clears every notification except notifications " +
      "retained from an unavailable host. Those stay in the list. Cleared notifications can include filtered and older items." +
      reviewNoticeStays
    );
  }
  return (
    "This permanently clears notifications from the whole feed, including filtered and older notifications." +
    reviewNoticeStays
  );
}

/**
 * The Clear as it stands now: of the rows it was asked over, those the filter
 * still shows unchanged. A row that arrives while the question is open was
 * never asked about, so it is not taken and not counted.
 */
function standingClear(
  confirmation: ClearAllConfirmation | null,
  now: FilteredClear,
): FilteredClear | null {
  if (confirmation === null || confirmation.filtered === null) return null;
  if (!confirmation.open) return confirmation.filtered;
  const nowById = new Map(now.rows.map((row) => [row.feedId, row]));
  return {
    rows: confirmation.filtered.rows.filter((row) => {
      const live = nowById.get(row.feedId);
      return live !== undefined && isSameRowState(live, row);
    }),
    staying: now.staying,
  };
}

function filteredClearDescription(clear: FilteredClear): string {
  if (clear.rows.length === 0)
    return "The filter doesn't show these any more, so there is nothing to clear.";
  const cleared = `This permanently clears the ${notificationCount(clear.rows.length)} the filter shows. Hidden ones stay.`;
  if (clear.staying === 0) return cleared;
  return `${cleared} ${String(clear.staying)} more shown can't be cleared this way, so ${clear.staying === 1 ? "it stays" : "they stay"} too.`;
}

function notificationCount(count: number): string {
  return count === 1 ? "1 notification" : `${String(count)} notifications`;
}

/** A row whose write failed, or that changed before its turn, is still there. */
function sayLeft(left: number, done: "cleared" | "marked read"): void {
  if (left === 0) return;
  toast.info(
    `${notificationCount(left)} ${left === 1 ? "wasn't" : "weren't"} ${done}.`,
  );
}

interface BulkButton {
  readonly label: string;
  readonly tooltip: string;
  readonly disabled: boolean;
}

/**
 * A bulk button over everything, or, while a filter is on, over the rows it
 * shows, whose count it names.
 */
function bulkButton(input: {
  readonly allLabel: string;
  readonly allDisabled: boolean;
  readonly isFiltered: boolean;
  readonly filteredCount: number;
  readonly filteredLabel: string;
}): BulkButton {
  const { allLabel, filteredLabel, isFiltered } = input;
  if (!isFiltered || input.filteredCount === 0)
    return {
      label: allLabel,
      tooltip: allLabel,
      disabled: isFiltered || input.allDisabled,
    };
  return {
    label: filteredLabel,
    tooltip: `${filteredLabel} (only what the filter shows)`,
    disabled: false,
  };
}

function isClearAllDisabled(input: {
  readonly feedMode: NotificationFeedMode;
  readonly cloudHasSnapshot: boolean;
  readonly cloudConnectionState: CloudNotificationsConnectionState;
  readonly cloudClearableCount: number;
  readonly hasActiveHost: boolean;
  readonly hasLoadedHostNotifications: boolean;
  readonly hasRendererLocalRows: boolean;
}): boolean {
  // Same shape as the mark-all gate above, and for the same reason: clearing
  // fans out over every lane the feed renders, so the button is live while
  // ANY of them still holds a row. Gating mixed mode on the cloud lane alone
  // disabled it in exactly the case the fan-out exists for - a populated
  // host/app-local/global feed behind an empty or unreachable relay.
  //
  // The renderer-local lanes need no connection at all; the host lane needs
  // the notification host, whose liveness is independent of the relay's.
  const cloudIndependentWork =
    (input.hasActiveHost && input.hasLoadedHostNotifications) ||
    input.hasRendererLocalRows;
  if (input.feedMode === "cloud") {
    const cloudWork =
      input.cloudHasSnapshot &&
      input.cloudConnectionState === "connected" &&
      input.cloudClearableCount > 0;
    return !cloudWork && !cloudIndependentWork;
  }
  return !cloudIndependentWork;
}

/** Local-fallback header subtitle text. A partial host state is either
 * transient (still
 * connecting - the exact wording carries no permanence claim) or confirmed
 * permanent for this session (the stream's mirror-compat check has already
 * resolved `host.notifications.feed.subscribe` as `"unsupported"` on an old
 * host) - only the confirmed case gets version-specific wording. */
function localNotificationsSubtitle(input: {
  readonly isPartial: boolean;
  readonly hostLabel: string | null;
  readonly notificationsSupport: StreamMethodSupport | null;
}): string {
  if (!input.isPartial) {
    return `Task activity from ${input.hostLabel ?? "this device"}`;
  }
  if (input.notificationsSupport === "unsupported") {
    return "Task activity isn't available on this host version";
  }
  return "Task activity is unavailable right now";
}

function notificationsSubtitle(
  feedMode: NotificationFeedMode,
  input: Parameters<typeof localNotificationsSubtitle>[0],
): string | null {
  return feedMode === "local" ? localNotificationsSubtitle(input) : null;
}

/**
 * Notification center surface content: header (title, optional local-host
 * subtitle, Filter, Mark all read, overflow Settings), a single scrolling
 * feed body (Needs attention, then Recent activity with temporal
 * separators), and a fixed "Load older activity" footer. Outer sizing is
 * entirely owned by the caller (`NotificationsBell`) via `shellRef`/
 * `shellStyle` - this component never touches its own outer dimensions, so
 * none of its content transitions can violate the frozen open-session rect.
 */
export function NotificationsPopover(
  props: NotificationsPopoverProps,
): ReactNode {
  const {
    variant,
    onNavigate,
    headingRef,
    shellRef,
    shellStyle,
    onFilterMenuOpenChange,
  } = props;
  const mobile = useIsMobileViewport();
  const inbox = variant === "inbox";
  const chrome = VARIANT_CHROME[variant];
  const unreadOnly = useNotificationsPopoverStore((state) => state.unreadOnly);
  const severities = useNotificationsPopoverStore((state) => state.severities);
  const categories = useNotificationsPopoverStore((state) => state.categories);
  const setUnreadOnly = useNotificationsPopoverStore(
    (state) => state.setUnreadOnly,
  );
  const toggleSeverity = useNotificationsPopoverStore(
    (state) => state.toggleSeverity,
  );
  const toggleCategory = useNotificationsPopoverStore(
    (state) => state.toggleCategory,
  );
  const resetFilters = useNotificationsPopoverStore(
    (state) => state.resetFilters,
  );
  const setOpen = useNotificationsPopoverStore((state) => state.setOpen);
  const allNeedsYouItems = useNeedsYouItems(inbox ? "all" : null);
  const needsYouItems = useMemo(
    () =>
      filterNeedsYouItems(allNeedsYouItems, severities, categories, unreadOnly),
    [allNeedsYouItems, severities, categories, unreadOnly],
  );
  // No notification row stands for a skill request: its rows are placed by
  // time among a section's notifications, as one of them would be.
  const skillRows = useBellSkillReviewRows();
  // Unread waiting rows arrive in Recent activity, unless the switch keeps
  // them among Needs attention's rows (`WAITING_ROWS_IN_RECENT`).
  const skillRowTimes = useMemo(
    () => attentionSkillRowTimes(skillRows.unread, severities, categories),
    [skillRows.unread, severities, categories],
  );
  const skillChangeLines = useSkillChangeLines();
  const allAttentionIds = useAttentionNotificationIds();
  const allRecentIds = useRecentNotificationIds();
  const attentionIds = useWithoutNeedsYouRows(allAttentionIds, needsYouItems);
  const attentionItems = useAttentionFeedItems(attentionIds, skillRowTimes);
  const recentIds = useWithoutNeedsYouRows(allRecentIds, needsYouItems);
  const unreadCount = useMergedNotificationUnreadCount();
  // What Mark all can act on: every unread row the list shows.
  const listedUnread = useListedNotificationUnreadCounts();
  const cloudModeHostUnread = useCloudModeHostUnreadCount();
  const actions = useMergedNotificationsActions();
  const [clearAllConfirmation, setClearAllConfirmation] =
    useState<ClearAllConfirmation | null>(null);
  const hostState = useNotificationCenterHostState();
  const feedMode = useNotificationFeedMode();
  const accountId = useAuthStore(
    (state) => state.contextMetadata?.userId ?? null,
  );
  const cloudSessionEpoch = useCloudNotificationsStore(
    (state) => state.sessionEpoch,
  );
  const clearAllConfirmOpen = confirmsShownFeed(clearAllConfirmation, {
    accountId,
    sessionEpoch: cloudSessionEpoch,
    feedMode,
  });
  const cloudConnectionState = useCloudNotificationsStore(
    (state) => state.connectionState,
  );
  const cloudHasSnapshot = useCloudNotificationsStore(
    (state) => state.hasSnapshot,
  );
  const cloudIsPainted = useCloudNotificationsStore(
    (state) => state.paintedFrom !== "none",
  );
  const cloudHasRowsOnScreen = useCloudNotificationsStore((state) =>
    Object.values(state.rows).some((row) => row !== undefined),
  );
  const cloudReviewNoticeCount = useCloudNotificationsStore(
    (state) =>
      Object.values(state.rows).filter(
        (row) =>
          row !== undefined &&
          isServerEndedCloudNotificationKind(row.entry.kind),
      ).length,
  );
  const cloudHasReviewNoticeOnScreen = cloudReviewNoticeCount > 0;
  // Cloud-lane total, kept separate from the merged occurrence order so the
  // cloud-only "Clear all" can be gated on the rows it would actually clear:
  // the whole lane, off-screen rows included, less the review notices, which
  // a clear never reaches.
  const cloudClearableCount =
    useCloudNotificationsStore((state) => state.summary?.totalCount ?? 0) -
    cloudReviewNoticeCount;
  const cloudPresentationState = cloudStateForFeedMode(
    feedMode,
    cloudConnectionState,
  );
  const feedStatus = notificationFeedStatus({
    feedMode,
    connectionState: cloudConnectionState,
    hasSnapshot: cloudHasSnapshot,
    isPainted: cloudIsPainted,
    hasRowsOnScreen: cloudHasRowsOnScreen,
  });
  // Distinguishes a permanent condition (this host's stream mirror-compat
  // check has already confirmed it will never support the notifications
  // feed) from a merely transient one (still connecting) - both leave
  // `hostState.isPartial` true, but only the confirmed case should be worded
  // as permanent in the local fallback subtitle below.
  const notificationsSupport = useStreamMethodSupport(
    "host.notifications.feed.subscribe",
  );
  // Authoritative liveness signal for the "Mark all read" / "Clear all"
  // enablement gates - the SAME notification host the mutations behind those
  // buttons are bound to, and `null` during a disconnect even though the
  // runtime binding is retained.
  const notificationHostId = useNotificationResolveHostId();
  // Unfiltered loaded HOST Attention rows (feed ids are `host:<id>`): with no
  // filter on, Mark all acts on the whole feed.
  const loadedHostAttentionCount = useLoadedHostAttentionCount();
  const isFiltered = isNotificationFilterActive(
    unreadOnly,
    severities,
    categories,
  );
  const filteredTargets = useFilteredNotificationTargets(isFiltered);
  const { activate } = useNotificationActivation();
  const { openSettings } = useSystemTabModalActions();
  const skillNews = useSkillNewsInFeed(skillChangeLines, skillRows, {
    severities,
    categories,
    unreadOnly,
  });
  const relocatedIds = useRelocatedNotificationIds(attentionIds, recentIds);
  const recentItems = useRecentFeedItems(
    recentIds,
    skillNews.times,
    relocatedIds,
    !mobile,
  );
  const handleFilterPointerDownOutside = useCallback(
    (point: { readonly clientX: number; readonly clientY: number }) => {
      const shell = shellRef.current;
      if (shell === null) return;
      const rect = shell.getBoundingClientRect();
      const isInsideShell =
        point.clientX >= rect.left &&
        point.clientX <= rect.right &&
        point.clientY >= rect.top &&
        point.clientY <= rect.bottom;
      if (!isInsideShell) {
        setOpen(false);
      }
    },
    [setOpen, shellRef],
  );

  // Combined render order (Needs you, then Attention, then Recent) - must
  // match DOM order exactly, since scroll anchoring measures rows by this
  // sequence and arrivals count the rows it names.
  const orderedFeedIds = useMemo(
    () => [
      ...needsYouItems.map((item) => item.row.feedId),
      ...feedItemIds(attentionItems),
      ...feedItemIds(recentItems),
    ],
    [needsYouItems, attentionItems, recentItems],
  );
  const {
    scrollRef: feedScrollRef,
    isAtTop,
    isScrolling,
    syncVisibleAnchor,
    scrollToTop,
  } = useNotificationCenterScrollAnchor({ orderedFeedIds });
  // Feed traversal is bound to the shell, not the scrollport, so Up/Down also
  // enter the list from the header - including the heading a keyboard or chord
  // open focuses. The id list is the whole feed, including rows the window
  // has not mounted.
  const traversal = useNotificationFeedKeyboardNavigation(
    shellRef,
    orderedFeedIds,
  );
  // The anchor hook owns the ref. The window also needs the element itself:
  // an ancestor ref assigned during this commit is still null in the list's
  // own layout effect.
  const [feedScrollElement, setFeedScrollElement] =
    useState<HTMLDivElement | null>(null);
  const assignFeedScroll = useCallback(
    (node: HTMLDivElement | null) => {
      feedScrollRef.current = node;
      setFeedScrollElement(node);
    },
    [feedScrollRef],
  );
  const handleWindowCommit = useCallback(() => {
    syncVisibleAnchor(orderedFeedIds);
  }, [orderedFeedIds, syncVisibleAnchor]);
  const feedWindow = useMemo(
    (): NotificationFeedWindowBindings => ({
      scrollElement: feedScrollElement,
      pendingFocusRef: traversal.pendingFocusRef,
      registerScroller: traversal.registerScroller,
      suspendLayout: isScrolling,
      onWindowCommit: handleWindowCommit,
    }),
    [
      feedScrollElement,
      handleWindowCommit,
      isScrolling,
      traversal.pendingFocusRef,
      traversal.registerScroller,
    ],
  );

  // Full, unfiltered occurrence order is the identity source for live-arrival
  // detection, so a Recent filter can never blind the arrival set to a row it
  // currently hides.
  const fullOccurrenceOrder = useMergedNotificationOccurrenceEntries();
  const hasLoadedHostNotifications = fullOccurrenceOrder.some((entry) =>
    entry.feedId.startsWith("host:"),
  );
  // These rows survive a clear-all request after their source host has
  // disconnected: the action intentionally skips an unbound host RPC.
  const hasRetainedHostRows =
    notificationHostId === null && hasLoadedHostNotifications;
  // Renderer-local lanes - app-local failures and the collaboration room -
  // are client state, so "Clear all" can always act on them. Read off the
  // UNFILTERED order for the same reason the host probe above is: with no
  // filter on, the action clears the whole feed.
  const hasRendererLocalRows = fullOccurrenceOrder.some(
    (entry) =>
      entry.feedId.startsWith("app-local:") ||
      entry.feedId.startsWith("global:"),
  );
  const occurrenceKeyByFeedId = useMemo(
    () =>
      new Map(
        fullOccurrenceOrder.map((entry) => [entry.feedId, entry.occurrenceKey]),
      ),
    [fullOccurrenceOrder],
  );
  const visibleOccurrenceKeys = useMemo(
    () =>
      orderedFeedIds
        .map((feedId) => occurrenceKeyByFeedId.get(feedId))
        .filter((key): key is string => key !== undefined),
    [orderedFeedIds, occurrenceKeyByFeedId],
  );
  const { newCount: newArrivalCount, reveal: revealArrivals } =
    useNotificationCenterArrivals({
      isAtTop,
      fullOrder: fullOccurrenceOrder,
      visibleOccurrenceKeys,
    });
  const revealNewArrivals = useCallback(() => {
    Analytics.getInstance().track(AnalyticsEvent.NotificationNewRevealed, {
      count_bucket: analyticsCountBucket(newArrivalCount),
    });
    scrollToTop();
    revealArrivals();
  }, [scrollToTop, revealArrivals, newArrivalCount]);

  const handleActivate = useCallback(
    (row: MergedNotificationRow) => {
      if (row.payload === null) return;
      activate({
        payload: row.payload,
        receivedAt: Date.now(),
        feedId: row.feedId,
        originHostId: row.originHostId,
        // Fires synchronously right after routing, so the center closes on
        // dispatch (`onSuccess: onNavigate`). The origin-host guard inside
        // the hook can still settle this as `"failure"` (no toast, nothing
        // actually failed) - in that case the center stays open and the row
        // stays unread, same as before.
        onResult: activationResultHandler({
          row,
          feedId: row.feedId,
          surface: "center",
          markAsRead: actions.markAsRead,
          onSuccess: onNavigate,
        }),
      });
    },
    [actions, activate, onNavigate],
  );

  const handleAcknowledge = useCallback(
    (row: MergedNotificationRow) => {
      if (row.payload === null) {
        // Payload-less rows have no preflight and no sibling action: the
        // acknowledge click IS the activation.
        Analytics.getInstance().track(
          AnalyticsEvent.NotificationActivationCompleted,
          {
            category: row.category,
            section: classifyNotificationLifecycle(row).section,
            surface: "center",
            outcome: "success",
          },
        );
      }
      Analytics.getInstance().track(AnalyticsEvent.NotificationMarkedRead, {
        category: row.category,
        acknowledgment_source: "explicit_action",
      });
      actions.markAsRead(row);
    },
    [actions],
  );

  const notificationsMarkAllDisabled = isMarkAllReadDisabled({
    unreadCount,
    loadedHostAttentionCount,
    listedUnread,
    cloudModeHostUnread,
    hasActiveHost: notificationHostId !== null,
    cloudConnectionState: cloudPresentationState,
  });

  const filteredReadCount =
    filteredTargets.unread.length + skillNews.leftToRead;
  // Skill news stays out of a filtered Clear: its one seen moment reads what
  // it was not asked about too.
  const filteredClearNow = useMemo(
    (): FilteredClear => ({
      rows: filteredTargets.clearable,
      staying:
        filteredTargets.shownCount -
        filteredTargets.clearable.length +
        skillNews.shownCount,
    }),
    [filteredTargets, skillNews.shownCount],
  );
  const { mutate: markShownRead } = useMutation({
    mutationKey: notificationsMutationKeys.markShownRead(),
    mutationFn: (rows: readonly MergedNotificationRow[]) =>
      actions.markRowsAsRead(rows),
    onSuccess: (left) => sayLeft(left, "marked read"),
  });
  const { mutate: clearShown } = useMutation({
    mutationKey: notificationsMutationKeys.clearShown(),
    mutationFn: (rows: readonly MergedNotificationRow[]) =>
      actions.clearRows(rows),
    onSuccess: (left) => sayLeft(left, "cleared"),
  });

  const handleMarkAllRead = useCallback(() => {
    if (isFiltered) {
      Analytics.getInstance().track(AnalyticsEvent.NotificationsMarkedAllRead, {
        affected_count_bucket: analyticsCountBucket(filteredReadCount),
      });
      markShownRead(filteredTargets.unread);
    } else if (!notificationsMarkAllDisabled) {
      Analytics.getInstance().track(AnalyticsEvent.NotificationsMarkedAllRead, {
        affected_count_bucket: hostState.isPartial
          ? "unknown"
          : analyticsCountBucket(unreadCount),
      });
      actions.markAllAsRead();
    }
    skillNews.markAllRead();
  }, [
    actions,
    skillNews,
    markShownRead,
    isFiltered,
    filteredReadCount,
    filteredTargets,
    hostState.isPartial,
    notificationsMarkAllDisabled,
    unreadCount,
  ]);

  const handleClearAll = useCallback(() => {
    setClearAllConfirmation({
      accountId,
      sessionEpoch: cloudSessionEpoch,
      feedMode,
      open: true,
      filtered: isFiltered ? filteredClearNow : null,
    });
  }, [accountId, cloudSessionEpoch, feedMode, filteredClearNow, isFiltered]);

  const notificationsClearAllDisabled = isClearAllDisabled({
    feedMode,
    cloudHasSnapshot,
    cloudConnectionState,
    cloudClearableCount,
    hasActiveHost: notificationHostId !== null,
    hasLoadedHostNotifications,
    hasRendererLocalRows,
  });

  const filteredClear = standingClear(clearAllConfirmation, filteredClearNow);
  const closeClearAllConfirm = (): void => {
    setClearAllConfirmation((asked) =>
      asked === null
        ? null
        : { ...asked, open: false, filtered: filteredClear },
    );
  };
  const handleConfirmClearAll = (): void => {
    closeClearAllConfirm();
    if (!clearAllConfirmOpen) return;
    if (filteredClear !== null) {
      clearShown(filteredClear.rows);
      return;
    }
    if (!notificationsClearAllDisabled) actions.clearAll();
    skillNews.clearAll();
  };

  const handleClearAllConfirmOpenChange = (open: boolean): void => {
    if (!open) closeClearAllConfirm();
  };

  const handleUnreadOnlyChange = useCallback(
    (next: boolean) => {
      Analytics.getInstance().track(AnalyticsEvent.NotificationFilterChanged, {
        filter: "unread_only",
        enabled: next,
      });
      setUnreadOnly(next);
    },
    [setUnreadOnly],
  );

  const handleToggleSeverity = useCallback(
    (severity: HostNotificationSeverity) => {
      Analytics.getInstance().track(AnalyticsEvent.NotificationFilterChanged, {
        filter: severity,
        enabled: !severities.has(severity),
      });
      toggleSeverity(severity);
    },
    [severities, toggleSeverity],
  );

  const handleToggleCategory = useCallback(
    (category: NotificationCategory) => {
      Analytics.getInstance().track(AnalyticsEvent.NotificationFilterChanged, {
        filter: category,
        enabled: !categories.has(category),
      });
      toggleCategory(category);
    },
    [categories, toggleCategory],
  );

  const handleReview = useCallback(
    (request: SkillReviewRequest) => {
      onNavigate();
      openSkill(skillsEnvironmentOf(request), request.skill.skillId, {
        kind: "review",
        version: request.change.version,
      });
    },
    [onNavigate],
  );

  const handleReviewEnvironment = useCallback(
    (row: SkillReviewEnvironmentRow) => {
      onNavigate();
      openSkillsNeedsApproval(skillsEnvironmentOf(row.latest));
    },
    [onNavigate],
  );

  const drawSkillRow = useCallback(
    (feedId: string): ReactNode => {
      const byFeedId = (candidate: SkillReviewRow): boolean =>
        skillReviewRowFeedId(candidate) === feedId;
      const unread = skillRows.unread.find(byFeedId);
      const row = unread ?? skillRows.read.find(byFeedId);
      if (row === undefined) return null;
      const read = unread === undefined;
      // Opening a row reads it, as opening a notification does.
      const readOnOpen = (): void => {
        if (!read) skillNews.markRowRead(row);
      };
      const isMarkingRead = skillNews.isReading(
        skillReviewRowEnvironmentId(row),
        skillReviewRowAt(row),
      );
      return row.kind === "request" ? (
        <SkillReviewItem
          request={row.request}
          onReview={(request) => {
            readOnOpen();
            handleReview(request);
          }}
          onMarkRead={() => skillNews.markRowRead(row)}
          isMarkingRead={isMarkingRead}
          read={read}
        />
      ) : (
        <SkillReviewEnvironmentItem
          row={row}
          onReview={(environmentRow) => {
            readOnOpen();
            handleReviewEnvironment(environmentRow);
          }}
          onMarkRead={skillNews.markRowRead}
          isMarkingRead={isMarkingRead}
          read={read}
        />
      );
    },
    [skillRows, skillNews, handleReview, handleReviewEnvironment],
  );

  const handleOpenSkillChanges = useCallback(
    (line: SkillChangeLine) => {
      onNavigate();
      openSkillActivity(skillsEnvironmentOf(line));
    },
    [onNavigate],
  );

  const drawChangeLine = useCallback(
    (feedId: string): ReactNode => {
      const line = skillNews.shown.find(
        (candidate) => skillChangeFeedId(candidate) === feedId,
      );
      if (line === undefined) return null;
      return (
        <SkillChangeLineItem
          line={line}
          onOpen={handleOpenSkillChanges}
          onMarkRead={skillNews.markLineRead}
          isMarkingRead={skillNews.isReading(line.environmentId, line.at)}
        />
      );
    },
    [skillNews, handleOpenSkillChanges],
  );

  // Recent activity's rows that are not notifications: the lines and the
  // waiting rows it lists.
  const drawRecentOther = useCallback(
    (feedId: string): ReactNode =>
      drawChangeLine(feedId) ?? drawSkillRow(feedId),
    [drawChangeLine, drawSkillRow],
  );

  // Alerts, not the host's Notifications page: what a person reaches for from
  // the bell is which kinds interrupt them, and that is this device's setting.
  const handleOpenSettings = useCallback(() => {
    onNavigate();
    openSettings({
      section: "alerts",
      resetToGeneral: false,
      tab: null,
      draft: null,
      hostId: null,
    });
  }, [onNavigate, openSettings]);

  const canLoadMoreAttention = attentionContinuationVisible(
    actions.canLoadMoreAttention,
    severities,
    categories,
  );
  const isEmpty = fullOccurrenceOrder.length === 0;
  const skillItemCount =
    skillRows.unread.length + skillRows.read.length + skillChangeLines.length;
  const nothingToShow = isEmpty && skillItemCount === 0;
  const isRecentFilteredEmpty =
    !nothingToShow && recentItems.length === 0 && isFiltered;

  // The LOCAL partition paginates in both modes: mixed mode keeps the host feed
  // open and `canLoadMoreHost` / `canLoadMoreUnreadRecent` report its remaining
  // cursor there, so gating the footer on `local` stranded every local row past
  // the first page - visible in the store, unreachable from the UI.
  const canLoadOlder =
    feedMode !== "upgrade-required" &&
    (unreadOnly ? actions.canLoadMoreUnreadRecent : actions.canLoadMoreHost);
  const isLoadingOlder = unreadOnly
    ? actions.isLoadingMoreUnreadRecent
    : actions.isLoadingMoreHost;
  const loadOlder = unreadOnly
    ? actions.loadMoreUnreadRecent
    : actions.loadMoreHost;
  const loadOlderError = unreadOnly
    ? actions.hasUnreadRecentLoadError
    : actions.hasHostLoadError;

  return (
    <TooltipProvider delayDuration={300}>
      {/* `data-notification-center` marks this surface for code that must ask
          "is focus inside the center right now?" without reaching for the
          shell ref (the keybinding chord's toggle-close, in
          `notifications-bell.tsx`). The bell's center and the strip's drawer
          open beside a column, and in a narrow window their width (the
          center's locked px, the drawer's share of the viewport) can outrun
          the room on that side; the room Radix measures, kept live, caps
          both. The phone's sheet is no popover and leaves it unset, so it
          caps nothing there. */}
      <div
        ref={shellRef}
        style={shellStyle}
        className={cn(
          "flex min-w-0 max-w-(--radix-popover-content-available-width) flex-col gap-0 overflow-hidden",
          chrome.shellClassName,
        )}
        data-notification-center=""
        data-testid="notifications-popover"
      >
        <NotificationsPopoverHeader
          title={chrome.title}
          headingRef={headingRef}
          unreadOnly={unreadOnly}
          severities={severities}
          categories={categories}
          onUnreadOnlyChange={handleUnreadOnlyChange}
          onToggleSeverity={handleToggleSeverity}
          onToggleCategory={handleToggleCategory}
          onFilterMenuOpenChange={onFilterMenuOpenChange}
          onFilterPointerDownOutside={handleFilterPointerDownOutside}
          onMarkAllRead={handleMarkAllRead}
          markAllRead={bulkButton({
            allLabel: "Mark all read",
            allDisabled: headerActionDisabled(
              notificationsMarkAllDisabled,
              skillNews.leftToRead,
            ),
            isFiltered,
            filteredCount: filteredReadCount,
            filteredLabel: `Mark ${String(filteredReadCount)} read`,
          })}
          isMarkingSkillNews={skillNews.isMarkingAllRead}
          showClearAll={feedMode === "cloud" || feedMode === "local"}
          clearAll={bulkButton({
            allLabel: "Clear all…",
            allDisabled: headerActionDisabled(
              notificationsClearAllDisabled,
              skillNews.leftToRead,
            ),
            isFiltered,
            filteredCount: filteredClearNow.rows.length,
            filteredLabel: `Clear ${String(filteredClearNow.rows.length)}…`,
          })}
          isClearingSkillNews={skillNews.isClearing}
          onClearAll={handleClearAll}
          onOpenSettings={handleOpenSettings}
          subtitle={notificationsSubtitle(feedMode, {
            isPartial: hostState.isPartial,
            hostLabel: hostState.hostLabel,
            notificationsSupport,
          })}
        />

        <OriginUnavailableBanner />
        <NotificationFeedStatusBanner
          isEmpty={nothingToShow}
          presentation={feedStatus}
        />

        <div
          ref={assignFeedScroll}
          className={cn(
            "min-h-0 flex-1 overflow-y-auto [overflow-anchor:none]",
            !mobile &&
              "pb-4 [mask-image:linear-gradient(to_bottom,#000_calc(100%_-_16px),transparent)]",
          )}
          style={{ marginTop: "var(--notification-filter-space, 0px)" }}
          data-testid="notifications-feed-scrollport"
        >
          {newArrivalCount > 0 && (
            <button
              type="button"
              onClick={revealNewArrivals}
              data-testid="notifications-new-arrivals"
              className="sticky top-2 z-30 mx-auto mb-1 block w-max rounded-full border border-border bg-popover px-2.5 py-1 text-ui-xs font-medium text-foreground shadow-sm"
            >
              {newArrivalCount} new notification
              {newArrivalCount === 1 ? "" : "s"}
            </button>
          )}
          <NotificationsFeedContent
            isEmpty={nothingToShow}
            presentation={feedStatus}
          >
            <NotificationsFeedSections
              needsYou={
                <NeedsYouGroup
                  items={needsYouItems}
                  bindings={feedWindow}
                  onActivate={handleActivate}
                />
              }
              attentionLabel={chrome.attentionLabel}
              hasNeedsYou={needsYouItems.length > 0}
              attentionItems={attentionItems}
              drawSkillRow={drawSkillRow}
              recentItems={recentItems}
              drawRecentOther={drawRecentOther}
              canLoadMoreAttention={canLoadMoreAttention}
              isLoadingMoreAttention={actions.isLoadingMoreAttention}
              hasAttentionLoadError={actions.hasAttentionLoadError}
              isRecentFilteredEmpty={isRecentFilteredEmpty}
              onLoadMoreAttention={() => actions.loadMoreAttention()}
              onActivate={handleActivate}
              onAcknowledge={handleAcknowledge}
              onResetFilters={resetFilters}
              feedWindow={feedWindow}
            />
          </NotificationsFeedContent>
        </div>

        {canLoadOlder ? (
          <footer className="shrink-0 border-t border-border/60 p-2">
            <LoadMoreButton
              label="Load older activity"
              isLoading={isLoadingOlder}
              hasError={loadOlderError}
              onClick={() => loadOlder()}
              testId="notifications-load-older"
            />
          </footer>
        ) : null}
      </div>
      <ClearNotificationsDialog
        open={clearAllConfirmOpen}
        onOpenChange={handleClearAllConfirmOpenChange}
        filtered={filteredClear}
        wholeFeedDescription={clearAllConfirmDescription({
          feedMode,
          cloudHasSnapshot,
          cloudConnectionState,
          cloudHasRowsOnScreen,
          cloudHasReviewNoticeOnScreen,
          hasRetainedHostRows,
        })}
        onConfirm={handleConfirmClearAll}
      />
    </TooltipProvider>
  );
}

function ClearNotificationsDialog(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly filtered: FilteredClear | null;
  readonly wholeFeedDescription: string;
  readonly onConfirm: () => void;
}): ReactNode {
  const { filtered } = props;
  return (
    <ConfirmDestructiveDialog
      blockedReason={filtered?.rows.length === 0 ? "" : null}
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={
        filtered === null
          ? "Clear all notifications?"
          : `Clear ${notificationCount(filtered.rows.length)}?`
      }
      description={
        filtered === null
          ? props.wholeFeedDescription
          : filteredClearDescription(filtered)
      }
      cascadeSummary={null}
      actionLabel={
        filtered === null
          ? "Clear all"
          : `Clear ${String(filtered.rows.length)}`
      }
      isPending={false}
      onConfirm={props.onConfirm}
    />
  );
}

interface NotificationsFeedSectionsProps {
  /** The Needs you group, above everything else. */
  readonly needsYou: ReactNode;
  readonly attentionLabel: string;
  readonly hasNeedsYou: boolean;
  /** Attention's rows as drawn: its notifications, and any skill rows placed among them. */
  readonly attentionItems: readonly NotificationFeedItem[];
  readonly drawSkillRow: (feedId: string) => ReactNode;
  /** Recent's rows as drawn: its notifications, and the changed-without-approval lines and waiting rows placed among them. */
  readonly recentItems: readonly NotificationFeedItem[];
  readonly drawRecentOther: (feedId: string) => ReactNode;
  readonly canLoadMoreAttention: boolean;
  readonly isLoadingMoreAttention: boolean;
  readonly hasAttentionLoadError: boolean;
  readonly isRecentFilteredEmpty: boolean;
  readonly onLoadMoreAttention: () => void;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  readonly onResetFilters: () => void;
  readonly feedWindow: NotificationFeedWindowBindings;
}

function NotificationsFeedSections(
  props: NotificationsFeedSectionsProps,
): ReactNode {
  const shouldReduceMotion = useReducedMotion() === true;
  const sectionLayout =
    shouldReduceMotion || props.feedWindow.suspendLayout ? false : "position";
  return (
    <LayoutGroup id="notifications-feed">
      {props.needsYou}
      <AnimatePresence initial={false}>
        {isAttentionSectionVisible({
          loadedAttentionCount: props.attentionItems.length,
          canLoadMoreAttention: props.canLoadMoreAttention,
        }) ? (
          <m.section
            key="attention-section"
            layout={sectionLayout}
            exit={shouldReduceMotion ? undefined : { height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="overflow-hidden px-4 pt-3"
          >
            <SectionLabel>{props.attentionLabel}</SectionLabel>
            <NotificationFeedWindow
              items={props.attentionItems}
              bindings={props.feedWindow}
              preserveRowExit
              drawOther={props.drawSkillRow}
              onActivate={props.onActivate}
              onAcknowledge={props.onAcknowledge}
            />
            {props.canLoadMoreAttention ? (
              <LoadMoreButton
                label="Load more"
                isLoading={props.isLoadingMoreAttention}
                hasError={props.hasAttentionLoadError}
                onClick={props.onLoadMoreAttention}
                testId="notifications-load-more-attention"
              />
            ) : null}
          </m.section>
        ) : null}
      </AnimatePresence>

      {props.isRecentFilteredEmpty &&
      (props.hasNeedsYou || props.attentionItems.length > 0) ? null : (
        <m.section
          layout={sectionLayout}
          transition={{ layout: { duration: 0.24, ease: "easeOut" } }}
          className="px-4 pt-3 pb-2"
        >
          {props.isRecentFilteredEmpty ? null : (
            <SectionLabel>Recent activity</SectionLabel>
          )}
          <RecentSectionBody
            items={props.recentItems}
            drawRecentOther={props.drawRecentOther}
            isFilteredEmpty={props.isRecentFilteredEmpty}
            onActivate={props.onActivate}
            onAcknowledge={props.onAcknowledge}
            onResetFilters={props.onResetFilters}
            feedWindow={props.feedWindow}
          />
        </m.section>
      )}
    </LayoutGroup>
  );
}

interface NotificationsPopoverHeaderProps {
  readonly title: string;
  readonly headingRef: RefObject<HTMLHeadingElement | null>;
  readonly unreadOnly: boolean;
  readonly severities: ReadonlySet<HostNotificationSeverity>;
  readonly categories: ReadonlySet<NotificationCategory>;
  readonly onUnreadOnlyChange: (next: boolean) => void;
  readonly onToggleSeverity: (severity: HostNotificationSeverity) => void;
  readonly onToggleCategory: (category: NotificationCategory) => void;
  readonly onFilterMenuOpenChange: (open: boolean) => void;
  readonly onFilterPointerDownOutside: (point: {
    readonly clientX: number;
    readonly clientY: number;
  }) => void;
  readonly onMarkAllRead: () => void;
  readonly markAllRead: BulkButton;
  /** Its press's reads of the changed-without-approval lines are on their way. */
  readonly isMarkingSkillNews: boolean;
  readonly showClearAll: boolean;
  readonly clearAll: BulkButton;
  /** Its confirmed press's reads of the changed-without-approval lines are on their way. */
  readonly isClearingSkillNews: boolean;
  readonly onClearAll: () => void;
  readonly onOpenSettings: () => void;
  readonly subtitle: string | null;
}

function NotificationsPopoverHeader({
  title,
  headingRef,
  unreadOnly,
  severities,
  categories,
  onUnreadOnlyChange,
  onToggleSeverity,
  onToggleCategory,
  onFilterMenuOpenChange,
  onFilterPointerDownOutside,
  onMarkAllRead,
  markAllRead,
  isMarkingSkillNews,
  showClearAll,
  clearAll,
  isClearingSkillNews,
  onClearAll,
  onOpenSettings,
  subtitle,
}: NotificationsPopoverHeaderProps): ReactNode {
  const mobile = useIsMobileViewport();
  // The rows of a filtered gesture go a few at a time, long after its press.
  // Neither button takes another until the last is answered.
  const isMarkingShown =
    useIsMutatingOf({
      mutationKey: notificationsMutationKeys.markShownRead(),
    }) > 0;
  const isClearingShown =
    useIsMutatingOf({ mutationKey: notificationsMutationKeys.clearShown() }) >
    0;
  const isMarkingAllRead = isMarkingSkillNews || isMarkingShown;
  const isClearingAll = isClearingSkillNews || isClearingShown;
  return (
    // A container: the strip's drawer is narrow in any window, and with the
    // words its last buttons would end past its edge.
    <header className="@container flex shrink-0 flex-col gap-2 border-b border-border/60 px-4 pt-3 pb-2.5">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <h2
          ref={headingRef}
          tabIndex={-1}
          data-notification-center-heading=""
          className="text-ui-sm font-semibold outline-none"
        >
          {title}
        </h2>
        <div className="flex shrink-0 items-center gap-0.5">
          <TooltipWrapper
            label={markAllRead.tooltip}
            side="bottom"
            sideOffset={6}
            align="end"
          >
            <Button
              type="button"
              variant="muted"
              size={mobile ? "icon-sm" : "sm"}
              onClick={onMarkAllRead}
              disabled={
                markAllRead.disabled || isMarkingAllRead || isClearingShown
              }
              aria-busy={isMarkingAllRead}
              data-testid="notifications-mark-all-read"
              aria-label={markAllRead.label}
            >
              {isMarkingAllRead ? (
                <AgentSpinningDots
                  className="size-3.5"
                  testId="notifications-mark-all-read-spinner"
                  variant={undefined}
                />
              ) : (
                <CheckCheck className="size-3.5" aria-hidden />
              )}
              {mobile ? null : (
                <span className="hidden @md:inline">{markAllRead.label}</span>
              )}
            </Button>
          </TooltipWrapper>
          {showClearAll ? (
            <>
              <span
                aria-hidden
                data-testid="notifications-clear-separator"
                className="mx-1 hidden h-4 w-px bg-border @md:block"
              />
              <TooltipWrapper
                label={clearAll.tooltip}
                side="bottom"
                sideOffset={6}
                align="end"
              >
                <Button
                  type="button"
                  variant={mobile ? "muted" : "muted-destructive"}
                  size={mobile ? "icon-sm" : "sm"}
                  onClick={onClearAll}
                  disabled={
                    clearAll.disabled || isClearingAll || isMarkingShown
                  }
                  aria-busy={isClearingAll}
                  data-testid="notifications-clear-all"
                  aria-label={clearAll.label}
                >
                  {isClearingAll ? (
                    <AgentSpinningDots
                      className="size-3.5"
                      testId="notifications-clear-all-spinner"
                      variant={undefined}
                    />
                  ) : (
                    <Trash2 className="size-3.5" aria-hidden />
                  )}
                  {mobile ? null : (
                    <span className="hidden @md:inline">{clearAll.label}</span>
                  )}
                </Button>
              </TooltipWrapper>
              <span
                aria-hidden
                className="mx-1 hidden h-4 w-px bg-border @md:block"
              />
            </>
          ) : null}
          <TooltipWrapper
            label="Notification settings"
            side="bottom"
            sideOffset={6}
            align="end"
          >
            <Button
              type="button"
              variant="muted"
              size="icon-sm"
              onClick={onOpenSettings}
              data-testid="notifications-open-settings"
              aria-label="Notification settings"
            >
              <Settings className="size-3.5" aria-hidden />
            </Button>
          </TooltipWrapper>
          <NotificationFilterMenu
            unreadOnly={unreadOnly}
            severities={severities}
            categories={categories}
            onUnreadOnlyChange={onUnreadOnlyChange}
            onToggleSeverity={onToggleSeverity}
            onToggleCategory={onToggleCategory}
            onOpenChange={onFilterMenuOpenChange}
            onPointerDownOutside={onFilterPointerDownOutside}
          />
        </div>
      </div>
      {subtitle === null ? null : (
        <p
          data-testid="notifications-subtitle"
          className="truncate text-ui-xs text-muted-foreground"
        >
          {subtitle}
        </p>
      )}
    </header>
  );
}

function cloudStateForFeedMode(
  feedMode: "local" | "cloud" | "upgrade-required",
  connectionState: CloudNotificationsConnectionState,
): CloudNotificationsConnectionState | null {
  if (feedMode === "upgrade-required") return "unavailable";
  return feedMode === "cloud" ? connectionState : null;
}

function notificationFeedStatus(input: {
  readonly feedMode: NotificationFeedMode;
  readonly connectionState: CloudNotificationsConnectionState;
  readonly hasSnapshot: boolean;
  /** Rows from a snapshot or the replica are on screen, possibly none. */
  readonly isPainted: boolean;
  /** At least one cloud row is on screen. */
  readonly hasRowsOnScreen: boolean;
}): NotificationFeedStatusPresentation | null {
  if (input.feedMode === "local") return null;
  // Every non-bootstrap branch below is worded about the CLOUD feed, not
  // "notifications": in cloud mode the merged list keeps rendering the
  // retained cloud snapshot plus app-local and collaboration rows while the
  // relay is down, so a whole-capability "unavailable" would overclaim. The
  // host-origin (v1) stream is deliberately not opened in cloud mode, which is
  // why the copy says "already on this device" rather than promising new
  // local events.
  if (input.feedMode === "upgrade-required") {
    return {
      title: "Cloud notifications unavailable",
      detail: "Update Traycer to reconnect to your notification feed.",
      isPending: false,
      tone: "degraded",
    };
  }
  if (input.connectionState === "connected" && input.hasSnapshot) return null;
  // `connected` here has no snapshot yet: the relay is up and the first page
  // is still on its way.
  if (
    !input.hasRowsOnScreen &&
    (input.connectionState === "connecting" ||
      input.connectionState === "connected")
  ) {
    return {
      title: "Loading notifications",
      detail: "Fetching your notification history.",
      isPending: true,
      tone: "neutral",
    };
  }
  if (input.isPainted && input.connectionState !== "unavailable") {
    return {
      title: "Reconnecting to cloud notifications",
      detail: "Showing notifications already on this device until it’s back.",
      isPending: true,
      tone: "degraded",
    };
  }
  return {
    title: "Cloud notifications unavailable",
    detail:
      "Showing notifications already on this device. We’ll keep trying to reconnect.",
    isPending: false,
    tone: "degraded",
  };
}

function NotificationFeedStatus(props: {
  readonly presentation: NotificationFeedStatusPresentation;
  readonly compact: boolean;
}): ReactNode {
  const degraded = props.presentation.tone === "degraded";
  // Amber = degraded-but-usable, the same `--warning` band the chat dead-tile
  // banner and shell-output notice use for "still readable, one plane down".
  // Never destructive: the relay retains its rows and retries by itself.
  const neutralIconClass = props.compact
    ? "text-muted-foreground"
    : "text-muted-foreground/45";
  const neutralTitleClass = props.compact
    ? "text-muted-foreground"
    : "text-foreground";
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        props.compact
          ? "flex shrink-0 items-center gap-2 border-b px-4 py-2"
          : "flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center",
        degraded
          ? "border-warning/40 bg-warning/10 text-warning-foreground"
          : "border-border/60 bg-foreground/3 text-muted-foreground",
      )}
      data-testid="notifications-feed-status"
      data-tone={props.presentation.tone}
    >
      {props.presentation.isPending ? (
        <AgentSpinningDots
          className={undefined}
          testId="notifications-feed-status-spinner"
          variant={undefined}
        />
      ) : (
        <BellOff
          className={cn(
            props.compact ? "size-3.5 shrink-0" : "size-8",
            degraded ? "text-warning/70" : neutralIconClass,
          )}
          aria-hidden
        />
      )}
      <div className={cn(props.compact ? "min-w-0" : "space-y-1")}>
        <p
          className={cn(
            props.compact ? "text-ui-xs" : "text-ui-sm",
            degraded ? "text-warning-foreground" : neutralTitleClass,
          )}
        >
          {props.presentation.title}
        </p>
        {props.compact ? null : (
          <p className="text-ui-xs text-muted-foreground">
            {props.presentation.detail}
          </p>
        )}
      </div>
    </div>
  );
}

function NotificationFeedStatusBanner(props: {
  readonly isEmpty: boolean;
  readonly presentation: NotificationFeedStatusPresentation | null;
}): ReactNode {
  if (props.isEmpty || props.presentation === null) return null;
  return <NotificationFeedStatus presentation={props.presentation} compact />;
}

function NotificationsFeedContent(props: {
  readonly isEmpty: boolean;
  readonly presentation: NotificationFeedStatusPresentation | null;
  readonly children: ReactNode;
}): ReactNode {
  if (!props.isEmpty) return props.children;
  if (props.presentation !== null) {
    return (
      <NotificationFeedStatus
        presentation={props.presentation}
        compact={false}
      />
    );
  }
  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center text-muted-foreground"
      data-testid="notifications-empty"
    >
      <BellOff className="size-8 text-muted-foreground/45" aria-hidden />
      <div className="space-y-1">
        <p className="text-ui-sm text-foreground">You&apos;re all caught up</p>
        <p className="text-ui-xs text-muted-foreground">
          New notifications will appear here.
        </p>
      </div>
    </div>
  );
}

/** One-open-cycle banner for a native click whose captured origin host no
 * longer matches the active host (see `notifications-popover-store.ts`).
 * Self-selects from the store so the parent doesn't carry this branch. */
function OriginUnavailableBanner(): ReactNode {
  const originUnavailable = useNotificationsPopoverStore(
    (state) => state.originUnavailable,
  );
  const hostLabel = useNotificationsPopoverStore(
    (state) => state.originUnavailableHostLabel,
  );
  if (!originUnavailable) return null;
  return (
    <p
      data-testid="notifications-origin-unavailable"
      className="shrink-0 border-b border-border/60 bg-foreground/5 px-4 py-2 text-ui-xs text-muted-foreground"
    >
      This notification is from {hostLabel ?? "another device"}, which
      isn&apos;t the active device right now.
    </p>
  );
}

interface RecentSectionBodyProps {
  readonly items: readonly NotificationFeedItem[];
  readonly drawRecentOther: (feedId: string) => ReactNode;
  readonly isFilteredEmpty: boolean;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  readonly onResetFilters: () => void;
  readonly feedWindow: NotificationFeedWindowBindings;
}

function RecentSectionBody(props: RecentSectionBodyProps): ReactNode {
  if (props.items.length > 0) {
    return (
      <NotificationFeedWindow
        items={props.items}
        bindings={props.feedWindow}
        preserveRowExit={false}
        drawOther={props.drawRecentOther}
        onActivate={props.onActivate}
        onAcknowledge={props.onAcknowledge}
      />
    );
  }
  if (props.isFilteredEmpty) {
    return <FilteredEmptyState onReset={props.onResetFilters} />;
  }
  return (
    <p
      data-testid="notifications-recent-empty"
      className="py-4 text-center text-ui-xs text-muted-foreground"
    >
      No recent activity
    </p>
  );
}

function useRelocatedNotificationIds(
  attentionIds: ReadonlyArray<string>,
  recentIds: ReadonlyArray<string>,
): ReadonlySet<string> {
  const previousAttentionIds = useRef(attentionIds);
  const [relocatedIds, setRelocatedIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  useEffect(() => {
    const currentAttentionIds = new Set(attentionIds);
    const currentRecentIds = new Set(recentIds);
    setRelocatedIds(
      new Set(
        previousAttentionIds.current.filter(
          (id) => !currentAttentionIds.has(id) && currentRecentIds.has(id),
        ),
      ),
    );
    previousAttentionIds.current = attentionIds;
  }, [attentionIds, recentIds]);
  return relocatedIds;
}

const NO_CHANGE_LINES: readonly SkillChangeLine[] = [];

interface SkillNewsInFeed {
  /** The changed-without-approval lines Recent activity shows under the current filter. */
  readonly shown: readonly SkillChangeLine[];
  /** Where each shown line, and each waiting row shown in Recent, sorts among Recent activity's rows. */
  readonly times: readonly TimedFeedRow[];
  /** Whether a read of the environment's seen moment up to `at` or later is on its way, from any control. */
  readonly isReading: (environmentId: string, at: number) => boolean;
  /** The lines and waiting rows the current filter shows, read ones included. */
  readonly shownCount: number;
  /** Lines and unread waiting rows with no read on its way, which Mark all read and Clear would read. */
  readonly leftToRead: number;
  readonly isMarkingAllRead: boolean;
  readonly isClearing: boolean;
  readonly markLineRead: (line: SkillChangeLine) => void;
  /** A waiting row's tick, and pressing it, read it. */
  readonly markRowRead: (row: SkillReviewRow) => void;
  /**
   * Mark all read and Clear read every line and unread waiting row the filter
   * shows. Clear cannot take a waiting row away while its change still waits,
   * so it reads it.
   */
  readonly markAllRead: () => void;
  readonly clearAll: () => void;
}

/** Where a move of the seen moment reads, and up to when. */
function seenMoveOf(mutation: Mutation): SkillSeenMove | null {
  const move = mutation.state.variables;
  return typeof move === "object" &&
    move !== null &&
    "environmentId" in move &&
    typeof move.environmentId === "string" &&
    "upTo" in move &&
    typeof move.upTo === "number"
    ? { environmentId: move.environmentId, upTo: move.upTo }
    : null;
}

/** The furthest each environment's moves on their way read up to. */
function readingUpTo(
  moves: ReadonlyArray<SkillSeenMove | null>,
): ReadonlyMap<string, number> {
  const upTo = new Map<string, number>();
  for (const move of moves)
    if (move !== null)
      upTo.set(
        move.environmentId,
        Math.max(upTo.get(move.environmentId) ?? move.upTo, move.upTo),
      );
  return upTo;
}

/** Where a skill row sorts among a section's rows. */
function skillReviewRowTime(row: SkillReviewRow): TimedFeedRow {
  return { feedId: skillReviewRowFeedId(row), at: skillReviewRowAt(row) };
}

function filterNeedsYouItems(
  items: ReadonlyArray<NeedsYouItemData>,
  severities: ReadonlySet<HostNotificationSeverity>,
  categories: ReadonlySet<NotificationCategory>,
  unreadOnly: boolean,
): ReadonlyArray<NeedsYouItemData> {
  return items.filter(
    (item) =>
      severities.has(item.row.severity) &&
      categories.has(item.row.category) &&
      (!unreadOnly || item.row.readAt === null),
  );
}

function attentionSkillRowTimes(
  unreadRows: readonly SkillReviewRow[],
  severities: ReadonlySet<HostNotificationSeverity>,
  categories: ReadonlySet<NotificationCategory>,
): readonly TimedFeedRow[] {
  return WAITING_ROWS_IN_RECENT ||
    !severities.has("needs_action") ||
    !categories.has("collaboration")
    ? []
    : unreadRows.map(skillReviewRowTime);
}

function isNotificationFilterActive(
  unreadOnly: boolean,
  severities: ReadonlySet<HostNotificationSeverity>,
  categories: ReadonlySet<NotificationCategory>,
): boolean {
  return (
    unreadOnly ||
    severities.size < ALL_NOTIFICATION_SEVERITIES.size ||
    categories.size < ALL_NOTIFICATION_CATEGORIES.size
  );
}

function attentionContinuationVisible(
  canLoadMoreAttention: boolean,
  severities: ReadonlySet<HostNotificationSeverity>,
  categories: ReadonlySet<NotificationCategory>,
): boolean {
  return (
    canLoadMoreAttention &&
    categories.size > 0 &&
    (severities.has("needs_action") || severities.has("failure"))
  );
}

const NO_SKILL_ROWS: readonly SkillReviewRow[] = [];

/** One move for each environment: up to its newest line or row here. */
function seenMovesLeft(
  lines: readonly SkillChangeLine[],
  rows: readonly SkillReviewRow[],
): SkillSeenMove[] {
  const upTo = new Map<string, number>();
  const take = (environmentId: string, at: number): void => {
    upTo.set(environmentId, Math.max(upTo.get(environmentId) ?? at, at));
  };
  for (const line of lines) take(line.environmentId, line.at);
  for (const row of rows)
    take(skillReviewRowEnvironmentId(row), skillReviewRowAt(row));
  return [...upTo].map(([environmentId, at]) => ({ environmentId, upTo: at }));
}

/**
 * Whether reading up to `at` leaves the hidden news of that environment
 * unread: the one seen moment reads everything older with it.
 */
function reachesNoHidden(
  hiddenLines: readonly SkillChangeLine[],
  hiddenRows: readonly SkillReviewRow[],
): (environmentId: string, at: number) => boolean {
  const oldest = new Map<string, number>();
  const take = (environmentId: string, at: number): void => {
    oldest.set(environmentId, Math.min(oldest.get(environmentId) ?? at, at));
  };
  for (const line of hiddenLines) take(line.environmentId, line.at);
  for (const row of hiddenRows)
    take(skillReviewRowEnvironmentId(row), skillReviewRowAt(row));
  return (environmentId, at) =>
    at < (oldest.get(environmentId) ?? Number.POSITIVE_INFINITY);
}

/**
 * The skill news the bell reads from the person's seen moment in each
 * environment, and how the feed reads it: the changed-without-approval lines,
 * and the waiting rows, unread when asked for after that moment. Reading
 * either moves the moment there up to the newest change or request it shows,
 * not to now: one that arrives meanwhile was never shown, so it stays unread.
 * Until the store has the move and the moment is read back, each read shows
 * as on its way. That is read from the mutation cache, so it still shows after
 * the center closes and opens again.
 */
function useSkillNewsInFeed(
  lines: readonly SkillChangeLine[],
  rows: BellSkillReviewRows,
  filters: {
    readonly severities: ReadonlySet<HostNotificationSeverity>;
    readonly categories: ReadonlySet<NotificationCategory>;
    readonly unreadOnly: boolean;
  },
): SkillNewsInFeed {
  const { severities, categories, unreadOnly } = filters;
  const { userId } = useSkillStoreViewer();
  const { mutate: markLineSeen } = useSkillSeenMutation("bell-line");
  const { mutate: markWaitingSeen } = useSkillSeenMutation("bell-waiting");
  const { mutate: markEverySeen } = useSkillSeenMutation("bell-mark-all");
  const { mutate: clearEverySeen } = useSkillSeenMutation("bell-clear");
  const movesOnTheirWay = useMutationStateOf(
    { mutationKey: skillStoreMutationKeys.seenBy(userId), status: "pending" },
    seenMoveOf,
  );
  const isMarkingAllRead =
    useIsMutatingOf({
      mutationKey: skillStoreMutationKeys.seen(userId, "bell-mark-all"),
    }) > 0;
  const isClearing =
    useIsMutatingOf({
      mutationKey: skillStoreMutationKeys.seen(userId, "bell-clear"),
    }) > 0;
  // Changed-without-approval lines are informational collaboration news;
  // waiting rows are collaboration decisions (`needs_action`, matching
  // `useBellState`). A line is always unread, so Unread only also hides a read
  // waiting row.
  const collaboration = categories.has("collaboration");
  const shown =
    collaboration && severities.has("info") ? lines : NO_CHANGE_LINES;
  const needsAction = collaboration && severities.has("needs_action");
  const unreadRowsShown =
    WAITING_ROWS_IN_RECENT && needsAction ? rows.unread : NO_SKILL_ROWS;
  const readRowsShown = needsAction && !unreadOnly ? rows.read : NO_SKILL_ROWS;
  return useMemo(() => {
    // A move covers what it reads up to, not the whole environment: under the
    // one seen moment it reads every older line or row there, never a newer one.
    const reading = readingUpTo(movesOnTheirWay);
    const isReading = (environmentId: string, at: number): boolean =>
      (reading.get(environmentId) ?? Number.NEGATIVE_INFINITY) >= at;
    const readable = reachesNoHidden(
      shown.length === 0 ? lines : NO_CHANGE_LINES,
      needsAction ? NO_SKILL_ROWS : rows.unread,
    );
    const linesLeft = shown.filter(
      (line) =>
        readable(line.environmentId, line.at) &&
        !isReading(line.environmentId, line.at),
    );
    const rowsLeft = needsAction
      ? rows.unread.filter((row) => {
          const environmentId = skillReviewRowEnvironmentId(row);
          const at = skillReviewRowAt(row);
          return readable(environmentId, at) && !isReading(environmentId, at);
        })
      : NO_SKILL_ROWS;
    const movesLeft = seenMovesLeft(linesLeft, rowsLeft);
    return {
      shown,
      times: [
        ...shown.map((line) => ({
          feedId: skillChangeFeedId(line),
          at: line.at,
        })),
        ...unreadRowsShown.map(skillReviewRowTime),
        ...readRowsShown.map(skillReviewRowTime),
      ],
      isReading,
      shownCount:
        shown.length +
        (needsAction ? rows.unread.length : 0) +
        readRowsShown.length,
      leftToRead: linesLeft.length + rowsLeft.length,
      isMarkingAllRead,
      isClearing,
      markLineRead: (line) =>
        markLineSeen({ environmentId: line.environmentId, upTo: line.at }),
      markRowRead: (row) =>
        markWaitingSeen({
          environmentId: skillReviewRowEnvironmentId(row),
          upTo: skillReviewRowAt(row),
        }),
      markAllRead: () => {
        for (const move of movesLeft) markEverySeen(move);
      },
      clearAll: () => {
        for (const move of movesLeft) clearEverySeen(move);
      },
    };
  }, [
    clearEverySeen,
    isClearing,
    isMarkingAllRead,
    lines,
    markEverySeen,
    markLineSeen,
    markWaitingSeen,
    movesOnTheirWay,
    needsAction,
    readRowsShown,
    rows.unread,
    shown,
    unreadRowsShown,
  ]);
}

/** Mark all read and Clear also read the skill news, so each stays live while some is left with no read on its way. */
function headerActionDisabled(
  notificationsDisabled: boolean,
  skillNewsLeftToRead: number,
): boolean {
  return notificationsDisabled && skillNewsLeftToRead === 0;
}

/** A section's ids without the rows the Needs you group already shows. */
function useWithoutNeedsYouRows(
  feedIds: ReadonlyArray<string>,
  items: ReadonlyArray<NeedsYouItemData>,
): ReadonlyArray<string> {
  return useMemo(() => {
    if (items.length === 0) return feedIds;
    const shown = new Set(items.map((item) => item.row.feedId));
    return feedIds.filter((feedId) => !shown.has(feedId));
  }, [feedIds, items]);
}

/** The environment a bell row about skills names, as the Skills page picks it. */
function skillsEnvironmentOf(
  row: SkillReviewRequest | SkillChangeLine,
): SkillsPickEnvironment {
  return {
    environmentId: row.environmentId,
    name: row.environmentName,
    personal: row.configurationId === PERSONAL_CONFIGURATION_ID,
  };
}

/**
 * The first group, in the Notifications drawer only: every prompt waiting on
 * the person. Not drawn while nothing waits.
 */
function NeedsYouGroup(props: {
  readonly items: ReadonlyArray<NeedsYouItemData>;
  readonly bindings: NotificationFeedWindowBindings;
  readonly onActivate: (row: MergedNotificationRow) => void;
}): ReactNode {
  const count = props.items.length;
  if (count === 0) return null;
  return (
    <section data-testid="needs-you-group" className="flex flex-col px-4 pt-3">
      <div className="sticky top-0 z-20 -mx-4 mb-1 bg-popover px-4 py-1 text-ui-sm font-semibold text-warning-foreground">
        Needs you · {count}
      </div>
      <NeedsYouFeedWindow
        items={props.items}
        bindings={props.bindings}
        onActivate={props.onActivate}
      />
    </section>
  );
}

function SectionLabel(props: { readonly children: ReactNode }): ReactNode {
  return (
    <div className="sticky top-0 z-20 -mx-4 mb-1 bg-popover px-4 py-1 text-ui-sm font-semibold text-foreground/85">
      {props.children}
    </div>
  );
}

interface LoadMoreButtonProps {
  readonly label: string;
  readonly isLoading: boolean;
  readonly hasError: boolean;
  readonly onClick: () => void;
  readonly testId: string;
}

/** Recoverable inline error/retry state occupies the same footprint as the
 * normal control - it never collapses the shell, and retrying just
 * re-invokes the same load action against the still-current cursor. */
function LoadMoreButton(props: LoadMoreButtonProps): ReactNode {
  // The pages come from the host that owns the notification streams.
  const notificationHostId = useNotificationResolveHostId();
  if (props.hasError) {
    return (
      <div
        data-testid={`${props.testId}-error`}
        className="mt-1 flex w-full items-center justify-between gap-2 rounded-md border border-destructive/30 bg-destructive/5 px-2.5 py-1.5 text-ui-xs text-destructive"
      >
        <span>Couldn&apos;t load more.</span>
        <Button
          type="button"
          variant="destructive-ghost"
          size="xs"
          onClick={() => {
            if (notificationHostId !== null) {
              redialHostForRetry(notificationHostId);
            }
            props.onClick();
          }}
          data-testid={`${props.testId}-retry`}
          className="h-auto"
        >
          Retry
        </Button>
      </div>
    );
  }
  return (
    <Button
      type="button"
      variant="muted"
      size="xs"
      onClick={props.onClick}
      disabled={props.isLoading}
      data-testid={props.testId}
      className="mt-1 w-full h-7"
    >
      {props.label}
      {props.isLoading ? (
        <AgentSpinningDots
          className={undefined}
          testId={`${props.testId}-spinner`}
          variant={undefined}
        />
      ) : null}
    </Button>
  );
}

function FilteredEmptyState(props: {
  readonly onReset: () => void;
}): ReactNode {
  return (
    <EmptyState
      icon={SearchX}
      title="No notifications match"
      description={null}
      action={
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={props.onReset}
          data-testid="notifications-filter-reset"
        >
          Clear filters
        </Button>
      }
      testId="notifications-filter-empty"
    />
  );
}

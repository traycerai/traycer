import { notificationBody } from "@/lib/notifications/reply-body";
import { useAgentActivityStore } from "@/stores/agent-activity-store";
import {
  memo,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { m, useIsPresent, useReducedMotion } from "motion/react";
import {
  Bell,
  Check,
  CheckCircle2,
  FolderX,
  MessageCircle,
  MessageSquarePlus,
  MessageSquareX,
  Monitor,
  Move,
  Package,
  Shield,
  ShieldAlert,
  UserMinus,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import {
  FAILURE_TONE,
  NOTIFICATION_STATUS_TONES,
  notificationFeedTone,
  TERMINAL_FAILURE_TONE,
} from "@/components/notifications/notification-indicator-tones";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { FeedbackDraftSendControl } from "@/components/notifications/feedback-draft-send-control";
import {
  NotificationChatMark,
  NotificationMarkDot,
  type NotificationMarkDotTone,
} from "@/components/notifications/notification-chat-mark";
import { NotificationServiceMark } from "@/components/notifications/notification-service-mark";
import { notificationChatOf } from "@/components/notifications/notification-chat";
import { useHeadingFocusOnRemoval } from "@/components/notifications/use-heading-focus-on-removal";
import type { HostDirectoryEntry } from "@traycer-clients/shared/host-client/host-directory";
import {
  hostUnavailability,
  isConfirmedTransportRefusal,
  type HostUnavailability,
} from "@traycer-clients/shared/host-client/remote-fetcher";
import { useRemoteSessionPollReadiness } from "@/hooks/agent/use-host-reachability";
import { useHostDirectoryEntry } from "@/hooks/host/use-host-directory-entry";
import { notificationPayloadRequiresOriginHost } from "@/hooks/notifications/use-notification-activation";
import { isTextTruncated } from "@/hooks/ui/use-is-text-truncated";
import { useRelativeTimestamp } from "@/lib/relative-time";
import { cn } from "@/lib/utils";
import {
  type MergedNotificationRow,
  type ReviewQueueDetail,
  useMergedNotificationRow,
} from "@/stores/notifications/merged-notifications";
import { useNotificationOpeningStore } from "@/stores/notifications/notification-opening-store";
import { EPIC_ACCESS_LOST_ID_PREFIX } from "@/stores/notifications/app-local-notifications-store";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { HOST_NOTIFICATION_PENDING_PROMPT_KINDS } from "@traycer/protocol/host/notifications/host-notifications";
import { a2aReviewPendingTitle } from "@traycer/protocol/host/notifications/presentation";

interface NotificationRowVirtualPlacement {
  readonly index: number;
  /** The virtualizer's measure callback. Called with null when the row unmounts. */
  readonly measure: (element: HTMLLIElement | null) => void;
  /** 1-based position among the rows still in this list, not just the window. */
  readonly posInSet: number;
  /** How many rows the list holds, including those that are not mounted. */
  readonly setSize: number;
}

interface NotificationRowProps {
  readonly feedId: string;
  /** Briefly identifies a row that just moved from Attention into Recent. */
  readonly highlightRelocation: boolean;
  /** Suspends layout projection while virtual rows recycle during scroll. */
  readonly suspendLayout?: boolean;
  readonly onActivate: (row: MergedNotificationRow) => void;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
  /**
   * Set when the row is drawn inside the feed window. Omitted for a row
   * rendered on its own, which is not part of a virtualized set.
   */
  readonly virtual: NotificationRowVirtualPlacement | undefined;
}

/**
 * Whether an origin-host-bound row must stop offering its action.
 *
 * DERIVATION, not the coarse bit, and the difference is the whole point of this
 * function existing. It used to disable the row for anything the directory did
 * not call `available`, which folded a failed liveness read in with a host that
 * is genuinely gone: an approval prompt on a perfectly healthy machine went
 * grey and un-actionable because one Redis read on the cloud side came back
 * blind. `indeterminate` therefore does NOT disable — the activation path dials
 * and fails on its own evidence, which is recoverable, where a disabled row is
 * a dead end the user cannot argue with.
 *
 * A CONFIRMED refusal still disables, because for it the action really has
 * nowhere to go: `offline` (the host is detached).
 *
 * "Confirmed" is asked through `isConfirmedTransportRefusal` - the SAME
 * ready-session-aware gate the activation path itself dials through
 * (`ensureOriginHostSelected` -> `dialableHostEndpoint`) - not by re-reading
 * the raw verdict here. The two must agree, and a hand-rolled second gate is
 * how they stop agreeing: reading `hostUnavailability` directly greyed out a
 * cloud-`offline` origin this client held a READY live session to (firsthand
 * proof the route works, which every other gate lets outrank the registry),
 * and refused the fuse-window recovery dial the transport would have
 * attempted. `hostUnavailability` now supplies only the per-reason copy once
 * the refusal is confirmed.
 *
 * `hasReadySession` is the component's REACTIVE answer to
 * `hasReadyRemoteSession` (via `useRemoteSessionPollReadiness`), not read
 * here: the session cache is pull-only and a readiness flip changes neither
 * the notification row nor any directory value, so a direct read froze the
 * refusal at whatever the cache said when something else happened to
 * re-render the row - the same staleness the host picker's refusal predicate
 * had.
 */
function originRefusal(input: {
  readonly row: MergedNotificationRow;
  readonly originEntry: HostDirectoryEntry | null;
  readonly hasReadySession: boolean;
}): HostUnavailability | null {
  const requiresOriginHost =
    input.row.payload !== null &&
    notificationPayloadRequiresOriginHost(input.row.payload);
  if (!requiresOriginHost) return null;
  if (input.row.originHostId === null) return "offline";
  if (input.originEntry === null) return "offline";
  if (!isConfirmedTransportRefusal(input.originEntry, input.hasReadySession)) {
    return null;
  }
  // A confirmed refusal is exactly `offline`.
  return hostUnavailability(input.originEntry);
}

const ROW_CLASS =
  "relative flex items-start gap-2.5 border-b border-border/60 py-2.5 pr-4 pl-6 outline-none last:border-b-0 hover:bg-foreground/6 focus-visible:bg-foreground/6 focus-visible:ring-1 focus-visible:ring-ring/50 focus-visible:ring-inset has-[:focus-visible]:bg-foreground/6 active:press-scrim pointer-coarse:touch-chrome";

const DEPARTING_ROW_CLASS = cn(ROW_CLASS, "pointer-events-none");

function rowMotionProps(options: {
  readonly feedId: string;
  readonly shouldReduceMotion: boolean;
  readonly suspendLayout: boolean;
}): {
  readonly layout: "position" | false;
  readonly layoutId: string | undefined;
  readonly exit: { readonly opacity: number } | undefined;
} {
  if (options.shouldReduceMotion) {
    return { layout: false, layoutId: undefined, exit: undefined };
  }
  if (options.suspendLayout) {
    return { layout: false, layoutId: undefined, exit: { opacity: 0 } };
  }
  return {
    layout: "position",
    layoutId: `notification-row-${options.feedId}`,
    exit: { opacity: 0 },
  };
}

function areVirtualPlacementsEqual(
  prev: NotificationRowVirtualPlacement | undefined,
  next: NotificationRowVirtualPlacement | undefined,
): boolean {
  if (prev === next) return true;
  if (prev === undefined || next === undefined) return false;
  return (
    prev.index === next.index &&
    prev.measure === next.measure &&
    prev.posInSet === next.posInSet &&
    prev.setSize === next.setSize
  );
}

function areNotificationRowPropsEqual(
  prev: NotificationRowProps,
  next: NotificationRowProps,
): boolean {
  return (
    prev.feedId === next.feedId &&
    prev.highlightRelocation === next.highlightRelocation &&
    (prev.suspendLayout ?? false) === (next.suspendLayout ?? false) &&
    prev.onActivate === next.onActivate &&
    prev.onAcknowledge === next.onAcknowledge &&
    areVirtualPlacementsEqual(prev.virtual, next.virtual)
  );
}

function blockDepartingClick(event: MouseEvent<HTMLLIElement>): void {
  event.preventDefault();
  event.stopPropagation();
}

function blockDepartingKeyDown(event: KeyboardEvent<HTMLLIElement>): void {
  if (event.key !== "Enter" && event.key !== " ") return;
  event.preventDefault();
  event.stopPropagation();
}

function isEpicAccessLostRow(row: MergedNotificationRow): boolean {
  return (
    row.source === "app-local" &&
    row.sourceId.startsWith(EPIC_ACCESS_LOST_ID_PREFIX)
  );
}

function isFromRowControl(event: MouseEvent<HTMLLIElement>): boolean {
  return (
    event.target instanceof Element && event.target.closest("button") !== null
  );
}

function handleNotificationRowKeyDown(
  event: KeyboardEvent<HTMLLIElement>,
  canActivate: boolean,
  row: MergedNotificationRow,
  onActivate: (row: MergedNotificationRow) => void,
): void {
  if (event.target !== event.currentTarget) return;
  if (event.key !== "Enter" && event.key !== " ") return;
  if (!canActivate) return;
  event.preventDefault();
  onActivate(row);
}

function notificationRowAttributes(input: {
  readonly leaving: boolean;
  readonly isRead: boolean;
  readonly originUnavailable: boolean;
}): {
  readonly className: string;
  readonly departingAttr: "" | undefined;
  readonly readAttr: "true" | "false";
  readonly originStateAttr: "unavailable" | "available";
} {
  return {
    className: input.leaving ? DEPARTING_ROW_CLASS : ROW_CLASS,
    departingAttr: input.leaving ? "" : undefined,
    readAttr: input.isRead ? "true" : "false",
    originStateAttr: input.originUnavailable ? "unavailable" : "available",
  };
}

function NotificationRowIndicators(props: {
  readonly highlightRelocation: boolean;
  readonly shouldReduceMotion: boolean;
  readonly isRead: boolean;
}): ReactNode {
  return (
    <>
      {props.highlightRelocation && !props.shouldReduceMotion ? (
        <m.span
          aria-hidden
          data-testid="notification-relocation-highlight"
          className="pointer-events-none absolute inset-0 bg-primary/15"
          initial={{ opacity: 1 }}
          animate={{ opacity: 0 }}
          transition={{ duration: 0.9, ease: "easeOut" }}
        />
      ) : null}
      {props.isRead ? null : (
        <span
          aria-hidden
          data-testid="notification-unread-rail"
          className="absolute inset-y-0 left-0 w-0.5 bg-primary"
        />
      )}
    </>
  );
}

/**
 * One flat row, a title line over a body of up to two lines - a small
 * semantic glyph, title/meta content, trailing relative time, and exactly
 * one primary interactive control. A navigable row's primary control is the row itself (click to
 * activate) with a sibling mark-as-read affordance while unread; a
 * payload-less row never pretends to navigate - its only control is an
 * explicit acknowledge button, so neither shape ever nests a button inside
 * a button. Unread state is a full-height accent
 * rail on the row's leading edge (matching the app's pre-existing rail
 * language) plus title weight - the rail is absolutely positioned inside a
 * permanently-reserved edge inset (`pl-6` on the row regardless of rail
 * visibility), so its presence never shifts row content. The row itself
 * spans the popover's true edge-to-edge width (no section-level inset) so
 * its bottom divider isn't cut off short of the popover's edges - `pl-6`/
 * `pr-4` reproduce the section inset plus the rail gutter purely as content
 * padding.
 */
export const NotificationRow = memo(function NotificationRow(
  props: NotificationRowProps,
): ReactNode {
  const { onAcknowledge } = props;
  const row = useMergedNotificationRow(props.feedId);
  const opening = useNotificationOpeningStore(
    (state) => state.feedId === props.feedId,
  );
  // Hooks must remain unconditional while an exact-removal frame makes this
  // row disappear between renders; the empty-id fallback is what keeps the
  // two origin-host subscriptions below callable for a vanished row.
  const originHostId = row?.originHostId ?? "";
  const originHost = useHostDirectoryEntry(originHostId);
  const shouldReduceMotion = useReducedMotion() === true;
  const leaving = !useIsPresent();
  const rowRef = useRef<HTMLLIElement | null>(null);
  useHeadingFocusOnRemoval(rowRef);
  // Subscribed, not read at render time: `originRefusal` is ready-session-
  // aware, and a readiness flip changes no value this row otherwise
  // subscribes to. An empty id reads as "no ready session", the right answer
  // for a row with no origin host.
  const originHasReadySession = useRemoteSessionPollReadiness(originHostId);
  const virtual = props.virtual;
  const virtualMeasure = virtual?.measure;
  const bindRow = useCallback(
    (element: HTMLLIElement | null) => {
      rowRef.current = element;
      virtualMeasure?.(element);
    },
    [virtualMeasure],
  );
  const handleRowAcknowledge = useCallback(
    (target: MergedNotificationRow) => {
      if (rowRef.current?.contains(document.activeElement) === true) {
        rowRef.current.focus({ preventScroll: true });
      }
      onAcknowledge(target);
    },
    [onAcknowledge],
  );
  if (row === null) return null;

  const isNavigable = row.payload !== null;
  const isRead = row.readAt !== null;
  const originUnavailability = originRefusal({
    row,
    originEntry: originHost,
    hasReadySession: originHasReadySession,
  });
  const originUnavailable = originUnavailability !== null;
  const glyph = notificationRowGlyph(row);
  const Icon = glyph.icon;
  const markDot = notificationMarkDotTone(row);
  const motionProps = rowMotionProps({
    feedId: row.feedId,
    shouldReduceMotion,
    suspendLayout: props.suspendLayout === true,
  });
  const attrs = notificationRowAttributes({
    leaving,
    isRead,
    originUnavailable,
  });
  // Same condition the navigable body button renders under, so keyboard
  // activation of a focused row and a click on that button are the same act.
  const canActivate = !leaving && isNavigable && !originUnavailable;
  // The lost-access entry leads nowhere: pressing it only marks it read.
  const acknowledgesOnPress = !leaving && !isRead && isEpicAccessLostRow(row);

  return (
    <m.li
      layout={motionProps.layout}
      layoutId={motionProps.layoutId}
      exit={motionProps.exit}
      transition={{
        layout: { duration: 0.24, ease: "easeOut" },
        opacity: { duration: 0.12, ease: "easeOut" },
      }}
      // hover:/has-[:focus-visible]: give the whole row a subtle tint
      // whenever any of its interactive controls is hovered or keyboard-
      // focused, so the user can see what they're targeting - distinct from
      // the unread rail, which is a persistent state marker, not a hover
      // affordance (no persistent row tint). The row is not a Button, so it
      // opts into the shared press scrim itself; `hover:` is media-gated to
      // hover-capable pointers, so without it a finger sees nothing at all for
      // the whole press.
      //
      // `tabIndex={-1}` makes the row itself the arrow-key landing spot
      // (see `notification-feed-keyboard-navigation.ts`) without adding a Tab
      // stop: Tab order still runs through the row's controls only.
      tabIndex={-1}
      onClickCapture={leaving ? blockDepartingClick : undefined}
      onClick={(event) => {
        if (acknowledgesOnPress && !isFromRowControl(event)) {
          handleRowAcknowledge(row);
        }
      }}
      onKeyDownCapture={leaving ? blockDepartingKeyDown : undefined}
      onKeyDown={(event) =>
        handleNotificationRowKeyDown(
          event,
          canActivate || acknowledgesOnPress,
          row,
          acknowledgesOnPress ? handleRowAcknowledge : props.onActivate,
        )
      }
      ref={bindRow}
      data-index={virtual?.index}
      aria-posinset={virtual?.posInSet}
      aria-setsize={virtual?.setSize}
      className={attrs.className}
      data-testid="notification-entry"
      data-notification-id={row.feedId}
      data-notification-departing={attrs.departingAttr}
      data-notification-read={attrs.readAttr}
      data-notification-severity={row.severity}
      data-notification-origin-state={attrs.originStateAttr}
    >
      <NotificationRowIndicators
        highlightRelocation={props.highlightRelocation}
        shouldReduceMotion={shouldReduceMotion}
        isRead={isRead}
      />
      <span
        aria-hidden
        className="flex size-6 shrink-0 items-center justify-center"
      >
        <NotificationChatMark
          chat={notificationChatOf(row.payload, row.chatSender ?? null)}
          className="size-4"
          badge={
            markDot === null ? null : <NotificationMarkDot tone={markDot} />
          }
          fallback={
            <NotificationServiceMark
              payload={row.payload}
              fallback={<Icon className={cn("size-4", glyph.colorClassName)} />}
            />
          }
        />
      </span>
      <NotificationRowWithInlineControls
        row={row}
        originUnavailable={originUnavailable}
        leaving={leaving}
      >
        <NotificationRowMain
          row={row}
          isRead={isRead}
          isNavigable={isNavigable}
          leaving={leaving}
          opening={opening}
          originUnavailability={originUnavailability}
          onActivate={props.onActivate}
        />
      </NotificationRowWithInlineControls>
      <div className="flex shrink-0 flex-col items-end gap-1 pt-0.5">
        <NotificationTimestamp createdAt={row.createdAt} />
        <NotificationRowTrailingControl
          row={row}
          isNavigable={isNavigable}
          isRead={isRead}
          leaving={leaving}
          opening={opening}
          onAcknowledge={handleRowAcknowledge}
        />
      </div>
    </m.li>
  );
}, areNotificationRowPropsEqual);

/**
 * A row's own controls (a feedback draft's Send) sit
 * UNDER the row's main area and never inside it, because that area is one
 * button when the row is navigable and the controls are buttons of their own.
 *
 * Every other row gets its main area back untouched, with no wrapper.
 */
function NotificationRowWithInlineControls(props: {
  readonly row: MergedNotificationRow;
  readonly originUnavailable: boolean;
  readonly leaving: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const controls = notificationRowInlineControls(
    props.row,
    props.originUnavailable,
  );
  if (controls === null) return props.children;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1.5">
      {props.children}
      <div inert={props.leaving || undefined}>{controls}</div>
    </div>
  );
}

function notificationRowInlineControls(
  row: MergedNotificationRow,
  originUnavailable: boolean,
): ReactNode {
  if (
    row.payload === null ||
    row.payload.kind !== "feedbackDraft" ||
    row.originHostId === null ||
    originUnavailable
  ) {
    return null;
  }
  return (
    <FeedbackDraftSendControl
      hostId={row.originHostId}
      epicId={row.payload.epicId}
      chatId={row.payload.chatId}
      blockId={row.payload.blockId}
      resolved={row.resolvedAt !== null}
    />
  );
}

function NotificationRowMain(props: {
  readonly row: MergedNotificationRow;
  readonly isRead: boolean;
  readonly isNavigable: boolean;
  readonly leaving: boolean;
  readonly opening: boolean;
  readonly originUnavailability: HostUnavailability | null;
  readonly onActivate: (row: MergedNotificationRow) => void;
}): ReactNode {
  const description = useAgentActivityStore((state) =>
    notificationBody(props.row, state.byHost),
  );
  const reviewQueue = props.row.reviewQueue ?? null;
  const body =
    reviewQueue === null ? (
      <NotificationRowBody
        title={props.row.title}
        body={description}
        isRead={props.isRead}
      />
    ) : (
      <ReviewQueueRowBody
        queue={reviewQueue}
        body={description}
        isRead={props.isRead}
      />
    );

  if (props.isNavigable && props.originUnavailability === null) {
    return (
      <button
        type="button"
        tabIndex={props.leaving ? -1 : undefined}
        aria-disabled={props.leaving || undefined}
        aria-busy={props.opening || undefined}
        onClick={props.leaving ? undefined : () => props.onActivate(props.row)}
        className="min-w-0 flex-1 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        {body}
      </button>
    );
  }

  return (
    <div className="min-w-0 flex-1">
      {body}
      {props.originUnavailability === null ? null : (
        <span
          data-testid="notification-origin-unavailable"
          className="block text-ui-xs text-muted-foreground"
        >
          The originating host is unavailable.
        </span>
      )}
    </div>
  );
}

interface NotificationRowTrailingControlProps {
  readonly row: MergedNotificationRow;
  readonly isNavigable: boolean;
  readonly isRead: boolean;
  readonly leaving: boolean;
  readonly opening: boolean;
  readonly onAcknowledge: (row: MergedNotificationRow) => void;
}

/** The sibling trailing control acknowledges every unread row, including
 * questions and permission requests. Acknowledging notification awareness
 * never resolves the underlying chat workflow. A row whose press is still
 * learning what it can open shows dots there, read or not. */
function NotificationRowTrailingControl(
  props: NotificationRowTrailingControlProps,
): ReactNode {
  if (props.opening) {
    return (
      <span className="inline-flex size-5 items-center justify-center text-muted-foreground">
        <AgentSpinningDots
          className="size-3.5"
          testId="notification-opening"
          variant={undefined}
        />
      </span>
    );
  }
  if (props.isRead) return null;
  return (
    <NotificationRowControlButton
      label={props.isNavigable ? "Mark as read" : "Acknowledge"}
      testId={
        props.isNavigable
          ? "notification-mark-read"
          : "notification-acknowledge"
      }
      onClick={() => props.onAcknowledge(props.row)}
      // The feed's read mutations keep no pending state per row to show here.
      isPending={false}
      disabled={props.leaving}
    />
  );
}

interface NotificationRowControlButtonProps {
  readonly label: string;
  readonly testId: string;
  readonly onClick: () => void;
  /** Its press is on its way: the tick is disabled and shows dots. */
  readonly isPending: boolean;
  readonly disabled?: boolean;
}

/** The shared right-edge tick button. Mark-as-read and acknowledge use the
 * same affordance visually. It is a sibling of the
 * navigable body button, never nested inside it, so a click can't activate the
 * row. */
export function NotificationRowControlButton(
  props: NotificationRowControlButtonProps,
): ReactNode {
  const isDisabled = props.isPending || props.disabled === true;
  return (
    <TooltipWrapper
      label={props.label}
      side="left"
      sideOffset={undefined}
      align={undefined}
    >
      <button
        type="button"
        onClick={props.disabled === true ? undefined : props.onClick}
        disabled={isDisabled}
        tabIndex={props.disabled === true ? -1 : undefined}
        aria-busy={props.isPending}
        aria-label={props.label}
        data-testid={props.testId}
        className="inline-flex size-5 items-center justify-center rounded-sm text-muted-foreground hover:bg-foreground/8 hover:text-foreground active:press-scrim focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
      >
        {props.isPending ? (
          <AgentSpinningDots
            className="size-3.5"
            testId={`${props.testId}-spinner`}
            variant={undefined}
          />
        ) : (
          <Check className="size-3.5" aria-hidden />
        )}
      </button>
    </TooltipWrapper>
  );
}

interface NotificationRowBodyProps {
  readonly title: string;
  readonly body: string;
  readonly isRead: boolean;
}

/**
 * A team's waiting count, titled with the team's name when the person's
 * environment list names it, else "your team". Mounted only for those rows,
 * so no other row reads the list.
 */
function ReviewQueueRowBody(props: {
  readonly queue: ReviewQueueDetail;
  readonly body: string;
  readonly isRead: boolean;
}): ReactNode {
  const environments = useEnvironmentListQuery(true);
  const team = environments.data?.environments.find(
    (row) =>
      row.environmentId === props.queue.environmentId &&
      row.ownerKind === "organization",
  );
  return (
    <NotificationRowBody
      title={a2aReviewPendingTitle(
        props.queue.pendingCount,
        team?.label ?? "your team",
      )}
      body={props.body}
      isRead={props.isRead}
    />
  );
}

function useTruncatedTitleTooltip(
  title: string,
  titleRef: RefObject<HTMLSpanElement | null>,
): {
  readonly open: boolean;
  readonly onOpenChange: (next: boolean) => void;
} {
  const [open, setOpen] = useState(false);
  // Closed titles allocate no ResizeObserver and read no layout during scroll.
  useLayoutEffect(() => {
    const element = titleRef.current;
    if (!open || element === null) return;
    const closeIfFits = (): void => {
      if (!isTextTruncated(element)) setOpen(false);
    };
    closeIfFits();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(closeIfFits);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, title, titleRef]);
  const onOpenChange = useCallback(
    (next: boolean) => {
      const element = titleRef.current;
      setOpen(next && element !== null && isTextTruncated(element));
    },
    [titleRef],
  );
  return { open, onOpenChange };
}

function NotificationRowBody(props: NotificationRowBodyProps): ReactNode {
  const { title, body, isRead } = props;
  const titleRef = useRef<HTMLSpanElement>(null);
  const tooltip = useTruncatedTitleTooltip(title, titleRef);
  return (
    <>
      <TooltipWrapper
        label={title}
        open={tooltip.open}
        onOpenChange={tooltip.onOpenChange}
        side="bottom"
        sideOffset={6}
        align="start"
      >
        <span
          ref={titleRef}
          data-testid="notification-title"
          className={cn(
            "block truncate text-ui-sm leading-snug",
            isRead
              ? "font-medium text-foreground/85"
              : "font-semibold text-foreground",
          )}
        >
          {title}
        </span>
      </TooltipWrapper>
      {/* Two lines, not one: a failure row's body ends in what went wrong,
          after an agent name long enough to push it off a single line. */}
      <span
        data-testid="notification-body"
        className="line-clamp-2 text-ui-xs wrap-anywhere text-muted-foreground"
      >
        {body}
      </span>
    </>
  );
}

interface NotificationTimestampProps {
  readonly createdAt: number;
}

// Isolated leaf so the shared 60s clock only re-renders this span - the
// surrounding row, glyph, and button subtree stay still between ticks (and,
// critically, never touch the frozen outer shell dimensions).
export function NotificationTimestamp(
  props: NotificationTimestampProps,
): ReactNode {
  const label = useRelativeTimestamp(props.createdAt);
  return (
    <span
      data-testid="notification-timestamp"
      className="text-ui-xs text-muted-foreground"
    >
      {label}
    </span>
  );
}

interface RowGlyph {
  readonly icon: LucideIcon;
  readonly colorClassName: string;
}

const FAILURE_COLOR = "text-destructive";
const NEUTRAL_COLOR = "text-muted-foreground";
const SUCCESS_COLOR = "text-success-foreground";
const INVITE_COLOR = "text-primary";

/** Severity/category glyph selection - color is the only severity signal
 * (no background tint, no icon-tile), matching the approved flat visual
 * contract. */
function notificationRowGlyph(row: MergedNotificationRow): RowGlyph {
  if (row.appLocalKind !== null) {
    const tone =
      row.appLocalKind === "terminal.closed" ||
      row.appLocalKind === "terminal.crashed"
        ? TERMINAL_FAILURE_TONE
        : FAILURE_TONE;
    return { icon: tone.Icon, colorClassName: tone.className };
  }
  const statusTone = notificationFeedTone(row);
  const semanticIcon = hostNotificationSemanticIcon(row);
  if (statusTone !== null) {
    return {
      icon: semanticIcon ?? statusTone.Icon,
      colorClassName: statusTone.className,
    };
  }
  if (semanticIcon !== null) {
    return { icon: semanticIcon, colorClassName: NEUTRAL_COLOR };
  }
  return hostKindGlyph(row.hostKind);
}

/**
 * The dot a notification's chat mark wears, as the sidebar marks a task:
 * red for a failure (a stalled agent and a bot's post that still did not go
 * out included), amber for a pending prompt still waiting on the person, and
 * none for anything else, a finished turn or an answered prompt included.
 */
function notificationMarkDotTone(
  row: MergedNotificationRow,
): NotificationMarkDotTone | null {
  if (row.severity === "failure" || row.hostKind === "agent.stalled") {
    return "failed";
  }
  if (row.resolvedAt !== null || row.hostKind === null) return null;
  if (row.botService?.cause === "post_failed") return "failed";
  return HOST_NOTIFICATION_PENDING_PROMPT_KINDS.includes(row.hostKind)
    ? "needs-you"
    : null;
}

const NEUTRAL_BELL: RowGlyph = { icon: Bell, colorClassName: NEUTRAL_COLOR };
const FAILED_CHAT: RowGlyph = {
  icon: MessageSquareX,
  colorClassName: FAILURE_COLOR,
};

/**
 * The fallback glyph of every host kind. A record, so a new kind cannot
 * compile without one.
 */
const HOST_KIND_GLYPHS: Record<
  NonNullable<MergedNotificationRow["hostKind"]>,
  RowGlyph
> = {
  "agent.stopped": NEUTRAL_BELL,
  "agent.stalled": FAILED_CHAT,
  "approval.requested": NEUTRAL_BELL,
  "interview.requested": NEUTRAL_BELL,
  "feedback.drafted": NEUTRAL_BELL,
  "request.opened": NEUTRAL_BELL,
  "bot.service": NEUTRAL_BELL,
  "workspace.operation.failed": FAILED_CHAT,
  // Only reachable for an `info` row: the severity branches above already
  // claim every `done`/`failure`/`needs_action` host-operation row, and the
  // kind itself says nothing about how the operation ended.
  "host.operation.finished": NEUTRAL_BELL,
  // Retain the browser glyph for resolved/informational browser rows too.
  "browser.human.needed": {
    icon: NOTIFICATION_STATUS_TONES.browser.Icon,
    colorClassName: NOTIFICATION_STATUS_TONES.browser.className,
  },
  // The reader's own role is the subject, so the row carries the same shield as
  // the task-sharing role change it mirrors.
  "team.role.changed": { icon: Shield, colorClassName: INVITE_COLOR },
  "access.readonly.retired": { icon: Shield, colorClassName: NEUTRAL_COLOR },
  "collab.invited": { icon: UserPlus, colorClassName: INVITE_COLOR },
  "collab.role.changed": { icon: Shield, colorClassName: INVITE_COLOR },
  "collab.revoked": { icon: UserMinus, colorClassName: FAILURE_COLOR },
  "collab.thread.created": {
    icon: MessageSquarePlus,
    colorClassName: NEUTRAL_COLOR,
  },
  "collab.comment.added": {
    icon: MessageCircle,
    colorClassName: NEUTRAL_COLOR,
  },
  "collab.thread.resolved": {
    icon: CheckCircle2,
    colorClassName: SUCCESS_COLOR,
  },
  "collab.thread.deleted": {
    icon: MessageSquareX,
    colorClassName: FAILURE_COLOR,
  },
  // A team's review of the reader's agent message; the title names the
  // decision, so the glyph stays neutral for all three.
  "a2a.review.decided": { icon: Shield, colorClassName: NEUTRAL_COLOR },
  // Messages waiting for the reader's team review: a queue to work through.
  "a2a.review.pending": { icon: ShieldAlert, colorClassName: NEUTRAL_COLOR },
  // A team asking the reader to take a task waits for an answer, as an
  // invitation does; a move's end is news. The title says how it ended.
  "task.move.requested": { icon: Move, colorClassName: INVITE_COLOR },
  "task.move.ended": { icon: Move, colorClassName: NEUTRAL_COLOR },
  "setup.image.failed": FAILED_CHAT,
  // Waits for the reader to save it, as an invitation waits for an answer.
  "setup.proposal.sent": { icon: Package, colorClassName: INVITE_COLOR },
  "bot.told": NEUTRAL_BELL,
  "connector.approved": { icon: CheckCircle2, colorClassName: SUCCESS_COLOR },
  // Drawn only for a service this build has no mark for.
  "connector.request.ended": NEUTRAL_BELL,
  "team.computer.claimed": { icon: Monitor, colorClassName: NEUTRAL_COLOR },
  // Never rendered: the merged rows drop the kind.
  "secret.grant.requested": NEUTRAL_BELL,
  "secret.export.minted": NEUTRAL_BELL,
  "secret.rotated": NEUTRAL_BELL,
  "secret.removed": NEUTRAL_BELL,
  "sandbox.notice": NEUTRAL_BELL,
  "notification.hooks.removed": NEUTRAL_BELL,
  "team.member.removed": NEUTRAL_BELL,
  "team.member.joined": NEUTRAL_BELL,
  "team.policy.unapplied": NEUTRAL_BELL,
  "team.policy.authority_expired": NEUTRAL_BELL,
  "team.installing_admin.gone": NEUTRAL_BELL,
  "team.plan.unlinked": NEUTRAL_BELL,
  "team.pods.full": NEUTRAL_BELL,
  "team.host.returned": NEUTRAL_BELL,
  "environment.move.stalled": NEUTRAL_BELL,
  "environment.apply.failed": NEUTRAL_BELL,
};

/** The glyph a host row falls back to once severity and subject have both
 * declined to pick one. */
function hostKindGlyph(hostKind: MergedNotificationRow["hostKind"]): RowGlyph {
  if (hostKind === null) return NEUTRAL_BELL;
  return HOST_KIND_GLYPHS[hostKind];
}

/**
 * A failed workspace operation keeps its folder glyph while severity
 * continues to own color. Without this layer, the shared failure tone turns
 * it into a chat bubble before the host-kind fallback can run.
 */
function hostNotificationSemanticIcon(
  row: MergedNotificationRow,
): LucideIcon | null {
  if (row.hostKind === "workspace.operation.failed") return FolderX;
  return null;
}

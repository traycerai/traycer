import type { ReactNode } from "react";
import { useColumnOverlayPlacement } from "@/components/layout/column-edge-context";
import { useMobileHeaderActive } from "@/components/layout/header/use-mobile-header-active";
import { useTaskListTopButtonClass } from "@/components/layout/tabs/side-strip/task-list-in-drawer";
import { Bell } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { NotificationsPopover } from "@/components/notifications/notifications-popover";
import { RollingNumber } from "@/components/ui/rolling-number";
import { cn } from "@/lib/utils";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { useNotificationCenter } from "@/hooks/notifications/use-notification-center";
import type { NotificationBellState } from "@/stores/notifications/merged-notifications";
import { useNotificationsNeedsYouCount } from "@/stores/notifications/needs-you-task-count-store";
import { formatChordForDisplay } from "@/lib/keybindings/chord";
import { bellAccessibleLabel, bellMarkOf } from "@/lib/notifications/bell-mark";
import { formatUnreadCount } from "@/lib/notifications/unread-count";

/**
 * The badge's arrival and departure, at the `LeaderDigitBadge` values so every
 * small appearing pill in the app shares one timing. `0.9` rather than `0`: a
 * badge that grows from nothing reads as a pop, and the origin is the corner
 * that overlaps the bell (`origin-bottom-left` against a `-top-1 -right-1`
 * placement), so it grows out of the glyph rather than out of the page.
 */
const BADGE_HIDDEN = { opacity: 0, scale: 0.9 } as const;
const BADGE_PRESENT = { opacity: 1, scale: 1 } as const;
const BADGE_TRANSITION = { duration: 0.14, ease: "easeOut" } as const;
/**
 * Where a count sits: the bell's upper right, clear of its body. One too wide
 * for the room before History grows back over the bell.
 */
const COUNT_SLOT =
  "pointer-events-none absolute -top-1.5 -right-0.5 left-3 flex justify-end";

/** Where the center opens from a bell that is in no side column. */
const HEADER_CENTER_PLACEMENT = {
  side: undefined,
  align: "end",
  sideOffset: undefined,
} as const;

/**
 * Top-level notifications trigger in the app header. Shows tasks and actionable
 * notices as an amber badge, or the
 * red count of other unread attention rows, and opens
 * the `NotificationsPopover` on click. Native toast/chime
 * emission is owned by `NotificationEmissionController` so all sources share
 * the same hold/coalescing/focus policy.
 *
 * The center's Popover wiring is `useNotificationCenter`'s, shared with the
 * strip's Notifications drawer; this owns the bell trigger and its badge, so
 * `NotificationsPopover` stays purely presentational.
 *
 * In the side strip it sits in the top controls, so its center opens toward
 * the content from its top edge.
 */
export function NotificationsBell() {
  const placement = useColumnOverlayPlacement("top");
  // Beside a column, the center starts past the badge.
  const centerPlacement =
    placement === null
      ? HEADER_CENTER_PLACEMENT
      : { ...placement, sideOffset: 12 };
  const sizeClass = useTaskListTopButtonClass();
  const phoneShell = useMobileHeaderActive();
  const {
    open,
    setOpen,
    bellState,
    chord,
    triggerRef,
    onTriggerPointerDown,
    onTriggerKeyDown,
    contentHandlers,
    popoverProps,
  } = useNotificationCenter();

  // The badge appears and disappears in a single frame under reduced motion,
  // with the app's "Panel animations" switch off, or in a pane that is mounted
  // but not painting. `initial={false}` is motion's own "start where you are";
  // an absent `exit` resolves the moment `AnimatePresence` asks for it.
  const motionEnabled = useMotionEnabled();
  const badgeInitial = motionEnabled ? BADGE_HIDDEN : false;
  const badgeExit = motionEnabled ? BADGE_HIDDEN : undefined;

  // Amber is the sidebar's Needs you task count, so that number means one
  // thing wherever it is drawn. Without it, the red count is what the bell's
  // state counts as needing attention (`useBellState`).
  const needsYouCount = useNotificationsNeedsYouCount();
  const mark = bellMarkOf(bellState, needsYouCount);
  const ariaLabel = bellAccessibleLabel(bellState, needsYouCount);
  const bellTooltip = (state: NotificationBellState): string => {
    // The path forward the hollow `unknown` dot needs. Without it this is the
    // bare gray dot with no explanation that got `unknown` suppressed into
    // `clear` in the first place - see `useNotificationBellState`.
    //
    // Names the CONSEQUENCE, not a cause: `unknown` is reached by an
    // unreachable stream AND by a reachable one whose summary is not exact
    // yet, so naming the transport was a diagnosis this state cannot support.
    if (state.kind === "unknown") {
      return "Notifications status unavailable, so this may be out of date";
    }
    return chord === null
      ? "Notifications"
      : `Notifications (${formatChordForDisplay(chord)})`;
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <TooltipWrapper
        label={open ? null : bellTooltip(bellState)}
        side={placement?.side ?? "top"}
        sideOffset={6}
        align={placement?.align}
      >
        <PopoverTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost"
            size="icon-sm"
            // Non-editable chrome, dimmed while a layout session is live (4.2).
            data-layout-passive
            data-testid="notifications-bell"
            aria-label={ariaLabel}
            onPointerDown={onTriggerPointerDown}
            onKeyDown={onTriggerKeyDown}
            // The open surface is `ghost`'s own `aria-expanded:` styling, which
            // the PopoverTrigger sets for us.
            className={cn("relative", sizeClass)}
          >
            {/* The marks sit on the small button's corner whatever size the
                button takes, so a touch-sized one keeps them by the glyph. */}
            <span className="relative flex size-6.5 shrink-0 items-center justify-center">
              <Bell
                className="size-4 text-muted-foreground group-hover/button:text-foreground"
                aria-hidden
              />
              {/* A slot each, so a count leaving never moves the one arriving. */}
              <AnimatePresence initial={false}>
                {mark === "needsYou" ? (
                  <span key="needs-you-badge" className={COUNT_SLOT}>
                    <m.span
                      data-testid="notifications-needs-you-badge"
                      aria-hidden
                      initial={badgeInitial}
                      animate={BADGE_PRESENT}
                      exit={badgeExit}
                      transition={BADGE_TRANSITION}
                      className="mr-auto flex h-3.5 shrink-0 min-w-3.5 origin-bottom-left items-center justify-center rounded-full bg-warning px-0.5 text-micro font-semibold leading-none text-black tabular-nums shadow-sm ring-2 ring-background"
                    >
                      <BellCount
                        count={needsYouCount}
                        testId="notifications-needs-you-count"
                      />
                    </m.span>
                  </span>
                ) : null}
                {mark === "attention" && bellState.kind === "attention" ? (
                  <span key="attention-badge" className={COUNT_SLOT}>
                    <m.span
                      data-testid="notifications-attention-badge"
                      aria-hidden
                      initial={badgeInitial}
                      animate={BADGE_PRESENT}
                      exit={badgeExit}
                      transition={BADGE_TRANSITION}
                      className="mr-auto flex h-3.5 shrink-0 min-w-3.5 origin-bottom-left items-center justify-center rounded-full bg-destructive px-0.5 text-micro font-semibold leading-none text-destructive-foreground tabular-nums shadow-sm ring-2 ring-background"
                    >
                      <BellCount
                        count={bellState.count}
                        testId="notifications-attention-count"
                      />
                    </m.span>
                  </span>
                ) : null}
              </AnimatePresence>
              {mark === "quietDot" && (
                <span
                  data-testid="notifications-quiet-dot"
                  aria-hidden
                  className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-primary ring-2 ring-background"
                />
              )}
              {/*
              `s5-parity-gaps` gap 3. `unknown` used to fall through to the
              bare bell, which is a positive claim that nothing is waiting -
              made by a UI that does not know. On the modern free tier the
              cloud summary is unavailable, so that false-clear is the STEADY
              STATE rather than a connecting blip.

              Deliberately a HOLLOW dot, not a filled one: filled is
              `quietDot`'s vocabulary and means "there is unread activity",
              which would be the opposite lie. An outline says "there may be
              something here and we cannot see it", and the trigger tooltip
              above carries the reason so the state is not a bare gray
              dot with no path forward - the objection that kept it hidden.
            */}
              {mark === "unknown" && (
                <span
                  data-testid="notifications-unknown-indicator"
                  aria-hidden
                  className="absolute -right-0.5 -top-0.5 size-2 rounded-full border border-muted-foreground/70 bg-background ring-2 ring-background"
                />
              )}
            </span>
          </Button>
        </PopoverTrigger>
      </TooltipWrapper>
      <PopoverContent
        layout="bare"
        {...centerPlacement}
        // The center's controls take the phone shell's touch floor, as the
        // sheet it stands in for does.
        data-mobile-shell-touch-scope={phoneShell ? "" : undefined}
        className="w-auto overflow-hidden"
        {...contentHandlers}
      >
        <NotificationsPopover variant="center" {...popoverProps} />
      </PopoverContent>
    </Popover>
  );
}

/**
 * A badge's count: rolling while it is a number, `99+` above 99 as every
 * unread badge prints it, so the badge never grows past three characters
 * into the control before the bell.
 */
function BellCount(props: {
  readonly count: number;
  readonly testId: string;
}): ReactNode {
  const text = formatUnreadCount(props.count);
  if (text !== String(props.count)) {
    return <span data-testid={props.testId}>{text}</span>;
  }
  return (
    <RollingNumber
      value={props.count}
      className={undefined}
      testId={props.testId}
    />
  );
}

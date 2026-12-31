import { Fragment, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { HarnessIcon } from "@/components/home/pickers/harness-icon";
import { AccentDot } from "@/components/providers/accent-dot";
import { StatusBarMiniBar } from "@/components/layout/status-bar/status-bar-mini-bar";
import {
  statusBarSegmentSeverity,
  statusBarSegmentTooltip,
  statusBarTransientLabel,
  type StatusBarUsageDisplay,
} from "@/components/layout/status-bar/status-bar-usage-display";
import type {
  StatusBarProviderSegmentModel,
  StatusBarRateLimitWindow,
} from "@/hooks/rate-limits/use-status-bar-rate-limit-segments";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  providerDisplayName,
  providerIdToGuiHarnessId,
} from "@/lib/provider-ordering";
import {
  rateLimitWindowSeverityTextClassName,
  RUNNING_LOW_TEXT_CLASS_NAME,
} from "@/lib/rate-limits/window-severity";
import {
  windowLabelText,
  windowPercentText,
  windowPercentValueText,
} from "@/lib/rate-limits/status-bar-window-text";
// The same glyph the strip's resource segment prints for a reading it does not
// have, so one bar never shows two different dashes for one idea.
import { UNAVAILABLE_DASH } from "@/lib/resources/memory-metric";
import { formatResetCountdown, useSampledNow } from "@/lib/relative-time";
import { useMotionEnabled } from "@/lib/animation/use-motion-enabled";
import { cn } from "@/lib/utils";

/**
 * Match the leader and dock pills at 140ms. Keep the scale change subtle for
 * peripheral readings. An exit animation could show two readings as the strip
 * scrolls.
 */
const READING_ARRIVAL = { opacity: 0, scale: 0.97 } as const;
const READING_PRESENT = { opacity: 1, scale: 1 } as const;
const READING_TRANSITION = { duration: 0.14, ease: "easeOut" } as const;

/**
 * A 140ms colour fade flickers. 200ms stays within the UI response budget.
 */
const SEVERITY_TRANSITION_CLASS_NAME =
  "transition-colors duration-200 ease-out";

export interface StatusBarProviderSegmentProps {
  readonly segment: StatusBarProviderSegmentModel;
  readonly display: StatusBarUsageDisplay;
}

/**
 * Severity and preferences determine the form at every width. The strip scrolls
 * after phone labels reach their minimum. Account dots and expanded labels
 * distinguish multiple profiles.
 *
 * Let the enclosing PopoverTrigger handle clicks via data-provider-id and
 * data-profile-id so the panel opens on the clicked account. A nested button
 * would be invalid and add a second opener. A click can also retry a read.
 *
 * An empty track reserves space before the first reading without implying
 * loading. For degraded readings, keep the last good numbers and explain the
 * warning in the tooltip. Dim only the icon. Ancestor opacity would drop
 * severity text below the 4.5:1 contrast target, even with amber 700.
 */
export function StatusBarProviderSegment(
  props: StatusBarProviderSegmentProps,
): ReactNode {
  const { segment, display } = props;
  const now = useSampledNow();
  const hasNumbers = segment.state === "live" || segment.state === "degraded";
  const icon = (
    <HarnessIcon
      harnessId={providerIdToGuiHarnessId(segment.providerId)}
      className={cn("size-3", segment.state === "degraded" && "opacity-60")}
    />
  );
  const identity = (
    <span className="inline-flex items-center gap-1">
      {icon}
      {segment.account === null ? null : (
        <span
          data-testid="status-bar-provider-account-dot"
          className="inline-flex shrink-0"
        >
          <AccentDot
            profileId={segment.account.profileId}
            accentColor={segment.account.accentColor}
            label={segment.account.label}
            variant="inline"
            size="compact"
            className={undefined}
          />
        </span>
      )}
      {segment.state === "degraded" ? (
        <TriangleAlert
          // The same amber a `running_low` percentage prints, since one can
          // sit beside the other on this row.
          className={cn("size-3 shrink-0", RUNNING_LOW_TEXT_CLASS_NAME)}
          aria-hidden
          data-testid="status-bar-provider-degraded"
        />
      ) : null}
    </span>
  );
  return (
    <span
      // `min-w-min` on a phone, where the strip's row can shrink: the
      // segment gives no further than its readings' floor, so a squeezed
      // strip scrolls instead of drawing one segment over the next.
      className="inline-flex min-w-0 items-center gap-1 max-md:min-w-min"
      data-testid={`status-bar-provider-segment-${segment.providerId}`}
      data-provider-id={segment.providerId}
      data-profile-id={segment.profileId ?? ""}
      data-state={segment.state}
    >
      {/* Keep the tooltip mounted across states so a first reading animates
          in place and bar-only profiles still expose their numbers. The
          trigger lists the providers in its aria-label, which overrides
          hidden names inside it. */}
      <TooltipWrapper
        label={
          hasNumbers
            ? segmentNumbersTooltip(segment, display, now)
            : statusBarSegmentTooltip(segment)
        }
        side="top"
        sideOffset={6}
        align={undefined}
      >
        <span
          data-testid="status-bar-provider-tooltip-target"
          className="inline-flex items-center gap-1"
        >
          {identity}
          <SegmentBody segment={segment} display={display} now={now} />
        </span>
      </TooltipWrapper>
    </span>
  );
}

/**
 * Show a dash when usage is unavailable, including transient failures with
 * no way to retry. For a transient state without a reading, show words and
 * use retryOffered for both the underline and the tooltip.
 */
function NoReading(props: {
  readonly segment: StatusBarProviderSegmentModel;
}): ReactNode {
  const { segment } = props;
  if (segment.state === "transient") {
    return (
      <span
        data-testid="status-bar-provider-transient"
        // Warning rather than destructive: no reading arrived, and one still
        // may.
        className={cn(
          "whitespace-nowrap text-ui-xs text-warning-foreground",
          segment.retryOffered &&
            "underline decoration-dotted underline-offset-2",
        )}
      >
        {statusBarTransientLabel(segment)}
      </span>
    );
  }
  return (
    <span aria-hidden="true" data-testid="status-bar-provider-unavailable">
      {UNAVAILABLE_DASH}
    </span>
  );
}

/**
 * Expand the whole segment for Everything or any unhealthy shown window.
 * Keep each window’s own tier so a healthy neighbour still shows a percentage
 * beside Limit.
 */
function SegmentBody(props: {
  readonly segment: StatusBarProviderSegmentModel;
  readonly display: StatusBarUsageDisplay;
  readonly now: number;
}): ReactNode {
  const { segment, display, now } = props;
  const motionEnabled = useMotionEnabled();
  const isCold = segment.state === "cold";
  // Both nonnumeric states can replace the empty track on first response.
  const hasNoNumber =
    segment.state === "transient" || segment.state === "unavailable";
  const expanded =
    display.readingStyle === "full" ||
    statusBarSegmentSeverity(segment) !== "healthy";
  // Put the label first so adjacent figures read clearly. On phones a grid sets
  // a 5ch minimum before scrolling. A plain truncating span would still
  // contribute its full width to ancestor minima.
  const name = expanded ? (
    <span
      data-testid={
        segment.account === null
          ? "status-bar-provider-name"
          : "status-bar-provider-account"
      }
      className="whitespace-nowrap text-foreground max-md:inline-grid max-md:grid-cols-[minmax(5ch,max-content)]"
    >
      <span className="min-w-0 truncate">
        {segment.account === null
          ? providerDisplayName(segment.providerId)
          : segment.account.label}
      </span>
    </span>
  ) : null;
  return (
    <>
      {name}
      {/* Swap the track and reading in one commit to avoid gaps or overlap.
          initial={false} skips readings present at mount while allowing
          the first answer after a cold start to animate. */}
      {isCold ? (
        <span
          data-testid="status-bar-provider-cold-track"
          aria-hidden="true"
          className="h-1 w-4 shrink-0 rounded-xs bg-usage-track"
        />
      ) : null}
      <AnimatePresence initial={false}>
        {isCold ? null : (
          <m.span
            key="reading"
            data-testid="status-bar-provider-reading"
            // Keep min-width: auto so the strip scrolls before readings shrink.
            className="inline-flex items-center gap-1"
            initial={motionEnabled ? READING_ARRIVAL : false}
            animate={READING_PRESENT}
            transition={READING_TRANSITION}
          >
            {hasNoNumber ? (
              <NoReading segment={segment} />
            ) : (
              segment.shown.map((window, index) => (
                <Fragment key={window.windowKey}>
                  {index === 0 ? null : (
                    <span aria-hidden className="text-muted-foreground/60">
                      ·
                    </span>
                  )}
                  {expanded ? (
                    <StatusBarExpandedWindow
                      window={window}
                      display={display}
                      now={now}
                      // The provider's live windows, not the ones the selection
                      // draws: a provider drawing its tightest alone still has
                      // to say which of several that one is.
                      liveWindowCount={segment.windows.length}
                      motionEnabled={motionEnabled}
                    />
                  ) : (
                    <StatusBarCalmWindow
                      window={window}
                      display={display}
                      now={now}
                      motionEnabled={motionEnabled}
                    />
                  )}
                </Fragment>
              ))
            )}
          </m.span>
        )}
      </AnimatePresence>
    </>
  );
}

/**
 * Keep the Reset time switch consistent across calm and expanded windows.
 */
function windowResetCountdown(
  window: StatusBarRateLimitWindow,
  display: StatusBarUsageDisplay,
  now: number,
): string | null {
  return display.showTimer && window.resetsAt !== null
    ? formatResetCountdown(window.resetsAt, now)
    : null;
}

/**
 * Healthy windows use a 16px bar when enabled and never show Limit.
 */
function StatusBarCalmWindow(props: {
  readonly window: StatusBarRateLimitWindow;
  readonly display: StatusBarUsageDisplay;
  readonly now: number;
  readonly motionEnabled: boolean;
}): ReactNode {
  const { window, display } = props;
  const countdown = windowResetCountdown(window, display, props.now);
  return (
    <>
      {display.readingStyle === "percent" ? null : (
        <StatusBarMiniBar
          windowKey={window.windowKey}
          size="calm"
          usedPercent={window.usedPercent}
          severity={window.severity}
        />
      )}
      {display.readingStyle === "bar" ? null : (
        <StatusBarWindowPercent
          window={window}
          display={display}
          motionEnabled={props.motionEnabled}
        />
      )}
      {countdown === null ? null : (
        <span
          data-testid={`status-bar-window-reset-${window.windowKey}`}
          className="whitespace-nowrap"
        >
          {countdown}
        </span>
      )}
    </>
  );
}

/**
 * Fade the severity tint when crossing a threshold without rolling the digits.
 */
function StatusBarWindowPercent(props: {
  readonly window: StatusBarRateLimitWindow;
  readonly display: StatusBarUsageDisplay;
  readonly motionEnabled: boolean;
}): ReactNode {
  const { window } = props;
  const severityClassName = props.motionEnabled
    ? cn(
        rateLimitWindowSeverityTextClassName(window.severity),
        SEVERITY_TRANSITION_CLASS_NAME,
      )
    : rateLimitWindowSeverityTextClassName(window.severity);
  return (
    <span
      data-testid={`status-bar-window-percent-${window.windowKey}`}
      className={cn("font-medium", severityClassName)}
    >
      {window.severity === "limited"
        ? "Limit"
        : windowPercentValueText(window.usedPercent, props.display.percentMode)}
    </span>
  );
}

/**
 * Expanded bars are 32px. Percent mode still omits the bar. Everything adds the
 * mode to numeric percentages. With Reset time off, windowLabelText falls back
 * to the window name.
 */
function StatusBarExpandedWindow(props: {
  readonly window: StatusBarRateLimitWindow;
  readonly display: StatusBarUsageDisplay;
  readonly now: number;
  readonly liveWindowCount: number;
  // Resolved once per segment, not once per window.
  readonly motionEnabled: boolean;
}): ReactNode {
  const { window, display } = props;
  const limited = window.severity === "limited";
  const countdown = windowResetCountdown(window, display, props.now);
  const label = windowLabelText({
    label: window.label,
    labelIsDuration: window.labelIsDuration,
    countdown:
      countdown !== null && limited ? `resets ${countdown}` : countdown,
    visibleWindowCount: props.liveWindowCount,
  });
  return (
    <span
      className="inline-flex items-center gap-1 whitespace-nowrap"
      data-testid={`status-bar-window-${window.windowKey}`}
    >
      {display.readingStyle === "percent" ? null : (
        <StatusBarMiniBar
          windowKey={window.windowKey}
          size="expanded"
          usedPercent={window.usedPercent}
          severity={window.severity}
        />
      )}
      <StatusBarWindowPercent
        window={window}
        display={display}
        motionEnabled={props.motionEnabled}
      />
      {display.readingStyle === "full" && !limited ? (
        <span>{display.percentMode}</span>
      ) : null}
      <span>{label}</span>
    </span>
  );
}

function segmentNumbersTooltip(
  segment: StatusBarProviderSegmentModel,
  display: StatusBarUsageDisplay,
  now: number,
): string {
  const name =
    segment.account === null
      ? providerDisplayName(segment.providerId)
      : segment.account.label;
  const clauses = segment.shown.map((window) =>
    [
      segment.windows.length > 1 ? window.label : null,
      windowPercentText(window.usedPercent, display.percentMode),
      window.resetsAt === null
        ? null
        : `resets in ${formatResetCountdown(window.resetsAt, now)}`,
    ]
      .filter((part) => part !== null)
      .join(" · "),
  );
  // A degraded reading still has to say why it is stale, ahead of the numbers.
  const lead =
    segment.state === "degraded" ? statusBarSegmentTooltip(segment) : name;
  return `${lead} · ${clauses.join("; ")}`;
}

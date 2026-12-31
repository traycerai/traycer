import { type CSSProperties, type ReactNode } from "react";
import { UnknownActivityGlyph } from "@/components/notifications/unknown-activity-glyph";
import type { AgentActivityCoverage } from "@/lib/agent-activity";
import {
  attentionTone,
  DONE_TONE,
  terminalFailureTone,
  TONE_DOT_LABEL,
  type AgentNotificationSurface,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";
import type { NotificationIndicatorState } from "@/stores/notifications/notification-indicator-state";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useStatusGlyphTooltipOpen } from "@/components/notifications/status-glyph-focus";
import {
  StatusGlyph,
  type StatusGlyphStatus,
} from "@/components/notifications/status-glyph";
import { StatusDot } from "@/components/notifications/status-dot";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const BACKGROUND_ACTIVITY_TITLE = "Background activity — agent idle";

/**
 * The agent may still be busy. Describe the gap in this device's view.
 */
export const UNKNOWN_ACTIVITY_TITLE =
  "Agent status unknown. This device isn't receiving activity for its computer.";

/**
 * Visible work can be incomplete or missing when hosts fail to answer.
 * Current tasks offers a retry.
 */
export const PARTIAL_ACTIVITY_NOTICE = "Couldn't check running tasks.";

/**
 * Callers prioritize an active or activating turn over background work.
 * Monitoring, background commands and scheduled wakes get a quieter glyph
 * because they can continue while the agent is idle.
 */
export type IndicatorRunningKind = "turn" | "background" | false;

interface NotificationIndicatorIconProps {
  readonly state: NotificationIndicatorState;
  readonly running: IndicatorRunningKind;
  /**
   * Require coverage separately from running state. Use indeterminate
   * when the host is unknown. Only the idle glyph can give way to unknown
   * activity because missing evidence must never displace a reported fact.
   */
  readonly activityCoverage: AgentActivityCoverage;
  readonly subjectId: string;
  readonly testIdPrefix: string;
  readonly className: string | undefined;
  readonly style: CSSProperties | undefined;
  readonly runningTitle: string;
  readonly defaultIcon: ReactNode;
  /** Agent surface whose identity owns the failure glyph. "Terminal" in the
   * indicator state means a latest outcome, not necessarily a TUI agent. */
  readonly agentSurface: AgentNotificationSurface;
  /**
   * Use a glyph in the icon slot or a named dot after the title. History
   * uses words for attention, moving dots for a turn and quiet dots otherwise.
   */
  readonly presentation: "glyph" | "dot" | "words";
}

/**
 * Show non-terminal failures and prompts before activity, then unread
 * completion and finally terminal failure. The feed retains older failures.
 */
export function NotificationIndicatorIcon(
  props: NotificationIndicatorIconProps,
): ReactNode {
  const tone = attentionTone(props.state);
  if (tone !== null) {
    return <IndicatorToneStatus tone={tone} indicatorProps={props} />;
  }
  if (props.running === "turn") {
    return (
      <GlyphStatus
        status="running"
        tooltip={props.runningTitle}
        testId={`${props.testIdPrefix}-activity-${props.subjectId}`}
        indicatorProps={props}
      />
    );
  }
  if (props.running === "background") {
    return (
      <GlyphStatus
        status="background"
        tooltip={BACKGROUND_ACTIVITY_TITLE}
        testId={`${props.testIdPrefix}-background-activity-${props.subjectId}`}
        indicatorProps={props}
      />
    );
  }
  if (props.state.unreadDone) {
    return <IndicatorToneStatus tone={DONE_TONE} indicatorProps={props} />;
  }
  const terminalTone = terminalFailureTone(props.state, props.agentSurface);
  if (terminalTone !== null) {
    return <IndicatorToneStatus tone={terminalTone} indicatorProps={props} />;
  }
  // An unserved host cannot establish idleness. Show unknown in the
  // glyph slot only after checking reported states. Other presentations
  // and indeterminate coverage keep the default here.
  if (props.activityCoverage === "unserved" && props.presentation === "glyph") {
    return (
      <IndicatorSpan indicatorProps={props} tooltip={UNKNOWN_ACTIVITY_TITLE}>
        <UnknownActivityGlyph
          testId={`${props.testIdPrefix}-unknown-activity-${props.subjectId}`}
        />
      </IndicatorSpan>
    );
  }
  return props.defaultIcon;
}

function IndicatorToneStatus(props: {
  readonly tone: IndicatorTone;
  readonly indicatorProps: NotificationIndicatorIconProps;
}): ReactNode {
  return (
    <GlyphStatus
      status={props.tone}
      tooltip={indicatorToneLabel(
        props.tone,
        props.indicatorProps.presentation,
      )}
      testId={`${props.indicatorProps.testIdPrefix}-${props.tone.testId}-${props.indicatorProps.subjectId}`}
      indicatorProps={props.indicatorProps}
    />
  );
}

/** A dot has only its name to say the state; a glyph and a word say more. */
function indicatorToneLabel(
  tone: IndicatorTone,
  presentation: NotificationIndicatorIconProps["presentation"],
): string {
  const dot =
    presentation === "dot" ||
    (presentation === "words" && tone.testId === "done");
  return dot ? TONE_DOT_LABEL[tone.testId] : tone.title;
}

function GlyphStatus(props: {
  readonly status: StatusGlyphStatus;
  readonly tooltip: string;
  readonly testId: string;
  readonly indicatorProps: NotificationIndicatorIconProps;
}): ReactNode {
  return (
    <IndicatorSpan
      indicatorProps={props.indicatorProps}
      tooltip={props.tooltip}
    >
      <IndicatorMark
        presentation={props.indicatorProps.presentation}
        status={props.status}
        testId={props.testId}
      />
    </IndicatorSpan>
  );
}

function IndicatorMark(props: {
  readonly presentation: NotificationIndicatorIconProps["presentation"];
  readonly status: StatusGlyphStatus;
  readonly testId: string;
}): ReactNode {
  const { status, testId } = props;
  if (props.presentation === "glyph") {
    return (
      <StatusGlyph
        status={status}
        className="size-3.5"
        testId={testId}
        label={null}
      />
    );
  }
  if (props.presentation === "words") {
    if (status === "running") {
      return (
        <AgentSpinningDots
          variant="typing"
          tone="muted"
          className={undefined}
          testId={testId}
        />
      );
    }
    if (typeof status !== "string" && status.testId !== "done") {
      return (
        <Badge
          variant={status.testId === "failure" ? "destructive" : "warning"}
          size="xs"
          data-testid={testId}
        >
          {TONE_DOT_LABEL[status.testId]}
        </Badge>
      );
    }
  }
  return <StatusDot status={status} testId={testId} />;
}

/**
 * Share the tooltip and accessible status name. Calling the prop tooltip
 * avoids confusing it with the native title attribute.
 */
function IndicatorSpan(props: {
  readonly indicatorProps: NotificationIndicatorIconProps;
  readonly tooltip: string;
  readonly children: ReactNode;
}): ReactNode {
  // Held open while the containing history row's target has keyboard focus
  // (`StatusGlyphFocusContext`); plain hover everywhere else.
  const tooltipOpen = useStatusGlyphTooltipOpen();
  return (
    <TooltipWrapper
      label={props.tooltip}
      side="top"
      sideOffset={undefined}
      align={undefined}
      open={tooltipOpen.open}
      onOpenChange={tooltipOpen.onOpenChange}
    >
      <span
        role="status"
        aria-label={props.tooltip}
        className={cn(
          "inline-flex shrink-0 items-center justify-center",
          props.indicatorProps.presentation === "words" ? "h-4" : "size-3.5",
          props.indicatorProps.className,
        )}
        style={props.indicatorProps.style}
      >
        {props.children}
      </span>
    </TooltipWrapper>
  );
}

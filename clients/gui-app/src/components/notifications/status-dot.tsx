import type { ReactNode } from "react";
import { PIP_FILL } from "@/components/layout/tabs/side-strip/side-strip-tokens";
import type { NotificationStatusKind } from "@/components/notifications/notification-indicator-tones";
import type { StatusGlyphStatus } from "@/components/notifications/status-glyph";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

/**
 * A status dot's size: 8px, the app's largest status dot (the bell's and the
 * strip inbox's unread dots).
 */
const STATUS_DOT_SIZE_CLASS = "size-2 shrink-0 rounded-full";

/** The fill of each tone's dot: the sidebar meter's pips, and the unread tone. */
const TONE_DOT_FILL: Readonly<Record<NotificationStatusKind, string>> = {
  failure: PIP_FILL.failed,
  interview: PIP_FILL.waiting,
  "interview-resolved": PIP_FILL.waiting,
  browser: PIP_FILL.waiting,
  approval: PIP_FILL.waiting,
  "approval-resolved": PIP_FILL.waiting,
  done: "bg-primary",
};

function dotFill(status: StatusGlyphStatus): string {
  if (status === "running") return PIP_FILL.turn;
  if (status === "background") return PIP_FILL.background;
  return TONE_DOT_FILL[status.testId];
}

/**
 * A {@link StatusDot} named for a screen reader and its tooltip, where no
 * element around it says the state.
 */
export function LabelledStatusDot(props: {
  readonly status: StatusGlyphStatus;
  readonly label: string;
  readonly testId: string;
}): ReactNode {
  return (
    <TooltipWrapper
      label={props.label}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        role="status"
        aria-label={props.label}
        className="inline-flex size-3.5 shrink-0 items-center justify-center"
      >
        <StatusDot status={props.status} testId={props.testId} />
      </span>
    </TooltipWrapper>
  );
}

/**
 * A status drawn as a dot after a title, in the sidebar's colours: red for a
 * failure, amber for what waits on the person, the unread tone for an unread
 * reply, grey for a running turn and a grey ring for background work. Seen
 * only; the element around it names it.
 */
export function StatusDot(props: {
  readonly status: StatusGlyphStatus;
  readonly testId: string | undefined;
}): ReactNode {
  return (
    <span
      aria-hidden
      data-testid={props.testId}
      data-status-dot={
        typeof props.status === "string" ? props.status : props.status.testId
      }
      className={cn(STATUS_DOT_SIZE_CLASS, dotFill(props.status))}
    />
  );
}

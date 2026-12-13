import type { ReactNode } from "react";
import {
  APPROVAL_TONE,
  DONE_TONE,
  FAILURE_TONE,
  FORK_TONE,
  INTERVIEW_TONE,
  type IndicatorTone,
} from "@/components/notifications/notification-indicator-tones";
import { StatusGlyph } from "@/components/notifications/status-glyph";
import { useCompactRelativeTime } from "@/lib/relative-time";
import type { ChatDescendantStatusKind } from "./use-chat-archive-hidden-ids";

/**
 * A chat row's trailing last-activity time, on the shared compact ladder
 * (`now` / `10m` / `4h` / `1d` / `1w` / short date). Isolated in its own leaf
 * so the shared 60s clock tick repaints this span rather than the whole row.
 */
export function ChatRowIdleTime(props: {
  readonly updatedAt: number;
}): ReactNode {
  const relative = useCompactRelativeTime(props.updatedAt);
  return (
    <span
      className="flex-none tabular-nums text-ui-xs text-muted-foreground"
      data-testid="chat-row-idle-time"
    >
      {relative}
    </span>
  );
}

// Glyph and color come from the shared notification tones so a nested status
// cannot drift from a row's own icon; "running" and "background" stay local
// because they are activity tiers, not notification states.
const CHAT_DESCENDANT_STATUS_TONES: Record<
  Exclude<ChatDescendantStatusKind, "running" | "background">,
  IndicatorTone
> = {
  failure: FAILURE_TONE,
  fork: FORK_TONE,
  interview: INTERVIEW_TONE,
  approval: APPROVAL_TONE,
  done: DONE_TONE,
  "terminal-failure": FAILURE_TONE,
};

/**
 * A status kind's glyph, the shared `StatusGlyph`: each row of the side
 * strip's live agents list (D9).
 */
export function NestedChatStatusGlyph(props: {
  readonly kind: ChatDescendantStatusKind;
}): ReactNode {
  return (
    <StatusGlyph
      status={
        props.kind === "running" || props.kind === "background"
          ? props.kind
          : CHAT_DESCENDANT_STATUS_TONES[props.kind]
      }
      className="size-3.5"
      testId={undefined}
      label={null}
    />
  );
}

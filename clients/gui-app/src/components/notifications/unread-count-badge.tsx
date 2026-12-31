import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { formatUnreadCount } from "@/lib/notifications/unread-count";

/**
 * Counts are informational. Inline badges announce the count and noun.
 * A corner badge is hidden from assistive technology because the parent
 * control includes the count in its label.
 */
export function UnreadCountBadge(props: {
  readonly count: number;
  readonly size: "xs" | "sm";
  readonly testId: string;
  readonly corner: string | null;
  /** What the count counts, read after it where it announces itself. */
  readonly noun: string;
}): ReactNode {
  if (props.count <= 0) return null;
  if (props.corner !== null) {
    return (
      <Badge
        variant="default"
        size={props.size}
        aria-hidden
        data-testid={props.testId}
        className={props.corner}
      >
        <span className="tabular-nums">{formatUnreadCount(props.count)}</span>
      </Badge>
    );
  }
  return (
    <Badge variant="secondary" size={props.size} data-testid={props.testId}>
      <span className="tabular-nums">{formatUnreadCount(props.count)}</span>
      <span className="sr-only"> {props.noun}</span>
    </Badge>
  );
}

import type { ReactNode } from "react";
import { PanelLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useStatusColumn } from "@/lib/layout/status-column";
import { bellMarkOf } from "@/lib/notifications/bell-mark";
import {
  useBellState,
  useNotificationsNeedsYouCount,
} from "@/stores/notifications/needs-you-task-count-store";

/**
 * The phone header's one button, for the menu or the sidebar. Both hold the
 * bell, so a dot here says when it has something unread. The Duo's bell is on
 * its rail and shows its own. A status that cannot be read draws none.
 */
export function MobileMenuButton(props: {
  readonly label: string;
  readonly testId: string;
  readonly onClick: () => void;
}): ReactNode {
  const mark = bellMarkOf(useBellState(), useNotificationsNeedsYouCount());
  const column = useStatusColumn();
  const bellInside = column === null;
  const unread = bellInside && mark !== null && mark !== "unknown";
  return (
    <Button
      type="button"
      variant="muted"
      size="icon-touch"
      aria-label={unread ? `${props.label}, unread notifications` : props.label}
      data-testid={props.testId}
      onClick={props.onClick}
      // The strip over the open Duo is free above it, so it takes taps there.
      className={
        column === "open-upright"
          ? "relative before:absolute before:-left-2 before:right-0 before:-top-7 before:bottom-0"
          : undefined
      }
    >
      <span className="relative flex size-6.5 shrink-0 items-center justify-center">
        <PanelLeft className="size-4" aria-hidden />
        {unread ? (
          <span
            data-testid="mobile-menu-unread-dot"
            aria-hidden
            className="absolute right-0 top-0 size-2 rounded-full bg-primary ring-2 ring-background"
          />
        ) : null}
      </span>
    </Button>
  );
}

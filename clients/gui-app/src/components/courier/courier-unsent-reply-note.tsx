import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

/**
 * Stands over the foot of a bot's conversation that ends on the person's
 * message while the bot's answer is only in Detailed view, with the way there.
 */
export function CourierUnsentReplyNote(props: {
  readonly chatId: string;
  /** From the conversation's bottom edge: clears the message box over it. */
  readonly bottomOffsetPx: number;
}): ReactNode {
  return (
    <div
      className="pointer-events-none absolute inset-x-0 z-10 flex justify-center px-12"
      style={{ bottom: props.bottomOffsetPx }}
      data-testid="courier-unsent-reply-note"
    >
      <div className="pointer-events-auto flex min-w-0 items-center gap-2 rounded-full border border-border bg-popover py-1 ps-3 pe-1 text-ui-xs text-popover-foreground shadow-sm">
        <span className="min-w-0">1 reply is only in Detailed view</span>
        <Button
          type="button"
          size="xs"
          variant="ghost"
          onClick={() => setCourierDetailedView(props.chatId, true)}
        >
          Show reply
        </Button>
      </div>
    </div>
  );
}

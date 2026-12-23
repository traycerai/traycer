import { use, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CourierUnsentReplyContext } from "@/components/courier/courier-unsent-reply-context";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

/**
 * The last line of a bot's conversation that ends on the person's message
 * though the bot finished its turn: what it wrote was not sent to them, and
 * only Detailed view draws it.
 */
export function CourierUnsentReplyNote(): ReactNode {
  const chatId = use(CourierUnsentReplyContext);
  if (chatId === null) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-4 py-2 text-ui-xs text-muted-foreground"
      data-testid="courier-unsent-reply-note"
    >
      <span>The bot finished without sending you a message.</span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={(event) => {
          // The eye is the same switch and keeps the focus it is pressed with,
          // where this button goes away with the view it is in.
          const eye = event.currentTarget
            .closest('[data-testid="chat-tile"]')
            ?.querySelector<HTMLElement>(
              '[data-testid="courier-detailed-view-toggle"]',
            );
          if (eye === null || eye === undefined) {
            setCourierDetailedView(chatId, true);
            return;
          }
          eye.focus({ preventScroll: true });
          eye.click();
        }}
      >
        Switch to Detailed view
      </Button>
    </div>
  );
}

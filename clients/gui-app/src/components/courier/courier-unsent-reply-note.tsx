import { use, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { CourierUnsentReplyContext } from "@/components/courier/courier-unsent-reply-context";
import { setCourierDetailedView } from "@/stores/courier/courier-detailed-view-store";

/** Puts the keyboard on the chat itself, which is no stop of its own. */
function focusTile(tile: HTMLElement): void {
  tile.tabIndex = -1;
  tile.addEventListener("blur", () => tile.removeAttribute("tabindex"), {
    once: true,
  });
  tile.focus({ preventScroll: true });
}

/**
 * The last line of a bot's conversation that ends on the person's message
 * though the bot finished its turn: what it wrote was not sent to them, and
 * only Detailed view draws it.
 */
export function CourierUnsentReplyNote(): ReactNode {
  const unsent = use(CourierUnsentReplyContext);
  if (unsent === null) return null;
  return (
    <div
      className="flex flex-wrap items-center justify-center gap-x-2 gap-y-1 px-4 py-2 text-ui-xs text-muted-foreground"
      data-testid="courier-unsent-reply-note"
    >
      <span>This reply is only in Detailed view.</span>
      <Button
        type="button"
        size="xs"
        variant="outline"
        onClick={(event) => {
          // Each view keeps its own place, and this press names the reply.
          unsent.showItNext();
          // The eye is the same switch and keeps the focus it is pressed with,
          // where this button goes away with the view it is in.
          const tile = event.currentTarget.closest<HTMLElement>(
            '[data-testid="chat-tile"]',
          );
          const eye =
            tile?.querySelector<HTMLElement>(
              '[data-testid="courier-detailed-view-toggle"]',
            ) ?? null;
          eye?.focus({ preventScroll: true });
          // An eye with no room is not drawn, and takes no focus.
          if (tile !== null && document.activeElement !== eye) focusTile(tile);
          if (eye === null) setCourierDetailedView(unsent.chatId, true);
          else eye.click();
        }}
      >
        Show reply
      </Button>
    </div>
  );
}

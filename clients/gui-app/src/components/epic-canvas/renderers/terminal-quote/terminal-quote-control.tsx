import { SendToButton } from "@/components/task-bots/send-to-button";
import type { SendToRecipients } from "@/components/task-bots/use-send-to-recipients";
import { cn } from "@/lib/utils";

import {
  QUOTE_CONTROL_SLOT,
  type TerminalSelectionAnchor,
} from "./terminal-selection-anchor";

interface TerminalQuoteControlProps {
  readonly epicId: string;
  readonly anchor: TerminalSelectionAnchor;
  readonly recipients: SendToRecipients;
  readonly onSendToChat: (chatId: string) => void;
  readonly onSendToNewChat: () => void;
  readonly menuOpen: boolean;
  readonly onMenuOpenChange: (open: boolean) => void;
}

/**
 * The floating Send to button over a terminal selection. Only where it sits
 * is terminal-specific: it floats over the output, so it is outlined and
 * raised.
 */
export function TerminalQuoteControl(props: TerminalQuoteControlProps) {
  return (
    <div
      data-slot={QUOTE_CONTROL_SLOT}
      className={cn(
        "absolute z-20 rounded-md shadow-lg",
        props.anchor.placement === "above" && "-translate-y-full",
      )}
      // Both offsets and the width cap come from the anchor: it is the one
      // place that knows where the selection starts and how much pane is left
      // beside it (see `terminalSelectionAnchor`).
      style={{
        top: props.anchor.top,
        left: props.anchor.left,
        maxWidth: props.anchor.maxWidth,
      }}
    >
      <SendToButton
        epicId={props.epicId}
        recipients={props.recipients.recipients}
        sendTo={props.recipients.sendTo}
        verb="Send to"
        onSend={props.onSendToChat}
        onNewBot={props.onSendToNewChat}
        variant="outline"
        disabled={false}
        pending={false}
        menuOpen={props.menuOpen}
        onMenuOpenChange={props.onMenuOpenChange}
        onMenuClosed={null}
        menuContainer={null}
      />
    </div>
  );
}

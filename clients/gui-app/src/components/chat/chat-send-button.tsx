import { useState, type ComponentProps, type ReactNode } from "react";
import { toast } from "sonner";
import { OFF_WITH_REASON_CLASS_NAME } from "@/components/chat/chat-send-off-reason-context";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

/**
 * A button that sends for the chat, with `label` as its tooltip (`null`: none).
 * While `offReason` holds it is off and says why on hover and on focus. A press
 * says it as a toast, for a touch screen, which has neither.
 */
export function ChatSendButton(
  props: Omit<ComponentProps<typeof Button>, "onClick"> & {
    readonly label: string | null;
    readonly offReason: string | null;
    readonly onClick: () => void;
  },
): ReactNode {
  const { label, offReason, disabled, className, onClick, ...rest } = props;
  const [open, setOpen] = useState(false);
  const off = offReason !== null;
  const shown = open && (off || label !== null);
  return (
    // The tooltip stays mounted, shut, with nothing to say: taking it away
    // would mount another button and drop the focus as the install ends.
    <TooltipWrapper
      label={offReason ?? label ?? "Send"}
      side="top"
      sideOffset={undefined}
      align={undefined}
      open={shown}
      onOpenChange={setOpen}
    >
      <Button
        {...rest}
        disabled={disabled === true && !off}
        aria-disabled={off || undefined}
        className={cn(className, OFF_WITH_REASON_CLASS_NAME)}
        onClick={() => {
          if (off) toast(offReason);
          else onClick();
        }}
      />
    </TooltipWrapper>
  );
}

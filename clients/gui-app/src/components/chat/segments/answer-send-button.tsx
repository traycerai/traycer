import type { ReactNode } from "react";
import { ArrowUp } from "lucide-react";
import { BUTTON_CLASS_NAME } from "@/components/home/composer/composer-send-button";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { cn } from "@/lib/utils";

const LABEL = "Send answer";

/**
 * The message box's send arrow at the end of a typed answer's own field. Its
 * negative margins keep it within one line of text, so the field is as tall as
 * without it. On touch its hit area reaches 44px.
 */
export function AnswerSendButton(props: {
  readonly disabled: boolean;
  readonly sending: boolean;
  readonly onSend: () => void;
}): ReactNode {
  return (
    <TooltipWrapper
      label={LABEL}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span className="-my-0.5 -mr-1 inline-flex shrink-0 self-end pointer-coarse:-my-1">
        <Button
          type="button"
          size="icon"
          disabled={props.disabled}
          aria-label={LABEL}
          aria-busy={props.sending || undefined}
          className={cn(
            BUTTON_CLASS_NAME,
            "relative size-6 pointer-coarse:size-7 pointer-coarse:after:absolute pointer-coarse:after:-inset-2.75 pointer-coarse:after:content-['']",
          )}
          onClick={props.onSend}
        >
          {props.sending ? (
            <AgentSpinningDots
              className={undefined}
              testId={undefined}
              variant={undefined}
            />
          ) : (
            <ArrowUp className="size-3.5" />
          )}
        </Button>
      </span>
    </TooltipWrapper>
  );
}

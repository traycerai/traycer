import { MessageSquareQuote, Split } from "lucide-react";
import type { ChatForkMode } from "@/components/chat/chat-message";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { useTileChatTitleKind } from "@/lib/bots-in-tasks/chat-title-kind-context";
import { chatNoun } from "@/lib/display-title";

interface InterviewForkActionsProps {
  readonly onFork: (mode: ChatForkMode) => void;
  readonly disabled: boolean;
  readonly display: "icons" | "labels";
}

/**
 * Cross Question and A/B Fork, shared by pending questions and resolved Q&A
 * rows. Cross Question forks, or in a bot's or a thread's chat asks in a
 * thread of the bot.
 */
export function InterviewForkActions(props: InterviewForkActionsProps) {
  const iconOnly = props.display === "icons";
  const kind = useTileChatTitleKind();
  // A bot's or a thread's Cross Question asks in a thread of the bot, or
  // forks where `/side` would: said so it holds either way.
  const crossQuestionLabel =
    kind === "bot" || kind === "thread"
      ? "Ask about this question"
      : `Fork on this ${chatNoun(kind)}'s folder from this Q&A checkpoint`;
  return (
    <div className="flex shrink-0 items-center gap-1">
      <TooltipWrapper
        label={crossQuestionLabel}
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          size={iconOnly ? "icon-xs" : "sm"}
          variant="muted"
          aria-label="Cross Question"
          disabled={props.disabled}
          onClick={() => props.onFork("cross-question")}
        >
          <MessageSquareQuote className="size-3.5" aria-hidden />
          {iconOnly ? null : "Cross Question"}
        </Button>
      </TooltipWrapper>
      <TooltipWrapper
        label="Fork into new worktrees carrying your working tree from this Q&A checkpoint"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          size={iconOnly ? "icon-xs" : "sm"}
          variant="muted"
          aria-label="A/B Fork"
          disabled={props.disabled}
          onClick={() => props.onFork("ab-worktree")}
        >
          <Split className="size-3.5 rotate-90" aria-hidden />
          {iconOnly ? null : "A/B Fork"}
        </Button>
      </TooltipWrapper>
    </div>
  );
}

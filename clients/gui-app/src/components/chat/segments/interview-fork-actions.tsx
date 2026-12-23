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
 * Cross question and A/B fork, shared by pending questions and resolved Q&A
 * rows. Cross question forks, in a bot's or a thread's chat into a thread of
 * the bot.
 */
export function InterviewForkActions(props: InterviewForkActionsProps) {
  const iconOnly = props.display === "icons";
  const kind = useTileChatTitleKind();
  // A bot's or a thread's Cross question asks in a thread of the bot, or
  // forks where `/side` would: said so it holds either way.
  const crossQuestionLabel =
    kind === "bot" || kind === "thread"
      ? "Ask about this question"
      : `Ask about this question in a fork that uses this ${chatNoun(kind)}'s folder`;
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
          aria-label="Cross question"
          disabled={props.disabled}
          onClick={() => props.onFork("cross-question")}
        >
          <MessageSquareQuote className="size-3.5" aria-hidden />
          {iconOnly ? null : "Cross question"}
        </Button>
      </TooltipWrapper>
      <TooltipWrapper
        label="Try another answer in a fork, in new worktrees with your current changes"
        side="top"
        sideOffset={undefined}
        align={undefined}
      >
        <Button
          type="button"
          size={iconOnly ? "icon-xs" : "sm"}
          variant="muted"
          aria-label="A/B fork"
          disabled={props.disabled}
          onClick={() => props.onFork("ab-worktree")}
        >
          <Split className="size-3.5 rotate-90" aria-hidden />
          {iconOnly ? null : "A/B fork"}
        </Button>
      </TooltipWrapper>
    </div>
  );
}

import { useId, type ReactNode } from "react";
import { EyeOff } from "lucide-react";
import { useOwnChatPrivateMark } from "@/components/epic-canvas/sidebar/chat-row-actions";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import {
  makeBotPrivateDescription,
  type ChatCounts,
} from "@/lib/chats/chat-privacy-hierarchy";
import { PRIVATE_CHAT_TOOLTIP } from "@/lib/chats/chat-sharing-ux";

/**
 * Marks an own bot or thread row only its owner can see, on a task others are
 * in (see `useOwnChatPrivateMark`); nothing otherwise.
 */
export function PrivateChatMark(props: {
  readonly chatId: string;
  readonly rowKind: "bot" | "thread";
}): ReactNode {
  const shown = useOwnChatPrivateMark(props.chatId, props.rowKind);
  if (!shown) return null;
  return (
    <TooltipWrapper
      label={PRIVATE_CHAT_TOOLTIP}
      side="top"
      sideOffset={undefined}
      align={undefined}
    >
      <span
        className="relative inline-flex shrink-0 text-muted-foreground"
        data-testid="private-chat-mark"
      >
        <EyeOff className="size-3" aria-hidden />
        <span className="sr-only">{PRIVATE_CHAT_TOOLTIP}</span>
      </span>
    </TooltipWrapper>
  );
}

/** The Privacy row of Edit bot: what the bot is once saved, and its opposite. */
export function BotPrivacyField(props: {
  readonly isPrivate: boolean;
  /** Its chats that go private with it, while that is not saved yet. */
  readonly becomingPrivate: ChatCounts | null;
  readonly disabled: boolean;
  readonly onChange: (isPrivate: boolean) => void;
}): ReactNode {
  const { isPrivate, becomingPrivate } = props;
  const captionId = useId();
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-ui-sm font-medium text-foreground">Privacy</span>
        <span id={captionId} className="text-ui-xs text-muted-foreground">
          {isPrivate
            ? "Only you can see this bot and its threads."
            : "Collaborators on this task can view and clone this bot."}
          {becomingPrivate === null
            ? null
            : ` ${makeBotPrivateDescription(becomingPrivate)}`}
        </span>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-describedby={captionId}
        disabled={props.disabled}
        onClick={() => props.onChange(!isPrivate)}
        data-testid="bot-settings-privacy-action"
      >
        {isPrivate ? "Share with task" : "Make private"}
      </Button>
    </div>
  );
}

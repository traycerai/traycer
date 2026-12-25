import { useId, type ReactNode } from "react";
import { EyeOff } from "lucide-react";
import {
  useChatSharingValue,
  useOwnChatPrivateMark,
} from "@/components/epic-canvas/sidebar/chat-row-actions";
import { useBotPrivacy } from "@/components/task-bots/use-bot-privacy-control";
import { AgentSpinningDots } from "@/components/ui/agent-spinning-dots";
import { Button } from "@/components/ui/button";
import { TooltipWrapper } from "@/components/ui/tooltip-wrapper";
import { PRIVATE_CHAT_TOOLTIP } from "@/lib/chats/chat-sharing-ux";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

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

/**
 * The bot settings' Privacy row: what the bot is and the control that flips
 * it, the same one its row menu offers. Absent where that menu offers none.
 */
export function BotPrivacyField(props: {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly canEditTask: boolean;
}): ReactNode {
  const sharing = useChatSharingValue(props.epicId);
  const captionId = useId();
  const { control, confirm } = useBotPrivacy({
    epicId: props.epicId,
    sharing,
    botId: props.chat.id,
    botTitle: props.chat.title,
    mayManage: props.chat.ownedByViewer && props.canEditTask,
    onConfirmPresent: undefined,
    onConfirmFocusReturned: undefined,
  });
  if (control === null) return confirm;
  const isPrivate = control.action === "share";
  return (
    <div className="flex min-w-0 items-center justify-between gap-3">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-ui-sm font-medium text-foreground">Privacy</span>
        <span id={captionId} className="text-ui-xs text-muted-foreground">
          {isPrivate
            ? "Only you can see this bot and its threads."
            : "Collaborators on this task can view and clone this bot."}
        </span>
      </div>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-describedby={captionId}
        disabled={control.disabled}
        onClick={(event) => {
          control.select(event.currentTarget);
        }}
        data-testid="bot-settings-privacy-action"
      >
        {isPrivate ? "Share with task" : "Make private"}
        {control.pending ? (
          <AgentSpinningDots
            className="ml-1"
            testId={undefined}
            variant={undefined}
          />
        ) : null}
      </Button>
      {confirm}
    </div>
  );
}

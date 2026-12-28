import { useChatRowMove } from "@/hooks/chats/use-chat-row-move";
import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import {
  recipientsInBotOrder,
  type Recipient,
} from "@/components/task-bots/recipients";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useTaskBotOrder } from "@/hooks/organization/organization-bot-orders";

/** Whom a request goes to, a new bot at the foot of the list. */
export function AgentPicker(props: {
  readonly epicId: string;
  readonly recipients: readonly Recipient[];
  /** `null` is a new bot. */
  readonly chosen: Recipient | null;
  readonly isWorking: (chatId: string) => boolean;
  readonly compact: boolean;
  readonly disabled: boolean;
  readonly onChoose: (chatId: string | null) => void;
}): ReactNode {
  const { chosen, isWorking, onChoose } = props;
  const order = useTaskBotOrder(props.epicId);
  const listed = recipientsInBotOrder(props.recipients, order).filter(
    (recipient) => recipient.canReceive,
  );
  const name = chosen?.title ?? "New bot";
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild disabled={props.disabled}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="-ml-2.5 max-w-full min-w-0 shrink justify-start disabled:opacity-100"
          data-testid="dashboard-ask-agent"
        >
          <span className="min-w-0 truncate">
            {props.compact ? "Ask " : "Ask agent: "}
            {name}
          </span>
          <ChevronDown data-icon="inline-end" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="flex w-max min-w-[min(90vw,14rem)] max-w-[min(90vw,20rem)] flex-col overflow-y-hidden"
      >
        <div className="max-h-[40vh] min-h-0 flex-1 overflow-y-auto">
          {listed.map((recipient) => (
            <DropdownMenuItem
              key={recipient.chatId}
              inset={recipient.kind === "thread" ? true : undefined}
              onSelect={() => onChoose(recipient.chatId)}
            >
              {recipient.kind === "bot" ? (
                <BotMascot
                  chatId={recipient.chatId}
                  appearance={recipient.appearance}
                  taskId={props.epicId}
                  size="xs"
                />
              ) : (
                <ThreadMark className="size-4" />
              )}
              <span className="min-w-0 flex-1 truncate">{recipient.title}</span>
              <span className="shrink-0 text-ui-xs text-muted-foreground">
                <RecipientActivity
                  epicId={props.epicId}
                  chatId={recipient.chatId}
                  working={isWorking(recipient.chatId)}
                />
              </span>
            </DropdownMenuItem>
          ))}
        </div>
        {listed.length === 0 ? null : (
          <DropdownMenuSeparator className="shrink-0" />
        )}
        <DropdownMenuItem className="shrink-0" onSelect={() => onChoose(null)}>
          New bot
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function RecipientActivity(props: {
  readonly epicId: string;
  readonly chatId: string;
  readonly working: boolean;
}): ReactNode {
  const move = useChatRowMove(props.epicId, props.chatId);
  return move?.activity.word ?? (props.working ? "Working" : "Idle");
}

import { use, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { LeaveBotSettingsContext } from "@/components/task-bots/bot-settings-leave";
import { taskChatRole } from "@/components/task-bots/chat-rows";
import { openTaskChat } from "@/components/task-bots/task-panel/task-panel-open";
import { Button } from "@/components/ui/button";
import { useTaskAgentName } from "@/hooks/factory-dashboard/use-task-agent-name";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";

/**
 * The worker or thread a trigger's events go to, as a link to its chat.
 * Nothing when the person can't open that chat from here.
 */
export function TriggerReceiver(props: {
  readonly taskId: string;
  readonly chatId: string;
}): ReactNode {
  const { taskId, chatId } = props;
  const leaveSettings = use(LeaveBotSettingsContext);
  const name = useTaskAgentName(chatId);
  // A chat with no settled role is one `openTaskChat` doesn't open yet.
  const opens = useMaybeEpicStore(
    (state) => taskChatRole(state, chatId) !== null,
    false,
  );
  if (name === null || !opens) return null;
  return (
    <span className="flex min-w-0 items-baseline gap-1 text-ui-xs text-muted-foreground">
      <span className="shrink-0">Goes to</span>
      <Button
        type="button"
        variant="plain-link"
        size="inline-xs-wrap"
        className="pointer-coarse:min-h-11"
        onClick={(event) =>
          leaveSettings(
            () => openTaskChat(taskId, chatId, null),
            event.currentTarget,
          )
        }
      >
        <span className="min-w-0 wrap-anywhere">{name}</span>
        <ChevronRight aria-hidden />
      </Button>
    </span>
  );
}

import type { ReactNode } from "react";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { TaskChatTabIcon } from "@/components/task-bots/task-chat-mark-icon";
import { ThreadMark } from "@/components/task-bots/thread-mark";
import type { CommGraphCardKind } from "@/lib/comm-graph/comm-graph-model";

/**
 * An agent's mark, the one its tab wears. One known only by its card wears the
 * kind the card states: a tab's lookup would search the task's list of chats
 * for it, and could answer with another owner's chat of the same id. `worker`
 * and `fallback` are the surface's own icons, `fallback` for an agent nothing
 * says the kind of.
 */
export function CommGraphAgentMark(props: {
  readonly agentId: string;
  readonly hostId: string | null;
  readonly cardKind: CommGraphCardKind;
  readonly worker: ReactNode;
  readonly fallback: ReactNode;
}): ReactNode {
  const { agentId, hostId } = props;
  switch (props.cardKind) {
    case null:
      return (
        <TaskChatTabIcon
          tab={{ chatId: agentId, ownerUserId: null, hostId }}
          mascotSize={14}
          thread={null}
          worker={props.worker}
          fallback={props.fallback}
        />
      );
    case "bot":
      return (
        <BotMascot chatId={agentId} appearance={null} taskId={null} size={14} />
      );
    case "thread":
      return <ThreadMark className="size-3.5" />;
    case "agent":
      return props.worker;
    case "unstated":
      return props.fallback;
  }
}

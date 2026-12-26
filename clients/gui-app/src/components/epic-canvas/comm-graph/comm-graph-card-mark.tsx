import type { ReactNode } from "react";
import type { ChatKind } from "@traycer/protocol/host/bot/schemas";
import { BotMascot } from "@/components/task-bots/bot-mascot";
import { ThreadMark } from "@/components/task-bots/thread-mark";

/**
 * The mark of an agent that `TaskChatTabIcon` finds no record of: by the kind
 * its card states, the one it will wear once its record is here. `worker` and
 * `fallback` are the surface's own icons, as they are there; `cardKind` is
 * `null` without a card and where it does not state a kind.
 */
export function CommGraphCardMark(props: {
  readonly chatId: string;
  readonly cardKind: ChatKind | null;
  readonly worker: ReactNode;
  readonly fallback: ReactNode;
}): ReactNode {
  switch (props.cardKind) {
    case "bot":
      return (
        <BotMascot
          chatId={props.chatId}
          appearance={null}
          taskId={null}
          size={14}
        />
      );
    case "thread":
      return <ThreadMark className="size-3.5" />;
    case "agent":
      return props.worker;
    case null:
      return props.fallback;
  }
}

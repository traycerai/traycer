import { useMemo } from "react";
import type { ThreadStartMessage } from "@traycer/protocol/host/epic/thread-starts";
import { useCourierChatScope } from "@/components/courier/courier-chat-scope";
import { useThreadStartMessage } from "@/components/courier/use-thread-start";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { displayTitle } from "@/lib/display-title";

/** What the top of a thread's conversation names and quotes (`CourierThreadStart`). */
export interface ThreadOpening {
  readonly title: string;
  readonly message: ThreadStartMessage | null;
}

/** The opening of the thread this conversation is, `null` for any other chat. */
export function useThreadOpening(): ThreadOpening | null {
  const scope = useCourierChatScope();
  const threadId =
    scope === null || scope.botChatId === scope.chatId ? null : scope.chatId;
  const title = useMaybeEpicStore(
    (task) =>
      threadId === null || !Object.hasOwn(task.chats.byId, threadId)
        ? null
        : displayTitle(task.chats.byId[threadId].title, "thread"),
    null,
  );
  const message = useThreadStartMessage(threadId ?? "");
  return useMemo(
    () => (title === null ? null : { title, message }),
    [message, title],
  );
}

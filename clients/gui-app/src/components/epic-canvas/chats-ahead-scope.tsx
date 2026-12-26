import type { ReactNode } from "react";
import { useChatsAhead } from "@/hooks/epic/use-chats-ahead";
import { OpenChatRowsContext } from "@/providers/open-chat-rows-context";

/**
 * Around what draws the task's chats: until the task's own list of them is in
 * it draws those that came ahead of it. What it does to a chat still asks the
 * task (`handle.store`), which does not hold them.
 */
export function ChatsAheadScope(props: {
  readonly children: ReactNode;
}): ReactNode {
  return (
    <OpenChatRowsContext value={useChatsAhead()}>
      {props.children}
    </OpenChatRowsContext>
  );
}

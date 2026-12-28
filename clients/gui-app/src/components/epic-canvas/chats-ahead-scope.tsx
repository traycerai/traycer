import { useState, type ReactNode } from "react";
import { useChatsAhead } from "@/hooks/epic/use-chats-ahead";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import {
  OpenChatRowsContext,
  type OpenChatRows,
} from "@/providers/open-chat-rows-context";

/**
 * Around what draws the task's chats: until the task's own list of them is in
 * it draws those that came ahead of it. What it does to a chat still asks the
 * task (`handle.store`), which does not hold them.
 *
 * Once their computer was refused the task they only stay where they are drawn
 * already: what opens from then on waits for the task's own list.
 */
export function ChatsAheadScope(props: {
  readonly children: ReactNode;
}): ReactNode {
  const ahead = useChatsAhead();
  const mayBeAdded = useMaybeEpicStore((state) => state.aloneInTask, false);
  const [drawn, setDrawn] = useState<OpenChatRows | null>(null);
  const shown = mayBeAdded || ahead === drawn ? ahead : null;
  if (shown !== drawn) setDrawn(shown);
  return (
    <OpenChatRowsContext value={shown}>{props.children}</OpenChatRowsContext>
  );
}

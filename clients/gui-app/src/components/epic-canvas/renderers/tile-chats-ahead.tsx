import { useMemo, type ReactNode } from "react";
import { useStore } from "zustand";
import { useRowsOfOpenTask } from "@/hooks/epic/use-chats-ahead";
import {
  OpenChatRowsContext,
  type OpenChatRows,
} from "@/providers/open-chat-rows-context";
import type { ChatSessionStoreHandle } from "@/stores/chats/chat-session-store";

/**
 * Gives a tile the task's chats as it draws them: `rows`, and until the task's
 * own list is in those that came with the tile's chat. So a chat's view, its
 * thread header and its box are at once what that list leaves them.
 */
export function TileChatRowsScope(props: {
  readonly handle: ChatSessionStoreHandle;
  readonly rows: OpenChatRows | null;
  readonly children: ReactNode;
}): ReactNode {
  const { rows } = props;
  const brought = useStore(
    props.handle.store,
    (state) => state.openingTaskChats,
  );
  const ahead = useRowsOfOpenTask(
    brought?.rows ?? null,
    brought?.word !== "ended",
    props.handle.servingHostId,
  );
  const value = useMemo<OpenChatRows | null>(
    () =>
      rows === null || ahead === null
        ? rows
        : // `rows` keeps what the task has listed, which these never are.
          { ...rows, read: (state) => ahead.read(rows.read(state)) },
    [ahead, rows],
  );
  return (
    <OpenChatRowsContext value={value}>{props.children}</OpenChatRowsContext>
  );
}

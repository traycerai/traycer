import type { ReactNode } from "react";
import { useNotUpdatedWords } from "@/components/task-bots/task-panel/use-not-updated-words";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import { CHAT_POWERS_ROW_LINE } from "@/lib/bots-in-tasks/chat-powers";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** What the list says of a chat whose computer has not said yet what it is. */
export function NotKnownChatLine(props: {
  readonly chatId: string;
}): ReactNode {
  const chat = useEpicStore((state) => state.chats.byId[props.chatId]);
  const taskHostId = useEpicSessionHostId();
  return chat.hostId === null || chat.hostId === taskHostId ? (
    <OwnComputerLine chatId={chat.id} hostId={taskHostId} />
  ) : (
    <OtherComputerLines chat={chat} hostId={chat.hostId} />
  );
}

function OwnComputerLine(props: {
  readonly chatId: string;
  readonly hostId: string | null;
}): ReactNode {
  const powers = useChatRowPowers(props.chatId, props.hostId);
  return powers === "full" ? null : (
    <span className="truncate font-normal">{CHAT_POWERS_ROW_LINE[powers]}</span>
  );
}

function OtherComputerLines(props: {
  readonly chat: ChatProjection;
  readonly hostId: string;
}): ReactNode {
  const { chat, hostId } = props;
  const epicId = useEpicStore((state) => state.epicId);
  const words = useNotUpdatedWords(
    epicId,
    {
      isOwnedByViewer: true,
      identity: { ownerUserId: chat.userId ?? "" },
      ownerHostId: hostId,
    },
    true,
  );
  return words === null ? null : (
    <>
      <span className="truncate">{words.line}</span>
      {words.openThere === null ? null : <span>{words.openThere}</span>}
    </>
  );
}

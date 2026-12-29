import type { ReactNode } from "react";
import { useLessonRows } from "@/components/migration-lesson/use-lesson-rows";
import { useNotUpdatedWords } from "@/components/task-bots/task-panel/use-not-updated-words";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import { CHAT_POWERS_ROW_LINE } from "@/lib/bots-in-tasks/chat-powers";
import { NOT_UPDATED_ROW_LINE } from "@/lib/bots-in-tasks/unlabelled-cloud-chat";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** What the list says of a chat whose computer has not said yet what it is. */
export function NotKnownChatLine(props: {
  readonly chatId: string;
}): ReactNode {
  const chat = useLessonRows().rows.byId[props.chatId];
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
    <span className="font-normal wrap-anywhere">
      {CHAT_POWERS_ROW_LINE[powers]}
    </span>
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
  const openThere = words?.openThere ?? null;
  return (
    <>
      <span className="wrap-anywhere">{NOT_UPDATED_ROW_LINE}</span>
      {openThere === null ? null : (
        <span className="wrap-anywhere">{openThere}</span>
      )}
    </>
  );
}

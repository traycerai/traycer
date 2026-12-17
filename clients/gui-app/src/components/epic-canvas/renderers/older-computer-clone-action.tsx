import type { ReactNode } from "react";
import { useChatCloneOnHostSwitch } from "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch";
import { Button } from "@/components/ui/button";
import { useCloneSourceProjection } from "@/hooks/chats/use-clone-source-listing";
import { useChatTitleKindForProjection } from "@/lib/bots-in-tasks/use-chat-title-kind";

/** The chat a notice stands for: its task, the view tab it shows in, and its id. */
export interface NoticeChat {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
  readonly ownerUserId?: string | null;
}

/**
 * The dead-tile banner's Clone, offered beside a chat's older-computer notice
 * while that computer answers: the same action and words ("Clone"),
 * which make a new chat on the active computer from the chat's history and
 * leave the chat where it is. Only for a chat that states no kind, one its
 * computer has not labelled.
 */
export function OlderComputerCloneAction(props: {
  readonly chat: NoticeChat;
  readonly sourceHostId: string;
}): ReactNode {
  const sourceOwnerUserId = props.chat.ownerUserId ?? null;
  const record = useCloneSourceProjection({
    epicId: props.chat.epicId,
    chatId: props.chat.chatId,
    sourceHostId: props.sourceHostId,
    sourceOwnerUserId,
  });
  const sourceChatKind = useChatTitleKindForProjection(record);
  const offer = useChatCloneOnHostSwitch({
    epicId: props.chat.epicId,
    tabId: props.chat.tabId,
    chatId: props.chat.chatId,
    sourceHostId: props.sourceHostId,
    documentSettings: record?.settings ?? null,
    listedSourceOwnerUserId: sourceOwnerUserId,
    sourceTitle: record?.title ?? "",
    sourceChatKind,
    sourceOwnerUserId,
  });
  if ((record?.chatKind ?? null) !== null) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      disabled={offer.cloning || offer.unavailableOnPool}
      onClick={() => {
        if (!offer.readUnavailableOnPool()) offer.clone();
      }}
      data-testid="chat-older-computer-clone"
    >
      Clone
    </Button>
  );
}

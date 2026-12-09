import type { ReactNode } from "react";
import { CloneProfileRecovery } from "@/components/epic-canvas/renderers/clone-profile-recovery";
import { useChatCloneOnHostSwitch } from "@/components/epic-canvas/renderers/use-chat-clone-on-host-switch";
import { Button } from "@/components/ui/button";
import { useChatById } from "@/lib/epic-selectors";

/** The chat a notice stands for: its task, the view tab it shows in, and its id. */
export interface NoticeChat {
  readonly epicId: string;
  readonly tabId: string;
  readonly chatId: string;
}

/**
 * The dead-tile banner's Clone, offered beside a chat's older-computer notice
 * while that computer answers: the same action and words ("Clone agent"),
 * which make a new chat on the active computer from the chat's history and
 * leave the chat where it is. Only for a chat that states no kind, one its
 * computer has not labelled.
 */
export function OlderComputerCloneAction(props: {
  readonly chat: NoticeChat;
  readonly sourceHostId: string;
}): ReactNode {
  const record = useChatById(props.chat.chatId);
  const offer = useChatCloneOnHostSwitch({
    epicId: props.chat.epicId,
    tabId: props.chat.tabId,
    chatId: props.chat.chatId,
    sourceHostId: props.sourceHostId,
    sourceSettings: record?.settings ?? null,
    sourceTitle: record?.title ?? "",
    sourceOwnerUserId: record?.userId ?? null,
  });
  if ((record?.chatKind ?? null) !== null) return null;
  return (
    <>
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
        Clone agent
      </Button>
      {offer.profileRecovery === null ? null : (
        <CloneProfileRecovery
          client={offer.profileRecovery.client}
          resolution={offer.profileRecovery.resolution}
          targetHostLabel={offer.profileRecovery.targetHostLabel}
          onChooseProfile={offer.profileRecovery.chooseProfile}
          onRetry={offer.profileRecovery.retry}
          onCancel={offer.profileRecovery.cancel}
          onOpenProviderSettings={offer.profileRecovery.openProviderSettings}
        />
      )}
    </>
  );
}

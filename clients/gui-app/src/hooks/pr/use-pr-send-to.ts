import { useShallow } from "zustand/react/shallow";
import type { PrOwnerRef } from "@traycer/protocol/host/pr-schemas";
import {
  botBehindChat,
  preferredRecipient,
} from "@/components/task-bots/recipients";
import {
  useLastUsedChatId,
  useTaskRecipients,
  type SendToRecipients,
} from "@/components/task-bots/use-send-to-recipients";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  usePrDetailTargetId,
  usePrDetailViewStore,
} from "@/stores/epics/pr-detail-view-store";

export interface PrSendTo extends SendToRecipients {
  /** Keeps `chatId` as where this pull request's buttons send. */
  readonly storeTarget: (chatId: string) => void;
}

/**
 * Whom the pull request view sends to, from its rows' Send to buttons and its
 * quote buttons: the person's pick for this pull request while it is still a
 * recipient, else the chat whose worktree made the branch, else the bot
 * behind that chat, else the recipient whose message box the person used
 * last, else the first bot.
 */
export function usePrSendTo(args: {
  readonly epicId: string;
  readonly viewKey: string;
  readonly owners: readonly PrOwnerRef[];
}): PrSendTo {
  // Every computer reads the pull request from GitHub, so every recipient can
  // act on it.
  const recipients = useTaskRecipients(null);
  const lastUsedChatId = useLastUsedChatId(args.epicId);
  const storedChatId = usePrDetailTargetId(args.viewKey);
  const setTargetId = usePrDetailViewStore((state) => state.setTargetId);
  const botsBehindOwners = useEpicStore(
    useShallow((state) =>
      args.owners.map((owner) => botBehindChat(state, owner.ownerId)),
    ),
  );
  return {
    recipients,
    sendTo: preferredRecipient(recipients, [
      storedChatId,
      ...args.owners.map((owner) => owner.ownerId),
      ...botsBehindOwners,
      lastUsedChatId,
    ]),
    storeTarget: (chatId) => setTargetId(args.viewKey, chatId),
  };
}

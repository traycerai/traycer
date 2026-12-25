import { create, useStore } from "zustand";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { useChatRowTurnId } from "@/components/chat/chat-row-turn-context";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import {
  isChatRunInProgress,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";

type CardChat = Pick<ChatSessionState, "runStatus" | "activeTurn">;

const noSession = create<CardChat>()(() => ({
  runStatus: "idle",
  activeTurn: null,
}));

/** Whether the turn that drew a webhook's card still runs. */
export function useWebhookCardRunning(): boolean {
  const scope = useChatAttachmentScope();
  const turnId = useChatRowTurnId();
  const handle = useExistingChatSessionHandle(
    scope?.epicId ?? "",
    scope?.chatId ?? "",
    scope?.hostId ?? null,
  );
  const store = handle === null ? noSession : handle.store;
  return useStore(
    store,
    ({ runStatus, activeTurn }) =>
      isChatRunInProgress(runStatus) &&
      (turnId === null || activeTurn === null || activeTurn.turnId === turnId),
  );
}

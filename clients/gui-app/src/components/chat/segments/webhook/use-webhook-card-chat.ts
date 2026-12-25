import { create, useStore } from "zustand";
import { forkedChatLinkRowSource } from "@traycer/protocol/persistence/chat-transcript/row-order";
import { useChatAttachmentScope } from "@/components/chat/chat-attachment-scope-context";
import { useChatRowTurnId } from "@/components/chat/chat-row-turn-context";
import { useExistingChatSessionHandle } from "@/lib/registries/chat-session-registry";
import {
  isChatRunInProgress,
  type ChatSessionState,
} from "@/stores/chats/chat-session-store";

type CardChat = Pick<ChatSessionState, "runStatus" | "activeTurn" | "events">;

const noSession = create<CardChat>()(() => ({
  runStatus: "idle",
  activeTurn: null,
  events: [],
}));

export interface WebhookCardChat {
  /** Whether the turn that drew the card still runs. */
  readonly running: boolean;
  /** Whether a fork brought the card here: its webhook is another bot's. */
  readonly copied: boolean;
}

/** What the conversation around a webhook's card says about it. */
export function useWebhookCardChat(startedAt: number): WebhookCardChat {
  const scope = useChatAttachmentScope();
  const turnId = useChatRowTurnId();
  const handle = useExistingChatSessionHandle(
    scope?.epicId ?? "",
    scope?.chatId ?? "",
    scope?.hostId ?? null,
  );
  const store = handle === null ? noSession : handle.store;
  const running = useStore(
    store,
    ({ runStatus, activeTurn }) =>
      isChatRunInProgress(runStatus) &&
      (turnId === null || activeTurn === null || activeTurn.turnId === turnId),
  );
  const copied = useStore(store, ({ events }) =>
    events.some(
      (event) =>
        event.timestamp >= startedAt && forkedChatLinkRowSource(event) !== null,
    ),
  );
  return { running, copied };
}

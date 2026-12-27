import { act } from "@testing-library/react";
import type {
  ChatAccessVerdict,
  ChatRoleFact,
} from "@traycer/protocol/host/agent/gui/chat-subscribe-access-publication";
import type { ChatHistoryFact } from "@traycer/protocol/host/epic/chat-records";
import type { Message } from "@traycer/protocol/persistence/epic/schemas";
import { settleLegendList } from "@/components/chat/__tests__/legend-list-test-environment";
import {
  chatHarness,
  emitChatSnapshot,
  EPIC_ID,
} from "./chat-tile-queue-edit-harness";
import { assistantRecord } from "./chat-tile-courier-reactions-fixtures";
import { textBlock } from "./chat-tile-focused-jump-scene";
import {
  emitMessages,
  openTile,
  PLAIN,
  publishChat,
} from "./chat-tile-old-history-harness";

export type RoleChangeWord = "role" | "list" | "history";
export const WHOLE_TEXT_WORK = "Working on role-change-work.";

export function wholeTextWorkMessage(blockId: string, at: number) {
  return assistantRecord(`message-${blockId}`, at, [textBlock(blockId, at)]);
}

export function emitWholeTextWork(): void {
  emitMessages([wholeTextWorkMessage("role-change-work", 101)]);
}

export function emitRoleChangeMessages(
  messages: ReadonlyArray<Message>,
  facts: {
    readonly chatRole: ChatRoleFact;
    readonly accessVerdict: ChatAccessVerdict;
    readonly history: {
      readonly value: ChatHistoryFact;
      readonly revision: number;
    } | null;
  },
): void {
  const callbacks = chatHarness.callbacks();
  act(() => {
    emitChatSnapshot(
      {
        ...callbacks,
        onSnapshot: (frame) => {
          callbacks.onSnapshot({
            ...frame,
            snapshot: {
              ...frame.snapshot,
              chat: { ...frame.snapshot.chat, messages: [...messages] },
              chatRole: facts.chatRole,
              accessVerdict: facts.accessVerdict,
              ...(facts.history === null ? {} : { history: facts.history }),
            },
          });
        },
      },
      "owner",
      [],
    );
  });
}

export function hostSays(
  chatRole: ChatRoleFact,
  accessVerdict: ChatAccessVerdict,
): void {
  act(() => {
    chatHarness.callbacks().onAccessPublicationChanged({
      kind: "accessPublicationChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: "chat-1",
      chatRole,
      accessVerdict,
      publication: { kind: "published" },
    });
  });
}

export function saysHistory(history: ChatHistoryFact, revision: number): void {
  act(() => {
    chatHarness.callbacks().onChatHistoryChanged({
      kind: "chatHistoryChanged",
      hasBinaryPayload: false,
      epicId: EPIC_ID,
      chatId: "chat-1",
      history: { value: history, revision },
    });
  });
}

export function applyWord(
  word: RoleChangeWord,
  to: "bot" | "worker",
  revision: number,
): void {
  if (word === "role") {
    hostSays(
      { kind: to === "worker" ? "agent" : "bot" },
      to === "worker"
        ? { kind: "refused", code: "agent" }
        : { kind: "allowed" },
    );
  } else if (word === "list") {
    publishChat(
      to === "worker"
        ? {
            chatKind: "agent",
            parentChatId: "bot-a",
            parentKind: "chat",
            oldHistory: { version: 1, state: "new" },
          }
        : {
            chatKind: "bot",
            parentChatId: null,
            parentKind: "none",
            oldHistory: { version: 1, state: "unfolded" },
          },
      revision,
    );
  } else {
    saysHistory({ version: 1, state: "unfolded" }, revision);
  }
}

export async function openAs(kind: "bot" | "worker"): Promise<void> {
  await openTile({ version: 1, state: "unfolded" }, PLAIN);
  emitWholeTextWork();
  await settleLegendList();
  if (kind === "worker") {
    publishChat(
      {
        chatKind: "agent",
        parentChatId: "bot-a",
        parentKind: "chat",
        oldHistory: { version: 1, state: "new" },
      },
      3,
    );
    saysHistory({ version: 1, state: "new" }, 3);
    hostSays({ kind: "agent" }, { kind: "refused", code: "agent" });
  }
}

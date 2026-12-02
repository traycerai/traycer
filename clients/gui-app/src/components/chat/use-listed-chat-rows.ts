import { useMemo } from "react";
import type { ReferencedAgent } from "@traycer/protocol/host/agent/reference";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useEpicArtifactRecords } from "@/lib/epic-selectors";
import { chatRecordKey } from "@/stores/epics/open-epic/chat-record-head";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";
import type {
  AgentTreeRecord,
  ListedChatRow,
} from "./agent-reference-resolution";

/**
 * A listed chat as it stands when its chip is clicked, read from the store
 * then rather than kept from the render: gone from the list, without an owner
 * on record (a legacy or pending chat, which has no address to check and
 * opens as it did before), or the agent at its address with the list's public
 * id. A pending chat whose record lands before the click is checked like any
 * other.
 */
export type ListedChatAtClick =
  | { readonly kind: "gone" }
  | { readonly kind: "ownerless" }
  | { readonly kind: "owned"; readonly shown: ReferencedAgent };

export function listedChatAtClick(
  state: OpenEpicState,
  epicId: string,
  record: AgentTreeRecord,
): ListedChatAtClick {
  if (!Object.hasOwn(state.chats.byId, record.id)) return { kind: "gone" };
  const chat = state.chats.byId[record.id];
  if (chat.userId === null) return { kind: "ownerless" };
  const key = chatRecordKey(chat.userId, record.id);
  return {
    kind: "owned",
    shown: {
      identity: { taskId: epicId, chatId: record.id, ownerUserId: chat.userId },
      ownerHostId: chat.hostId ?? record.hostId,
      publicId: Object.hasOwn(state.chatRecordPublicIds, key)
        ? state.chatRecordPublicIds[key]
        : null,
      title: record.name,
    },
  };
}

/**
 * The open epic's chats as the agent-reference chip reads them: each with its
 * owner and the public id the record list carries for it (absent when the
 * host's list predates the field).
 */
export function useListedChatRows(): ReadonlyArray<ListedChatRow> {
  const records = useEpicArtifactRecords();
  const chatsById = useEpicStore((state) => state.chats.byId);
  const publicIds = useEpicStore((state) => state.chatRecordPublicIds);
  return useMemo(
    () =>
      records.flatMap((record): ListedChatRow[] => {
        if (record.type !== "chat" || !Object.hasOwn(chatsById, record.id)) {
          return [];
        }
        const ownerUserId = chatsById[record.id].userId;
        const key =
          ownerUserId === null ? null : chatRecordKey(ownerUserId, record.id);
        return [
          {
            record: { ...record, type: "chat" },
            ownerUserId,
            publicId:
              key !== null && Object.hasOwn(publicIds, key)
                ? publicIds[key]
                : undefined,
          },
        ];
      }),
    [records, chatsById, publicIds],
  );
}

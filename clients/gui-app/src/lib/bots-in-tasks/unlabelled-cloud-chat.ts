import { useMemo } from "react";
import type { CloudChatSummaryV13 } from "@traycer/protocol/host/epic/cloud-chat-kind";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { collaboratorReference } from "@/lib/chats/collaborator-reference";
import { statedChatTitleKind, type ChatTitleKind } from "./chat-title-kind";
import { useChatTitleKind } from "./use-chat-title-kind";

/**
 * Whether a cloud row is a chat its own computer has not labelled yet: it
 * states no kind and no thread origin.
 */
export function isUnlabelledCloudChat(chat: CloudChatSummaryV13): boolean {
  return chat.chatKind === undefined && chat.threadOf === undefined;
}

/**
 * The row the open task's cloud list holds for the chat `chatId` of
 * `ownerUserId`, from the list the task panel and side list read (one cached
 * read). `null` while that list has not answered, and for a chat not in it.
 */
export function useListedCloudChat(input: {
  readonly epicId: string;
  readonly ownerUserId: string | null;
  readonly chatId: string;
}): CloudChatSummaryV13 | null {
  const { epicId, ownerUserId, chatId } = input;
  const client = useEpicSessionHostClient();
  const list = useCloudChatList({
    client,
    taskId: epicId,
    enabled: epicId.length > 0 && ownerUserId !== null,
  });
  const rows = list.data?.chats;
  return useMemo(() => {
    if (rows === undefined || ownerUserId === null) return null;
    return (
      rows.find(
        (chat) =>
          chat.identity.chatId === chatId &&
          chat.identity.ownerUserId === ownerUserId,
      ) ?? null
    );
  }, [chatId, ownerUserId, rows]);
}

/**
 * The kind a chat on screen is named by when it may be a teammate's: its
 * owner's record in the task, else the kind its cloud list row (`listed`)
 * states, else a record of that id on the same host. Another person's chat on
 * another computer can share the id, and its record says nothing here.
 */
export function useListedChatTitleKind(
  chat: {
    readonly chatId: string;
    readonly ownerUserId: string | null;
    readonly ownerHostId: string;
  },
  listed: CloudChatSummaryV13 | null,
): ChatTitleKind {
  const { chatId, ownerUserId, ownerHostId } = chat;
  const record = useMaybeEpicStore<"owner" | "host" | null>((state) => {
    if (!Object.hasOwn(state.chats.byId, chatId)) return null;
    const { userId, hostId } = state.chats.byId[chatId];
    if (userId === ownerUserId) return "owner";
    return hostId === ownerHostId ? "host" : null;
  }, null);
  const held = useChatTitleKind(record === null ? null : chatId);
  if (record === "owner" && held !== "chat") return held;
  const stated = listed === null ? "chat" : statedChatTitleKind(listed);
  return stated === "chat" ? held : stated;
}

/** A panel row's line for a chat its own computer has not labelled yet. */
export const NOT_UPDATED_ROW_LINE = "Not updated yet";

/**
 * What a teammate's chat that is not labelled yet says, on its row and in
 * place of its message box: whose it is, the steps that make it a bot, and
 * that it reads here meanwhile. Their computer's version is not visible from
 * here, so both steps are named.
 */
export function teammateUnlabelledNotice(ownerName: string | null): string {
  return `This chat is ${collaboratorReference(ownerName)}'s and hasn't been updated to bots yet. Ask them to update Traycer on their computer and open this task there. Until then you can read it here.`;
}

/**
 * The step an offline copy of the person's own unlabelled chat adds when its
 * computer is known to run a current Traycer: it labels the task's chats once
 * the task opens there.
 */
export const OPEN_TASK_THERE_SENTENCE = "Open this task there to update it.";

/**
 * What a row of the person's own agent says while its computer, named
 * `computerName`, has not labelled it and is not known to run an older
 * Traycer: the step it needs only where one is known to apply, the task
 * opened on that computer, when it opens here as its copy (`opensCopy`) and
 * that computer runs a current Traycer (`current`).
 */
export function ownUnlabelledNotice(input: {
  readonly computerName: string;
  readonly opensCopy: boolean;
  readonly current: boolean;
}): string {
  return input.opensCopy && input.current
    ? `This agent is on ${input.computerName}, which is offline. ${OPEN_TASK_THERE_SENTENCE}`
    : `This agent is on ${input.computerName} and hasn't been updated yet.`;
}

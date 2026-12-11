import { useMemo, useSyncExternalStore } from "react";
import {
  LIST_CLOUD_CHATS_KIND_MINOR,
  type CloudChatSummaryV13,
} from "@traycer/protocol/host/epic/cloud-chat-kind";
import {
  getNegotiatedHostMethodVersion,
  subscribeNegotiatedManifests,
} from "@traycer-clients/shared/host-transport/negotiated-manifest-registry";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { collaboratorReference } from "@/lib/chats/collaborator-reference";

/**
 * Whether `hostId`'s cloud chat list states each chat's kind: it speaks
 * `epic.listCloudChats` at the minor that carries `chatKind`. Below it every
 * row reads as stating none, so no row may be read as unlabelled from it.
 */
export function cloudChatListStatesKinds(hostId: string | null): boolean {
  if (hostId === null) return false;
  const version = getNegotiatedHostMethodVersion(hostId, "epic.listCloudChats");
  if (version === null) return false;
  return (
    version.major > 1 ||
    (version.major === 1 && version.minor >= LIST_CLOUD_CHATS_KIND_MINOR)
  );
}

/** {@link cloudChatListStatesKinds} for the open task's session host, as it changes. */
export function useCloudChatListStatesKinds(): boolean {
  const hostId = useEpicSessionHostId();
  return useSyncExternalStore(subscribeNegotiatedManifests, () =>
    cloudChatListStatesKinds(hostId),
  );
}

/**
 * Whether a cloud row is a chat its own computer has not labelled yet: it
 * states no kind and no thread origin. Read only from a list that states kinds.
 */
export function isUnlabelledCloudChat(chat: CloudChatSummaryV13): boolean {
  return chat.chatKind === undefined && chat.threadOf === undefined;
}

/**
 * Whether the open task's cloud list holds the chat `chatId` of
 * `ownerUserId` with no label, from the list the task panel and side list
 * read (one cached read). `false` while that list has not answered and from a
 * host whose list states no kinds.
 */
export function useUnlabelledCloudChat(input: {
  readonly epicId: string;
  readonly ownerUserId: string | null;
  readonly chatId: string;
}): boolean {
  const { epicId, ownerUserId, chatId } = input;
  const client = useEpicSessionHostClient();
  const statesKinds = useCloudChatListStatesKinds();
  const list = useCloudChatList({
    client,
    taskId: epicId,
    enabled: epicId.length > 0 && ownerUserId !== null && statesKinds,
  });
  const rows = list.data?.chats;
  return useMemo(() => {
    if (!statesKinds || rows === undefined || ownerUserId === null) {
      return false;
    }
    const row = rows.find(
      (chat) =>
        chat.identity.chatId === chatId &&
        chat.identity.ownerUserId === ownerUserId,
    );
    return row !== undefined && isUnlabelledCloudChat(row);
  }, [chatId, ownerUserId, rows, statesKinds]);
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

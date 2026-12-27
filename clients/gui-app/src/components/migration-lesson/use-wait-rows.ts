import { useMemo } from "react";
import type { CloudChatSummary } from "@traycer/protocol/host/epic/cloud-chat";
import {
  useCloudChatHasCloudAuthorization,
  useCloudChatViewerId,
  type CloudChatListAnswer,
} from "@/hooks/chats/use-cloud-chat-queries";
import {
  filterDeletedCloudChats,
  useCloudChatDeletions,
} from "@/lib/chats/cloud-chat-deletions";
import { useOpenEpicHandle } from "@/providers/use-open-epic-handle";

const NO_CHATS: readonly CloudChatSummary[] = [];

/**
 * The person's own chats for the wait that began in the session `beganIn`, as
 * the last read of the list answered them, and none once a read has failed. An
 * answer asked for before that session can be of a task that had this id earlier.
 */
export function useWaitRows(
  list: CloudChatListAnswer,
  beganIn: number,
): readonly CloudChatSummary[] {
  const { epicId } = useOpenEpicHandle();
  const personId = useCloudChatViewerId();
  const mayUseCloud = useCloudChatHasCloudAuthorization();
  const deletions = useCloudChatDeletions();
  const read = list.data?.lastRead;
  // The count, not the error: a write to the list takes the error away.
  const isAnswered =
    mayUseCloud &&
    read !== undefined &&
    list.errorUpdateCount === read.failuresBefore &&
    read.askedIn >= beganIn;
  const answered = isAnswered ? read.chats : NO_CHATS;
  return useMemo(
    () =>
      filterDeletedCloudChats(
        answered.filter(
          ({ identity }) =>
            identity.taskId === epicId && identity.ownerUserId === personId,
        ),
        deletions,
      ),
    [answered, epicId, personId, deletions],
  );
}

import { useEffect, useMemo } from "react";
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

/** The person's own chats of the server's list. */
interface WaitRows {
  readonly rows: readonly CloudChatSummary[];
  /** Whether they are of a good read of this try, so that none is missing. */
  readonly isAnswered: boolean;
}

/**
 * The person's own chats for the wait that began in the session `beganIn`, as
 * the last read of the list answered them, and none once a read has failed. An
 * answer asked for before that session can be of a task that had this id earlier.
 * An answer asked for before `triedIn`, in an earlier try of this wait, still
 * gives the names. While the wait `isOn` the list is read once more after either:
 * nothing else may read it before the wait ends.
 */
export function useWaitRows(
  list: CloudChatListAnswer,
  beganIn: number,
  triedIn: number,
  isOn: boolean,
): WaitRows {
  const { epicId } = useOpenEpicHandle();
  const personId = useCloudChatViewerId();
  const mayUseCloud = useCloudChatHasCloudAuthorization();
  const deletions = useCloudChatDeletions();
  const read = list.data?.lastRead;
  // The count, not the error: a write to the list takes the error away.
  const isAnswered =
    mayUseCloud &&
    read !== undefined &&
    list.errorUpdateCount === read.failuresBefore;
  const isOlder = isAnswered && read.askedIn < beganIn;
  const answered = isAnswered && !isOlder ? read.chats : NO_CHATS;
  // Read on every render: the query reports only the changes of what was read.
  const { isFetching, refetch } = list;
  // Not before a read on its way has ended: only its answer tells which session
  // asked for it.
  const isToRead = isOn && isAnswered && read.askedIn < triedIn && !isFetching;
  useEffect(() => {
    if (isToRead) void refetch({ cancelRefetch: false });
  }, [isToRead, refetch]);
  const rows = useMemo(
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
  return {
    rows,
    isAnswered: isAnswered && read.askedIn >= triedIn,
  };
}

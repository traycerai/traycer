import { useMemo } from "react";
import type { HostRpcError } from "@traycer-clients/shared/host-transport/host-messenger";
import type { MigrationWait } from "@/components/migration-lesson/lesson-visits";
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

/**
 * The person's own chats for the wait that began in the session `beganIn`,
 * `null` while no answer counts. An answer asked for before that session can be
 * of a task that had this id earlier, and what this app writes over the list is
 * no answer. The rows of the wait so far, `held`, stay through a failure, but not
 * through a refusal.
 */
export function useWaitRows(
  list: CloudChatListAnswer,
  beganIn: number,
  held: MigrationWait["rows"],
): MigrationWait["rows"] {
  const { epicId } = useOpenEpicHandle();
  const personId = useCloudChatViewerId();
  const mayUseCloud = useCloudChatHasCloudAuthorization();
  const deletions = useCloudChatDeletions();
  const { data, error, errorUpdateCount } = list;
  const read = data?.lastRead;
  const listed = useMemo(
    () =>
      filterDeletedCloudChats(
        (read?.chats ?? []).filter(
          ({ identity }) =>
            identity.taskId === epicId && identity.ownerUserId === personId,
        ),
        deletions,
      ),
    [read, epicId, personId, deletions],
  );
  const kept = useMemo(
    () => (held === null ? null : filterDeletedCloudChats(held, deletions)),
    [held, deletions],
  );
  if (!mayUseCloud || isRefusal(error)) return null;
  if (error !== null || read === undefined) return kept;
  // A read has failed since. A write to the list cleared the error, which may
  // have been a refusal.
  if (errorUpdateCount !== read.failuresBefore) return null;
  return read.askedIn >= beganIn ? listed : kept;
}

function isRefusal(error: HostRpcError | null): boolean {
  return error?.code === "FORBIDDEN" || error?.code === "UNAUTHORIZED";
}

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
 * of a task that had this id earlier. The rows of the wait so far, `held`, stay
 * through a failure, but not through a refusal.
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
  const { status, data, error } = list;
  const listed = useMemo(
    () =>
      (data?.chats ?? []).filter(
        ({ identity }) =>
          identity.taskId === epicId && identity.ownerUserId === personId,
      ),
    [data, epicId, personId],
  );
  const kept = useMemo(
    () => (held === null ? null : filterDeletedCloudChats(held, deletions)),
    [held, deletions],
  );
  if (!mayUseCloud || isRefusal(error)) return null;
  return status === "success" && (data?.askedIn ?? 0) >= beganIn
    ? listed
    : kept;
}

function isRefusal(error: HostRpcError | null): boolean {
  return error?.code === "FORBIDDEN" || error?.code === "UNAUTHORIZED";
}

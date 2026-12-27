import { useQueryClient } from "@tanstack/react-query";
import { useEpicRecordMutationClient } from "@/hooks/epic/use-epic-record-mutation-client";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import type { RoleChangeWay } from "@/lib/chat-role-change/change-chat-role";

/** The way to the computer of the chats, from the task around. */
export function useRoleChangeWay(): (hostId: string) => RoleChangeWay {
  const clientFor = useEpicRecordMutationClient();
  const queryClient = useQueryClient();
  const viewerHostId = useEpicSessionHostId();
  return (hostId) => ({
    client: clientFor({ hostId }),
    queryClient,
    viewerHostId,
  });
}

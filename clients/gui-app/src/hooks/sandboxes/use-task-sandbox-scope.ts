import { useTaskHome } from "@/components/environments/task-environment-context";
import { useMemo } from "react";
import { useCloudChatHasCloudAuthorization } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import { useEpicOwningTeamId } from "@/hooks/epics/use-epic-owning-team";
import {
  owningTeamIdOf,
  type TaskSandboxScope,
} from "@/lib/sandboxes/task-sandbox-scope";

const ANY: TaskSandboxScope = { kind: "any" };
const PENDING: TaskSandboxScope = { kind: "pending" };

/** {@link TaskSandboxScope} of a task, or of one not created yet (`null`). */
export function useTaskSandboxScope(epicId: string | null): TaskSandboxScope {
  const home = useTaskHome(epicId);
  const client = useEpicSessionHostClient();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const { data, isLoading } = useEpicCollaboratorsQuery(epicId ?? "", {
    client,
    enabled: epicId !== null && cloudAuthorized,
    poll: false,
    staleTime: undefined,
  });
  const listedTeamId = useEpicOwningTeamId(epicId ?? "");
  return useMemo(() => {
    if (epicId === null) return ANY;
    if (home)
      return { kind: "known", teamId: home.personal ? null : home.ownerId };
    if (data !== undefined)
      return { kind: "known", teamId: owningTeamIdOf(data) };
    return isLoading ? PENDING : { kind: "unknown", teamId: listedTeamId };
  }, [data, epicId, home, isLoading, listedTeamId]);
}

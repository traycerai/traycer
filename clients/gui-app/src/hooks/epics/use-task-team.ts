import { useMemo } from "react";
import { useCloudChatHasCloudAuthorization } from "@/hooks/chats/use-cloud-chat-queries";
import { useEpicSessionHostClient } from "@/hooks/epic/use-epic-session-host-client";
import {
  useEpicCollaboratorsQuery,
  type EpicCollaboratorsView,
} from "@/hooks/epics/use-epic-collaborators-query";
import type { NewBotTaskTeam } from "@/lib/composer/new-bot-host";

const TEAM_PENDING: NewBotTaskTeam = { kind: "pending" };
export const TASK_TEAM_UNKNOWN: NewBotTaskTeam = { kind: "unknown" };

export function taskTeamOf(view: EpicCollaboratorsView): NewBotTaskTeam {
  return { kind: "read", teamId: view.ownerTeam?.teamId ?? null };
}

/**
 * The team that owns the open task. `asks` is whether the caller has a use for
 * the answer: the cloud is asked for it, and answers `unknown` otherwise.
 */
export function useTaskTeam(epicId: string, asks: boolean): NewBotTaskTeam {
  const client = useEpicSessionHostClient();
  const cloudAuthorized = useCloudChatHasCloudAuthorization();
  const enabled = cloudAuthorized && asks;
  const { data, isLoading } = useEpicCollaboratorsQuery(epicId, {
    client,
    enabled,
    poll: false,
    staleTime: undefined,
  });
  return useMemo(() => {
    if (data !== undefined) return taskTeamOf(data);
    return enabled && isLoading ? TEAM_PENDING : TASK_TEAM_UNKNOWN;
  }, [enabled, data, isLoading]);
}

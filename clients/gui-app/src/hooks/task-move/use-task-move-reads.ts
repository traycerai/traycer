import { useMemo } from "react";
import { useCloudChatList } from "@/hooks/chats/use-cloud-chat-queries";
import { useEnvironmentHostLists } from "@/hooks/environment/use-environment-host-lists-query";
import { useEnvironmentListQuery } from "@/hooks/environment/use-environment-list-query";
import { useEpicCollaboratorsQuery } from "@/hooks/epics/use-epic-collaborators-query";
import {
  useTaskMoveSourceComputers,
  useTaskMoveTargetComputers,
} from "@/hooks/task-move/use-task-move-computers";
import { useHostClient } from "@/lib/host";
import { guiHarnessIdToProviderId } from "@/lib/provider-ordering";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { MoveChat, MoveInputs } from "@/lib/task-move/task-move-overview";
import {
  authorizesCloudCapability,
  useAuthStore,
} from "@/stores/auth/auth-store";
import type { TaskMoveDialogTarget } from "@/stores/task-move/task-move-dialog-store";

const EMPTY_HOSTS: never[] = [];

/**
 * Everything the overview reads before the preview: the task's chats, what
 * the person's computers say about them, the team's computers and the names
 * of who loses access. `loading` until the first answers are in. The move
 * dialog is app-wide, so these account-wide cloud reads go through the
 * app's own client.
 */
export function useTaskMoveReads(target: TaskMoveDialogTarget): {
  readonly inputs: MoveInputs;
  readonly loading: boolean;
} {
  const cloudAuthorized = useAuthStore((state) =>
    authorizesCloudCapability(state.status),
  );

  const client = useHostClient();
  const chatList = useCloudChatList({
    client,
    taskId: target.taskId,
    enabled: true,
  });
  const teamHostLists = useEnvironmentHostLists([target.environmentId], true);
  const teamHosts =
    teamHostLists.hostsByEnvironmentId.get(target.environmentId) ?? null;
  const teamHostIds = useMemo(
    () => new Set((teamHosts ?? EMPTY_HOSTS).map((host) => host.hostId)),
    [teamHosts],
  );
  const chats = useMemo((): ReadonlyArray<MoveChat> => {
    // The agent's provider, from the open task's records; a task that is not
    // open here names none, and its overview says nothing about accounts.
    const projected =
      getOpenEpicRegistry().peek(target.taskId)?.store.getState().chats.byId ??
      null;
    return (chatList.data?.chats ?? []).map((chat) => {
      const harnessId =
        projected?.[chat.identity.chatId]?.listedHarnessId ?? null;
      return {
        chatId: chat.identity.chatId,
        title: chat.title ?? "Untitled agent",
        hostId: chat.ownerHostId,
        isPrivate: chat.visibility === "private" && chat.isOwnedByViewer,
        providerId:
          harnessId === null ? null : guiHarnessIdToProviderId(harnessId),
      };
    });
  }, [chatList.data, target.taskId]);
  // Only the person's own computers that run the task's chats are asked,
  // once the team's computers are known (a lent task's chats on them stay).
  const sourceHostIds = useMemo(
    () =>
      teamHosts === null
        ? []
        : [
            ...new Set(
              (chatList.data?.chats ?? [])
                .filter(
                  (chat) =>
                    chat.isOwnedByViewer && !teamHostIds.has(chat.ownerHostId),
                )
                .map((chat) => chat.ownerHostId),
            ),
          ],
    [chatList.data, teamHosts, teamHostIds],
  );
  const sources = useTaskMoveSourceComputers(target.taskId, sourceHostIds);
  const repos = [
    ...new Set(
      sources.flatMap((source) =>
        source.state === "ok"
          ? source.facts.folders.flatMap((folder) =>
              folder.repo === null
                ? []
                : [`${folder.repo.owner}/${folder.repo.repo}`],
            )
          : [],
      ),
    ),
  ];
  const targets = useTaskMoveTargetComputers(teamHosts ?? EMPTY_HOSTS, repos);

  const collaborators = useEpicCollaboratorsQuery(target.taskId, {
    client,
    enabled: cloudAuthorized,
    poll: false,
    staleTime: undefined,
  });
  const environments = useEnvironmentListQuery(true);
  const names = useMemo(() => {
    const map = new Map<string, string>();
    for (const person of collaborators.data?.directUsers ?? []) {
      if (person.userId === null) continue;
      map.set(
        person.userId,
        person.email.length > 0 ? person.email : person.displayName,
      );
    }
    for (const environment of environments.data?.environments ?? []) {
      map.set(environment.environmentId, environment.label);
    }
    return map;
  }, [collaborators.data, environments.data]);

  const inputs: MoveInputs = {
    teamName: target.teamName,
    environmentId: target.environmentId,
    chats,
    sources,
    targets,
    teamHostIds,
    preview: null,
    names,
  };
  return {
    inputs,
    loading:
      chatList.data === undefined ||
      teamHosts === null ||
      sources.some((source) => source.state === "checking") ||
      targets.some((candidate) => candidate.clonePaths === null),
  };
}

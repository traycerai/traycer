import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { wholeChatList } from "@/components/migration-lesson/use-lesson-rows";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useTaskHostsView } from "@/hooks/epic/use-task-hosts-view";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatPowersFacts } from "@/lib/bots-in-tasks/chat-powers";
import { chatPowersIn } from "@/lib/bots-in-tasks/use-chat-powers";
import { isOwnWorkerOrThread } from "@/lib/chat-role-change/supported-changes";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";

/** One that runs an older Traycer lacks the methods, and says nothing. */
const ON_A_COMPUTER_THAT_ANSWERS: ChatPowersFacts = {
  createdHere: false,
  hostRunsOlder: false,
  laneHostRunsOlder: false,
};

/** The computers of the chats that can have a button in the window. */
export function useHostIdsOfOwnChats(epicId: string): readonly string[] {
  const laneHostId = useEpicSessionHostId();
  const mayEdit = isEditableRole(useEpicPermissionRole());
  const isAssistants = useIsAssistantTask(epicId);
  const taskHosts = useTaskHostsView(mayEdit && !isAssistants ? epicId : "");
  const incomplete = useEpicStore(
    (state) => state.chatRecordListWithoutAgents === true,
  );
  const rowHostIds = useEpicStore(
    useShallow((state) => {
      const { allIds, byId } =
        state.chatRecordListWithoutAgents === true
          ? state.chats
          : (wholeChatList(state) ?? EMPTY_CHATS_SLICE);
      const chats = allIds
        .map((id) => byId[id])
        .filter(
          (chat) =>
            isOwnWorkerOrThread(chat) &&
            chatPowersIn(
              state,
              { chatId: chat.id, hostId: chat.hostId },
              laneHostId,
              ON_A_COMPUTER_THAT_ANSWERS,
            ) === "full",
        );
      return [...new Set(chats.flatMap(({ hostId }) => hostId ?? []))];
    }),
  );
  return useMemo(() => {
    if (!mayEdit || isAssistants) return [];
    if (!incomplete || taskHosts.kind !== "hosts") return rowHostIds;
    const ownLive = taskHosts.hosts.flatMap(({ hostId, reach, sandboxEnd }) =>
      reach === "same_principal" && sandboxEnd === null ? [hostId] : [],
    );
    return [...new Set([...rowHostIds, ...ownLive])];
  }, [incomplete, isAssistants, mayEdit, rowHostIds, taskHosts]);
}

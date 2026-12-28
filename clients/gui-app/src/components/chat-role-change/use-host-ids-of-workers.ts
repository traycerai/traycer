import { useShallow } from "zustand/react/shallow";
import { wholeChatList } from "@/components/migration-lesson/use-lesson-rows";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicStore } from "@/hooks/use-epic-store";
import type { ChatPowersFacts } from "@/lib/bots-in-tasks/chat-powers";
import { chatPowersIn } from "@/lib/bots-in-tasks/use-chat-powers";
import { isOwnWorker } from "@/lib/chat-role-change/supported-changes";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import { EMPTY_CHATS_SLICE } from "@/stores/epics/open-epic/types";

/** One that runs an older Traycer lacks the methods, and says nothing. */
const ON_A_COMPUTER_THAT_ANSWERS: ChatPowersFacts = {
  createdHere: false,
  hostRunsOlder: false,
  laneHostRunsOlder: false,
};

/** The computers of the workers that can have a button in the window. */
export function useHostIdsOfWorkers(epicId: string): readonly string[] {
  const laneHostId = useEpicSessionHostId();
  const mayEdit = isEditableRole(useEpicPermissionRole());
  const isAssistants = useIsAssistantTask(epicId);
  const hostIds = useEpicStore(
    useShallow((state) => {
      const { allIds, byId } = wholeChatList(state) ?? EMPTY_CHATS_SLICE;
      const workers = allIds
        .map((id) => byId[id])
        .filter(
          (chat) =>
            isOwnWorker(chat) &&
            chatPowersIn(
              state,
              { chatId: chat.id, hostId: chat.hostId },
              laneHostId,
              ON_A_COMPUTER_THAT_ANSWERS,
            ) === "full",
        );
      return [...new Set(workers.flatMap(({ hostId }) => hostId ?? []))];
    }),
  );
  return mayEdit && !isAssistants ? hostIds : [];
}

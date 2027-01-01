import { chatRow } from "@/components/task-bots/chat-rows";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import { useHasRoleChange } from "@/lib/chat-role-change/supported-changes";
import { workerThreadPlace } from "@/lib/chat-role-change/worker-thread-place";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";

/** The role changes a viewer may make to a worker's chat. */
export interface WorkerRoleChanges {
  /** Whether it can also stand somewhere as a thread. */
  readonly thread: boolean;
  readonly bot: boolean;
}

/**
 * Which roles the viewer may give the chat `chatId` of the open task. None for
 * a chat that is no worker of theirs, or where its computer cannot do it.
 */
export function useWorkerRoleChanges(chatId: string): WorkerRoleChanges {
  const worker = useEpicStore((state) => {
    const chat = chatRow(state.chats.byId, chatId);
    return chat !== null &&
      chat.chatKind === "agent" &&
      chat.ownedByViewer &&
      !chat.pendingMove
      ? chat
      : null;
  });
  const hostId = worker?.hostId ?? null;
  const epicId = useEpicStore((state) => state.epicId);
  const canChange = useHasRoleChange(hostId);
  const powers = useChatRowPowers(chatId, hostId);
  const mayEdit = isEditableRole(useEpicPermissionRole());
  const isAssistants = useIsAssistantTask(epicId);
  const hasThreadPlace = useEpicStore(
    (state) => workerThreadPlace(state, chatId) !== null,
  );
  const bot =
    worker !== null &&
    canChange &&
    powers === "full" &&
    mayEdit &&
    !isAssistants;
  return { thread: bot && hasThreadPlace, bot };
}

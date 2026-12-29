import { wholeChatList } from "@/components/migration-lesson/use-lesson-rows";
import { chatRow } from "@/components/task-bots/chat-rows";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  isOwnWorkerOrThread,
  offeredPlaces,
  useComputerIsOff,
  useLacksRoleChange,
  useSupportedChanges,
  type OfferedPlace,
} from "@/lib/chat-role-change/supported-changes";
import { workerThreadPlace } from "@/lib/chat-role-change/worker-thread-place";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** A chat as the task's list has it, and the computer it is on. */
export interface ChatOnComputer {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
}

export function useChatOnComputer(
  chatId: string | null,
): ChatOnComputer | null {
  const epicId = useEpicStore((state) => state.epicId);
  const chat = useEpicStore((state) =>
    chatId === null ? null : chatRow(state.chats.byId, chatId),
  );
  const hostId = chat?.hostId ?? null;
  return chat === null || hostId === null ? null : { epicId, chat, hostId };
}

/**
 * What the list of the chat offers, `null` where it has no button. Nothing yet
 * for a computer that is off and was not asked before.
 */
export function useOfferedPlaces({
  epicId,
  chat,
  hostId,
}: ChatOnComputer): readonly OfferedPlace[] | null {
  const supported = useSupportedChanges(epicId, hostId);
  const isOff = useComputerIsOff(hostId);
  const lacksChange = useLacksRoleChange(hostId);
  const powers = useChatRowPowers(chat.id, hostId);
  const mayEdit = isEditableRole(useEpicPermissionRole());
  const isAssistants = useIsAssistantTask(epicId);
  const isListWhole = useEpicStore((state) => wholeChatList(state) !== null);
  const hasThreadPlace = useEpicStore(
    (state) => workerThreadPlace(state, chat.id) !== null,
  );
  if (
    chat.chatKind === undefined ||
    !isOwnWorkerOrThread(chat) ||
    powers !== "full" ||
    !mayEdit ||
    isAssistants ||
    // Nothing is sent to a computer that is off, so there it does not matter.
    (!isListWhole && !isOff)
  )
    return null;
  if (supported === null) return isOff && !lacksChange ? [] : null;
  const offered = offeredPlaces(supported, chat.chatKind).filter(
    (place) => place !== "thread" || hasThreadPlace,
  );
  return offered.length === 0 ? null : offered;
}

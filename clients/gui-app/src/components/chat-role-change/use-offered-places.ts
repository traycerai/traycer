import { wholeChatList } from "@/components/migration-lesson/use-lesson-rows";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicStore } from "@/hooks/use-epic-store";
import { useChatRowPowers } from "@/lib/bots-in-tasks/use-chat-powers";
import {
  offeredPlaces,
  useComputerIsOff,
  useLacksRoleChange,
  useSupportedChanges,
  type OfferedPlace,
} from "@/lib/chat-role-change/supported-changes";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

function isOwnWorker(chat: ChatProjection): boolean {
  return (
    chat.chatKind === "agent" &&
    chat.threadOf === undefined &&
    chat.ownedByViewer &&
    chat.archivedAt === null &&
    !chat.pendingMove
  );
}

/**
 * What the list of the chat offers, `null` where it has no button. Nothing yet
 * for a computer that is off and was not asked before.
 */
export function useOfferedPlaces({
  epicId,
  chat,
  hostId,
}: {
  readonly epicId: string;
  readonly chat: ChatProjection;
  readonly hostId: string;
}): readonly OfferedPlace[] | null {
  const supported = useSupportedChanges(epicId, hostId);
  const isOff = useComputerIsOff(hostId);
  const lacksChange = useLacksRoleChange(hostId);
  const powers = useChatRowPowers(chat.id, hostId);
  const mayEdit = isEditableRole(useEpicPermissionRole());
  const isAssistants = useIsAssistantTask(epicId);
  const isListWhole = useEpicStore((state) => wholeChatList(state) !== null);
  if (
    !isOwnWorker(chat) ||
    powers !== "full" ||
    !mayEdit ||
    isAssistants ||
    // Nothing is sent to a computer that is off, so there it does not matter.
    (!isListWhole && !isOff)
  )
    return null;
  if (supported === null) return isOff && !lacksChange ? [] : null;
  // This list has no threads to choose.
  const offered = offeredPlaces(supported, "agent").filter(
    (place) => place !== "thread",
  );
  return offered.length === 0 ? null : offered;
}

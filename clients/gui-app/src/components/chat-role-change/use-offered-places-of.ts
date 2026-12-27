import { useMemo } from "react";
import { wholeChatList } from "@/components/migration-lesson/use-lesson-rows";
import { useIsAssistantTask } from "@/hooks/epic/use-is-assistant-task";
import { useEpicSessionHostId } from "@/hooks/epic/use-epic-session-host-id";
import { useEpicStore } from "@/hooks/use-epic-store";
import {
  chatPowers,
  type ChatPowersFacts,
} from "@/lib/bots-in-tasks/chat-powers";
import {
  offeredPlaces,
  useComputersOff,
  useSupportedChangesOf,
  type OfferedPlace,
} from "@/lib/chat-role-change/supported-changes";
import { isEditableRole } from "@/lib/epic-permissions";
import { useEpicPermissionRole } from "@/lib/epic-selectors";
import type { ChatMigrationResult } from "@/stores/epics/open-epic/runtime/chat-migration-slice";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/** By chat, what its list offers. */
export type OfferedPlaces = ReadonlyMap<string, readonly OfferedPlace[]>;

const NONE: OfferedPlaces = new Map();

/**
 * What the lists of `chats` offer. A chat without a button is not in it. The
 * list is empty for a computer that is off and was not asked before.
 */
export function useOfferedPlacesOf(
  epicId: string,
  chats: readonly ChatProjection[],
): OfferedPlaces {
  const hostIds = useMemo(
    () => [...new Set(chats.flatMap(({ hostId }) => hostId ?? []))],
    [chats],
  );
  const supported = useSupportedChangesOf(epicId, hostIds);
  const off = useComputersOff(hostIds);
  const laneHostId = useEpicSessionHostId();
  const result = useEpicStore((state) => state.chatMigration.result);
  const mayEdit = isEditableRole(useEpicPermissionRole());
  const isAssistants = useIsAssistantTask(epicId);
  const isListWhole = useEpicStore((state) => wholeChatList(state) !== null);
  return useMemo(() => {
    if (!mayEdit || isAssistants) return NONE;
    const placesOf = (chat: ChatProjection): readonly OfferedPlace[] | null => {
      const { hostId, chatKind } = chat;
      if (hostId === null || chatKind === undefined) return null;
      const changes = supported.get(hostId);
      const isOff = off.has(hostId);
      if (
        changes === undefined ||
        // Nothing is sent to a computer that is off, so there it does not
        // matter.
        (!isListWhole && !isOff) ||
        !isOwnBotOrWorker(chat) ||
        !isOpen(chat, laneHostId, result)
      )
        return null;
      if (changes === null) return isOff ? [] : null;
      const offered = offeredPlaces(changes, chatKind);
      return offered.length === 0 ? null : offered;
    };
    return new Map(
      chats.flatMap((chat) => {
        const places = placesOf(chat);
        return places === null ? [] : [[chat.id, places] as const];
      }),
    );
  }, [
    chats,
    isAssistants,
    isListWhole,
    laneHostId,
    mayEdit,
    off,
    result,
    supported,
  ]);
}

function isOwnBotOrWorker(chat: ChatProjection): boolean {
  return (
    chat.chatKind !== "thread" &&
    chat.threadOf === undefined &&
    chat.ownedByViewer &&
    chat.archivedAt === null &&
    !chat.pendingMove
  );
}

/**
 * An older computer lacks the methods, and who made a chat only matters while
 * it has no kind.
 */
const NO_FACTS: ChatPowersFacts = {
  createdHere: false,
  hostRunsOlder: false,
  laneHostRunsOlder: false,
};

function isOpen(
  { id, hostId, userId, chatKind }: ChatProjection,
  laneHostId: string | null,
  result: ChatMigrationResult | null,
): boolean {
  const record = {
    chatId: id,
    ownerUserId: userId,
    chatKind: chatKind ?? null,
    threadOf: null,
  };
  return (
    chatPowers(
      { chatId: id, hostId, record },
      { laneHostId, result },
      NO_FACTS,
    ) === "full"
  );
}

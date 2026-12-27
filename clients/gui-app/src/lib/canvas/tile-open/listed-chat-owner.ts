import { readHostDirectoryEntry } from "@traycer-clients/shared/host-client/host-connection-registry";
import { environmentIdOfTeam } from "@/hooks/environment/use-environment-arms";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/** A chat's address: people's chats can share an id on one computer. */
export interface ChatAddress {
  readonly id: string;
  readonly hostId: string;
}

/**
 * The owner the task's records name for the chat at an address. `null` when
 * they name none, or several: nothing then says whose chat is meant. A record
 * that names no computer is at no address.
 */
export function recordedChatOwner(
  state: Pick<OpenEpicState, "chats" | "chatRecordRefs">,
  chat: ChatAddress,
): string | null {
  const owners = new Set<string>();
  if (Object.hasOwn(state.chats.byId, chat.id)) {
    const { hostId, userId } = state.chats.byId[chat.id];
    if (hostId === chat.hostId && userId !== null) owners.add(userId);
  }
  for (const ref of Object.values(state.chatRecordRefs.byKey)) {
    if (ref.chatId === chat.id && ref.hostId === chat.hostId)
      owners.add(ref.ownerUserId);
  }
  const [owner] = owners;
  return owners.size === 1 ? owner : null;
}

/**
 * {@link recordedChatOwner} in the open task, for an opener that holds a chat's
 * address and no row of it. `null` for an artifact.
 */
export function listedChatOwner(
  taskId: string,
  chat: ChatAddress,
): string | null {
  const session = getOpenEpicRegistry().peek(taskId);
  return session === null
    ? null
    : recordedChatOwner(session.store.getState(), chat);
}

/**
 * Whose chat a row on the computer `hostId` names. A team's computer keeps its
 * chats in the team's name, but the member who makes one has a row under their
 * own until the team's is in: a person named there stands for the team. `null`
 * while the team's environment is not known.
 */
export function chatOwnerOnComputer(
  ownerUserId: string | null,
  hostId: string,
): string | null {
  if (ownerUserId === null || ownerUserId.startsWith("env_"))
    return ownerUserId;
  const computerOwner = readHostDirectoryEntry(hostId)?.owner;
  return computerOwner?.kind === "team"
    ? environmentIdOfTeam(computerOwner.id)
    : ownerUserId;
}

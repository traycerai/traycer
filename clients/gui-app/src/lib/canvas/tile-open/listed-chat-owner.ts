import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";

/**
 * The owner on the row the open task lists for the chat at `chat`'s address,
 * for an opener that shows that row and holds its id alone. `null` for an
 * artifact, and where the listed chat of this id is on another computer.
 */
export function listedChatOwner(
  taskId: string,
  chat: { readonly id: string; readonly hostId: string },
): string | null {
  const byId = getOpenEpicRegistry().peek(taskId)?.store.getState().chats.byId;
  if (byId === undefined || !Object.hasOwn(byId, chat.id)) return null;
  const { hostId, userId } = byId[chat.id];
  return hostId === null || hostId === chat.hostId ? userId : null;
}

import { chatRow, taskChatRole } from "@/components/task-bots/chat-rows";
import { UNKNOWN_HOST_PLACEHOLDER } from "@/lib/host/constants";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * The chat a surface names. A live chat is `ownerUserId: null`; a published
 * copy names the person who published it. `hostId` is the host that serves
 * the chat, or `null` where the surface does not know it; an empty id or the
 * no-host placeholder counts as not knowing it.
 */
export interface TaskChatTabIdentity {
  readonly chatId: string;
  readonly ownerUserId: string | null;
  readonly hostId: string | null;
}

/**
 * The mark a chat of a task wears: the thread mark, the bot's own mascot, or
 * the worker mark. Only a bot wears a mascot.
 */
export type TaskChatMarkKind = "thread" | "bot" | "agent";

/** The parts of an open task the decider reads. */
export type TaskChatMarkState = Pick<
  OpenEpicState,
  "chats" | "artifacts" | "deletedArtifacts" | "chatMigration"
>;

/**
 * Which mark a chat of a task wears wherever it is named: a tab, a list row,
 * a mention, a drag chip. Every surface asks this one function, so a chat
 * wears the same mark everywhere; the components that draw it are
 * `TaskChatMark` (lists and chips) and `TaskChatTabIcon` (tabs, with the live
 * status), both in `task-chat-mark-icon.tsx`.
 *
 * The chat's role in the task decides, as the task panel lists it: a bot by
 * its stated kind or by having no parent, archived or not, wears its own
 * mascot, whoever owns it; a thread the thread mark; an agent, by its stated
 * kind or by its place under another chat of the task, the worker mark.
 *
 * A chat is drawn only from its own record. A row under the same id on
 * another host than the one the surface names (a chat cloned to another
 * host keeps its id), or, for a published copy, written by someone else (the
 * viewer's own chat it was forked from), is another chat, and gives `null`.
 *
 * Anything else is `null`, the surface's ordinary icon and never a mascot: a
 * row not loaded, an artifact's chat, a chat whose parent the task has not
 * shown yet, a terminal agent still moving into a chat.
 *
 * The one place a chat is shown with another chat's mark is an empty
 * thread's start, which wears its bot's mascot to say whose thread it is.
 */
export function taskChatMarkKind(
  state: TaskChatMarkState,
  chat: TaskChatTabIdentity,
): TaskChatMarkKind | null {
  const record = chatRow(state.chats.byId, chat.chatId);
  if (record === null) return null;
  if (!sameTaskChatHost(chat.hostId, record.hostId)) {
    return null;
  }
  if (chat.ownerUserId !== null && record.userId !== chat.ownerUserId) {
    return null;
  }
  const role = taskChatRole(state, chat.chatId);
  return role === "bot" || role === "thread" || role === "agent" ? role : null;
}

/**
 * Whether a surface's host id and a chat record's host id can describe the
 * same chat: unknown or placeholder ids on either side do not conflict, while
 * two distinct known hosts name separate clones.
 */
export function sameTaskChatHost(
  surfaceHostId: string | null,
  recordHostId: string | null,
): boolean {
  const surfaceHost = knownHost(surfaceHostId);
  const recordHost = knownHost(recordHostId);
  return (
    surfaceHost === null || recordHost === null || recordHost === surfaceHost
  );
}

/**
 * A host id that names a host, or `null`: a tile with no host carries a
 * placeholder, and a published copy saved without its owner's host an empty
 * string; neither can show a chat is another chat.
 */
function knownHost(hostId: string | null): string | null {
  if (hostId === null || hostId.length === 0) return null;
  return hostId === UNKNOWN_HOST_PLACEHOLDER ? null : hostId;
}

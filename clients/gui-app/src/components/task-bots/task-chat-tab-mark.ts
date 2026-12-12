import { threadParentId } from "@/components/task-bots/chat-rows";
import type { TaskChatRole } from "@/lib/bots-in-tasks";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The chat a tab shows, as the tab itself names it. A live chat tab is the
 * viewer's own chat (`ownerUserId: null`); a published copy names its owner.
 */
export interface TaskChatTabIdentity {
  readonly chatId: string;
  readonly ownerUserId: string | null;
}

/**
 * A chat tab's mark: the thread mark, the bot's own mascot, or the worker
 * mark over the chat's live status. Only a bot wears a mascot.
 */
export type TaskChatTabMark = "thread" | "bot" | "agent";

/**
 * What a chat tab wears, from the record the tab names:
 *
 * - a stated `thread`, or no stated kind and a `threadOf`: the thread mark;
 * - a stated `bot`: the bot's own mascot, even with a legacy `threadOf`, since
 *   a stated kind wins over lineage;
 * - a stated `agent`: the worker mark;
 * - anything else, `null`.
 *
 * The task's store holds only the viewer's own rows. A live tab takes the
 * row under its id; a published tab takes it only when the row's owner is
 * the tab's, so a collaborator's published copy keeps its existing icon until
 * the store can hold other people's rows. No row (not loaded yet, or not
 * served to this viewer) is `null` too, until the row arrives.
 */
export function taskChatTabMark(
  record: ChatProjection | null,
  ownerUserId: string | null,
): TaskChatTabMark | null {
  if (record === null) return null;
  if (ownerUserId === null && !record.ownedByViewer) return null;
  if (ownerUserId !== null && record.userId !== ownerUserId) return null;
  if (record.chatKind === "thread") return "thread";
  if (record.chatKind === undefined && threadParentId(record) !== null) {
    return "thread";
  }
  return record.chatKind ?? null;
}

/**
 * What a chat tab wears in a surface. The stated mark decides first; then a
 * chat the task reads as an agent (`role`, by stated kind or by position)
 * wears the worker mark in every surface. `lineage` is whether the surface
 * gives a chat it holds as a bot's or a thread's a face by its role, for a
 * row that states no kind or that the stated mark does not read: the thread
 * mark for a thread, the mascot for a bot. Anything else, a row not loaded
 * included, is `null`: the surface's ordinary icon, never a mascot.
 */
export function taskChatTabFace(input: {
  readonly record: ChatProjection | null;
  readonly ownerUserId: string | null;
  readonly role: TaskChatRole | null;
  readonly lineage: boolean;
}): TaskChatTabMark | null {
  const stated = taskChatTabMark(input.record, input.ownerUserId);
  if (stated !== null) return stated;
  if (input.role === "agent") return "agent";
  if (!input.lineage) return null;
  return input.role === "bot" || input.role === "thread" ? input.role : null;
}

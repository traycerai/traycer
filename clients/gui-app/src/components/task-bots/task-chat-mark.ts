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
 * The mark a chat of a task wears: the thread mark, the bot's own mascot, or
 * the worker mark. Only a bot wears a mascot.
 */
export type TaskChatMarkKind = "thread" | "bot" | "agent";

/**
 * Which mark a chat of a task wears wherever it is named: a tab, a list row,
 * a mention, a drag chip. One decider for every surface; the component that
 * draws it is `TaskChatMark` (list rows) or `TaskChatTabIcon` (tabs, with the
 * live status), both in `task-chat-mark-icon.tsx`.
 *
 * - The record's stated kind decides first, read only from a row the viewer
 *   may read it from: a live tab (`ownerUserId: null`) takes a row the viewer
 *   owns, a published copy only a row its owner wrote. A stated `thread`, or
 *   no stated kind and a `threadOf`, is the thread mark; a stated `bot` the
 *   mascot, even with a legacy `threadOf`; a stated `agent` the worker mark.
 * - Then a chat the task reads as an agent (`role`, by stated kind or by its
 *   place under another chat of the task) is the worker mark, everywhere.
 * - Then, only where `lineage` is true (the surface lists the task's bots and
 *   threads), the role decides the thread mark or the mascot.
 * - Anything else is `null`, the surface's ordinary icon and never a mascot:
 *   a row not loaded, an artifact's chat, a parent not in the task yet.
 *
 * The one place a chat is shown with another chat's mark is an empty
 * thread's start, which wears its bot's mascot to say whose thread it is.
 */
export function taskChatMarkKind(input: {
  readonly record: ChatProjection | null;
  readonly ownerUserId: string | null;
  readonly role: TaskChatRole | null;
  readonly lineage: boolean;
}): TaskChatMarkKind | null {
  const stated = statedMark(input.record, input.ownerUserId);
  if (stated !== null) return stated;
  if (input.role === "agent") return "agent";
  if (!input.lineage) return null;
  return input.role === "bot" || input.role === "thread" ? input.role : null;
}

function statedMark(
  record: ChatProjection | null,
  ownerUserId: string | null,
): TaskChatMarkKind | null {
  if (record === null) return null;
  if (ownerUserId === null && !record.ownedByViewer) return null;
  if (ownerUserId !== null && record.userId !== ownerUserId) return null;
  if (record.chatKind === "thread") return "thread";
  if (record.chatKind === undefined && threadParentId(record) !== null) {
    return "thread";
  }
  return record.chatKind ?? null;
}

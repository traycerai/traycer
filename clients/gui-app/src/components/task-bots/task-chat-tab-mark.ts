import { threadParentId } from "@/components/task-bots/chat-rows";
import type { ChatProjection } from "@/stores/epics/open-epic/types";

/**
 * The chat a tab shows, as the tab itself names it. A live chat tab is the
 * viewer's own chat (`ownerUserId: null`); a published copy names its owner.
 */
export interface TaskChatTabIdentity {
  readonly chatId: string;
  readonly ownerUserId: string | null;
}

export type TaskChatTabMark = "thread" | "bot";

/**
 * What a chat tab wears, from the record the tab names:
 *
 * - a stated `thread`, or no stated kind and a `threadOf`: the thread mark;
 * - a stated `bot`: the bot's own mascot, even with a legacy `threadOf`, since
 *   a stated kind wins over lineage;
 * - anything else, `null`: the tab keeps its existing icon.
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
  return record.chatKind === "bot" ? "bot" : null;
}

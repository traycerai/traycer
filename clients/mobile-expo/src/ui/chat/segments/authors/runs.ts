import { isCourierLine } from "@/components/courier/courier-lines";
import { courierLineOpensRun } from "@/components/courier/courier-transcript-projection";
import {
  isOldHistoryRow,
  type OldHistoryCut,
} from "@/lib/chat/old-history-cut";
import type { ChatMessage } from "@/stores/composer/chat-store";
import type { ListItem } from "../items";

/** Whether somebody other than the viewer wrote this in their own name. */
export function isOtherPerson(
  message: ChatMessage,
  viewerUserId: string,
): boolean {
  const { slackMessage, senderUserId } = message;
  return slackMessage === undefined
    ? senderUserId !== undefined
    : slackMessage.author.traycerUserId !== viewerUserId;
}

/** Past the older conversation, which shows no faces. Its turns end on a message. */
export function withFaces(
  items: readonly ListItem[],
  cut: OldHistoryCut | null,
): readonly ListItem[] {
  if (cut === null) return items;
  const old = items.findLastIndex(
    (item) => "message" in item && isOldHistoryRow(cut, item.message),
  );
  return items.slice(old + 1);
}

export function hasOtherPerson(
  items: readonly ListItem[],
  viewerUserId: string,
): boolean {
  return items.some(
    (item) =>
      item.kind === "person" && isOtherPerson(item.message, viewerUserId),
  );
}

/**
 * Who each item is from, by its key, for the items that stand beside a face:
 * another person's, and the bot's. The bot's face shows where its run opens.
 */
export type Authors = ReadonlyMap<string, "person" | "bot" | "bot-opens">;

export function authorsOf(
  items: readonly ListItem[],
  viewerUserId: string,
): Authors {
  const authors = new Map<string, "person" | "bot" | "bot-opens">();
  let running = false;
  /** The turn whose lines came last, and the one that last said something. */
  let lined: string | null = null;
  let said: string | null = null;
  for (const item of items) {
    if (item.kind === "setup") continue;
    // A turn of nothing but lines stands between two runs.
    if (lined !== null && lined !== said && lined !== item.rowId)
      running = false;
    if (item.kind === "card" && isCourierLine(item.segment)) {
      if (courierLineOpensRun(item.segment)) running = false;
      lined = item.rowId;
      continue;
    }
    if (
      item.kind !== "reply" &&
      (item.kind !== "card" || item.segment.kind === "setup-card")
    ) {
      running = false;
      if (item.kind === "person" && isOtherPerson(item.message, viewerUserId))
        authors.set(item.key, "person");
      continue;
    }
    authors.set(item.key, running ? "bot" : "bot-opens");
    running = true;
    lined = null;
    said = item.rowId;
  }
  return authors;
}

export function sameAuthors(a: Authors | null, b: Authors | null): boolean {
  if (a === null || b === null) return a === b;
  if (a.size !== b.size) return false;
  for (const [key, author] of a) if (b.get(key) !== author) return false;
  return true;
}

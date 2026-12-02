import { chatRecordKey } from "./chat-record-head";

// Beside the record table, keyed by owner and chat like the starters, so two
// owners' chats under one storage id keep their own values. A snapshot
// restates every value: a row it omits, or sends without the field (a host
// before `epic.listChatRecords@1.7`), keeps none. A stream upsert restates its
// own row's; a removal drops it.

export interface ChatRecordPublicIdRow {
  readonly ownerUserId: string;
  readonly chatId: string;
  readonly publicId?: string | null | undefined;
}

export const EMPTY_CHAT_RECORD_PUBLIC_IDS: Readonly<
  Record<string, string | null>
> = Object.freeze({});

/** The values a snapshot states, replacing every held one. Identity-preserving when nothing moved. */
export function chatRecordPublicIdsFromSnapshot(
  held: Readonly<Record<string, string | null>>,
  rows: Iterable<ChatRecordPublicIdRow>,
): Readonly<Record<string, string | null>> {
  const next: Record<string, string | null> = {};
  for (const row of rows) {
    if (row.publicId === undefined) continue;
    next[chatRecordKey(row.ownerUserId, row.chatId)] = row.publicId;
  }
  const heldKeys = Object.keys(held);
  const nextKeys = Object.keys(next);
  const unchanged =
    heldKeys.length === nextKeys.length &&
    nextKeys.every(
      (key) => Object.hasOwn(held, key) && held[key] === next[key],
    );
  return unchanged ? held : next;
}

/** A stream upsert's own row. A row without the field (an older minor) leaves the held value. */
export function applyChatRecordPublicIdUpsert(
  held: Readonly<Record<string, string | null>>,
  row: ChatRecordPublicIdRow,
): Readonly<Record<string, string | null>> {
  if (row.publicId === undefined) return held;
  const key = chatRecordKey(row.ownerUserId, row.chatId);
  if (Object.hasOwn(held, key) && held[key] === row.publicId) return held;
  return { ...held, [key]: row.publicId };
}

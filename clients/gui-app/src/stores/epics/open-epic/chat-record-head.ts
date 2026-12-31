import type {
  ChatRecordHeadStamp,
  ChatRecordWatermark,
} from "@traycer/protocol/host/epic/chat-records";

/**
 * The chat record's TWO independently ordered facts, and why the head is a
 * plane of its own rather than a field on the retained record row.
 *
 * A record row carries metadata (title, parent, archive state, ...) ordered by
 * `revision` - the owner host's projection counter - and, since
 * `epic.listChatRecords@1.2` / `host.chatRecords.subscribe@1.3`, the chat's
 * cloud publication `head`, ordered by its own server-monotonic `publishedAt`.
 * The two are written by two independent queues on the owner host (the
 * metadata outbox and the chat publisher), so a row can legitimately arrive
 * with a NEWER head at an UNCHANGED revision (a turn was published and nothing
 * was renamed) or a newer revision carrying an OLDER head (a rename landed
 * before a slower publication committed).
 *
 * ## Why this is not merged into the record table
 *
 * The record table's guard is `revision`-only and deliberately so: `runtime/
 * record-table.ts` accepts or rejects a WHOLE row on a strictly-exceeds test,
 * which is what makes replayed, reordered and duplicated deltas harmless with
 * no merge logic anywhere. A head-only delta arrives at an UNCHANGED revision
 * and is correctly dropped by that guard - correctly, because nothing about
 * the row's metadata is newer.
 *
 * Teaching that table a second ordering fact would mean a per-field merge in
 * the shared algorithm. So the head rides beside it instead: its own table, its own ordering
 * fact, fed from the same two inputs (the list answer and the stream delta) at
 * the seams where both are already in hand on the main thread. The record
 * table never sees `head`, and its rules are untouched.
 *
 * ## A head is never cleared by a row without one
 *
 * `head` is optional AND nullable on the wire, and neither absence retracts a
 * held stamp. Absent is an older peer's row (`@1.0`/`@1.1` list, `@1.0`-`@1.2`
 * stream) that never carried the field; `null` is a host's "no publication to
 * point at". A held stamp proves a publication happened, and a publication is
 * never undone short of the chat's removal - which arrives as a `remove` frame
 * and drops the entry outright. Letting a metadata-only row clear the head
 * would send the tile back to its unkeyed read every time a rename raced a
 * publication, for nothing.
 */

/** ASCII unit separator - a control character no id can contain. */
const KEY_SEPARATOR = "\u001f";

/**
 * The record identity, `(ownerUserId, originHostId, chatId)`, as one map key.
 *
 * `chatId` is host-minted, so two users or two hosts can legitimately hold the
 * same one under a task.
 */
export function chatRecordKey(
  ownerUserId: string,
  originHostId: string,
  chatId: string,
): string {
  return `${ownerUserId}${KEY_SEPARATOR}${originHostId}${KEY_SEPARATOR}${chatId}`;
}

export interface ParsedChatRecordKey {
  readonly ownerUserId: string;
  readonly hostId: string;
  readonly chatId: string;
}

/** Reverses {@link chatRecordKey}, returning `null` for malformed keys. */
export function parseChatRecordKey(key: string): ParsedChatRecordKey | null {
  const parts = key.split(KEY_SEPARATOR);
  if (parts.length !== 3) return null;
  const [ownerUserId, hostId, chatId] = parts;
  if (ownerUserId.length === 0 || hostId.length === 0 || chatId.length === 0) {
    return null;
  }
  return { ownerUserId, hostId, chatId };
}

/**
 * The rank a transfer watermark orders copies of one chat identity by.
 * `"unstated"` (a replica stored before watermarks) ranks below every stated
 * owner epoch.
 */
export function chatRecordWatermarkRank(
  watermark: ChatRecordWatermark,
): number {
  return watermark === "unstated" ? -1 : watermark;
}

export const EMPTY_CHAT_RECORD_HEADS: Readonly<
  Record<string, ChatRecordHeadStamp>
> = Object.freeze({});

export function chatRecordHeadStampsEq(
  a: ChatRecordHeadStamp,
  b: ChatRecordHeadStamp,
): boolean {
  return (
    a === b ||
    (a.headSha256 === b.headSha256 &&
      a.publishedAt === b.publishedAt &&
      a.throughRecordSeq === b.throughRecordSeq)
  );
}

/**
 * Whether two head tables say the same thing, entry for entry - the change
 * gate that keeps a poll re-serving unchanged rows from publishing a new table
 * identity.
 */
export function chatRecordHeadsEq(
  a: Readonly<Record<string, ChatRecordHeadStamp>>,
  b: Readonly<Record<string, ChatRecordHeadStamp>>,
): boolean {
  if (a === b) return true;
  const aKeys = Object.keys(a);
  if (aKeys.length !== Object.keys(b).length) return false;
  return aKeys.every(
    (key) => Object.hasOwn(b, key) && chatRecordHeadStampsEq(a[key], b[key]),
  );
}

interface ChatRecordBatch<T> {
  read(key: string): T | undefined;
  write(key: string, value: T | undefined): void;
  result(): Readonly<Record<string, T>>;
}

/** All writes in a batch, including transfer resets, share one lazy copy. */
export function chatRecordBatch<T>(
  held: Readonly<Record<string, T>>,
): ChatRecordBatch<T> {
  let next: Record<string, T> | null = null;
  function read(key: string): T | undefined {
    const current = next ?? held;
    return Object.hasOwn(current, key) ? current[key] : undefined;
  }
  return {
    read,
    write(key: string, value: T | undefined): void {
      if (read(key) === value) return;
      next ??= { ...held };
      if (value === undefined) delete next[key];
      else next[key] = value;
    },
    result(): Readonly<Record<string, T>> {
      return next ?? held;
    },
  };
}

/**
 * The table with `key` dropped, or the SAME table when it held none. Serves
 * every plane keyed by {@link chatRecordKey}.
 */
export function dropChatRecordEntry<T>(
  held: Readonly<Record<string, T>>,
  key: string,
): Readonly<Record<string, T>> {
  if (!Object.hasOwn(held, key)) return held;
  const { [key]: _dropped, ...next } = held;
  return next;
}

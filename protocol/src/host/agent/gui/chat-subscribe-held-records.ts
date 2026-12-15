import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";

/**
 * The line on which a `loadRange` may declare the records its client holds,
 * and a `range` answer carries record tags and leaves out declared records
 * that have not changed. The rules are on `TRANSCRIPT_RANGE_HELD_RECORDS_MAX`
 * in `subscribe-windowed.ts`.
 */
export const CHAT_SUBSCRIBE_HELD_RECORDS_MINOR = 60;

/** Whether a client may send `held` on this connection's `loadRange`. */
export function chatSubscribeSupportsHeldRecords(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_HELD_RECORDS_MINOR
  );
}

import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import { chatRecordKey } from "./chat-record-head";

// Beside the record table, not on `ChatProjection`, like the starter rows: it
// is read only to seed a settings-less chat's composer. Unlike the starter,
// the host clears it (the first send commits settings), so a row carrying
// `null` retracts it; a row without the key says nothing.

export interface ChatRecordInitialPermissionModeRow {
  readonly ownerUserId: string;
  readonly originHostId: string;
  readonly chatId: string;
  readonly initialPermissionMode?: PermissionMode | null | undefined;
}

export const EMPTY_CHAT_RECORD_INITIAL_PERMISSION_MODES: Readonly<
  Record<string, PermissionMode>
> = Object.freeze({});

/** Identity-preserving when no row changes what is held. */
export function applyChatRecordInitialPermissionModeRows(
  held: Readonly<Record<string, PermissionMode>>,
  rows: Iterable<ChatRecordInitialPermissionModeRow>,
): Readonly<Record<string, PermissionMode>> {
  let next: Record<string, PermissionMode> | null = null;
  for (const row of rows) {
    const mode = row.initialPermissionMode;
    if (mode === undefined) continue;
    const key = chatRecordKey(row.ownerUserId, row.originHostId, row.chatId);
    const current = next ?? held;
    const has = Object.hasOwn(current, key);
    if (mode === null) {
      if (!has) continue;
      next ??= { ...held };
      delete next[key];
      continue;
    }
    if (has && current[key] === mode) continue;
    next ??= { ...held };
    next[key] = mode;
  }
  return next ?? held;
}

import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";

// Beside the record table, not on `ChatProjection`, like the starter rows: it
// is read only to seed a settings-less chat's composer. Unlike the starter,
// the host clears it (the first send commits settings), so a row carrying
// `null` retracts it; a row without the key says nothing.

export const EMPTY_CHAT_RECORD_INITIAL_PERMISSION_MODES: Readonly<
  Record<string, PermissionMode>
> = Object.freeze({});

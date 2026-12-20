// Beside the record table, not on `ChatProjection`: the projection is filtered to the
// signed-in owner, and a team computer's chat is the team's. The host never patches
// the field, so a row without it retracts nothing; only the chat's removal does.

export const EMPTY_CHAT_RECORD_STARTERS: Readonly<Record<string, string>> =
  Object.freeze({});

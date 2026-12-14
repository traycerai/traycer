/**
 * Where a chat's draft lives: its task and its chat. A chat id alone names no
 * one chat - hosts mint chat ids, and two tasks can each hold a chat with the
 * same id - so every draft store, and every map that follows one chat's
 * draft, keys by both.
 */
export interface ChatDraftAddress {
  readonly epicId: string;
  readonly chatId: string;
  /** Set by the freshly authorized composer. Only use a separate device
   * slot when the ordinary row cannot be attributed to this destination. */
  readonly destination?: { readonly id: string; readonly isolated: boolean };
}

/**
 * Both parts are percent-encoded. A separate device slot has an additional
 * separator so ordinary inventory and mirror readers never pick it up.
 */
export function chatDraftKey(address: ChatDraftAddress): string {
  const key = `${encodeURIComponent(address.epicId)}:${encodeURIComponent(address.chatId)}`;
  return address.destination?.isolated
    ? `${key}:${address.destination.id}`
    : key;
}

/**
 * The key a draft at `address` is written under, or `null` when the address
 * names no task or no chat. `chatDraftAddressFromKey` reads such a key as
 * nothing, so a row saved under it would vanish on the next load: every draft
 * store refuses the write instead.
 */
export function writableChatDraftKey(address: ChatDraftAddress): string | null {
  return address.epicId.length > 0 && address.chatId.length > 0
    ? chatDraftKey(address)
    : null;
}

/** The address `chatDraftKey` encoded, or `null` for a key it did not make. */
export function chatDraftAddressFromKey(key: string): ChatDraftAddress | null {
  const separator = key.indexOf(":");
  if (separator <= 0 || separator !== key.lastIndexOf(":")) return null;
  try {
    const epicId = decodeURIComponent(key.slice(0, separator));
    const chatId = decodeURIComponent(key.slice(separator + 1));
    return epicId.length > 0 && chatId.length > 0 ? { epicId, chatId } : null;
  } catch {
    return null;
  }
}

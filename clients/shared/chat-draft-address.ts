/**
 * Where a chat's draft lives: its task and its chat. A chat id alone names no
 * one chat - hosts mint chat ids, and two tasks can each hold a chat with the
 * same id - so every draft store, and every map that follows one chat's
 * draft, keys by both.
 */
export interface ChatDraftAddress {
  readonly epicId: string;
  readonly chatId: string;
}

/**
 * The map and storage key for `address`. Both parts are percent-encoded, so
 * the one `:` is the separator and `chatDraftAddressFromKey` reads it back.
 */
export function chatDraftKey(address: ChatDraftAddress): string {
  return `${encodeURIComponent(address.epicId)}:${encodeURIComponent(address.chatId)}`;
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

/** Account-owned entries use a key the released two-part decoder cannot read. */
export function scopedComposerDraftKey(accountId: string, key: string): string {
  return `acct:${encodeURIComponent(accountId)}:${key}`;
}

export function splitComposerDraftStorageKey(key: string): {
  readonly accountId: string | null;
  readonly key: string;
} {
  const old = key.startsWith("acct\u0000");
  if (!old && !key.startsWith("acct:")) return { accountId: null, key };
  const separator = key.indexOf(old ? "\u0000" : ":", 5);
  if (separator < 0) return { accountId: null, key };
  try {
    const accountId = decodeURIComponent(key.slice(5, separator));
    return accountId.length === 0
      ? { accountId: null, key }
      : { accountId, key: key.slice(separator + 1) };
  } catch {
    return { accountId: null, key };
  }
}

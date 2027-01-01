/**
 * Durable cache writes check tombstones to prevent a close sweep or later
 * commit from restoring state while a key is fenced. Chat deletion fences
 * an exact key and epic access loss a prefix. A mount clears both separately
 * because clearing the exact key leaves the prefix intact.
 *
 * A successful delete sets the tombstone. If a tile remounts before that
 * reply, it can clear the key too early and leave writes blocked until
 * the key is cleared or pruned.
 *
 * FIFO pruning bounds storage and the prefix scan on each write. Protect
 * every prefix in the current access-loss batch until the canvas sweep
 * runs. Prune only older entries even if the batch exceeds the limit.
 */
const TOMBSTONE_LIMIT = 500;

const tombstonedChatKeys = new Set<string>();
const tombstonedEpicPrefixes = new Set<string>();

function pruneTombstonedChatKeys(): void {
  while (tombstonedChatKeys.size > TOMBSTONE_LIMIT) {
    const oldest = tombstonedChatKeys.values().next().value;
    if (typeof oldest !== "string") return;
    tombstonedChatKeys.delete(oldest);
  }
}

function pruneTombstonedEpicPrefixes(
  protectedPrefixes: ReadonlySet<string>,
): void {
  if (tombstonedEpicPrefixes.size <= TOMBSTONE_LIMIT) return;
  for (const prefix of tombstonedEpicPrefixes) {
    if (tombstonedEpicPrefixes.size <= TOMBSTONE_LIMIT) return;
    if (protectedPrefixes.has(prefix)) continue;
    tombstonedEpicPrefixes.delete(prefix);
  }
}

export function tombstoneChatKey(chatKey: string): void {
  tombstonedChatKeys.add(chatKey);
  pruneTombstonedChatKeys();
}

export function tombstoneEpicPrefix(epicKeyPrefix: string): void {
  tombstoneEpicPrefixes([epicKeyPrefix]);
}

/** Batch form of `tombstoneEpicPrefix` - tombstones every prefix in
 *  `epicKeyPrefixes` as one atomic add, so pruning back to the cap never
 *  evicts a prefix from THIS batch to make room for another one in it. */
export function tombstoneEpicPrefixes(
  epicKeyPrefixes: ReadonlyArray<string>,
): void {
  const batch = new Set(epicKeyPrefixes);
  for (const prefix of batch) tombstonedEpicPrefixes.add(prefix);
  pruneTombstonedEpicPrefixes(batch);
}

export function isChatKeyTombstoned(chatKey: string): boolean {
  if (tombstonedChatKeys.has(chatKey)) return true;
  for (const prefix of tombstonedEpicPrefixes) {
    if (chatKey.startsWith(prefix)) return true;
  }
  return false;
}

export function clearChatKeyTombstone(chatKey: string): void {
  tombstonedChatKeys.delete(chatKey);
}

export function clearEpicPrefixTombstone(epicId: string): void {
  tombstonedEpicPrefixes.delete(`${epicId}:`);
}

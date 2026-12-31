/**
 * Durable writes check tombstones so a close sweep or later commit cannot
 * restore deleted state. Chat deletion fences an exact key. Epic access
 * loss fences a prefix. Mounting a chat signals renewed access and clears
 * both separately, since clearing the exact key leaves the prefix intact.
 *
 * A delete takes effect here on host success. A tile reopened before the
 * reply may clear its key too early, leaving writes blocked after the reply.
 * We accept this race because ChatTile can mount ChatMessages only while
 * the local chats.byId projection still shows the chat. Closing that gap
 * would require changing delete ordering or document sync.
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

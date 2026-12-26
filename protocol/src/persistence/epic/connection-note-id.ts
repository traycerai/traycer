const PREFIX = "connection-note:";

/**
 * The id of a message that tells a bot what became of the connection it hears
 * a service through. It names that connection: a chat's index holds its rows'
 * ids alone, and the newest of a connection's notes is the one with a card.
 */
export function connectionNoteId(
  connection: string,
  deliveryId: string,
): string {
  return `${PREFIX}${connection}:${deliveryId}`;
}

/** The connection a message's id names, null for any other message. */
export function connectionOfNote(messageId: string): string | null {
  if (!messageId.startsWith(PREFIX)) return null;
  const end = messageId.indexOf(":", PREFIX.length);
  return end <= PREFIX.length ? null : messageId.slice(PREFIX.length, end);
}

/** Whose chat a computer's copy is asked for: people's chats can share an id. */
export interface ExpectedReplicaOwner {
  readonly userId: string;
  /** Empty where it is not known: an older saved tab names no computer. */
  readonly hostId: string;
}

/**
 * Whether the copy a computer answered with is of the chat asked for. The
 * computer that owns the chat is compared only where it is known.
 */
export function isReplicaOfChat(
  replica: {
    readonly chatId: string;
    readonly userId: string;
    readonly hostId: string;
  },
  chatId: string,
  expected: ExpectedReplicaOwner,
): boolean {
  return (
    replica.chatId === chatId &&
    replica.userId === expected.userId &&
    (expected.hostId === "" || replica.hostId === expected.hostId)
  );
}

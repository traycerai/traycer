/** Whose chat a computer's copy is asked for: people's chats can share an id. */
export interface ExpectedReplicaOwner {
  readonly userId: string;
  /** Empty in an older saved tab, which names no computer and so no chat. */
  readonly hostId: string;
}

/**
 * Whether the copy a computer answered with is of the chat asked for, of the
 * same person's chat on another computer, or of some other chat.
 */
export function replicaStanding(
  replica: {
    readonly chatId: string;
    readonly userId: string;
    readonly hostId: string;
  },
  chatId: string,
  expected: ExpectedReplicaOwner,
): "same" | "another-computers" | "another-chats" {
  if (replica.chatId !== chatId || replica.userId !== expected.userId)
    return "another-chats";
  return replica.hostId === expected.hostId ? "same" : "another-computers";
}

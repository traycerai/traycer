/**
 * The environment key is an injected chat subject. Production reads the
 * computer the chat is on and does not cache that placement here.
 * Connector lists use the shared environment services cache.
 * A block id is unique only within its chat.
 */
export const connectorProposalQueryKeys = {
  environment: (subject: {
    readonly taskId: string;
    readonly chatId: string;
    readonly ownerUserId: string | null;
  }) =>
    [
      "connector-proposal",
      "environment",
      subject.taskId,
      subject.chatId,
      subject.ownerUserId,
    ] as const,
};

export const connectorProposalMutationKeys = {
  dismiss: (subject: {
    readonly hostId: string;
    readonly epicId: string;
    readonly chatId: string;
    readonly blockId: string;
  }) =>
    [
      "chat.connectorProposal",
      subject.hostId,
      subject.epicId,
      subject.chatId,
      subject.blockId,
    ] as const,
};

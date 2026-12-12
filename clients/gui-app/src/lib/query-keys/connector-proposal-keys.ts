/**
 * Reads and the dismiss write for a connector proposal card.
 * The environment key is an injected chat subject. Production reads the
 * computer the chat is on and does not cache that placement here.
 * The services key is that computer's environment and the viewer whose
 * sign-in sent the read. The read appends the sign-in era. A block id is
 * unique only within its chat.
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
  services: (subject: {
    readonly environmentId: string;
    readonly viewerId: string;
  }) =>
    [
      "connector-proposal",
      "services",
      subject.environmentId,
      subject.viewerId,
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

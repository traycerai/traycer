/**
 * Reads and the dismiss write for a connector proposal card.
 * The environment key is the chat subject, never an inferred environment.
 * The services key is the environment the resolver returned and the viewer
 * whose sign-in sent the read. A block id is unique only within its chat.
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

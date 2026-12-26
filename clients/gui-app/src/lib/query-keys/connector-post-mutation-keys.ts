/** A block id is unique only within its chat. */
export const connectorPostMutationKeys = {
  press: (subject: {
    readonly hostId: string;
    readonly epicId: string;
    readonly chatId: string;
    readonly blockId: string;
  }) =>
    [
      "chat.connectorPost",
      subject.hostId,
      subject.epicId,
      subject.chatId,
      subject.blockId,
    ] as const,
};

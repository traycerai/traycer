const PREFIX = "request-answer:";

/** The id of the message that delivers a person's answer to `requestId`. */
export function requestAnswerMessageId(requestId: string): string {
  return PREFIX + requestId;
}

/** The request an answer message delivers, or `null` for any other id. */
export function requestIdOfAnswerMessage(messageId: string): string | null {
  return messageId.startsWith(PREFIX) ? messageId.slice(PREFIX.length) : null;
}

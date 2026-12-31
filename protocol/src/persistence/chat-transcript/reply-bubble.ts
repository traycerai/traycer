import type { PersonMessage } from "./person-message";

/** An interval captured when a chat comes into view. */
export interface ReplyWindow {
  readonly after: number;
  readonly upTo: number;
}

/** The clock label may move forward to follow an earlier item. The send does not. */
export function isUnreadReply(
  window: ReplyWindow | null,
  sentAt: number,
): boolean {
  return window !== null && sentAt > window.after && sentAt <= window.upTo;
}

/** Applied after projection, where a reached send is a text segment. */
export function isReplyBubble(segment: {
  readonly kind: string;
  readonly browserSession?: unknown;
}): boolean {
  return segment.kind === "text" && segment.browserSession === undefined;
}

/** A question takes precedence over a send stamp, even under a subagent card. */
export function isReplySend(
  message: PersonMessage | null,
  request: boolean,
): boolean {
  return !request && message?.reached === true;
}

/** Plain assistant text stays work. Only stamped recovery text reaches the person. */
export function isRecoveryReply(text: {
  readonly externalReply?: unknown;
}): boolean {
  return text.externalReply !== undefined;
}

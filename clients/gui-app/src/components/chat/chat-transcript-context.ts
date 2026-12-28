import { createContext, use } from "react";

/**
 * Which chat a rendered transcript belongs to, for the segments inside it that
 * need to ask that chat's own live session something - today, whether the
 * shell a card points at still exists.
 *
 * A segment deep in the feed has the epic (session context) and the tab's host
 * (`TabHostContext`) in scope, but not the chat id: the transcript is rendered
 * from a message list, and the list does not name its chat. This carries the
 * pair the chat session registry keys on, so a segment can look up THIS
 * chat's session rather than scanning for whichever one happens to be live.
 *
 * `null` where a transcript renders with no bound host - a surface that
 * cannot have a live session, so there is nothing authoritative to ask.
 */
export interface ChatTranscriptIdentity {
  readonly chatId: string;
  readonly hostId: string;
  /** The tab's host for a chat tile, the bot's bound host for a bot transcript, `null` when none runs the bot. */
  readonly payerHostId: string | null;
}

export const ChatTranscriptContext =
  createContext<ChatTranscriptIdentity | null>(null);

/** Whose chat the transcript shows: a person, or a team's environment. */
export const ChatOwnerContext = createContext<string | null>(null);

/**
 * The host the shown chat runs on. A published copy is read from another host,
 * which is the one its transcript identity and its tab name. `null` where the
 * surface does not say, and empty where the copy does not know.
 */
export const ChatHostContext = createContext<string | null>(null);

export const ChatTranscriptProvider = ChatTranscriptContext.Provider;

export function useMaybeChatTranscript(): ChatTranscriptIdentity | null {
  return use(ChatTranscriptContext);
}

/**
 * Whether the shown chat is read from another host than the one it runs on, as
 * a published copy can be. A live session there is another chat's, even under
 * the same id.
 */
export function useChatServedElsewhere(): boolean {
  const chatHostId = use(ChatHostContext);
  const transcript = useMaybeChatTranscript();
  return (
    chatHostId !== null &&
    transcript !== null &&
    chatHostId !== transcript.hostId
  );
}

import { isBotGreetingMessage } from "@traycer/protocol/host/courier/constants";
import { requestIdOfAnswerMessage } from "@/components/chat/segments/use-request-session";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatMessage } from "@/stores/composer/chat-store";

/** Whether `row` is a new bot's greeting: the reserved id, sent by Traycer. */
export function isBotGreetingRow(
  row: Pick<ChatMessage, "id" | "role" | "agentSenderInfo">,
): boolean {
  return (
    row.role === "user" &&
    isBotGreetingMessage({
      messageId: row.id,
      senderAgentId: row.agentSenderInfo?.agentId ?? null,
    })
  );
}

/**
 * Where a top-level bot's live greeting stands, read from its transcript
 * alone, so every device agrees and the create's answer matters only until
 * the first snapshot:
 * - `absent`: the chat has no greeting row. What this device recorded decides.
 * - `working`: the greeting is queued or running.
 * - `ended`: it ended and the person has not written. The bots view shows
 *   the fixed greeting only when nothing from it reached them.
 * - `answered`: the person has written since (a message or an answer).
 */
export type LiveGreetingState = "absent" | "working" | "ended" | "answered";

export function liveGreetingState(input: {
  readonly messages: ReadonlyArray<
    Pick<ChatMessage, "id" | "role" | "runState" | "agentSenderInfo">
  >;
  /** A turn of the chat is queued or running. */
  readonly working: boolean;
}): LiveGreetingState {
  const { messages } = input;
  // The greeting is the chat's opening, so its first row: a chat whose first
  // loaded row is anything else greets no more.
  const first = messages.at(0);
  if (first === undefined || !isBotGreetingRow(first)) return "absent";
  let ended = true;
  for (let index = 1; index < messages.length; index++) {
    const message = messages[index];
    if (isPersonRow(message)) return "answered";
    if (message.runState !== null) ended = false;
  }
  if (input.working || messages.length === 1 || !ended) return "working";
  return "ended";
}

/**
 * The person's own word after the greeting: a message they sent, or their
 * answer to a question, which Traycer delivers. A peer's or a host note's row
 * is not theirs.
 */
function isPersonRow(
  message: Pick<ChatMessage, "id" | "role" | "agentSenderInfo">,
): boolean {
  return (
    message.role === "user" &&
    (message.agentSenderInfo === null ||
      requestIdOfAnswerMessage(message.id) !== null)
  );
}

/**
 * Whether the stored rows of a new bot's chat, as its session holds them,
 * show its greeting still waiting on the person: Traycer's opening first, and
 * no row of theirs after it (their message, or their answer to a question).
 */
export function storedGreetingAwaitsPerson(
  messages: ReadonlyArray<OpenMessage>,
): boolean {
  const first = messages.at(0);
  if (first === undefined || !isStoredBotGreeting(first)) return false;
  return !messages.slice(1).some(isStoredPersonRow);
}

/** A stored row is a new bot's greeting: the reserved id, sent by Traycer. */
export function isStoredBotGreeting(message: OpenMessage): boolean {
  return (
    message.role === "user" &&
    isBotGreetingMessage({
      messageId: message.messageId,
      senderAgentId:
        message.sender.type === "agent" ? message.sender.agentId : null,
    })
  );
}

function isStoredPersonRow(message: OpenMessage): boolean {
  return (
    message.role === "user" &&
    (message.sender.type === "user" ||
      requestIdOfAnswerMessage(message.messageId) !== null)
  );
}

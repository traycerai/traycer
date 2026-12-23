/**
 * Timeline row → where it can be re-opened in the product.
 *
 * ORIGIN REFS ARE RECEIVER-SIDE. The sender's block id is its harness's own
 * tool_use id and never reaches the host, so an A2A row anchors on the
 * RECEIVER's transcript (`gui_message` + receiving chat + delivered message).
 * Rows recorded before terminal agents became chats may anchor on the
 * receiver's terminal session (`tui_session`) instead. A jump therefore lands
 * where the message was DELIVERED.
 *
 * `origin: null` IS LEGITIMATE AND COMMON - some old terminal-session rows
 * carry no anchor at all. That is not an error state: the row still names an agent, so the jump
 * degrades to opening that agent's tile with no scroll. Nothing here ever
 * returns "failed"; it returns the best target the row supports.
 */
import type { CommGraphEvent } from "@/lib/comm-graph/comm-graph-events";

export type CommGraphJumpTarget =
  /** GUI transcript, anchored on a block (a tool / sub-agent card). */
  | {
      readonly kind: "chat-block";
      readonly chatId: string;
      readonly blockId: string;
    }
  /** GUI transcript, anchored on a delivered message. */
  | {
      readonly kind: "chat-message";
      readonly chatId: string;
      readonly messageId: string;
    }
  /**
   * Open the agent's chat, no scroll. Covers `tui_session` (the session has no
   * in-transcript anchor) and every row with no origin ref.
   */
  | { readonly kind: "agent"; readonly agentId: string };

/**
 * The agent a row belongs to when its origin ref cannot carry the jump.
 *
 * A2A rows resolve to the RECEIVER, matching where the origin ref would have
 * pointed; the sender is the fallback only for a receiver-less row.
 */
function owningAgentId(event: CommGraphEvent): string | null {
  return event.receiverAgentId ?? event.senderAgentId;
}

function agentTarget(event: CommGraphEvent): CommGraphJumpTarget | null {
  const agentId = owningAgentId(event);
  if (agentId === null) return null;
  return { kind: "agent", agentId };
}

export function commGraphJumpTarget(
  event: CommGraphEvent,
): CommGraphJumpTarget | null {
  if (event.originKind === null) return agentTarget(event);
  if (event.originKind === "tui_session") {
    // `originChatId` names the agent, which is a chat with the same id now;
    // `originRefId` is its old harness session id, which no transcript
    // anchors on. Opening the chat is the whole jump, so a missing session id
    // is not a degraded one.
    if (event.originChatId !== null) {
      return { kind: "agent", agentId: event.originChatId };
    }
    return agentTarget(event);
  }
  // A GUI anchor needs BOTH halves; a half-populated ref (possible for a row
  // written by a capture path that knew the chat but not the block) degrades to
  // the owning agent rather than scrolling somewhere arbitrary.
  if (event.originChatId === null || event.originRefId === null) {
    return agentTarget(event);
  }
  if (event.originKind === "gui_block") {
    return {
      kind: "chat-block",
      chatId: event.originChatId,
      blockId: event.originRefId,
    };
  }
  return {
    kind: "chat-message",
    chatId: event.originChatId,
    messageId: event.originRefId,
  };
}

/** The agent whose tile a target opens - the jump's navigation subject. */
export function commGraphJumpAgentId(target: CommGraphJumpTarget): string {
  return target.kind === "agent" ? target.agentId : target.chatId;
}

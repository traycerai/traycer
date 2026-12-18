/** Wire boundaries the registry and the projectors share; keep them together. */
export const CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR = 57;
export const CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR = 58;
/**
 * A send to the person carries the next steps it offers
 * (`tool_call.nextSteps`), on rows and on `tool_call.completed`; the host
 * deletes the key below it.
 */
export const CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR = 59;
/**
 * A card the host writes for a skill an agent changed carries the change
 * (`tool_call.skillChange`), on rows and on `tool_call.completed`. A line
 * below it is sent no such card at all.
 */
export const CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR = 61;

/** The first chat line that can display a host-stamped trigger proposal. */
export const CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR = 62;

/**
 * The snapshot carries the chat's revisioned live history fact (`history`),
 * `chatHistoryChanged` publishes transitions, and the client may send
 * `retryHistoryBackfill` while history is `pending`.
 */
export const CHAT_SUBSCRIBE_HISTORY_FACT_MINOR = 64;

/**
 * The agent's forwards may be on any port from 1. Below it the host leaves
 * out a forward with a port under 1024.
 */
export const CHAT_SUBSCRIBE_LOW_PORT_FORWARDS_MINOR = 65;

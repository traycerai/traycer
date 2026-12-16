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
 * The first line that will carry a skill change (`tool_call.skillChange`), on
 * the card the host writes for a skill an agent changed, on rows and on
 * `tool_call.completed`. No line is registered at this minor yet, so every
 * peer is sent no such block. Projection passes the block to any peer at or
 * above this minor, so the line registered here must be the one that carries
 * the skill change card.
 */
export const CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR = 61;

/** Reserved until the app can display a host-stamped trigger proposal. */
export const CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR = 62;

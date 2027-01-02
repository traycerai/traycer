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
 * From this minor, a person's `after_safe_point` send whose settings (model,
 * reasoning effort, service tier, profile or harness) differ from the running
 * turn's ends that turn at its next step gap and runs as the follow-up under
 * its own settings, instead of running next. A send whose only differences
 * are settings the turn's harness switches to mid-turn (the active turn's
 * `midTurnSettings`) folds into the running turn and switches it, and the
 * queue row's Send now reports no `settings` restart reason for it. A send
 * that switches folders still runs next. The schema is 1.64's plus the active
 * turn's `midTurnSettings`. Below it the host runs such a send next, which is
 * what an older client told the person it would do.
 */
export const CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR = 65;

/**
 * The agent's forwards may be on any port from 1. Below it the host leaves
 * out a forward with a port under 1024.
 */
export const CHAT_SUBSCRIBE_LOW_PORT_FORWARDS_MINOR = 66;

/** Foreground deferred trigger resolution, status and dismissal. */
export const CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR = 68;

/**
 * The delivery names the opening's sender (`senderUserId`), on the snapshot's
 * `messageDelivery` and on `messageDeliveryChanged.delivery`.
 */
export const CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR = 69;

/**
 * A secret request may be answered by saying the person's app saved it in the
 * host's environment (`requestSecretSaved`), and the snapshot says whether
 * programs on the host get that environment's secrets
 * (`environmentSecretsUsable`).
 */
export const CHAT_SUBSCRIBE_SECRET_SAVED_MINOR = 70;

/**
 * A `send` may say its words were spoken on a call (`spoken`), and a queued
 * prompt carries the mark until its turn starts.
 */
export const CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR = 71;

/**
 * Focused view's own index. A client may open with `focused: { ruleVersion }`;
 * a host that holds a complete Focused index at that rule version answers with
 * `snapshot.focusedIndex`, and then every position on that subscription is a
 * position in the Focused index, entries carry `focusedClass`, and settled
 * turns arrive reduced to what Focused draws. Without `focusedIndex` the
 * stream is 1.71's. Below this minor the host strips all of it.
 */
export const CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR = 72;

/** A snapshot can seat the new tail of an otherwise unchanged index. */
export const CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR = 73;

/**
 * Conversations outside Traycer in a bot's own chat. A message from one names
 * its place, and its thread where the service has a short name for it, says
 * what happened there (`note`), carries what a trigger brought (`event`),
 * whether the work on it is over (`ended`), what is known of the person who
 * wrote it (`writer`) and what was written there before it (`before`). A tool
 * call carries the post it made (`connectorPost`), its quiet line (`connectorLine`) and the
 * message it answers (`answersEvent`), which the bot's own text and a question
 * carry too. A permission request carries the change it is for (`change`,
 * `listening`), and a proposal card whether it adds the bot itself (`channel`,
 * with the Discord `server` it asks for) or adds it to one place (`place`), what
 * else it connects the service for (`purpose`), who gets the events (`to`), why
 * it is asked for (`heldBecause`) and which trigger it takes the place of
 * (`replaces`, `replaced`). An approval carries a quiet line too, and
 * `connector_line.stamped` writes one after its request settled. Below it the
 * host deletes the three keys on blocks and drops that event; an older reader
 * drops the others itself.
 *
 * A tool call may also be the card of a webhook the bot asked for or showed
 * (`webhook`). The host writes it on a block of its own, so a line below is
 * sent no such block.
 */
export const CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR = 74;

/**
 * A chat before its first snapshot. A client that has nothing of the chat on
 * screen may open with `openingTranscript: true`; a host that has read the chat
 * but may not attach the window yet can answer with one `openingTranscript`
 * frame. The first `snapshot` follows and replaces it, or the stream closes, or
 * an `openingTranscriptState` frame ends it before.
 */
export const CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR = 75;

/** Outside activity on both indexes and the reading mark on accepted replies. */
export const CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR = 76;

/** The opening list may include the same person's chats on other hosts. */
export const CHAT_SUBSCRIBE_OPENING_ELSEWHERE_MINOR = 77;

/** A worker’s confirmed service answer on the receiving chat’s row. */
export const CHAT_SUBSCRIBE_WORKER_ANSWER_MINOR = 78;

/** A range may confirm a complete running turn held on this attachment. */
export const CHAT_SUBSCRIBE_HELD_TURN_MINOR = 79;

/** A read-only check for a send whose acceptance was lost on disconnect. */
export const CHAT_SUBSCRIBE_SEND_CHECK_MINOR = 80;

/** turn.completed can carry provider readings without token counts. */
export const CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR = 81;

/** Permission requests can show the original approval for a relayed allow. */
export const CHAT_SUBSCRIBE_RELAYED_PERMISSION_MINOR = 82;

/** Ordered manifests and tagged record changes, including the active turn. */
export const CHAT_SUBSCRIBE_RECORDS_MINOR = 83;

/**
 * An edit of a sent message names which of its comments it keeps
 * (`keptAnnotationIds`). The host holds their records, so only ids travel.
 */
export const CHAT_SUBSCRIBE_EDIT_COMMENTS_MINOR = 84;

/** The reader understands setup proposals from a Mac. */
export const CHAT_SUBSCRIBE_MACOS_SETUP_PROPOSAL_MINOR = 85;

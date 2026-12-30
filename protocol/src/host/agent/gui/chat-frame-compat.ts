import {
  CHAT_SUBSCRIBE_HELD_TURN_MINOR,
  CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
  CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR,
  CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
  CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR,
  CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR,
  CHAT_SUBSCRIBE_HISTORY_FACT_MINOR,
  CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR,
  CHAT_SUBSCRIBE_SECRET_SAVED_MINOR,
  CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR,
  CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR,
  CHAT_SUBSCRIBE_WORKER_ANSWER_MINOR,
  CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR,
  CHAT_SUBSCRIBE_RELAYED_PERMISSION_MINOR,
  CHAT_SUBSCRIBE_RECORDS_MINOR,
  CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR,
  CHAT_SUBSCRIBE_SEND_CHECK_MINOR,
} from "./chat-subscribe-connector-minors";
export {
  CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
  CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR,
  CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
  CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR,
  CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR,
  CHAT_SUBSCRIBE_HISTORY_FACT_MINOR,
  CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR,
  CHAT_SUBSCRIBE_SECRET_SAVED_MINOR,
  CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR,
  CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR,
  CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR,
  CHAT_SUBSCRIBE_SEND_CHECK_MINOR,
} from "./chat-subscribe-connector-minors";
import { chatSubscribeSupportsHeldRecords } from "./chat-subscribe-held-records";
import {
  CHAT_SUBSCRIBE_CODEX_GOAL_MINOR,
  chatSubscribeSupportsCodexGoal,
} from "./codex-goal";
export {
  CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR,
  chatSubscribeSupportsAccessPublication,
} from "./chat-subscribe-access-publication";
/**
 * Version-aware projections for the `chat.subscribe` stream that both ends
 * need and neither owns alone.
 *
 * The compatibility entry points include:
 *
 * 1. `projectChatClientFrameForVersion` - the OUTBOUND half of `1.7`
 *    compatibility. A new client sends live frames; a peer that negotiated
 *    `1.4`-`1.6` must receive the shape ITS contract declares. Sending the
 *    live frame verbatim and letting the receiver's zod strip the extra keys
 *    is not a downgrade mechanism - it is exactly the "rely on permissive
 *    unknown-field parsing as version negotiation" anti-pattern, and it hides
 *    the moment a new field stops being strippable.
 *
 * 2. `normalizeV16MessagesInShallowSnapshot` - the narrowly-scoped message
 *    pass that keeps the `1.6` full-chat snapshot on its shallow path after
 *    `1.7` opened above it.
 *
 * 3. `projectChatServerFrameForVersion` - the host's outbound projection,
 *    including `projectChatActionAckForVersion` for the 1.12 refusal cause.
 *
 * These are pure and dependency-free so the host and the OSS clients run the
 * same code rather than two drifting copies.
 */
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import {
  connectorHeaderLabel,
  connectorProviderLabel,
} from "@traycer/protocol/environment/connector-provider-labels";
import type { ChatEvent } from "@traycer/protocol/persistence/epic/chat-events";
import type { PermissionMode } from "@traycer/protocol/persistence/epic/foundation";
import type { RowSkeletonEntry } from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  autoJudgeNoticeRowSource,
  autoJudgeUnattendedDenialRowSource,
} from "@traycer/protocol/persistence/chat-transcript/row-order";
import type { ChatSubscribeClientFrame } from "@traycer/protocol/host/agent/gui/subscribe";

/**
 * The minor that added the typed draft-image refusal `cause` to a rejected
 * `MISSING_ATTACHMENT_BYTES` acknowledgement.
 *
 * A SEPARATE cliff from {@link CHAT_SUBSCRIBE_AUTO_MODE_MINOR}, and they sit
 * one apart, so naming this rather than leaving a bare `12` beside a named `13`
 * is the whole point: the two ride different axes - a line can carry the cause
 * without carrying `auto`, which is exactly what `1.12` is - and collapsing
 * them would either strip the cause from a line that can read it or hand
 * `auto` to one that cannot.
 */
const CHAT_SUBSCRIBE_DRAFT_IMAGE_CAUSE_MINOR = 12;

/**
 * The minor that added the typed `steerRestartReasons` to a rejected
 * `QUEUE_STEER_RESTART_UNCONFIRMED` acknowledgement. A host refuses an
 * unconfirmed restart only for a peer on this line, so a lower peer never
 * receives that code; the reasons are stripped for it all the same.
 */
export const CHAT_SUBSCRIBE_STEER_RESTART_CONFIRM_MINOR = 40;

/**
 * Whether the negotiated line has a person's steer with other settings end
 * the running turn at its next step gap
 * ({@link CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR}).
 */
export function chatSubscribeSteerWithOtherSettingsEndsTurn(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR
  );
}

function requireDeferredTriggers(
  kind: string,
  negotiated: SchemaVersion | null,
): void {
  if (
    negotiated?.major !== 1 ||
    negotiated.minor < CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR
  ) {
    throw new Error(
      `${kind} requires chat.subscribe@1.${CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR} or newer`,
    );
  }
}

/** Whether the negotiated line answers a secret request with `requestSecretSaved`. */
export function chatSubscribeSupportsSecretSaved(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_SECRET_SAVED_MINOR
  );
}

function requireSecretSaved(negotiated: SchemaVersion | null): void {
  if (!chatSubscribeSupportsSecretSaved(negotiated)) {
    throw new Error(
      `requestSecretSaved requires chat.subscribe@1.${CHAT_SUBSCRIBE_SECRET_SAVED_MINOR} or newer`,
    );
  }
}

export function projectChatActionAckForVersion(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (frame.kind !== "actionAck") return frame;
  if (frame.action === "dismissWaitingTrigger")
    requireDeferredTriggers(frame.action, negotiated);
  if (frame.action === "requestSecretSaved") requireSecretSaved(negotiated);
  const minor =
    negotiated !== null && negotiated.major === 1 ? negotiated.minor : null;
  let projected = frame;
  if (
    (minor === null || minor < CHAT_SUBSCRIBE_STEER_RESTART_CONFIRM_MINOR) &&
    "steerRestartReasons" in projected
  ) {
    const { steerRestartReasons: _reasons, ...rest } = projected;
    projected = rest;
  }
  if (
    (minor === null || minor < CHAT_SUBSCRIBE_DRAFT_IMAGE_CAUSE_MINOR) &&
    "cause" in projected
  ) {
    const { cause: _cause, ...rest } = projected;
    projected = rest;
  }
  return projected;
}

/**
 * A client frame already reduced to its wire form for a specific negotiated
 * line. Deliberately NOT `ChatSubscribeClientFrame`: a projected frame is
 * missing keys the live type declares as present, which is the whole point.
 */
export interface ProjectedChatSubscribeClientFrame {
  readonly kind: string;
  readonly hasBinaryPayload: false;
  readonly [key: string]: unknown;
}

/**
 * The minor that introduced interview settlement on the wire: selection
 * evidence on answers, Skip intent plus saved drafts on `interviewError`.
 * Everything below it gets the fields stripped.
 */
const CHAT_SUBSCRIBE_V17_MINOR = 7;

function supportsV17(negotiated: SchemaVersion | null): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_V17_MINOR
  );
}

/**
 * The minor whose client frames re-bound the permission mode to the live enum.
 *
 * `1.13` is the first line whose CLIENT may say `auto`: `1.0`-`1.12` name
 * `permissionModeSchemaPreAuto` on every frame that carries the mode, so a host
 * parsing one of those lines rejects the frame outright rather than ignoring an
 * unknown value. That is the whole difference from the `1.7` cliff above, where
 * the extra fields were strippable.
 */
const CHAT_SUBSCRIBE_AUTO_MODE_MINOR = 13;

/**
 * The minor whose bundled `row-order.ts` first projects an auto-mode judge
 * notice row ({@link autoJudgeNoticeRowSource}).
 *
 * `1.16`, the tier line, rather than `1.13`: the notice's durable event has
 * been written since the judge shipped, but the ROW arrived with the
 * permissions redesign that opened `1.16`, so `1.13`-`1.15` peers bundle a
 * projection that draws nothing for it. A separate constant from
 * {@link CHAT_SUBSCRIBE_AUTO_MODE_MINOR} for the reason the draft-image cause
 * above is one: the two floors are different facts that happen to share a
 * mode.
 */
const CHAT_SUBSCRIBE_AUTO_JUDGE_NOTICE_MINOR = 16;

/**
 * The minor on which the leaves a chat names a harness through WITHOUT the
 * peer acting on it - agent senders, event actors, steer blocks, provider
 * notices, plans, the session and plan runtime events - take an open string
 * (`open-harness-wire.ts`).
 *
 * A literal, for the reason {@link CHAT_SUBSCRIBE_AUTO_MODE_MINOR} became one:
 * this names the minor where the open leaves ARRIVED, and a floor written as
 * the registry's latest minor slides up with the ceiling and refuses every
 * peer still on the line that introduced them.
 *
 * The host reads this one constant (`heardMinorForDriveMinor` in its
 * `chat-frame-projection.ts`, no twin): it caps its per-harness floor at this
 * minor for every heard-from carrier, so a peer at or above it is never
 * refused a chat for an agent it only heard from. The client needs no
 * predicate on it: a `1.22` peer parses with the open schemas its line binds.
 */
export const CHAT_SUBSCRIBE_OPEN_HARNESS_MINOR = 22;

/**
 * The first minor whose queue may carry a `conversation-message` item (a
 * human's message in a bot conversation waiting on the bot's trunk, Tracy
 * Bots). A literal for the reason the constant above is one. The host omits
 * the item, and the queue events that name it, from every peer below this
 * minor (`chat-frame-projection.ts`), the way it omits the port-forward item
 * below `1.14`; the client needs no predicate on it, since a `1.25` peer
 * parses with the union its line binds.
 */
export const CHAT_SUBSCRIBE_CONVERSATION_MESSAGE_MINOR = 25;

/**
 * The first minor whose queue may carry a `task-checkin` item (a bot's
 * check-in on the tasks it tracks, waiting on its trunk, Tracy Bots). Same
 * posture as the constant above: the host omits the item, and the queue
 * events that name it, from every peer below this minor
 * (`chat-frame-projection.ts`); a `1.26` peer parses with the union its line
 * binds and needs no predicate.
 */
export const CHAT_SUBSCRIBE_TASK_CHECKIN_MINOR = 26;

/**
 * The first minor whose queue may carry a `task-overdue` item (the nudge that
 * a tracked task's periodic check-in is a whole period late, waiting on its
 * trunk, Tracy Bots T14). Same posture as the two constants above: the host
 * omits the item, and the queue events that name it, from every peer below
 * this minor (`chat-frame-projection.ts`); a `1.27` peer parses with the
 * union its line binds and needs no predicate.
 */
export const CHAT_SUBSCRIBE_TASK_OVERDUE_MINOR = 27;

/**
 * The first minor whose queue may carry a `memory-curation` item (the ask
 * that the environment's main bot curate its shared memory, waiting on its
 * trunk, Tracy Bots T44b). Same posture as the constants above: the host
 * omits the item, and the queue events that name it, from every peer below
 * this minor; a `1.35` peer parses with the union its line binds and needs
 * no predicate.
 */
export const CHAT_SUBSCRIBE_MEMORY_CURATION_MINOR = 35;

/**
 * The first minor whose queue may carry a `notification-digest` item (a
 * digest of the person's notification feed, waiting on the personal bot chat
 * that subscribed to it, Tracy Bots T84). Same posture as the constants
 * above: the host omits the item, and the queue events that name it, from
 * every peer below this minor.
 */
export const CHAT_SUBSCRIBE_NOTIFICATION_DIGEST_MINOR = 39;

/**
 * The first minor whose `tool_call` block and `tool_call.completed` event may
 * carry `agentMessageDelivery` (where a cross-host send stands). A literal for
 * the reason the constants above are. The host deletes the key by name from
 * every block and completed event it sends a peer below this minor
 * (`chat-frame-projection.ts`), the way it deletes the page stamps below
 * `1.23`; the client needs no predicate on it, since a `1.29` peer parses with
 * the schemas its line binds.
 */
export const CHAT_SUBSCRIBE_AGENT_MESSAGE_DELIVERY_MINOR = 29;

/**
 * Typed against the live enum on purpose: a rename of the mode breaks this
 * compile rather than leaving a string literal that silently matches nothing.
 *
 * ONE predicate, not a table, matching the host's own
 * `minimumChatSubscribeMinorForPermissionMode` - the mode enum has grown once
 * in its life, and a per-mode table would invite a row where a single question
 * says the fact.
 */
const AUTO_PERMISSION_MODE: PermissionMode = "auto";

/**
 * Whether this negotiated line's client frames can carry `auto`.
 *
 * A null version - the handshake has not resolved - reads as NOT capable, the
 * same safe direction `supportsV17` takes.
 *
 * The host has a twin of this predicate for the frames it SENDS
 * (`chatSubscribeSupportsPermissionMode`), and the two must move together. This
 * copy lives here for the reason the module header gives: the client→host half
 * belongs to both peers, and a protocol-side predicate is what keeps the OSS
 * clients and the host from drifting into two answers.
 */
export function supportsAutoPermissionMode(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_AUTO_MODE_MINOR
  );
}

/**
 * The minor a line must have negotiated to DRAW this event's transcript row.
 *
 * Zero for all but two: `auto-judge-unattended-denial`, which `1.13` added to
 * `row-projection.ts`, and `auto-judge-notice`, which `1.16` added. Every other
 * row kind predates the split and every supported line can materialize it.
 *
 * ## Why a row needs a floor at all, when the event that backs it does not
 *
 * The row is not backed by a new event KIND. It is an ordinary
 * `approval.denied` carrying auto-judge metadata, so every line decodes the
 * event itself perfectly well. What an older peer lacks is the CODE: it bundles
 * a `row-order.ts` that predates `autoJudgeUnattendedDenialRowSource`, so its
 * own projection produces no row where the host's produced one.
 *
 * On the windowed line that is not cosmetic. Ordinals ARE the address space -
 * the skeleton carries one entry per row and `loadRange` is addressed by index
 * - so a peer that materializes one fewer row than the host counted cannot fill
 * the id it was answered for. The skeleton entry is opaque (`rowId`,
 * `createdAt`, `role`, sizes - no source kind), so nothing fails loudly; the row
 * is simply never drawn, and the range that would have filled it is asked for
 * again.
 *
 * ## Why a FLOOR rather than projecting the row out
 *
 * The decisive reason is that a projection cannot REACH the peer this is about.
 * On the windowed line the client runs `projectTranscriptRows` itself - to map
 * the records a range served back onto the skeleton row ids it was answered for
 * (`transcript-window.ts`'s `assistantTurnKeysForServedRows` /
 * `namedLiveEventIds`) - and the copy it runs is the one it shipped with.
 * Making TODAY's module version-aware changes what a new client does; it
 * changes nothing about a released one, whose projection is already missing the
 * row. The only lever that reaches a peer running stale code is refusing it.
 *
 * Three more reasons point the same way:
 *
 * - `row-projection.ts` is deliberately ONE enumeration, shared by the live
 *   host, the renderer and the PUBLISHER writing a head's index section. The
 *   publisher has no negotiated version to be version-aware against, and "a
 *   published copy and a live chat that disagreed about ordinals would be the
 *   same chat rendering differently depending on how it was opened".
 * - The row records that Traycer REFUSED something without asking anyone. An
 *   old peer silently served a transcript with that row removed is being shown
 *   a permission-relevant omission, which is the harm the compatibility rules
 *   put above preservation.
 * - The precedent one file over is already termination, not dropping: stateful
 *   frames (`snapshot`, `queueChanged`, `eventAppended`) are NOT droppable, and
 *   the host evicts a below-floor subscriber with a typed
 *   `CHAT_HARNESS_REQUIRES_NEWER_CLIENT` instead. Only transient
 *   harness-bearing events are projected away.
 *
 * ## How the host uses it
 *
 * `requiredChatSubscribeMinorForChat` already walks `chat.events` for the
 * sender floor; this folds into that same loop with one `Math.max`, so history
 * containing the row keeps the chat above the floor even after its
 * `permissionMode` has been switched back - which is exactly the hole, since
 * the mode floor reads `chat.settings` and a durable row outlives the setting
 * that produced it.
 *
 * Lives here rather than beside the row source because the MINOR is a
 * `chat.subscribe` fact and `persistence/chat-transcript` does not own one; it
 * reads the row predicate rather than restating its condition, so the two
 * cannot drift.
 */
export function minimumChatSubscribeMinorForTranscriptEvent(
  event: ChatEvent,
): number {
  if (autoJudgeNoticeRowSource(event) !== null) {
    return CHAT_SUBSCRIBE_AUTO_JUDGE_NOTICE_MINOR;
  }
  return autoJudgeUnattendedDenialRowSource(event) === null
    ? 0
    : CHAT_SUBSCRIBE_AUTO_MODE_MINOR;
}

/**
 * Whether this line can draw every transcript row these events produce.
 *
 * The whole-history form of {@link minimumChatSubscribeMinorForTranscriptEvent},
 * for a caller holding a version rather than composing a floor.
 */
export function supportsTranscriptRowsFor(
  negotiated: SchemaVersion | null,
  events: ReadonlyArray<ChatEvent>,
): boolean {
  const required = events.reduce(
    (floor, event) =>
      Math.max(floor, minimumChatSubscribeMinorForTranscriptEvent(event)),
    0,
  );
  if (required === 0) return true;
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= required
  );
}

/**
 * Whether this frame would ask the host to run `auto`.
 *
 * By SHAPE rather than by a list of the six mode-bearing kinds. The list is
 * already written down twice in `subscribe.ts` (the pre-auto options and their
 * live re-binds), and a third copy here would be the one nobody updates: a
 * seventh frame growing a `settings` tuple would leak through a kind list and
 * cannot leak through this.
 *
 * `in` narrowing rather than an index into the union, because the union's
 * members genuinely differ - `newSettings` is nullable where `settings` is not,
 * and only two frames have either.
 */
function carriesAutoPermissionMode(frame: ChatSubscribeClientFrame): boolean {
  if (
    "permissionMode" in frame &&
    frame.permissionMode === AUTO_PERMISSION_MODE
  ) {
    return true;
  }
  if (
    "settings" in frame &&
    frame.settings.permissionMode === AUTO_PERMISSION_MODE
  ) {
    return true;
  }
  if (
    "newSettings" in frame &&
    frame.newSettings?.permissionMode === AUTO_PERMISSION_MODE
  ) {
    return true;
  }
  return false;
}

/**
 * Whether the negotiated line can decode the `1.7` interview action fields.
 *
 * A null version - the handshake has not resolved yet - reads as NOT capable.
 * That is the safe direction and not merely the cautious one: a projected
 * frame is valid on every line INCLUDING `1.7` (each new field is defaulted),
 * whereas an unprojected frame sent to a `1.6` host carries intent that host
 * will silently discard, turning a deliberate Skip into a plain error with no
 * evidence anywhere that it happened.
 */
export function supportsInterviewSettlementActions(
  negotiated: SchemaVersion | null,
): boolean {
  return supportsV17(negotiated);
}

/**
 * Encode a live client frame for the line this session actually negotiated.
 *
 * On `1.7` this is the identity. Below it:
 *
 * - `send` loses browser annotations, which do not exist on the released
 *   lines.
 * - `interviewAnswer` answers lose `selection`. `values` is untouched, so the
 *   answer the provider receives is byte-for-byte what it always was.
 * - `interviewError` loses its Skip intent and saved drafts, and degrades to
 *   the plain reason a pre-`1.7` host understands. The GUI must then not claim
 *   drafts were saved - they were not sent, and nothing durable recorded them.
 *
 * - `interviewDeliveryRetry` has no pre-`1.7` equivalent, so this boundary
 *   refuses it instead of relying on an older host to discard an unknown
 *   action literal.
 *
 * TWO CLIFFS, and the second one is the case this comment used to only predict.
 * It said that the moment a line above `1.7` grew another client-frame field,
 * identity for every minor `>= 7` would become WRONG - and `1.13` is that line:
 * it re-bound six frames to the live permission-mode enum, so a frame saying
 * `auto` rode out unchanged onto `1.7`-`1.12` and the host rejected the user's
 * send or settings update against its frozen pre-auto union.
 *
 * The `auto` cliff is a REFUSAL, not a strip, and that asymmetry is the point.
 * The `1.7` fields are additions, so removing one leaves a frame the older line
 * fully understands. The mode is a VALUE on a field both lines have, and its
 * only downgrade target is `auto_accept_edits` - which the host refuses to
 * project for its own frames, in the same words this borrows: a settings write
 * replaces the WHOLE run-settings tuple, so a projected mode comes straight
 * back as the user's own choice and silently ends `auto` on a chat they set to
 * it. Refusal costs that user a failed action; projection costs them the mode,
 * with nothing to see.
 *
 * `supportsInterviewSettlementActions` stays what it is - the `1.7` predicate -
 * rather than being widened to mean "current", and a third growth above `1.13`
 * needs its own test here for the same reason.
 */
function projectChatClientFrameBeforeUltracode(
  frame: ChatSubscribeClientFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeClientFrame {
  // BEFORE the `1.7` identity return, because this cliff is higher than that
  // one: a `1.10` line takes the identity path and is exactly the line that
  // cannot decode the value.
  if (
    !supportsAutoPermissionMode(negotiated) &&
    carriesAutoPermissionMode(frame)
  ) {
    throw new Error(
      'permissionMode "auto" requires chat.subscribe@1.13 or newer',
    );
  }
  if (
    frame.kind === "messageDeliveryRestored" &&
    (negotiated === null || negotiated.major !== 1 || negotiated.minor < 15)
  ) {
    throw new Error(
      "Message delivery acknowledgements require chat.subscribe@1.15 or newer",
    );
  }
  if (supportsV17(negotiated)) {
    if (frame.kind !== "send" || supportsCanvasAnnotations(negotiated))
      return frame;
    const browserAnnotations = projectCanvasAnnotations(
      frame.browserAnnotations,
    );
    return browserAnnotations === frame.browserAnnotations
      ? frame
      : { ...frame, browserAnnotations };
  }

  switch (frame.kind) {
    case "send": {
      const { browserAnnotations: _browserAnnotations, ...rest } = frame;
      return rest;
    }
    case "interviewAnswer": {
      return {
        ...frame,
        answers: frame.answers.map((answer) => ({
          questionId: answer.questionId,
          question: answer.question,
          values: answer.values,
          notes: answer.notes,
        })),
      };
    }
    case "interviewError": {
      const { settlement: _settlement, ...rest } = frame;
      return rest;
    }
    case "interviewDeliveryRetry": {
      throw new Error(
        "interviewDeliveryRetry requires chat.subscribe@1.7 or newer",
      );
    }
    default: {
      return frame;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Neutralize the `1.7`-only browser arrays on ONE user-authored payload.
 *
 * The single implementation behind every receive-side `1.6` surface: history
 * messages, queue prompt items, and `messageAccepted`. Agent payloads
 * (`kind: "agent"`) never carry these fields and are left alone.
 */
function normalizeUserAuthoredPayload(payload: unknown): void {
  if (!isRecord(payload) || payload.kind !== "user") return;
  payload.browserAnnotations = [];
}

function neutralizeAnswerSelection(answers: unknown): void {
  if (!Array.isArray(answers)) return;
  for (const answer of answers) {
    if (!isRecord(answer)) continue;
    answer.selection = null;
  }
}

/**
 * The questions-side counterpart of `neutralizeAnswerSelection`.
 *
 * `null`, not `false`: on the live schema `null` is "unstated", which every
 * renderer treats exactly as it did before the field existed. Neutralizing to
 * `false` would WITHDRAW the free-text channel rather than restore the line's
 * own behaviour - turning a smuggled field into a working suppression, which
 * is the harm this pass exists to prevent.
 */
function neutralizeQuestionCustomAnswer(questions: unknown): void {
  if (!Array.isArray(questions)) return;
  for (const question of questions) {
    if (!isRecord(question)) continue;
    question.allowsCustomAnswer = null;
  }
}

/**
 * Normalize live-only message fields on a snapshot that took the `1.6`
 * SHALLOW path.
 *
 * The shallow schema validates the whole bounded envelope deeply and leaves
 * `chat.messages` / `chat.events` structural, because a deep zod parse over a
 * full-chat history is seconds of render-thread CPU per snapshot. That skips
 * the compatibility defaults living inside those arrays - which for a `1.6`
 * peer is the interview settlement fields, `allowsCustomAnswer` on each
 * question, and the two browser arrays on a user-authored message. Consumers
 * are typed as if they are present, so without this pass they read `undefined`
 * where the type promises a value (`block.draftAnswers.map` throws).
 *
 * This OVERWRITES rather than fills. A legal `1.6` frame cannot carry any of
 * these fields - the frozen `1.6` schemas have no such keys - so a value found
 * here did not come from a conforming `1.6` host, and the shallow path has by
 * construction not validated it. Filling only the absent keys would let a
 * mislabeled, buggy or hostile peer smuggle an unvalidated `outcome`,
 * `settlement` authority or `delivery` projection past the parser and into
 * history, where it would read as canonical truth. Reading them as absent is
 * both the safe interpretation and the honest one: on this line they ARE
 * absent, whatever bytes arrived.
 *
 * `delivery` neutralizes to null rather than to a pending projection: a `1.6`
 * host has no outbox to project from, and inventing one would make history
 * claim a delivery state nobody recorded.
 *
 * The pass stays narrow - user-authored payloads and interview blocks only -
 * and mutates in place rather than rebuilding, because copying the history is
 * the cost the shallow path exists to avoid.
 *
 * SCOPE - `chat.messages` ONLY. The snapshot's queue needs nothing here: the
 * frozen `1.6` schema DEEP-parses it, so a browser payload on a `1.6` queue
 * item is stripped as an unknown key and the caller's live re-parse then
 * supplies `[]` from the live payload schema's `.default([])`. That second,
 * live parse is therefore part of the contract rather than a cosmetic
 * re-validation. The frames that arrive OUTSIDE a snapshot get no frozen parse
 * at all - see `normalizeV16BrowserPayloadsInFrame`.
 */
export function normalizeV16MessagesInShallowSnapshot(
  messages: ReadonlyArray<unknown>,
): void {
  for (const message of messages) {
    if (!isRecord(message)) continue;
    if (message.role === "user") {
      normalizeUserAuthoredPayload(message.message);
      continue;
    }
    if (message.role !== "assistant") continue;
    const blocks = message.blocks;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      if (block.type !== "interview") continue;
      block.outcome = null;
      block.settlement = null;
      block.delivery = null;
      block.draftAnswers = [];
      block.diagnostics = [];
      block.settlementExtensions = {};
      neutralizeQuestionCustomAnswer(block.questions);
      neutralizeAnswerSelection(block.answers);
    }
  }
}

/**
 * Neutralize the `1.7`-only browser arrays on a NON-snapshot server frame that
 * arrived on the `1.6` line.
 *
 * Snapshots get their neutralization for free: they are parsed against the
 * frozen `1.6` schemas first, which strip the browser keys as unknown before a
 * live re-parse defaults them to `[]`. `messageAccepted` and `queueChanged` are
 * not: a client parses them with the LIVE union whatever line it negotiated, so
 * a mislabeled, stale or hostile "`1.6`" peer's browser payload would arrive
 * VALIDATED and be written into history as canonical - the same smuggling the
 * snapshot pass exists to prevent, through the door beside it.
 *
 * Same OVERWRITE reading as `normalizeV16MessagesInShallowSnapshot`: a legal
 * `1.6` frame cannot carry these fields, so on this line they are absent
 * whatever bytes arrived. Empty, never `undefined` - consumers are typed as if
 * both arrays are present.
 *
 * Mutates in place and ignores every other frame kind, so a caller can hand it
 * each parsed frame unconditionally.
 */
export function normalizeV16BrowserPayloadsInFrame(frame: unknown): void {
  if (!isRecord(frame)) return;
  if (frame.kind === "messageAccepted") {
    const message = frame.message;
    if (!isRecord(message) || message.role !== "user") return;
    normalizeUserAuthoredPayload(message.message);
    return;
  }
  if (frame.kind !== "queueChanged") return;
  const queue = frame.queue;
  if (!isRecord(queue) || !Array.isArray(queue.items)) return;
  for (const item of queue.items) {
    if (!isRecord(item) || item.kind !== "prompt") continue;
    normalizeUserAuthoredPayload(item.message);
  }
}

/**
 * Neutralize the `1.7`-only interview fields on a frame received on a
 * pre-`1.7` line.
 *
 * The interview half of receive-side `1.7` compatibility, and the one the two
 * passes above do not reach: `normalizeV16BrowserPayloadsInFrame` owns the
 * USER-authored browser payloads, and `normalizeV16MessagesInShallowSnapshot`
 * neutralizes a message history but nothing beside it. A pre-`1.7` peer's
 * interview fields otherwise reach consumers unopposed - the same smuggling
 * the two passes above refuse, through the doors beside them. On the TYPED
 * carriers they arrive validated, which is the sharper version of the problem:
 * the live union accepted them, so nothing downstream has reason to doubt
 * them. On a chat event's `metadata` - `record(string, unknown)` - and on a
 * shallow snapshot's `z.custom` histories they arrive unexamined instead, and
 * this pass is the only thing that looks at them at all.
 *
 * TWO ROUTES REACH THIS, and the second is easy to lose. Most frames fall
 * through to the generic live parse and are handed here after it. But the
 * exact-`1.6` snapshot takes its own fast path in `ChatStreamClient`, and
 * BOTH schemas on that path leave `chat.messages` and `chat.events`
 * structural (`z.custom(isStructuralRecord)`) - so neither parse strips
 * anything inside either history, and that route calls this pass directly on
 * the frame it just parsed. Wiring it to the message-only pass instead is
 * what left the shipped `1.6` cohort's event log open.
 *
 * EVERY carrier of an interview, because a pass written for one of them
 * silently leaves the rest open - which is the exact defect the outbound
 * projector's `blockDelta` case was fixed for, and this is its inbound mirror.
 *
 * "Mirror" is how the enumeration below was DERIVED rather than recalled:
 * `projectChatServerFrameForVersion` already had to decide, frame by frame,
 * what a pre-`1.7` peer may see, so its interview-bearing cases are the list,
 * one for one, and adding a case there without one here reopens a door. It is
 * a strong heuristic, not a proof - two hand-written switches agreeing is not
 * an independent oracle, and the projector is not exhaustive over every
 * live/frozen difference (`turnStateChanged`'s `activeTurn` differs by line
 * with no case at all). What is checked here is the INTERVIEW surface, against
 * the schemas and the receive call sites.
 *
 * Its other non-interview cases are accounted for by name rather than by
 * silence. `messageAccepted` is one of them - see the bullet below for why it
 * is not a live interview carrier despite having an arm here. Of the rest:
 * `queueChanged` carries browser payloads, owned by
 * `normalizeV16BrowserPayloadsInFrame` beside this; `managedCommandsChanged`
 * has no interview surface at all; and `actionAck`'s only `1.7` delta is the
 * `interviewDeliveryRetry` value in its `action` enum, which no consumer
 * dispatches on - the GUI matches an ack to its OWN `pendingActions` by
 * `clientActionId` and never reads `action`, and a client on this line cannot
 * have queued that action to match. That one the projector refuses outright
 * rather than projecting, which is why it has no field to neutralize here.
 *
 * Only this direction needs a pass at all. A host resolver selects the
 * negotiated contract's OWN `clientFrameSchema` and parses against it, so a
 * pre-`1.7` client's `1.7` field is dropped as an unknown key before the
 * session handler runs. A client cannot mirror that: apart from the two
 * snapshot fast paths and the windowed union, it parses server frames with the
 * live union whatever line it negotiated - which is precisely the asymmetry
 * these passes exist to cover.
 *
 * - `snapshot`, on both routes. `1.0`-`1.5` match NEITHER fast path (one is
 *   exact-current, the other exact-`1.6`) and reach the generic parse whole;
 *   exact-`1.6` arrives from its fast path. BOTH histories it carries:
 *   `chat.messages` holds the blocks, and `chat.events` is the second place
 *   settlement reaches a subscriber - the one the outbound `projectSnapshot`
 *   calls "the easier to miss", and it was missed here.
 * - `eventAppended`, the single-event door onto the same durable log.
 * - `interviewAnswered` and `interviewErrored`, the dedicated lifecycle frames.
 *   Both gained `1.7` fields of their own (`delivery`, `settlementId`,
 *   `settlementSource`, plus `outcome`/`draftAnswers` on the errored one), and
 *   `interviewAnswered.answers` is a live answer array - so selection evidence
 *   has a straight path in that no message-level pass can see.
 * - `blockDelta`, on BOTH its arms: questions ride `interview.requested`,
 *   answer selection rides `interview.resolved`.
 * - `messageAccepted` is DEFENSIVE, not a live carrier, and the difference is
 *   worth stating because the arm reads like the others: its `message` binds
 *   `userMessageSchema`, whose `role` is the literal `"user"`, so a parsed
 *   frame cannot hold an assistant message with interview blocks. The arm
 *   costs one delegation and covers the unparsed and malformed inputs this
 *   helper also accepts; it is not what closes a hole.
 *
 * `interviewRequested` alone needs nothing, and this is a fact about the frame
 * rather than an omission: its live shape is `blockId` + `requestedAt`, byte
 * for byte its pre-`1.7` shape. The questions live on the block, never on it.
 *
 * The message cases delegate to the pass above, so all seven message-level
 * fields are neutralized together rather than by two rules that could drift.
 * Its overlap with the browser pass on a user-authored `messageAccepted` is
 * idempotent by construction - both write the same empty arrays.
 *
 * Same OVERWRITE reading as the passes above: a legal pre-`1.7` frame cannot
 * carry these fields, so on this line they are absent whatever bytes arrived.
 * Mutates in place and ignores every other frame kind, so a caller can hand it
 * each parsed frame unconditionally.
 */
export function normalizeV16InterviewFieldsInFrame(frame: unknown): void {
  if (!isRecord(frame)) return;
  switch (frame.kind) {
    case "snapshot": {
      const snapshot = frame.snapshot;
      if (!isRecord(snapshot)) return;
      const chat = snapshot.chat;
      if (!isRecord(chat)) return;
      // Independently guarded, not `&&`-chained: a snapshot whose `messages`
      // is not an array must still have its `events` neutralized, and vice
      // versa. Defensive rather than a live bypass - both production routes
      // parse these as `z.array(...)`, so a non-array half fails before it
      // reaches here - but this function takes `unknown` by contract, and a
      // guard that lets one malformed history silence the other is the kind
      // of coupling that becomes a bypass the first time a caller hands it
      // something less validated.
      if (Array.isArray(chat.messages)) {
        normalizeV16MessagesInShallowSnapshot(chat.messages);
      }
      if (Array.isArray(chat.events)) {
        for (const event of chat.events) {
          neutralizeChatEventInterviewMetadata(event);
        }
      }
      return;
    }
    case "messageAccepted": {
      normalizeV16MessagesInShallowSnapshot([frame.message]);
      return;
    }
    case "eventAppended": {
      neutralizeChatEventInterviewMetadata(frame.event);
      return;
    }
    case "interviewAnswered": {
      neutralizeAnswerSelection(frame.answers);
      frame.settlementId = null;
      frame.settlementSource = null;
      frame.delivery = null;
      return;
    }
    case "interviewErrored": {
      // `draftAnswers` is emptied rather than selection-neutralized: the whole
      // array is `1.7`-only, so on this line there are no drafts to keep. It
      // is cleared BESIDE `outcome` because the live frame's own refinement
      // ties them together - drafts are only meaningful under `skipped`, so
      // nulling `outcome` while leaving drafts would manufacture exactly the
      // combination that schema rejects.
      frame.outcome = null;
      frame.draftAnswers = [];
      frame.settlementId = null;
      frame.settlementSource = null;
      frame.delivery = null;
      return;
    }
    case "blockDelta": {
      const event = frame.event;
      if (!isRecord(event)) return;
      if (event.type === "interview.requested") {
        neutralizeQuestionCustomAnswer(event.questions);
        return;
      }
      if (event.type !== "interview.resolved") return;
      neutralizeAnswerSelection(event.answers);
      return;
    }
    default: {
      return;
    }
  }
}

// ─── Outbound SERVER-frame projection (`1.4`–`1.6`) ────────────────────────

/**
 * A server frame reduced to the wire shape of a specific negotiated line.
 *
 * Same reasoning as `ProjectedChatSubscribeClientFrame`: a projected frame is
 * missing keys the live type declares as present, which is the whole point, so
 * it deliberately is not `ChatSubscribeServerFrame`.
 */
export interface ProjectedChatSubscribeServerFrame {
  readonly kind: string;
  readonly hasBinaryPayload: false;
  readonly [key: string]: unknown;
}

/** Canvas annotations first ride 1.32; older lines carry browser evidence only. */
export const CHAT_SUBSCRIBE_CANVAS_ANNOTATIONS_MINOR = 32;

function supportsCanvasAnnotations(negotiated: SchemaVersion | null): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_CANVAS_ANNOTATIONS_MINOR
  );
}

function projectCanvasAnnotations(value: unknown): unknown {
  if (
    !Array.isArray(value) ||
    !value.some(
      (annotation) =>
        isRecord(annotation) &&
        ("source" in annotation ||
          (Array.isArray(annotation.elements) &&
            annotation.elements.some(
              (element) =>
                isRecord(element) &&
                ("sourceRange" in element ||
                  "tid" in element ||
                  "textRange" in element),
            ))),
    )
  )
    return value;
  return value.flatMap((annotation) => {
    if (!isRecord(annotation)) return [annotation];
    if (isRecord(annotation.source) && annotation.source.kind === "canvas")
      return [];
    const { source: _source, ...record } = annotation;
    if (!Array.isArray(record.elements)) return [record];
    return [
      {
        ...record,
        elements: record.elements.map((element) => {
          if (!isRecord(element)) return element;
          const {
            sourceRange: _sourceRange,
            tid: _tid,
            textRange: _textRange,
            ...legacy
          } = element;
          return legacy;
        }),
      },
    ];
  });
}

function projectCanvasAnnotationPayload(value: unknown): unknown {
  if (
    !isRecord(value) ||
    value.kind !== "user" ||
    !Array.isArray(value.browserAnnotations) ||
    value.browserAnnotations.length === 0
  )
    return value;
  const browserAnnotations = projectCanvasAnnotations(value.browserAnnotations);
  return browserAnnotations === value.browserAnnotations
    ? value
    : { ...value, browserAnnotations };
}

type UserPayloadProjector = (payload: unknown) => unknown;

function projectRowPayload(
  value: unknown,
  project: UserPayloadProjector,
): unknown {
  if (!isRecord(value) || value.role !== "user") return value;
  const message = project(value.message);
  return message === value.message ? value : { ...value, message };
}

function projectRowPayloads(
  value: unknown,
  project: UserPayloadProjector,
): unknown {
  if (!Array.isArray(value)) return value;
  const messages = value.map((row) => projectRowPayload(row, project));
  return messages.every((message, index) => message === value[index])
    ? value
    : messages;
}

function projectQueueItemPayload(
  item: unknown,
  project: UserPayloadProjector,
): unknown {
  if (!isRecord(item) || !("message" in item)) return item;
  const message = project(item.message);
  return message === item.message ? item : { ...item, message };
}

function projectQueueItemPayloads(
  value: unknown,
  project: UserPayloadProjector,
): unknown {
  if (!Array.isArray(value)) return value;
  const items = value.map((item) => projectQueueItemPayload(item, project));
  return items.every((item, index) => item === value[index]) ? value : items;
}

function projectQueuePayloads(
  value: unknown,
  project: UserPayloadProjector,
): unknown {
  if (!isRecord(value)) return value;
  const items = projectQueueItemPayloads(value.items, project);
  return items === value.items ? value : { ...value, items };
}

/** Queue events carry the payload under metadata.item or metadata.items. */
function projectEventPayload(
  value: unknown,
  project: UserPayloadProjector,
): unknown {
  if (!isRecord(value) || !isRecord(value.metadata)) return value;
  const metadata = value.metadata;
  const item = projectQueueItemPayload(metadata.item, project);
  const items = projectQueueItemPayloads(metadata.items, project);
  if (item === metadata.item && items === metadata.items) return value;
  const projected = { ...metadata };
  if (item !== metadata.item) projected.item = item;
  if (items !== metadata.items) projected.items = items;
  return { ...value, metadata: projected };
}

function projectEventPayloads(
  value: unknown,
  project: UserPayloadProjector,
): unknown {
  if (!Array.isArray(value)) return value;
  const events = value.map((event) => projectEventPayload(event, project));
  return events.every((event, index) => event === value[index])
    ? value
    : events;
}

/**
 * `project` applied to every channel a user payload reaches a peer on: the
 * accepted row, a queue event, the queue, a range, and the snapshot's chat,
 * tail and queue. The frame itself comes back when nothing changed.
 */
function projectUserPayloadsInFrame(
  frame: ProjectedChatSubscribeServerFrame,
  project: UserPayloadProjector,
): ProjectedChatSubscribeServerFrame {
  switch (frame.kind) {
    case "messageAccepted": {
      const message = projectRowPayload(frame.message, project);
      return message === frame.message ? frame : { ...frame, message };
    }
    case "eventAppended": {
      const event = projectEventPayload(frame.event, project);
      return event === frame.event ? frame : { ...frame, event };
    }
    case "queueChanged": {
      const queue = projectQueuePayloads(frame.queue, project);
      return queue === frame.queue ? frame : { ...frame, queue };
    }
    case "range": {
      if (!isRecord(frame.range)) return frame;
      const messages = projectRowPayloads(frame.range.messages, project);
      const events = projectEventPayloads(frame.range.events, project);
      if (messages === frame.range.messages && events === frame.range.events)
        return frame;
      const range = { ...frame.range };
      if (messages !== frame.range.messages) range.messages = messages;
      if (events !== frame.range.events) range.events = events;
      return { ...frame, range };
    }
    case "snapshot": {
      if (!isRecord(frame.snapshot)) return frame;
      const original = frame.snapshot;
      const snapshot = { ...original };
      for (const key of ["chat", "tail"]) {
        const container = original[key];
        if (!isRecord(container)) continue;
        const messages = projectRowPayloads(container.messages, project);
        const events = projectEventPayloads(container.events, project);
        if (messages === container.messages && events === container.events)
          continue;
        const projected = { ...container };
        if (messages !== container.messages) projected.messages = messages;
        if (events !== container.events) projected.events = events;
        snapshot[key] = projected;
      }
      if ("queue" in original)
        snapshot.queue = projectQueuePayloads(original.queue, project);
      return snapshot.chat === original.chat &&
        snapshot.tail === original.tail &&
        snapshot.queue === original.queue
        ? frame
        : { ...frame, snapshot };
    }
    default:
      return frame;
  }
}

function projectPreCanvasAnnotationFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (supportsCanvasAnnotations(negotiated)) return frame;
  return projectUserPayloadsInFrame(frame, projectCanvasAnnotationPayload);
}

/** The `slack` user message first rides 1.43 (`slackUserMessageSchema`). */
export const CHAT_SUBSCRIBE_SLACK_MESSAGE_MINOR = 43;

function supportsSlackMessages(negotiated: SchemaVersion | null): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_SLACK_MESSAGE_MINOR
  );
}

/**
 * A Slack message as an older peer reads it: the plain user message it
 * degrades to, its text and images under one line naming who wrote it in
 * Slack. Its row's sender is already the `user` sender this kind needs.
 */
function projectSlackPayload(value: unknown): unknown {
  if (!isRecord(value) || value.kind !== "slack") return value;
  const author = isRecord(value.author) ? value.author : {};
  const name =
    typeof author.displayName === "string" &&
    author.displayName.trim().length > 0
      ? author.displayName.trim()
      : "Someone";
  const content = isRecord(value.content) ? value.content : {};
  const body = Array.isArray(content.content) ? content.content : [];
  return {
    kind: "user",
    content: {
      ...content,
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: `${name} in Slack:` }],
        },
        ...body,
      ],
    },
    browserAnnotations: [],
  };
}

/**
 * Each Slack message in the frame degraded for a peer below 1.43, whose
 * payload union rejects the kind.
 */
function projectPreSlackMessageFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (supportsSlackMessages(negotiated)) return frame;
  return projectUserPayloadsInFrame(frame, projectSlackPayload);
}

/**
 * External messages and reply stamps first ride chat.subscribe 1.57.
 */

function projectExternalPayload(value: unknown): unknown {
  if (!isRecord(value) || value.kind !== "external") return value;
  const sender = isRecord(value.sender) ? value.sender : {};
  const name =
    typeof sender.displayName === "string" &&
    connectorHeaderLabel(sender.displayName)
      ? connectorHeaderLabel(sender.displayName)
      : null;
  const provider =
    typeof sender.provider === "string" && sender.provider.trim()
      ? connectorHeaderLabel(connectorProviderLabel(sender.provider.trim()))
      : "an external conversation";
  const content = isRecord(value.content) ? value.content : {};
  const body = Array.isArray(content.content)
    ? content.content.map(projectUnavailableAttachment)
    : [];
  const label = name === null ? `${provider} event` : `${name} in ${provider}`;
  return {
    kind: "user",
    content: {
      ...content,
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: `${label}:` }],
        },
        ...body,
      ],
    },
    browserAnnotations: [],
  };
}

function projectUnavailableAttachment(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if (
    value.type === "externalUnavailableAttachment" &&
    isRecord(value.attrs) &&
    typeof value.attrs.fileName === "string" &&
    value.attrs.availability === "unavailable"
  ) {
    return { type: "text", text: `${value.attrs.fileName} unavailable` };
  }
  if (!Array.isArray(value.content)) return value;
  const children: unknown[] = value.content;
  return {
    ...value,
    content: children.flatMap((child, index) => {
      const previous = children[index - 1];
      return isRecord(previous) &&
        previous.type === "externalUnavailableAttachment" &&
        isRecord(child) &&
        child.type === "externalUnavailableAttachment"
        ? [{ type: "text", text: " " }, projectUnavailableAttachment(child)]
        : [projectUnavailableAttachment(child)];
    }),
  };
}

function projectPreExternalMessageFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    negotiated?.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR
  )
    return frame;
  const projected = projectUserPayloadsInFrame(frame, projectExternalPayload);
  if (
    projected.kind === "blockDelta" &&
    isRecord(projected.event) &&
    "externalReply" in projected.event
  ) {
    const { externalReply: _externalReply, ...event } = projected.event;
    return { ...projected, event };
  }
  return projectTranscriptRows(projected, (row) => {
    if (
      !isRecord(row) ||
      row.role !== "assistant" ||
      !Array.isArray(row.blocks)
    )
      return row;
    const original = row.blocks;
    const blocks = original.map((block) => {
      if (!isRecord(block) || !("externalReply" in block)) return block;
      const { externalReply: _externalReply, ...rest } = block;
      return rest;
    });
    return blocks.every((block, index) => block === original[index])
      ? row
      : { ...row, blocks };
  });
}

function stripAnswerSelection(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((answer) => {
    if (!isRecord(answer)) return answer;
    const { selection: _selection, ...rest } = answer;
    return rest;
  });
}

/**
 * Drop `allowsCustomAnswer` from every question of one interview carrier.
 *
 * Stripped HERE - on the legacy path - and nowhere else. `1.7`+ take the
 * projector's identity return by design (`is identity on {1,7}`) and observe
 * the field, the same way they observe interview settlement; the freeze
 * boundary for questions is `@1.6`, which is exactly the set this path serves.
 *
 * Without it the projected frame would carry a field the frozen `@1.6`
 * contract then strips on parse, so `parse(projected)` would stop equalling
 * `projected` - the invariant the compat suite pins.
 */
function stripQuestionCustomAnswer(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map((question) => {
    if (!isRecord(question)) return question;
    const { allowsCustomAnswer: _allowsCustomAnswer, ...rest } = question;
    return rest;
  });
}

/**
 * Strip settlement from ONE interview block, leaving every other block and
 * every non-settlement key untouched.
 */
function projectInterviewBlock(
  block: Record<string, unknown>,
): Record<string, unknown> {
  const {
    outcome: _outcome,
    draftAnswers: _draftAnswers,
    settlement: _settlement,
    diagnostics: _diagnostics,
    delivery: _delivery,
    settlementExtensions: _settlementExtensions,
    ...rest
  } = block;
  return {
    ...rest,
    questions: stripQuestionCustomAnswer(block.questions),
    answers: stripAnswerSelection(block.answers),
  };
}

function projectBlocks(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const projected = value.map((block) => {
    if (!isRecord(block) || block.type !== "interview") return block;
    changed = true;
    return projectInterviewBlock(block);
  });
  return changed ? projected : value;
}

function projectUserAuthoredPayload(value: unknown): unknown {
  if (!isRecord(value) || value.kind !== "user") return value;
  if (!Object.hasOwn(value, "browserAnnotations")) return value;
  const { browserAnnotations: _browserAnnotations, ...rest } = value;
  return rest;
}

function projectMessage(value: unknown): unknown {
  if (!isRecord(value)) return value;
  if (value.role === "user") {
    const message = projectUserAuthoredPayload(value.message);
    return message === value.message ? value : { ...value, message };
  }
  if (value.role !== "assistant") return value;
  const blocks = projectBlocks(value.blocks);
  return blocks === value.blocks ? value : { ...value, blocks };
}

function projectMessages(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value.map(projectMessage);
}

function projectQueue(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.items)) return value;
  let changed = false;
  const items = value.items.map((item) => {
    if (!isRecord(item) || item.kind !== "prompt") return item;
    const message = projectUserAuthoredPayload(item.message);
    if (message === item.message) return item;
    changed = true;
    return { ...item, message };
  });
  return changed ? { ...value, items } : value;
}

/**
 * Drop `relaunchOnHostRestart` from a list of managed commands. `1.6` shipped
 * binding the command WITHOUT it (`managedCommandSchemaPreRelaunch`), and the
 * flag rides `1.7`+ only; the same strip serves the snapshot's set and the
 * `managedCommandsChanged` frame. Identity when nothing carries the key.
 */
function projectManagedCommands(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const projected = value.map((command) => {
    if (
      !isRecord(command) ||
      !Object.hasOwn(command, "relaunchOnHostRestart")
    ) {
      return command;
    }
    changed = true;
    const { relaunchOnHostRestart: _relaunchOnHostRestart, ...rest } = command;
    return rest;
  });
  return changed ? projected : value;
}

function projectSnapshot(
  frame: ProjectedChatSubscribeServerFrame,
): ProjectedChatSubscribeServerFrame {
  const snapshot = frame.snapshot;
  if (!isRecord(snapshot)) return frame;
  const chat = snapshot.chat;
  if (!isRecord(chat)) return frame;
  // Only rewrite the key when the snapshot carries it: a pre-`1.6` peer's
  // snapshot has already had the set stripped, and must not grow it back as
  // an explicit `undefined`.
  const managedCommands = Object.hasOwn(snapshot, "managedCommands")
    ? { managedCommands: projectManagedCommands(snapshot.managedCommands) }
    : {};
  return {
    ...frame,
    snapshot: {
      ...snapshot,
      queue: projectQueue(snapshot.queue),
      ...managedCommands,
      chat: {
        ...chat,
        messages: projectMessages(chat.messages),
        // The durable event log is the SECOND place interview settlement
        // reaches a subscriber, and the easier one to miss: it is metadata on
        // a chat event rather than a field on a block.
        events: projectChatEvents(chat.events),
      },
    },
  };
}

/**
 * Encode a live SERVER frame for the line the subscriber negotiated.
 *
 * This is the host→client counterpart of
 * `projectChatClientFrameForVersion`, and it lives here - in the protocol,
 * beside the frozen schemas - rather than in the host, so the shapes it
 * produces and the shapes `1.4`–`1.6` declare cannot drift apart in separate
 * repositories.
 *
 * It matters that this is a real projection and not "the old schema will drop
 * the extra keys anyway". A frozen zod schema stripping unknown keys is the
 * RECEIVER's parse, which proves nothing about what a host puts on the wire: a
 * host that never projects sends `1.7` bytes to a `1.6` peer and relies on
 * that peer's leniency, which is unknown-field parsing standing in for
 * negotiation - the exact anti-pattern the plan rules out. Projecting on the
 * send side means the bytes are honest for the negotiated line.
 *
 * Every `1.7`-only surface is covered, including the nested ones that are easy
 * to miss because they are several levels below the frame kind:
 *
 * - `snapshot` → `chat.messages[].blocks[]` interview blocks;
 * - `messageAccepted` → browser annotations on its user message;
 * - `blockDelta` → `interview.resolved` answers;
 * - `eventAppended` and the snapshot's `chat.events` → interview settlement
 *   metadata on durable chat events (see `INTERVIEW_SETTLEMENT_METADATA_KEY`);
 * - `interviewAnswered` → answers plus the delivery projection;
 * - `interviewErrored` → outcome, saved drafts and delivery;
 * - the snapshot's `managedCommands` and the `managedCommandsChanged` frame →
 *   `relaunchOnHostRestart` on each command (the `1.6` line binds the
 *   pre-relaunch command shape).
 *
 * Queue prompt items carry the same user-authored browser payload as accepted
 * messages, so snapshots and `queueChanged` frames project that payload too.
 */
function projectChatServerFrameBeforeUltracode(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  // The >=1.7 fast path still needs the newer draft-image cause downgrade,
  // which rides `CHAT_SUBSCRIBE_DRAFT_IMAGE_CAUSE_MINOR` - 1.12, not the 1.11
  // this line named while the work was in review.
  const bridgeProjected = projectChatActionAckForVersion(frame, negotiated);
  // BEFORE the 1.7 identity return: `chat.imported` shipped on the 1.8 line,
  // and a released 1.7 client's strict event enum fails the WHOLE snapshot on
  // an unknown member - so every pre-1.8 peer must never see the event. A
  // client that cannot render an import provenance row has nothing to do with
  // the value anyway.
  // A Slack message degrades to a plain user row first, so every older pass
  // below meets only the payload kinds its line names.
  const preImportSafe = projectPreCanvasAnnotationFrame(
    projectPreSlackMessageFrame(
      projectPreExternalMessageFrame(
        projectPreImportedFrame(bridgeProjected, negotiated),
        negotiated,
      ),
      negotiated,
    ),
    negotiated,
  );
  if (supportsV17(negotiated)) return preImportSafe;
  frame = preImportSafe;

  switch (frame.kind) {
    case "actionAck": {
      if (frame.action === "interviewDeliveryRetry") {
        throw new Error(
          "interviewDeliveryRetry action acknowledgement requires chat.subscribe@1.7 or newer",
        );
      }
      return frame;
    }
    case "snapshot": {
      return projectSnapshot(frame);
    }
    case "messageAccepted": {
      const message = projectMessage(frame.message);
      return message === frame.message ? frame : { ...frame, message };
    }
    case "queueChanged": {
      const queue = projectQueue(frame.queue);
      return queue === frame.queue ? frame : { ...frame, queue };
    }
    case "managedCommandsChanged": {
      const managedCommands = projectManagedCommands(frame.managedCommands);
      return managedCommands === frame.managedCommands
        ? frame
        : { ...frame, managedCommands };
    }
    case "eventAppended": {
      const event = projectChatEvent(frame.event);
      return event === frame.event ? frame : { ...frame, event };
    }
    case "blockDelta": {
      const event = frame.event;
      if (!isRecord(event)) return frame;
      // Questions travel on `interview.requested`, answers on
      // `interview.resolved` - two carriers on the same frame kind, so a strip
      // written for one silently misses the other.
      if (event.type === "interview.requested") {
        return {
          ...frame,
          event: {
            ...event,
            questions: stripQuestionCustomAnswer(event.questions),
          },
        };
      }
      if (event.type !== "interview.resolved") return frame;
      return {
        ...frame,
        event: { ...event, answers: stripAnswerSelection(event.answers) },
      };
    }
    case "interviewAnswered": {
      const {
        delivery: _delivery,
        settlementId: _settlementId,
        settlementSource: _settlementSource,
        ...rest
      } = frame;
      return { ...rest, answers: stripAnswerSelection(frame.answers) };
    }
    case "interviewErrored": {
      const {
        outcome: _outcome,
        draftAnswers: _draftAnswers,
        settlementId: _settlementId,
        settlementSource: _settlementSource,
        delivery: _delivery,
        ...rest
      } = frame;
      return rest;
    }
    default: {
      return frame;
    }
  }
}

// ─── Chat-event interview metadata (BOTH directions) ───────────────────────
//
// The outbound projector and the inbound normalizer bind the same vocabulary,
// so they live together: the keys below, the projection that removes them for
// a pre-`1.7` peer, and the neutralizer that refuses them from one. Splitting
// the pair across the file is what let the inbound half ship without the
// event-log door at all.

/**
 * The ONE metadata key a `1.7`+ host may use to attach interview settlement
 * facts to a durable chat event.
 *
 * A namespaced envelope, not flat keys, and the reason is concrete rather than
 * stylistic: the `interview.*` chat events ALREADY carry flat metadata on
 * `1.4`-`1.6` whose names collide with the settlement vocabulary. The durable
 * settlement writer itself puts `reason` and `code` on `interview.errored`
 * beside the envelope, and a forked request carries `carriedFromChatId` -
 * while the settlement payload has its own `source` and `reason`. A projector
 * that stripped settlement facts by flat name would delete those, silently
 * changing what `1.4`-`1.6` peers have always received.
 *
 * (`source: "traycer_a2a"` is the example that used to sit here, and it is
 * NOT one: the host sets it on a RUNTIME `interview.requested` event, whose
 * durable counterpart is written with `metadata: null`. Tests still use it as
 * a synthetic colliding key, which is exactly what it is.)
 *
 * So the canonical settlement ENVELOPE lives under this key, the projectors
 * remove every registered structured key (see
 * `INTERVIEW_STRUCTURED_METADATA_KEYS`) and filter answer selection, and
 * pre-existing flat metadata is untouched. Nested future facts go inside this
 * envelope and are removed wholesale - the same argument that puts future
 * block facts in `settlementExtensions`.
 *
 * "Under this key" describes the ENVELOPE, not the whole surface, and the
 * difference has already cost two rounds of leaks: the host writes flat
 * `answers`/`reason`/`code` beside it, a detached delivery carries its own
 * payload, and four further namespaced facts ride the same and other events.
 * This key is the replay authority for a settlement; it is not the only place
 * settlement-derived data is written.
 *
 * PHASE 2 OBLIGATION: the host must write `DurableInterviewSettlement` under
 * this key. Writing `outcome`/`draftAnswers`/`settlementId` flat onto the
 * metadata bag would leak them to every pre-`1.7` peer, because a typed
 * projector cannot strip a key it was never told about.
 */
export const INTERVIEW_SETTLEMENT_METADATA_KEY = "interviewSettlement";

/**
 * The opaque delivery envelope paired with a detached settlement. It is only
 * durable-repair input for the host (identity, owner, and exact provider
 * payload); a peer that negotiated `chat.subscribe` below `1.7` must not
 * observe this new metadata surface ON THAT STREAM.
 *
 * Scoped to the stream deliberately. Persistence is a different contract and
 * an intentionally lossless one: chat-sync publications and clones carry these
 * records verbatim to readers on older lines, by design, and normalizing them
 * there would corrupt the data rather than protect anyone. Every "must not
 * observe" in this file means "on a `chat.subscribe` line below `1.7`".
 */
export const INTERVIEW_DELIVERY_METADATA_KEY = "interviewDelivery";

/**
 * Metadata keys whose value is an array of interview ANSWERS, each of which
 * may carry `selection` under `1.7`.
 *
 * `answers` is the live one: `interview.resolved` events are written with
 * `metadata: { answers }`, so a `1.7` host's selection evidence reaches a
 * `1.4`-`1.6` peer through `snapshot.chat.events` and `eventAppended` unless
 * it is stripped here. Enumerated rather than discovered, so this never walks
 * into unrelated provider metadata looking for something answer-shaped.
 */
const INTERVIEW_ANSWER_METADATA_KEYS: ReadonlyArray<string> = ["answers"];

/**
 * The content-free companion fact proving a provider accepted an
 * already-settled delivery. Carries `settlementId` and `deliveryId` - `1.7`
 * identities both - on a durable `interview.errored` event.
 */
export const INTERVIEW_DELIVERY_ACCEPTANCE_METADATA_KEY =
  "interviewDeliveryAcceptance";

/**
 * The companion fact for the settlement→outbox repair path, carrying
 * `settlementId`, `diagnosticId`, `code` and `source`.
 */
export const INTERVIEW_DELIVERY_REPAIR_DIAGNOSTIC_METADATA_KEY =
  "interviewDeliveryRepairDiagnostic";

/**
 * The delivery identities a history rewrite cancelled, written on a
 * `history.deleted` event: `[{ settlementId, deliveryId, blockId }]`.
 *
 * The one structured interview fact that does NOT ride an `interview.*` event,
 * which is exactly why it outlived the first four - see
 * `INTERVIEW_METADATA_CHAT_EVENT_TYPES` below.
 */
export const DELETED_INTERVIEW_DELIVERIES_METADATA_KEY =
  "deletedInterviewDeliveries";

/**
 * EVERY `1.7`-only structured interview key a durable chat event's metadata
 * may carry, as one list both directions read.
 *
 * A list rather than four named deletions, and the reason is a bug this
 * already caused. The doc on `INTERVIEW_SETTLEMENT_METADATA_KEY` above states
 * the obligation plainly - "a typed projector cannot strip a key it was never
 * told about" - and the host then added the two companion keys below as its
 * OWN local constants while importing the first two from here. Protocol had
 * never heard of them, so both projectors passed them straight through to
 * every pre-`1.7` peer, `settlementId` included, for as long as they existed.
 *
 * So the vocabulary lives here and the host imports every key from it.
 *
 * REGISTERING A NEW FACT TAKES TWO EDITS, and the second is the one that gets
 * forgotten: add the key to this list, AND add its carrier event type to
 * `INTERVIEW_METADATA_CHAT_EVENT_TYPES` if it does not ride an `interview.*`
 * event. Either edit alone leaves the leak intact - both helpers check the
 * carrier before they ever reach this list, which is exactly how
 * `deletedInterviewDeliveries` survived on `history.deleted` while sitting one
 * `push` away from being covered.
 *
 * Neither edit is ENFORCED. This list is maintained by hand and the host's
 * `createEvent` takes an open record, so nothing detects a new key declared
 * elsewhere. That is a convention, and the two rounds of leaks above are what
 * it costs when the convention is not followed.
 *
 * `answers` is deliberately NOT here - it is a pre-`1.7` key whose CONTENTS
 * are filtered rather than removed, which is a different operation.
 */
const INTERVIEW_STRUCTURED_METADATA_KEYS: ReadonlyArray<string> = [
  INTERVIEW_SETTLEMENT_METADATA_KEY,
  INTERVIEW_DELIVERY_METADATA_KEY,
  INTERVIEW_DELIVERY_ACCEPTANCE_METADATA_KEY,
  INTERVIEW_DELIVERY_REPAIR_DIAGNOSTIC_METADATA_KEY,
  DELETED_INTERVIEW_DELIVERIES_METADATA_KEY,
];

/**
 * Event types whose METADATA can carry a `1.7` interview fact.
 *
 * Enumerated by what the metadata holds, not by what the event is about, and
 * that distinction is the whole reason this list has a name of its own. It was
 * `INTERVIEW_CHAT_EVENT_TYPES` - the three `interview.*` types - and under that
 * predicate a fifth structured key survived every widening of the KEY list,
 * because it rides `history.deleted`: a history rewrite cancels the delivery
 * obligations of the interviews it removed, and records which ones it
 * cancelled as `settlementId`/`deliveryId` pairs. No reading of "is this an
 * interview event" reaches it, so both directions returned at this gate before
 * the key list was ever consulted.
 *
 * The lesson is in the name: a gate that enumerates the SUBJECT will keep
 * missing carriers, because a fact travels on whatever event happens to know
 * it. Add an event type here the moment its metadata can hold one.
 *
 * Ordinary metadata on these events is untouched either way -
 * `history.deleted` keeps `fromMessageId`, its anchors and its counts, exactly
 * as every pre-`1.7` peer has always received them.
 */
const INTERVIEW_METADATA_CHAT_EVENT_TYPES: ReadonlyArray<string> = [
  "interview.requested",
  "interview.resolved",
  "interview.errored",
  "history.deleted",
];

/**
 * Project ONE durable chat event for a pre-`1.7` line.
 *
 * Returns the same reference when nothing needed changing, so a snapshot whose
 * events carry no interview settlement is not needlessly rebuilt.
 */
function projectChatEvent(event: unknown): unknown {
  if (!isRecord(event)) return event;
  if (typeof event.type !== "string") return event;
  if (!INTERVIEW_METADATA_CHAT_EVENT_TYPES.includes(event.type)) return event;
  const metadata = event.metadata;
  if (!isRecord(metadata)) return event;

  const structuredKeys = INTERVIEW_STRUCTURED_METADATA_KEYS.filter((key) =>
    Object.hasOwn(metadata, key),
  );
  const answerKeys = INTERVIEW_ANSWER_METADATA_KEYS.filter((key) =>
    Array.isArray(metadata[key]),
  );
  if (structuredKeys.length === 0 && answerKeys.length === 0) return event;

  const projectedMetadata: Record<string, unknown> = { ...metadata };
  for (const key of structuredKeys) {
    delete projectedMetadata[key];
  }
  for (const key of answerKeys) {
    projectedMetadata[key] = stripAnswerSelection(metadata[key]);
  }
  return { ...event, metadata: projectedMetadata };
}

/**
 * The inbound mirror of `projectChatEvent`: neutralize the `1.7`-only
 * interview metadata on ONE durable chat event received on a pre-`1.7` line.
 *
 * Deliberately NOT stated as "parsed with the live union", because on the
 * carrier this pass exists for it never is. `chatEventSchema.metadata` is
 * `record(string, unknown)`, so even a deep parse leaves these values opaque -
 * and on the `1.6` snapshot route the events are `z.custom` and not parsed at
 * all. This helper is the only thing between that metadata and a consumer,
 * which is why it validates the shapes it walks rather than trusting them.
 *
 * Deliberately adjacent to the projector, gated on the same event types and
 * the same enumerated keys. The event log reaches a subscriber through two
 * frames - a `snapshot`'s `chat.events` and `eventAppended` - and both call
 * this, so the projector's own claim ("selection evidence reaches a `1.4`-`1.6`
 * peer through `snapshot.chat.events` and `eventAppended` unless it is
 * stripped here") is now true in both directions.
 *
 * The settlement and delivery keys are DELETED, where the typed fields this
 * pass touches take their live neutral default instead (`null`, `[]` or `{}`,
 * per field). The difference is the carrier, not the intent: `metadata` is an
 * open record, so no consumer type promises those keys and ABSENT is exactly
 * the state a conforming pre-`1.7` peer produces - the same state
 * `projectChatEvent` hands one. A block or frame field, by contrast, is
 * declared present on the live type, so "unstated" there has to be spelled
 * with a value.
 *
 * `selection` inside `metadata.answers` is NULLED rather than deleted, and
 * that is deliberate canonicalization rather than a default this parse
 * supplies. `chatEventSchema.metadata` is `record(string, unknown)`, so those
 * answers never pass through `runtimeInterviewAnswerSchema` and a projected
 * legacy event leaves `selection` absent, not null. Null is chosen because it
 * is the one value the live answer schema calls "no evidence" wherever an
 * answer IS parsed, so every reader sees the same neutral whichever carrier it
 * came from. No consumer distinguishes absent from null here today; if one
 * ever must, delete it and this comment is the reason to revisit.
 *
 * Mutates in place, matching the rest of the receive-side passes. The
 * projector rebuilds because it must not touch the host's own frame; a
 * received frame is this client's alone.
 */
function neutralizeChatEventInterviewMetadata(event: unknown): void {
  if (!isRecord(event)) return;
  if (typeof event.type !== "string") return;
  if (!INTERVIEW_METADATA_CHAT_EVENT_TYPES.includes(event.type)) return;
  const metadata = event.metadata;
  if (!isRecord(metadata)) return;
  for (const key of INTERVIEW_STRUCTURED_METADATA_KEYS) {
    delete metadata[key];
  }
  for (const key of INTERVIEW_ANSWER_METADATA_KEYS) {
    neutralizeAnswerSelection(metadata[key]);
  }
}

const CHAT_SUBSCRIBE_V18_MINOR = 8;

function supportsV18(negotiated: SchemaVersion | null): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_V18_MINOR
  );
}

const CHAT_IMPORTED_EVENT_TYPE = "chat.imported";

function isImportedChatEvent(event: unknown): boolean {
  return isRecord(event) && event.type === CHAT_IMPORTED_EVENT_TYPE;
}

/**
 * Withhold `chat.imported` from every pre-`1.8` peer.
 *
 * An `eventAppended` carrying it THROWS - the host's send path catches and
 * drops the frame, the same drop `interviewDeliveryRetry` takes - because
 * there is no older shape to project it onto. A snapshot instead filters the
 * event out of the durable log, since the snapshot itself must still land.
 */
function projectPreImportedFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (supportsV18(negotiated)) return frame;
  if (frame.kind === "eventAppended") {
    if (isImportedChatEvent(frame.event)) {
      throw new Error(
        "chat.imported event requires chat.subscribe@1.8 or newer",
      );
    }
    return frame;
  }
  if (frame.kind !== "snapshot") return frame;
  const snapshot = frame.snapshot;
  if (!isRecord(snapshot)) return frame;
  const chat = snapshot.chat;
  if (!isRecord(chat)) return frame;
  const events = chat.events;
  if (!Array.isArray(events)) return frame;
  if (!events.some(isImportedChatEvent)) return frame;
  return {
    ...frame,
    snapshot: {
      ...snapshot,
      chat: {
        ...chat,
        events: events.filter((event) => !isImportedChatEvent(event)),
      },
    },
  };
}

function projectChatEvents(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const projected = value.map((event) => {
    const next = projectChatEvent(event);
    if (next !== event) changed = true;
    return next;
  });
  return changed ? projected : value;
}

/** Below 1.30 the host omits operation blocks/events for non-markdown kinds. */
export const CHAT_SUBSCRIBE_HTML_ARTIFACTS_MINOR = 30;

/** Older peers receive the tool row without its inline artifact stamp. */
export const CHAT_SUBSCRIBE_ARTIFACT_STAMP_MINOR = 31;

/**
 * Older peers receive a bot's send without the post it wrote
 * (`tool_call.botSendReceipt`, Tracy Bots T94). It rides the unreleased
 * `1.40`; the host deletes the key below it.
 */
export const CHAT_SUBSCRIBE_BOT_SEND_RECEIPT_MINOR = 40;

/** Older peers receive accumulated changes without new-kind artifact tags. */
export const CHAT_SUBSCRIBE_CHECKPOINT_ARTIFACT_KINDS_MINOR = 33;

/**
 * Older peers receive a send to the person without the message of theirs it
 * answers (`tool_call.quotedPersonMessage`), on rows and on
 * `tool_call.completed`; the host deletes the key below it.
 *
 * 1.52 is unreleased: no release tag speaks it. It was 1.50 until `main`
 * took 1.50 for the sandbox card, and 1.51 until `main` took 1.51 for shells
 * on another host; if `main` reaches its own 1.52 first, this line is
 * renumbered above main's at the merge, and this threshold moves with it.
 * Once a released host speaks 1.52, a new field needs a new minor, a strip
 * below it and a `COMPATIBILITY.md` entry.
 */
export const CHAT_SUBSCRIBE_QUOTED_PERSON_MESSAGE_MINOR = 52;

/**
 * Older peers receive no `personWriteChanged` frame (dropped, never a floor)
 * and a snapshot without `chatKind` and `personWriteRefusal`: the chat's own
 * host's answer to a person's write. A reader takes the keys' absence as
 * unknown, never as open.
 *
 * Rides the same unreleased 1.52 as
 * {@link CHAT_SUBSCRIBE_QUOTED_PERSON_MESSAGE_MINOR}, under its rule: if
 * `main` reaches its own 1.52 first, this line is renumbered above main's at
 * the merge and this threshold moves with it; once a released host speaks
 * 1.52, a new field needs a new minor, a strip below it and a
 * `COMPATIBILITY.md` entry.
 */
export const CHAT_SUBSCRIBE_PERSON_WRITE_MINOR = 52;

/**
 * Older peers receive the bot's `traycer_react` call without the reaction it
 * made (`tool_call.personReaction`), on rows and on `tool_call.completed`;
 * the host deletes the key below it. 1.52 is released, so this is a new minor
 * (`COMPATIBILITY.md`, "Reactions").
 */
export const CHAT_SUBSCRIBE_PERSON_REACTION_MINOR = 53;

/**
 * The host handles reactions: it checks a person's reaction against the
 * chat, delivers it to the bot as a reaction line, and gives the bot
 * `traycer_react`. 1.53 to 1.55 carry reactions' fields, but hosts were
 * released serving them without that handling: such a host runs a reaction's
 * content as a typed message (its text is the emoji). A client offers a
 * person's reaction only from this minor
 * ({@link chatSubscribeHostHandlesPersonReaction}). The schema is 1.55's.
 *
 * Coupled to the reactions host PR in the root repository. Do not advance the root pin across this commit without it.
 */
export const CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR = 56;

export function chatSubscribeHostHandlesPersonReaction(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR
  );
}

/**
 * Skeleton entries as the negotiated line carries them: below 1.53 without
 * `personReaction` or `usage.costEstimated`, which those lines' frozen entry
 * does not have. The host projects outbound skeleton frames AND its resume
 * digest through this one function, so a client agrees on every block its
 * line can see.
 */
export function rowSkeletonEntriesForLine(
  entries: readonly RowSkeletonEntry[],
  negotiated: SchemaVersion | null,
): readonly RowSkeletonEntry[] {
  const projected: readonly RowSkeletonEntry[] =
    chatSubscribeSupportsOutsideActivity(negotiated) ||
    !entries.some((entry) => "outside" in entry)
      ? entries
      : entries.map(({ outside: _outside, ...entry }) => entry);
  const entriesForPeer =
    supportsWorkerAnswer(negotiated) ||
    !projected.some(
      (entry) =>
        entry.outside?.kind === "arrival" && entry.outside.workerAnswer,
    )
      ? projected
      : projected.map((entry) => {
          if (entry.outside?.kind !== "arrival" || !entry.outside.workerAnswer)
            return entry;
          const { workerAnswer: _answer, ...outside } = entry.outside;
          return { ...entry, outside };
        });
  const withoutFocused = rowSkeletonEntriesWithoutFocused(
    entriesForPeer,
    negotiated,
  );
  if (chatSubscribeSupportsPersonReaction(negotiated)) return withoutFocused;
  if (
    !withoutFocused.some(
      (entry) =>
        entry.personReaction !== undefined ||
        entry.usage?.costEstimated !== undefined,
    )
  ) {
    return withoutFocused;
  }
  return withoutFocused.map((entry) => {
    const { personReaction: _personReaction, ...rest } = entry;
    if (entry.usage?.costEstimated === undefined) {
      return rest;
    }
    const { costEstimated: _costEstimated, ...usage } = entry.usage;
    return { ...rest, usage };
  });
}

/**
 * Below 1.72 an entry carries neither `focusedClass` nor
 * `focusedExchangeAgentIds`. A host only stamps them on a subscription that
 * asked for a Focused index, which a line below 1.72 cannot, so this is the
 * guard and not the usual path.
 */
function rowSkeletonEntriesWithoutFocused(
  entries: readonly RowSkeletonEntry[],
  negotiated: SchemaVersion | null,
): readonly RowSkeletonEntry[] {
  if (chatSubscribeSupportsFocusedIndex(negotiated)) return entries;
  if (
    !entries.some(
      (entry) =>
        entry.focusedClass !== undefined ||
        entry.focusedExchangeAgentIds !== undefined,
    )
  ) {
    return entries;
  }
  return entries.map(
    ({
      focusedClass: _focusedClass,
      focusedExchangeAgentIds: _focusedExchangeAgentIds,
      ...rest
    }) => rest,
  );
}

/**
 * Whether the negotiated line carries Focused view's own index
 * (`CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR`): a client opens with `focused` only
 * then, and a host answers `snapshot.focusedIndex` only then.
 */
export function chatSubscribeSupportsFocusedIndex(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR
  );
}

export function chatSubscribeSupportsIndexSuffix(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR
  );
}

/**
 * Whether the negotiated line's schema carries reactions' fields (the bot's
 * stamp and the skeleton flag). Not the gate for offering a person's
 * reaction: that is {@link chatSubscribeHostHandlesPersonReaction}.
 */
export function chatSubscribeSupportsPersonReaction(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_PERSON_REACTION_MINOR
  );
}
export function chatSubscribeSupportsPersonWrite(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_PERSON_WRITE_MINOR
  );
}
export function chatSubscribeSupportsHistoryFact(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_HISTORY_FACT_MINOR
  );
}

/**
 * Older peers receive no request an agent raised: no `request` stamp on a
 * `tool_call` or `approval` block, no `request.stamped` delta and no
 * `request.*` event; the host deletes the stamp and drops the delta and the
 * events below it.
 */
export const CHAT_SUBSCRIBE_REQUEST_MINOR = 54;

export const CHAT_SUBSCRIBE_RETIREMENT_HOLD_MINOR = 55;

export function chatSubscribeSupportsRetirementHold(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_RETIREMENT_HOLD_MINOR
  );
}

export const CHAT_SUBSCRIBE_ULTRACODE_MINOR = 41;

export function chatLineCarriesUltracode(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_ULTRACODE_MINOR
  );
}

function stripRunSettingsField(
  value: unknown,
  field: "ultracode" | "profileBinding",
): unknown {
  if (!isRecord(value) || !(field in value)) return value;
  const { [field]: _hidden, ...settings } = value;
  return settings;
}

function projectRunSettingsQueue(
  value: unknown,
  field: "ultracode" | "profileBinding",
): unknown {
  if (!isRecord(value) || !Array.isArray(value.items)) return value;
  let changed = false;
  const items = value.items.map((item: unknown) => {
    if (!isRecord(item) || item.kind !== "prompt") return item;
    const settings = stripRunSettingsField(item.settings, field);
    if (settings === item.settings) return item;
    changed = true;
    return { ...item, settings };
  });
  return changed ? { ...value, items } : value;
}

function projectRunSettingsTupleFields(
  value: Record<string, unknown>,
  keys: ReadonlyArray<string>,
  field: "ultracode" | "profileBinding",
): Record<string, unknown> {
  let projected = value;
  for (const key of keys) {
    const settings = stripRunSettingsField(value[key], field);
    if (settings !== value[key]) {
      projected = { ...projected, [key]: settings };
    }
  }
  return projected;
}

/** Only the declared tuple carriers, never arbitrary transcript/metadata trees. */
function projectRunSettingsContainers(
  value: Record<string, unknown>,
  field: "ultracode" | "profileBinding",
): Record<string, unknown> {
  let projected = value;
  if (isRecord(value.chat)) {
    const chat = projectRunSettingsTupleFields(value.chat, ["settings"], field);
    if (chat !== value.chat) projected = { ...projected, chat };
  }
  const queue = projectRunSettingsQueue(value.queue, field);
  if (queue !== value.queue) projected = { ...projected, queue };
  if (isRecord(value.pendingFallback)) {
    const fallback = value.pendingFallback;
    let pendingFallback = projectRunSettingsTupleFields(
      fallback,
      ["failedTuple", "targetTuple"],
      field,
    );
    if (isRecord(fallback.impendingAction)) {
      const impendingAction = projectRunSettingsTupleFields(
        fallback.impendingAction,
        ["target"],
        field,
      );
      if (impendingAction !== fallback.impendingAction) {
        pendingFallback = { ...pendingFallback, impendingAction };
      }
    }
    if (pendingFallback !== fallback) {
      projected = { ...projected, pendingFallback };
    }
  }
  if (isRecord(value.pendingReturn)) {
    const pendingReturn = projectRunSettingsTupleFields(
      value.pendingReturn,
      ["preferredTuple", "fallbackTuple"],
      field,
    );
    if (pendingReturn !== value.pendingReturn) {
      projected = { ...projected, pendingReturn };
    }
  }
  if (isRecord(value.lastFailedAttempt)) {
    const lastFailedAttempt = projectRunSettingsTupleFields(
      value.lastFailedAttempt,
      ["failedTuple"],
      field,
    );
    if (lastFailedAttempt !== value.lastFailedAttempt) {
      projected = { ...projected, lastFailedAttempt };
    }
  }
  return projected;
}

/** Older stream lines carry the tuple without the per-chat request. */
function omitChatClientFrameSettingsField(
  frame: ProjectedChatSubscribeClientFrame,
  field: "ultracode" | "profileBinding",
): ProjectedChatSubscribeClientFrame {
  switch (frame.kind) {
    case "send":
    case "editUserMessage":
    case "queueSettingsUpdate":
    case "queueSettingsRestamp": {
      const settings = stripRunSettingsField(frame.settings, field);
      return settings === frame.settings ? frame : { ...frame, settings };
    }
    case "queueSteerNow": {
      const newSettings = stripRunSettingsField(frame.newSettings, field);
      return newSettings === frame.newSettings
        ? frame
        : { ...frame, newSettings };
    }
    default:
      return frame;
  }
}

export function chatSubscribeSupportsSendCheck(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated?.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_SEND_CHECK_MINOR
  );
}

export function projectChatClientFrameForVersion(
  frame: ChatSubscribeClientFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeClientFrame {
  if (
    frame.kind === "checkSend" &&
    !chatSubscribeSupportsSendCheck(negotiated)
  ) {
    throw new Error(
      `checkSend requires chat.subscribe@1.${CHAT_SUBSCRIBE_SEND_CHECK_MINOR} or newer`,
    );
  }
  if (
    frame.kind === "resolveWaitingTriggers" ||
    frame.kind === "dismissWaitingTrigger"
  ) {
    requireDeferredTriggers(frame.kind, negotiated);
  }
  if (frame.kind === "requestSecretSaved") requireSecretSaved(negotiated);
  if (
    frame.kind === "retryHistoryBackfill" &&
    !chatSubscribeSupportsHistoryFact(negotiated)
  ) {
    throw new Error(
      `retryHistoryBackfill requires chat.subscribe@1.${CHAT_SUBSCRIBE_HISTORY_FACT_MINOR} or newer`,
    );
  }
  let projected = projectChatClientFrameBeforeUltracode(frame, negotiated);
  // A null choice is "unchanged" and leaves a lower line's bytes as they were;
  // a real choice cannot be carried there, and dropping it would run the
  // prompt in a workspace the person did not pick.
  if (
    projected.kind === "queueEdit" &&
    "worktreeIntent" in projected &&
    !carriesQueuedWorktreeIntent(negotiated)
  ) {
    const { worktreeIntent, ...rest } = projected;
    if (worktreeIntent !== null && worktreeIntent !== undefined) {
      throw new Error(
        `queueEdit.worktreeIntent requires chat.subscribe@1.${CHAT_SUBSCRIBE_QUEUED_WORKTREE_INTENT_MINOR} or newer`,
      );
    }
    projected = rest;
  }
  if (
    projected.kind === "send" &&
    "spoken" in projected &&
    !(
      negotiated?.major === 1 &&
      negotiated.minor >= CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR
    )
  ) {
    const { spoken: _spoken, ...rest } = projected;
    projected = rest;
  }
  if (
    negotiated === null ||
    negotiated.major !== 1 ||
    negotiated.minor < CHAT_SUBSCRIBE_PROVIDER_SELECTION_MINOR
  ) {
    projected = omitChatClientFrameSettingsField(projected, "profileBinding");
  }
  return chatLineCarriesUltracode(negotiated)
    ? projected
    : omitChatClientFrameSettingsField(projected, "ultracode");
}

/**
 * The first minor whose delivery carries the opening's `worktreeIntent`, on the
 * snapshot's `messageDelivery` and on `messageDeliveryChanged.delivery`. A lower
 * peer's bytes stay what they were.
 */
export const CHAT_SUBSCRIBE_DELIVERY_INTENT_MINOR = 42;

function deliveryForMinor(delivery: unknown, minor: number): unknown {
  if (!isRecord(delivery)) return delivery;
  let projected = delivery;
  if (
    minor < CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR &&
    "senderUserId" in projected
  ) {
    const { senderUserId: _senderUserId, ...rest } = projected;
    projected = rest;
  }
  if (
    minor < CHAT_SUBSCRIBE_DELIVERY_INTENT_MINOR &&
    "worktreeIntent" in projected
  ) {
    const { worktreeIntent: _worktreeIntent, ...rest } = projected;
    projected = rest;
  }
  return projected;
}

function projectMessageDeliveryFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  const minor = negotiated?.major === 1 ? negotiated.minor : -1;
  if (frame.kind === "messageDeliveryChanged") {
    const delivery = deliveryForMinor(frame.delivery, minor);
    return delivery === frame.delivery ? frame : { ...frame, delivery };
  }
  if (frame.kind !== "snapshot" || !isRecord(frame.snapshot)) return frame;
  const messageDelivery = deliveryForMinor(
    frame.snapshot.messageDelivery,
    minor,
  );
  return messageDelivery === frame.snapshot.messageDelivery
    ? frame
    : { ...frame, snapshot: { ...frame.snapshot, messageDelivery } };
}

/**
 * Older peers receive an agent's tool row without the feedback it drafted
 * (`tool_call.feedbackDraft`). It rides the unreleased `1.42`.
 */
export const CHAT_SUBSCRIBE_FEEDBACK_DRAFT_MINOR = 42;

function supportsFeedbackDrafts(negotiated: SchemaVersion | null): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_FEEDBACK_DRAFT_MINOR
  );
}

function projectFeedbackDraftRow(row: unknown, keepStamp: boolean): unknown {
  if (!isRecord(row) || row.role !== "assistant" || !Array.isArray(row.blocks))
    return row;
  const original = row.blocks;
  const blocks = original.map((block) => {
    if (!isRecord(block)) return block;
    if (!keepStamp && "feedbackDraft" in block) {
      const {
        feedbackDraft: _stamp,
        feedbackDraftOrigin: _origin,
        ...rest
      } = block;
      return rest;
    }
    if ("feedbackDraftOrigin" in block) {
      const { feedbackDraftOrigin: _origin, ...rest } = block;
      return rest;
    }
    return block;
  });
  if ("feedbackDraft" in row) {
    const { feedbackDraft: _projection, ...rest } = row;
    return { ...rest, blocks };
  }
  return blocks.every((block, index) => block === original[index])
    ? row
    : { ...row, blocks };
}

function projectFeedbackDraftContainer(
  value: unknown,
  keepStamp: boolean,
): unknown {
  if (!isRecord(value) || !Array.isArray(value.messages)) return value;
  const original = value.messages;
  const messages = original.map((row) =>
    projectFeedbackDraftRow(row, keepStamp),
  );
  return messages.every((message, index) => message === original[index])
    ? value
    : { ...value, messages };
}

function projectFeedbackDraftFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (negotiated !== null && negotiated.major === 1 && negotiated.minor >= 45)
    return frame;
  const keepStamp = supportsFeedbackDrafts(negotiated);
  if (frame.kind === "range") {
    const range = projectFeedbackDraftContainer(frame.range, keepStamp);
    return range === frame.range ? frame : { ...frame, range };
  }
  if (frame.kind !== "snapshot" || !isRecord(frame.snapshot)) return frame;
  const original = frame.snapshot;
  const chat = projectFeedbackDraftContainer(original.chat, keepStamp);
  const tail = projectFeedbackDraftContainer(original.tail, keepStamp);
  if (chat === original.chat && tail === original.tail) return frame;
  const snapshot = { ...original };
  if (chat !== original.chat) snapshot.chat = chat;
  if (tail !== original.tail) snapshot.tail = tail;
  return { ...frame, snapshot };
}

/** Dispatch provenance is served only on chat.subscribe@1.44 and newer. */
const CHAT_SUBSCRIBE_PROVIDER_SELECTION_MINOR = 44;

function stripProviderSelectionFromEvent(value: unknown): unknown {
  if (!isRecord(value) || !("providerSelection" in value)) return value;
  const { providerSelection: _providerSelection, ...event } = value;
  return event;
}

function stripProviderSelectionFromContainer(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.events)) return value;
  const original = value.events;
  const events = original.map(stripProviderSelectionFromEvent);
  return events.every((event, index) => event === original[index])
    ? value
    : { ...value, events };
}

function projectProviderSelectionFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_PROVIDER_SELECTION_MINOR
  )
    return frame;
  if (frame.kind === "eventAppended") {
    const event = stripProviderSelectionFromEvent(frame.event);
    return event === frame.event ? frame : { ...frame, event };
  }
  if (frame.kind === "range") {
    const range = stripProviderSelectionFromContainer(frame.range);
    return range === frame.range ? frame : { ...frame, range };
  }
  if (frame.kind !== "snapshot" || !isRecord(frame.snapshot)) return frame;
  const original = frame.snapshot;
  const chat = stripProviderSelectionFromContainer(original.chat);
  const tail = stripProviderSelectionFromContainer(original.tail);
  if (chat === original.chat && tail === original.tail) return frame;
  const snapshot = { ...original };
  if (chat !== original.chat) snapshot.chat = chat;
  if (tail !== original.tail) snapshot.tail = tail;
  return { ...frame, snapshot };
}

/**
 * The first minor whose queued prompt item carries its own `worktreeIntent`
 * (on the snapshot's queue and on `queueChanged`) and whose `queueEdit` may
 * carry one. A literal for the reason {@link CHAT_SUBSCRIBE_OPEN_HARNESS_MINOR}
 * is one. A lower peer's bytes stay what they were in both directions.
 */
export const CHAT_SUBSCRIBE_QUEUED_WORKTREE_INTENT_MINOR = 47;

function carriesQueuedWorktreeIntent(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_QUEUED_WORKTREE_INTENT_MINOR
  );
}

/**
 * Keys of a queued prompt item and the first minor that carries each. A peer
 * below it receives the item without the key.
 */
const QUEUED_PROMPT_KEY_MINORS = [
  ["worktreeIntent", CHAT_SUBSCRIBE_QUEUED_WORKTREE_INTENT_MINOR],
  ["spoken", CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR],
] as const;

function omitQueuedItemKeys(queue: unknown, keys: readonly string[]): unknown {
  if (!isRecord(queue) || !Array.isArray(queue.items)) return queue;
  const original: unknown[] = queue.items;
  const items = original.map((item) =>
    isRecord(item) ? withoutKeys(item, keys) : item,
  );
  return items.every((item, index) => item === original[index])
    ? queue
    : { ...queue, items };
}

function projectQueuedPromptKeysFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  const keysTheLineLacks = QUEUED_PROMPT_KEY_MINORS.filter(
    ([, minor]) => !(negotiated?.major === 1 && negotiated.minor >= minor),
  ).map(([key]) => key);
  if (keysTheLineLacks.length === 0) return frame;
  if (frame.kind === "queueChanged") {
    const queue = omitQueuedItemKeys(frame.queue, keysTheLineLacks);
    return queue === frame.queue ? frame : { ...frame, queue };
  }
  if (frame.kind !== "snapshot" || !isRecord(frame.snapshot)) return frame;
  const queue = omitQueuedItemKeys(frame.snapshot.queue, keysTheLineLacks);
  return queue === frame.snapshot.queue
    ? frame
    : { ...frame, snapshot: { ...frame.snapshot, queue } };
}

/**
 * Below `1.60` a range answer carries no record tags. It never leaves a record
 * out there either, since only a `1.60` request can declare one; dropping the
 * key keeps an older line's frame exactly its own.
 */
function projectHeldRecordsFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    frame.kind === "range" &&
    isRecord(frame.range) &&
    "heldTurn" in frame.range &&
    (negotiated?.major !== 1 ||
      negotiated.minor < CHAT_SUBSCRIBE_HELD_TURN_MINOR)
  ) {
    // The producer must select a complete native answer before projecting to an older line.
    const { heldTurn: _heldTurn, ...range } = frame.range;
    frame = { ...frame, range };
  }
  if (
    chatSubscribeSupportsHeldRecords(negotiated) ||
    frame.kind !== "range" ||
    !isRecord(frame.range) ||
    !("recordTags" in frame.range || "omitted" in frame.range)
  )
    return frame;
  const { recordTags: _recordTags, omitted: _omitted, ...range } = frame.range;
  return { ...frame, range };
}

/**
 * Block stamps and the first minor that carries each. A peer below it receives
 * rows and block events without the stamp.
 */
const BLOCK_STAMP_MINORS = [
  ["connectorProposal", CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR],
  ["nextSteps", CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR],
  ["reading", CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR],
  ["connectorPost", CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR],
  ["connectorLine", CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR],
  ["answersEvent", CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR],
] as const;

function withoutKeys(
  value: Record<string, unknown>,
  keys: readonly string[],
): Record<string, unknown> {
  if (!keys.some((key) => key in value)) return value;
  return Object.fromEntries(
    Object.entries(value).filter(([key]) => !keys.includes(key)),
  );
}

function projectToolCallStampsFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  const stampsTheLineLacks: string[] = BLOCK_STAMP_MINORS.filter(
    ([, minor]) => !(negotiated?.major === 1 && negotiated.minor >= minor),
  ).map(([stamp]) => stamp);
  if (stampsTheLineLacks.length === 0) return frame;
  if (frame.kind === "blockDelta") {
    if (!isRecord(frame.event)) return frame;
    if (
      frame.event.type === "connector_line.stamped" &&
      stampsTheLineLacks.includes("connectorLine")
    ) {
      throw new Error(
        `connector_line.stamped requires chat.subscribe@1.${CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR} or newer`,
      );
    }
    const event = withoutKeys(frame.event, stampsTheLineLacks);
    return event === frame.event ? frame : { ...frame, event };
  }
  return projectTranscriptRows(frame, (row) => {
    if (
      !isRecord(row) ||
      row.role !== "assistant" ||
      !Array.isArray(row.blocks)
    )
      return row;
    const original: unknown[] = row.blocks;
    const blocks = original.map((block) =>
      isRecord(block) ? withoutKeys(block, stampsTheLineLacks) : block,
    );
    return blocks.every((block, index) => block === original[index])
      ? row
      : { ...row, blocks };
  });
}

export function chatSubscribeSupportsOutsideActivity(
  version: SchemaVersion | null,
): boolean {
  return (
    version?.major === 1 &&
    version.minor >= CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR
  );
}

function withoutOutside(value: unknown): unknown {
  if (!isRecord(value) || !("outside" in value)) return value;
  const { outside: _outside, ...entry } = value;
  return entry;
}

export function supportsWorkerAnswer(version: SchemaVersion | null): boolean {
  return (
    version?.major === 1 && version.minor >= CHAT_SUBSCRIBE_WORKER_ANSWER_MINOR
  );
}

function withoutWorkerAnswer(entry: unknown): unknown {
  if (
    !isRecord(entry) ||
    !isRecord(entry.outside) ||
    !("workerAnswer" in entry.outside)
  )
    return entry;
  return { ...entry, outside: withoutKeys(entry.outside, ["workerAnswer"]) };
}

function projectIndexEntries(
  value: unknown,
  project: (entry: unknown) => unknown,
): unknown {
  if (!isRecord(value)) return value;
  let projected = value;
  for (const key of ["entries", "updated"]) {
    const items: unknown = value[key];
    if (!Array.isArray(items)) continue;
    const updates = key === "updated" || value.type === "updated";
    const entries = items.map((item: unknown) => {
      if (!updates || !isRecord(item)) return project(item);
      const entry = project(item.entry);
      return entry === item.entry ? item : { ...item, entry };
    });
    if (entries.some((entry, index) => entry !== items[index]))
      projected = { ...projected, [key]: entries };
  }
  return projected;
}

function projectOutsideIndex(
  frame: ProjectedChatSubscribeServerFrame,
  project: (entry: unknown) => unknown,
): ProjectedChatSubscribeServerFrame {
  if (frame.kind === "skeletonChunk") {
    const chunk = projectIndexEntries(frame.chunk, project);
    return chunk === frame.chunk ? frame : { ...frame, chunk };
  }
  if (frame.kind === "indexChanged" && Array.isArray(frame.changes)) {
    const original: unknown[] = frame.changes;
    const changes = original.map((change) =>
      projectIndexEntries(change, project),
    );
    return changes.every((item, index) => item === original[index])
      ? frame
      : { ...frame, changes };
  }
  if (frame.kind === "snapshot" && isRecord(frame.snapshot)) {
    if (project === withoutWorkerAnswer) {
      const { indexSuffix, compactIndexSuffix } = frame.snapshot;
      const suffix = projectIndexEntries(indexSuffix, project);
      let compact = compactIndexSuffix;
      if (
        isRecord(compactIndexSuffix) &&
        Array.isArray(compactIndexSuffix.rows)
      ) {
        const original: unknown[] = compactIndexSuffix.rows;
        const rows = original.map(project);
        if (
          "answers" in compactIndexSuffix ||
          rows.some((row, i) => row !== original[i])
        )
          compact = { ...withoutKeys(compactIndexSuffix, ["answers"]), rows };
      }
      if (suffix === indexSuffix && compact === compactIndexSuffix)
        return frame;
      return {
        ...frame,
        snapshot: {
          ...frame.snapshot,
          ...(suffix !== indexSuffix && { indexSuffix: suffix }),
          ...(compact !== compactIndexSuffix && {
            compactIndexSuffix: compact,
          }),
        },
      };
    }
    const { openingRows, compactIndexSuffix, ...withoutRows } = frame.snapshot;
    const suffix = withoutRows.indexSuffix;
    // A long 1.76 primer is optional. Earlier readers get the same rows
    // from the index stream and cannot decode more than 256 here.
    if (
      isRecord(suffix) &&
      Array.isArray(suffix.entries) &&
      suffix.entries.length > 256
    ) {
      const { indexSuffix: _indexSuffix, ...snapshot } = withoutRows;
      return { ...frame, snapshot };
    }
    const indexSuffix = projectIndexEntries(suffix, project);
    if (indexSuffix !== suffix)
      return { ...frame, snapshot: { ...withoutRows, indexSuffix } };
    if (openingRows !== undefined || compactIndexSuffix !== undefined)
      return { ...frame, snapshot: withoutRows };
  }
  return frame;
}

/** Below 1.72 a snapshot never says it is numbered in a Focused index. */
function projectFocusedIndexFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    frame.kind === "snapshot" &&
    isRecord(frame.snapshot) &&
    "indexSuffix" in frame.snapshot &&
    !chatSubscribeSupportsIndexSuffix(negotiated)
  ) {
    const { indexSuffix: _indexSuffix, ...snapshot } = frame.snapshot;
    frame = { ...frame, snapshot };
  }
  if (!chatSubscribeSupportsOutsideActivity(negotiated))
    frame = projectOutsideIndex(frame, withoutOutside);
  else if (!supportsWorkerAnswer(negotiated))
    frame = projectOutsideIndex(frame, withoutWorkerAnswer);
  if (!supportsWorkerAnswer(negotiated)) {
    const project = (row: unknown) => {
      if (
        !isRecord(row) ||
        row.role !== "user" ||
        !isRecord(row.message) ||
        row.message.kind !== "external" ||
        !("workerAnswer" in row.message)
      )
        return row;
      return { ...row, message: withoutKeys(row.message, ["workerAnswer"]) };
    };
    if (frame.kind === "messageAccepted") {
      const message = project(frame.message);
      if (message !== frame.message) frame = { ...frame, message };
    } else frame = projectTranscriptRows(frame, project);
  }
  if (chatSubscribeSupportsFocusedIndex(negotiated)) return frame;
  if (
    frame.kind === "snapshot" &&
    isRecord(frame.snapshot) &&
    "focusedIndex" in frame.snapshot
  ) {
    const { focusedIndex: _focusedIndex, ...snapshot } = frame.snapshot;
    return { ...frame, snapshot };
  }
  if (frame.kind === "indexChanged" && "derived" in frame) {
    const { derived: _derived, ...rest } = frame;
    return rest;
  }
  return frame;
}

function projectCodexGoalFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (chatSubscribeSupportsCodexGoal(negotiated)) return frame;
  if (frame.kind === "codexGoalChanged") {
    throw new Error(
      `codexGoalChanged requires chat.subscribe@1.${CHAT_SUBSCRIBE_CODEX_GOAL_MINOR} or newer`,
    );
  }
  if (
    frame.kind === "snapshot" &&
    isRecord(frame.snapshot) &&
    "codexGoal" in frame.snapshot
  ) {
    const { codexGoal: _codexGoal, ...snapshot } = frame.snapshot;
    return { ...frame, snapshot };
  }
  return frame;
}

function projectEnvironmentSecretsFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    chatSubscribeSupportsSecretSaved(negotiated) ||
    frame.kind !== "snapshot" ||
    !isRecord(frame.snapshot) ||
    !("environmentSecretsUsable" in frame.snapshot)
  )
    return frame;
  const { environmentSecretsUsable: _usable, ...snapshot } = frame.snapshot;
  return { ...frame, snapshot };
}

function projectHistoryFactFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (chatSubscribeSupportsHistoryFact(negotiated)) return frame;
  if (
    frame.kind === "snapshot" &&
    isRecord(frame.snapshot) &&
    "history" in frame.snapshot
  ) {
    const { history: _history, ...snapshot } = frame.snapshot;
    return { ...frame, snapshot };
  }
  return frame;
}

/** A legacy subscriber receives the original body windows without proof fields. */
function legacyTranscriptFrame(
  frame: ProjectedChatSubscribeServerFrame,
): ProjectedChatSubscribeServerFrame {
  if (frame.kind === "record" || frame.kind === "turn" || frame.kind === "part")
    throw new Error(
      `Record publications require chat.subscribe@1.${CHAT_SUBSCRIBE_RECORDS_MINOR}`,
    );
  if (
    frame.kind === "openingTranscript" &&
    isRecord(frame.tail) &&
    "recordTags" in frame.tail
  )
    return { ...frame, tail: withoutKeys(frame.tail, ["recordTags"]) };
  if (
    frame.kind === "skeletonChunk" &&
    isRecord(frame.chunk) &&
    "recordIndexRevision" in frame.chunk
  )
    return {
      ...frame,
      chunk: withoutKeys(frame.chunk, ["recordIndexRevision"]),
    };
  if (frame.kind !== "snapshot" || !isRecord(frame.snapshot)) return frame;
  const snapshot = frame.snapshot;
  if (
    !(
      "turns" in snapshot ||
      "liveTurnIds" in snapshot ||
      "recordIndexRevision" in snapshot
    )
  )
    return frame;
  const legacy = withoutKeys(snapshot, [
    "turns",
    "liveTurnIds",
    "recordIndexRevision",
  ]);
  if (isRecord(snapshot.tail))
    legacy.tail = withoutKeys(snapshot.tail, ["recordTags"]);
  if (Array.isArray(snapshot.openingRows))
    legacy.openingRows = snapshot.openingRows.map((row) =>
      isRecord(row) ? withoutKeys(row, ["recordTags"]) : row,
    );
  return { ...frame, snapshot: legacy };
}

function projectRelayedPermissionForOlderPeer(request: unknown): unknown {
  if (
    !isRecord(request) ||
    request.kind !== "permission" ||
    !isRecord(request.payload) ||
    !isRecord(request.payload.relayed)
  )
    return request;
  return {
    ...request,
    payload: withoutKeys(request.payload, ["relayed"]),
  };
}

export function projectChatServerFrameForVersion(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    negotiated?.major !== 1 ||
    negotiated.minor < CHAT_SUBSCRIBE_RECORDS_MINOR
  )
    frame = legacyTranscriptFrame(frame);
  if (
    negotiated?.major !== 1 ||
    negotiated.minor < CHAT_SUBSCRIBE_RELAYED_PERMISSION_MINOR
  ) {
    if (frame.kind === "requestOpened" || frame.kind === "requestChanged") {
      const request = projectRelayedPermissionForOlderPeer(frame.request);
      if (request !== frame.request) frame = { ...frame, request };
    } else if (
      frame.kind === "snapshot" &&
      isRecord(frame.snapshot) &&
      Array.isArray(frame.snapshot.pendingRequests)
    ) {
      const requests: readonly unknown[] = frame.snapshot.pendingRequests;
      const pendingRequests = requests.map(
        projectRelayedPermissionForOlderPeer,
      );
      if (pendingRequests.some((request, index) => request !== requests[index]))
        frame = { ...frame, snapshot: { ...frame.snapshot, pendingRequests } };
    }
  }
  if (
    frame.kind === "sendStatus" &&
    !chatSubscribeSupportsSendCheck(negotiated)
  ) {
    throw new Error(
      `sendStatus requires chat.subscribe@1.${CHAT_SUBSCRIBE_SEND_CHECK_MINOR} or newer`,
    );
  }
  if (
    frame.kind === "blockDelta" &&
    isRecord(frame.event) &&
    frame.event.type === "turn.completed" &&
    "providerUsage" in frame.event &&
    (negotiated?.major !== 1 ||
      negotiated.minor < CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR)
  ) {
    frame = { ...frame, event: withoutKeys(frame.event, ["providerUsage"]) };
  }
  if (
    negotiated?.major !== 1 ||
    negotiated.minor < CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR
  ) {
    if (
      frame.kind === "snapshot" &&
      isRecord(frame.snapshot) &&
      isRecord(frame.snapshot.derived) &&
      "latestProviderUsage" in frame.snapshot.derived
    )
      frame = {
        ...frame,
        snapshot: {
          ...frame.snapshot,
          derived: withoutKeys(frame.snapshot.derived, ["latestProviderUsage"]),
        },
      };
    else if (
      (frame.kind === "openingTranscript" || frame.kind === "indexChanged") &&
      isRecord(frame.derived) &&
      "latestProviderUsage" in frame.derived
    )
      frame = {
        ...frame,
        derived: withoutKeys(frame.derived, ["latestProviderUsage"]),
      };
  }
  const projected = projectChatServerFrameBeforeUltracode(
    projectMessageDeliveryFrame(
      projectFeedbackDraftFrame(
        projectProviderSelectionFrame(
          projectQueuedPromptKeysFrame(
            projectSandboxSetupProposalFrame(
              projectSandboxFrame(
                projectRemoteShellsFrame(
                  projectToolCallStampsFrame(
                    projectHostCardFrame(
                      projectHeldRecordsFrame(
                        projectHistoryFactFrame(
                          projectCodexGoalFrame(
                            projectEnvironmentSecretsFrame(
                              projectFocusedIndexFrame(frame, negotiated),
                              negotiated,
                            ),
                            negotiated,
                          ),
                          negotiated,
                        ),
                        negotiated,
                      ),
                      negotiated,
                    ),
                    negotiated,
                  ),
                  negotiated,
                ),
                negotiated,
              ),
              negotiated,
            ),
            negotiated,
          ),
          negotiated,
        ),
        negotiated,
      ),
      negotiated,
    ),
    negotiated,
  );
  const hiddenFields: Array<"ultracode" | "profileBinding"> = [];
  if (
    negotiated === null ||
    negotiated.major !== 1 ||
    negotiated.minor < CHAT_SUBSCRIBE_PROVIDER_SELECTION_MINOR
  )
    hiddenFields.push("profileBinding");
  if (!chatLineCarriesUltracode(negotiated)) hiddenFields.push("ultracode");
  let result = projected;
  for (const field of hiddenFields) {
    if (result.kind === "snapshot" && isRecord(result.snapshot)) {
      const snapshot = projectRunSettingsContainers(result.snapshot, field);
      if (snapshot !== result.snapshot) result = { ...result, snapshot };
    } else if (
      result.kind === "queueChanged" ||
      result.kind === "turnStateChanged"
    ) {
      const containers = projectRunSettingsContainers(result, field);
      if (containers !== result) result = { ...result, ...containers };
    }
  }
  return result;
}

export const CHAT_SUBSCRIBE_SANDBOX_SETUP_PROPOSAL_MINOR = 48;

/**
 * A stamped block is a setup proposal's card, which the host writes beside
 * the agent's own call. A peer that cannot draw the card is sent no block:
 * without its stamp it would draw as a second tool row. In a transcript
 * written before the host wrote the card itself, the stamp sat on the
 * agent's own call; that block is dropped too, by decision (setup had only
 * been on in staging).
 */
function dropSandboxSetupProposalBlocks(row: unknown): unknown {
  if (!isRecord(row) || row.role !== "assistant" || !Array.isArray(row.blocks))
    return row;
  const original = row.blocks;
  const blocks = original.filter(
    (block) => !isRecord(block) || !("sandboxSetupProposal" in block),
  );
  return blocks.length === original.length ? row : { ...row, blocks };
}

/** Applies a message-row projection to a range's, an opening's and a snapshot's transcript. */
function projectTranscriptRows(
  frame: ProjectedChatSubscribeServerFrame,
  projectRow: (row: unknown) => unknown,
): ProjectedChatSubscribeServerFrame {
  const projectContainer = (value: unknown): unknown => {
    if (!isRecord(value) || !Array.isArray(value.messages)) return value;
    const original = value.messages;
    const messages = original.map(projectRow);
    return messages.every((row, index) => row === original[index])
      ? value
      : { ...value, messages };
  };
  if (frame.kind === "range") {
    const range = projectContainer(frame.range);
    return range === frame.range ? frame : { ...frame, range };
  }
  if (frame.kind === "openingTranscript") {
    const tail = projectContainer(frame.tail);
    return tail === frame.tail ? frame : { ...frame, tail };
  }
  if (frame.kind !== "snapshot" || !isRecord(frame.snapshot)) return frame;
  const original = frame.snapshot;
  const chat = projectContainer(original.chat);
  const tail = projectContainer(original.tail);
  const windows: unknown[] | null = Array.isArray(original.openingRows)
    ? original.openingRows
    : null;
  const opened = windows?.map(projectContainer);
  const changed = windows && opened?.some((item, i) => item !== windows[i]);
  if (chat === original.chat && tail === original.tail && !changed)
    return frame;
  const snapshot: Record<string, unknown> = {
    ...original,
    ...(changed && { openingRows: opened }),
  };
  if (chat !== original.chat) snapshot.chat = chat;
  if (tail !== original.tail) snapshot.tail = tail;
  return { ...frame, snapshot };
}

function projectSandboxSetupProposalFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_SANDBOX_SETUP_PROPOSAL_MINOR
  )
    return frame;
  // The host drops a stamped completion for such a peer before this
  // projection (it cannot return no frame); this only keeps an unknown key
  // off the wire if one gets here.
  if (
    frame.kind === "blockDelta" &&
    isRecord(frame.event) &&
    "sandboxSetupProposal" in frame.event
  ) {
    const { sandboxSetupProposal: _stamp, ...event } = frame.event;
    return { ...frame, event };
  }
  return projectTranscriptRows(frame, dropSandboxSetupProposalBlocks);
}

export const CHAT_SUBSCRIBE_SANDBOX_CREATED_MINOR = 50;

// A created sandbox's card is a block the host writes itself, so a peer that
// cannot draw it is sent none of it: stripped of its stamp it would draw as a
// stray tool row. Every other stored tool block carries `sandbox: null`, a
// key such a peer does not know.
function projectSandboxBlocks(row: unknown): unknown {
  if (!isRecord(row) || row.role !== "assistant" || !Array.isArray(row.blocks))
    return row;
  const original = row.blocks;
  const blocks = original.flatMap((block: unknown) => {
    if (!isRecord(block) || block.type !== "tool_call" || !("sandbox" in block))
      return [block];
    const { sandbox, ...rest } = block;
    return isRecord(sandbox) ? [] : [rest];
  });
  return blocks.length === original.length &&
    blocks.every((block, index) => block === original[index])
    ? row
    : { ...row, blocks };
}

function projectSandboxFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    negotiated?.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_SANDBOX_CREATED_MINOR
  )
    return frame;
  // The host drops a stamped completion for such a peer before this
  // projection (it cannot return no frame); this only keeps an unknown key
  // off the wire if one gets here.
  if (
    frame.kind === "blockDelta" &&
    isRecord(frame.event) &&
    "sandbox" in frame.event
  ) {
    const { sandbox: _sandbox, ...event } = frame.event;
    return { ...frame, event };
  }
  return projectTranscriptRows(frame, projectSandboxBlocks);
}

// These host-written cards would draw as a second row of the agent's call
// without their stamps. Drop the whole block for peers that cannot draw it.
function projectHostCardFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  const minor = negotiated?.major === 1 ? negotiated.minor : -1;
  const hideSkill = minor < CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR;
  const hideTrigger = minor < CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR;
  const hideDeferred = minor < CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR;
  if (minor >= CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR) return frame;
  if (
    hideDeferred &&
    (frame.kind === "waitingTriggerStatus" ||
      (frame.kind === "blockDelta" &&
        isRecord(frame.event) &&
        frame.event.deferredTriggerProposal !== undefined))
  ) {
    requireDeferredTriggers(
      frame.kind === "blockDelta"
        ? "blockDelta.deferredTriggerProposal"
        : frame.kind,
      negotiated,
    );
  }
  // The host drops the completion before projection. Keep an unknown key
  // off the wire even if one gets here.
  if (frame.kind === "blockDelta" && isRecord(frame.event)) {
    if ("webhook" in frame.event) {
      const { webhook: _stamp, ...event } = frame.event;
      return { ...frame, event };
    }
    if (hideSkill && "skillChange" in frame.event) {
      const { skillChange: _stamp, ...event } = frame.event;
      return { ...frame, event };
    }
    if (hideTrigger && "triggerProposal" in frame.event) {
      const { triggerProposal: _stamp, ...event } = frame.event;
      return { ...frame, event };
    }
  }
  return projectTranscriptRows(frame, (row) => {
    if (
      !isRecord(row) ||
      row.role !== "assistant" ||
      !Array.isArray(row.blocks)
    )
      return row;
    const original: unknown[] = row.blocks;
    const blocks = original.filter(
      (block) =>
        !isRecord(block) ||
        (block.webhook === undefined &&
          (!hideSkill || block.skillChange === undefined) &&
          (!hideTrigger || block.triggerProposal === undefined) &&
          (!hideDeferred || block.deferredTriggerProposal === undefined)),
    );
    return blocks.length === original.length ? row : { ...row, blocks };
  });
}

/** The first `chat.subscribe` minor that carries a shell on another host. */
export const CHAT_SUBSCRIBE_REMOTE_SHELLS_MINOR = 51;

function stripRemoteShellFieldsFromManagedCommandCard(value: unknown): unknown {
  if (!isRecord(value)) return value;
  const hasHostId = "hostId" in value;
  const hasLastStatus = "lastStatus" in value;
  const hasDeleted = "deleted" in value;
  if (!hasHostId && !hasLastStatus && !hasDeleted) return value;
  const {
    hostId: _hostId,
    lastStatus: _lastStatus,
    deleted: _deleted,
    ...rest
  } = value;
  return rest;
}

function stripRemoteShellFieldsFromToolBlock(block: unknown): unknown {
  if (!isRecord(block) || block.type !== "tool_call") return block;
  if (!("managedCommand" in block) || block.managedCommand === null) {
    return block;
  }
  const managedCommand = stripRemoteShellFieldsFromManagedCommandCard(
    block.managedCommand,
  );
  return managedCommand === block.managedCommand
    ? block
    : { ...block, managedCommand };
}

function stripRemoteShellFieldsFromRow(row: unknown): unknown {
  if (
    !isRecord(row) ||
    row.role !== "assistant" ||
    !Array.isArray(row.blocks)
  ) {
    return row;
  }
  const original = row.blocks;
  const blocks = original.map(stripRemoteShellFieldsFromToolBlock);
  return blocks.every((block, index) => block === original[index])
    ? row
    : { ...row, blocks };
}

function stripRemoteShellFieldsFromContainer(value: unknown): unknown {
  if (!isRecord(value) || !Array.isArray(value.messages)) return value;
  const original = value.messages;
  const messages = original.map(stripRemoteShellFieldsFromRow);
  return messages.every((row, index) => row === original[index])
    ? value
    : { ...value, messages };
}

function projectManagedCommandsBeforeRemoteShells(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  let changed = false;
  const projected: unknown[] = [];
  for (const item of value) {
    if (!isRecord(item)) {
      projected.push(item);
      continue;
    }
    // A row names a host only when its shell runs on another one, and an
    // older app would send that shell's id to the chat's host.
    if (typeof item.hostId === "string" && item.hostId.length > 0) {
      changed = true;
      continue;
    }
    const hasNewFields =
      "hostId" in item ||
      "stopPending" in item ||
      "starting" in item ||
      "statusUnknown" in item;
    if (!hasNewFields) {
      projected.push(item);
      continue;
    }
    changed = true;
    const {
      hostId: _hostId,
      stopPending: _stopPending,
      starting: _starting,
      statusUnknown: _statusUnknown,
      ...rest
    } = item;
    projected.push(rest);
  }
  return changed ? projected : value;
}

function projectRemoteShellsFrame(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  if (
    negotiated !== null &&
    negotiated.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_REMOTE_SHELLS_MINOR
  ) {
    return frame;
  }
  if (frame.kind === "managedCommandsChanged") {
    const managedCommands = projectManagedCommandsBeforeRemoteShells(
      frame.managedCommands,
    );
    return managedCommands === frame.managedCommands
      ? frame
      : { ...frame, managedCommands };
  }
  if (
    frame.kind === "blockDelta" &&
    isRecord(frame.event) &&
    frame.event.type === "tool_call.completed" &&
    "managedCommand" in frame.event &&
    frame.event.managedCommand !== null
  ) {
    const managedCommand = stripRemoteShellFieldsFromManagedCommandCard(
      frame.event.managedCommand,
    );
    return managedCommand === frame.event.managedCommand
      ? frame
      : { ...frame, event: { ...frame.event, managedCommand } };
  }
  if (frame.kind === "range") {
    const range = stripRemoteShellFieldsFromContainer(frame.range);
    return range === frame.range ? frame : { ...frame, range };
  }
  if (frame.kind !== "snapshot" || !isRecord(frame.snapshot)) return frame;
  const original = frame.snapshot;
  const chat = stripRemoteShellFieldsFromContainer(original.chat);
  const tail = stripRemoteShellFieldsFromContainer(original.tail);
  const managedCommands =
    "managedCommands" in original
      ? projectManagedCommandsBeforeRemoteShells(original.managedCommands)
      : original.managedCommands;
  if (
    chat === original.chat &&
    tail === original.tail &&
    managedCommands === original.managedCommands
  ) {
    return frame;
  }
  const snapshot = { ...original };
  if (chat !== original.chat) snapshot.chat = chat;
  if (tail !== original.tail) snapshot.tail = tail;
  if (managedCommands !== original.managedCommands) {
    snapshot.managedCommands = managedCommands;
  }
  return { ...frame, snapshot };
}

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
  CHAT_SUBSCRIBE_EDIT_COMMENTS_MINOR,
  CHAT_SUBSCRIBE_MACOS_SETUP_PROPOSAL_MINOR,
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
 * Clients and hosts must project outbound frames to the negotiated schema. A
 * receiver stripping unknown keys cannot substitute for negotiation. Shared
 * receive-side helpers normalize older frames in place.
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
 * Keep the thresholds separate. Version 1.12 accepts the cause, but
 * `auto` requires 1.13.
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
 * Peers on 1.13–1.15 support `auto` but cannot draw the judge notice
 * row for a `permission.blocked` event until 1.16.
 */
const CHAT_SUBSCRIBE_AUTO_JUDGE_NOTICE_MINOR = 16;

/**
 * The minor on which the leaves a chat names a harness through WITHOUT the
 * peer acting on it - agent senders, event actors, steer blocks, provider
 * notices, plans, the session and plan runtime events - take an open string
 * (`open-harness-wire.ts`).
 *
 * Keep introduction minors fixed. Using the latest minor would exclude peers
 * that already support these fields.
 *
 * The host reads this one constant (`heardMinorForDriveMinor` in its
 * `chat-frame-projection.ts`, no twin): it caps its per-harness floor at this
 * minor for every heard-from carrier, so a peer at or above it is never
 * refused a chat for an agent it only heard from. The client needs no
 * predicate on it: a `1.22` peer parses with the open schemas its line binds.
 */
export const CHAT_SUBSCRIBE_OPEN_HARNESS_MINOR = 22;

/**
 * A `conversation-message` queues a person's message on the bot's trunk.
 * The host filters queue kinds by negotiated minor because the client uses a
 * shared windowed parser.
 */
export const CHAT_SUBSCRIBE_CONVERSATION_MESSAGE_MINOR = 25;

/**
 * First minor supporting a `task-checkin` on the bot's trunk for tasks it
 * tracks.
 */
export const CHAT_SUBSCRIBE_TASK_CHECKIN_MINOR = 26;

/**
 * First minor supporting a `task-overdue` nudge on the bot's trunk when a
 * tracked task's check-in is a full period late.
 */
export const CHAT_SUBSCRIBE_TASK_OVERDUE_MINOR = 27;

/**
 * First minor supporting a `memory-curation` request on the main bot's trunk
 * for the environment's shared memory.
 */
export const CHAT_SUBSCRIBE_MEMORY_CURATION_MINOR = 35;

/**
 * First minor supporting a `notification-digest` from the person's feed for the
 * subscribed personal bot chat.
 */
export const CHAT_SUBSCRIBE_NOTIFICATION_DIGEST_MINOR = 39;

/**
 * Below this minor the host strips cross-host `agentMessageDelivery` status
 * from both `tool_call` blocks and `tool_call.completed` events. The client's
 * shared windowed parser can still accept the stamp, so enforce the cutoff on
 * the host.
 */
export const CHAT_SUBSCRIBE_AGENT_MESSAGE_DELIVERY_MINOR = 29;

/**
 * Typed against the live enum on purpose: a rename of the mode breaks this
 * compile rather than leaving a string literal that silently matches nothing.
 *
 * Match the host's `minimumChatSubscribeMinorForPermissionMode`.
 */
const AUTO_PERMISSION_MODE: PermissionMode = "auto";

/**
 * Whether this negotiated line's client frames can carry `auto`.
 *
 * A null version - the handshake has not resolved - reads as NOT capable, the
 * same safe direction `supportsV17` takes.
 *
 * Keep this client predicate in sync with the host's outbound
 * `chatSubscribeSupportsPermissionMode`.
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
 * A client can decode an `approval.denied` event yet lack the code to
 * draw its judge row. Windowed clients build rows locally, but the
 * skeleton gives only opaque row ids and `loadRange` uses ordinals.
 * A missing row can leave an id unfilled and trigger repeated reads.
 *
 * ## Why a FLOOR rather than projecting the row out
 *
 * Released clients run their bundled `projectTranscriptRows`. Changing today's
 * projection cannot fix those clients. Live host, renderer and publisher must
 * agree on ordinals, and the publisher has no negotiated version. Hiding a
 * refusal would also conceal a permission decision.
 *
 * Refuse incompatible subscribers with `CHAT_HARNESS_REQUIRES_NEWER_CLIENT`.
 * Stateful frames such as snapshots cannot simply be dropped like transient
 * harness events.
 *
 * ## How the host uses it
 *
 * Include the row minimum when checking event history. A durable row can
 * outlive the `permissionMode` setting that produced it. Keep stream minors
 * here and use the persistence predicates so the row conditions stay in sync.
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
 * Check by shape so new frames carrying the same settings cannot bypass the
 * guard. Unlike `settings`, `newSettings` can be null.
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
 * Treat an unresolved handshake as incapable. Newer hosts can default
 * omitted fields. Sending Skip to a 1.6 host would lose that intent and
 * leave a plain error.
 */
export function supportsInterviewSettlementActions(
  negotiated: SchemaVersion | null,
): boolean {
  return supportsV17(negotiated);
}

/**
 * Encode a live client frame for the line this session actually negotiated.
 *
 * Interview fields need no downgrade from 1.7 onward. Below 1.7:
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
 * The `auto` mode requires 1.13 even on frames that support the interview
 * fields.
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
 * Keep `supportsInterviewSettlementActions` specific to 1.7. Check later
 * capabilities separately.
 */
function projectChatClientFrameBeforeUltracode(
  frame: ChatSubscribeClientFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeClientFrame {
  // Check before the 1.7 return because 1.7–1.12 cannot decode `auto`.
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
 * Deep parsing a full history costs seconds on the render thread. The shallow
 * path validates the bounded envelope but leaves messages and events
 * structural. Mutate messages in place to avoid copying history.
 *
 * Overwrite even present values. A conforming 1.6 host cannot send these
 * fields, and unvalidated settlement or delivery claims must never become
 * authoritative. Consumers need live defaults for browser annotations and
 * interview fields. Use null delivery because there is no 1.6 outbox to supply
 * pending state.
 *
 * This pass covers messages only. The frozen 1.6 parse strips browser fields
 * from queue items and the required live re-parse supplies empty arrays.
 * Outside snapshots see `normalizeV16BrowserPayloadsInFrame`.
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
 * Before 1.7, `messageAccepted` and `queueChanged` use the live parser
 * without a frozen parse. Even validated browser annotations cannot be trusted
 * on a line without them. Overwrite them in place with the empty arrays
 * consumers expect. Ignore other frames.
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
 * The host parses client frames with the negotiated schema. Clients generally
 * parse server frames against the live union, so even validated typed fields
 * may encode unsupported facts. Metadata is opaque even after deep parsing.
 *
 * Run this pass after the generic parse (including 1.0–1.5 snapshots) and
 * directly on exact 1.6 snapshots before the live re-parse. Both shallow
 * schemas leave both histories structural. Check message blocks and event
 * metadata independently, and cover appended events too.
 *
 * Mirror the outbound projector's interview cases, but verify against the
 * schemas and receive paths. Matching switches cannot prove completeness.
 * Include settlement and delivery on both lifecycle frames, answer selection on
 * `interviewAnswered`, and outcome and drafts on `interviewErrored`. Both
 * `blockDelta` arms matter because requested events carry questions and
 * resolved events carry answers. `interviewRequested` itself has no questions.
 *
 * Parsed `messageAccepted` carries only a user message. Handle malformed inputs
 * defensively. Delegating message normalization also clears browser annotations
 * idempotently. The browser pass covers queue changes. Managed commands have no
 * interview fields. Acks match by `clientActionId`, and pre-1.7 clients cannot
 * queue `interviewDeliveryRetry`.
 *
 * Overwrite unsupported fields in place even when present. Ignore unrelated
 * frames.
 */
export function normalizeV16InterviewFieldsInFrame(frame: unknown): void {
  if (!isRecord(frame)) return;
  switch (frame.kind) {
    case "snapshot": {
      const snapshot = frame.snapshot;
      if (!isRecord(snapshot)) return;
      const chat = snapshot.chat;
      if (!isRecord(chat)) return;
      // Guard histories independently. Both parsers require arrays, but for
      // unknown input a malformed history must never shield the other.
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
      // Clear all drafts with the outcome. Drafts require `skipped`, and
      // neither field exists before 1.7.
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
 * As with `ProjectedChatSubscribeClientFrame`, live required keys may be
 * absent.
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
 * Strip below 1.7 so the frozen 1.6 parse leaves the projected frame
 * structurally unchanged. Keep the field from 1.7 onward.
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
 * Keep projection beside the frozen schemas. A receiver may strip unknown
 * keys, so a successful parse alone cannot show that the host sent only
 * fields the negotiated version supports.
 *
 * Cover snapshot interview blocks and durable event metadata, appended events,
 * both interview deltas and the answered and errored lifecycle frames. Project
 * browser annotations on accepted messages and on queue prompts in snapshots
 * and `queueChanged`. Strip `relaunchOnHostRestart` from managed commands in
 * snapshots and `managedCommandsChanged`.
 */
function projectChatServerFrameBeforeUltracode(
  frame: ProjectedChatSubscribeServerFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeServerFrame {
  // The draft-image ack cause requires 1.12 even on the 1.7 fast path.
  const bridgeProjected = projectChatActionAckForVersion(frame, negotiated);
  // Run import, external, Slack and canvas projections before the 1.7 return.
  // Pre-1.8 strict event enums reject an entire snapshot for `chat.imported`.
  // Convert Slack messages to plain user rows before older projections inspect
  // payload kinds.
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
// Share keys so outbound projection and inbound normalization cover the same
// event metadata before 1.7.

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
 * Register `history.deleted` even though it is outside `interview.*`.
 */
export const DELETED_INTERVIEW_DELIVERIES_METADATA_KEY =
  "deletedInterviewDeliveries";

/**
 * EVERY `1.7`-only structured interview key a durable chat event's metadata
 * may carry, as one list both directions read.
 *
 * Import these keys in the host. Register each new key here and its event type
 * in `INTERVIEW_METADATA_CHAT_EVENT_TYPES`. Both directions check the carrier
 * first, so omitting either registration leaks the fact. Neither step is
 * enforced because `createEvent` accepts an open record.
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
 * Include every carrier. A history rewrite records cancelled `settlementId` and
 * `deliveryId` pairs on `history.deleted`, outside `interview.*`. Preserve
 * ordinary metadata such as `fromMessageId`, anchors and counts.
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
 * Check event shapes in both snapshot history and `eventAppended`.
 * Metadata stays opaque after deep parsing and 1.6 shallow snapshots check only
 * event structure.
 *
 * Delete structured keys from open metadata to match their absence before 1.7.
 * Live typed fields require neutral values instead. Answer metadata bypasses
 * the answer schema, so explicitly set `selection` to null for the same
 * no-evidence value as typed answers. Revisit if readers ever distinguish
 * absence from null.
 *
 * Mutate the client's own received frame in place. Outbound projection must
 * rebuild to preserve the host's original.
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
 * (`tool_call.botSendReceipt`). The host strips it below 1.40.
 */
export const CHAT_SUBSCRIBE_BOT_SEND_RECEIPT_MINOR = 40;

/** Older peers receive accumulated changes without new-kind artifact tags. */
export const CHAT_SUBSCRIBE_CHECKPOINT_ARTIFACT_KINDS_MINOR = 33;

/**
 * Older peers receive a send to the person without the message of theirs it
 * answers (`tool_call.quotedPersonMessage`), on rows and on
 * `tool_call.completed`; the host deletes the key below it.
 *
 * Introduced in 1.52. After release, extend this stamp in a new minor,
 * project it for older peers and document it in `COMPATIBILITY.md`.
 */
export const CHAT_SUBSCRIBE_QUOTED_PERSON_MESSAGE_MINOR = 52;

/**
 * Older peers receive no `personWriteChanged` frame (dropped, never a floor)
 * and a snapshot without `chatKind` and `personWriteRefusal`: the chat's own
 * host's answer to a person's write. A reader takes the keys' absence as
 * unknown, never as open.
 *
 * Introduced in 1.52 alongside `tool_call.quotedPersonMessage`.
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

export function chatSubscribeSupportsEditComments(
  negotiated: SchemaVersion | null,
): boolean {
  return (
    negotiated?.major === 1 &&
    negotiated.minor >= CHAT_SUBSCRIBE_EDIT_COMMENTS_MINOR
  );
}

/** Keeping nothing is what a lower line does; keeping a comment it cannot. */
function projectEditComments(
  frame: ProjectedChatSubscribeClientFrame,
  negotiated: SchemaVersion | null,
): ProjectedChatSubscribeClientFrame {
  if (
    frame.kind !== "editUserMessage" ||
    !("keptAnnotationIds" in frame) ||
    chatSubscribeSupportsEditComments(negotiated)
  ) {
    return frame;
  }
  const { keptAnnotationIds, ...rest } = frame;
  if (Array.isArray(keptAnnotationIds) && keptAnnotationIds.length > 0) {
    throw new Error(
      `editUserMessage.keptAnnotationIds requires chat.subscribe@1.${CHAT_SUBSCRIBE_EDIT_COMMENTS_MINOR} or newer`,
    );
  }
  return rest;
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
  let projected = projectEditComments(
    projectChatClientFrameBeforeUltracode(frame, negotiated),
    negotiated,
  );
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
 * (`tool_call.feedbackDraft`), introduced in 1.42.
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
  if (!(
    "turns" in snapshot ||
    "liveTurnIds" in snapshot ||
    "recordIndexRevision" in snapshot
  ))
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
 * Only the host mints a card block. Its id survives chat sync, snapshots and
 * live completions without widening the strict proposal stamp in old stores.
 */
export const MACOS_SETUP_CARD_PREFIX = "traycer_propose_setup:macos:";

export function canReadSetupProposalCard(
  version: SchemaVersion | null,
  blockId: unknown,
): boolean {
  const minimum =
    typeof blockId === "string" && blockId.startsWith(MACOS_SETUP_CARD_PREFIX)
      ? CHAT_SUBSCRIBE_MACOS_SETUP_PROPOSAL_MINOR
      : CHAT_SUBSCRIBE_SANDBOX_SETUP_PROPOSAL_MINOR;
  return version?.major === 1 && version.minor >= minimum;
}

/**
 * A stamped block is a setup proposal's card, which the host writes beside
 * the agent's own call. A peer that cannot draw the card is sent no block:
 * without its stamp it would draw as a second tool row. In a transcript
 * written before the host wrote the card itself, the stamp sat on the
 * agent's own call; that block is dropped too, by decision (setup had only
 * been on in staging).
 */
function dropSandboxSetupProposalBlocks(
  row: unknown,
  negotiated: SchemaVersion | null,
): unknown {
  if (!isRecord(row) || row.role !== "assistant" || !Array.isArray(row.blocks))
    return row;
  const original = row.blocks;
  const blocks = original.filter(
    (block) =>
      !isRecord(block) ||
      !("sandboxSetupProposal" in block) ||
      canReadSetupProposalCard(negotiated, block.blockId),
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
    negotiated.minor >= CHAT_SUBSCRIBE_MACOS_SETUP_PROPOSAL_MINOR
  )
    return frame;
  // The host drops a stamped completion for such a peer before this
  // projection (it cannot return no frame); this only keeps an unknown key
  // off the wire if one gets here.
  if (
    frame.kind === "blockDelta" &&
    isRecord(frame.event) &&
    "sandboxSetupProposal" in frame.event &&
    !canReadSetupProposalCard(negotiated, frame.event.blockId)
  ) {
    const { sandboxSetupProposal: _stamp, ...event } = frame.event;
    return { ...frame, event };
  }
  return projectTranscriptRows(frame, (row) =>
    dropSandboxSetupProposalBlocks(row, negotiated),
  );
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

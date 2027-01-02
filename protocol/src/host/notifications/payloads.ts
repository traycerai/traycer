/**
 * Semantic payload schemas for `HostNotifications.json_data` — the single
 * source of truth for what consumers (renderer presentation/navigation,
 * webhook projection) may rely on once a row's payload is complete.
 *
 * These schemas describe the POST-ENRICHMENT consumer contract, not the
 * persisted shape: a host may persist an ID-only partial (titles omitted,
 * joined in from a host-local title index at read time) and enrich it into
 * one of these shapes before it reaches a strict consumer. They are a
 * SECOND-STAGE parse, never a transport gate — the wire entry
 * (`hostNotificationEntrySchema`) and SQLite persistence keep the payload an
 * open record on purpose: rows outlive code in both directions (upgrades
 * read old rows, downgrades read future rows), so the compatibility
 * boundary must accept unknown shapes and let consumers degrade per row
 * instead of dropping or failing a frame.
 *
 * EVOLUTION RULE (additive-only):
 *   - never rename or retype an existing field;
 *   - new fields must be optional;
 *   - a new shape is a NEW payload `kind` — consumers that don't know it
 *     degrade to generic rendering, they do not error.
 * A breaking reshape requires a deliberate compatibility window
 * (dual-write / read-new-fallback-old), not an in-place redefinition.
 */
import { z } from "zod";
import {
  hostNotificationOutcomeSchema,
  type HostNotificationKind,
} from "@traycer/protocol/host/notifications/host-notifications";
import { epicArtifactKindSchema } from "@traycer/protocol/common/registry";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { sandboxOsSchema } from "@traycer/protocol/host/sandbox-control";
import {
  taskMoveEndReasonSchema,
  taskMoveIdSchema,
} from "@traycer/protocol/host/epic/task-move-cloud";
import { worktreeBindingOwnerKindSchema } from "@traycer/protocol/host/worktree-schemas";
import { chatKindSchema } from "@traycer/protocol/host/bot/schemas";
import { chatAppearanceSchema } from "@traycer/protocol/host/epic/chat-appearance";

/** Identifier fields must be non-empty: an empty id is a malformed row, and
 * letting it through would mint an unusable deep-link instead of degrading. */
const idSchema = lazySchema(() => z.string().min(1));

export const HOST_NOTIFICATION_STOPPED_REASONS = [
  "auth",
  "rate_limit",
  "billing",
  "model_unavailable",
  "provider_unavailable",
  "provider_connection_failed",
  "context_exhausted",
  "request_rejected",
  "turn_start_timeout",
  "missing_terminal_event",
  "background_work_failed",
  "session_budget",
] as const;
export type HostNotificationStoppedReason =
  (typeof HOST_NOTIFICATION_STOPPED_REASONS)[number];

/**
 * Central normalization for the stable runtime codes that are safe to explain
 * in a durable notification. Unknown, ambiguous, configuration, and
 * provider-controlled errors deliberately return `null`: consumers must use
 * generic failure copy rather than infer semantics from raw text.
 *
 * New rows persist the result at the host notification boundary. Consumers may
 * also call this only as a compatibility fallback for rows minted before the
 * additive `reason` field existed.
 */
export function deriveHostNotificationStoppedReason(
  code: string | null,
): HostNotificationStoppedReason | null {
  const normalized = code?.trim().toLowerCase() ?? null;
  switch (normalized) {
    case "auth":
      return "auth";
    case "rate_limit":
    case "usage_limit_exceeded":
      return "rate_limit";
    // Codex reports `session_budget_exceeded` for a session-local stop. A new
    // session or compaction can let the same account continue. Calling it
    // `rate_limit` made it eligible
    // (`REASON_ELIGIBLE_RUNGS.rate_limit` admits profile, tier and wait), so a
    // budget stop could automatically relaunch the turn on a DIFFERENT account
    // that was never the problem - and the rate-limit branch of
    // `buildTurnFailurePayload` reads an existing gauge, so it could also hand
    // this failure an unrelated window's `resetsAt` and offer a wait on it.
    //
    // It is not `context_exhausted` either: "budget" is ambiguous between spend
    // and context, and we have not established which Codex means. The name here
    // deliberately claims neither - it repeats the provider's own noun, scoped
    // to the session it is about.
    //
    // And it is not `null`. Declining to classify does stop the switching, but
    // a turn with no typed failure gets no failed-attempt envelope
    // (`preserveFallbackFailedAttemptEnvelope` returns at an absent `failure`).
    // Its error card still offers `retry` and `switch` - and a fresh session is
    // exactly what `retry` performs - but it loses `wait_once` (its wait
    // disposition is `attempt_unavailable`) and names no `failedTuple`, the
    // replay facts the envelope carries. Classifying it is what gives this
    // failure its envelope, so the wait and those facts exist. What actually
    // stops the automatic traversal is `EXCLUDED_FALLBACK_REASONS`, which this
    // reason is in.
    case "session_budget_exceeded":
      return "session_budget";
    case "billing_error":
      return "billing";
    case "model_not_found":
      return "model_unavailable";
    case "overloaded":
    case "server_error":
    // The host's code for a Codex turn that ended because the CLI, after its
    // own retries, could not look up which backend serves the signed-in
    // ChatGPT account. Not `auth`: the account may be fine. Not
    // `provider_connection_failed`, whose only eligible rung is `notify`, so
    // routing could never move the turn to another target.
    case "codex_workspace_routing_timeout":
      return "provider_unavailable";
    case "claude_code_transport":
    case "connection_failed":
      return "provider_connection_failed";
    case "context_window_exceeded":
      return "context_exhausted";
    case "invalid_request":
      return "request_rejected";
    case "turn_start_timeout":
      return "turn_start_timeout";
    case "missing_terminal_event":
      return "missing_terminal_event";
    case "background_work_died":
      return "background_work_failed";
    case null:
    default:
      return null;
  }
}

/** The longest bot name a `sender` carries; the host cuts a longer one. */
export const HOST_NOTIFICATION_SENDER_BOT_TITLE_MAX_LENGTH = 200;

/** A sender's bot: its chat id, its name (`""` when untitled) and its look. */
const hostNotificationSenderBotSchema = lazySchema(() =>
  z
    .object({
      chatId: idSchema,
      title: z.string().max(HOST_NOTIFICATION_SENDER_BOT_TITLE_MAX_LENGTH),
      appearance: chatAppearanceSchema.nullable(),
    })
    .nullable(),
);

/**
 * Who a chat-scoped notification is from, as the chat's host knew it when it
 * wrote the row: the chat's kind, the host that serves the chat, and the bot
 * it belongs to (the chat itself for a bot, the bot a thread is of, the bot a
 * worker was started under).
 *
 * - `hostId`: the host the chat is bound to (the one that minted it). A
 *   prompt's payload names no host of its own, so this is where a reader
 *   finds the chat the row is about. Absent on a row from a host before it,
 *   which a reader takes as not known.
 * - `bot`: null when that bot could not be resolved. `title` is the bot's
 *   name; `appearance` is its mascot, null for the one drawn from its chat id.
 *
 * A row keeps the sender it was written with. A reader that holds the chat's
 * live record prefers it; a row without a sender (an older host, a chat whose
 * kind was never stated) reads as before.
 */
export const hostNotificationChatSenderSchema = lazySchema(() =>
  z.object({
    chatKind: chatKindSchema,
    hostId: idSchema.nullable().optional(),
    bot: hostNotificationSenderBotSchema,
  }),
);
export type HostNotificationChatSender = z.infer<
  typeof hostNotificationChatSenderSchema
>;

/**
 * The sender a payload carries, or null. Read apart from the payload's own
 * schema, which declares `sender` as unknown, so a malformed or future sender
 * costs the row its sender and nothing else. A kind this build does not know
 * is no sender; a bot that does not parse (its look included) is `bot: null`,
 * since drawing it from its chat id would show a face it may not have; a host
 * id that does not parse, or none, is `hostId: null`. Each part is read on its
 * own, so one bad part costs only itself.
 */
export function parseHostNotificationChatSender(
  payload: unknown,
): HostNotificationChatSender | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("sender" in payload)) return null;
  const sender = payload.sender;
  if (typeof sender !== "object" || sender === null) return null;
  const chatKind = chatKindSchema.safeParse(
    "chatKind" in sender ? sender.chatKind : undefined,
  );
  if (!chatKind.success) return null;
  const hostId = idSchema.safeParse(
    "hostId" in sender ? sender.hostId : undefined,
  );
  const bot = hostNotificationSenderBotSchema.safeParse(
    "bot" in sender ? sender.bot : undefined,
  );
  return {
    chatKind: chatKind.data,
    hostId: hostId.success ? hostId.data : null,
    bot: bot.success ? bot.data : null,
  };
}

/**
 * GUI `agent.stopped` payload: the "chat" shape. `agentName` carries the
 * chat title (the GUI agent IS the chat).
 */
export const hostNotificationChatStoppedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("chat"),
      epicId: idSchema,
      chatId: idSchema.nullable(),
      hostId: idSchema.optional(),
      agentName: z.string(),
      taskTitle: z.string(),
      outcome: hostNotificationOutcomeSchema,
      code: z.string().optional(),
      message: z.string().optional(),
      reason: z.string().optional(),
      providerId: z.string().optional(),
      occurrenceId: idSchema.optional(),
      personReply: z
        .object({
          preview: z.string(),
          burstAt: z.number().int().optional(),
          /** Grouped replies retain the first unread IDs above and the preview target here. */
          latest: z
            .object({ messageId: idSchema, blockId: idSchema.optional() })
            .optional(),
          blockId: idSchema.optional(),
          count: z.number().int().positive(),
          /**
           * What the sender said this reply is worth to the person. Absent
           * reads as `must_read`. A word this build does not know is absent,
           * so it costs the row its mark and not its preview.
           */
          reading: z
            .enum(["must_read", "skippable"])
            .optional()
            .catch(undefined),
        })
        .optional(),
      messageId: idSchema.optional(),
      eventId: idSchema.optional(),
      backgroundWorkRunning: z.boolean().optional(),
      /** Present only with `backgroundWorkRunning` when only another agent's reply is pending. */
      awaitingAgentReply: z.literal(true).optional(),
      automaticRecovery: z.literal(true).optional(),
      /** Present only on a completed turn the provider paused before verification. */
      unverified: z.literal(true).optional(),
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationChatStoppedPayload = z.infer<
  typeof hostNotificationChatStoppedPayloadSchema
>;

/**
 * TUI `agent.stopped` payload: the "epic" shape. `agentName` is the
 * terminal-agent name — NOT a chat title. The row itself is chat-scoped to
 * `tuiAgentId` (hosts minted these rows without a chat binding before that
 * change, so entries from older rows may still carry a null `chatId`).
 */
export const hostNotificationEpicStoppedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("epic"),
      epicId: idSchema,
      tuiAgentId: idSchema,
      agentName: z.string(),
      taskTitle: z.string(),
      outcome: hostNotificationOutcomeSchema,
      code: z.string().optional(),
      message: z.string().optional(),
      reason: z.string().optional(),
      providerId: z.string().optional(),
      occurrenceId: idSchema.optional(),
      backgroundWorkRunning: z.boolean().optional(),
      /** Present only with `backgroundWorkRunning` when only another agent's reply is pending. */
      awaitingAgentReply: z.literal(true).optional(),
      automaticRecovery: z.literal(true).optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationEpicStoppedPayload = z.infer<
  typeof hostNotificationEpicStoppedPayloadSchema
>;

/**
 * `agent.stalled` payload. `agentName` carries the chat title. `reason` is
 * deliberately an open string (not a closed enum) so a future stall reason
 * degrades to generic copy instead of failing the parse.
 */
export const hostNotificationAgentStalledPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("agent_stalled"),
      epicId: idSchema,
      chatId: idSchema,
      agentId: idSchema,
      agentName: z.string(),
      taskTitle: z.string(),
      reason: z.string(),
      title: z.string(),
      message: z.string().optional(),
      outcome: hostNotificationOutcomeSchema,
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationAgentStalledPayload = z.infer<
  typeof hostNotificationAgentStalledPayloadSchema
>;

/**
 * `workspace.operation.failed` payload. `operation` stays open so a newer host
 * can add workspace lifecycle operations without making an older renderer drop
 * the row's typed chat navigation and generic failure presentation.
 */
export const hostNotificationWorkspaceOperationFailedPayloadSchema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("workspace_operation_failed"),
        epicId: idSchema,
        chatId: idSchema,
        chatTitle: z.string(),
        taskTitle: z.string(),
        operation: idSchema,
        title: z.string(),
        message: z.string(),
        workspacePath: z.string().optional(),
        worktreePath: z.string().optional(),
        branch: z.string().optional(),
        setupExitCode: z.number().int().nullable().optional(),
        terminalSessionId: z.string().optional(),
        outcome: z.literal("errored"),
        /** {@link parseHostNotificationChatSender} reads it. */
        sender: z.unknown().optional(),
      })
      .catchall(z.unknown()),
);
export type HostNotificationWorkspaceOperationFailedPayload = z.infer<
  typeof hostNotificationWorkspaceOperationFailedPayloadSchema
>;

/** `approval.requested` payload. `chatTitle` carries the chat title. */
export const hostNotificationApprovalPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("approval"),
      epicId: idSchema,
      chatId: idSchema,
      chatTitle: z.string(),
      taskTitle: z.string(),
      approvalId: idSchema,
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationApprovalPayload = z.infer<
  typeof hostNotificationApprovalPayloadSchema
>;

/** `interview.requested` payload. `chatTitle` carries the chat title. */
export const hostNotificationInterviewPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("interview"),
      epicId: idSchema,
      chatId: idSchema,
      chatTitle: z.string(),
      taskTitle: z.string(),
      interviewBlockId: idSchema,
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationInterviewPayload = z.infer<
  typeof hostNotificationInterviewPayloadSchema
>;

/**
 * `feedback.drafted` payload: the chat whose agent drafted feedback and the
 * `tool_call` block that carries the draft. The draft's text stays on the
 * block, not here: this row also reaches email and hooks.
 */
export const hostNotificationFeedbackDraftPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("feedback_draft"),
      epicId: idSchema,
      chatId: idSchema,
      chatTitle: z.string(),
      taskTitle: z.string(),
      blockId: idSchema,
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationFeedbackDraftPayload = z.infer<
  typeof hostNotificationFeedbackDraftPayloadSchema
>;

/**
 * `request.opened` payload: the chat whose agent opened a request and the
 * request's id and kind. What it asks stays in the chat, not here: this row
 * also reaches email and hooks.
 */
export const hostNotificationAgentRequestPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("agent_request"),
      epicId: idSchema,
      chatId: idSchema,
      chatTitle: z.string(),
      taskTitle: z.string(),
      requestId: idSchema,
      requestKind: z.enum(["input", "permission", "secret"]),
      /** The block that draws the request; absent on a row written before it. */
      blockId: idSchema.optional(),
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationAgentRequestPayload = z.infer<
  typeof hostNotificationAgentRequestPayloadSchema
>;

/**
 * `bot.service` payload: the bot's own chat, the service it can't answer in,
 * and why. For `sign_in`, `account` is the signed-out account's name as the
 * person knows it, and `providerId` with `profileId` say which sign-in to open.
 *
 * `post_failed` asks nothing of the person: a message of the bot, or of a
 * thread or worker of it, did not reach the service, and nobody has sent it
 * again or closed it. Such a row is born read, and shows the bot as failed.
 *
 * `access_ended` is written by the server: `service` ended the connection
 * `installKey`, so nothing arrives from it. It names the first of the reader's
 * bots that waited for it, and `otherBots` counts the rest.
 */
export const hostNotificationBotServicePayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("bot_service"),
      epicId: idSchema,
      chatId: idSchema,
      chatTitle: z.string(),
      taskTitle: z.string(),
      /** The connector's provider id, such as `slack`. */
      service: idSchema,
      cause: z.enum(["credits", "sign_in", "post_failed", "access_ended"]),
      account: z.string().nullable(),
      providerId: z.string().optional(),
      profileId: z.string().optional(),
      installKey: idSchema.optional(),
      otherBots: z.number().int().positive().optional(),
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationBotServicePayload = z.infer<
  typeof hostNotificationBotServicePayloadSchema
>;

/**
 * The common field convention EVERY `host.operation.finished` payload arm
 * must satisfy, read leniently as an open record.
 *
 * This is the middle degradation tier, and the whole reason the outer arm can
 * stay frozen while operations keep being added: a client that knows
 * `host.operation.finished` but not the newest operation's payload arm still
 * gets host-composed, display-safe copy instead of "a host operation
 * finished". `operation` is an open identifier (first value
 * `worktree.deletion`), never a closed enum - the precedent is
 * `workspace_operation_failed.operation`.
 *
 * Deliberately NOT a member of `hostNotificationKnownPayloadSchema`: this is a
 * shape every arm conforms to, not an arm of its own, so it must never win a
 * discriminated-union match against a real operation payload.
 */
export const hostOperationCommonPayloadSchema = lazySchema(() =>
  z
    .object({
      operation: idSchema,
      title: z.string().min(1),
      message: z.string().min(1),
    })
    .catchall(z.unknown()),
);
export type HostOperationCommonPayload = z.infer<
  typeof hostOperationCommonPayloadSchema
>;

/**
 * Total lenient parse of the common fields, or `null` when the payload does
 * not carry them. `null` means "fall through to generic copy" - never an
 * error, since rows outlive code in both directions.
 */
export function parseHostOperationCommonPayload(
  value: unknown,
): HostOperationCommonPayload | null {
  const parsed = hostOperationCommonPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Stable operation id for user-authorized worktree deletion.
 *
 * Deliberately NOT the `worktree.delete` RPC method name: this names a
 * user-authorized deletion COMMAND over N targets, which is a different thing
 * from the released single-target endpoint, and a durable row must not read
 * as if it were an RPC trace.
 */
export const HOST_OPERATION_WORKTREE_DELETION = "worktree.deletion";

/**
 * The `operation` identifier of a bot's answer to a person's post, minted
 * once per participant. An unread one needs the person's attention: it is the
 * answer they asked for, so it counts in the bell's number beside prompts and
 * failures, as its own class after both.
 */
export const HOST_OPERATION_BOT_THREAD_VERDICT = "bot.thread.verdict";

/**
 * Whether a notification is a bot's answer: a `host.operation.finished` row
 * whose payload names {@link HOST_OPERATION_BOT_THREAD_VERDICT}. Reads the
 * payload as the open record it is on the wire, so a row of any version
 * answers the same way.
 */
export function isBotThreadVerdictNotification(entry: {
  readonly kind: string;
  readonly payload: unknown;
}): boolean {
  const payload = entry.payload;
  return (
    entry.kind === "host.operation.finished" &&
    typeof payload === "object" &&
    payload !== null &&
    "operation" in payload &&
    payload.operation === HOST_OPERATION_BOT_THREAD_VERDICT
  );
}

/**
 * The `operation` of the server's notice that a task was updated to a version
 * which 1.5.x can only read. 1.5.x doesn't know it, so it shows the payload's
 * title and message. Later versions leave it out as a retired operation.
 */
export const HOST_OPERATION_TASK_UPDATED = "task.updated";

/** The `operation` of a reply in a bot's thread. */
export const HOST_OPERATION_BOT_REPLY = "bot.reply";

/** The payload `kind` of a row a bot's conversation wrote to a person's mailbox. */
export const BOT_CONVERSATION_NOTIFICATION_PAYLOAD_KIND = "bot_conversation";

/**
 * The rest of a bot's rows that need the person's attention (decision 138):
 * a reply in a bot's thread they follow, and a row that mentions them,
 * whatever its level. Both are minted `done`, so no severity admits them;
 * they count in the bell's number and list with the bot's answers. A post or
 * announcement that names no one does not count. Reads the payload as the
 * open record it is on the wire, as {@link isBotThreadVerdictNotification}
 * does; whether the row is unread is the caller's, as it is there.
 */
export function isBotConversationAttention(entry: {
  readonly kind: string;
  readonly payload: unknown;
}): boolean {
  const payload = entry.payload;
  if (
    entry.kind !== "host.operation.finished" ||
    typeof payload !== "object" ||
    payload === null
  ) {
    return false;
  }
  if (
    "operation" in payload &&
    payload.operation === HOST_OPERATION_BOT_REPLY
  ) {
    return true;
  }
  return (
    "kind" in payload &&
    payload.kind === BOT_CONVERSATION_NOTIFICATION_PAYLOAD_KIND &&
    "mention" in payload &&
    payload.mention === true
  );
}

/**
 * `host.operation.finished` payload of a bot's answer as a host writes it
 * to each participant (T78): opens the bot's thread on the answer. Its copy
 * is the common `title`/`message`, which the bell already reads.
 */
export const hostNotificationBotThreadVerdictPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("bot_thread_verdict"),
      operation: z.literal(HOST_OPERATION_BOT_THREAD_VERDICT),
      title: z.string(),
      message: z.string(),
      botId: idSchema,
      threadId: idSchema,
      replyMessageId: idSchema,
    })
    .catchall(z.unknown()),
);
export type HostNotificationBotThreadVerdictPayload = z.infer<
  typeof hostNotificationBotThreadVerdictPayloadSchema
>;

/**
 * `host.operation.finished` payload of a row a bot's conversation wrote to
 * a person's mailbox (decision 136): a post, reply, answer, question or
 * mention, which opens the bot's channel or thread on that row. Its copy is
 * the common `title`/`message`.
 */
export const hostNotificationBotConversationPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal(BOT_CONVERSATION_NOTIFICATION_PAYLOAD_KIND),
      event: z.string().min(1),
      operation: z.string().min(1),
      title: z.string(),
      message: z.string(),
      botId: idSchema,
      conversationId: idSchema,
      threadId: idSchema.nullable(),
      messageId: idSchema,
      authorUserId: idSchema.nullable(),
      mention: z.boolean(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationBotConversationPayload = z.infer<
  typeof hostNotificationBotConversationPayloadSchema
>;

export const HOST_NOTIFICATION_WORKTREE_DELETION_FAILURE_KINDS = [
  "busy",
  "not_managed",
  "teardown_failed",
  "removal_failed",
] as const;
export const hostNotificationWorktreeDeletionFailureKindSchema = lazySchema(
  () => z.enum(HOST_NOTIFICATION_WORKTREE_DELETION_FAILURE_KINDS),
);
export type HostNotificationWorktreeDeletionFailureKind = z.infer<
  typeof hostNotificationWorktreeDeletionFailureKindSchema
>;

const hostNotificationWorktreeDeletionFailureCountSchema = lazySchema(() =>
  z.number().int().positive(),
);

/**
 * Known failure counts, represented as an object with optional known keys
 * instead of an enum-keyed `z.record`. Besides making partial aggregates
 * natural, `z.object` strips unknown keys by default: a future host can add a
 * category without making an older client reject the entire durable payload.
 */
export const hostNotificationWorktreeDeletionFailureKindsSchema = lazySchema(
  () =>
    z.object({
      busy: hostNotificationWorktreeDeletionFailureCountSchema.optional(),
      not_managed:
        hostNotificationWorktreeDeletionFailureCountSchema.optional(),
      teardown_failed:
        hostNotificationWorktreeDeletionFailureCountSchema.optional(),
      removal_failed:
        hostNotificationWorktreeDeletionFailureCountSchema.optional(),
    }),
);
export type HostNotificationWorktreeDeletionFailureKinds = z.infer<
  typeof hostNotificationWorktreeDeletionFailureKindsSchema
>;

/**
 * `host.operation.finished` for a worktree deletion: The host no longer writes this operation; readers drop it.
 */
export const hostNotificationWorktreeDeletionPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("worktree_deletion"),
      operation: z.literal(HOST_OPERATION_WORKTREE_DELETION),
      title: z.string().min(1),
      message: z.string().min(1),
      commandId: idSchema,
      /** Open string, not the wire enum: a row minted by a newer host with a
       * source this build has never heard of must still render and route. */
      source: idSchema,
      /** Task that initiated a single-Task sweep. */
      epicId: idSchema.optional(),
      /** Read-time title for a single-Task sweep. */
      taskTitle: z.string().optional(),
      requestedCount: z.number().int().nonnegative(),
      deletedCount: z.number().int().nonnegative(),
      failedCount: z.number().int().nonnegative(),
      /** Optional for rows minted before failure categorization existed. */
      failureKinds:
        hostNotificationWorktreeDeletionFailureKindsSchema.optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationWorktreeDeletionPayload = z.infer<
  typeof hostNotificationWorktreeDeletionPayloadSchema
>;

/**
 * The `operation` identifier of the automatic worktree-cleanup scheduler.
 *
 * Distinct from `worktree.deletion` on purpose: that operation is a deletion
 * the user asked for and is waiting on, this one is an unattended background
 * pass they authorized once. They differ in severity (this arm is always
 * informational, including for failures - the detail lives in cleanup history),
 * in addressing (per RUN, not per command), and in cadence, so collapsing them
 * into one operation would make both harder to reason about.
 */
export const HOST_OPERATION_WORKTREE_AUTO_CLEANUP = "worktree.autoCleanup";

/**
 * `host.operation.finished` for an automatic cleanup run: The host no longer writes this operation; readers drop it.
 */
export const hostNotificationWorktreeAutoCleanupPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("worktree_auto_cleanup"),
      operation: z.literal(HOST_OPERATION_WORKTREE_AUTO_CLEANUP),
      title: z.string().min(1),
      message: z.string().min(1),
      runId: idSchema,
      hostId: idSchema,
      deletedCount: z.number().int().nonnegative(),
      skippedCount: z.number().int().nonnegative(),
      failedCount: z.number().int().nonnegative(),
      interruptedCount: z.number().int().nonnegative(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationWorktreeAutoCleanupPayload = z.infer<
  typeof hostNotificationWorktreeAutoCleanupPayloadSchema
>;

/**
 * The `operation` identifier of a shell-output delivery the host parked
 * because the chat could not start a turn to receive it.
 */
export const HOST_OPERATION_MANAGED_COMMAND_DELIVERY =
  "managed-command.delivery";

/**
 * `host.operation.finished` payload for a parked shell-output delivery.
 *
 * Chat-scoped: the chat's queue is paused and the remedy lives in that chat,
 * so `epicId`/`chatId` are what the row routes to. Rows minted before these
 * fields existed fail this arm and keep the common-field tier - host copy,
 * no deep link.
 */
export const hostNotificationManagedCommandDeliveryParkedPayloadSchema =
  lazySchema(() =>
    z
      .object({
        kind: z.literal("managed_command_delivery_parked"),
        operation: z.literal(HOST_OPERATION_MANAGED_COMMAND_DELIVERY),
        title: z.string().min(1),
        message: z.string().min(1),
        commandId: idSchema,
        epicId: idSchema,
        chatId: idSchema,
        /** {@link parseHostNotificationChatSender} reads it. */
        sender: z.unknown().optional(),
      })
      .catchall(z.unknown()),
  );
export type HostNotificationManagedCommandDeliveryParkedPayload = z.infer<
  typeof hostNotificationManagedCommandDeliveryParkedPayloadSchema
>;

/**
 * The `operation` identifier of a missing-folder recovery: the host detached
 * a folder that no longer exists from a chat's or terminal agent's workspace
 * binding.
 */
export const HOST_OPERATION_WORKSPACE_RECOVERY = "workspace.recovery";

/**
 * `host.operation.finished` payload for a missing-folder recovery.
 *
 * The row is quiet (born read, never an alert) and shows the host's
 * title/message. `epicId` is where the click opens; `chatId` is the chat to
 * focus there, and is `null` for a terminal agent, whose row opens its task
 * rather than a tile. Rows written before this arm carried kind
 * `workspace.recovery` and no addressing: they fail this arm and keep the
 * common-field tier - host copy, no deep link.
 */
export const hostNotificationWorkspaceRecoveryPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("workspace_recovery"),
      operation: z.literal(HOST_OPERATION_WORKSPACE_RECOVERY),
      title: z.string().min(1),
      message: z.string().min(1),
      ownerKind: worktreeBindingOwnerKindSchema,
      ownerId: idSchema,
      epicId: idSchema,
      chatId: idSchema.nullable(),
      removed: z.array(
        z.object({
          workspacePath: z.string(),
          runDirectory: z.string(),
        }),
      ),
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationWorkspaceRecoveryPayload = z.infer<
  typeof hostNotificationWorkspaceRecoveryPayloadSchema
>;

/**
 * `browser.human.needed` payload: the parked session's tile plus the agent's
 * own reason for parking.
 *
 * `reason` is model-authored prose and is the only copy this row has, so it is
 * rendered as the body and never as a title or an identifier. `sessionId` and
 * `tabId` address the tile the click deep-links to; they are host-local by
 * construction (browser sessions never move hosts), so the row's originHostId
 * is what says where to open it.
 */
export const hostNotificationBrowserHumanNeededPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("browser_human_needed"),
      epicId: idSchema,
      chatId: idSchema,
      sessionId: idSchema,
      tabId: idSchema,
      reason: z.string().min(1),
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationBrowserHumanNeededPayload = z.infer<
  typeof hostNotificationBrowserHumanNeededPayloadSchema
>;

/**
 * `secret.grant.requested`: The server no longer writes this kind; readers drop
 * it.
 */
export const hostNotificationSecretGrantRequestPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("secret_grant_request"),
      requestId: idSchema,
      hostId: idSchema,
      secretName: z.string().min(1).nullable(),
      destination: z.string().min(1).nullable(),
      port: z.number().int().positive().nullable().optional(),
      protocol: z.string().min(1).nullable(),
      reason: z.string(),
      sandboxName: z.string().optional(),
      agentId: z.string().min(1).nullable().optional(),
      environmentId: idSchema.nullable().optional(),
      teamName: z.string().nullable().optional(),
      decision: z.string().min(1).nullable().optional(),
      decidedBy: z.string().min(1).nullable().optional(),
      epicId: idSchema.optional(),
      chatId: idSchema.optional(),
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationSecretGrantRequestPayload = z.infer<
  typeof hostNotificationSecretGrantRequestPayloadSchema
>;

/**
 * `secret.export.minted`: The server no longer writes this kind; readers drop
 * it.
 */
export const hostNotificationSecretExportMintedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("secret_export_minted"),
      secretName: z.string().min(1),
      exportKind: z.string().min(1),
      expiresAt: z.number().int().nonnegative(),
      hostId: idSchema,
      agentId: z.string().min(1).nullable().optional(),
      epicId: idSchema.optional(),
      chatId: idSchema.optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationSecretExportMintedPayload = z.infer<
  typeof hostNotificationSecretExportMintedPayloadSchema
>;

/** The rotation states a `secret.rotated` row knows how to word. */
export const HOST_NOTIFICATION_SECRET_ROTATION_STATES = [
  "accepted",
  "enforcing",
  "stalled",
  "enforced",
  "failed",
] as const;

/** The producer statuses a `secret.rotated` row knows how to word. */
export const HOST_NOTIFICATION_ROTATION_PRODUCER_STATUSES = [
  "acknowledged",
  "missing",
  "contained_by_expiry",
  "applies_on_resume",
] as const;

/** The evidence kinds of a `rotation_ack` receipt (the rotation wire). */
export const HOST_NOTIFICATION_ROTATION_EVIDENCE_KINDS = [
  "session_closed",
  "cache_cleared",
  "probe_refused",
] as const;

/**
 * One evidence entry as a notification carries it: `kind` read as a string,
 * so an evidence kind newer than this build still parses (and is simply not
 * counted as proof by a client that does not know it); `count` null where the
 * rotation wire's Evidence row allows it.
 */
export const hostNotificationRotationEvidenceSchema = lazySchema(() =>
  z
    .object({
      kind: z.string().min(1),
      count: z.number().int().nonnegative().nullable(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationRotationEvidence = z.infer<
  typeof hostNotificationRotationEvidenceSchema
>;

/**
 * One producer that owed a `rotation_ack`: a gateway worker of a class, or a
 * host. `status` is read as a string with the known values above:
 * `contained_by_expiry` is an incarnation whose authorization provably ceased
 * (it supplies no count), `applies_on_resume` a host the rotation was not
 * delivered to. `evidence` is the receipt's entries, null without a receipt.
 */
export const hostNotificationRotationProducerSchema = lazySchema(() =>
  z
    .object({
      producer: z.string().min(1),
      workerClass: z.string().min(1).nullable(),
      hostId: z.string().min(1).nullable(),
      hostName: z.string().nullable(),
      status: z.string().min(1),
      evidence: z.array(hostNotificationRotationEvidenceSchema).nullable(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationRotationProducer = z.infer<
  typeof hostNotificationRotationProducerSchema
>;

/** `secret.rotated`: The server no longer writes this kind; readers drop it. */
export const hostNotificationSecretRotatedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("secret_rotated"),
      secretName: z.string().min(1),
      secretId: z.string().min(1).nullable(),
      environmentId: idSchema,
      rotationId: z.string().min(1),
      state: z.string().min(1),
      evidence: z.array(hostNotificationRotationProducerSchema),
    })
    .catchall(z.unknown()),
);
export type HostNotificationSecretRotatedPayload = z.infer<
  typeof hostNotificationSecretRotatedPayloadSchema
>;

/** Whether one removal fact has arrived for a host. */
export const HOST_NOTIFICATION_REMOVAL_FACT_STATES = [
  "pending",
  "done",
] as const;

/**
 * One host's three removal facts (the flows' "stopped, old credential closed,
 * replacement delivered"), each pending until its receipt arrives.
 */
export const hostNotificationRemovalHostSchema = lazySchema(() =>
  z
    .object({
      hostId: z.string().min(1),
      hostName: z.string(),
      stopped: z.string().min(1),
      credentialClosed: z.string().min(1),
      replacementDelivered: z.string().min(1),
    })
    .catchall(z.unknown()),
);
export type HostNotificationRemovalHost = z.infer<
  typeof hostNotificationRemovalHostSchema
>;

/**
 * `team.member.removed`: The server no longer writes this kind; readers drop it.
 */
export const hostNotificationTeamMemberRemovedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("team_member_removed"),
      environmentId: idSchema,
      teamName: z.string(),
      memberName: z.string(),
      hosts: z.array(hostNotificationRemovalHostSchema),
      receiptId: idSchema.nullable().optional(),
      toRemovedMember: z.boolean().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationTeamMemberRemovedPayload = z.infer<
  typeof hostNotificationTeamMemberRemovedPayloadSchema
>;

/**
 * `team.member.joined`: The server no longer writes this kind; readers drop it.
 */
export const hostNotificationTeamMemberJoinedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("team_member_joined"),
      environmentId: idSchema,
      teamName: z.string(),
      memberName: z.string(),
      toNewcomer: z.boolean(),
      role: z.string().min(1).optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationTeamMemberJoinedPayload = z.infer<
  typeof hostNotificationTeamMemberJoinedPayloadSchema
>;

/**
 * `team.policy.unapplied`: The server no longer writes this kind; readers drop it.
 */
export const hostNotificationTeamPolicyUnappliedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("team_policy_unapplied"),
      environmentId: idSchema,
      teamName: z.string(),
      policyVersion: z.number().int().nonnegative(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationTeamPolicyUnappliedPayload = z.infer<
  typeof hostNotificationTeamPolicyUnappliedPayloadSchema
>;

/**
 * `team.policy.authority_expired`: The server no longer writes this kind; readers drop it.
 */
export const hostNotificationTeamPolicyAuthorityExpiredPayloadSchema =
  lazySchema(() =>
    z
      .object({
        kind: z.literal("team_policy_authority_expired"),
        environmentId: idSchema,
        teamName: z.string(),
        hostId: z.string().min(1),
        hostName: z.string(),
      })
      .catchall(z.unknown()),
  );
export type HostNotificationTeamPolicyAuthorityExpiredPayload = z.infer<
  typeof hostNotificationTeamPolicyAuthorityExpiredPayloadSchema
>;

/** Why the team lost its installing admin. */
export const HOST_NOTIFICATION_INSTALLING_ADMIN_GONE_REASONS = [
  "left",
  "demoted",
  "unlinked",
] as const;

/**
 * `team.installing_admin.gone`: The server no longer writes this kind; readers drop it.
 */
export const hostNotificationTeamInstallingAdminGonePayloadSchema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("team_installing_admin_gone"),
        environmentId: idSchema,
        teamName: z.string(),
        adminName: z.string(),
        reason: z.string().min(1),
      })
      .catchall(z.unknown()),
);
export type HostNotificationTeamInstallingAdminGonePayload = z.infer<
  typeof hostNotificationTeamInstallingAdminGonePayloadSchema
>;

/**
 * `team.plan.unlinked`: The server no longer writes this kind; readers drop it.
 */
export const hostNotificationTeamPlanUnlinkedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("team_plan_unlinked"),
      environmentId: idSchema,
      teamName: z.string(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationTeamPlanUnlinkedPayload = z.infer<
  typeof hostNotificationTeamPlanUnlinkedPayloadSchema
>;

/** `team.pods.full`: The server no longer writes this kind; readers drop it. */
export const hostNotificationTeamPodsFullPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("team_pods_full"),
      environmentId: idSchema,
      teamName: z.string(),
      podCount: z.number().int().nonnegative(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationTeamPodsFullPayload = z.infer<
  typeof hostNotificationTeamPodsFullPayloadSchema
>;

/**
 * `environment.move.stalled`: The server no longer writes this kind; readers drop it.
 */
export const hostNotificationEnvironmentMoveStalledPayloadSchema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("environment_move_stalled"),
        environmentId: idSchema,
        hostId: z.string().min(1),
        hostName: z.string(),
        remaining: z.number().int().nonnegative(),
        reason: z.string().min(1),
      })
      .catchall(z.unknown()),
);
export type HostNotificationEnvironmentMoveStalledPayload = z.infer<
  typeof hostNotificationEnvironmentMoveStalledPayloadSchema
>;

/** `environment.apply.failed`: The server no longer writes this kind; readers drop it. */
export const hostNotificationEnvironmentApplyFailedPayloadSchema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("environment_apply_failed"),
        environmentId: idSchema,
        hostId: z.string().min(1),
        hostName: z.string(),
        itemKey: z.string().min(1),
        reason: z.string().min(1),
        sandbox: z
          .object({
            sandboxId: z.string().min(1).nullable().optional(),
            operationId: z.string().min(1).nullable().optional(),
            name: z.string(),
            configurationName: z.string(),
            attemptId: z.string(),
            applied: z.array(z.string()),
            notApplied: z.array(z.string()),
          })
          .nullable()
          .optional(),
      })
      .catchall(z.unknown()),
);
export type HostNotificationEnvironmentApplyFailedPayload = z.infer<
  typeof hostNotificationEnvironmentApplyFailedPayloadSchema
>;

/**
 * `team.role.changed`: a member's own role moved. The notification center
 * carries agent states only, and this is a named exception — a member is
 * told their role changed the way a task's collaborators are told theirs did —
 * so the server writes it and readers show it. It announces itself nowhere:
 * no toast, no chime, no push. No notification hook sees it either: hooks
 * observe a host's own notification store, and this kind is written only
 * server-side.
 */
export const hostNotificationTeamRoleChangedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("team_role_changed"),
      environmentId: idSchema,
      teamName: z.string(),
      from: z.string().min(1),
      to: z.string().min(1),
    })
    .catchall(z.unknown()),
);
export type HostNotificationTeamRoleChangedPayload = z.infer<
  typeof hostNotificationTeamRoleChangedPayloadSchema
>;

/**
 * `team.host.returned`: The server no longer writes this kind; readers drop it.
 */
export const hostNotificationTeamHostReturnedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("team_host_returned"),
      environmentId: idSchema,
      teamName: z.string(),
      hostName: z.string(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationTeamHostReturnedPayload = z.infer<
  typeof hostNotificationTeamHostReturnedPayloadSchema
>;

/** `secret.removed`: The server no longer writes this kind; readers drop it. */
export const hostNotificationSecretRemovedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("secret_removed"),
      environmentId: idSchema,
      secretName: z.string(),
      outcome: z.enum(["revoked", "cleanup_requested", "destroyed"]),
    })
    .catchall(z.unknown()),
);
export type HostNotificationSecretRemovedPayload = z.infer<
  typeof hostNotificationSecretRemovedPayloadSchema
>;

/** The `sandbox.notice` payload's notice. The server no longer writes this kind; readers drop it. */
export const hostNotificationSandboxNoticeSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("resting_warning"),
      destroyAt: z.number().int().nonnegative(),
      periodMinutes: z.number().int().positive(),
    }),
    z.object({ kind: z.literal("resting_destroyed") }),
    z.object({
      kind: z.literal("frozen"),
      cause: z.enum(["credits", "payer_removed"]),
    }),
    z.object({
      kind: z.literal("frozen_warning"),
      daysLeft: z.number().int().positive(),
    }),
    z.object({ kind: z.literal("frozen_deleting") }),
    z.object({ kind: z.literal("frozen_destroyed") }),
    z.object({ kind: z.literal("create_failed") }),
    z.object({ kind: z.literal("lost") }),
    z.object({
      kind: z.literal("destroyed_by_member"),
      actorName: z.string().nullable(),
      destroyedAt: z.number().int().nonnegative().optional(),
      stoppedAgentTaskTitles: z.array(z.string()).optional(),
    }),
    z.object({
      kind: z.literal("manual_rest"),
      verb: z.enum(["suspend", "stop"]),
      outcome: z.enum(["confirmed", "failed"]),
      byYou: z.boolean(),
      actorName: z.string().nullable(),
      confirmedAt: z.number().int().nonnegative().optional(),
    }),
  ]),
);
export type HostNotificationSandboxNotice = z.infer<
  typeof hostNotificationSandboxNoticeSchema
>;

/** `sandbox.notice`: The server no longer writes this kind; readers drop it. */
export const hostNotificationSandboxNoticePayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("sandbox_notice"),
      sandboxId: idSchema,
      sandboxName: z.string(),
      notice: hostNotificationSandboxNoticeSchema,
    })
    .catchall(z.unknown()),
);
export type HostNotificationSandboxNoticePayload = z.infer<
  typeof hostNotificationSandboxNoticePayloadSchema
>;

/**
 * `notification.hooks.removed`: The server no longer writes this kind; readers
 * drop it. No hook identity, configuration, URL or header may ride a removal
 * notice.
 */
export const hostNotificationHooksRemovedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("notification_hooks_removed"),
      hostId: idSchema,
      hostName: z.string(),
      count: z.number().int().positive(),
    })
    .strict(),
);
export type HostNotificationHooksRemovedPayload = z.infer<
  typeof hostNotificationHooksRemovedPayloadSchema
>;

export const hostNotificationReadonlyAccessRetiredPayloadSchema = lazySchema(
  () =>
    z.discriminatedUnion("scope", [
      z
        .object({
          kind: z.literal("readonly_access_retired"),
          scope: z.literal("task"),
          taskId: idSchema,
          taskTitle: z.string().max(200),
        })
        .strict(),
      z
        .object({
          kind: z.literal("readonly_access_retired"),
          scope: z.literal("team"),
          environmentId: idSchema,
          teamName: z.string().min(1).max(200),
          invitation: z.boolean(),
        })
        .strict(),
    ]),
);
export type HostNotificationReadonlyAccessRetiredPayload = z.infer<
  typeof hostNotificationReadonlyAccessRetiredPayloadSchema
>;

export const hostNotificationCollabInvitedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("collab_invited"),
      epicId: idSchema,
      actorName: z.string().min(1).max(200),
    })
    .strict(),
);
export type HostNotificationCollabInvitedPayload = z.infer<
  typeof hostNotificationCollabInvitedPayloadSchema
>;

export const hostNotificationCollabRoleChangedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("collab_role_changed"),
      epicId: idSchema,
      actorName: z.string().min(1).max(200),
      newRole: z.string().min(1).max(100),
    })
    .strict(),
);
export type HostNotificationCollabRoleChangedPayload = z.infer<
  typeof hostNotificationCollabRoleChangedPayloadSchema
>;

export const hostNotificationCollabRevokedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("collab_revoked"),
      epicId: idSchema,
      actorName: z.string().min(1).max(200),
    })
    .strict(),
);
export type HostNotificationCollabRevokedPayload = z.infer<
  typeof hostNotificationCollabRevokedPayloadSchema
>;

export const hostNotificationCollabThreadCreatedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("collab_thread_created"),
      epicId: idSchema,
      artifactType: epicArtifactKindSchema,
      artifactId: idSchema,
      threadId: idSchema,
      actorName: z.string().min(1).max(200),
    })
    .strict(),
);
export type HostNotificationCollabThreadCreatedPayload = z.infer<
  typeof hostNotificationCollabThreadCreatedPayloadSchema
>;

export const hostNotificationCollabCommentAddedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("collab_comment_added"),
      epicId: idSchema,
      artifactType: epicArtifactKindSchema,
      artifactId: idSchema,
      threadId: idSchema,
      actorName: z.string().min(1).max(200),
    })
    .strict(),
);
export type HostNotificationCollabCommentAddedPayload = z.infer<
  typeof hostNotificationCollabCommentAddedPayloadSchema
>;

export const hostNotificationCollabThreadResolvedPayloadSchema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("collab_thread_resolved"),
        epicId: idSchema,
        artifactType: epicArtifactKindSchema,
        artifactId: idSchema,
        threadId: idSchema,
        actorName: z.string().min(1).max(200),
      })
      .strict(),
);
export type HostNotificationCollabThreadResolvedPayload = z.infer<
  typeof hostNotificationCollabThreadResolvedPayloadSchema
>;

export const hostNotificationCollabThreadDeletedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("collab_thread_deleted"),
      epicId: idSchema,
      artifactType: epicArtifactKindSchema,
      artifactId: idSchema,
      threadId: idSchema,
      actorName: z.string().min(1).max(200),
    })
    .strict(),
);
export type HostNotificationCollabThreadDeletedPayload = z.infer<
  typeof hostNotificationCollabThreadDeletedPayloadSchema
>;

/**
 * A team's reviewer decided a message the person's agent sent to that team's
 * bot. `epicId`, `chatId` and `hostId` name the SENDING agent (its Task, its
 * chat, the host the chat is bound to), the one link its owner can open.
 * `surface` says how to open it when the notice was written: `"chat"` when
 * `chatId` names a chat in `epicId` (a terminal agent converted to a chat
 * keeps its id), `"terminal"` when it names a published terminal agent that
 * is not a chat, or no sender row remained.
 * Strict: the message, the reviewer's comment and any account id never ride.
 */
export const hostNotificationA2aReviewDecidedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("a2a_review_decided"),
      reviewId: idSchema,
      decision: z.enum(["approved", "rejected", "withheld"]),
      epicId: idSchema,
      chatId: idSchema,
      hostId: idSchema,
      surface: z.enum(["chat", "terminal"]),
    })
    .strict(),
);
export type HostNotificationA2aReviewDecidedPayload = z.infer<
  typeof hostNotificationA2aReviewDecidedPayloadSchema
>;

/**
 * How many messages wait for review in a team's environment, as its Admins
 * are told. `revision` is the queue's, so a reader can tell two counts apart.
 * Strict: no message text, comment, sender or bot ever rides.
 */
export const hostNotificationA2aReviewPendingPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("a2a_review_pending"),
      environmentId: idSchema,
      pendingCount: z.number().int().nonnegative(),
      revision: z.number().int().nonnegative(),
    })
    .strict(),
);
export type HostNotificationA2aReviewPendingPayload = z.infer<
  typeof hostNotificationA2aReviewPendingPayloadSchema
>;

/**
 * A team asks the person to take one of its tasks (the entry's `epicId`).
 * The person answers the move `moveId` within 7 days. Strict: no name or
 * account id rides.
 */
export const hostNotificationTaskMoveRequestedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("task_move_requested"),
      moveId: taskMoveIdSchema,
    })
    .strict(),
);
export type HostNotificationTaskMoveRequestedPayload = z.infer<
  typeof hostNotificationTaskMoveRequestedPayloadSchema
>;

/**
 * The move of the entry's task ended for `endReason`. `to` says
 * whether it was going to a person's own tasks or a team's.
 * `readerLostAccess` is true for a reader who can no longer open the task (not
 * in its new place, no other grant). Strict: no name or account id rides.
 */
export const hostNotificationTaskMoveEndedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("task_move_ended"),
      to: z.enum(["personal", "team"]),
      endReason: taskMoveEndReasonSchema,
      readerLostAccess: z.boolean(),
    })
    .strict(),
);
export type HostNotificationTaskMoveEndedPayload = z.infer<
  typeof hostNotificationTaskMoveEndedPayloadSchema
>;

/**
 * The chat a sandbox setup was proposed in, on the host it is bound to.
 * `surface` as {@link hostNotificationA2aReviewDecidedPayloadSchema} has it.
 */
const setupOriginSchema = lazySchema(() =>
  z
    .object({
      epicId: idSchema,
      chatId: idSchema,
      hostId: idSchema,
      surface: z.enum(["chat", "terminal"]),
    })
    .strict(),
);

/**
 * The image of a setup the reader saved did not build. Versions are numbered
 * per `os`, so `versionNumber` names one only beside it; it is null for a setup
 * saved before setups were numbered. `origin` is null when the setup was saved
 * outside a chat, or the reader could not open that chat when the notice was
 * written: the row then opens `environmentId`'s setup in Settings. Strict: no
 * build output, name or account id rides.
 */
export const hostNotificationSetupImageFailedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("setup_image_failed"),
      environmentId: idSchema,
      os: sandboxOsSchema,
      versionNumber: z.number().int().positive().nullable(),
      origin: setupOriginSchema.nullable(),
    })
    .strict(),
);
export type HostNotificationSetupImageFailedPayload = z.infer<
  typeof hostNotificationSetupImageFailedPayloadSchema
>;

/**
 * Version `versionId` of `environmentId`'s setup was sent to the reader, who
 * can save it. `actorName` is who sent it, null when they have no name to
 * show. `repositories` are the names to show, a name two owners share as
 * `owner/repo`. Strict: the sender's note stays on the version, and no account
 * id rides.
 */
export const hostNotificationSetupProposalSentPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("setup_proposal_sent"),
      environmentId: idSchema,
      versionId: idSchema,
      actorName: z.string().min(1).max(200).nullable(),
      repositories: z.array(z.string().min(1)),
    })
    .strict(),
);
export type HostNotificationSetupProposalSentPayload = z.infer<
  typeof hostNotificationSetupProposalSentPayloadSchema
>;

/**
 * `bot.told` payload: the answer a bot thought worth telling, which the row
 * opens. `title` is the bot's name and its own few words ("Incident triage
 * found a cause"), `message` the start of the answer. Both are plain text: a
 * reader shows them as they come, so the writer takes the Markdown out.
 */
export const hostNotificationBotToldPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("bot_told"),
      epicId: idSchema,
      chatId: idSchema,
      messageId: idSchema,
      /** The block of that message with the answer. */
      blockId: idSchema.optional(),
      title: z.string().min(1),
      message: z.string().min(1),
      /** {@link parseHostNotificationChatSender} reads it. */
      sender: z.unknown().optional(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationBotToldPayload = z.infer<
  typeof hostNotificationBotToldPayloadSchema
>;

/**
 * `connector.approved` payload: the environment and the service the reader can
 * now connect. `title` says who approved what ("A Sentry admin approved
 * Acme"), `message` is the service's name. No account id rides.
 */
export const hostNotificationConnectorApprovedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("connector_approved"),
      environmentId: idSchema,
      catalogueId: idSchema,
      title: z.string().min(1),
      message: z.string().min(1),
    })
    .catchall(z.unknown()),
);
export type HostNotificationConnectorApprovedPayload = z.infer<
  typeof hostNotificationConnectorApprovedPayloadSchema
>;

export const connectorRequestOutcomeSchema = lazySchema(() =>
  z.enum(["connected", "approved", "declined"]),
);

/**
 * The reader's request to the owner of `accountName`, for `service`, ended:
 * the account is connected in `environmentId`, it is approved and somebody
 * still has to connect it, or it was not approved. `teamName` is null in the
 * reader's personal environment. Strict: no name of who approved it and no
 * account id rides.
 */
export const hostNotificationConnectorRequestEndedPayloadSchema = lazySchema(
  () =>
    z
      .object({
        kind: z.literal("connector_request_ended"),
        environmentId: idSchema,
        teamName: z.string().min(1).max(200).nullable(),
        service: z.enum(["github"]),
        accountName: z.string().min(1).max(200),
        outcome: connectorRequestOutcomeSchema,
      })
      .strict(),
);
export type HostNotificationConnectorRequestEndedPayload = z.infer<
  typeof hostNotificationConnectorRequestEndedPayloadSchema
>;

/**
 * `team.computer.claimed`: a member moved one of the team's computers to their
 * own. Told to the team's other members, never to the claimant. `computerName`
 * is null for a computer that had none.
 */
export const hostNotificationTeamComputerClaimedPayloadSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("team_computer_claimed"),
      environmentId: idSchema,
      teamName: z.string(),
      claimantName: z.string(),
      computerName: z.string().min(1).nullable(),
    })
    .catchall(z.unknown()),
);
export type HostNotificationTeamComputerClaimedPayload = z.infer<
  typeof hostNotificationTeamComputerClaimedPayloadSchema
>;

// The durable entry is an address. The reader fetches names and pending
// state under current permissions before offering any action.
export const hostNotificationEnvironmentJoinRequestedPayloadSchema = lazySchema(
  () =>
    z.strictObject({
      kind: z.literal("environment_join_requested"),
      teamId: idSchema,
      environmentId: idSchema,
      requestId: idSchema,
    }),
);
export type HostNotificationEnvironmentJoinRequestedPayload = z.infer<
  typeof hostNotificationEnvironmentJoinRequestedPayloadSchema
>;

export const hostNotificationEnvironmentJoinAnsweredPayloadSchema = lazySchema(
  () =>
    hostNotificationEnvironmentJoinRequestedPayloadSchema.extend({
      kind: z.literal("environment_join_answered"),
      state: z.enum(["approved", "declined"]),
    }),
);
export type HostNotificationEnvironmentJoinAnsweredPayload = z.infer<
  typeof hostNotificationEnvironmentJoinAnsweredPayloadSchema
>;

export const hostNotificationKnownPayloadSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    hostNotificationChatStoppedPayloadSchema,
    hostNotificationEpicStoppedPayloadSchema,
    hostNotificationAgentStalledPayloadSchema,
    hostNotificationWorkspaceOperationFailedPayloadSchema,
    hostNotificationApprovalPayloadSchema,
    hostNotificationInterviewPayloadSchema,
    hostNotificationWorktreeDeletionPayloadSchema,
    hostNotificationWorktreeAutoCleanupPayloadSchema,
    hostNotificationManagedCommandDeliveryParkedPayloadSchema,
    hostNotificationWorkspaceRecoveryPayloadSchema,
    hostNotificationBotThreadVerdictPayloadSchema,
    hostNotificationBotConversationPayloadSchema,
    hostNotificationBrowserHumanNeededPayloadSchema,
    hostNotificationSecretGrantRequestPayloadSchema,
    hostNotificationSecretExportMintedPayloadSchema,
    hostNotificationSecretRotatedPayloadSchema,
    hostNotificationTeamMemberRemovedPayloadSchema,
    hostNotificationTeamMemberJoinedPayloadSchema,
    hostNotificationTeamPolicyUnappliedPayloadSchema,
    hostNotificationTeamPolicyAuthorityExpiredPayloadSchema,
    hostNotificationTeamInstallingAdminGonePayloadSchema,
    hostNotificationTeamPlanUnlinkedPayloadSchema,
    hostNotificationTeamPodsFullPayloadSchema,
    hostNotificationEnvironmentMoveStalledPayloadSchema,
    hostNotificationEnvironmentApplyFailedPayloadSchema,
    hostNotificationTeamRoleChangedPayloadSchema,
    hostNotificationReadonlyAccessRetiredPayloadSchema,
    hostNotificationTeamHostReturnedPayloadSchema,
    hostNotificationSecretRemovedPayloadSchema,
    hostNotificationSandboxNoticePayloadSchema,
    hostNotificationHooksRemovedPayloadSchema,
    hostNotificationFeedbackDraftPayloadSchema,
    hostNotificationAgentRequestPayloadSchema,
    hostNotificationBotServicePayloadSchema,
    hostNotificationCollabInvitedPayloadSchema,
    hostNotificationCollabRoleChangedPayloadSchema,
    hostNotificationCollabRevokedPayloadSchema,
    hostNotificationCollabThreadCreatedPayloadSchema,
    hostNotificationCollabCommentAddedPayloadSchema,
    hostNotificationCollabThreadResolvedPayloadSchema,
    hostNotificationCollabThreadDeletedPayloadSchema,
    hostNotificationA2aReviewDecidedPayloadSchema,
    hostNotificationA2aReviewPendingPayloadSchema,
    hostNotificationTaskMoveRequestedPayloadSchema,
    hostNotificationTaskMoveEndedPayloadSchema,
    hostNotificationSetupImageFailedPayloadSchema,
    hostNotificationSetupProposalSentPayloadSchema,
    hostNotificationBotToldPayloadSchema,
    hostNotificationConnectorApprovedPayloadSchema,
    hostNotificationConnectorRequestEndedPayloadSchema,
    hostNotificationTeamComputerClaimedPayloadSchema,
    hostNotificationEnvironmentJoinRequestedPayloadSchema,
    hostNotificationEnvironmentJoinAnsweredPayloadSchema,
  ]),
);
export type HostNotificationKnownPayload = z.infer<
  typeof hostNotificationKnownPayloadSchema
>;
export type HostNotificationKnownPayloadKind =
  HostNotificationKnownPayload["kind"];

/**
 * Total second-stage parse: a known, well-formed payload or `null`.
 * `null` means "degrade to generic rendering" — it is never an error.
 */
export function parseKnownHostNotificationPayload(
  value: unknown,
): HostNotificationKnownPayload | null {
  const parsed = hostNotificationKnownPayloadSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/**
 * Kind-coupled second-stage parse: a payload is trusted only when its shape
 * matches the enclosing notification kind (`agent.stopped` → chat | epic,
 * `agent.stalled` → agent_stalled, approval/interview → their own arm). A
 * cross-kind payload is malformed row data - it must take the generic/null
 * degradation path, not mint contradictory presentation, navigation, or
 * webhook output. Semantic consumers that know the row kind should use this
 * over `parseKnownHostNotificationPayload`.
 */
export function parseKnownHostNotificationPayloadForKind(
  notificationKind: HostNotificationKind,
  value: unknown,
): HostNotificationKnownPayload | null {
  const payload = parseKnownHostNotificationPayload(value);
  if (payload === null) {
    return null;
  }
  return payloadKindMatchesNotificationKind(notificationKind, payload.kind)
    ? payload
    : null;
}

function payloadKindMatchesNotificationKind(
  notificationKind: HostNotificationKind,
  payloadKind: HostNotificationKnownPayloadKind,
): boolean {
  switch (notificationKind) {
    case "agent.stopped":
      return payloadKind === "chat" || payloadKind === "epic";
    case "agent.stalled":
      return payloadKind === "agent_stalled";
    case "workspace.operation.failed":
      return payloadKind === "workspace_operation_failed";
    case "approval.requested":
      return payloadKind === "approval";
    case "interview.requested":
      return payloadKind === "interview";
    // A FUTURE operation adds its arm above and its kind to this list; until a
    // client learns that kind, its rows degrade to the common-field tier
    // rather than failing - which is the property the whole payload tier
    // exists to provide.
    case "host.operation.finished":
      return (
        payloadKind === "worktree_deletion" ||
        payloadKind === "worktree_auto_cleanup" ||
        payloadKind === "managed_command_delivery_parked" ||
        payloadKind === "workspace_recovery" ||
        payloadKind === "bot_thread_verdict" ||
        payloadKind === "bot_conversation"
      );
    case "browser.human.needed":
      return payloadKind === "browser_human_needed";
    case "secret.grant.requested":
      return payloadKind === "secret_grant_request";
    case "secret.export.minted":
      return payloadKind === "secret_export_minted";
    case "secret.rotated":
      return payloadKind === "secret_rotated";
    case "team.member.removed":
      return payloadKind === "team_member_removed";
    case "team.member.joined":
      return payloadKind === "team_member_joined";
    case "team.policy.unapplied":
      return payloadKind === "team_policy_unapplied";
    case "team.policy.authority_expired":
      return payloadKind === "team_policy_authority_expired";
    case "team.installing_admin.gone":
      return payloadKind === "team_installing_admin_gone";
    case "team.plan.unlinked":
      return payloadKind === "team_plan_unlinked";
    case "team.pods.full":
      return payloadKind === "team_pods_full";
    case "environment.move.stalled":
      return payloadKind === "environment_move_stalled";
    case "environment.apply.failed":
      return payloadKind === "environment_apply_failed";
    case "access.readonly.retired":
      return payloadKind === "readonly_access_retired";
    case "team.role.changed":
      return payloadKind === "team_role_changed";
    case "team.host.returned":
      return payloadKind === "team_host_returned";
    case "secret.removed":
      return payloadKind === "secret_removed";
    case "sandbox.notice":
      return payloadKind === "sandbox_notice";
    case "notification.hooks.removed":
      return payloadKind === "notification_hooks_removed";
    case "feedback.drafted":
      return payloadKind === "feedback_draft";
    case "request.opened":
      return payloadKind === "agent_request";
    case "bot.service":
      return payloadKind === "bot_service";
    case "collab.invited":
      return payloadKind === "collab_invited";
    case "collab.role.changed":
      return payloadKind === "collab_role_changed";
    case "collab.revoked":
      return payloadKind === "collab_revoked";
    case "collab.thread.created":
      return payloadKind === "collab_thread_created";
    case "collab.comment.added":
      return payloadKind === "collab_comment_added";
    case "collab.thread.resolved":
      return payloadKind === "collab_thread_resolved";
    case "collab.thread.deleted":
      return payloadKind === "collab_thread_deleted";
    case "a2a.review.decided":
      return payloadKind === "a2a_review_decided";
    case "a2a.review.pending":
      return payloadKind === "a2a_review_pending";
    case "task.move.requested":
      return payloadKind === "task_move_requested";
    case "task.move.ended":
      return payloadKind === "task_move_ended";
    case "setup.image.failed":
      return payloadKind === "setup_image_failed";
    case "setup.proposal.sent":
      return payloadKind === "setup_proposal_sent";
    case "bot.told":
      return payloadKind === "bot_told";
    case "connector.approved":
      return payloadKind === "connector_approved";
    case "connector.request.ended":
      return payloadKind === "connector_request_ended";
    case "environment.join.requested":
      return payloadKind === "environment_join_requested";
    case "environment.join.answered":
      return payloadKind === "environment_join_answered";
    case "team.computer.claimed":
      return payloadKind === "team_computer_claimed";
  }
}

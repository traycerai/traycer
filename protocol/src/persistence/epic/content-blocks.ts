import {
  commonRecordRegistry,
  EpicArtifactKindSchemaPreHtml,
} from "@traycer/protocol/common/registry";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import { managedCommandStatusSchema } from "@traycer/protocol/host/managed-command/unary-schemas";
import { sandboxOsSchema } from "@traycer/protocol/host/sandbox-control";
import { sandboxSetupRepositorySchema } from "@traycer/protocol/host/sandbox-setup";
import { webhookStampSchema } from "@traycer/protocol/environment/connector-webhooks";
import {
  userMessageSenderSchema,
  userMessageSenderSchemaPreReasonix,
} from "@traycer/protocol/persistence/epic/senders";
import { z } from "zod";
import {
  artifactManifestPathSchema,
  artifactObjectRefSchema,
} from "./artifacts";
import {
  imageByteLengthSchema,
  imageDimensionSchema,
  imageSha256HexSchema,
  supportedImageMediaTypeSchema,
} from "@traycer/protocol/persistence/epic/images";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { personReactionEmojiWireSchema } from "@traycer/protocol/host/courier/person-reaction";
import { jsonObjectSchema } from "@traycer/protocol/persistence/chat-sync/json";
import {
  connectorProposalStampSchema,
  triggerProposalStampSchema,
  canCarryDeferredTrigger,
  deferredTriggerProposalStampSchema,
} from "./connector-proposal";
import {
  answersEventSchema,
  chatRequestChangeSchema,
  chatRequestListeningSchema,
  connectorLineSchema,
  connectorPostStampSchema,
  outsideIdSchema,
  outsideTextSchema,
} from "./outside-conversation";

/**
 * Discriminated union of content blocks rendered inside an assistant
 * message. Each variant carries the same `baseBlockFields` (`blockId`,
 * `status`, `timestamp`) plus its kind-specific fields.
 */

const baseBlockFields = {
  blockId: lazySchema(() => z.string()),
  status: lazySchema(() => z.enum(["streaming", "completed", "errored"])),
  timestamp: lazySchema(() => z.number()),
  // Owner block id for nested rendering. When set, this block is a CHILD of
  // the referenced block (a subagent's own tool_call / file_change activity
  // nests under its `subagent` block). Absent/null for top-level activity.
  // Additive + nullable so blocks persisted before this field stay valid.
  parentBlockId: lazySchema(() => z.string().nullish()),
} as const;

// ACTION blocks (tool_call / command / file_change / subagent) can be
// force-finalized to two extra TERMINAL states when a turn ends before the
// block's own completion event arrives: `interrupted` (user hit Stop) or
// `superseded` (a steer-restart replaced the turn). Distinct from `completed`
// (which would mislead with a success check) and `errored` (a genuine failure).
// Scoped to action schemas only - text/reasoning/todo/error/compaction/steer/
// approval/interview never carry these (the accumulator never assigns them), so
// the schema models exactly what the system produces. Additive: blocks persisted
// before these values only ever used the base three, so old data still parses.
const actionBlockStatus = lazySchema(() =>
  z.enum(["streaming", "completed", "errored", "interrupted", "superseded"]),
);

const jsonContentSchema = getRecordSchema(
  commonRecordRegistry,
  "json-content",
  "latest",
);

const harnessIdSchema = getRecordSchema(
  commonRecordRegistry,
  "harness-id",
  "latest",
);

// Frozen pre-Reasonix copy of the canonical harness enum, for the three block
// members that carry a harness id onto a released `chat.subscribe` line (see
// `contentBlockSchemaPreReasonix`). Derived with `.extract()` off the live enum
// rather than re-spelled, so adding a vendor to the canonical list without
// deciding its freeze story is a compile error here. Do NOT add new harnesses.
const harnessIdSchemaPreReasonix = lazySchema(() =>
  harnessIdSchema.extract([
    "claude",
    "codex",
    "opencode",
    "traycer",
    "cursor",
    "grok",
    "qwen",
    "kiro",
    "droid",
    "kimi",
    "copilot",
    "kilocode",
    "openrouter",
    "amp",
    "devin",
    "pi",
    "hermes",
    "omp",
    "huggingface",
  ]),
);

// Durable provider-generated notice (Codex model reroute / safety
// verification / buffering, and future equivalents from other harnesses),
// carried as an ADDITIVE enrichment on `textBlockSchema` rather than a new
// `ContentBlock.type` - see `providerNotice` below for why. `harnessId` uses
// the persistence-layer's broad `harnessIdSchema`, not the host layer's
// narrower `GuiHarnessId` (persistence cannot import that layer - the
// dependency runs host -> persistence); mirrors `planSourceSchema.harnessId`.
// `harness_message` is the generic arm: a status line the harness itself
// routed to the user that is not model output and carries no structured
// facts (Claude Code's `system/informational` banners - hook feedback, blank
// prompt, and whatever else that channel grows). It is deliberately
// metadata-less; the other three name a specific provider behaviour and each
// has a `providerNoticeNormalizedMetadataSchema` variant.
// `fallback_applied` / `fallback_returned` / `fallback_return_blocked` /
// `fallback_wait_resumed` / `fallback_settled` are the provider-fallback
// attribution arms: the durable transcript record that the host moved this chat
// onto another profile/tuple after a failed turn, that it moved the chat BACK
// to its preferred tuple, that a return ended with the chat staying where it
// was, that a turn parked on a rate-limit reset has resumed, and that a
// traversal ENDED - what was tried, why it stopped, and where the chat was
// left. Metadata-less like `harness_message` - their facts (rung, from -> to
// tuple, reason, resetsAt, settlement code/cause/hops) are ordinary `details`
// label/value pairs, which need no `providerNoticeNormalizedMetadataSchema`
// variant and therefore no growth of that discriminated union.
//
// The three MOVE arms are three kinds rather than one because they are three
// different claims about the chat: it left its preferred tuple, it came back to
// it, or it tried to come back and did not. They shared `fallback_applied`
// until the audit found that a reader given only the kind could not tell a hop
// from a switch-back - and a blocked return, where nothing moved at all, was
// being announced under a kind whose name asserts that something did. The host
// has always distinguished them (`FallbackOutcomeRecord["kind"]`), but that
// vocabulary rides the separate last-outcome SLOT, which holds only the most
// recent one; the transcript rows themselves carried no discriminator.
//
// `fallback_settled` exists because the settlement receipt reached only the
// NOTIFICATION: the transcript's only settlement row was the queue-paused
// notice, which is appended solely when items were actually held and carries no
// cause. A settle with an empty queue therefore left the chat with nothing but
// an `info` terminal, and a client had no rendered account of a traversal that
// had walked its whole ladder.
export const providerNoticeKindSchema = lazySchema(() =>
  z.enum([
    "model_rerouted",
    "model_verification",
    "safety_buffering",
    "harness_message",
    "fallback_applied",
    "fallback_returned",
    "fallback_return_blocked",
    "fallback_wait_resumed",
    "fallback_settled",
  ]),
);
export type ProviderNoticeKind = z.infer<typeof providerNoticeKindSchema>;

/**
 * The notice kinds `host-v1.2.0` shipped - epic record `2.0` and
 * `chat.subscribe@1.0`-`1.6`. `host-v1.3.0` has since shipped `1.7` and `1.8`
 * (the baseline fixture records them), which admit `harness_message` as well;
 * those two and the frozen `1.9` bind `providerNoticeKindSchemaPreFallback`
 * below, and this list stays the freeze at or below `1.6`. Neither list names a
 * fallback kind, which is what keeps every fallback kind off every line below
 * `1.10`. The host half of that guarantee is `chat-frame-projection.ts`, and it
 * selects per NEGOTIATED MINOR rather than stripping against one list:
 * `providerNoticeKindsForSchemaVersion` answers `null` for a peer that already
 * accepts fallback notices (`1.10`+, nothing to strip),
 * `providerNoticeKindSchemaPreFallback`'s options for `1.7`-`1.9`, and THIS
 * list at or below `1.6` - see the note there. What every branch has in common
 * is the shape that matters: each reads a frozen enum's `.options` and strips
 * whatever falls OUTSIDE it, rather than naming kinds one at a time. That is
 * why `fallback_settled` needed no projection change to be safe - a value added
 * to the LIVE enum is automatically outside every frozen list, and so outside
 * every branch.
 *
 * An enum VALUE addition is the one growth a frozen `z.object` copy does not
 * absorb on its own: a released peer strips an unknown KEY, but strict-decodes
 * an unknown value and fails the whole block (`COMPATIBILITY.md`, "Same-major
 * changes"). So this is hand-frozen and bound into the pre-Reasonix copies
 * below - which reused the LIVE kind enum, since no kind had ever been added
 * when they were written - rather than left pointing at a schema that grows.
 *
 * Exported for `host/agent/gui/agent-runtime.ts`, whose frozen
 * `provider_notice.upsert` event carries the same enum on the same lines.
 */
// The literal list is the enum's source, and what module-scope consumers read:
// reading `.options` at module scope would build the schema at import.
export const PROVIDER_NOTICE_KINDS_PRE_HARNESS_MESSAGE = [
  "model_rerouted",
  "model_verification",
  "safety_buffering",
] as const;
export const providerNoticeKindSchemaPreHarnessMessage = lazySchema(() =>
  z.enum(PROVIDER_NOTICE_KINDS_PRE_HARNESS_MESSAGE),
);

/**
 * The notice kinds `chat.subscribe@1.7`, `@1.8` and `@1.9` ship - everything
 * before the provider-fallback attribution arms.
 *
 * `1.7` and `1.8` shipped in `host-v1.3.0` and `1.9` in the `v1.3.x` staging
 * builds, so each has a peer population, and an enum VALUE addition is the
 * growth their frozen `z.object` copies cannot absorb on their own - same as
 * `providerNoticeKindSchemaPreHarnessMessage` above. `1.10` is the only line
 * that admits any fallback attribution kind - `fallback_applied`,
 * `fallback_returned`, `fallback_return_blocked`, `fallback_wait_resumed` or
 * `fallback_settled`.
 *
 * Derived with `.extract()` off the live enum rather than re-spelled, so this
 * list can only ever name kinds the live enum still has. Note what that does
 * NOT catch: adding a value to the live enum leaves this extract compiling
 * unchanged, which is the CORRECT default (a new kind is born unreleased and
 * must stay off these lines) but means the freeze story for a new kind is a
 * decision to make, not a compile error to wait for. `fallback_settled` was
 * added under exactly that rule and deliberately left out here, and so were
 * `fallback_returned` / `fallback_return_blocked` when the three move arms were
 * split apart.
 * Do NOT add new kinds.
 */
export const providerNoticeKindSchemaPreFallback = lazySchema(() =>
  providerNoticeKindSchema.extract([
    "model_rerouted",
    "model_verification",
    "safety_buffering",
    "harness_message",
  ]),
);

export const providerNoticeToneSchema = lazySchema(() =>
  z.enum(["info", "warning"]),
);
export type ProviderNoticeTone = z.infer<typeof providerNoticeToneSchema>;

export const providerNoticeDetailSchema = lazySchema(() =>
  z.object({
    label: z.string(),
    value: z.string(),
  }),
);
export type ProviderNoticeDetail = z.infer<typeof providerNoticeDetailSchema>;

// Narrow, JSON-serializable per-notice-kind facts - normalized from the raw
// provider payload at conversion time. Never carries the raw payload or user
// code; only the specific fields each notice kind needs to render/search.
export const providerNoticeNormalizedMetadataSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("model_rerouted"),
      fromModel: z.string(),
      toModel: z.string(),
      reason: z.string(),
    }),
    z.object({
      type: z.literal("model_verification"),
      verifications: z.array(z.string()),
    }),
    z.object({
      type: z.literal("safety_buffering"),
      model: z.string(),
      fasterModel: z.string().nullable(),
      useCases: z.array(z.string()),
      reasons: z.array(z.string()),
      terminalReason: z.string().nullable(),
    }),
  ]),
);
export type ProviderNoticeNormalizedMetadata = z.infer<
  typeof providerNoticeNormalizedMetadataSchema
>;

/**
 * One hop of a settled fallback traversal, as the settled card lists it.
 *
 * Every string is host-RENDERED: the card prints them verbatim, so none is a
 * raw error message and none is a full id. `profileLabel` is the profile's
 * name, or the Terminal account's; an account that cannot be named is shown by
 * a short prefix of its profile id (a host-minted local key, not an account
 * identifier), and two accounts with the same name are told apart by the same
 * prefix. `endedLabel` is an open
 * string for the reason `fallbackTargetSkipSchema.reason` is one - a strict
 * enum is strict on the CLIENT, and a reason a released build has never heard
 * of would fail the whole row over a field that is only rendered.
 */
export const providerNoticeReceiptStepSchema = lazySchema(() =>
  z.object({
    /**
     * A CLOSED enum on a record that is persisted AND published, so it carries
     * the `.catch(...)` guard the interview block's settlement enums do: a kind
     * a newer writer adds (a fourth step shape) would otherwise make every
     * older reader reject the whole assistant message over one rendered row.
     * `"unknown"` is the degraded reading, never a value a writer emits; a
     * renderer shows such a step from its labels alone.
     */
    kind: z.enum(["switch", "wait", "retry", "unknown"]).catch("unknown"),
    providerLabel: z.string(),
    modelLabel: z.string(),
    profileLabel: z.string(),
    /** When a `wait` step resumed; `null` on `switch` / `retry`. */
    resumedAt: z.number().nullable(),
    endedLabel: z.string(),
  }),
);
export type ProviderNoticeReceiptStep = z.infer<
  typeof providerNoticeReceiptStepSchema
>;

/**
 * The structured account of a traversal that ENDED, carried on the one
 * `fallback_settled` notice a failure settlement writes onto the latest
 * attempt's row. The settled card composes on a receipt being present
 * (`(receipt ?? null) !== null`): every superseded notice shares the
 * `fallback_settled` kind and carries `null`, so the kind alone cannot tell
 * the card from a divider.
 */
export const providerNoticeReceiptSchema = lazySchema(() =>
  z.object({
    causeLabel: z.string(),
    steps: z.array(providerNoticeReceiptStepSchema),
  }),
);
export type ProviderNoticeReceipt = z.infer<typeof providerNoticeReceiptSchema>;

export const providerNoticeMetadataSchema = lazySchema(() =>
  z
    .object({
      harnessId: harnessIdSchema,
      noticeKind: providerNoticeKindSchema,
      tone: providerNoticeToneSchema,
      title: z.string(),
      message: z.string().nullable(),
      details: z.array(providerNoticeDetailSchema),
      metadata: providerNoticeNormalizedMetadataSchema.nullable(),
      // A KEY, not a new notice kind or metadata arm (`chat.subscribe@1.18`):
      // a peer that predates it strips the key and keeps the row, where a new
      // union member would fail the row whole. Lines `1.10`-`1.17` bind the
      // hand-frozen `providerNoticeMetadataSchemaPreReceipt` below.
      //
      // ABSENT means NOT RECORDED - a notice persisted before the key, or
      // written by a host too old to know it - and `null` means "recorded,
      // no receipt", which is what every superseded settlement notice
      // carries. Neither is a settled card; a reader folds both with
      // `?? null`. Spelled `.optional()` rather than `.default(null)`, as
      // `assistantMessageSchema.turnProfile` is and for its reason: a
      // defaulted key is REQUIRED on the inferred type, and a notice is
      // written as an object literal across the host, the GUI and their
      // suites, none of which has a receipt to state. The cost of that
      // choice is that the compiler no longer notices a copy that drops the
      // key, so anything rebuilding a notice must spread it, never pick its
      // fields.
      receipt: providerNoticeReceiptSchema.nullable().optional(),
    })
    .superRefine((notice, ctx) => {
      if (
        notice.metadata !== null &&
        notice.noticeKind !== notice.metadata.type
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "noticeKind must match metadata.type",
          path: ["metadata", "type"],
        });
      }
    }),
);
export type ProviderNoticeMetadata = z.infer<
  typeof providerNoticeMetadataSchema
>;

/**
 * Wire-freeze copy of the notice metadata as `chat.subscribe@1.10` through
 * `@1.17` ship it: the live shape without the `receipt` that `1.18` added.
 * Hand-copied field-for-field, NOT `.omit()`-derived from the live object, so
 * a later key cannot reach those lines through it. Bound through the frozen
 * text blocks below (`textBlockSchemaPreReceipt`, `textBlockSchemaPreBrowser`).
 */
export const providerNoticeMetadataSchemaPreReceipt = lazySchema(() =>
  z
    .object({
      harnessId: harnessIdSchema,
      noticeKind: providerNoticeKindSchema,
      tone: providerNoticeToneSchema,
      title: z.string(),
      message: z.string().nullable(),
      details: z.array(providerNoticeDetailSchema),
      metadata: providerNoticeNormalizedMetadataSchema.nullable(),
    })
    .superRefine((notice, ctx) => {
      if (
        notice.metadata !== null &&
        notice.noticeKind !== notice.metadata.type
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "noticeKind must match metadata.type",
          path: ["metadata", "type"],
        });
      }
    }),
);

export const browserSessionReferenceSchema = lazySchema(() =>
  z.object({
    hostId: z.string(),
    sessionId: z.string(),
    tabId: z.string(),
    profile: z.enum(["primary", "isolated"]),
    title: z.string().optional(),
  }),
);
export type BrowserSessionReference = z.infer<
  typeof browserSessionReferenceSchema
>;

/** The text shape through chat.subscribe@1.54. */
export const textBlockSchemaPreExternalReply = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("text"),
    text: z.string(),
    // Additive enrichment: when set, this text block is a durable provider
    // notice (Codex model reroute / safety verification / buffering) and a
    // `chat.subscribe@1.3`+ reader projects it to a compact provider-notice
    // segment. `text` always carries a concise fallback rendering, so a reader
    // that strips or predates this key still renders plain assistant text -
    // this is NOT a new persisted `ContentBlock.type`. Nullable + defaulted so
    // blocks persisted before this field parse cleanly, and so pre-1.3 stream
    // subscribers can be projected down to the fallback text (see
    // `chat-frame-projection.ts`).
    providerNotice: providerNoticeMetadataSchema.nullable().default(null),
    // First browser use in a chat. Older readers retain the text fallback.
    browserSession: browserSessionReferenceSchema.optional(),
  }),
);
/** The text shape `chat.subscribe@1.55` through `@1.70` ship. */
export const textBlockSchemaPreOutsideConversations = lazySchema(() =>
  textBlockSchemaPreExternalReply.extend({
    externalReply: externalReplyStampSchema.optional(),
  }),
);
export const textBlockSchema = lazySchema(() =>
  textBlockSchemaPreOutsideConversations.extend({
    /** The outside message this text answers (`chat.subscribe@1.74`). */
    answersEvent: answersEventSchema.optional().catch(undefined),
  }),
);
export type TextBlock = z.infer<typeof textBlockSchema>;

// Wire-freeze copy from before browser-session references. Released chat
// snapshots must retain the text fallback without absorbing this live-only
// enrichment through a shared text-block schema. Its notice is the pre-receipt
// freeze too: every line that binds this block (`1.10`-`1.12`) predates `1.18`.
const textBlockSchemaPreBrowser = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("text"),
    text: z.string(),
    providerNotice: providerNoticeMetadataSchemaPreReceipt
      .nullable()
      .default(null),
  }),
);

// Wire-freeze copy of the text block as `chat.subscribe@1.13`-`@1.17` ship it:
// the browser-session reference present, the notice's `receipt` absent. Bound
// through `contentBlockSchemaPreReceipt`.
const textBlockSchemaPreReceipt = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("text"),
    text: z.string(),
    providerNotice: providerNoticeMetadataSchemaPreReceipt
      .nullable()
      .default(null),
    browserSession: browserSessionReferenceSchema.optional(),
  }),
);

export const reasoningBlockSchema = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("reasoning"),
    content: z.string(),
    // Wall-clock start of the reasoning stream (first delta). Immutable across
    // deltas and finalize - unlike `timestamp`, which tracks the latest update and
    // becomes the completion time on finalize - so the GUI can render a stable
    // "Thought for Xs" duration. Nullable for blocks persisted before this field.
    startedAt: z.number().nullable().default(null),
  }),
);
export type ReasoningBlock = z.infer<typeof reasoningBlockSchema>;

export const agentMessageSendSchema = lazySchema(() =>
  z.object({
    receiverAgentId: z.string(),
    message: z.string(),
    responseId: z.string().nullable(),
    expectReply: z.boolean(),
  }),
);
export type AgentMessageSend = z.infer<typeof agentMessageSendSchema>;

// Where a `traycer_send_message` call LANDED: the receiver's own transcript
// message id, pre-minted by the host at delivery time and returned in the
// tool's result. The result-side sibling of `agentMessageSend` (which reads the
// call's input at `tool_call.started`): the receipt does not exist until the
// host has served the call, so it is stamped at `tool_call.completed` from the
// result, exactly like `toolCallManagedCommandSchema`. It is the same id the
// communication graph records as the event's receiver-side origin ref, which is
// what lets the sender's "Sent message" card jump to the exact row in the
// receiver's scrollback. Null for a TUI receiver (its receipt is an inbox event,
// not a transcript row) and for every block persisted before this field.
export const agentMessageReceiptSchema = lazySchema(() =>
  z.object({
    receiverAgentId: z.string(),
    messageId: z.string(),
  }),
);
export type AgentMessageReceipt = z.infer<typeof agentMessageReceiptSchema>;

export const botSendSlackPostSchema = lazySchema(() =>
  z.object({
    channelId: z.string(),
    threadTs: z.string().nullable(),
  }),
);
export type BotSendSlackPost = z.infer<typeof botSendSlackPostSchema>;

// The channel post a bot's `traycer_reply`, `traycer_ask` or
// `traycer_announce` call wrote (Tracy Bots T94): the conversation it went to
// (the bot's channel or the session's thread), the post's message id, and for
// a question the request it opened. The host stamps it at
// `tool_call.completed` from the post it committed while serving the call,
// so the session view's card can read the post's state. Null for every other
// tool call and for every block persisted before this field.
//
// A send posted in Slack instead (Slack for Tracy, S4b) carries `slack`: the
// Slack channel and the thread root it went under (null for an announcement
// at the channel's top level and for a DM), so the card says where it went
// and links nowhere - no Traycer post exists. Its `messageId` is then the
// relay's item id, and `conversationId` the session's thread or, for an
// announcement, the Slack channel. Null for every Traycer post and for every
// receipt persisted before this member.
export const botSendReceiptSchema = lazySchema(() =>
  z.object({
    conversationId: z.string(),
    messageId: z.string(),
    requestId: z.string().nullable(),
    kind: z.enum(["reply", "ask", "announce"]),
    slack: botSendSlackPostSchema.nullable().default(null),
  }),
);
export type BotSendReceipt = z.infer<typeof botSendReceiptSchema>;

// Where a cross-host `traycer_send_message` call stands. A send to an agent on
// another host is queued through the cloud rather than delivered while the
// call runs, and the sending host learns only of a failure (traycer#2421):
//
// - `queued`: sent, and no failure has been reported for it.
// - `delivered`: written only by hosts built between the stamp's arrival and
//   traycer#2421, from the receiving host's delivered report. Current hosts
//   never write it, and the card reads it as `queued`.
// - `expired`: it waited past the delivery window and was dropped unread.
// - `failed`: it will not be delivered for any other terminal reason: the
//   receiving host refused it, or that host was removed and its queue purged.
//
// `targetHostOffline` is the host directory's last observation of the
// receiving host, read once at send time: a hint, never a guarantee either
// way. Defaulted `false`, so a stamp written before the field parses unchanged.
//
// Stamped at `tool_call.completed` from the queued result, then moved by the
// sending host as a terminal failure for `eventId` arrives - after the turn
// has ended, as an ordinary row update. Null for a send delivered on the same
// host and for every block persisted before this field.
export const agentMessageDeliveryStateSchema = lazySchema(() =>
  z.enum(["queued", "delivered", "expired", "failed"]),
);
export type AgentMessageDeliveryState = z.infer<
  typeof agentMessageDeliveryStateSchema
>;

export const agentMessageDeliverySchema = lazySchema(() =>
  z.object({
    targetHostId: z.string(),
    eventId: z.string(),
    state: agentMessageDeliveryStateSchema,
    targetHostOffline: z.boolean().default(false),
  }),
);
export type AgentMessageDelivery = z.infer<typeof agentMessageDeliverySchema>;

// Structured rendering of a tool call's input - the collapsed summary line
// (`inputSummary`) plus this optional expand body. Computed on the host at
// block-build time from the raw harness input, which is itself NOT persisted (it
// can be a whole file body - the dominant chat-doc bloat). Displayed fields are
// kept in full; the never-displayed bulk carriers (`old_string`/`new_string`/
// `content`/patch) are dropped. The derivation lives in
// `host/agent/gui/tool-input-detail.ts`.
export const toolInputDetailEntrySchema = lazySchema(() =>
  z.object({
    key: z.string(),
    label: z.string(),
    value: z.string(),
  }),
);

export const toolInputDetailSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("command"), command: z.string() }),
    z.object({
      kind: z.literal("fields"),
      entries: z.array(toolInputDetailEntrySchema),
    }),
  ]),
);
export type ToolInputDetail = z.infer<typeof toolInputDetailSchema>;

// A single task-todo tool call (TaskCreate / TaskUpdate / …) parsed into its
// todo item(s) at block-build time, so the GUI's pinned-todo stack reads
// structured items instead of re-parsing raw input (no longer persisted). The
// status/action vocabularies mirror `RuntimeTodoStatus` / `TaskTodoAction` in
// the host layer; re-declared here because persistence cannot import that
// layer (the dependency runs host -> persistence).
const taskTodoItemStatusSchema = lazySchema(() =>
  z.enum(["pending", "in_progress", "completed", "cancelled"]),
);
const taskTodoItemActionSchema = lazySchema(() =>
  z.enum(["create", "update", "start", "complete", "cancel", "list"]),
);
export const parsedTaskTodoSchema = lazySchema(() =>
  z.object({
    id: z.string().nullable(),
    text: z.string().nullable(),
    status: taskTodoItemStatusSchema.nullable(),
    priority: z.string().nullable(),
    activeForm: z.string().nullable(),
    action: taskTodoItemActionSchema,
  }),
);
export type ParsedTaskTodoPersisted = z.infer<typeof parsedTaskTodoSchema>;

export const backgroundTaskOutputSchema = lazySchema(() =>
  z.object({
    stdout: z.string(),
    stderr: z.string(),
    truncated: z.boolean(),
  }),
);
export type BackgroundTaskOutput = z.infer<typeof backgroundTaskOutputSchema>;

// One generated/edited image produced by a tool call (Codex `image_generation`
// and future equivalents), carried on the `tool_call` content block and its
// `tool_call.completed` runtime event. `attachmentHash` is the render source
// (SHA-256 content address into the epic attachment map); `filePath` is
// display-only metadata, never the render source. Array from day one - a
// single tool call can produce more than one image.
export const imageGenerationResultSchema = lazySchema(() =>
  z.object({
    attachmentHash: imageSha256HexSchema,
    mediaType: supportedImageMediaTypeSchema,
    byteLength: imageByteLengthSchema,
    width: imageDimensionSchema.default(null),
    height: imageDimensionSchema.default(null),
    alt: z.string().nullable().default(null),
    revisedPrompt: z.string().nullable().default(null),
    filePath: z.string().nullable().default(null),
  }),
);
export type ImageGenerationResult = z.infer<typeof imageGenerationResultSchema>;

/**
 * The identity every shell-tool correlation carries. `description` and
 * `monitoring` ride along even though the live record carries both, because
 * they are exactly what survives the record's death: a deleted shell's card
 * still names itself "Monitor · deploy watcher" instead of degrading to an
 * anonymous row.
 */
const toolCallManagedCommandIdentityFieldsPreRemoteShell = {
  commandId: lazySchema(() => z.string()),
  description: lazySchema(() => z.string()),
  monitoring: lazySchema(() => z.boolean()),
};

export const toolCallManagedCommandStartedSchemaPreRemoteShell = lazySchema(
  () =>
    z.object({
      event: z.literal("started").default("started"),
      ...toolCallManagedCommandIdentityFieldsPreRemoteShell,
      cwd: z.string().nullable().default(null),
    }),
);

export const toolCallManagedCommandRestartedSchemaPreRemoteShell = lazySchema(
  () =>
    z.object({
      event: z.literal("restarted"),
      ...toolCallManagedCommandIdentityFieldsPreRemoteShell,
      effectiveCommand: z.string(),
      effectiveCwd: z.string(),
      commandChanged: z.boolean(),
      cwdChanged: z.boolean(),
      outcome: managedCommandStatusSchema,
    }),
);

export const toolCallManagedCommandSchemaPreRemoteShell = lazySchema(() =>
  z.union([
    toolCallManagedCommandRestartedSchemaPreRemoteShell,
    toolCallManagedCommandStartedSchemaPreRemoteShell,
  ]),
);

const toolCallManagedCommandIdentityFields = {
  ...toolCallManagedCommandIdentityFieldsPreRemoteShell,
  /**
   * The host that runs this shell (`chat.subscribe@1.51`). Stamped for both
   * local and remote shells so a card knows where to open output or show a
   * host pill even after the shell ends or is retired. Null on pre-update cards.
   */
  hostId: lazySchema(() => z.string().nullable().optional()),
};

/**
 * The shell a `traycer_run_shell` call created, stamped onto the call's own
 * block so the transcript's start card can find it again.
 *
 * The id is the whole point and cannot be derived: it is minted by the host
 * inside the call and comes back only in the tool RESULT, which is never
 * persisted. Without it a start card can only guess which shell it is looking
 * at - and, worse, cannot tell a DELETED shell (look it up, find nothing) from
 * a block written before this field existed, which are the two states that must
 * read differently. The live record wins over the identity fields whenever
 * there is one - an agent can rename a shell or turn monitoring off, and the
 * card follows.
 *
 * `event` is DEFAULTED: every block stamped before restarts were correlated
 * carries only the identity, and it was always a start.
 *
 * `cwd` is the directory the successful call reported starting the shell in,
 * frozen with the block - deliberately not the live record's `cwd`, which a
 * later restart can move. The start card describes the call it is the record
 * of. Null on blocks stamped before it existed.
 */
export const toolCallManagedCommandStartedSchema = lazySchema(() =>
  z.object({
    event: z.literal("started").default("started"),
    ...toolCallManagedCommandIdentityFields,
    cwd: z.string().nullable().default(null),
    /**
     * Latest known lifecycle status stamped on the start card
     * (`chat.subscribe@1.51`), so a finished or retired shell's card still
     * shows its outcome once the live stream drops ended shells. Null on
     * pre-update cards.
     */
    lastStatus: managedCommandStatusSchema.nullable().optional(),
    /**
     * True only when the shell was explicitly deleted (`chat.subscribe@1.51`).
     * False for retired shells, which keep their host and lastStatus visible.
     */
    deleted: z.boolean().optional(),
  }),
);
export type ToolCallManagedCommandStarted = z.infer<
  typeof toolCallManagedCommandStartedSchema
>;

/**
 * One successful `traycer_restart_shell`, stamped onto its own call's block as
 * an immutable event. Never a second live card and never a mutation of the
 * start card: a transcript with three restarts holds three of these, in order,
 * and together they are the shell's spec history.
 *
 * Every field is a snapshot from the successful tool RESULT, not from the
 * call's inputs. The inputs are optional and provider-shaped (a `command`
 * given or omitted, a `cwd` equal to the stored one or not, explicit nulls);
 * the result carries the EFFECTIVE spec the shell relaunched under and the
 * host's own verdict on what changed against the spec before the call.
 * `commandChanged`/`cwdChanged` therefore mean "differs from what the shell ran
 * under before" - a restart naming the command already stored changed nothing,
 * and says so.
 *
 * `outcome` is the status the result reported - `running`, or `exited` for a
 * spawn failure - and is FROZEN: a restart card is history, and a live status
 * on every one of them would mutate them all to the same present. The
 * correlated start card stays the shell's one live card.
 */
export const toolCallManagedCommandRestartedSchema = lazySchema(() =>
  z.object({
    event: z.literal("restarted"),
    ...toolCallManagedCommandIdentityFields,
    effectiveCommand: z.string(),
    effectiveCwd: z.string(),
    commandChanged: z.boolean(),
    cwdChanged: z.boolean(),
    outcome: managedCommandStatusSchema,
    /**
     * True once the shell was explicitly deleted (`chat.subscribe@1.51`), so
     * the card stops offering its output. `outcome` stays frozen; this is the
     * one field of a restart stamp the host rewrites.
     */
    deleted: z.boolean().optional(),
  }),
);
export type ToolCallManagedCommandRestarted = z.infer<
  typeof toolCallManagedCommandRestartedSchema
>;

/**
 * What a shell-tool call did, stamped on its `tool_call` block. Nullable +
 * defaulted on the block: every other tool call, and every block written
 * before this existed, carries null.
 *
 * A plain union rather than `z.discriminatedUnion`: the started member's
 * discriminator is defaulted so the identity-only shape every existing block
 * carries still parses (a discriminated union refuses a missing
 * discriminator), and the restarted member goes first because its literal is
 * required - a legacy shape falls through to `started`.
 */
export const toolCallManagedCommandSchema = lazySchema(() =>
  z.union([
    toolCallManagedCommandRestartedSchema,
    toolCallManagedCommandStartedSchema,
  ]),
);
export type ToolCallManagedCommand = z.infer<
  typeof toolCallManagedCommandSchema
>;

/** Lowercase hex sha256 - the only form a content address is written in. */
const stampSha256Schema = lazySchema(() => z.string().regex(/^[0-9a-f]{64}$/));

export const ARTIFACT_STAMP_MAX_FILES = 1024;
export const ARTIFACT_STAMP_MAX_PATH_CHARS = 1024;
export const ARTIFACT_STAMP_MAX_MANIFEST_BYTES = 512 * 1024;

/** Bound inline history independently of the capture plane's storage limits. */
export const toolCallArtifactManifestSchema = lazySchema(() =>
  z
    .object({
      files: z
        .preprocess(
          (value, ctx) => {
            // z.record otherwise drops this key before its path can be checked.
            if (typeof value === "object" && value !== null) {
              if (Object.hasOwn(value, "__proto__")) {
                ctx.addIssue({
                  code: "custom",
                  message: "Invalid artifact manifest path",
                });
                return z.NEVER;
              }
              const paths = Object.keys(value);
              if (paths.length > ARTIFACT_STAMP_MAX_FILES) {
                ctx.addIssue({
                  code: "custom",
                  message: "Inline artifacts support at most 1024 files.",
                });
                return z.NEVER;
              }
              if (
                paths.some(
                  (path) => path.length > ARTIFACT_STAMP_MAX_PATH_CHARS,
                )
              ) {
                ctx.addIssue({
                  code: "custom",
                  message:
                    "Inline artifact paths support at most 1024 characters.",
                });
                return z.NEVER;
              }
            }
            return value;
          },
          z.record(
            artifactManifestPathSchema.max(
              ARTIFACT_STAMP_MAX_PATH_CHARS,
              "Inline artifact paths support at most 1024 characters.",
            ),
            artifactObjectRefSchema.omit({ status: true }),
          ),
        )
        .nonoptional(),
      capturedAt: z.number(),
    })
    .refine(
      (manifest) =>
        new TextEncoder().encode(JSON.stringify(manifest)).byteLength <=
        ARTIFACT_STAMP_MAX_MANIFEST_BYTES,
      "Inline artifact manifests support at most 512 KiB.",
    ),
);

/** The captured objects an inline artifact showed, independent of upload status. */
export const toolCallArtifactStampSchema = lazySchema(() =>
  z.object({
    artifactId: z.string().min(1),
    title: z.string(),
    manifest: toolCallArtifactManifestSchema,
    originChatId: z.string().min(1),
  }),
);
export type ToolCallArtifactStamp = z.infer<typeof toolCallArtifactStampSchema>;

/**
 * One origin an MCP App's CSP may name. Anything but an https or wss origin
 * (optionally `*.`-wildcarded, optionally with a port) is rejected, so no `;`,
 * quote, space or CSP keyword can reach the policy the client builds from it.
 */
export const MCP_UI_CSP_DOMAIN_PATTERN =
  /^(https|wss):\/\/(\*\.)?[a-z0-9.-]+(:\d{1,5})?$/;
const mcpUiCspDomainListSchema = lazySchema(() =>
  z.array(z.string().regex(MCP_UI_CSP_DOMAIN_PATTERN)).max(32),
);

/**
 * An MCP App's `_meta.ui.csp`, normalized by the host at capture: every list
 * present, every entry a checked origin. The client builds a deny-by-default
 * policy from it and admits only what is listed.
 */
export const mcpUiCspNormalizedSchema = lazySchema(() =>
  z.object({
    connectDomains: mcpUiCspDomainListSchema,
    resourceDomains: mcpUiCspDomainListSchema,
    frameDomains: mcpUiCspDomainListSchema,
    baseUriDomains: mcpUiCspDomainListSchema,
  }),
);
export type McpUiCspNormalized = z.infer<typeof mcpUiCspNormalizedSchema>;

/**
 * The device permissions an MCP App may ask for. The frame's `allow` attribute
 * is built from this enum and nothing else.
 */
export const mcpUiPermissionSchema = lazySchema(() =>
  z.enum(["camera", "microphone", "geolocation", "clipboard-write"]),
);
export type McpUiPermission = z.infer<typeof mcpUiPermissionSchema>;

/**
 * An MCP `CallToolResult`, kept as the server sent it: `content` blocks and
 * `structuredContent` are opaque JSON (predicate-checked, never rebuilt, so
 * nothing in them is dropped), and keys MCP adds later ride through.
 */
export const mcpCallToolResultSchema = lazySchema(() =>
  z.looseObject({
    content: z.array(jsonObjectSchema),
    structuredContent: jsonObjectSchema.optional(),
    isError: z.boolean().optional(),
  }),
);
export type McpCallToolResult = z.infer<typeof mcpCallToolResultSchema>;

/** Host-written MCP App snapshots keep their existing namespace. */
export const EPIC_FILE_MCP_APPS_PREFIX = "files/mcp-apps/";

/**
 * The MCP App a tool call rendered, stamped on its `tool_call` block
 * (`chat.subscribe@1.23`). The host captures the `ui://` resource into an epic
 * file (`files/mcp-apps/<sha>.html`) and records everything the app needs to
 * render without a live server: its input and result, its CSP and permissions.
 *
 * - `toolInput` and `toolResult` together stay under 256 KiB; a bigger call is
 *   left a plain row and never stamped. The host enforces that, not this
 *   schema.
 * - `source` pins the app to the harness session and server it came from. An
 *   app request is refused when the chat's current session no longer matches.
 *   `serverKey` is the sha256 of the normalized server command or URL, never
 *   its environment. `harnessId` is an open string: this block is published,
 *   and a harness a reader has not heard of must not fail the record.
 * - `modelContext` is the latest context the app gave the model (16 KiB of
 *   UTF-8 at most, host-enforced), or `null`. It lives on the block so a
 *   rollback removes it and a fork inherits it.
 */
export const toolCallMcpAppStampSchema = lazySchema(() =>
  z.object({
    server: z.string().min(1),
    tool: z.string().min(1),
    resourceUri: z.string().startsWith("ui://"),
    snapshot: z.object({
      path: z.string().min(1),
      sha256: stampSha256Schema,
    }),
    csp: mcpUiCspNormalizedSchema.nullable(),
    permissions: z.array(mcpUiPermissionSchema),
    prefersBorder: z.boolean(),
    toolInput: jsonObjectSchema,
    toolResult: mcpCallToolResultSchema,
    source: z.object({
      originChatId: z.string().min(1),
      harnessId: z.string().min(1),
      nativeSessionId: z.string().min(1),
      serverKey: stampSha256Schema,
    }),
    modelContext: z
      .object({
        text: z.string(),
        updatedAt: z.number(),
      })
      .nullable(),
  }),
);
export type ToolCallMcpAppStamp = z.infer<typeof toolCallMcpAppStampSchema>;

/**
 * Where a feedback draft stands. `pending` until the user decides; `sent`
 * and `skipped` are the user's decisions; `failed` is a send that did not
 * reach Traycer and can be tried again. `unknown` is never written: it is
 * what a state this reader has not heard of parses as, so a newer writer's
 * state cannot fail the block, and a reader treats it as settled.
 */
export const toolCallFeedbackDraftStateSchema = lazySchema(() =>
  z.enum(["pending", "sent", "skipped", "failed", "unknown"]).catch("unknown"),
);
export type ToolCallFeedbackDraftState = z.infer<
  typeof toolCallFeedbackDraftStateSchema
>;

/**
 * Feedback about Traycer an agent drafted with `traycer_draft_feedback`,
 * stamped on that call's `tool_call` block. Nothing is sent until the user
 * presses Send on the card (`chat.feedbackDraft.decide`); the stamp is the
 * draft's only record and the source of truth for its state.
 *
 * - `category` is an open string (the tool offers `tool_problem`,
 *   `missing_capability`, `unmet_user_expectation`, `suggestion`): this block
 *   is published, and a category a reader has not heard of must not fail the
 *   record. A reader renders an unknown one with a generic label.
 * - `toolName` is the `traycer_*` tool the feedback is about, or `null`.
 * - `suggestDiagnostics` is the agent's suggestion to attach diagnostics; the
 *   card pre-ticks the box from it, and the user decides.
 * - `decidedAt` is when the user pressed Send or Skip, `null` while pending.
 * - `failureReason` is a short reason a send failed, `null` otherwise.
 *
 * No account or user id is stored: who decided is not needed to render or
 * settle the draft, and the block is published with the chat.
 */
export const toolCallFeedbackDraftStampSchema = lazySchema(() =>
  z.object({
    category: z.string().min(1),
    toolName: z.string().min(1).nullable(),
    goal: z.string(),
    observed: z.string(),
    suggestion: z.string().nullable(),
    suggestDiagnostics: z.boolean(),
    state: toolCallFeedbackDraftStateSchema,
    decidedAt: z.number().nullable(),
    failureReason: z.string().nullable(),
  }),
);
export type ToolCallFeedbackDraftStamp = z.infer<
  typeof toolCallFeedbackDraftStampSchema
>;

export const toolCallBlockSchemaPreFeedbackOrigin = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("tool_call"),
    toolName: z.string(),
    // Precomputed display data for the call's input - the ≤80-char header line and
    // the optional expand body, each displayed field kept in full. The raw harness
    // input is NOT persisted: for Edit/Write/apply_patch it IS the full file body
    // (old_string/new_string), the dominant chat-doc bloat, and those tool calls
    // are GUI-suppressed in favour of the file_change card, so their content is
    // dropped outright. Tool OUTPUT and command stdout are likewise not persisted.
    // Computed once on the host (agent-runtime-accumulator) so the live broadcast
    // and the persisted row carry the same structured fields.
    // Nullable + defaulted so blocks persisted before this refactor parse cleanly.
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    // Task-todo tools (TaskCreate / TaskUpdate / …) carry their todo item(s) in
    // the call input; parsed here so the pinned-todo stack reads structured items.
    // Null for every non-task-todo tool. Defaulted for pre-refactor blocks.
    taskTodoItems: z.array(parsedTaskTodoSchema).nullable().default(null),
    error: z.string().nullable(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    // Where that send landed in the receiver's transcript - see
    // `agentMessageReceiptSchema`. Null for every other tool call and for blocks
    // persisted before this field. Deliberately NOT on the hand-frozen
    // `toolCallBlockSchemaPreImage` below, so released `chat.subscribe` lines
    // never observe it.
    agentMessageReceipt: agentMessageReceiptSchema.nullable().default(null),
    // Where a cross-host send stands (`chat.subscribe@1.29`) - see
    // `agentMessageDeliverySchema`. Null for every other tool call, for a
    // same-host send and for blocks persisted before this field. Not on the
    // hand-frozen `toolCallBlockSchemaPreDelivery` below, so `1.28` and older
    // never see it.
    agentMessageDelivery: agentMessageDeliverySchema.nullable().default(null),
    // The post a bot's send wrote - see `botSendReceiptSchema`. Null for every
    // other tool call and for blocks persisted before this field.
    botSendReceipt: botSendReceiptSchema.nullable().default(null),
    // The shell a `traycer_run_shell` call created - see
    // `toolCallManagedCommandSchema`. Null for every other tool call.
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .default(null),
    // Latest intermediate progress line for an in-flight call (replace-latest,
    // never an append-log). Shown by the GUI only while `status === "streaming"`.
    // Nullable + defaulted so blocks persisted before this field parse cleanly.
    progress: z.string().nullable().default(null),
    // Capped terminal output for a backgrounded command/monitor, populated from
    // the SDK's terminal task notification when available. Completion-only by
    // design: this is not a persisted streaming stdout log.
    backgroundOutput: backgroundTaskOutputSchema.nullable().default(null),
    // Wall-clock start of the call. Immutable across progress/completion - unlike
    // `timestamp`, which becomes the completion time once the block finalizes - so
    // background command/Monitor cards can preserve their final elapsed duration.
    // Nullable for blocks persisted before this field existed.
    startedAt: z.number().nullable().default(null),
    // Wall-clock end of the call once a real terminal event arrives. Kept
    // separate from `timestamp` so background command/Monitor duration is always
    // derived from explicit task timing, not from whichever lifecycle event last
    // touched the block. Nullable/defaulted for persisted blocks from older
    // protocol versions.
    endedAt: z.number().nullable().default(null),
    // Persistent marker: true once this tool_call is identified as a backgrounded
    // command/Monitor (stamped at started time from `run_in_background` / the
    // Monitor tool, and reinforced by the terminal task notification). Unlike the
    // transient host `backgroundItems` list (removed at completion) or
    // `backgroundOutput` (only set on some terminal paths), this survives EVERY
    // terminal path and reload - so the GUI keeps rendering it as a standalone
    // background card after it completes/stops/errors instead of collapsing into
    // the generic activity group. `null` means "not yet known" (the classifier
    // hasn't seen enough of the streamed input to tell) - distinct from a
    // confirmed `false`, so a brief mid-stream gap is never misrendered as a
    // definitive "not background." Defaulted to `false` (not `null`) for blocks
    // persisted before this field existed, since backgrounding didn't exist as a
    // concept then.
    backgroundTask: z.boolean().nullable().default(false),
    // Set alongside `status: "errored"` when the terminal outcome was an
    // explicit stop (deadline-killed Monitor, user-stopped command) rather than
    // a genuine failure. `status` itself is unchanged - this only adds the
    // finer distinction. Defaulted so pre-existing blocks parse cleanly.
    stopped: z.boolean().default(false),
    // Images this call produced (`chat.subscribe@1.6`). Defaulted so blocks
    // persisted before this field existed parse cleanly. See
    // `imageGenerationResultSchema`.
    imageResults: z.array(imageGenerationResultSchema).default([]),
    // The artifact this call captured (`chat.subscribe@1.31`).
    artifact: toolCallArtifactStampSchema.nullable().default(null),
    // The MCP App this call rendered (`chat.subscribe@1.23`).
    mcpApp: toolCallMcpAppStampSchema.nullable().default(null),
    // The feedback draft this call wrote - see
    // `toolCallFeedbackDraftStampSchema`. Null for every other tool call and
    // for blocks persisted before this field.
    feedbackDraft: toolCallFeedbackDraftStampSchema.nullable().default(null),
  }),
);
// Frozen through chat.subscribe@1.30: keep the artifact stamp off older lines.
export const toolCallBlockSchemaPreArtifact = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("tool_call"),
    toolName: z.string(),
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    taskTodoItems: z.array(parsedTaskTodoSchema).nullable().default(null),
    error: z.string().nullable(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .default(null),
    progress: z.string().nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().default(null),
    startedAt: z.number().nullable().default(null),
    endedAt: z.number().nullable().default(null),
    backgroundTask: z.boolean().nullable().default(false),
    stopped: z.boolean().default(false),
    imageResults: z.array(imageGenerationResultSchema).default([]),
    agentMessageDelivery: agentMessageDeliverySchema.nullable().default(null),
    mcpApp: toolCallMcpAppStampSchema.nullable().default(null),
  }),
);
/** Owner-verified destination captured before a bot accepts a feedback draft. */
export const toolCallFeedbackDraftOriginSchema = lazySchema(() => {
  const fields = {
    botId: z.string().min(1).max(255),
    hostEpoch: z.number().int().nonnegative(),
    conversationId: z.string().min(1).max(255),
    initiatingMessageId: z.string().min(1).max(255),
    initiatingRequestId: z.string().min(1).max(255),
  };
  return z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("channel"), ...fields }),
    z.strictObject({
      kind: z.literal("thread"),
      ...fields,
      channelId: z.string().min(1).max(255),
    }),
  ]);
});
export type ToolCallFeedbackDraftOrigin = z.infer<
  typeof toolCallFeedbackDraftOriginSchema
>;

/** Tool calls before the sandbox setup proposal stamp. */
export const toolCallBlockSchemaPreSandboxSetupProposal = lazySchema(() =>
  toolCallBlockSchemaPreFeedbackOrigin.extend({
    feedbackDraftOrigin: toolCallFeedbackDraftOriginSchema.optional(),
  }),
);

export const toolCallSandboxSetupProposalStampSchema = lazySchema(() =>
  z.strictObject({
    versionId: z.uuid(),
    environmentId: z.string().min(1),
    repositories: z
      .array(sandboxSetupRepositorySchema)
      .min(1)
      .refine(
        (repositories) =>
          new Set(
            repositories.map(({ owner, repo }) =>
              JSON.stringify([owner.toLowerCase(), repo.toLowerCase()]),
            ),
          ).size === repositories.length,
        "Setup proposal repositories must be unique",
      ),
  }),
);
export type ToolCallSandboxSetupProposalStamp = z.infer<
  typeof toolCallSandboxSetupProposalStampSchema
>;

export const toolCallSandboxCreatedSchema = lazySchema(() =>
  z.object({
    sandboxId: z.string(),
    hostId: z.string(),
    name: z.string(),
    os: sandboxOsSchema,
    cpus: z.number().positive(),
    memoryMb: z.number().int().positive(),
  }),
);
export type ToolCallSandboxCreated = z.infer<
  typeof toolCallSandboxCreatedSchema
>;

/** The tool block `chat.subscribe@1.48` and `@1.49` ship: no sandbox created stamp, no quoted person message. */
export const toolCallBlockSchemaPreSandbox = lazySchema(() =>
  toolCallBlockSchemaPreSandboxSetupProposal.extend({
    sandboxSetupProposal: toolCallSandboxSetupProposalStampSchema.optional(),
  }),
);
/**
 * The tool block `chat.subscribe@1.50` ships: the sandbox created stamp, the
 * shell stamp before it named a host, and no quoted person message.
 */
export const toolCallBlockSchemaPreRemoteShell = lazySchema(() =>
  toolCallBlockSchemaPreSandbox.extend({
    sandbox: toolCallSandboxCreatedSchema.nullable().default(null),
  }),
);
/**
 * The tool block `chat.subscribe@1.51` ships: the shell stamp that names its
 * host, last status and deleted mark, and no quoted person message.
 */
export const toolCallBlockSchemaPreQuotedPerson = lazySchema(() =>
  toolCallBlockSchemaPreRemoteShell.extend({
    managedCommand: toolCallManagedCommandSchema.nullable().default(null),
  }),
);

/**
 * The person's message a send to them answers, stamped by the host from that
 * message's own row when it accepts the send: never from what the sender
 * wrote.
 */
export const toolCallQuotedPersonMessageSchema = lazySchema(() =>
  z.object({
    messageId: z.string().min(1).max(255),
    /** Its first line, or its attachments' names; `""` when it has neither. */
    text: z.string(),
    /** Who wrote it, as the row's sender names them. */
    senderUserId: z.string().min(1).max(255),
  }),
);
export type ToolCallQuotedPersonMessage = z.infer<
  typeof toolCallQuotedPersonMessageSchema
>;

/** The state of one person-facing send to an outside conversation. */
export const externalReplyStampSchema = lazySchema(() =>
  z.object({
    sendId: z.string().min(1).max(255),
    status: z.enum(["queued", "posted", "refused", "unknown"]),
  }),
);
export type ExternalReplyStamp = z.infer<typeof externalReplyStampSchema>;

/**
 * The tool block `chat.subscribe@1.52` ships: the quoted person message, and
 * no reaction stamp.
 */
export const toolCallBlockSchemaPrePersonReaction = lazySchema(() =>
  toolCallBlockSchemaPreQuotedPerson.extend({
    /**
     * The person's message this send to them answers
     * (`chat.subscribe@1.52`). Absent for every other call.
     */
    quotedPersonMessage: toolCallQuotedPersonMessageSchema.optional(),
  }),
);

/**
 * One field's value in a request for input: the options picked by id, and the
 * typed text (a `text` field's answer, or a custom answer to a choice field
 * that allows one). Shared by the agent's recommendation and the person's
 * answer.
 */
export const chatRequestFieldValueSchema = lazySchema(() =>
  z.object({
    optionIds: z.array(z.string()),
    text: z.string().nullable(),
  }),
);
export type ChatRequestFieldValue = z.infer<typeof chatRequestFieldValueSchema>;

/**
 * How a request an agent raised ended. Input: `answered`, `skipped`,
 * `answeredInChat`; permission: `allowedOnce`, `allowedInChat`,
 * `allowedAlways`, `denied`, `autoAllowed`; secret: `provided`, `declined`;
 * any kind: `withdrawn`. `unknown` is never written: it is what an outcome
 * this reader has not heard of parses as, so a newer writer's outcome cannot
 * fail the published block.
 */
export const chatRequestOutcomeSchema = lazySchema(() =>
  z
    .enum([
      "answered",
      "skipped",
      "answeredInChat",
      "allowedOnce",
      "allowedInChat",
      "allowedAlways",
      "denied",
      "autoAllowed",
      "provided",
      "declined",
      "withdrawn",
      "unknown",
    ])
    .catch("unknown"),
);
export type ChatRequestOutcome = z.infer<typeof chatRequestOutcomeSchema>;

/**
 * A request's settlement. Written once, the first settlement wins, and never
 * changed after. `by` names a role; `byName` and `byUserId` say which person,
 * where the host knows. `answers` is empty except for an input request; `note`
 * is the person's note on a denied permission, `null` otherwise.
 */
export const chatRequestSettlementSchema = lazySchema(() =>
  z.object({
    outcome: chatRequestOutcomeSchema,
    at: z.number(),
    by: z.enum(["owner", "member", "agent", "host"]),
    answers: z.array(
      z.object({
        fieldId: z.string(),
        value: chatRequestFieldValueSchema,
      }),
    ),
    note: z.string().nullable(),
    /** The name of who answered, as the card shows it. Never an account id. */
    byName: outsideTextSchema.optional().catch(undefined),
    /** Their account id, which tells a reader's own answer from another's. */
    byUserId: outsideIdSchema.optional().catch(undefined),
  }),
);
export type ChatRequestSettlement = z.infer<typeof chatRequestSettlementSchema>;

/**
 * One field of a request for input. `details` is markdown shown under the
 * label. `options` is empty for a `text` field; an option's `description` is
 * one short line under its label and its `preview` markdown the person can
 * open inline. `pick` is the value the agent recommends, marked on the card;
 * the agent does not act on it before the person answers. `null` means it
 * recommends nothing.
 */
const chatRequestInputFieldSchema = lazySchema(() =>
  z.object({
    fieldId: z.string(),
    label: z.string(),
    details: z.string().nullable().default(null),
    type: z.enum(["choice", "multiChoice", "text"]),
    options: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        description: z.string().nullable().default(null),
        preview: z.string().nullable().default(null),
      }),
    ),
    allowsCustomAnswer: z.boolean(),
    pick: chatRequestFieldValueSchema.nullable(),
  }),
);

/** The question an input request asks: its title and fields. */
export const chatRequestInputSchema = lazySchema(() =>
  z.object({
    title: z.string().nullable(),
    fields: z.array(chatRequestInputFieldSchema),
  }),
);
export type ChatRequestInput = z.infer<typeof chatRequestInputSchema>;

/**
 * What a secret request asks for: the environment variable's name and the
 * agent's reason. Never the value: the person's value goes to the host once,
 * in the action that saves it, and no record carries it.
 */
export const chatRequestSecretSchema = lazySchema(() =>
  z.object({
    name: z.string(),
    reason: z.string(),
  }),
);
export type ChatRequestSecret = z.infer<typeof chatRequestSecretSchema>;

/**
 * The request a block raised (`chat.subscribe@1.54`), on the `tool_call`,
 * `approval` or `file_change` block that asked. `input` is the question of an
 * input request and `secret` what a secret request asks for, each written once
 * when the request opens and never changed; both null for a permission
 * request, whose block already shows what was asked. `settlement` is null
 * while the request is open and is written once when it settles, so a
 * transcript draws the settled card from the block alone; the open request
 * lives only on the chat stream.
 */
export const chatRequestStampSchema = lazySchema(() =>
  z.object({
    requestId: z.string().min(1),
    input: chatRequestInputSchema.nullable(),
    secret: chatRequestSecretSchema.nullable().default(null),
    settlement: chatRequestSettlementSchema.nullable(),
    /** A permission request's own card, kept for when the request is gone. */
    change: chatRequestChangeSchema.optional().catch(undefined),
    listening: chatRequestListeningSchema.optional().catch(undefined),
    /** The outside message the asking block answers. */
    answersEvent: answersEventSchema.optional().catch(undefined),
  }),
);
export type ChatRequestStamp = z.infer<typeof chatRequestStampSchema>;

/**
 * The bot's reaction to one of the person's messages, stamped by the host on
 * the `traycer_react` call it accepted (`person-reaction.ts`): never from a
 * call it refused.
 */
export const toolCallPersonReactionSchema = lazySchema(() =>
  z.object({
    /** The person's message reacted to: a user row of the same chat. */
    messageId: z.string().min(1).max(255),
    /**
     * The reaction, or `null`: the chat cleared its reaction on that message.
     * Any short string, so a later emoji needs no reader floor; the host
     * writes only the fixed set (`PERSON_REACTION_EMOJI`), and a reader draws
     * nothing for an emoji it does not know.
     */
    emoji: personReactionEmojiWireSchema.nullable(),
  }),
);
export type ToolCallPersonReaction = z.infer<
  typeof toolCallPersonReactionSchema
>;

/**
 * The tool block `chat.subscribe@1.53` ships: the bot's reaction stamp, and no
 * request stamp.
 */
export const toolCallBlockSchemaPreRequest = lazySchema(() =>
  toolCallBlockSchemaPrePersonReaction.extend({
    /**
     * The bot's reaction this call made (`chat.subscribe@1.53`). Absent for
     * every other call, and on a reaction the host refused.
     */
    personReaction: toolCallPersonReactionSchema.optional(),
  }),
);

export const toolCallBlockSchemaPreExternalReply = lazySchema(() =>
  toolCallBlockSchemaPreRequest.extend({
    /** See `chatRequestStampSchema`. Null for every call that asked nothing. */
    request: chatRequestStampSchema.nullable().default(null),
  }),
);

export const toolCallBlockSchemaPreConnectorProposal = lazySchema(() =>
  toolCallBlockSchemaPreExternalReply.extend({
    externalReply: externalReplyStampSchema.optional(),
  }),
);

/**
 * The tool block `chat.subscribe@1.58` ships: the connector proposal stamp,
 * and no next steps.
 */
export const toolCallBlockSchemaPreNextSteps = lazySchema(() =>
  toolCallBlockSchemaPreConnectorProposal.extend({
    connectorProposal: connectorProposalStampSchema.optional(),
  }),
);

/**
 * The next steps a send to the person offers: each a message the person can
 * send back with one click. Written by the host from an accepted
 * `traycer_reply`, never empty when present; a reader draws them in order.
 * Unbounded on the wire, so a later writer's limits need no reader floor.
 */
export const toolCallNextStepsSchema = lazySchema(() => z.array(z.string()));
export type ToolCallNextSteps = z.infer<typeof toolCallNextStepsSchema>;

/**
 * The tool block `chat.subscribe@1.59` and `@1.60` ship: the next steps, and
 * no skill change.
 */
export const toolCallBlockSchemaPreSkillChange = lazySchema(() =>
  toolCallBlockSchemaPreNextSteps.extend({
    /**
     * The next steps this send to the person offers (`chat.subscribe@1.59`).
     * Absent for every other call.
     */
    nextSteps: toolCallNextStepsSchema.optional(),
  }),
);

/**
 * A change an agent's skill tool made to a skill, stamped on the card the
 * host writes into the calling chat at the block id that call minted (the
 * place the store keeps on the version). A restore is an `update`.
 *
 * - `environmentId`: the environment whose store holds the skill.
 * - `version`: the version the change made, which is also what an admin
 *   decides on while `waiting`.
 * - `name`: the skill's name as the change left it, for a reader that cannot
 *   read the store.
 * - `waiting`: the store raised the change as a request for an admin
 *   (a frozen skill), rather than making it live.
 */
export const toolCallSkillChangeSchema = lazySchema(() =>
  z.object({
    operation: artifactOperationActionSchema,
    environmentId: z.string().min(1),
    skillId: z.string().min(1),
    version: z.string().min(1),
    name: z.string().min(1),
    waiting: z.boolean(),
  }),
);
export type ToolCallSkillChange = z.infer<typeof toolCallSkillChangeSchema>;

export const toolCallBlockSchemaPreTriggerProposal = lazySchema(() =>
  toolCallBlockSchemaPreSkillChange.extend({
    /**
     * The skill change this host-written card shows (`chat.subscribe@1.61`).
     * Absent for every other call.
     */
    skillChange: toolCallSkillChangeSchema.optional(),
  }),
);

export const toolCallBlockSchemaPreDeferredTriggerProposal = lazySchema(() =>
  toolCallBlockSchemaPreTriggerProposal.extend({
    triggerProposal: triggerProposalStampSchema.optional(),
  }),
);

/** The tool block `chat.subscribe@1.68` through `@1.70` ship: no webhook card, and nothing of a conversation outside Traycer beyond the reply stamp. */
export const toolCallBlockSchemaPreOutsideConversations = lazySchema(() =>
  toolCallBlockSchemaPreDeferredTriggerProposal
    .extend({
      deferredTriggerProposal: deferredTriggerProposalStampSchema.optional(),
    })
    .refine(
      (value) =>
        value.deferredTriggerProposal === undefined ||
        (value.status === "completed" &&
          value.error === null &&
          canCarryDeferredTrigger(value)),
      "Expected a standalone deferred trigger proposal",
    ),
);

export const toolCallBlockSchemaV174 = lazySchema(() =>
  toolCallBlockSchemaPreDeferredTriggerProposal
    .extend({
      deferredTriggerProposal: deferredTriggerProposalStampSchema.optional(),
      /** The message this call posted into a service (`chat.subscribe@1.74`). */
      connectorPost: connectorPostStampSchema.optional().catch(undefined),
      /** The quiet line this call leaves (`chat.subscribe@1.74`). */
      connectorLine: connectorLineSchema.optional().catch(undefined),
      /**
       * The outside message this call answers (`chat.subscribe@1.74`). Absent
       * when the turn held several and the call named none.
       */
      answersEvent: answersEventSchema.optional().catch(undefined),
      /** The webhook this host-written card is about (`chat.subscribe@1.74`). */
      webhook: webhookStampSchema.optional(),
    })
    .refine(
      (value) =>
        value.deferredTriggerProposal === undefined ||
        (value.status === "completed" &&
          value.error === null &&
          canCarryDeferredTrigger(value)),
      "Expected a standalone deferred trigger proposal",
    ),
);
export const toolCallBlockSchema = lazySchema(() =>
  toolCallBlockSchemaV174.safeExtend({
    reading: z.enum(["must_read", "skippable"]).optional().catch(undefined),
  }),
);

export type ToolCallBlock = z.infer<typeof toolCallBlockSchema>;

// Wire-freeze copy of `toolCallBlockSchema` as `chat.subscribe@1.37` through
// `@1.41` ship it: the live block without the `feedbackDraft` stamp `1.42`
// added. Hand-frozen, NOT `.omit()`-derived; keys keep the live order.
export const toolCallBlockSchemaPreFeedbackDraft = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("tool_call"),
    toolName: z.string(),
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    taskTodoItems: z.array(parsedTaskTodoSchema).nullable().default(null),
    error: z.string().nullable(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().default(null),
    agentMessageDelivery: agentMessageDeliverySchema.nullable().default(null),
    botSendReceipt: botSendReceiptSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .default(null),
    progress: z.string().nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().default(null),
    startedAt: z.number().nullable().default(null),
    endedAt: z.number().nullable().default(null),
    backgroundTask: z.boolean().nullable().default(false),
    stopped: z.boolean().default(false),
    imageResults: z.array(imageGenerationResultSchema).default([]),
    artifact: toolCallArtifactStampSchema.nullable().default(null),
    mcpApp: toolCallMcpAppStampSchema.nullable().default(null),
  }),
);

// Wire-freeze copy of `toolCallBlockSchema` as the stream lines bound to
// `openContentBlockSchemaPreNotApplied` (from `chat.subscribe@1.31`) ship it:
// the live block without the `botSendReceipt` stamp. Hand-frozen, NOT
// `.omit()`-derived; keys keep the live order.
export const toolCallBlockSchemaPreBotSendReceipt = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("tool_call"),
    toolName: z.string(),
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    taskTodoItems: z.array(parsedTaskTodoSchema).nullable().default(null),
    error: z.string().nullable(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().default(null),
    agentMessageDelivery: agentMessageDeliverySchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .default(null),
    progress: z.string().nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().default(null),
    startedAt: z.number().nullable().default(null),
    endedAt: z.number().nullable().default(null),
    backgroundTask: z.boolean().nullable().default(false),
    stopped: z.boolean().default(false),
    imageResults: z.array(imageGenerationResultSchema).default([]),
    artifact: toolCallArtifactStampSchema.nullable().default(null),
    mcpApp: toolCallMcpAppStampSchema.nullable().default(null),
  }),
);

// Wire-freeze copy of `toolCallBlockSchema` as `chat.subscribe@1.23` through
// `@1.28` ship it: the live block without the `agentMessageDelivery` stamp
// `1.29` added. Bound by the content-block unions those lines decode.
// Hand-frozen, NOT `.omit()`-derived, so a later key cannot reach them.
export const toolCallBlockSchemaPreDelivery = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("tool_call"),
    toolName: z.string(),
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    taskTodoItems: z.array(parsedTaskTodoSchema).nullable().default(null),
    error: z.string().nullable(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .default(null),
    progress: z.string().nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().default(null),
    startedAt: z.number().nullable().default(null),
    endedAt: z.number().nullable().default(null),
    backgroundTask: z.boolean().nullable().default(false),
    stopped: z.boolean().default(false),
    imageResults: z.array(imageGenerationResultSchema).default([]),
    mcpApp: toolCallMcpAppStampSchema.nullable().default(null),
  }),
);

// Wire-freeze copy of `toolCallBlockSchema` as every `chat.subscribe` line up to
// `@1.21` ships it: the live block without the `mcpApp` stamp `1.23`
// added. Bound by every historical content-block union that used to reference
// the live block, so those lines keep their vocabulary and omit this
// key. Hand-frozen, NOT `.omit()`-derived, so a later key cannot reach them.
export const toolCallBlockSchemaPreMcpApp = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("tool_call"),
    toolName: z.string(),
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    taskTodoItems: z.array(parsedTaskTodoSchema).nullable().default(null),
    error: z.string().nullable(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .default(null),
    progress: z.string().nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().default(null),
    startedAt: z.number().nullable().default(null),
    endedAt: z.number().nullable().default(null),
    backgroundTask: z.boolean().nullable().default(false),
    stopped: z.boolean().default(false),
    imageResults: z.array(imageGenerationResultSchema).default([]),
  }),
);

// Wire-freeze copy of `toolCallBlockSchema` as `chat.subscribe@1.6` shipped it
// in `host-v1.2.0`: image results present, `agentMessageReceipt` absent. Bound
// to `@1.6` via `contentBlockSchemaPreSettlement`, so that released line never
// observes a receipt. Hand-frozen, NOT derived from the live shape via
// `.omit()`, for the same reason as `toolCallBlockSchemaPreImage` below.
export const toolCallBlockSchemaPreReceipt = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("tool_call"),
    toolName: z.string(),
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    taskTodoItems: z.array(parsedTaskTodoSchema).nullable().default(null),
    error: z.string().nullable(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .default(null),
    progress: z.string().nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().default(null),
    startedAt: z.number().nullable().default(null),
    endedAt: z.number().nullable().default(null),
    backgroundTask: z.boolean().nullable().default(false),
    stopped: z.boolean().default(false),
    imageResults: z.array(imageGenerationResultSchema).default([]),
  }),
);

// Wire-freeze copy of `toolCallBlockSchema` from before `imageResults`
// existed (`chat.subscribe@1.0-1.5`). Bound (via the frozen content-block
// union below) to every released `chat.subscribe` minor so those lines can
// never observe image data - see `contentBlockSchemaPreReasonix`. Hand-frozen,
// NOT derived from the live shape via `.omit()`, so a future field added to
// the live block cannot silently leak onto a released wire line.
export const toolCallBlockSchemaPreImage = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("tool_call"),
    toolName: z.string(),
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    taskTodoItems: z.array(parsedTaskTodoSchema).nullable().default(null),
    error: z.string().nullable(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    progress: z.string().nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().default(null),
    startedAt: z.number().nullable().default(null),
    endedAt: z.number().nullable().default(null),
    backgroundTask: z.boolean().nullable().default(false),
    stopped: z.boolean().default(false),
  }),
);

// `diffSource: "snapshot"` ⇒ `reason: "snapshot"` and contents non-null
// (or single-null for create/delete). Any other reason ⇒ `"none"` and
// null contents - `reason` carries the actionable explanation.
export const diffSourceSchema = lazySchema(() => z.enum(["snapshot", "none"]));
export type DiffSource = z.infer<typeof diffSourceSchema>;

export const fileEditReasonSchema = lazySchema(() =>
  z.enum([
    "snapshot",
    "binary",
    "too_large",
    "blob_missing",
    "capture_failed",
    "not_intercepted",
    // The user denied the edit at the approval prompt - the file was never
    // changed. Distinct from "capture_failed" (an actual error) so the renderer
    // can show a "Denied" status instead of a failure.
    "denied",
  ]),
);
export type FileEditReason = z.infer<typeof fileEditReasonSchema>;

/** The file change block `chat.subscribe@1.52` ships: no request stamp. */
export const fileChangeBlockSchemaPreRequest = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("file_change"),
    filePath: z.string(),
    operation: z.string(),
    diffSource: diffSourceSchema,
    // Content-addressed snapshot refs into the on-disk SnapshotStore
    // (`~/.traycer/snapshots/<userId>/blobs/<sha>`). The before/after file
    // contents are NOT inlined here (they were the dominant chat-doc bloat);
    // the GUI lazy-fetches them by hash on expand via `snapshots.readSnapshotDiff`.
    // Null on the side that doesn't exist (create ⇒ no before, delete ⇒ no after)
    // or when `diffSource === "none"` (see `reason`). Defaulted so file_change
    // blocks persisted before these fields existed parse cleanly (they degrade to
    // "no diff" rather than throwing) - matching the convention of every other
    // additive field in this file.
    beforeHash: z.string().nullable().default(null),
    afterHash: z.string().nullable().default(null),
    // +N/−M line counts computed at capture time (same `structuredPatch`
    // algorithm the GUI renders with) so the collapsed header shows the counts
    // without fetching any content. Both 0 when there is no renderable diff.
    // Defaulted so pre-existing blocks parse cleanly.
    additions: z.number().default(0),
    deletions: z.number().default(0),
    reason: fileEditReasonSchema,
  }),
);

export const fileChangeBlockSchema = lazySchema(() =>
  fileChangeBlockSchemaPreRequest.extend({
    /**
     * The permission request this file edit became
     * (`chatRequestStampSchema`). Null for an edit that asked nothing.
     */
    request: chatRequestStampSchema.nullable().default(null),
  }),
);
export type FileChangeBlock = z.infer<typeof fileChangeBlockSchema>;

export const commandBlockSchema = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("command"),
    command: z.string(),
    cwd: z.string().nullable(),
    exitCode: z.number().nullable(),
    // Command stdout/stderr are intentionally NOT persisted: they can be huge
    // (e.g. grep over a large tree) and there is no durable store to lazy-fetch
    // them from. The card shows command + cwd + exit code + status, which is the
    // load-bearing signal.
    // Persistent marker with the same three-state meaning as
    // `toolCallBlockSchema.backgroundTask`: true once this command has been
    // promoted to a backgrounded one (Codex yields a long-running exec to the
    // background and keeps it alive past the turn that started it). The marker
    // survives EVERY terminal path and reload, so the GUI keeps rendering it as a
    // standalone background card once it settles instead of collapsing back into
    // the generic activity group. `null` means "not yet known" - the promotion is
    // only decided at the parent turn's end, so a command that is still running
    // has no confirmed answer yet. Defaulted to `false` (not `null`) for blocks
    // persisted before this field existed, since backgrounding didn't exist as a
    // concept then.
    backgroundTask: z.boolean().nullable().default(false),
    // Set when the terminal outcome was an explicit stop - the host asked the
    // provider to terminate a backgrounded command, or a teardown killed it -
    // rather than the command failing on its own. The provider reports its own
    // kill with a synthetic exit code, and rendering that as a failure would
    // blame the command for something we did. Mirrors
    // `toolCallBlockSchema.stopped`. Defaulted so pre-existing blocks parse.
    stopped: z.boolean().default(false),
  }),
);
export type CommandBlock = z.infer<typeof commandBlockSchema>;

// One milestone in a workflow run's activity timeline: a phase transition
// (`"Find"`, `"Verify"`, ...) or a fleet-agent label sighting (`"find:host-core"`),
// parsed from the workflow task's rotating `task_progress` line. Order in
// `WorkflowMeta.activity` is chronological; consecutive duplicate labels are
// not re-appended (see the accumulator).
export const workflowActivityEntrySchema = lazySchema(() =>
  z.object({
    kind: z.enum(["phase", "label"]),
    text: z.string(),
  }),
);
export type WorkflowActivityEntry = z.infer<typeof workflowActivityEntrySchema>;

// Rich workflow data riding a `subagent` block (see `subAgentBlockSchema.
// workflowMeta` below) - deliberately NOT a new persisted block `type`, so any
// released host/GUI can still read a chat containing a workflow run (the base
// `subagent` fields are the faithful degradation; this is the enrichment an
// old reader silently strips).
export const workflowMetaSchema = lazySchema(() =>
  z.object({
    name: z.string(),
    // The workflow script's `meta.description`, extracted best-effort at spawn
    // time. `null` on extraction failure - never the raw script source.
    intent: z.string().nullable(),
    activity: z.array(workflowActivityEntrySchema),
    agentsStarted: z.number().int().nullable(),
    agentsFinished: z.number().int().nullable(),
    totalTokens: z.number().int().nullable(),
  }),
);
export type WorkflowMeta = z.infer<typeof workflowMetaSchema>;

export const subAgentBlockSchema = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    status: actionBlockStatus,
    type: z.literal("subagent"),
    name: z.string().nullable(),
    // Agent role/type (e.g. "explorer"); null for harnesses without a role.
    // Defaulted so blocks persisted before this field parse cleanly.
    agentType: z.string().nullable().default(null),
    task: z.string().nullable(),
    progressUpdates: z.array(z.string()),
    result: z.string().nullable(),
    // Immutable wall-clock start (the first `subagent.*` event). Unlike
    // `timestamp` - which advances with each progress update and on completion -
    // this stays the spawn time, so the card can render a stable elapsed
    // heartbeat / total duration. Nullable for blocks persisted before this field.
    startedAt: z.number().nullable().default(null),
    // The spawning tool_call block id, when the harness surfaces the spawn as a
    // standalone tool call (Claude's `Task`/`Agent` tool). The GUI suppresses that
    // duplicate tool row in favor of this card - the same policy that hides a
    // file-edit tool call behind its `file_change`. Null for harnesses that model
    // the spawn as the sub-agent itself (Codex `collabAgentToolCall`, OpenCode
    // `task` part) and therefore emit no separate tool call. Defaulted so blocks
    // persisted before this field parse cleanly.
    spawnToolCallId: z.string().nullable().default(null),
    // Set alongside `status: "errored"` when the subagent's terminal outcome
    // was an explicit stop rather than a genuine failure - mirrors
    // `toolCallBlockSchema.stopped`. Defaulted so pre-existing blocks parse
    // cleanly.
    stopped: z.boolean().default(false),
    // Present iff this card is a workflow run's dual-written card (see
    // `workflow.*` runtime events) - the rich data an old reader can't render.
    // `null` ⇒ an ordinary subagent block. Additive + defaulted so blocks
    // persisted before workflow support existed - and a workflow block read by
    // an old host/GUI that strips this key - both parse cleanly.
    workflowMeta: workflowMetaSchema.nullable().default(null),
  }),
);
export type SubAgentBlock = z.infer<typeof subAgentBlockSchema>;

export const approvalDecisionSchema = lazySchema(() =>
  z.object({
    approved: z.boolean(),
    reason: z.string().nullable(),
  }),
);
export type ApprovalDecision = z.infer<typeof approvalDecisionSchema>;

/** The approval block `chat.subscribe@1.52` ships: no request stamp. */
export const approvalBlockSchemaPreRequest = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("approval"),
    toolName: z.string().nullable(),
    description: z.string().nullable(),
    // Precomputed display data for the pending tool's input (same shape as a
    // tool_call block); the raw input is not persisted. See toolCallBlockSchema.
    inputSummary: z.string().nullable().default(null),
    inputDetail: toolInputDetailSchema.nullable().default(null),
    decision: approvalDecisionSchema.nullable(),
  }),
);

/** The approval block `chat.subscribe@1.54` through `@1.70` ship: no `connectorLine`. */
export const approvalBlockSchemaPreOutsideConversations = lazySchema(() =>
  approvalBlockSchemaPreRequest.extend({
    /**
     * The permission request this prompt became (`chatRequestStampSchema`).
     * Null for a prompt that was decided while it waited.
     */
    request: chatRequestStampSchema.nullable().default(null),
  }),
);

export const approvalBlockSchema = lazySchema(() =>
  approvalBlockSchemaPreOutsideConversations.extend({
    /** How the change this prompt asked about ended (`chat.subscribe@1.74`). */
    connectorLine: connectorLineSchema.optional().catch(undefined),
  }),
);
export type ApprovalBlock = z.infer<typeof approvalBlockSchema>;

export const todoItemSchema = lazySchema(() =>
  z.object({
    id: z.string().nullable(),
    text: z.string(),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"]),
    priority: z.string().nullable(),
    activeForm: z.string().nullable(),
  }),
);
export type TodoItem = z.infer<typeof todoItemSchema>;

export const todoBlockSchema = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("todo"),
    items: z.array(todoItemSchema),
  }),
);
export type TodoBlock = z.infer<typeof todoBlockSchema>;

export const planStatusSchema = lazySchema(() =>
  z.enum([
    "drafting",
    "ready",
    "awaiting_approval",
    "approved",
    "rejected",
    "superseded",
  ]),
);
export type PlanStatus = z.infer<typeof planStatusSchema>;

export const planSourceSchema = lazySchema(() =>
  z.object({
    harnessId: harnessIdSchema,
    sessionId: z.string().nullable().default(null),
    turnId: z.string().nullable().default(null),
    kind: z.string(),
  }),
);
export type PlanSource = z.infer<typeof planSourceSchema>;

export const planStepSchema = lazySchema(() =>
  z.object({
    id: z.string().nullable().default(null),
    text: z.string(),
    status: z.enum(["pending", "in_progress", "completed", "cancelled"]),
    activeForm: z.string().nullable().default(null),
  }),
);
export type PlanStep = z.infer<typeof planStepSchema>;

export const planActionSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    decision: z.enum(["approve", "reject", "dismiss"]),
    variant: z.enum(["primary", "secondary", "danger"]),
  }),
);
export type PlanAction = z.infer<typeof planActionSchema>;

export const planContentRefSchema = lazySchema(() =>
  z.object({
    kind: z.literal("plan_content"),
    hash: z.string(),
  }),
);
export type PlanContentRef = z.infer<typeof planContentRefSchema>;

export const planBlockSchema = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("plan"),
    planStatus: planStatusSchema,
    planId: z.string(),
    harnessId: harnessIdSchema,
    source: planSourceSchema,
    title: z.string().nullable().default(null),
    summary: z.string().nullable().default(null),
    markdownPreview: z.string().default(""),
    fullContentRef: planContentRefSchema.nullable().default(null),
    steps: z.array(planStepSchema).default([]),
    actions: z.array(planActionSchema).default([]),
    approvalId: z.string().nullable().default(null),
    supersededByPlanId: z.string().nullable().default(null),
    metadata: z.record(z.string(), z.unknown()).nullable().default(null),
  }),
);
export type PlanBlock = z.infer<typeof planBlockSchema>;

/**
 * The stopped-reason taxonomy a typed failure payload names.
 *
 * Re-declared here rather than imported: this is the persistence layer and the
 * canonical list lives in the host layer
 * (`HOST_NOTIFICATION_STOPPED_REASONS`, `host/notifications/payloads.ts`), and
 * the dependency runs host -> persistence. Same reason `taskTodoItemStatusSchema`
 * above re-declares `RuntimeTodoStatus`. The two lists are held together at
 * COMPILE time, not by review: `runtimeFailureReason()`
 * (`host/agent/gui/agent-runtime.ts`) proves host ⊆ persisted and
 * `fallbackReasonLabel()` (`host/notifications/presentation.ts`) proves
 * persisted ⊆ host, so adding a reason on either side without the other is a
 * type error.
 *
 * Growing this list is an enum VALUE addition on a persisted+streamed schema -
 * the one growth a frozen `z.object` copy does not absorb (see
 * `providerNoticeKindSchemaPreHarnessMessage` above). A new reason therefore
 * needs the same treatment: a hand-frozen pre-image for every released line and
 * an emission gate, not just an entry here.
 */
export const AGENT_FAILURE_REASONS = [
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
  // EXEMPT from the rule stated directly above, and only because it ships in
  // the SAME release as `failure` itself. The rule binds a member added to a
  // list a released peer parses; no released peer parses this one yet. `failure`
  // joined the error block at `chat.subscribe@1.10`, every released 1.0-1.9 line
  // binds `errorBlockSchemaPreFallback` / `errorEventSchemaPreFallback`, and
  // those are hand-written `z.object`s that omit `failure` outright rather than
  // aliases over the live schema - so there is no shipped reader to hand a
  // reason it has never heard of. Do NOT copy this exemption for the next
  // member: once 1.10 is released, that one needs the frozen pre-image and the
  // emission gate the rule asks for.
  "session_budget",
] as const;
export const agentFailureReasonSchema = lazySchema(() =>
  z.enum(AGENT_FAILURE_REASONS),
);
export type AgentFailureReason = z.infer<typeof agentFailureReasonSchema>;

/**
 * Structured description of WHY a turn died, stamped once by the host at emit
 * time and carried unchanged from the runtime `error` event through the
 * persisted error block and the synthesized `turn.interrupted`.
 *
 * Everything a consumer would otherwise have to re-derive from `message` /
 * `code` prose lives here instead. The rules that make it trustworthy:
 *
 *   - `reason` is derived ONCE, at the emitter, via
 *     `deriveHostNotificationStoppedReason`. Nothing downstream re-derives it.
 *   - `resetsAt` is present ONLY together with `resetsAtSource`, and only for a
 *     boundary the PROVIDER reported or an authoritative PROBE read. A gauge
 *     estimate (a synthesized `now + window duration`) never reaches the wire -
 *     it exists only to age out a host-side hard-limit mark. A consumer may
 *     therefore render `resetsAt` as a time without qualifying it. The
 *     refinement below is what makes that safe to rely on rather than a habit
 *     the emitters happen to keep.
 *   - `scope` names the limiting window that SET `resetsAt` (e.g.
 *     `"five_hour"`, a model-scoped bucket's display name, a codex limit id) -
 *     free text, because the window vocabulary is per provider and is not a
 *     wire contract.
 *   - `providerDetail` is bounded, charset-safe host-built text
 *     (`describeErrorBody` discipline), never a raw provider body.
 */
export const agentFailureSchema = lazySchema(() =>
  z
    .object({
      reason: agentFailureReasonSchema,
      resetsAt: z.number().optional(),
      resetsAtSource: z.enum(["provider", "probe"]).optional(),
      scope: z.string().optional(),
      providerDetail: z.string().optional(),
    })
    .superRefine((failure, ctx) => {
      // The pair is what makes the `resetsAt` bullet above true for a CONSUMER,
      // and a consumer is already spending it: the error card reads
      // `attempt.failure.resetsAt` straight into a clock time
      // (`fallback-manual-rungs.tsx`) and never looks at `resetsAtSource`. That
      // is correct only while the source is what certifies the boundary - a
      // `resetsAt` arriving alone renders as a verified time with nothing behind
      // it, which is exactly the gauge estimate this payload exists to keep off
      // the wire.
      //
      // Refused in both directions, not only the dangerous one: a
      // `resetsAtSource` with no boundary names who verified a time that is not
      // there, which no reader can act on either.
      //
      // Deliberately NOT extended to `scope`. It is documented as free text
      // labelling the window, not as part of the boundary's proof, and the
      // vocabulary is per provider - binding it here would hold emitters to a
      // rule this contract has never stated.
      //
      // Narrowing a PERSISTED schema is normally breaking (see
      // `src/persistence/COMPATIBILITY.md`); it is free here because nothing has
      // shipped. `failure` joined the error block for `chat.subscribe@1.10`, and
      // every released `1.0`-`1.9` line binds `errorBlockSchemaPreFallback` /
      // `errorEventSchemaPreFallback` instead, so no shipped peer reaches this
      // schema and no released host has ever written the key to disk. The frozen
      // JSON-Schema surfaces do not move either - a Zod refinement has no
      // JSON-Schema form, which is why `providerNoticeMetadataSchema`'s own
      // `superRefine` leaves no trace in `epic-schema-surface.ts`. After a
      // release pins the record, the same edit needs a new major.
      if (
        (failure.resetsAt === undefined) ===
        (failure.resetsAtSource === undefined)
      ) {
        return;
      }
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "resetsAt and resetsAtSource must be present together",
        path: [failure.resetsAt === undefined ? "resetsAt" : "resetsAtSource"],
      });
    }),
);
export type AgentFailure = z.infer<typeof agentFailureSchema>;

export const errorBlockSchema = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("error"),
    message: z.string(),
    recoverable: z.boolean(),
    code: z.string().nullable(),
    // Additive typed description of the failure - see `agentFailureSchema`.
    // Nullable + defaulted (not `.optional()`) for the same reason
    // `providerNotice` above is: blocks persisted before this field must parse
    // cleanly, and every consumer then reads one shape without null-checking the
    // key's presence as well as its value.
    //
    // Tolerance on the PERSISTED side is not permission on the WIRE side: every
    // `chat.subscribe` minor below `1.10` ships this block inside a snapshot, and
    // a key the released baseline never carried is a breaking addition on a
    // host→client slot regardless of how forgiving the decoder is. The frozen
    // copy below is what those lines bind.
    failure: agentFailureSchema.nullable().default(null),
  }),
);
export type ErrorBlock = z.infer<typeof errorBlockSchema>;

/**
 * Wire-freeze copy of the `error` block from before `failure` existed.
 *
 * Bound by every frozen `contentBlockSchema*` union below, which is where the
 * released `chat.subscribe` lines reach this block through their snapshot's
 * chat tree. Those unions already list their members explicitly - the gap this
 * closes is that naming the LIVE `errorBlockSchema` there froze the union
 * without freezing the member, so the block grew underneath four shipped lines
 * at once.
 *
 * Written out rather than derived, for the reason every pre-image here is: a
 * copy that tracks the live schema is not a freeze.
 */
export const errorBlockSchemaPreFallback = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("error"),
    message: z.string(),
    recoverable: z.boolean(),
    code: z.string().nullable(),
  }),
);

/** The compaction block shipped through chat.subscribe 1.35 and chat-sync 1.10. */
export const compactionBlockSchemaPreNotApplied = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("compaction"),
    trigger: z.enum(["auto", "manual"]).nullable(),
    preTokens: z.number().nullable(),
    postTokens: z.number().nullable(),
    durationMs: z.number().nullable(),
    summary: z.string().nullable(),
    error: z.string().nullable(),
  }),
);

export const compactionBlockSchema = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("compaction"),
    trigger: z.enum(["auto", "manual"]).nullable(),
    preTokens: z.number().nullable(),
    postTokens: z.number().nullable(),
    durationMs: z.number().nullable(),
    summary: z.string().nullable(),
    error: z.string().nullable(),
    notApplied: z.boolean().default(false),
  }),
);
export type CompactionBlock = z.infer<typeof compactionBlockSchema>;

export const autonomousResumeOutputFileSchema = lazySchema(() =>
  z.object({
    workspacePath: z.string(),
    filePath: z.string(),
  }),
);
export type AutonomousResumeOutputFile = z.infer<
  typeof autonomousResumeOutputFileSchema
>;

// One image a bot conversation delivery carried into the session. It
// names its bytes by `attachmentHash`, the key `tool_call` image results and
// resolved `imageResolutions` use, so a reader that collects attachment
// references by that key counts these too.
export const autonomousResumeConversationImageSchema = lazySchema(() =>
  z.object({
    attachmentHash: imageSha256HexSchema,
    mediaType: supportedImageMediaTypeSchema,
    fileName: z.string(),
  }),
);
export type AutonomousResumeConversationImage = z.infer<
  typeof autonomousResumeConversationImageSchema
>;

// The member's message a bot conversation delivery carried (Tracy Bots
// T159): the row as its conversation stores it (`conversationId` is the
// channel for a post and a thread's own record for a message in the thread),
// the request it opened, and who wrote it when - so a reader whose
// conversation row is gone still says who wrote and when.
// `senderUserId` is `null` for a row whose sender is no member.
// `images` are the images the delivery carried, in the order the message
// holds them: what the session was given, so it can name one exactly to pass
// on. Defaulted, so a trigger written before the key reads as carrying none.
// Added in place on the unreleased `chat.subscribe@1.44`; `1.43` binds
// `autonomousResumeConversationMessageSchemaPreImages` below.
export const autonomousResumeConversationMessageSchema = lazySchema(() =>
  z.object({
    conversationId: z.string(),
    messageId: z.string(),
    requestId: z.string(),
    senderUserId: z.string().nullable(),
    postedAt: z.number(),
    images: z.array(autonomousResumeConversationImageSchema).default([]),
  }),
);
export type AutonomousResumeConversationMessage = z.infer<
  typeof autonomousResumeConversationMessageSchema
>;

// Wire-freeze copy of the member's message as `chat.subscribe@1.43` ships it:
// no `images`. Hand-frozen field-for-field, NOT `.omit()` off the live shape.
const autonomousResumeConversationMessageSchemaPreImages = lazySchema(() =>
  z.object({
    conversationId: z.string(),
    messageId: z.string(),
    requestId: z.string(),
    senderUserId: z.string().nullable(),
    postedAt: z.number(),
  }),
);

// One background task whose terminal settle contributed to waking the agent
// into an autonomous (no-user-message) turn. `kind` mirrors the live
// BackgroundItem vocabulary, while `status` is the terminal outcome; `title` is
// the same human label; `summary` is the task notification's summary / a short
// result line. `blockId` is the
// originating card's block id (the spawning tool_call / subagent block) so the
// resume marker can scroll back to it; defaulted for back-compat with any
// trigger persisted before this field existed (renders as non-clickable).
// `outputFile` points at an SDK task output file using the existing
// workspace.readFile address shape; the GUI lazy-fetches it only on expand.
//
// `kind: "wakeup"` (a fired ScheduleWakeup) is never PERSISTED in this array -
// see `autonomousResumeWakeTriggerSchema` and the block-level codec below. The
// enum keeps the value only to accept chats already written with it inline
// (pre-fix internal builds); the next full-block rewrite re-encodes them.
export const autonomousResumeTriggerSchema = lazySchema(() =>
  z.object({
    kind: z.enum(["command", "monitor", "subagent", "wakeup"]),
    title: z.string(),
    status: z.enum(["completed", "failed", "stopped"]),
    summary: z.string(),
    blockId: z.string().default(""),
    outputFile: autonomousResumeOutputFileSchema.nullable().default(null),
    // Structured identity of an auto-backgrounded MCP tool call (CLI 2.1.212+).
    // Deliberately NOT a new `kind` enum value: `kind` stays `"command"` for
    // these triggers because an unknown enum value fails the WHOLE chat's
    // `safeParse` on an older host, while an unknown defaulted key is silently
    // stripped (the same constraint that forced `wakeTriggers` out of `triggers`
    // above). Renderers prefer this identity when present and fall back to the
    // command presentation when absent/stripped.
    mcp: z
      .object({ serverName: z.string(), toolName: z.string() })
      .nullable()
      .default(null),
    // The producer was STILL RUNNING when this digest was rendered - a monitor
    // that keeps watching, or a backgrounded shell streaming mid-run output. It
    // is a separate defaulted key rather than a `status` value for the same
    // reason `mcp` and `wakeTriggers` are: `status` is a persisted enum, and an
    // unknown enum value fails the WHOLE chat's `safeParse` on an older host,
    // whereas an unknown defaulted key is silently stripped. `status` therefore
    // still carries the command's terminal outcome; renderers that understand
    // `live` must prefer it, because a running command has no terminal outcome
    // and `status` is reporting the least-wrong of three wrong answers.
    live: z.boolean().default(false),
    // Structured identity of the shell whose delivery woke this turn. Exactly the
    // `mcp` pattern above and for the same reason: `kind` is a PERSISTED enum,
    // and an unknown value in it fails the WHOLE chat's `safeParse` on an older
    // host, whereas an unknown defaulted key is silently stripped. So `kind`
    // stays `"monitor"` for every shell, and the id the divider needs to open the
    // output window on click rides here.
    //
    // `monitoring` is defaulted rather than required because this key is READ BACK
    // from chats written before it existed (and from ones written while it was
    // still `kind`, whose value strips on parse): a trigger that cannot say
    // whether its shell was watching renders as a plain shell rather than failing
    // the whole chat.
    //
    // `hostId` is the host the shell RUNS on, for a shell created on another
    // host than the chat's: its log is there, so the door opens the output
    // window on that host. `null` - and absence, the same way - means the
    // chat's own host, which is what every shell before cross-host creation
    // was. Added on `chat.subscribe@1.11`; every line through `1.10` binds
    // `autonomousResumeTriggerSchemaPreShellHost` below.
    managedCommand: z
      .object({
        commandId: z.string(),
        monitoring: z.boolean().default(false),
        hostId: z.string().nullable().default(null),
      })
      .nullable()
      .default(null),
    // The member's message a bot conversation delivery carried into the
    // session (Tracy Bots T159), so a reader of the session can show the
    // message that prompted the turn. A defaulted key, for the reason `mcp`
    // and `managedCommand` are. `null` for every other trigger, for a
    // delivery that carried no member's message (a thread's resume
    // orientation), and for every trigger written before the key. Added in
    // place on the unreleased `chat.subscribe@1.43`; every line through
    // `1.42` binds `autonomousResumeTriggerSchemaPreConversationMessage`
    // below, and an older peer drops the key on decode.
    conversationMessage: autonomousResumeConversationMessageSchema
      .nullable()
      .default(null),
    // The Codex goal whose continuation Codex started this turn for: the
    // objective as Codex held it when the turn began. A key that may be
    // absent, for the reason `mcp` and `managedCommand` are: `kind` stays
    // `"monitor"` with `live` set. Absent on every other trigger and on every
    // trigger written before the key; optional rather than defaulted, so a
    // stored record decodes exactly as before and no row digest moves. Added
    // on `chat.subscribe@1.67`; every line through `1.66` binds
    // `autonomousResumeTriggerSchemaPreCodexGoal` below.
    codexGoal: z.object({ objective: z.string() }).optional(),
  }),
);
export type AutonomousResumeTrigger = z.infer<
  typeof autonomousResumeTriggerSchema
>;

// Wire-freeze copy of the trigger as `chat.subscribe@1.44` through `@1.66`
// ship it: no `codexGoal`. Hand-frozen field-for-field, NOT `.omit()` off the
// live shape.
const autonomousResumeTriggerSchemaPreCodexGoal = lazySchema(() =>
  z.object({
    kind: z.enum(["command", "monitor", "subagent", "wakeup"]),
    title: z.string(),
    status: z.enum(["completed", "failed", "stopped"]),
    summary: z.string(),
    blockId: z.string().default(""),
    outputFile: autonomousResumeOutputFileSchema.nullable().default(null),
    mcp: z
      .object({ serverName: z.string(), toolName: z.string() })
      .nullable()
      .default(null),
    live: z.boolean().default(false),
    managedCommand: z
      .object({
        commandId: z.string(),
        monitoring: z.boolean().default(false),
        hostId: z.string().nullable().default(null),
      })
      .nullable()
      .default(null),
    conversationMessage: autonomousResumeConversationMessageSchema
      .nullable()
      .default(null),
  }),
);

// Wire-freeze copy of the trigger as `chat.subscribe@1.43` ships it: the
// member's message without the `images` that `1.44` added. Hand-frozen
// field-for-field, NOT `.omit()` off the live shape.
const autonomousResumeTriggerSchemaPreConversationImages = lazySchema(() =>
  z.object({
    kind: z.enum(["command", "monitor", "subagent", "wakeup"]),
    title: z.string(),
    status: z.enum(["completed", "failed", "stopped"]),
    summary: z.string(),
    blockId: z.string().default(""),
    outputFile: autonomousResumeOutputFileSchema.nullable().default(null),
    mcp: z
      .object({ serverName: z.string(), toolName: z.string() })
      .nullable()
      .default(null),
    live: z.boolean().default(false),
    managedCommand: z
      .object({
        commandId: z.string(),
        monitoring: z.boolean().default(false),
        hostId: z.string().nullable().default(null),
      })
      .nullable()
      .default(null),
    conversationMessage: autonomousResumeConversationMessageSchemaPreImages
      .nullable()
      .default(null),
  }),
);

// Wire-freeze copy of the trigger as `chat.subscribe@1.11` through `@1.42`
// ship it: the live trigger without the `conversationMessage` that `1.43`
// added. Hand-frozen field-for-field, NOT `.omit()` off the live shape.
export const autonomousResumeTriggerSchemaPreConversationMessage = lazySchema(
  () =>
    z.object({
      kind: z.enum(["command", "monitor", "subagent", "wakeup"]),
      title: z.string(),
      status: z.enum(["completed", "failed", "stopped"]),
      summary: z.string(),
      blockId: z.string().default(""),
      outputFile: autonomousResumeOutputFileSchema.nullable().default(null),
      mcp: z
        .object({ serverName: z.string(), toolName: z.string() })
        .nullable()
        .default(null),
      live: z.boolean().default(false),
      managedCommand: z
        .object({
          commandId: z.string(),
          monitoring: z.boolean().default(false),
          hostId: z.string().nullable().default(null),
        })
        .nullable()
        .default(null),
    }),
);
export type AutonomousResumeTriggerPreConversationMessage = z.infer<
  typeof autonomousResumeTriggerSchemaPreConversationMessage
>;

// Wire-freeze copy of the trigger as every `chat.subscribe` line through
// `1.10` ships it: the same fields, with `managedCommand` lacking the shell's
// `hostId` that `1.11` added. Bound - through the frozen block codecs below
// and the frozen content-block unions - to every one of those lines, so the
// key cannot reach a peer whose decoder has never declared it. Hand-frozen
// field-for-field, NOT `.omit()` off the live shape, for the reason every
// freeze in this file is: a copy that tracks the live schema is not a freeze.
export const autonomousResumeTriggerSchemaPreShellHost = lazySchema(() =>
  z.object({
    kind: z.enum(["command", "monitor", "subagent", "wakeup"]),
    title: z.string(),
    status: z.enum(["completed", "failed", "stopped"]),
    summary: z.string(),
    blockId: z.string().default(""),
    outputFile: autonomousResumeOutputFileSchema.nullable().default(null),
    mcp: z
      .object({ serverName: z.string(), toolName: z.string() })
      .nullable()
      .default(null),
    live: z.boolean().default(false),
    managedCommand: z
      .object({
        commandId: z.string(),
        monitoring: z.boolean().default(false),
      })
      .nullable()
      .default(null),
  }),
);
export type AutonomousResumeTriggerPreShellHost = z.infer<
  typeof autonomousResumeTriggerSchemaPreShellHost
>;

// A fired ScheduleWakeup that woke the agent, stored SEPARATELY from
// `triggers` so a v1.1.3-or-earlier host - whose `triggers[].kind` enum
// predates `"wakeup"` - can still parse the chat: an unknown defaulted key is
// silently stripped by a strict `z.object`, whereas a new enum value would
// fail the WHOLE chat's `chatSchema.safeParse` (see `readChatSnapshot` in
// `chat-session-manager.ts`). Same fields as a trigger minus `kind` - the
// field itself is the kind. Always empty for every OTHER block/trigger kind.
export const autonomousResumeWakeTriggerSchema = lazySchema(() =>
  z.object({
    title: z.string(),
    status: z.enum(["completed", "failed", "stopped"]),
    summary: z.string(),
    blockId: z.string().default(""),
    outputFile: autonomousResumeOutputFileSchema.nullable().default(null),
  }),
);
export type AutonomousResumeWakeTrigger = z.infer<
  typeof autonomousResumeWakeTriggerSchema
>;

// Compaction-style divider at the HEAD of an autonomous turn, explaining why
// the turn resumed (which backgrounded command/Monitor/subagent/wakeup
// completed). The turn carries no user message, so without this the resume
// looks abrupt. Usually one trigger; can be several if multiple settled while
// idle before the model woke. This block is surfaced through
// `chat.subscribe@1.1+`; 1.2 adds the wakeup trigger kind, which the host
// projects out for older subscribers.
//
// PERSISTED shape carries wakeup triggers in the additive `wakeTriggers` key
// instead of inline in `triggers` - the only kind of change a v1.1.x host's
// strict `chatSchema.safeParse` can survive. The DOMAIN/wire shape (this
// block's inferred type, used by every consumer other than the storage
// read/write funnels) is unchanged: `triggers` alone, wakeup entries last.
// `decodeAutonomousResumeBlock`/`encodeAutonomousResumeBlock` are exported as
// plain functions (not just wrapped in the codec below) so the storage layer's
// hot read/write funnels - `denormalizeMessages` / `toStoredBlock` in
// `chat-message-collections.ts` - can normalize without a full schema parse.
/**
 * Where the host inserted this notification in the transcript, not whether
 * the harness acknowledged/consumed a steer. `null` is historical/unknown;
 * readers may infer placement from the original turn's preceding blocks.
 */
export const autonomousResumeDeliveryPlacementSchema = lazySchema(() =>
  z.enum(["turn_start", "in_turn"]).nullable().default(null),
);
export type AutonomousResumeDeliveryPlacement = z.infer<
  typeof autonomousResumeDeliveryPlacementSchema
>;

// Checkpoint for chat.subscribe 1.8 (also reused by older wire lines).
// V18 names in this file refer to that RPC version, not the independent
// chat-sync storage version. The current schema extends this checkpoint.
//
// `triggers` binds the pre-shell-host trigger freeze: every line through
// `1.10` reaches this block's triggers either here or through the placed
// `PreShellHost` codec below, and `1.11` is where a trigger first names the
// host its shell runs on.
const domainAutonomousResumeBlockSchemaV18 = lazySchema(() =>
  z.object({
    blockId: z.string(),
    status: z.enum(["streaming", "completed", "errored"]),
    timestamp: z.number(),
    parentBlockId: z.string().nullish(),
    type: z.literal("autonomous_resume"),
    triggers: z.array(autonomousResumeTriggerSchemaPreShellHost),
  }),
);
const persistedAutonomousResumeBlockSchemaV18 = lazySchema(() =>
  domainAutonomousResumeBlockSchemaV18.extend({
    wakeTriggers: z.array(autonomousResumeWakeTriggerSchema).default([]),
  }),
);
type AutonomousResumeBlockV18 = z.infer<
  typeof domainAutonomousResumeBlockSchemaV18
>;
type PersistedAutonomousResumeBlockV18 = z.infer<
  typeof persistedAutonomousResumeBlockSchemaV18
>;
type RawStoredAutonomousResumeBlockV18 = Omit<
  PersistedAutonomousResumeBlockV18,
  "wakeTriggers"
> & {
  wakeTriggers: AutonomousResumeWakeTrigger[] | undefined;
};

// Checkpoint for chat.subscribe 1.9 and 1.10: the 1.8 fields plus delivery
// placement, still on the pre-shell-host trigger. Reinsert the trigger fields
// after placement to retain the existing JSON Schema property/required order
// as well as its meaning.
const persistedAutonomousResumeBlockSchemaPreShellHost = lazySchema(() =>
  persistedAutonomousResumeBlockSchemaV18
    .omit({ triggers: true, wakeTriggers: true })
    .extend({
      deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
      triggers: persistedAutonomousResumeBlockSchemaV18.shape.triggers,
      wakeTriggers: persistedAutonomousResumeBlockSchemaV18.shape.wakeTriggers,
    }),
);
const domainAutonomousResumeBlockSchemaPreShellHost = lazySchema(() =>
  domainAutonomousResumeBlockSchemaV18.omit({ triggers: true }).extend({
    deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
    triggers: domainAutonomousResumeBlockSchemaV18.shape.triggers,
  }),
);
type AutonomousResumeBlockPreShellHost = z.infer<
  typeof domainAutonomousResumeBlockSchemaPreShellHost
>;
type PersistedAutonomousResumeBlockPreShellHost = z.infer<
  typeof persistedAutonomousResumeBlockSchemaPreShellHost
>;
type RawStoredAutonomousResumeBlockPreShellHost = Omit<
  PersistedAutonomousResumeBlockPreShellHost,
  "wakeTriggers" | "deliveryPlacement"
> & {
  wakeTriggers: AutonomousResumeWakeTrigger[] | undefined;
  deliveryPlacement?: AutonomousResumeDeliveryPlacement;
};

// Checkpoint for chat.subscribe 1.11 through 1.42: the 1.9/1.10 checkpoint
// with the trigger that names the shell's host and no member's message. Same
// key order as the checkpoint for the same reason.
const persistedAutonomousResumeBlockSchemaPreConversationMessage = lazySchema(
  () =>
    persistedAutonomousResumeBlockSchemaV18
      .omit({ triggers: true, wakeTriggers: true })
      .extend({
        deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
        triggers: z.array(autonomousResumeTriggerSchemaPreConversationMessage),
        wakeTriggers:
          persistedAutonomousResumeBlockSchemaV18.shape.wakeTriggers,
      }),
);
const domainAutonomousResumeBlockSchemaPreConversationMessage = lazySchema(() =>
  domainAutonomousResumeBlockSchemaV18.omit({ triggers: true }).extend({
    deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
    triggers: z.array(autonomousResumeTriggerSchemaPreConversationMessage),
  }),
);
type AutonomousResumeBlockPreConversationMessage = z.infer<
  typeof domainAutonomousResumeBlockSchemaPreConversationMessage
>;
type PersistedAutonomousResumeBlockPreConversationMessage = z.infer<
  typeof persistedAutonomousResumeBlockSchemaPreConversationMessage
>;
type RawStoredAutonomousResumeBlockPreConversationMessage = Omit<
  PersistedAutonomousResumeBlockPreConversationMessage,
  "wakeTriggers" | "deliveryPlacement"
> & {
  wakeTriggers: AutonomousResumeWakeTrigger[] | undefined;
  deliveryPlacement?: AutonomousResumeDeliveryPlacement;
};

// Checkpoint for chat.subscribe 1.43: the member's message on a trigger, no
// images on it. Same key order as the checkpoint for the same reason.
const persistedAutonomousResumeBlockSchemaPreConversationImages = lazySchema(
  () =>
    persistedAutonomousResumeBlockSchemaV18
      .omit({ triggers: true, wakeTriggers: true })
      .extend({
        deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
        triggers: z.array(autonomousResumeTriggerSchemaPreConversationImages),
        wakeTriggers:
          persistedAutonomousResumeBlockSchemaV18.shape.wakeTriggers,
      }),
);
const domainAutonomousResumeBlockSchemaPreConversationImages = lazySchema(() =>
  domainAutonomousResumeBlockSchemaV18.omit({ triggers: true }).extend({
    deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
    triggers: z.array(autonomousResumeTriggerSchemaPreConversationImages),
  }),
);
type AutonomousResumeBlockPreConversationImages = z.infer<
  typeof domainAutonomousResumeBlockSchemaPreConversationImages
>;
type PersistedAutonomousResumeBlockPreConversationImages = z.infer<
  typeof persistedAutonomousResumeBlockSchemaPreConversationImages
>;
type RawStoredAutonomousResumeBlockPreConversationImages = Omit<
  PersistedAutonomousResumeBlockPreConversationImages,
  "wakeTriggers" | "deliveryPlacement"
> & {
  wakeTriggers: AutonomousResumeWakeTrigger[] | undefined;
  deliveryPlacement?: AutonomousResumeDeliveryPlacement;
};

// Checkpoint for chat.subscribe 1.44 through 1.66: the member's message and
// its images on a trigger, no Codex goal. Same key order as the checkpoint.
const persistedAutonomousResumeBlockSchemaPreCodexGoal = lazySchema(() =>
  persistedAutonomousResumeBlockSchemaV18
    .omit({ triggers: true, wakeTriggers: true })
    .extend({
      deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
      triggers: z.array(autonomousResumeTriggerSchemaPreCodexGoal),
      wakeTriggers: persistedAutonomousResumeBlockSchemaV18.shape.wakeTriggers,
    }),
);
const domainAutonomousResumeBlockSchemaPreCodexGoal = lazySchema(() =>
  domainAutonomousResumeBlockSchemaV18.omit({ triggers: true }).extend({
    deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
    triggers: z.array(autonomousResumeTriggerSchemaPreCodexGoal),
  }),
);
type AutonomousResumeBlockPreCodexGoal = z.infer<
  typeof domainAutonomousResumeBlockSchemaPreCodexGoal
>;
type PersistedAutonomousResumeBlockPreCodexGoal = z.infer<
  typeof persistedAutonomousResumeBlockSchemaPreCodexGoal
>;
type RawStoredAutonomousResumeBlockPreCodexGoal = Omit<
  PersistedAutonomousResumeBlockPreCodexGoal,
  "wakeTriggers" | "deliveryPlacement"
> & {
  wakeTriggers: AutonomousResumeWakeTrigger[] | undefined;
  deliveryPlacement?: AutonomousResumeDeliveryPlacement;
};

// The live shape: the 1.11-1.42 checkpoint with `triggers` swapped for the
// live trigger, which can carry the member's message a delivery carried and
// the images it brought. Same key order as the checkpoint for the same reason.
const persistedAutonomousResumeBlockSchema = lazySchema(() =>
  persistedAutonomousResumeBlockSchemaV18
    .omit({ triggers: true, wakeTriggers: true })
    .extend({
      deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
      triggers: z.array(autonomousResumeTriggerSchema),
      wakeTriggers: persistedAutonomousResumeBlockSchemaV18.shape.wakeTriggers,
    }),
);
export type PersistedAutonomousResumeBlock = z.infer<
  typeof persistedAutonomousResumeBlockSchema
>;

const domainAutonomousResumeBlockSchema = lazySchema(() =>
  domainAutonomousResumeBlockSchemaV18.omit({ triggers: true }).extend({
    deliveryPlacement: autonomousResumeDeliveryPlacementSchema,
    triggers: z.array(autonomousResumeTriggerSchema),
  }),
);
export type AutonomousResumeBlock = z.infer<
  typeof domainAutonomousResumeBlockSchema
>;

// The raw stored shape of an `autonomous_resume` block as read straight off a
// Yjs doc, BEFORE any schema parse: every block written before the
// `wakeTriggers` key existed (v1.1.3 and every earlier build) simply lacks it,
// and the storage hot path (`decodeStoredBlock` in
// `chat-message-collections.ts`) deliberately skips the schema parse that
// would default it. Any function consuming stored blocks must be total over
// this shape - `.default([])` only exists after a parse.
export type RawStoredAutonomousResumeBlock = Omit<
  PersistedAutonomousResumeBlock,
  "wakeTriggers" | "deliveryPlacement"
> & {
  wakeTriggers: AutonomousResumeWakeTrigger[] | undefined;
  deliveryPlacement?: AutonomousResumeDeliveryPlacement;
};

// A fired wake as a trigger row: terminal by construction (it happened, then
// it was over - nothing about a schedule keeps producing), never an MCP call,
// never a managed command and never a member's message. `managedCommand` and
// `conversationMessage` are null, so the row belongs to the live trigger and
// to every freeze - the fields they differ on - which is what lets the merge
// and split below serve every codec here without a per-shape copy.
type WakeupTrigger = AutonomousResumeTrigger &
  AutonomousResumeTriggerPreShellHost;
function wakeupTrigger(wake: AutonomousResumeWakeTrigger): WakeupTrigger {
  return {
    ...wake,
    kind: "wakeup",
    mcp: null,
    managedCommand: null,
    live: false,
    conversationMessage: null,
  };
}

// Merges `wakeTriggers` into `triggers` (wakeup entries last, matching
// construction order in `buildAutonomousResumeBlock`) and accepts legacy
// stored `kind: "wakeup"` entries already inline in `triggers` unchanged.
function withWakeTriggers<Trigger extends AutonomousResumeTriggerPreShellHost>(
  triggers: readonly Trigger[],
  wakeTriggers: readonly AutonomousResumeWakeTrigger[],
): (Trigger | WakeupTrigger)[] {
  return [...triggers, ...wakeTriggers.map(wakeupTrigger)];
}

// Splits wakeup triggers out of `triggers` into `wakeTriggers`. Must run
// before every raw storage write (see `toStoredBlock` in
// `chat-message-collections.ts`) - writing a domain-shaped block verbatim
// re-introduces `kind: "wakeup"` into persisted `triggers` and breaks v1.1.x
// hosts again.
function isWakeupTrigger<Trigger extends AutonomousResumeTriggerPreShellHost>(
  trigger: Trigger,
): trigger is Trigger & { kind: "wakeup" } {
  return trigger.kind === "wakeup";
}

function splitWakeTriggers<Trigger extends AutonomousResumeTriggerPreShellHost>(
  triggers: readonly Trigger[],
): { triggers: Trigger[]; wakeTriggers: AutonomousResumeWakeTrigger[] } {
  return {
    triggers: triggers.filter((trigger) => !isWakeupTrigger(trigger)),
    wakeTriggers: triggers
      .filter(isWakeupTrigger)
      .map(
        ({
          title,
          status,
          summary,
          blockId,
          outputFile,
        }): AutonomousResumeWakeTrigger => ({
          title,
          status,
          summary,
          blockId,
          outputFile,
        }),
      ),
  };
}

// Total over every shape ever persisted: a pre-`wakeTriggers` block (absent
// key) and an already-domain-shaped block are both returned unchanged - the
// function itself tolerates the missing key rather than relying on a schema
// parse the raw storage path never runs.
export function decodeAutonomousResumeBlock(
  stored: RawStoredAutonomousResumeBlock,
): AutonomousResumeBlock {
  const { deliveryPlacement, wakeTriggers, ...rest } = stored;
  return {
    ...rest,
    triggers:
      wakeTriggers === undefined || wakeTriggers.length === 0
        ? rest.triggers
        : withWakeTriggers(rest.triggers, wakeTriggers),
    deliveryPlacement: deliveryPlacement ?? null,
  };
}

// Shared historical conversion: newer codecs may add normalization around
// this function, but must not change how the 1.8 wire is interpreted.
function decodeAutonomousResumeBlockV18(
  stored: RawStoredAutonomousResumeBlockV18,
): AutonomousResumeBlockV18 {
  const { wakeTriggers, ...rest } = stored;
  if (wakeTriggers === undefined || wakeTriggers.length === 0) return rest;
  return { ...rest, triggers: withWakeTriggers(rest.triggers, wakeTriggers) };
}

function decodeAutonomousResumeBlockPreShellHost(
  stored: RawStoredAutonomousResumeBlockPreShellHost,
): AutonomousResumeBlockPreShellHost {
  const { deliveryPlacement, wakeTriggers, ...rest } = stored;
  return {
    ...rest,
    triggers:
      wakeTriggers === undefined || wakeTriggers.length === 0
        ? rest.triggers
        : withWakeTriggers(rest.triggers, wakeTriggers),
    deliveryPlacement: deliveryPlacement ?? null,
  };
}

function decodeAutonomousResumeBlockPreConversationMessage(
  stored: RawStoredAutonomousResumeBlockPreConversationMessage,
): AutonomousResumeBlockPreConversationMessage {
  const { deliveryPlacement, wakeTriggers, ...rest } = stored;
  return {
    ...rest,
    triggers:
      wakeTriggers === undefined || wakeTriggers.length === 0
        ? rest.triggers
        : withWakeTriggers(rest.triggers, wakeTriggers),
    deliveryPlacement: deliveryPlacement ?? null,
  };
}

function decodeAutonomousResumeBlockPreConversationImages(
  stored: RawStoredAutonomousResumeBlockPreConversationImages,
): AutonomousResumeBlockPreConversationImages {
  const { deliveryPlacement, wakeTriggers, ...rest } = stored;
  return {
    ...rest,
    triggers:
      wakeTriggers === undefined || wakeTriggers.length === 0
        ? rest.triggers
        : withWakeTriggers(rest.triggers, wakeTriggers),
    deliveryPlacement: deliveryPlacement ?? null,
  };
}

export function encodeAutonomousResumeBlock(
  domain: AutonomousResumeBlock,
): PersistedAutonomousResumeBlock {
  return { ...domain, ...splitWakeTriggers(domain.triggers) };
}

function decodeAutonomousResumeBlockPreCodexGoal(
  stored: RawStoredAutonomousResumeBlockPreCodexGoal,
): AutonomousResumeBlockPreCodexGoal {
  const { deliveryPlacement, wakeTriggers, ...rest } = stored;
  return {
    ...rest,
    triggers:
      wakeTriggers === undefined || wakeTriggers.length === 0
        ? rest.triggers
        : withWakeTriggers(rest.triggers, wakeTriggers),
    deliveryPlacement: deliveryPlacement ?? null,
  };
}

function encodeAutonomousResumeBlockPreCodexGoal(
  domain: AutonomousResumeBlockPreCodexGoal,
): PersistedAutonomousResumeBlockPreCodexGoal {
  return { ...domain, ...splitWakeTriggers(domain.triggers) };
}

function encodeAutonomousResumeBlockPreConversationImages(
  domain: AutonomousResumeBlockPreConversationImages,
): PersistedAutonomousResumeBlockPreConversationImages {
  return { ...domain, ...splitWakeTriggers(domain.triggers) };
}

function encodeAutonomousResumeBlockPreConversationMessage(
  domain: AutonomousResumeBlockPreConversationMessage,
): PersistedAutonomousResumeBlockPreConversationMessage {
  return { ...domain, ...splitWakeTriggers(domain.triggers) };
}

function encodeAutonomousResumeBlockV18(
  domain: AutonomousResumeBlockV18,
): PersistedAutonomousResumeBlockV18 {
  return { ...domain, ...splitWakeTriggers(domain.triggers) };
}

function encodeAutonomousResumeBlockPreShellHost(
  domain: AutonomousResumeBlockPreShellHost,
): PersistedAutonomousResumeBlockPreShellHost {
  return { ...domain, ...splitWakeTriggers(domain.triggers) };
}

export const autonomousResumeBlockSchema = lazySchema(() =>
  z.codec(
    persistedAutonomousResumeBlockSchema,
    domainAutonomousResumeBlockSchema,
    {
      decode: decodeAutonomousResumeBlock,
      // `z.codec`'s `encode` callback receives the domain schema's INPUT shape
      // (nested trigger defaults not yet applied) and must return the persisted
      // schema's OUTPUT shape. Re-parsing through `domainAutonomousResumeBlockSchema`
      // applies those defaults so `encodeAutonomousResumeBlock` itself can stay
      // typed against the concrete, fully-defaulted `AutonomousResumeBlock` - the
      // shape every real caller (e.g. the host storage write funnel) has.
      encode: (domain) =>
        encodeAutonomousResumeBlock(
          domainAutonomousResumeBlockSchema.parse(domain),
        ),
    },
  ),
);

// Frozen wire shape for chat.subscribe through 1.8. Keep the field absent
// on both JSON-schema surfaces; normalization belongs to the live decoder.
export const autonomousResumeBlockSchemaV18 = lazySchema(() =>
  z.codec(
    persistedAutonomousResumeBlockSchemaV18,
    domainAutonomousResumeBlockSchemaV18,
    {
      decode: decodeAutonomousResumeBlockV18,
      encode: (domain) =>
        encodeAutonomousResumeBlockV18(
          domainAutonomousResumeBlockSchemaV18.parse(domain),
        ),
    },
  ),
);

// Frozen wire shape for chat.subscribe 1.44 through 1.66: no Codex goal on a
// trigger. Bound through every frozen content-block union of those lines,
// here and in `open-harness-records.ts`.
export const autonomousResumeBlockSchemaPreCodexGoal = lazySchema(() =>
  z.codec(
    persistedAutonomousResumeBlockSchemaPreCodexGoal,
    domainAutonomousResumeBlockSchemaPreCodexGoal,
    {
      decode: decodeAutonomousResumeBlockPreCodexGoal,
      encode: (domain) =>
        encodeAutonomousResumeBlockPreCodexGoal(
          domainAutonomousResumeBlockSchemaPreCodexGoal.parse(domain),
        ),
    },
  ),
);

// Frozen wire shape for chat.subscribe 1.43: the member's message on a
// trigger, no images on it. Bound through
// `openContentBlockSchemaPreConversationImages` in `open-harness-records.ts`.
export const autonomousResumeBlockSchemaPreConversationImages = lazySchema(() =>
  z.codec(
    persistedAutonomousResumeBlockSchemaPreConversationImages,
    domainAutonomousResumeBlockSchemaPreConversationImages,
    {
      decode: decodeAutonomousResumeBlockPreConversationImages,
      encode: (domain) =>
        encodeAutonomousResumeBlockPreConversationImages(
          domainAutonomousResumeBlockSchemaPreConversationImages.parse(domain),
        ),
    },
  ),
);

// Frozen wire shape for chat.subscribe 1.11 through 1.42: the shell's host on
// a trigger, no member's message. Bound through every frozen content-block
// union of those lines, here and in `open-harness-records.ts`.
export const autonomousResumeBlockSchemaPreConversationMessage = lazySchema(
  () =>
    z.codec(
      persistedAutonomousResumeBlockSchemaPreConversationMessage,
      domainAutonomousResumeBlockSchemaPreConversationMessage,
      {
        decode: decodeAutonomousResumeBlockPreConversationMessage,
        encode: (domain) =>
          encodeAutonomousResumeBlockPreConversationMessage(
            domainAutonomousResumeBlockSchemaPreConversationMessage.parse(
              domain,
            ),
          ),
      },
    ),
);

// Frozen wire shape for chat.subscribe 1.9 and 1.10: delivery placement, no
// shell host on the triggers. Bound through `contentBlockSchemaPreFallback`
// (1.9) and `contentBlockSchemaPreShellHost` (1.10).
export const autonomousResumeBlockSchemaPreShellHost = lazySchema(() =>
  z.codec(
    persistedAutonomousResumeBlockSchemaPreShellHost,
    domainAutonomousResumeBlockSchemaPreShellHost,
    {
      decode: decodeAutonomousResumeBlockPreShellHost,
      encode: (domain) =>
        encodeAutonomousResumeBlockPreShellHost(
          domainAutonomousResumeBlockSchemaPreShellHost.parse(domain),
        ),
    },
  ),
);

export const steerBlockSchema = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("steer"),
    queueItemId: z.string(),
    messageId: z.string(),
    content: jsonContentSchema,
    mode: z.enum(["safe_point", "interrupt_restart"]).default("safe_point"),
    // Who authored the steered message. Duplicated from the steered USER row
    // (`messageId`) on purpose: the two records have asymmetric durability - this
    // block is execution-owned and rewritten on every persistence checkpoint,
    // while the user row is written once into `chat.messages`. When a renderer
    // sees the block but not the row, it falls back to rendering the block's own
    // content, and without this field an agent-to-agent message would render as a
    // plain user-authored bubble - an agent impersonating the user. Carrying the
    // sender here means the fallback can never lose provenance.
    // Additive + nullable: blocks persisted before this field parse to `null`,
    // which the renderer treats exactly as it did before (a "you" row).
    sender: userMessageSenderSchema.nullable().default(null),
  }),
);
export type SteerBlock = z.infer<typeof steerBlockSchema>;

export const interviewQuestionOptionSchema = lazySchema(() =>
  z.object({
    label: z.string(),
    description: z.string().nullable(),
    preview: z.string().nullable(),
  }),
);
export type InterviewQuestionOption = z.infer<
  typeof interviewQuestionOptionSchema
>;

export const interviewQuestionSchema = lazySchema(() =>
  z.object({
    questionId: z.string().nullable(),
    question: z.string(),
    header: z.string().nullable(),
    options: z.array(interviewQuestionOptionSchema),
    multiSelect: z.boolean(),
    /**
     * Whether this question can be answered with free text ("Other"), as opposed
     * to a listed option only.
     *
     * Set by whoever raised the interview, because it is a property of the
     * ANSWER CHANNEL rather than of the question's wording. An interview that
     * rides an ACP `session/request_permission` is the case that needs it: that
     * request's answer carries an option id and nothing else, so free text has
     * nowhere to travel. Offering "Other" there produces a question the user can
     * type into and whose answer cannot be delivered - the text is silently
     * dropped on the way back to the agent.
     *
     * Additive + nullable, like `sender` above: questions persisted before this
     * field parse to `null`, and `null` means "unstated", which every renderer
     * treats exactly as it did before - free text offered. Only an explicit
     * `false` withdraws it, so no existing transcript changes shape and a host
     * that never sets the field keeps today's behaviour.
     *
     * INVARIANT for the raiser: do not combine `false` with an empty `options`.
     * Options are then the only surviving answer channel and there are none, so
     * the question cannot be answered at all - the renderer offers no input for
     * that pair, leaving Skip as the only exit.
     *
     * It is an invariant for the RAISER, and deliberately not a `.refine()`
     * here. This schema is both the persistence schema for stored epic content
     * and the wire schema released streamchat lines project
     * (`runtimeInterviewQuestionSchema` aliases it), so rejecting the pair would
     * not withdraw one bad question - it would fail the parse of the whole
     * content block, and drop a live interview frame from a peer host entitled
     * to send it. A skippable question is a smaller harm than an unreadable
     * transcript. The pair is refused where it can actually be decided instead:
     * every per-harness bridge makes it unreachable by construction, the generic
     * tool-call normalizer downgrades it to `null` (it reads whatever JSON a
     * tool emitted, so it is the one producer that can be handed the
     * contradiction), and the renderer's no-input branch is the fail-safe for
     * anything that still gets through.
     */
    allowsCustomAnswer: z.boolean().nullable().default(null),
  }),
);
export type InterviewQuestion = z.infer<typeof interviewQuestionSchema>;

// Wire-freeze copy of `interviewQuestionSchema` from before
// `allowsCustomAnswer`. Bound to every `chat.subscribe` line through `@1.6`,
// alongside the block-level freezes that carry the same boundary.
//
// Hand-frozen field-for-field; NOT derived from the live shape, for the same
// reason `interviewBlockSchemaPreSettlement` is - a later field added above
// must not silently leak in here.
//
// This is the leaf the freeze has to happen at, and it is easy to miss: the
// block-level freezes DELEGATED `questions` to the live schema, so they were
// frozen against block FIELDS and wide open one level down. A field added to a
// question therefore reached `@1.0` through a schema whose own comment
// promises the opposite.
//
// `@1.7`/`@1.8` deliberately do NOT take this: they follow the live interview
// shape, which is the same thing they already do for `settlement`, `delivery`
// and every other additive block field. The freeze boundary is `@1.6`.
export const interviewQuestionSchemaPreCustomAnswer = lazySchema(() =>
  z.object({
    questionId: z.string().nullable(),
    question: z.string(),
    header: z.string().nullable(),
    options: z.array(interviewQuestionOptionSchema),
    multiSelect: z.boolean(),
  }),
);

/**
 * Where a selected option actually came from, recorded at submission time.
 *
 * EVIDENCE, not a renderer instruction. The GUI derives exact/inferred/neutral
 * presentation from whether this resolves against the persisted question - it
 * never trusts the evidence on its own, and it never persists the derived
 * label (a fidelity label recorded at write time goes stale the moment the
 * question list is rewritten by a fork or a replay).
 *
 * `questionIndex` is the answered question's position in the block's OWN
 * `questions` array - block-local, so it survives a fork that renumbers
 * nothing. `optionIndices` are positions in that question's `options`;
 * `optionLabels` is the parallel label snapshot, kept so a question list that
 * has since changed shape can still be checked for agreement rather than
 * silently resolving to the wrong option. `customText` is the free-text
 * ("Other") value when the user typed one, and never stands in for a
 * selection.
 */
export const interviewSelectionEvidenceSchema = lazySchema(() =>
  z.object({
    questionIndex: z.number().int().nonnegative(),
    optionIndices: z.array(z.number().int().nonnegative()),
    optionLabels: z.array(z.string()),
    customText: z.string().nullable(),
  }),
);
export type InterviewSelectionEvidence = z.infer<
  typeof interviewSelectionEvidenceSchema
>;

export const interviewAnswerSchema = lazySchema(() =>
  z.object({
    questionId: z.string().nullable(),
    question: z.string().nullable(),
    values: z.array(z.string()),
    notes: z.string().nullable(),
    // Structured provenance for a GUI-submitted answer. `values` stays canonical
    // - it is the ONLY form that reaches harness/provider formatting - and this
    // rides alongside it so history can be exact without changing any provider
    // payload contract. Null for every provider-originated answer (an adapter
    // opts in only when it has genuine native structured identity) and for every
    // row persisted before this field existed, which is why it is defaulted.
    //
    // `.catch(null)` on top of the default, and this is the load-bearing part:
    // corrupt evidence must downgrade THIS FIELD to neutral, never reject the
    // answer around it. Without it a single malformed `selection` fails the
    // answer, which fails the interview block, which fails the assistant
    // message, which fails the whole snapshot - so one bad provenance record
    // would cost the user their entire chat history rather than one card's
    // "exact" badge. `values` is the answer that actually matters and it stays
    // readable either way.
    selection: interviewSelectionEvidenceSchema
      .nullable()
      .default(null)
      .catch(null),
  }),
);
export type InterviewAnswer = z.infer<typeof interviewAnswerSchema>;

// Wire/persistence freeze of `interviewAnswerSchema` from before selection
// evidence existed. Bound - via the frozen block/content-block/message/chat
// trees and the frozen runtime-event unions - to every `chat.subscribe` line
// through `@1.6`, so none of them can observe `selection`. Hand-frozen
// field-for-field; NOT derived from the live shape.
export const interviewAnswerSchemaPreSettlement = lazySchema(() =>
  z.object({
    questionId: z.string().nullable(),
    question: z.string().nullable(),
    values: z.array(z.string()),
    notes: z.string().nullable(),
  }),
);

/**
 * The canonical fact about how an interview ended, independent of the legacy
 * block `status`/`error` projection.
 *
 * - `answered` - submitted answers were accepted.
 * - `skipped` - the user explicitly declined to answer; drafts may be saved.
 * - `failed` - the interview could not be completed.
 *
 * A `null` outcome (the default) means the record cannot establish one: an old
 * row, or a block whose only terminal evidence is the legacy `status`. That is
 * WEAK authority - it blocks reopening but never manufactures an outcome.
 */
export const interviewOutcomeSchema = lazySchema(() =>
  z.enum(["answered", "skipped", "failed"]),
);
export type InterviewOutcome = z.infer<typeof interviewOutcomeSchema>;

/**
 * Who settled the interview and under which durable settlement identity.
 *
 * Deliberately content-free: no answer, draft, question, or reason text. Its
 * whole job is to make merge and fork behavior replay-safe - `settlementId` is
 * the settlement idempotency key, so reapplying the same settlement is a
 * no-op, and `source` is what the reducer weighs when a later runtime cleanup
 * event contradicts an accepted GUI settlement.
 */
export const interviewSettlementAuthoritySchema = lazySchema(() =>
  z.object({
    settlementId: z.string(),
    source: z.enum(["gui", "runtime"]),
  }),
);
export type InterviewSettlementAuthority = z.infer<
  typeof interviewSettlementAuthoritySchema
>;

/**
 * A content-free cleanup/conflict/delivery code recorded ALONGSIDE the
 * canonical outcome, never in place of it.
 *
 * This exists because legacy `error` was the only place a late adapter cleanup
 * could write, which made it a scratch field: an `interview.errored` arriving
 * after an accepted Skip would overwrite the user-visible skip reason with
 * adapter noise. Diagnostics are separately deduplicated by `diagnosticId`, so
 * replay cannot multiply them.
 */
export const interviewSettlementDiagnosticSchema = lazySchema(() =>
  z.object({
    diagnosticId: z.string(),
    code: z.string(),
    source: z.enum(["runtime", "delivery", "reconcile"]),
  }),
);
export type InterviewSettlementDiagnostic = z.infer<
  typeof interviewSettlementDiagnosticSchema
>;

/**
 * Content-free projection of the host's delivery outbox item for a DETACHED
 * settlement, joined by `settlementId`.
 *
 * The outbox is authoritative; this projection may lag and is repaired on
 * subscribe/reconciliation. Null for active waiters, provider-originated
 * settlement, legacy rows, and every pre-`1.7` peer - so "no delivery
 * projection" never reads as "delivery failed".
 */
export const interviewDeliveryProjectionSchema = lazySchema(() =>
  z.object({
    deliveryId: z.string(),
    status: z.enum(["pending", "delivering", "delivered", "failed"]),
    retryable: z.boolean(),
    /**
     * Monotonic attempt/revision counter for THIS `deliveryId`, incremented by
     * the outbox each time it requeues the item.
     *
     * Status rank alone cannot order these updates. A retry legitimately moves
     * `failed → pending`, which is backwards by rank, so a merge that allowed it
     * on rank alone would also accept a STALE `pending` replayed after a later
     * failure - the two are indistinguishable without a generation. With it the
     * rule is exact: a requeue is valid only at a strictly newer generation, and
     * a stale or equal-generation `pending` cannot resurrect a settled attempt.
     *
     * Defaulted to `0` so a projection written before this field existed merges
     * as the oldest generation, which is the conservative reading for the
     * ordering rules: it can be advanced past by a newer generation.
     *
     * With ONE exception, and it is deliberate: `delivered` is absorbing across
     * generations, so a `delivered` projection at generation `0` still beats a
     * stored non-delivered one at any higher generation. Delivery is terminal -
     * the provider has the answer - and an attempt counter cannot make that
     * untrue. So "never displaces a newer one" holds for every status except
     * `delivered`; see `mergeDelivery` for the full order.
     */
    generation: z.number().int().nonnegative().default(0).catch(0),
  }),
);
export type InterviewDeliveryProjection = z.infer<
  typeof interviewDeliveryProjectionSchema
>;

/** The question shape `chat.subscribe@1.7` through `@1.70` ship. */
export const interviewBlockSchemaPreOutsideConversations = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("interview"),
    toolName: z.string().nullable(),
    title: z.string().nullable(),
    description: z.string().nullable(),
    questions: z.array(interviewQuestionSchema),
    answers: z.array(interviewAnswerSchema),
    // Raw tool input/output are NOT persisted: the card renders only the
    // questions/answers/title/description above. Interview detection consumes the
    // raw event input pre-persist (interview-detection.ts), never the stored block.
    error: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).nullable(),
    // ─── Canonical settlement facts (additive; every field defaulted so an old
    // persisted row parses with no migration) ───────────────────────────────
    //
    // `status`/`answers`/`error` above remain a PROJECTION of these, regenerated
    // by the settlement reducer rather than mutated independently - see
    // `applyInterviewSettlement`.
    //
    // Every one of them also carries `.catch(...)`, for two reasons that point
    // the same way. First, the failure rule: malformed enhanced data downgrades
    // to neutral and must never invalidate the legacy projection an old renderer
    // still reads. Second, forward compatibility: these are CLOSED enums on a
    // record that is persisted AND published, so a newer writer adding an
    // `outcome`, a settlement `source` or a `delivery.status` value would
    // otherwise make every older reader reject the block outright. Degrading to
    // the "cannot establish a canonical fact" value is exactly the ambiguous
    // reading this contract already defines for a legacy row, so the fallback is
    // an honest state rather than an invented one.
    outcome: interviewOutcomeSchema.nullable().default(null).catch(null),
    // Saved-but-unsent values from an explicit Skip. These are history only:
    // they must never reach a harness/provider result, which is why they live in
    // their own field instead of being folded into `answers`.
    //
    // The catch is array-level, so one corrupt draft discards the whole draft
    // set rather than just itself - coarser than the per-answer `selection`
    // downgrade above. Accepted deliberately: drafts are history that was never
    // sent anywhere, so losing them degrades a "you had typed this" note, while
    // rejecting the block would lose the settled outcome itself.
    draftAnswers: z.array(interviewAnswerSchema).default([]).catch([]),
    settlement: interviewSettlementAuthoritySchema
      .nullable()
      .default(null)
      .catch(null),
    diagnostics: z
      .array(interviewSettlementDiagnosticSchema)
      .default([])
      .catch([]),
    delivery: interviewDeliveryProjectionSchema
      .nullable()
      .default(null)
      .catch(null),
    /**
     * The settlement-owned envelope for terminal facts a LATER minor adds.
     *
     * This exists to make one guarantee enforceable that otherwise cannot be:
     * `clearInterviewSettlement` - the single owner of "forget this interview
     * was ever settled", used by the `pending` fork disposition - can only clear
     * fields it knows about. A future minor that adds a terminal settlement fact
     * as a NEW TOP-LEVEL block key would be invisible to it, so a reopened fork
     * would carry a terminal fact into a fresh question. Nothing in a flat shape
     * prevents that, and no amount of documentation makes an older build clear a
     * key it has never heard of.
     *
     * So future settlement facts go in HERE. The clearer replaces the whole
     * envelope with `{}` rather than enumerating its contents, which means it
     * clears facts written by builds that postdate it. Unknown keys OUTSIDE the
     * envelope are framing/provider data and deliberately survive a clear - that
     * is the raw-overlay guarantee (`overlayInterviewSettlementPatch`) and it is
     * why this is a narrow envelope and not a catch-all.
     *
     * The current settlement fields stay top-level: they are named in the
     * contract, the reducer enumerates them, and a guard test asserts that
     * enumeration stays exhaustive against this schema. This envelope covers the
     * one case that guard cannot - a field that does not exist yet.
     */
    settlementExtensions: z
      .record(z.string(), z.unknown())
      .default({})
      .catch({}),
  }),
);
export const interviewBlockSchema = lazySchema(() =>
  interviewBlockSchemaPreOutsideConversations.extend({
    /** The outside message this question is about (`chat.subscribe@1.74`). */
    answersEvent: answersEventSchema.optional().catch(undefined),
  }),
);
export type InterviewBlock = z.infer<typeof interviewBlockSchema>;

// Wire-freeze copy of `interviewBlockSchema` from before canonical settlement
// existed. Bound to every `chat.subscribe` line through `@1.6` so none of them
// observes `outcome`/`draftAnswers`/`settlement`/`diagnostics`/`delivery`, nor
// the answers' `selection`. Hand-frozen field-for-field; NOT derived from the
// live shape (a later field added above must not silently leak in here).
//
// `questions` takes the frozen QUESTION schema for the same reason: freezing
// this object's own keys left the leaf delegated to the live shape, so a field
// added to a question still reached these lines.
export const interviewBlockSchemaPreSettlement = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("interview"),
    toolName: z.string().nullable(),
    title: z.string().nullable(),
    description: z.string().nullable(),
    questions: z.array(interviewQuestionSchemaPreCustomAnswer),
    answers: z.array(interviewAnswerSchemaPreSettlement),
    error: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).nullable(),
  }),
);

// The semantic operation an agent performed on an artifact during a turn,
// inferred from its filesystem actions (Write/Edit ⇒ create|update, bash
// rm/mv ⇒ delete|update). Distinct from the `file_change` block: an
// `artifact_operation` REPLACES the raw file-edit/bash noise for artifact-root
// paths with one semantic card.
export const artifactOperationActionSchema = lazySchema(() =>
  z.enum(["create", "update", "delete"]),
);
export type ArtifactOperationAction = z.infer<
  typeof artifactOperationActionSchema
>;

/**
 * Canonical `blockId` for an `artifact_operation` block.
 *
 * `actionId` is the originating action's id (the `file_change` block id for a
 * Write/Edit, or the bash `tool_call` id for an rm/mv). `index` disambiguates
 * multiple artifacts touched by ONE action - a single `rm -rf` can delete N
 * artifacts under one bash `tool_call` id, so each needs a distinct key.
 * Mirrors `FileEditCoordinator.makeBlockId`. A non-indexed scheme would collide
 * in both the turn-content accumulator (same `blockId` ⇒ overwrite) and the
 * GUI's React keys.
 */
export function artifactOperationBlockId(
  actionId: string,
  index: number,
): string {
  return `${actionId}:artifact-op:${index}`;
}

// Semantic artifact create/update/delete card. Carries the operation, kind,
// canonical `artifactId` (the EpicFileSync-minted UUID), and a title fallback.
// The GUI still resolves live title / ticket status / deletion tombstone from
// the open-epic projection by `artifactId` first, so later rename/status/delete
// reflects without rewriting persisted history. The fallback is for the short
// delete window before the tombstone projects. `blockId` follows
// {@link artifactOperationBlockId}.
export const artifactOperationBlockSchemaPreHtml = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("artifact_operation"),
    operation: artifactOperationActionSchema,
    kind: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
    title: z.string().nullable().default(null),
    // Content-addressed snapshot refs for the artifact's merged change this turn
    // (first edit's pre-state → last edit's post-state), so the card can render
    // its diff the moment the edit completes - no wait for turn-end checkpoint
    // capture. Mirrors `fileChangeBlockSchema`. Null when uncaptured (e.g. a bash
    // delete with no pre-image, or a post-hoc edit). The GUI lazy-fetches the
    // before/after by hash via `snapshots.readSnapshotDiff` on expand. Defaulted
    // so blocks persisted before these fields existed parse cleanly.
    beforeHash: z.string().nullable().default(null),
    afterHash: z.string().nullable().default(null),
  }),
);
/** New artifact kinds are carried only by chat.subscribe 1.30 and later. */
export const artifactOperationBlockSchema = lazySchema(() =>
  artifactOperationBlockSchemaPreHtml.extend({
    kind: getRecordSchema(commonRecordRegistry, "epic-artifact-kind", "latest"),
  }),
);
export type ArtifactOperationBlock = z.infer<
  typeof artifactOperationBlockSchema
>;

export const contentBlockSchemaPreHtml = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreArtifact,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    steerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

export const contentBlockSchemaPreFeedbackOrigin = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreFeedbackOrigin,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchema,
    compactionBlockSchema,
    autonomousResumeBlockSchemaPreCodexGoal,
    steerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchema,
  ]),
);
export const contentBlockSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchema,
    reasoningBlockSchema,
    toolCallBlockSchema,
    fileChangeBlockSchema,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchema,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchema,
    compactionBlockSchema,
    autonomousResumeBlockSchema,
    steerBlockSchema,
    interviewBlockSchema,
    artifactOperationBlockSchema,
  ]),
);
export type ContentBlock = z.infer<typeof contentBlockSchema>;

// ── Wire-freeze variants (pre-Reasonix) ─────────────────────────────────────
// These three block members carry harness ids through persisted assistant
// messages. Released `chat.subscribe@1.0–1.6` peers must never observe the
// Reasonix enum value, while keeping every other field they originally shipped.
const planSourceSchemaPreReasonix = lazySchema(() =>
  z.object({
    harnessId: harnessIdSchemaPreReasonix,
    sessionId: z.string().nullable().default(null),
    turnId: z.string().nullable().default(null),
    kind: z.string(),
  }),
);

const planBlockSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("plan"),
    planStatus: planStatusSchema,
    planId: z.string(),
    harnessId: harnessIdSchemaPreReasonix,
    source: planSourceSchemaPreReasonix,
    title: z.string().nullable().default(null),
    summary: z.string().nullable().default(null),
    markdownPreview: z.string().default(""),
    fullContentRef: planContentRefSchema.nullable().default(null),
    steps: z.array(planStepSchema).default([]),
    actions: z.array(planActionSchema).default([]),
    approvalId: z.string().nullable().default(null),
    supersededByPlanId: z.string().nullable().default(null),
    metadata: z.record(z.string(), z.unknown()).nullable().default(null),
  }),
);

// Carries a SECOND freeze the name does not record: `noticeKind` is pinned to
// the three kinds these lines shipped, so `harness_message` never reaches a
// released decoder. See `providerNoticeKindSchemaPreHarnessMessage`.
export const providerNoticeMetadataSchemaPreReasonix = lazySchema(() =>
  z
    .object({
      harnessId: harnessIdSchemaPreReasonix,
      noticeKind: providerNoticeKindSchemaPreHarnessMessage,
      tone: providerNoticeToneSchema,
      title: z.string(),
      message: z.string().nullable(),
      details: z.array(providerNoticeDetailSchema),
      metadata: providerNoticeNormalizedMetadataSchema.nullable(),
    })
    .superRefine((notice, ctx) => {
      if (
        notice.metadata !== null &&
        notice.noticeKind !== notice.metadata.type
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["metadata", "type"],
          message: "providerNotice.metadata.type must match noticeKind.",
        });
      }
    }),
);

const textBlockSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("text"),
    text: z.string(),
    providerNotice: providerNoticeMetadataSchemaPreReasonix
      .nullable()
      .default(null),
  }),
);

const steerBlockSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("steer"),
    queueItemId: z.string(),
    messageId: z.string(),
    content: jsonContentSchema,
    mode: z.enum(["safe_point", "interrupt_restart"]).default("safe_point"),
    sender: userMessageSenderSchemaPreReasonix.nullable().default(null),
  }),
);

/**
 * Persistence freeze for the Epic 2.0 contract: the complete live block
 * vocabulary with only harness-bearing members held to the pre-Reasonix enum.
 * Unlike the wire freezes below, this retains the live interview and image
 * shapes because those were already part of Epic 2.0 when Reasonix arrived.
 */
export const contentBlockSchemaPreReasonix = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreReasonix,
    reasoningBlockSchema,
    toolCallBlockSchemaPreMcpApp,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchemaPreReasonix,
    errorBlockSchemaPreFallback,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    steerBlockSchemaPreReasonix,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// Wire-freeze copy of `contentBlockSchema` carrying THREE independent freezes,
// bound (via the frozen message/chat schemas) to every released
// `chat.subscribe@1.0-1.5` minor: `tool_call` swapped for its pre-image freeze
// (`toolCallBlockSchemaPreImage`, the only member that gains image data),
// `interview` swapped for its pre-settlement freeze so those lines never
// observe canonical interview settlement or answer selection evidence, and
// `text`/`plan`/`steer` swapped for their pre-Reasonix freezes so they never
// observe a harness id their enum cannot decode. The name records the FIRST
// freeze only - see the stacked comments on each swapped member. Every other
// member reuses the live sub-schema (same convention as
// `messageSchemaPreInReplyTo`).
export const contentBlockSchemaPreImage = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreReasonix,
    reasoningBlockSchema,
    toolCallBlockSchemaPreImage,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchemaPreReasonix,
    errorBlockSchemaPreFallback,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaV18,
    steerBlockSchemaPreReasonix,
    interviewBlockSchemaPreSettlement,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// Wire-freeze copy of `contentBlockSchema` as `chat.subscribe@1.6` shipped it
// in `host-v1.2.0-rc.1`: `tool_call` swapped for its pre-receipt freeze (that
// line does carry image results, but `host-v1.2.0` shipped it without
// `agentMessageReceipt`), and `interview` swapped for its pre-settlement
// freeze, so the RC cohort in the field keeps decoding exactly the block union
// it was shipped with. `text`/`plan`/`steer` additionally take their
// pre-Reasonix freezes: `1.6` is released with a nineteen-id harness enum, so
// it cannot observe a Reasonix id either. Bound to `@1.6` via
// `messageSchemaPreSettlement` / `chatSchemaV16`. Every other member reuses
// the live sub-schema.
export const contentBlockSchemaPreSettlement = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreReasonix,
    reasoningBlockSchema,
    toolCallBlockSchemaPreReceipt,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchemaPreReasonix,
    errorBlockSchemaPreFallback,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaV18,
    steerBlockSchemaPreReasonix,
    interviewBlockSchemaPreSettlement,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// ── Wire-freeze variants (pre-fallback, `chat.subscribe@1.7`-`@1.9`) ────────
//
// Those three minors ship the FULL block vocabulary of their day - Reasonix
// ids, interview settlement, images, the lot - so unlike every freeze above
// these hold back only the provider-fallback growth of `1.10`: the
// fallback-attribution notice KINDS (here) and the error block's `failure`
// (`errorBlockSchemaPreFallback`) - and, since `1.11`, the shell host on a
// resume trigger (`autonomousResumeBlockSchemaPreShellHost`).
// `contentBlockSchemaPreFallback` is the frozen `1.9` union; `1.7` and `1.8`
// reach the same members through `contentBlockSchemaV18` below, which also
// holds back `1.9`'s delivery placement. Field-for-field hand copies, not
// `.extend()` off the live shape, for the reason every freeze in this file
// is: a future field must not silently leak onto a line that has shipped
// peers.
export const providerNoticeMetadataSchemaPreFallback = lazySchema(() =>
  z
    .object({
      harnessId: harnessIdSchema,
      noticeKind: providerNoticeKindSchemaPreFallback,
      tone: providerNoticeToneSchema,
      title: z.string(),
      message: z.string().nullable(),
      details: z.array(providerNoticeDetailSchema),
      metadata: providerNoticeNormalizedMetadataSchema.nullable(),
    })
    .superRefine((notice, ctx) => {
      if (
        notice.metadata !== null &&
        notice.noticeKind !== notice.metadata.type
      ) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: "noticeKind must match metadata.type",
          path: ["metadata", "type"],
        });
      }
    }),
);

const textBlockSchemaPreFallback = lazySchema(() =>
  z.object({
    ...baseBlockFields,
    type: z.literal("text"),
    text: z.string(),
    providerNotice: providerNoticeMetadataSchemaPreFallback
      .nullable()
      .default(null),
  }),
);

export const contentBlockSchemaPreFallback = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreFallback,
    reasoningBlockSchema,
    toolCallBlockSchemaPreMcpApp,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchemaPreFallback,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreShellHost,
    steerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// ── Wire-freeze variant (pre-shell-host, `chat.subscribe@1.10`) ─────────────
//
// `1.10` ships the full live vocabulary of its day - provider fallback
// included - and holds back exactly one thing `1.11` added: the host a resume
// trigger's shell runs on (`autonomousResumeTriggerSchemaPreShellHost`, bound
// through `autonomousResumeBlockSchemaPreShellHost`). Every other member binds
// its live schema, so a field added to one of them later reaches this line
// too: freeze the member here before adding it.
export const contentBlockSchemaPreShellHost = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreBrowser,
    reasoningBlockSchema,
    toolCallBlockSchemaPreMcpApp,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreShellHost,
    steerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// Wire-freeze copy for `chat.subscribe@1.11`/`@1.12`: those lines include the
// shell-host fields in the live block vocabulary but predate the browser
// session enrichment. Keep this option list explicit so a future block field
// cannot silently widen either released line.
export const contentBlockSchemaPreBrowser = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreBrowser,
    reasoningBlockSchema,
    toolCallBlockSchemaPreMcpApp,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    steerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// ── Wire-freeze variant (pre-receipt, `chat.subscribe@1.13`-`@1.17`) ───────
//
// Those lines ship the full live block vocabulary of their day and hold back
// exactly one thing `1.18` added: the settled `receipt` on a provider notice
// (`textBlockSchemaPreReceipt`). These released unions retain their published
// shapes. Shared members may stay shared only while unchanged: freeze a member
// here before extending the current line; checkpoint digests guard that rule.
export const contentBlockSchemaPreReceipt = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreReceipt,
    reasoningBlockSchema,
    toolCallBlockSchemaPreMcpApp,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    steerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// ── Wire-freeze variant (pre-MCP-App, `chat.subscribe@1.18`-`@1.21`) ──────────
//
// The live block vocabulary as those lines ship it, holding back exactly what
// `1.23` added: the `mcpApp` stamp on a tool call
// (`toolCallBlockSchemaPreMcpApp`). Every older union above takes the same leaf
// in place of the current block. Other shared members retain their published
// shapes: freeze a member here before adding a field on the current line.
export const contentBlockSchemaPreMcpApp = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreMcpApp,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    steerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// The on-disk/wire shape - identical to `ContentBlock` except
// `autonomous_resume`, whose persisted member carries `wakeTriggers` instead
// of inline `kind: "wakeup"` triggers. Used by the host storage layer's
// `StoredBlock` type so raw Yjs entries are typed as what is actually on disk.
//
// Deliberately NOT `z.input<typeof contentBlockSchema>`: that blanket
// derivation also reverts every OTHER member's defaulted fields to optional
// (e.g. `reasoning.startedAt`), since `z.input` reflects pre-default shape for
// ALL members, not just the codec one. Only `autonomous_resume` actually has a
// different on-disk representation - every other member's persisted shape is
// its normal (fully-defaulted) domain shape.
export type PersistedContentBlock =
  | Exclude<ContentBlock, AutonomousResumeBlock>
  | PersistedAutonomousResumeBlock;

/**
 * chat.subscribe 1.8 checkpoint, also bound by 1.7's chat tree. 1.9 adds
 * notification placement, 1.10 adds the fallback notice kinds and the error
 * block's `failure`, and 1.11 adds the shell host on a resume trigger - so
 * `text` and `error` here are the pre-fallback copies and `autonomous_resume`
 * is the 1.8 codec on the pre-shell-host trigger. The other members retain
 * their published shapes as well: freeze a shared member here before adding
 * a field on the separate current line.
 */
export const contentBlockSchemaV18 = lazySchema(() =>
  z.discriminatedUnion("type", [
    textBlockSchemaPreFallback,
    reasoningBlockSchema,
    toolCallBlockSchemaPreMcpApp,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    planBlockSchema,
    errorBlockSchemaPreFallback,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaV18,
    steerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

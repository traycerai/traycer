import {
  commonRecordRegistry,
  EpicArtifactKindSchemaPreHtml,
} from "@traycer/protocol/common/registry";
import { providerWorkspaceSchema } from "@traycer/protocol/common/workspace-association";
import {
  DEFAULT_ACCOUNT_CONTEXT,
  accountContextSchema,
} from "@traycer/protocol/common/schemas";
import {
  guiHarnessIdSchema,
  guiHarnessIdSchemaPreReasonix,
} from "@traycer/protocol/host/agent/shared";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import {
  userMessageSenderSchema,
  userMessageSenderSchemaPreInReplyTo,
  userMessageSenderSchemaPreReasonix,
} from "@traycer/protocol/persistence/epic/senders";
import {
  interviewAnswerSchema,
  interviewAnswerSchemaPreSettlement,
  interviewQuestionOptionSchema,
  interviewQuestionSchema,
  interviewQuestionSchemaPreCustomAnswer,
} from "@traycer/protocol/persistence/epic/schemas";
import { permissionModeSchema } from "@traycer/protocol/persistence/epic/foundation";
import {
  agentFailureSchema,
  agentMessageDeliverySchema,
  agentMessageReceiptSchema,
  agentMessageSendSchema,
  artifactOperationActionSchema,
  backgroundTaskOutputSchema,
  botSendReceiptSchema,
  browserSessionReferenceSchema,
  chatRequestStampSchema,
  diffSourceSchema,
  fileEditReasonSchema,
  imageGenerationResultSchema,
  providerNoticeDetailSchema,
  providerNoticeKindSchema,
  providerNoticeKindSchemaPreFallback,
  providerNoticeKindSchemaPreHarnessMessage,
  providerNoticeNormalizedMetadataSchema,
  providerNoticeToneSchema,
  toolCallManagedCommandSchema,
  toolCallManagedCommandSchemaPreRemoteShell,
  toolCallSandboxSetupProposalStampSchema,
  toolCallSandboxCreatedSchema,
  toolCallMcpAppStampSchema,
  toolCallArtifactStampSchema,
  toolCallQuotedPersonMessageSchema,
  toolCallPersonReactionSchema,
  toolCallNextStepsSchema,
  toolCallSkillChangeSchema,
  externalReplyStampSchema,
  workflowActivityEntrySchema,
  type AgentFailureReason,
} from "@traycer/protocol/persistence/epic/content-blocks";
import type { HostNotificationStoppedReason } from "@traycer/protocol/host/notifications/payloads";
import { imageResolutionEntrySchema } from "@traycer/protocol/persistence/epic/messages";
import { webhookStampSchema } from "@traycer/protocol/environment/connector-webhooks";
import {
  connectorProposalStampSchema,
  triggerProposalStampSchema,
  canCarryDeferredTrigger,
  deferredTriggerProposalStampSchema,
} from "@traycer/protocol/persistence/epic/connector-proposal";
import {
  answersEventSchema,
  connectorLineSchema,
  connectorPostStampSchema,
} from "@traycer/protocol/persistence/epic/outside-conversation";

export {
  agentFailureSchema,
  agentMessageDeliverySchema,
  agentMessageReceiptSchema,
  agentMessageSendSchema,
  backgroundTaskOutputSchema,
  diffSourceSchema,
  fileEditReasonSchema,
  providerNoticeDetailSchema,
  providerNoticeKindSchema,
  providerNoticeNormalizedMetadataSchema,
  providerNoticeToneSchema,
  workflowActivityEntrySchema,
  type AgentFailure,
  type AgentFailureReason,
  type AgentMessageSend,
  type BackgroundTaskOutput,
  type DiffSource,
  type FileEditReason,
  type ProviderNoticeDetail,
  type ProviderNoticeKind,
  type ProviderNoticeNormalizedMetadata,
  type ProviderNoticeTone,
  type WorkflowActivityEntry,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

const attachmentMentionAttrsSchema = getRecordSchema(
  commonRecordRegistry,
  "attachment-mention-attrs",
  "latest",
);

const jsonContentSchema = getRecordSchema(
  commonRecordRegistry,
  "json-content",
  "latest",
);

export const runtimeTokenUsageSchema = lazySchema(() =>
  z.object({
    // Raw per-call SDK fields. Semantics differ across harnesses (Anthropic
    // treats input_tokens as NEW input with cache_read/cache_creation as
    // separate additive buckets; OpenAI treats input_tokens as the full input
    // with cached_input_tokens as a SUBSET) - the chip MUST NOT compute the
    // context-window denominator from these alone, or it will double-count
    // cache reads on OpenAI-style adapters. Use `contextTokens` instead.
    inputTokens: z.number(),
    outputTokens: z.number(),
    totalTokens: z.number(),
    cacheReadInputTokens: z.number().optional(),
    cacheCreationInputTokens: z.number().optional(),
    /**
     * Adapter-normalized "tokens currently occupying the context window" -
     * the canonical numerator for the "% context left" chip. Each adapter
     * computes this from its SDK's per-call snapshot (NOT the cumulative
     * thread total) and resolves its own cache-vs-input semantics, so the
     * renderer can divide `contextTokens / contextWindow` without knowing
     * which SDK produced the event. Optional only so legacy harness paths
     * that don't yet populate it parse cleanly; the chip hides without it.
     */
    contextTokens: z.number().optional(),
    /**
     * Model context window for this turn. Adapters source this from their
     * own SDK (Claude: `getContextUsage().rawMaxTokens`; Codex:
     * `tokenUsage.modelContextWindow`; OpenCode: `model.limit.context`).
     * Never hardcoded - if the SDK doesn't expose it, the chip hides.
     */
    contextWindow: z.number().optional(),
    /**
     * Tokens that are ALWAYS present in the window regardless of conversation
     * length (fixed system prompt + tool instructions). Adapters set this only
     * when `contextTokens` excludes that fixed baseline; the renderer folds it
     * into the displayed used total while keeping `contextWindow` as the reported
     * model capacity. Omitted (treated as 0) by harnesses with no separate
     * baseline convention.
     */
    contextBaselineTokens: z.number().optional(),
    /**
     * Cumulative cost for the turn in USD, reported directly by the SDK
     * (Claude: `SDKResultSuccess.total_cost_usd`; OpenCode:
     * `StepFinishPart.cost` where available). Omitted when the provider does
     * not report a cost; the cost row hides without it.
     */
    costUsd: z.number().optional(),
  }),
);
export type RuntimeTokenUsage = z.infer<typeof runtimeTokenUsageSchema>;

/**
 * The permission mode a turn executes under, as the runtime seam carries it.
 *
 * Bound to the LIVE persisted enum rather than restated, and the difference is
 * not stylistic. This used to be a hand-written triple, and being a hand-written
 * triple is exactly how it fell behind: `auto` reached every persisted, wire and
 * catalog surface while THIS one - the seam every adapter actually reads the
 * mode from - could not express it, so the mode was unrepresentable at the one
 * place that has to act on it.
 *
 * Binding by reference is safe here in a way it is not for the frozen copies
 * next to it: `runtimeAgentRunInputSchema` is bound to no RPC contract, appears
 * in no released baseline surface, and is parsed by nothing on the wire - it is
 * a host-internal shape that happens to live in the protocol package. There is
 * therefore no installed peer whose strict enum this can widen underneath.
 * Should that ever change - should this schema be given a contract - it needs
 * the same pre-`auto` freeze treatment as `chatRunSettingsSchemaPreReasonix`.
 */
export const runtimePermissionModeSchema = permissionModeSchema;
export type RuntimePermissionMode = z.infer<typeof runtimePermissionModeSchema>;

export const runtimeImageAttachmentSchema = lazySchema(() =>
  attachmentMentionAttrsSchema.omit({
    contextType: true,
  }),
);
export type RuntimeImageAttachment = z.infer<
  typeof runtimeImageAttachmentSchema
>;

export const runtimeSessionInfoSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    harnessId: guiHarnessIdSchema,
    createdAt: z.number(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
);
export type RuntimeSessionInfo = z.infer<typeof runtimeSessionInfoSchema>;

// Wire-freeze copy for the released `chat.subscribe@1.0–1.5` blockDelta frames.
// `session.created` / `session.resumed` carry the harness id verbatim, so the
// live enum would otherwise let a newer host announce a Reasonix session on a
// minor whose installed client cannot decode the id. Hand-frozen, not derived.
const runtimeSessionInfoSchemaPreReasonix = lazySchema(() =>
  z.object({
    id: z.string(),
    harnessId: guiHarnessIdSchemaPreReasonix,
    createdAt: z.number(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
);

export const runtimeApprovalDecisionSchema = lazySchema(() =>
  z.object({
    approved: z.boolean(),
    reason: z.string().optional(),
  }),
);
export type RuntimeApprovalDecision = z.infer<
  typeof runtimeApprovalDecisionSchema
>;

/**
 * One labelled fact the approval card shows beside the request
 * (`chat.subscribe@1.20`): the provider's own reason for asking, the path it
 * blocked on, where an MCP server came from, that a rule forced the prompt.
 * The `{ label, value }` pair provider notices already use.
 *
 * DISPLAY ONLY, and kept apart from `input` for that reason. `input` is what
 * the judge reads and what the verdict cache keys on, so a fact decorated onto
 * it would change an authorization decision, not just a card. Never journaled,
 * never persisted on the approval block: it is pending-only, like the
 * frame-only `reviewing` field on the card.
 *
 * Producer-authored strings: the producer caps their length, and every reader
 * renders them as plain text.
 */
export const runtimeApprovalDisplayFactSchema = lazySchema(() =>
  z.object({
    label: z.string(),
    value: z.string(),
  }),
);
export type RuntimeApprovalDisplayFact = z.infer<
  typeof runtimeApprovalDisplayFactSchema
>;

// Card-only facts shared by the approval request, the `approval.requested`
// event and the live approval card (`chat.subscribe@1.20`). Optional rather
// than defaulted: absent is "the provider said nothing", which is every
// approval an older host or another harness produces. A peer below `1.20`
// never receives either key - the host deletes them by name
// (`chat-frame-projection.ts`).
const runtimeApprovalCardFactFields = {
  displayFacts: lazySchema(() =>
    z.array(runtimeApprovalDisplayFactSchema).optional(),
  ),
  // The provider's stamp that this ask needs individual human review:
  // Claude's `defaultToNo` or `matchedAskRule`, or Copilot's managed-approval
  // marker. Distinct from the judge's `tier` (`chatApprovalReasonSchema`),
  // which says why Traycer's judge escalated; a card can carry either or both.
  cautious: lazySchema(() => z.boolean().optional()),
} as const;

export const runtimeApprovalRequestSchema = lazySchema(() =>
  z.object({
    approvalId: z.string(),
    toolName: z.string(),
    description: z.string(),
    input: z.unknown().optional(),
    ...runtimeApprovalCardFactFields,
  }),
);
export type RuntimeApprovalRequest = z.infer<
  typeof runtimeApprovalRequestSchema
>;

/**
 * Reasoning effort on the wire is a free-form string. Each harness advertises
 * its model's selectable levels via `supportedReasoningEfforts` on the
 * model-list response (sourced from the provider SDK at list time), and
 * adapters validate the chosen value at their own SDK boundary. Keeping the
 * wire open lets new provider levels (e.g. `"minimal"`, `"none"`,
 * `"extra-high"`) flow through without a protocol bump.
 *
 * `null` is reserved for non-reasoning models that bypass reasoning entirely
 * and is distinct from an explicit `"none"` level a provider may expose as a
 * selectable variant.
 */
export const runtimeReasoningEffortSchema = lazySchema(() =>
  z.string().nullable(),
);
export type RuntimeReasoningEffort = z.infer<
  typeof runtimeReasoningEffortSchema
>;

export const runtimeSlashInvocationSchema = lazySchema(() =>
  z.object({
    kind: z.enum(["slash-command", "skill"]),
    name: z.string(),
    arguments: z.string(),
    path: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).default({}),
  }),
);
export type RuntimeSlashInvocation = z.infer<
  typeof runtimeSlashInvocationSchema
>;

export const runtimeSkillInvocationSchema = lazySchema(() =>
  z.object({
    name: z.string(),
    path: z.string().nullable(),
    metadata: z.record(z.string(), z.unknown()).default({}),
  }),
);
export type RuntimeSkillInvocation = z.infer<
  typeof runtimeSkillInvocationSchema
>;

export const runtimeAgentRunInputSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    prompt: z.string(),
    contextPrelude: z.string().nullable().default(null),
    sessionId: z.string().nullable().default(null),
    // Concrete model slug the run executes; resolved upstream (the renderer/
    // caller always selects a real model - there is no "use the harness default"
    // sentinel anymore).
    model: z.string().min(1),
    reasoningEffort: runtimeReasoningEffortSchema.default(null),
    serviceTier: z.string().nullable().default(null),
    ultracode: z.boolean().default(false),
    imageAttachments: z.array(runtimeImageAttachmentSchema).default([]),
    permissionMode: runtimePermissionModeSchema,
    // Live provider launch/workspace payload for this turn. This must be derived
    // from the current visible binding, not copied from session history.
    providerWorkspace: providerWorkspaceSchema,
    systemPrompt: z.string().nullable().default(null),
    slashInvocation: runtimeSlashInvocationSchema.nullable().default(null),
    // Skills selected as inline composer modifiers. Optional preserves runtime
    // compatibility with callers created before multi-skill composer support.
    skillInvocations: z.array(runtimeSkillInvocationSchema).optional(),
    // Billing/account context for the turn, sourced from the turn-bearing frame's
    // `accountContext` (a global app-wide selection), not from per-chat
    // `chatRunSettings`. The Traycer harness threads this to its per-user
    // OpenCode server so the inference call bills the right account; other
    // harnesses ignore it.
    accountContext: accountContextSchema.default(DEFAULT_ACCOUNT_CONTEXT),
    // Which of the harness's logged-in profiles (subscriptions) to spawn this
    // turn's adapter with (resolved to a config-dir env override by the host's
    // ProfileResolver). `null` = the ambient/host login. Distinct from
    // `accountContext`, which selects Traycer's own billing org, not a
    // provider-CLI login. See the multi-profile decision log.
    profileId: z.string().nullable().default(null),
  }),
);
export type RuntimeAgentRunInput = z.infer<typeof runtimeAgentRunInputSchema>;

export const runtimeTodoStatusSchema = lazySchema(() =>
  z.enum(["pending", "in_progress", "completed", "cancelled"]),
);
export type RuntimeTodoStatus = z.infer<typeof runtimeTodoStatusSchema>;

export const runtimeTodoItemSchema = lazySchema(() =>
  z.object({
    id: z.string().optional(),
    text: z.string(),
    status: runtimeTodoStatusSchema,
    priority: z.string().optional(),
    activeForm: z.string().optional(),
  }),
);
export type RuntimeTodoItem = z.infer<typeof runtimeTodoItemSchema>;

export const runtimePlanStatusSchema = lazySchema(() =>
  z.enum([
    "drafting",
    "ready",
    "awaiting_approval",
    "approved",
    "rejected",
    "superseded",
  ]),
);
export type RuntimePlanStatus = z.infer<typeof runtimePlanStatusSchema>;

export const runtimePlanSourceSchema = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchema,
    sessionId: z.string().nullable(),
    turnId: z.string().nullable(),
    kind: z.string(),
  }),
);
export type RuntimePlanSource = z.infer<typeof runtimePlanSourceSchema>;

// Wire-freeze copy for the released `chat.subscribe@1.0–1.5` blockDelta frames.
// Every `plan.*` event embeds the plan's originating harness, so this shares the
// same exposure as `runtimeSessionInfoSchemaPreReasonix`. Hand-frozen, not
// derived from the live shape.
const runtimePlanSourceSchemaPreReasonix = lazySchema(() =>
  z.object({
    harnessId: guiHarnessIdSchemaPreReasonix,
    sessionId: z.string().nullable(),
    turnId: z.string().nullable(),
    kind: z.string(),
  }),
);

export const runtimePlanStepSchema = lazySchema(() =>
  z.object({
    id: z.string().nullable(),
    text: z.string(),
    status: runtimeTodoStatusSchema,
    activeForm: z.string().nullable(),
  }),
);
export type RuntimePlanStep = z.infer<typeof runtimePlanStepSchema>;

export const runtimePlanActionSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    label: z.string(),
    decision: z.enum(["approve", "reject", "dismiss"]),
    variant: z.enum(["primary", "secondary", "danger"]),
  }),
);
export type RuntimePlanAction = z.infer<typeof runtimePlanActionSchema>;

export const runtimePlanContentRefSchema = lazySchema(() =>
  z.object({
    kind: z.literal("plan_content"),
    hash: z.string(),
  }),
);
export type RuntimePlanContentRef = z.infer<typeof runtimePlanContentRefSchema>;

// Interview option/question/answer shapes are shared with the persistence
// layer - see `interviewQuestionOptionSchema`, `interviewQuestionSchema`,
// `interviewAnswerSchema` in `protocol/persistence/epic/schemas.ts`. The
// runtime aliases re-export those schemas/types so wire frames and stored
// chat history use one canonical shape (nullable string fields, not
// optional). Producers must emit `null` for absent values.
export const runtimeInterviewQuestionOptionSchema =
  interviewQuestionOptionSchema;
export type RuntimeInterviewQuestionOption = z.infer<
  typeof runtimeInterviewQuestionOptionSchema
>;

export const runtimeInterviewQuestionSchema = interviewQuestionSchema;
export type RuntimeInterviewQuestion = z.infer<
  typeof runtimeInterviewQuestionSchema
>;

// Wire-freeze alias of the question shape from before `allowsCustomAnswer`.
// Bound to every `chat.subscribe` line through `@1.6`, matching the answer-side
// freeze directly above; `@1.7`+ observe the field.
//
// The question shape is shared with persistence on purpose (see the comment
// above), which is exactly why it needs an alias here: a field added for the
// current line otherwise reaches all ten released server-frame surfaces at
// once, including `@1.0`.
export const runtimeInterviewQuestionSchemaPreCustomAnswer =
  interviewQuestionSchemaPreCustomAnswer;

export const runtimeInterviewAnswerSchema = interviewAnswerSchema;
export type RuntimeInterviewAnswer = z.infer<
  typeof runtimeInterviewAnswerSchema
>;

// Wire-freeze alias of the answer shape from before selection evidence
// existed. Bound to every `chat.subscribe` line through `@1.6` - both on the
// frames that carry answers directly (`interviewAnswered`, the
// `interviewAnswer` client action) and inside the frozen `blockDelta` event
// unions below.
export const runtimeInterviewAnswerSchemaPreSettlement =
  interviewAnswerSchemaPreSettlement;

const baseRuntimeEventFields = {
  blockId: lazySchema(() => z.string()),
  timestamp: lazySchema(() => z.number()),
  // Owner of this event for nested rendering. When set, the produced block is
  // a CHILD of the block with this id (currently: a subagent's own tool_call /
  // file_change activity nests under its `subagent.*` block, keyed by the
  // subagent's task id). Absent/null for top-level (main-agent) activity.
  parentBlockId: lazySchema(() => z.string().nullish()),
} as const;

/** The text delta `chat.subscribe@1.13` through `@1.70` ship. */
export const textDeltaEventSchemaPreOutsideConversations = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("text.delta"),
    delta: z.string(),
    browserSession: browserSessionReferenceSchema.optional(),
  }),
);
export const textDeltaEventSchema = lazySchema(() =>
  textDeltaEventSchemaPreOutsideConversations.extend({
    /** The outside message this text answers. One delta of a block is enough. */
    answersEvent: answersEventSchema.optional().catch(undefined),
  }),
);
export type TextDeltaEvent = z.infer<typeof textDeltaEventSchema>;

// Wire-freeze copy from before browser-session references. Released
// `chat.subscribe` lines must not follow the live text delta shape: adding this
// optional field to the shared schema would change every frozen blockDelta
// JSON schema at once. The current line uses `textDeltaEventSchema` above.
const textDeltaEventSchemaPreBrowser = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("text.delta"),
    delta: z.string(),
  }),
);

export const textCompletedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("text.completed"),
  }),
);
export type TextCompletedEvent = z.infer<typeof textCompletedEventSchema>;

export const reasoningDeltaEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("reasoning.delta"),
    delta: z.string(),
  }),
);
export type ReasoningDeltaEvent = z.infer<typeof reasoningDeltaEventSchema>;

export const reasoningCompletedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("reasoning.completed"),
  }),
);
export type ReasoningCompletedEvent = z.infer<
  typeof reasoningCompletedEventSchema
>;

export const toolCallStartedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.started"),
    toolName: z.string(),
    input: z.unknown().optional(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    // Explicit call/task start time. Optional so older emitters remain valid; the
    // accumulator falls back to the event timestamp when absent.
    startedAt: z.number().optional(),
    // True when this call gets a durable "background card" treatment: a
    // backgrounded command/Monitor (Bash with `run_in_background`, or the
    // Monitor tool), or a ScheduleWakeup call. Stamped at started so the
    // persistent block marker is set before any terminal path - this is
    // broader than the Bash/Monitor/subagent background-task FSM (ScheduleWakeup
    // is not part of that FSM), it only governs whether the card stays promoted.
    backgroundTask: z.boolean().optional(),
  }),
);
export type ToolCallStartedEvent = z.infer<typeof toolCallStartedEventSchema>;

export const toolCallCompletedEventSchemaPreSandboxSetupProposal = lazySchema(
  () =>
    z.object({
      ...baseRuntimeEventFields,
      type: z.literal("tool_call.completed"),
      toolName: z.string(),
      agentMessageSend: agentMessageSendSchema.nullable().default(null),
      // The shell a `traycer_run_shell` call created. Carried on COMPLETION rather
      // than on `started` because the id does not exist until the host has minted
      // it - the call's input names a command to run, not a shell that already is.
      // Optional rather than defaulted, like `backgroundOutput` beside it: most
      // adapters have no opinion about shells and omit it, and an omission must
      // read as "nothing to say" rather than as "definitely not a shell", so a
      // re-completion cannot erase what a first one established. See
      // `toolCallManagedCommandSchema`.
      managedCommand: toolCallManagedCommandSchemaPreRemoteShell
        .nullable()
        .optional(),
      // Where a `traycer_send_message` call landed in the receiver's transcript.
      // Carried on COMPLETION for the same reason as `managedCommand`: the host
      // mints the receipt while serving the call, and the tool result is the only
      // place it is observable. Optional rather than defaulted for the same reason
      // too - an omission is "nothing to say", not "no receipt". See
      // `agentMessageReceiptSchema`.
      agentMessageReceipt: agentMessageReceiptSchema.nullable().optional(),
      // Where a cross-host send stands when the call completes - `queued`, read
      // off the call's queued result (`chat.subscribe@1.29`; see
      // `agentMessageDeliverySchema`). Optional rather than defaulted, like the
      // receipt beside it: an omission is "nothing to say", so a re-completion
      // cannot erase a stamp the first completion carried. Not on the
      // hand-frozen `toolCallCompletedEventSchemaPreDelivery` below.
      agentMessageDelivery: agentMessageDeliverySchema.nullable().optional(),
      // The post a bot's send wrote, host-stamped like `artifact` below. See
      // `botSendReceiptSchema`.
      botSendReceipt: botSendReceiptSchema.nullable().optional(),
      backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
      // For detached background command/Monitor completion, this is the SDK task's
      // own start time from BackgroundItem, not the short foreground spawn call.
      backgroundStartedAt: z.number().optional(),
      // Reinforces the persistent background marker at terminal (the runtime now
      // knows for certain this was a backgrounded task). Optional/preserved.
      backgroundTask: z.boolean().optional(),
      // Images this call produced (`chat.subscribe@1.6`). The accumulator stamps
      // this explicitly in both completion branches (started-then-completed and
      // completion-without-start) so a persisted block always carries the same
      // shape the live broadcast did. Defaulted so an old emitter that never
      // sends this reproduces today's shipped (image-free) behavior.
      imageResults: z.array(imageGenerationResultSchema).default([]),
      // Host-stamped artifact and MCP App results. Optional, like managedCommand:
      // adapters omit them, and a re-completion must not erase an earlier stamp.
      // The frozen copies below keep each stamp off older stream lines.
      artifact: toolCallArtifactStampSchema.nullable().optional(),
      mcpApp: toolCallMcpAppStampSchema.nullable().optional(),
    }),
);
/** The completed event `chat.subscribe@1.48` and `@1.49` ship: no sandbox created stamp, no quoted person message. */
export const toolCallCompletedEventSchemaPreSandbox = lazySchema(() =>
  toolCallCompletedEventSchemaPreSandboxSetupProposal.extend({
    sandboxSetupProposal: toolCallSandboxSetupProposalStampSchema.optional(),
  }),
);
/** Tool-call completion on `chat.subscribe@1.50`: the shell stamp before it named a host, and no quoted person message. */
export const toolCallCompletedEventSchemaPreRemoteShell = lazySchema(() =>
  toolCallCompletedEventSchemaPreSandbox.extend({
    sandbox: toolCallSandboxCreatedSchema.nullable().optional(),
  }),
);
/** Tool-call completion on `chat.subscribe@1.51`: the shell stamp names its host, and no quoted person message. */
export const toolCallCompletedEventSchemaPreQuotedPerson = lazySchema(() =>
  toolCallCompletedEventSchemaPreRemoteShell.extend({
    managedCommand: toolCallManagedCommandSchema.nullable().optional(),
  }),
);
/** Tool-call completion on `chat.subscribe@1.52`: the quoted person message, and no reaction stamp. */
export const toolCallCompletedEventSchemaPrePersonReaction = lazySchema(() =>
  toolCallCompletedEventSchemaPreQuotedPerson.extend({
    // The person's message a send to them answers, host-stamped like
    // `artifact` (`chat.subscribe@1.52`). Optional for the same reason.
    quotedPersonMessage: toolCallQuotedPersonMessageSchema.optional(),
  }),
);
export const toolCallCompletedEventSchemaPreExternalReply = lazySchema(() =>
  toolCallCompletedEventSchemaPrePersonReaction.extend({
    // The bot's reaction this call made, host-stamped on an accepted
    // `traycer_react` (`chat.subscribe@1.53`). Optional for the same reason.
    personReaction: toolCallPersonReactionSchema.optional(),
  }),
);
export const toolCallCompletedEventSchemaPreConnectorProposal = lazySchema(() =>
  toolCallCompletedEventSchemaPreExternalReply.extend({
    externalReply: externalReplyStampSchema.optional(),
  }),
);
/** Tool-call completion on `chat.subscribe@1.58`: the connector proposal, and no next steps. */
export const toolCallCompletedEventSchemaPreNextSteps = lazySchema(() =>
  toolCallCompletedEventSchemaPreConnectorProposal.extend({
    connectorProposal: connectorProposalStampSchema.optional(),
  }),
);
/** Tool-call completion on `chat.subscribe@1.59` and `@1.60`: the next steps, and no skill change. */
export const toolCallCompletedEventSchemaPreSkillChange = lazySchema(() =>
  toolCallCompletedEventSchemaPreNextSteps.extend({
    // The next steps a send to the person offers, host-stamped on an accepted
    // `traycer_reply` (`chat.subscribe@1.59`). Optional for the same reason
    // as `quotedPersonMessage`.
    nextSteps: toolCallNextStepsSchema.optional(),
  }),
);
export const toolCallCompletedEventSchemaPreTriggerProposal = lazySchema(() =>
  toolCallCompletedEventSchemaPreSkillChange.extend({
    // The skill change an agent made, host-stamped on a card the host writes
    // itself (`chat.subscribe@1.61`). Optional for the same reason as
    // `quotedPersonMessage`.
    skillChange: toolCallSkillChangeSchema.optional(),
  }),
);

export const toolCallCompletedEventSchemaPreDeferredTriggerProposal =
  lazySchema(() =>
    toolCallCompletedEventSchemaPreTriggerProposal.extend({
      triggerProposal: triggerProposalStampSchema.optional(),
    }),
  );

/** Tool-call completion on `chat.subscribe@1.68` through `@1.70`: no webhook card, and nothing of a conversation outside Traycer beyond the reply stamp. */
export const toolCallCompletedEventSchemaPreOutsideConversations = lazySchema(
  () =>
    toolCallCompletedEventSchemaPreDeferredTriggerProposal
      .extend({
        deferredTriggerProposal: deferredTriggerProposalStampSchema.optional(),
      })
      .refine(
        (value) =>
          value.deferredTriggerProposal === undefined ||
          canCarryDeferredTrigger(value),
        "Expected a standalone deferred trigger proposal",
      ),
);

export const toolCallCompletedEventSchemaV174 = lazySchema(() =>
  toolCallCompletedEventSchemaPreDeferredTriggerProposal
    .extend({
      deferredTriggerProposal: deferredTriggerProposalStampSchema.optional(),
      // What the call did in a conversation outside Traycer, host-stamped
      // (`chat.subscribe@1.74`). Optional for the same reason as
      // `quotedPersonMessage`.
      connectorPost: connectorPostStampSchema.optional().catch(undefined),
      connectorLine: connectorLineSchema.optional().catch(undefined),
      answersEvent: answersEventSchema.optional().catch(undefined),
      // The webhook this host-written card is about (`chat.subscribe@1.74`).
      webhook: webhookStampSchema.optional(),
    })
    .refine(
      (value) =>
        value.deferredTriggerProposal === undefined ||
        canCarryDeferredTrigger(value),
      "Expected a standalone deferred trigger proposal",
    ),
);
export const toolCallCompletedEventSchema = lazySchema(() =>
  toolCallCompletedEventSchemaV174.safeExtend({
    reading: z.enum(["must_read", "skippable"]).optional().catch(undefined),
  }),
);
// Frozen through chat.subscribe@1.30.
export const toolCallCompletedEventSchemaPreArtifact = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.completed"),
    toolName: z.string(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .optional(),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().optional(),
    backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
    backgroundStartedAt: z.number().optional(),
    backgroundTask: z.boolean().optional(),
    imageResults: z.array(imageGenerationResultSchema).default([]),
    agentMessageDelivery: agentMessageDeliverySchema.nullable().optional(),
    mcpApp: toolCallMcpAppStampSchema.nullable().optional(),
  }),
);
export type ToolCallCompletedEvent = z.infer<
  typeof toolCallCompletedEventSchema
>;

// Wire-freeze copy of `toolCallCompletedEventSchema` as the stream lines
// bound to `openRuntimeEventSchemaPreNotApplied` (from `chat.subscribe@1.31`)
// ship it: the live event without the `botSendReceipt` stamp. Hand-frozen,
// NOT derived from the live shape; keys keep the live order.
export const toolCallCompletedEventSchemaPreBotSendReceipt = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.completed"),
    toolName: z.string(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .optional(),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().optional(),
    agentMessageDelivery: agentMessageDeliverySchema.nullable().optional(),
    backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
    backgroundStartedAt: z.number().optional(),
    backgroundTask: z.boolean().optional(),
    imageResults: z.array(imageGenerationResultSchema).default([]),
    artifact: toolCallArtifactStampSchema.nullable().optional(),
    mcpApp: toolCallMcpAppStampSchema.nullable().optional(),
  }),
);

// Wire-freeze copy of `toolCallCompletedEventSchema` as `chat.subscribe@1.23`
// through `@1.28` ship it: the live event without the `agentMessageDelivery`
// stamp `1.29` added. Bound by the runtime-event union those lines decode.
// Hand-frozen, NOT derived from the live shape.
export const toolCallCompletedEventSchemaPreDelivery = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.completed"),
    toolName: z.string(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .optional(),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().optional(),
    backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
    backgroundStartedAt: z.number().optional(),
    backgroundTask: z.boolean().optional(),
    imageResults: z.array(imageGenerationResultSchema).default([]),
    mcpApp: toolCallMcpAppStampSchema.nullable().optional(),
  }),
);

// Wire-freeze copy of `toolCallCompletedEventSchema` as every `chat.subscribe`
// line from `@1.7` to `@1.21` ships it: the live event without the `mcpApp`
// stamp `1.23` added. Bound by every runtime-event union that used to reference
// the live event. Hand-frozen, NOT derived from the live shape.
export const toolCallCompletedEventSchemaPreMcpApp = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.completed"),
    toolName: z.string(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .optional(),
    agentMessageReceipt: agentMessageReceiptSchema.nullable().optional(),
    backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
    backgroundStartedAt: z.number().optional(),
    backgroundTask: z.boolean().optional(),
    imageResults: z.array(imageGenerationResultSchema).default([]),
  }),
);

// Wire-freeze copy of `toolCallCompletedEventSchema` as `chat.subscribe@1.6`
// shipped it in `host-v1.2.0`: image results present, `agentMessageReceipt`
// absent. Bound to `@1.6`'s `blockDelta` frame via
// `runtimeEventSchemaPreSettlement`. Hand-frozen, NOT derived from the live
// shape.
export const toolCallCompletedEventSchemaPreReceipt = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.completed"),
    toolName: z.string(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    managedCommand: toolCallManagedCommandSchemaPreRemoteShell
      .nullable()
      .optional(),
    backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
    backgroundStartedAt: z.number().optional(),
    backgroundTask: z.boolean().optional(),
    imageResults: z.array(imageGenerationResultSchema).default([]),
  }),
);

// Wire-freeze copy of `toolCallCompletedEventSchema` from before
// `imageResults` existed. Bound (via `runtimeEventSchemaPreImage` /
// `runtimeEventSchemaV12PreInReplyTo`) to every released `chat.subscribe`
// minor so those lines can never observe image data. Hand-frozen, NOT
// derived from the live shape.
export const toolCallCompletedEventSchemaPreImage = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.completed"),
    toolName: z.string(),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
    backgroundStartedAt: z.number().optional(),
    backgroundTask: z.boolean().optional(),
  }),
);

export const toolCallErroredEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.errored"),
    toolName: z.string(),
    error: z.string(),
    // Distinguishes an explicit stop (deadline-killed Monitor, user-stopped
    // command) from a genuine failure. Optional/defaulted: an old emitter that
    // never sends this reproduces today's shipped behavior exactly - every
    // terminal failure rendered as a plain error.
    terminationReason: z.enum(["error", "stopped"]).default("error"),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    // The post a bot's send wrote before the call failed after it, stamped
    // as on completion. See `botSendReceiptSchema`.
    botSendReceipt: botSendReceiptSchema.nullable().optional(),
    backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
    // For detached background command/Monitor failure/stop, this is the SDK
    // task's own start time from BackgroundItem when available.
    backgroundStartedAt: z.number().optional(),
    // Reinforces the persistent background marker at terminal. Optional/preserved.
    backgroundTask: z.boolean().optional(),
  }),
);
export type ToolCallErroredEvent = z.infer<typeof toolCallErroredEventSchema>;

// Wire-freeze copy of `toolCallErroredEventSchema` as every `chat.subscribe`
// line through `@1.36` ships it: the live event without the `botSendReceipt`
// stamp. Bound by every frozen runtime-event union. Hand-frozen, NOT derived
// from the live shape.
export const toolCallErroredEventSchemaPreBotSendReceipt = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.errored"),
    toolName: z.string(),
    error: z.string(),
    terminationReason: z.enum(["error", "stopped"]).default("error"),
    agentMessageSend: agentMessageSendSchema.nullable().default(null),
    backgroundOutput: backgroundTaskOutputSchema.nullable().optional(),
    backgroundStartedAt: z.number().optional(),
    backgroundTask: z.boolean().optional(),
  }),
);

/**
 * Intermediate human progress line for an in-flight tool call (e.g. a long MCP
 * call reporting "Fetched 3/10 pages"). Replace-latest: the accumulator keeps
 * only the most recent `update` on the owning `tool_call` block and never
 * advances its `timestamp`, so the GUI's elapsed heartbeat stays anchored to
 * the tool's start. NOT a streaming log - carrying growing content here would
 * reintroduce the message-store memory blow-up that deferred streaming stdout.
 * `blockId` is the `tool_call` block; `parentBlockId` nests it under a subagent.
 */
export const toolCallProgressEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("tool_call.progress"),
    update: z.string(),
  }),
);
export type ToolCallProgressEvent = z.infer<typeof toolCallProgressEventSchema>;

// Wire-freeze copy of `approval.requested` as every `chat.subscribe` line
// through `@1.18` ships it: before the card's display facts, `cautious` and
// `ruleForced` (`1.20`). Every frozen runtime-event union below binds this
// copy; only the live union reaches the widened event. Hand-frozen, not
// derived from the live shape.
export const approvalRequestedEventSchemaPreDisplayFacts = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("approval.requested"),
    toolName: z.string(),
    description: z.string(),
    input: z.unknown().optional(),
  }),
);

// Live (`chat.subscribe@1.20`): the frozen event plus the card's facts and
// `ruleForced`.
export const approvalRequestedEventSchema = lazySchema(() =>
  approvalRequestedEventSchemaPreDisplayFacts.extend({
    ...runtimeApprovalCardFactFields,
    /**
     * The provider requires this prompt to go to a person: Claude's matched
     * ask rule or Copilot's managed-approval marker.
     *
     * Rides the EVENT, not the request, and on the event only: the adapter has
     * the requirement when it builds the event, before it calls the approval
     * handler, and the host's event classifier must learn from the event itself
     * that this ask may not be parked for a judge - the callback and the event
     * race, and a fact carried only by the callback loses whenever the event
     * wins. Optional: absent means no requirement was reported.
     *
     * A live-only key on a frame clients also receive, so it joins the `1.20`
     * strip list like the two fields above.
     */
    ruleForced: z.boolean().optional(),
  }),
);
export type ApprovalRequestedEvent = z.infer<
  typeof approvalRequestedEventSchema
>;

export const approvalResolvedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("approval.resolved"),
    decision: runtimeApprovalDecisionSchema,
  }),
);
export type ApprovalResolvedEvent = z.infer<typeof approvalResolvedEventSchema>;

export const todoUpdatedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("todo.updated"),
    items: z.array(runtimeTodoItemSchema),
  }),
);
export type TodoUpdatedEvent = z.infer<typeof todoUpdatedEventSchema>;

export const planDeltaEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("plan.delta"),
    planId: z.string(),
    source: runtimePlanSourceSchema,
    delta: z.string(),
  }),
);
export type PlanDeltaEvent = z.infer<typeof planDeltaEventSchema>;

export const planUpdatedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("plan.updated"),
    planId: z.string(),
    source: runtimePlanSourceSchema,
    planStatus: runtimePlanStatusSchema.default("drafting"),
    title: z.string().nullable().default(null),
    summary: z.string().nullable().default(null),
    markdownPreview: z.string().default(""),
    fullContentRef: runtimePlanContentRefSchema.nullable().default(null),
    steps: z.array(runtimePlanStepSchema).default([]),
    actions: z.array(runtimePlanActionSchema).default([]),
    approvalId: z.string().nullable().default(null),
    supersededByPlanId: z.string().nullable().default(null),
    metadata: z.record(z.string(), z.unknown()).nullable().default(null),
  }),
);
export type PlanUpdatedEvent = z.infer<typeof planUpdatedEventSchema>;

export const runtimePlanCompletionStatusSchema = lazySchema(() =>
  z.enum(["ready", "awaiting_approval"]),
);
export type RuntimePlanCompletionStatus = z.infer<
  typeof runtimePlanCompletionStatusSchema
>;

export const planCompletedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("plan.completed"),
    planId: z.string(),
    source: runtimePlanSourceSchema,
    planStatus: runtimePlanCompletionStatusSchema.default("ready"),
    markdownPreview: z.string().nullable().default(null),
    fullContentRef: runtimePlanContentRefSchema.nullable().default(null),
    actions: z.array(runtimePlanActionSchema).default([]),
    approvalId: z.string().nullable().default(null),
  }),
);
export type PlanCompletedEvent = z.infer<typeof planCompletedEventSchema>;

// Wire-freeze copies of the three `plan.*` events with `source` pinned to the
// pre-Reasonix harness enum, bound to the released `chat.subscribe@1.0–1.5`
// blockDelta frames. Only `source` differs from the live shapes above; every
// other field (and every default) is reproduced verbatim so the frozen line
// keeps parsing exactly what it shipped with.
const planDeltaEventSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("plan.delta"),
    planId: z.string(),
    source: runtimePlanSourceSchemaPreReasonix,
    delta: z.string(),
  }),
);

const planUpdatedEventSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("plan.updated"),
    planId: z.string(),
    source: runtimePlanSourceSchemaPreReasonix,
    planStatus: runtimePlanStatusSchema.default("drafting"),
    title: z.string().nullable().default(null),
    summary: z.string().nullable().default(null),
    markdownPreview: z.string().default(""),
    fullContentRef: runtimePlanContentRefSchema.nullable().default(null),
    steps: z.array(runtimePlanStepSchema).default([]),
    actions: z.array(runtimePlanActionSchema).default([]),
    approvalId: z.string().nullable().default(null),
    supersededByPlanId: z.string().nullable().default(null),
    metadata: z.record(z.string(), z.unknown()).nullable().default(null),
  }),
);

const planCompletedEventSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("plan.completed"),
    planId: z.string(),
    source: runtimePlanSourceSchemaPreReasonix,
    planStatus: runtimePlanCompletionStatusSchema.default("ready"),
    markdownPreview: z.string().nullable().default(null),
    fullContentRef: runtimePlanContentRefSchema.nullable().default(null),
    actions: z.array(runtimePlanActionSchema).default([]),
    approvalId: z.string().nullable().default(null),
  }),
);

export const compactionStartedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("compaction.started"),
    trigger: z.enum(["auto", "manual"]).optional(),
    preTokens: z.number().optional(),
    summary: z.string().optional(),
  }),
);
export type CompactionStartedEvent = z.infer<
  typeof compactionStartedEventSchema
>;

export const compactionCompletedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("compaction.completed"),
    trigger: z.enum(["auto", "manual"]).optional(),
    preTokens: z.number().optional(),
    postTokens: z.number().optional(),
    durationMs: z.number().optional(),
    summary: z.string().optional(),
  }),
);
export type CompactionCompletedEvent = z.infer<
  typeof compactionCompletedEventSchema
>;

/** The errored compaction event shipped through chat.subscribe 1.35. */
export const compactionErroredEventSchemaPreNotApplied = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("compaction.errored"),
    trigger: z.enum(["auto", "manual"]).optional(),
    preTokens: z.number().optional(),
    error: z.string(),
  }),
);

export const compactionErroredEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("compaction.errored"),
    trigger: z.enum(["auto", "manual"]).optional(),
    preTokens: z.number().optional(),
    error: z.string(),
    notApplied: z.boolean().optional(),
  }),
);
export type CompactionErroredEvent = z.infer<
  typeof compactionErroredEventSchema
>;

export const chatQueueSteerModeSchema = lazySchema(() =>
  z.enum(["safe_point", "interrupt_restart"]),
);
export type ChatQueueSteerMode = z.infer<typeof chatQueueSteerModeSchema>;

export const steerSubmittedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("steer.submitted"),
    queueItemId: z.string(),
    messageId: z.string(),
    content: jsonContentSchema,
    mode: chatQueueSteerModeSchema.default("safe_point"),
    // Who authored the steered message, carried onto the `steer` content block by
    // the shared accumulator. The steered USER row (`messageId`) is the primary
    // record, but it and the block have asymmetric durability - so a renderer that
    // sees only the block must still be able to tell an agent-to-agent message
    // from a human one. Additive + nullable: a host that predates this field sends
    // no sender, the block's stays `null`, and the fallback renders a plain user
    // row exactly as before.
    sender: userMessageSenderSchema.nullable().default(null),
  }),
);
export type SteerSubmittedEvent = z.infer<typeof steerSubmittedEventSchema>;

// Wire-freeze copy with the `sender` swapped for its pre-`inReplyTo` freeze,
// bound (via the frozen runtime unions below) to the `blockDelta` frame on the
// released `chat.subscribe@1.0–1.3` lines so those lines strip `inReplyTo` from
// a steer sender too. Hand-frozen; see `agentSenderSchemaPreInReplyTo`.
export const steerSubmittedEventSchemaPreInReplyTo = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("steer.submitted"),
    queueItemId: z.string(),
    messageId: z.string(),
    content: jsonContentSchema,
    mode: chatQueueSteerModeSchema.default("safe_point"),
    // Pre-Reasonix pin: this copy is bound only to released `1.0–1.3`, so it
    // carries the enum freeze as well as the `inReplyTo` freeze.
    sender: userMessageSenderSchemaPreInReplyTo.nullable().default(null),
  }),
);

// Wire-freeze copy for released `chat.subscribe@1.4`/`@1.5`: those lines shipped
// after `inReplyTo`, so the steer sender keeps that field and freezes only the
// harness enum. Hand-frozen; see `agentSenderSchemaPreReasonix`.
const steerSubmittedEventSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("steer.submitted"),
    queueItemId: z.string(),
    messageId: z.string(),
    content: jsonContentSchema,
    mode: chatQueueSteerModeSchema.default("safe_point"),
    sender: userMessageSenderSchemaPreReasonix.nullable().default(null),
  }),
);

/** The question `chat.subscribe@1.7` through `@1.70` ship. */
export const interviewRequestedEventSchemaPreOutsideConversations = lazySchema(
  () =>
    z.object({
      ...baseRuntimeEventFields,
      type: z.literal("interview.requested"),
      toolName: z.string(),
      title: z.string().optional(),
      description: z.string().optional(),
      questions: z.array(runtimeInterviewQuestionSchema),
      input: z.unknown().optional(),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
);
export const interviewRequestedEventSchema = lazySchema(() =>
  interviewRequestedEventSchemaPreOutsideConversations.extend({
    /** The outside message this question is about. */
    answersEvent: answersEventSchema.optional().catch(undefined),
  }),
);
export type InterviewRequestedEvent = z.infer<
  typeof interviewRequestedEventSchema
>;

// Wire-freeze copy of `interview.requested` from before `allowsCustomAnswer`,
// carrying the frozen question shape. Bound to every `chat.subscribe` line
// through `@1.6` via the frozen `blockDelta` unions below - the questions-side
// counterpart to `interviewResolvedEventSchemaPreSettlement`, which freezes
// answers across exactly the same lines.
//
// Hand-frozen field-for-field rather than spread from the live event, matching
// the convention the frozen unions below already state: the freeze must not
// silently absorb a later field.
export const interviewRequestedEventSchemaPreCustomAnswer = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("interview.requested"),
    toolName: z.string(),
    title: z.string().optional(),
    description: z.string().optional(),
    questions: z.array(runtimeInterviewQuestionSchemaPreCustomAnswer),
    input: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
);

export const interviewResolvedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("interview.resolved"),
    answers: z.array(runtimeInterviewAnswerSchema),
    output: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
);
export type InterviewResolvedEvent = z.infer<
  typeof interviewResolvedEventSchema
>;

// Wire-freeze copy of `interview.resolved` from before answers carried
// selection evidence. Bound to the `blockDelta` frame on every
// `chat.subscribe` line through `@1.6` via the frozen unions below.
// Hand-frozen field-for-field; NOT derived from the live shape.
export const interviewResolvedEventSchemaPreSettlement = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("interview.resolved"),
    answers: z.array(runtimeInterviewAnswerSchemaPreSettlement),
    output: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
);

export const interviewErroredEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("interview.errored"),
    error: z.string(),
    output: z.unknown().optional(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  }),
);
export type InterviewErroredEvent = z.infer<typeof interviewErroredEventSchema>;

export const subAgentStartedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("subagent.started"),
    name: z.string(),
    task: z.string().optional(),
    // Agent role/type (e.g. "explorer"), shown as a distinct title segment.
    // Optional so harnesses without a role concept simply omit it.
    agentType: z.string().nullable().optional(),
    // The spawning tool_call block id, when the harness emits the spawn as a
    // standalone tool call (Claude). Lets the GUI suppress that duplicate tool row
    // in favor of the sub-agent card. Omitted by harnesses that emit no separate
    // spawn tool call (Codex `collabAgentToolCall`, OpenCode `task` part).
    spawnToolCallId: z.string().optional(),
  }),
);
export type SubAgentStartedEvent = z.infer<typeof subAgentStartedEventSchema>;

export const subAgentProgressEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("subagent.progress"),
    update: z.string(),
  }),
);
export type SubAgentProgressEvent = z.infer<typeof subAgentProgressEventSchema>;

export const subAgentCompletedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("subagent.completed"),
    // Defaulted to "completed" so an old emitter that never sends this
    // reproduces today's shipped (if imprecise) behavior exactly, rather than
    // failing to parse. Only an emitter that knows the real outcome sets this
    // explicitly to "failed"/"stopped".
    outcome: z.enum(["completed", "failed", "stopped"]).default("completed"),
    result: z.string().optional(),
  }),
);
export type SubAgentCompletedEvent = z.infer<
  typeof subAgentCompletedEventSchema
>;

/**
 * `workflow.*` mirrors the `subagent.*` triple above for a Workflow tool run
 * (a `/code-review`-style finder fleet). Inner `agent()` calls have no
 * individually addressable identity on the wire (see the detection findings) -
 * these events carry only the aggregate the host can observe: name/intent at
 * spawn, one activity milestone + fleet counts + tokens per progress tick, and
 * a terminal outcome. The accumulator dual-writes them onto a `subagent` block
 * (base fields = degradation, `workflowMeta` = the rich data) rather than a
 * distinct block type - see `persistence/epic/content-blocks.ts`.
 */
export const workflowStartedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("workflow.started"),
    name: z.string(),
    // `meta.description` extracted from the workflow script (best-effort,
    // never the raw script source). `null` on extraction failure.
    intent: z.string().nullable(),
    // The spawning `Workflow` tool_call block id - same suppression policy as
    // `subAgentStartedEventSchema.spawnToolCallId`.
    spawnToolCallId: z.string().optional(),
  }),
);
export type WorkflowStartedEvent = z.infer<typeof workflowStartedEventSchema>;

export const workflowProgressEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("workflow.progress"),
    // One new milestone (a phase transition or a label sighting), or `null`
    // when this tick only refreshes counts/tokens with no new milestone.
    activity: workflowActivityEntrySchema.nullable().default(null),
    // Latest known fleet counts / aggregate token usage. Absent/`null` ⇒
    // "unknown or unchanged this tick" - the accumulator preserves the prior
    // value rather than clearing it.
    agentsStarted: z.number().nullable().optional(),
    agentsFinished: z.number().nullable().optional(),
    totalTokens: z.number().nullable().optional(),
  }),
);
export type WorkflowProgressEvent = z.infer<typeof workflowProgressEventSchema>;

export const workflowCompletedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("workflow.completed"),
    // Defaulted "completed" for the same reason as `subAgentCompletedEventSchema.
    // outcome` - an emitter that never sets this reproduces a clean finish.
    outcome: z.enum(["completed", "failed", "stopped"]).default("completed"),
    result: z.string().optional(),
  }),
);
export type WorkflowCompletedEvent = z.infer<
  typeof workflowCompletedEventSchema
>;

/**
 * Upserts a durable provider-generated notice (Codex model reroute / safety
 * verification / buffering, and future equivalents) - see the tech plan.
 * `chat.subscribe@1.3`-only, like `workflow.*` above. The accumulator writes
 * this onto a compatibility-safe persisted `text` block (`text: fallbackText`
 * + `providerNotice` enrichment) rather than a new `ContentBlock.type`, so
 * older same-major readers still parse the chat - see
 * `persistence/epic/content-blocks.ts`'s `providerNotice` field. Repeated
 * events for the same `blockId` replace the rendered fields and fallback
 * text; this is NOT a content boundary (see
 * `completionEventsBeforeRuntimeEvent`), so an interleaved notice never
 * finalizes an active text/reasoning stream.
 */
export const providerNoticeUpsertEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("provider_notice.upsert"),
    harnessId: guiHarnessIdSchema,
    noticeKind: providerNoticeKindSchema,
    tone: providerNoticeToneSchema,
    status: z.enum(["streaming", "completed"]),
    title: z.string(),
    message: z.string().nullable(),
    details: z.array(providerNoticeDetailSchema),
    fallbackText: z.string().min(1),
    metadata: providerNoticeNormalizedMetadataSchema.nullable(),
  }),
);
export type ProviderNoticeUpsertEvent = z.infer<
  typeof providerNoticeUpsertEventSchema
>;

// Wire-freeze copy with `harnessId` pinned to the pre-Reasonix enum, bound to
// the released `chat.subscribe@1.0`/`@1.3`/`@1.4`/`@1.5`/`@1.6` blockDelta frames
// (`1.1`/`1.2` predate `provider_notice.upsert` entirely). Hand-frozen, not
// derived from the live shape.
//
// `noticeKind` carries a second, later freeze the name does not record: those
// lines shipped three kinds and strict-decode the value, so `harness_message`
// must never ride one. Freezing the schema is only half of it - the host also
// has to stop EMITTING the new kind to a pre-`1.7` peer, since nothing
// reparses an outgoing frame through this copy
// (`chat-frame-projection.ts`, `projectHarnessMessageNoticeForPreV17`).
const providerNoticeUpsertEventSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("provider_notice.upsert"),
    harnessId: guiHarnessIdSchemaPreReasonix,
    noticeKind: providerNoticeKindSchemaPreHarnessMessage,
    tone: providerNoticeToneSchema,
    status: z.enum(["streaming", "completed"]),
    title: z.string(),
    message: z.string().nullable(),
    details: z.array(providerNoticeDetailSchema),
    fallbackText: z.string().min(1),
    metadata: providerNoticeNormalizedMetadataSchema.nullable(),
  }),
);

// Wire-freeze copy bound to the `chat.subscribe@1.7`-`@1.9` blockDelta frames.
// Those minors ship the full event shape of their day and hold back exactly
// one thing here: the notice KIND enum, which grew the provider-fallback
// attribution arms on `1.10`. Unnumbered deliberately - it said "the two" and
// was stale at `fallback_settled`, then staler again when the move arms split
// into `fallback_applied` / `fallback_returned` / `fallback_return_blocked`,
// while the freeze below never had to move because it names a frozen SCHEMA
// rather than a list of kinds. Freezing the schema is again
// only half of it - `chat-frame-projection.ts` is what stops the host EMITTING
// a kind a negotiated line cannot decode, on live upserts, persisted snapshot
// bodies, and the windowed tail/range bodies alike.
const providerNoticeUpsertEventSchemaPreFallback = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("provider_notice.upsert"),
    harnessId: guiHarnessIdSchema,
    noticeKind: providerNoticeKindSchemaPreFallback,
    tone: providerNoticeToneSchema,
    status: z.enum(["streaming", "completed"]),
    title: z.string(),
    message: z.string().nullable(),
    details: z.array(providerNoticeDetailSchema),
    fallbackText: z.string().min(1),
    metadata: providerNoticeNormalizedMetadataSchema.nullable(),
  }),
);

export const fileChangeStartedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("file_change.started"),
    filePath: z.string(),
    operation: z.string(),
  }),
);
export type FileChangeStartedEvent = z.infer<
  typeof fileChangeStartedEventSchema
>;

// The `FileEditCoordinator` is the sole emitter of this event; adapters
// MUST NOT yield it directly.
export const fileChangeCompletedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("file_change.completed"),
    filePath: z.string(),
    operation: z.string(),
    diffSource: diffSourceSchema,
    // Content-addressed snapshot refs (see `fileChangeBlockSchema`); the
    // coordinator no longer ships the decoded before/after content over the wire.
    beforeHash: z.string().nullable(),
    afterHash: z.string().nullable(),
    additions: z.number(),
    deletions: z.number(),
    reason: fileEditReasonSchema,
  }),
);
export type FileChangeCompletedEvent = z.infer<
  typeof fileChangeCompletedEventSchema
>;

/**
 * A semantic artifact create / update / delete inferred from the agent's
 * filesystem actions during a turn and emitted by the chat session (NOT a
 * harness adapter). Replaces the raw `file_change` / bash noise for
 * artifact-root paths with one card. The GUI resolves live title / status /
 * tombstone from its projection; `title` is only a fallback for the short
 * delete window before the tombstone projects. `blockId` follows
 * `artifactOperationBlockId(actionId, index)` - indexed so one bash action
 * deleting N artifacts yields N distinct keys.
 */
export const artifactOperationEventSchemaPreHtml = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("artifact_operation"),
    operation: artifactOperationActionSchema,
    kind: EpicArtifactKindSchemaPreHtml,
    artifactId: z.string(),
    title: z.string().nullable().optional(),
    // Merged-change snapshot refs (first-before → last-after) so the card's diff
    // is available immediately, without waiting for the turn-end checkpoint.
    beforeHash: z.string().nullable().optional(),
    afterHash: z.string().nullable().optional(),
  }),
);
/** New artifact kinds require chat.subscribe 1.30. */
export const artifactOperationEventSchema = lazySchema(() =>
  artifactOperationEventSchemaPreHtml.extend({
    kind: getRecordSchema(commonRecordRegistry, "epic-artifact-kind", "latest"),
  }),
);
export type ArtifactOperationEvent = z.infer<
  typeof artifactOperationEventSchema
>;

export const commandStartedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("command.started"),
    command: z.string(),
    cwd: z.string().optional(),
    // True when the harness has promoted this command to a backgrounded one. A
    // harness that only learns this later (Codex decides at the parent turn's
    // end, by which time the card is already open) re-emits `command.started`
    // with the same `blockId` to stamp the marker - the accumulator updates the
    // open block in place rather than appending a second card.
    backgroundTask: z.boolean().optional(),
  }),
);
export type CommandStartedEvent = z.infer<typeof commandStartedEventSchema>;

export const commandCompletedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("command.completed"),
    command: z.string(),
    exitCode: z.number().optional(),
    // Present ONLY when the ending was abnormal: `"stopped"` when the host
    // terminated the command (an explicit stop, or a teardown kill), `"error"`
    // for a genuine failure. Absent on a clean exit - and absent from every
    // event an emitter that predates this field sends, which is exactly the
    // "nothing abnormal to report" reading.
    terminationReason: z.enum(["error", "stopped"]).optional(),
    // Reinforces the persistent background marker at terminal, so a card whose
    // promotion re-emit was lost still settles as a background card.
    backgroundTask: z.boolean().optional(),
  }),
);
export type CommandCompletedEvent = z.infer<typeof commandCompletedEventSchema>;

// Wire-freeze copies of the `command.*` events, hand-frozen at the shape the
// released `chat.subscribe@1.0–1.3` lines shipped - before `backgroundTask` and
// `terminationReason` existed. Bound (via the frozen runtime unions below) to
// those lines' `blockDelta` frame, so a background marker or a termination
// reason cannot reach a peer that negotiated a released minor.
export const commandStartedEventSchemaPreBackgroundTask = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("command.started"),
    command: z.string(),
    cwd: z.string().optional(),
  }),
);

export const commandCompletedEventSchemaPreBackgroundTask = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("command.completed"),
    command: z.string(),
    exitCode: z.number().optional(),
  }),
);

export const sessionCreatedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("session.created"),
    session: runtimeSessionInfoSchema,
  }),
);
export type SessionCreatedEvent = z.infer<typeof sessionCreatedEventSchema>;

export const sessionResumedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("session.resumed"),
    session: runtimeSessionInfoSchema,
  }),
);
export type SessionResumedEvent = z.infer<typeof sessionResumedEventSchema>;

// Wire-freeze copies of the two session-announcement events, bound to the
// released `chat.subscribe@1.0–1.5` blockDelta frames (see
// `runtimeSessionInfoSchemaPreReasonix`).
const sessionCreatedEventSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("session.created"),
    session: runtimeSessionInfoSchemaPreReasonix,
  }),
);

const sessionResumedEventSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("session.resumed"),
    session: runtimeSessionInfoSchemaPreReasonix,
  }),
);

export const turnStartedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("turn.started"),
    turnId: z.string(),
    /**
     * NAME of the environment variable whose credential authenticated this turn
     * (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`), or absent when the turn
     * ran on the profile the user signed into.
     *
     * A GROUND-TRUTH fact about the spawn, and the reason it rides turn-start
     * rather than being derived later: only the adapter, at the moment it builds
     * the spawn env, knows which credential actually won. By the time the turn
     * ends the shell env may have been re-probed, the override edited, or the
     * profile switched - so a renderer that recomputed this would answer for the
     * wrong turn. It is stamped on the turn record and read back verbatim.
     *
     * ABSENCE IS MEANINGFUL and must stay that way: no value means the profile
     * sign-in was used. So an emitter that cannot determine this must not send a
     * placeholder, and a consumer must not treat absence as "unknown" - that
     * would quietly turn a positive claim into a shrug on every legacy turn.
     *
     * The name only. Never the value: this reaches the persisted transcript,
     * which replicates cross-host.
     */
    envCredentialVar: z.string().optional(),
  }),
);
export type TurnStartedEvent = z.infer<typeof turnStartedEventSchema>;

/**
 * Wire-freeze copy of {@link turnStartedEventSchema} at the shape released
 * `chat.subscribe@1.0–1.6` lines shipped - before `envCredentialVar` existed.
 * Bound (via the frozen runtime unions below) to those lines' `blockDelta`
 * frame, so a peer that negotiated a released minor never observes the
 * credential-provenance field.
 *
 * Hand copy, NOT `.omit()` off the live shape - same rule as every freeze in
 * this file: a future field must not silently leak onto a released line.
 */
export const turnStartedEventSchemaPreEnvCredential = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("turn.started"),
    turnId: z.string(),
  }),
);

export const claudeUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("claude"),
    sessionId: z.string(),
    claudeMessageUuid: z.string(),
  }),
);

export const codexUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("codex"),
    sessionId: z.string(),
    codexTurnId: z.string(),
    codexUserMessageId: z.string().nullable(),
  }),
);

export const openCodeUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("opencode"),
    sessionId: z.string(),
    opencodeUserMessageId: z.string(),
  }),
);

export const cursorUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("cursor"),
    sessionId: z.string(),
    cursorRunId: z.string().nullable(),
  }),
);

export const traycerUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("traycer"),
    sessionId: z.string(),
    opencodeUserMessageId: z.string(),
  }),
);

export const openRouterUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("openrouter"),
    sessionId: z.string(),
    opencodeUserMessageId: z.string(),
  }),
);

export const grokUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("grok"),
    sessionId: z.string(),
    // The ACP session id the `grok agent stdio` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    grokSessionId: z.string().nullable(),
    // The grok `prompt_index` this turn's `session/prompt` consumed, computed by
    // the adapter before the turn (0 for a fresh session, the session's on-disk
    // prompt count for a resume). Null when the turn consumed no prompt (native
    // compaction) or the count could not be read; persisted onto the message's
    // grok session anchor as the rewind-fork truncation point.
    grokPromptIndex: z.number().int().nonnegative().nullable().default(null),
  }),
);

// Wire-freeze copy for the released `chat.subscribe@1.0–1.6` blockDelta frames:
// no released line shipped `grokPromptIndex` (it rides the unreleased `@1.9`),
// so the frozen anchor union below carries the grok arm without it. A hand copy,
// NOT `.omit()`, so a future grok field cannot leak onto the frozen wire.
const grokUserMessageAnchorResolvedSchemaPrePromptIndex = lazySchema(() =>
  z.object({
    harnessId: z.literal("grok"),
    sessionId: z.string(),
    grokSessionId: z.string().nullable(),
  }),
);

export const qwenUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("qwen"),
    sessionId: z.string(),
    // The ACP session id the `qwen --acp` process assigned for this turn. Null
    // until `session/new` resolves; used to resume the same ACP session.
    qwenSessionId: z.string().nullable(),
  }),
);

export const kiroUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("kiro"),
    sessionId: z.string(),
    // The ACP session id the `kiro-cli acp` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    kiroSessionId: z.string().nullable(),
  }),
);

export const droidUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("droid"),
    sessionId: z.string(),
    // The native Droid session id (`@factory/droid-sdk` exec session) assigned for
    // this turn. Used to resume the same Droid session on a later turn via the
    // SDK's `resumeSession`. Null only when the session id was not yet resolved.
    droidSessionId: z.string().nullable(),
  }),
);

export const kimiUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("kimi"),
    sessionId: z.string(),
    // The ACP session id the `kimi acp` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    kimiSessionId: z.string().nullable(),
  }),
);

export const copilotUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("copilot"),
    sessionId: z.string(),
    // The ACP session id the `copilot --acp` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    copilotSessionId: z.string().nullable(),
  }),
);

export const kilocodeUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("kilocode"),
    sessionId: z.string(),
    // The ACP session id the `kilo acp` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    kilocodeSessionId: z.string().nullable(),
  }),
);

export const ampUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("amp"),
    sessionId: z.string(),
    // The Amp thread id (the `system`/`init` message's `session_id`) assigned for
    // this turn. Used to resume the same Amp thread on a later turn via
    // `execute`'s `options.continue`. Null only when it was not yet resolved.
    ampSessionId: z.string().nullable(),
  }),
);

export const devinUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("devin"),
    sessionId: z.string(),
    // The ACP session id the `devin acp` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    devinSessionId: z.string().nullable(),
  }),
);

export const piUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("pi"),
    sessionId: z.string(),
    // The Pi session id assigned for this turn. Null until the session is
    // resolved; used to resume the same Pi session on a later turn.
    piSessionId: z.string().nullable(),
  }),
);

export const hermesUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("hermes"),
    sessionId: z.string(),
    // The ACP session id the `hermes acp` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    hermesSessionId: z.string().nullable(),
  }),
);

export const ompUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("omp"),
    sessionId: z.string(),
    // The omp RPC session id assigned for this turn. Null until the session is
    // resolved; used to resume the same omp session on a later turn.
    ompSessionId: z.string().nullable(),
  }),
);

export const huggingFaceUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("huggingface"),
    sessionId: z.string(),
    opencodeUserMessageId: z.string(),
  }),
);

export const reasonixUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("reasonix"),
    sessionId: z.string(),
    // The ACP session id the `reasonix acp` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    reasonixSessionId: z.string().nullable(),
  }),
);

// No second session-id field, unlike its ACP siblings: `agy_acp_server`'s
// `session/new` id IS the anchor's `sessionId`, so a vendor-named copy of the
// same string would be a field that can never disagree with the one beside it.
export const antigravityUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("antigravity"),
    sessionId: z.string(),
  }),
);

export const commandCodeUserMessageAnchorResolvedSchema = lazySchema(() =>
  z.object({
    harnessId: z.literal("commandcode"),
    sessionId: z.string(),
    // The ACP session id the `cmd acp` process assigned for this turn.
    // Null until `session/new` resolves; used to resume the same ACP session.
    commandcodeSessionId: z.string().nullable(),
  }),
);

export const userMessageAnchorResolvedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("user_message.anchor_resolved"),
    messageId: z.string(),
    anchor: z.discriminatedUnion("harnessId", [
      claudeUserMessageAnchorResolvedSchema,
      codexUserMessageAnchorResolvedSchema,
      openCodeUserMessageAnchorResolvedSchema,
      cursorUserMessageAnchorResolvedSchema,
      traycerUserMessageAnchorResolvedSchema,
      openRouterUserMessageAnchorResolvedSchema,
      grokUserMessageAnchorResolvedSchema,
      qwenUserMessageAnchorResolvedSchema,
      kiroUserMessageAnchorResolvedSchema,
      droidUserMessageAnchorResolvedSchema,
      kimiUserMessageAnchorResolvedSchema,
      copilotUserMessageAnchorResolvedSchema,
      kilocodeUserMessageAnchorResolvedSchema,
      ampUserMessageAnchorResolvedSchema,
      devinUserMessageAnchorResolvedSchema,
      piUserMessageAnchorResolvedSchema,
      hermesUserMessageAnchorResolvedSchema,
      ompUserMessageAnchorResolvedSchema,
      huggingFaceUserMessageAnchorResolvedSchema,
      reasonixUserMessageAnchorResolvedSchema,
      antigravityUserMessageAnchorResolvedSchema,
      commandCodeUserMessageAnchorResolvedSchema,
    ]),
  }),
);
export type UserMessageAnchorResolvedEvent = z.infer<
  typeof userMessageAnchorResolvedEventSchema
>;

// Wire-freeze copy for released `chat.subscribe@1.0–1.6` blockDelta frames.
// Reasonix and Antigravity both first ride the unreleased 1.7 line; keeping
// their discriminants out of this union prevents a newer host from sending an
// anchor an installed older client cannot decode.
const userMessageAnchorResolvedEventSchemaPreReasonix = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("user_message.anchor_resolved"),
    messageId: z.string(),
    anchor: z.discriminatedUnion("harnessId", [
      claudeUserMessageAnchorResolvedSchema,
      codexUserMessageAnchorResolvedSchema,
      openCodeUserMessageAnchorResolvedSchema,
      cursorUserMessageAnchorResolvedSchema,
      traycerUserMessageAnchorResolvedSchema,
      openRouterUserMessageAnchorResolvedSchema,
      grokUserMessageAnchorResolvedSchemaPrePromptIndex,
      qwenUserMessageAnchorResolvedSchema,
      kiroUserMessageAnchorResolvedSchema,
      droidUserMessageAnchorResolvedSchema,
      kimiUserMessageAnchorResolvedSchema,
      copilotUserMessageAnchorResolvedSchema,
      kilocodeUserMessageAnchorResolvedSchema,
      ampUserMessageAnchorResolvedSchema,
      devinUserMessageAnchorResolvedSchema,
      piUserMessageAnchorResolvedSchema,
      hermesUserMessageAnchorResolvedSchema,
      ompUserMessageAnchorResolvedSchema,
      huggingFaceUserMessageAnchorResolvedSchema,
    ]),
  }),
);

/**
 * Advances the durable turn-tail on a user message's session anchor while the
 * turn is still streaming (see `turnTailUuid` on the persisted Claude anchor).
 * Emitted per provider transcript row, so a crash mid-turn leaves the tail at
 * the last row the host actually observed. Host-internal: the chat session
 * consumes it before the blockDelta broadcast, so it never reaches the wire
 * and needs no subscribe-version freeze entry.
 */
export const userMessageAnchorTailUpdatedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("user_message.anchor_tail_updated"),
    messageId: z.string(),
    harnessId: z.literal("claude"),
    // Session the tail row belongs to. A tail is only meaningful on the anchor
    // that names the same session; the consumer drops a mismatch instead of
    // stitching a row from one transcript onto an anchor for another.
    sessionId: z.string(),
    // Null CLEARS the recorded tail. Emitted when tail ownership moves to a
    // just-accepted steer: acceptance is stdin-enqueue, but the CLI only
    // consumes the queued message at its next boundary, so rows emitted in
    // that window still belong to the PREVIOUS message. Freezing the previous
    // tail at hand-off would cut its slice early; clearing it hands the slice
    // back to the boundary scan, which stops exactly at the steer's
    // queued_command attachment row.
    tailUuid: z.string().nullable(),
  }),
);
export type UserMessageAnchorTailUpdatedEvent = z.infer<
  typeof userMessageAnchorTailUpdatedEventSchema
>;

/** Provider readings independent of token counts and currency. */
export const providerUsageSchema = lazySchema(() =>
  z.object({
    contextUsedPercent: z.number().min(0).max(100).optional(),
    sessionCredits: z.number().nonnegative().optional(),
  }),
);
export type ProviderUsage = z.infer<typeof providerUsageSchema>;

/** Completion shape on chat.subscribe through 1.79. */
export const turnCompletedEventSchemaPreProviderUsage = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("turn.completed"),
    turnId: z.string(),
    usage: runtimeTokenUsageSchema.optional(),
    /**
     * Degraded-success channel: how the turn ended when it wasn't a clean finish
     * (e.g. `"max_tokens"` truncation). Mirrors `turn.stopped`/`turn.interrupted`,
     * which already carry a reason. Absent on a normal completion. A refusal is
     * NOT here - it routes to the `error` lane instead.
     */
    reason: z.string().optional(),
  }),
);
export const turnCompletedEventSchema = lazySchema(() =>
  turnCompletedEventSchemaPreProviderUsage.extend({
    providerUsage: providerUsageSchema.optional(),
  }),
);
export type TurnCompletedEvent = z.infer<typeof turnCompletedEventSchema>;

/**
 * Interim usage rollup emitted DURING a running turn so the renderer can
 * update the "% context left" composer chip without waiting for
 * `turn.completed`. Each adapter fires this from its SDK's own event
 * channel - no polling:
 *   - Claude: per `SDKAssistantMessage.message.usage` (BetaUsage) on each
 *     agent step; one-shot `getContextUsage()` at turn.started seeds the
 *     contextWindow that the adapter stamps onto every emit.
 *   - Codex: per `thread/tokenUsage/updated` notification (carries
 *     `tokenUsage.last` snapshot + `modelContextWindow` inline).
 *   - OpenCode: per `message.updated` on the primary agent's assistant
 *     message (info.agent filter); contextWindow from provider.list.
 *   - Cursor: per `TurnEndedUpdate` via `SendOptions.onDelta`; no
 *     public-API contextWindow source, so events flow without one and
 *     the chip hides for Cursor turns rather than guessing.
 */
export const usageUpdatedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("usage.updated"),
    turnId: z.string(),
    usage: runtimeTokenUsageSchema,
  }),
);
export type UsageUpdatedEvent = z.infer<typeof usageUpdatedEventSchema>;

export const turnStoppedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("turn.stopped"),
    turnId: z.string(),
    reason: z.string().optional(),
  }),
);
export type TurnStoppedEvent = z.infer<typeof turnStoppedEventSchema>;

export const turnInterruptedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("turn.interrupted"),
    turnId: z.string(),
    reason: z.string(),
    code: z.string().optional(),
    recoverable: z.boolean().optional(),
    /**
     * The typed failure this interruption RE-STATES - see
     * {@link agentFailureSchema}.
     *
     * A terminal `error` event is followed by a synthesized `turn.interrupted`
     * carrying the same failure's prose, and that synthesized copy is what the
     * durable terminal-turn record is built from. Without this member the payload
     * would exist on the error block and vanish from the interruption, so a
     * reconnect that replays terminal-turn state would lose it.
     *
     * Present only where the host stamped one; `optional()` (not
     * nullable-defaulted) to match the other additive members of this wire event.
     */
    failure: agentFailureSchema.optional(),
  }),
);
export type TurnInterruptedEvent = z.infer<typeof turnInterruptedEventSchema>;

export const errorEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("error"),
    message: z.string(),
    recoverable: z.boolean(),
    code: z.string().optional(),
    /**
     * Typed description of WHY the turn died - see {@link agentFailureSchema}.
     *
     * Stamped ONCE by the host at emit time (never re-derived downstream) and
     * carried from here into the persisted `error` block and the synthesized
     * `turn.interrupted`.
     *
     * `optional()` describes what a DECODER tolerates, and that is not the same
     * question as what a released line may EMIT: every shipped `chat.subscribe`
     * minor is host→client, so a key the released baseline never carried is a
     * breaking addition there no matter how forgiving the parse is (the
     * `released-baseline-compat` guard states it exactly that way). Hence the two
     * frozen copies below, which every released runtime-event union binds in
     * place of this one.
     */
    failure: agentFailureSchema.optional(),
  }),
);
export type ErrorEvent = z.infer<typeof errorEventSchema>;

// ─── Frozen pre-`failure` copies of the two terminal events ──────────────────
//
// `failure` joined both events for `chat.subscribe@1.10`. Every earlier minor
// has shipped, and each of them binds a runtime-event union that names its
// members EXPLICITLY - which is the freeze working as designed, except that
// naming the live `errorEventSchema` there makes the alias frozen in name only
// (the union is pinned; the member it points at still grows). These two literal copies are
// what the frozen unions bind instead, so growth on the live pair cannot reach
// a shipped line.
//
// Hand-written rather than derived with `.omit()`: a derived copy tracks the
// live schema, which is precisely the property a freeze must not have.

export const turnInterruptedEventSchemaPreFallback = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("turn.interrupted"),
    turnId: z.string(),
    reason: z.string(),
    code: z.string().optional(),
    recoverable: z.boolean().optional(),
  }),
);

export const errorEventSchemaPreFallback = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("error"),
    message: z.string(),
    recoverable: z.boolean(),
    code: z.string().optional(),
  }),
);

/**
 * The one conversion between the host notification taxonomy and the persisted
 * failure vocabulary, and the compile-time proof that they are one list.
 *
 * `AGENT_FAILURE_REASONS` is re-declared in the persistence layer because that
 * layer cannot import this one (the dependency runs host -> persistence). This
 * function proves host ⊆ persisted; `fallbackReasonLabel`
 * (`host/notifications/presentation.ts`) proves persisted ⊆ host. Adding a
 * reason on one side alone fails to compile at one of the two.
 */
export function runtimeFailureReason(
  reason: HostNotificationStoppedReason,
): AgentFailureReason {
  return reason;
}

/**
 * Stable `ErrorEvent.code` flagging a *recoverable* provider auth failure (an
 * invalid/expired/missing credential the user can fix by reconnecting). Part of
 * the wire contract: host harnesses emit it and the renderer keys on it,
 * provider-agnostic, to mount the composer re-auth banner and restore the
 * doomed prompt for re-send. The error row itself renders in the transcript
 * like any other error - it is the failure's durable record (a headless
 * A2A-triggered turn may fail with no live subscriber, so the persisted row is
 * the only trace). Lives here (next to `errorEventSchema`) so both sides
 * import the one definition.
 */
export const AUTH_ERROR_CODE = "auth";

/**
 * Stable `ErrorEvent.code` for an auth failure where the credential that
 * actually authenticated the run came from an ENVIRONMENT VARIABLE, not the
 * profile the user signed into.
 *
 * Deliberately NOT {@link AUTH_ERROR_CODE}: that code means "reconnect and this
 * is fixed", and here reconnecting is precisely what cannot help - the provider
 * CLI prefers an env key/token over its own signed-in credential store, so the
 * sign-in the banner would offer to repair is not the credential being
 * rejected. Emitting the banner for this class is what made the original
 * incident so hard to read: every GUI turn failed 401 while the terminal
 * worked, and the only remedy on offer (sign in again) was inert.
 *
 * The renderer keys on this code to mount a deep link to the provider's
 * environment-variable settings, where the offending variable can be given an
 * explicit unset. The variable's NAME is carried in the message text (an
 * `ErrorEvent` has no structured payload); its VALUE never leaves the host.
 */
export const ENV_CREDENTIAL_AUTH_ERROR_CODE = "auth_env_credential";

/**
 * Stable `ErrorEvent.code` for a turn the provider refused because its
 * command-line tool is too old for the provider's service, on a host that can
 * update it: the renderer keys on it to offer Update beside the row, which
 * runs the host's provider update for the turn's harness. The host builds the
 * message; it names a version only when the provider named one.
 *
 * A code rather than an `AgentFailureReason`, as
 * {@link ENV_CREDENTIAL_AUTH_ERROR_CODE} is: `code` is an open string on every
 * released line and on disk, and the reason list is a closed enum. It leaves
 * the turn without a typed `failure`, so no automatic switch runs - the same
 * outdated tool fails on every account and model.
 */
export const PROVIDER_OUTDATED_ERROR_CODE = "provider_outdated";

/**
 * {@link PROVIDER_OUTDATED_ERROR_CODE} on a host that cannot update the
 * provider (a sandbox, a pinned version, the person's own copy of the tool):
 * no Update is offered, and the host's message says who or what updates it.
 * The renderer never branches on which of those it is.
 */
export const PROVIDER_OUTDATED_HOST_OWNER_ERROR_CODE =
  "provider_outdated_host_owner";

/**
 * `code` on the error block the host appends beside a queue pause, when the
 * pause was caused by the turn above it ending in an error.
 *
 * Shared rather than host-private because a renderer has to tell this block
 * apart from the PROVIDER failure on the same assistant row, and no other field
 * can do it: both carry `failure: null` whenever the adapter emitted no typed
 * failure, and both are `type: "error"` under one `turnId`. A surface that
 * cannot distinguish them attaches the failed turn's recovery actions to the
 * "resume the queue to send them" notice, so "Retry" underneath that sentence
 * replays the failed prompt instead of resuming the queue.
 *
 * Beside {@link ENV_CREDENTIAL_AUTH_ERROR_CODE} for the same reason that one is
 * here: it is a stable code the host stamps and the renderer keys on, and a
 * second copy of the string in the client is a contract nobody would notice
 * drifting.
 */
export const QUEUE_PAUSED_AFTER_ERROR_CODE = "QUEUE_PAUSED_AFTER_ERROR";

/**
 * Upserts the image resolution record for a markdown-referenced image in an
 * assistant message (`chat.subscribe@1.6`) - both the initial resolution and
 * any later mid-turn watcher change (see the shared image ingestion
 * service). The accumulator/blockDelta consumers depend on this shape, so it
 * is part of the versioned union, not implementer discretion. `messageId`
 * addresses the assistant row whose `imageResolutions` this entry upserts
 * (keyed by `entry.canonicalSource`); `entry` is the same shape persisted on
 * the message - see `imageResolutionEntrySchema`. `blockId` remains the
 * runtime envelope identity and equals `messageId`; consumers must not treat it
 * as a content-block address. `turnId` lets a live renderer reject a delayed
 * update after the addressed assistant row has left its message snapshot.
 */
export const imageResolutionUpdatedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("image_resolution.updated"),
    turnId: z.string().nullable(),
    messageId: z.string(),
    entry: imageResolutionEntrySchema,
  }),
);
export type ImageResolutionUpdatedEvent = z.infer<
  typeof imageResolutionUpdatedEventSchema
>;

/**
 * A request's stamp written on the running turn's block it hangs on
 * (`chatRequestStampSchema`, `chat.subscribe@1.54`): when the request opens
 * and when it settles. The host's own event, never an adapter's. `blockType`
 * with `blockId` names the block, as a Codex approval can share its
 * command's id; the stamp replaces the block's own.
 */
export const requestStampedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("request.stamped"),
    blockType: z.enum(["tool_call", "approval", "file_change"]),
    request: chatRequestStampSchema,
  }),
);

/**
 * How a change the bot asked about ended, written on the running turn's block
 * that asked (`connectorLineSchema`, `chat.subscribe@1.74`). It comes after the
 * request settled, when `request.stamped` no longer changes the block. The
 * host's own event, never an adapter's. A block keeps the first line it gets.
 */
export const connectorLineStampedEventSchema = lazySchema(() =>
  z.object({
    ...baseRuntimeEventFields,
    type: z.literal("connector_line.stamped"),
    blockType: z.enum(["tool_call", "approval"]),
    connectorLine: connectorLineSchema.optional().catch(undefined),
  }),
);

function runtimeEventOptions<
  T extends
    | typeof toolCallCompletedEventSchema
    | typeof toolCallCompletedEventSchemaPreSandboxSetupProposal,
  A extends
    | typeof artifactOperationEventSchema
    | typeof artifactOperationEventSchemaPreHtml,
  D extends
    | typeof textDeltaEventSchema
    | typeof textDeltaEventSchemaPreOutsideConversations,
  Q extends
    | typeof interviewRequestedEventSchema
    | typeof interviewRequestedEventSchemaPreOutsideConversations,
  C extends
    | typeof turnCompletedEventSchema
    | typeof turnCompletedEventSchemaPreProviderUsage,
>(
  toolCallCompleted: T,
  artifactOperation: A,
  textDelta: D,
  interviewRequested: Q,
  completion: C,
) {
  return [
    textDelta,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompleted,
    toolCallErroredEventSchema,
    toolCallProgressEventSchema,
    approvalRequestedEventSchema,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    planDeltaEventSchema,
    planUpdatedEventSchema,
    planCompletedEventSchema,
    compactionStartedEventSchema,
    compactionCompletedEventSchema,
    compactionErroredEventSchema,
    interviewRequested,
    interviewResolvedEventSchema,
    interviewErroredEventSchema,
    subAgentStartedEventSchema,
    subAgentProgressEventSchema,
    subAgentCompletedEventSchema,
    fileChangeStartedEventSchema,
    fileChangeCompletedEventSchema,
    artifactOperation,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    sessionCreatedEventSchema,
    sessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    completion,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    steerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
  ] as const;
}

// The 1.2 wire uses runtimeEventSchemaV12PreInReplyTo below.
export const runtimeEventSchemaV12 = lazySchema(() =>
  z.discriminatedUnion(
    "type",
    runtimeEventOptions(
      toolCallCompletedEventSchema,
      artifactOperationEventSchemaPreHtml,
      textDeltaEventSchemaPreOutsideConversations,
      interviewRequestedEventSchemaPreOutsideConversations,
      turnCompletedEventSchemaPreProviderUsage,
    ),
  ),
);

function runtimeEvents<
  T extends
    | typeof toolCallCompletedEventSchema
    | typeof toolCallCompletedEventSchemaPreSandboxSetupProposal,
  D extends
    | typeof textDeltaEventSchema
    | typeof textDeltaEventSchemaPreOutsideConversations,
  Q extends
    | typeof interviewRequestedEventSchema
    | typeof interviewRequestedEventSchemaPreOutsideConversations,
  C extends
    | typeof turnCompletedEventSchema
    | typeof turnCompletedEventSchemaPreProviderUsage,
>(toolCallCompleted: T, textDelta: D, interviewRequested: Q, completion: C) {
  return [
    ...runtimeEventOptions(
      toolCallCompleted,
      artifactOperationEventSchema,
      textDelta,
      interviewRequested,
      completion,
    ),
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    providerNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ] as const;
}

export const runtimeEventSchemaPreSandboxSetupProposal = lazySchema(() =>
  z.discriminatedUnion(
    "type",
    runtimeEvents(
      toolCallCompletedEventSchemaPreSandboxSetupProposal,
      textDeltaEventSchemaPreOutsideConversations,
      interviewRequestedEventSchemaPreOutsideConversations,
      turnCompletedEventSchemaPreProviderUsage,
    ),
  ),
);
export const runtimeEventSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...runtimeEvents(
      toolCallCompletedEventSchema,
      textDeltaEventSchema,
      interviewRequestedEventSchema,
      turnCompletedEventSchema,
    ),
    requestStampedEventSchema,
    connectorLineStampedEventSchema,
  ]),
);
export type RuntimeEvent = z.infer<typeof runtimeEventSchema>;

// Wire-freeze copy of the runtime-event union as `chat.subscribe@1.13`-`@1.19`
// ship it: every live member, with `approval.requested` swapped for its
// pre-`1.20` freeze so none of those lines can observe the approval card's
// display facts, `cautious` or `ruleForced`. It is exactly what the live union
// was when `1.20` opened above it. Explicitly listed rather than derived from
// the live union, for the reason `runtimeEventSchemaPreImage` gives: a future
// event must not silently join a line that has shipped peers.
export const runtimeEventSchemaPreDisplayFacts = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreOutsideConversations,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreMcpApp,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchemaPreDisplayFacts,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    planDeltaEventSchema,
    planUpdatedEventSchema,
    planCompletedEventSchema,
    compactionStartedEventSchema,
    compactionCompletedEventSchema,
    compactionErroredEventSchemaPreNotApplied,
    interviewRequestedEventSchemaPreOutsideConversations,
    interviewResolvedEventSchema,
    interviewErroredEventSchema,
    subAgentStartedEventSchema,
    subAgentProgressEventSchema,
    subAgentCompletedEventSchema,
    fileChangeStartedEventSchema,
    fileChangeCompletedEventSchema,
    artifactOperationEventSchemaPreHtml,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    sessionCreatedEventSchema,
    sessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    steerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    providerNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

// Wire-freeze copy of the runtime-event union as `chat.subscribe@1.20`/`@1.21`
// ship it: every live member, with `tool_call.completed` swapped for its
// pre-MCP-App freeze so neither line can observe a tool call's `mcpApp`
// stamp (`1.23`). Explicitly listed rather than derived from the live union,
// for the reason `runtimeEventSchemaPreImage` gives.
export const runtimeEventSchemaPreMcpApp = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreOutsideConversations,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreMcpApp,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchema,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    planDeltaEventSchema,
    planUpdatedEventSchema,
    planCompletedEventSchema,
    compactionStartedEventSchema,
    compactionCompletedEventSchema,
    compactionErroredEventSchemaPreNotApplied,
    interviewRequestedEventSchemaPreOutsideConversations,
    interviewResolvedEventSchema,
    interviewErroredEventSchema,
    subAgentStartedEventSchema,
    subAgentProgressEventSchema,
    subAgentCompletedEventSchema,
    fileChangeStartedEventSchema,
    fileChangeCompletedEventSchema,
    artifactOperationEventSchemaPreHtml,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    sessionCreatedEventSchema,
    sessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    steerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    providerNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

// Wire-freeze copy of the current runtime-event union before browser-session
// references. `chat.subscribe@1.10`-`@1.12` use this line; only the current
// `@1.13` contract may expose the enrichment. Keep the option list explicit so
// future event additions cannot silently widen a released contract.
export const runtimeEventSchemaPreBrowser = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreBrowser,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreMcpApp,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchemaPreDisplayFacts,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    planDeltaEventSchema,
    planUpdatedEventSchema,
    planCompletedEventSchema,
    compactionStartedEventSchema,
    compactionCompletedEventSchema,
    compactionErroredEventSchemaPreNotApplied,
    interviewRequestedEventSchemaPreOutsideConversations,
    interviewResolvedEventSchema,
    interviewErroredEventSchema,
    subAgentStartedEventSchema,
    subAgentProgressEventSchema,
    subAgentCompletedEventSchema,
    fileChangeStartedEventSchema,
    fileChangeCompletedEventSchema,
    artifactOperationEventSchemaPreHtml,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    sessionCreatedEventSchema,
    sessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    steerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    providerNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

// Wire-freeze copy of the live runtime-event union from before image support
// existed (`chat.subscribe@1.4`/`1.5` - `1.6` takes `runtimeEventSchemaPreSettlement`):
// every live member EXCEPT
// `image_resolution.updated` (which cannot exist on these lines at all), with
// `tool_call.completed` swapped for its pre-image freeze
// (`tool_call.progress` needs no freeze - it carries no image field).
// Bound to `chat.subscribe@1.4`/`1.5`'s `blockDelta` frame (`1.6` takes
// `runtimeEventSchemaPreSettlement`) - those
// minors shipped after `inReplyTo` (so they keep the live sender-bearing
// `steerSubmittedEventSchema`, unlike `runtimeEventSchemaPreInReplyTo`) but
// before image support. Explicitly listed (not derived from the live union)
// so the freeze can't silently absorb a future event, and to keep the
// discriminated-union typing intact.
export const runtimeEventSchemaPreImage = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreBrowser,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreImage,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchemaPreDisplayFacts,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    planDeltaEventSchemaPreReasonix,
    planUpdatedEventSchemaPreReasonix,
    planCompletedEventSchemaPreReasonix,
    compactionStartedEventSchema,
    compactionCompletedEventSchema,
    compactionErroredEventSchemaPreNotApplied,
    interviewRequestedEventSchemaPreCustomAnswer,
    interviewResolvedEventSchemaPreSettlement,
    interviewErroredEventSchema,
    subAgentStartedEventSchema,
    subAgentProgressEventSchema,
    subAgentCompletedEventSchema,
    fileChangeStartedEventSchema,
    fileChangeCompletedEventSchema,
    artifactOperationEventSchemaPreHtml,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    sessionCreatedEventSchemaPreReasonix,
    sessionResumedEventSchemaPreReasonix,
    turnStartedEventSchemaPreEnvCredential,
    userMessageAnchorResolvedEventSchemaPreReasonix,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchemaPreFallback,
    steerSubmittedEventSchemaPreReasonix,
    usageUpdatedEventSchema,
    errorEventSchemaPreFallback,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    providerNoticeUpsertEventSchemaPreReasonix,
  ]),
);

// Wire-freeze copies of the runtime-event unions with `steer.submitted` swapped
// for its pre-`inReplyTo` freeze — bound to the `blockDelta` frame on the
// released `chat.subscribe@1.0–1.3` lines. `steer.submitted` is the only runtime
// event that carries a sender. Explicitly listed (not derived from the live
// union) so the freeze can't silently absorb a future sender-bearing event, and
// to keep the discriminated-union typing intact.
export const runtimeEventSchemaV12PreInReplyTo = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreBrowser,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreImage,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchemaPreDisplayFacts,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    planDeltaEventSchemaPreReasonix,
    planUpdatedEventSchemaPreReasonix,
    planCompletedEventSchemaPreReasonix,
    compactionStartedEventSchema,
    compactionCompletedEventSchema,
    compactionErroredEventSchemaPreNotApplied,
    interviewRequestedEventSchemaPreCustomAnswer,
    interviewResolvedEventSchemaPreSettlement,
    interviewErroredEventSchema,
    subAgentStartedEventSchema,
    subAgentProgressEventSchema,
    subAgentCompletedEventSchema,
    fileChangeStartedEventSchema,
    fileChangeCompletedEventSchema,
    artifactOperationEventSchemaPreHtml,
    commandStartedEventSchemaPreBackgroundTask,
    commandCompletedEventSchemaPreBackgroundTask,
    sessionCreatedEventSchemaPreReasonix,
    sessionResumedEventSchemaPreReasonix,
    turnStartedEventSchemaPreEnvCredential,
    userMessageAnchorResolvedEventSchemaPreReasonix,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchemaPreFallback,
    steerSubmittedEventSchemaPreInReplyTo,
    usageUpdatedEventSchema,
    errorEventSchemaPreFallback,
  ]),
);

export const runtimeEventSchemaPreInReplyTo = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...runtimeEventSchemaV12PreInReplyTo.def.options,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    providerNoticeUpsertEventSchemaPreReasonix,
  ]),
);

// Wire-freeze copy of the runtime-event union as `chat.subscribe@1.6` shipped
// it in `host-v1.2.0-rc.1`: every live member (image events included - `1.6`
// is the minor that added them) with `interview.resolved` swapped for its
// pre-settlement freeze, so a `1.6` peer's `blockDelta` can never carry answer
// selection evidence, `tool_call.completed` swapped for its pre-receipt freeze
// (`host-v1.2.0` shipped `1.6` without `agentMessageReceipt`) - AND every
// harness-bearing member swapped for its pre-Reasonix copy, since `1.6` is
// released with a nineteen-id enum and its decoder rejects any frame naming an
// id outside it. Explicitly listed rather than derived from the live
// union, for the same reason `runtimeEventSchemaPreImage` is: a future event
// must not silently join a line that has shipped peers.
export const runtimeEventSchemaPreSettlement = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreBrowser,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreReceipt,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchemaPreDisplayFacts,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    planDeltaEventSchemaPreReasonix,
    planUpdatedEventSchemaPreReasonix,
    planCompletedEventSchemaPreReasonix,
    compactionStartedEventSchema,
    compactionCompletedEventSchema,
    compactionErroredEventSchemaPreNotApplied,
    interviewRequestedEventSchemaPreCustomAnswer,
    interviewResolvedEventSchemaPreSettlement,
    interviewErroredEventSchema,
    subAgentStartedEventSchema,
    subAgentProgressEventSchema,
    subAgentCompletedEventSchema,
    fileChangeStartedEventSchema,
    fileChangeCompletedEventSchema,
    artifactOperationEventSchemaPreHtml,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    sessionCreatedEventSchemaPreReasonix,
    sessionResumedEventSchemaPreReasonix,
    turnStartedEventSchemaPreEnvCredential,
    userMessageAnchorResolvedEventSchemaPreReasonix,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchemaPreFallback,
    steerSubmittedEventSchemaPreReasonix,
    usageUpdatedEventSchema,
    errorEventSchemaPreFallback,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    providerNoticeUpsertEventSchemaPreReasonix,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

// Wire-freeze copy of the runtime-event union as `chat.subscribe@1.7`/`@1.8`
// ship it: every live member, with `provider_notice.upsert` swapped for its
// pre-fallback freeze so neither line can observe ANY provider-fallback
// attribution kind - the swap is against `providerNoticeKindSchemaPreFallback`,
// which is a frozen four-kind list, so a kind added to the live enum later
// (`fallback_settled`, then `fallback_returned` / `fallback_return_blocked`) is
// held off these lines with no edit here. Explicitly listed rather than derived from the live
// union, for the same reason `runtimeEventSchemaPreImage` is: a future event
// must not silently join a line that has shipped peers.
export const runtimeEventSchemaPreFallback = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreBrowser,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreMcpApp,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchemaPreDisplayFacts,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    planDeltaEventSchema,
    planUpdatedEventSchema,
    planCompletedEventSchema,
    compactionStartedEventSchema,
    compactionCompletedEventSchema,
    compactionErroredEventSchemaPreNotApplied,
    interviewRequestedEventSchemaPreOutsideConversations,
    interviewResolvedEventSchema,
    interviewErroredEventSchema,
    subAgentStartedEventSchema,
    subAgentProgressEventSchema,
    subAgentCompletedEventSchema,
    fileChangeStartedEventSchema,
    fileChangeCompletedEventSchema,
    artifactOperationEventSchemaPreHtml,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    sessionCreatedEventSchema,
    sessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchemaPreFallback,
    steerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchemaPreFallback,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    providerNoticeUpsertEventSchemaPreFallback,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

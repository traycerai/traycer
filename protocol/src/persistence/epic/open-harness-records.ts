/**
 * The epic's chat records with every HEARD-FROM harness id reopened to a plain
 * string: a row's agent sender, a steer block's sender, an event's actor, a
 * provider notice's harness, a plan block's harness and source harness.
 *
 * Two readers need these shapes, and neither wrote the record. A
 * `chat.subscribe@1.22` client decodes rows the host streams to it
 * (`host/agent/gui/open-harness-wire.ts` builds that line's frames from these),
 * and the transcript reader library under `persistence/chat-transcript/` folds
 * rows for the host and for that client alike. A reader that predates a harness
 * still has to fold, measure and render a row that merely names it, so the
 * readers are typed against these; the writer, which is the host, keeps the
 * closed `messageSchema` / `chatEventSchema` because a value it stores must be
 * one it knows. Every closed record is assignable to its open twin, so a reader
 * typed here accepts both.
 *
 * What stays CLOSED here, on purpose: the leaves a client would have to DRIVE
 * (the chat's run settings, its session chain, held wake chains) and a user
 * row's `sessionAnchor`, which is a discriminated union with a per-harness
 * resume payload and so has no string to decode an unknown arm into. See
 * `open-harness-wire.ts` for the full heard / drive table.
 *
 * Copies are DERIVED from the live schema (`.extend`, or a spread of `.shape`
 * with the check re-applied where a refinement makes `.extend` refuse), never
 * hand-copied field for field: one leaf widens and every other field keeps
 * flowing from the live schema at its live type. `persistence/chat-sync/
 * open-harness.ts` is the same idea for the cloud record and reuses this
 * `openHarnessIdSchema`; its leaf table is wider (it reopens the run settings
 * and the notice kind too) because its reader never drives the chat.
 */
import {
  chatEventSchema,
  chatEventSchemaPreProviderSelection,
  chatEventSchemaPreRequest,
} from "@traycer/protocol/persistence/epic/chat-events";
import { chatSchema } from "@traycer/protocol/persistence/epic/chat";
import {
  approvalBlockSchema,
  approvalBlockSchemaPreOutsideConversations,
  approvalBlockSchemaPreRequest,
  artifactOperationBlockSchema,
  artifactOperationBlockSchemaPreHtml,
  autonomousResumeBlockSchema,
  autonomousResumeBlockSchemaPreCodexGoal,
  autonomousResumeBlockSchemaPreConversationImages,
  autonomousResumeBlockSchemaPreConversationMessage,
  commandBlockSchema,
  compactionBlockSchema,
  compactionBlockSchemaPreNotApplied,
  errorBlockSchema,
  fileChangeBlockSchema,
  fileChangeBlockSchemaPreRequest,
  interviewBlockSchema,
  interviewBlockSchemaPreOutsideConversations,
  planBlockSchema,
  planSourceSchema,
  providerNoticeMetadataSchema,
  reasoningBlockSchema,
  steerBlockSchema,
  subAgentBlockSchema,
  textBlockSchema,
  textBlockSchemaPreOutsideConversations,
  textBlockSchemaPreExternalReply,
  todoBlockSchema,
  toolCallBlockSchemaV174,
  toolCallBlockSchema,
  toolCallBlockSchemaPreExternalReply,
  toolCallBlockSchemaPreConnectorProposal,
  toolCallBlockSchemaPreNextSteps,
  toolCallBlockSchemaPreSkillChange,
  toolCallBlockSchemaPreTriggerProposal,
  toolCallBlockSchemaPreDeferredTriggerProposal,
  toolCallBlockSchemaPreOutsideConversations,
  toolCallBlockSchemaPreFeedbackOrigin,
  toolCallBlockSchemaPreRemoteShell,
  toolCallBlockSchemaPreQuotedPerson,
  toolCallBlockSchemaPreRequest,
  toolCallBlockSchemaPrePersonReaction,
  toolCallBlockSchemaPreSandboxSetupProposal,
  toolCallBlockSchemaPreSandbox,
  toolCallBlockSchemaPreArtifact,
  toolCallBlockSchemaPreBotSendReceipt,
  toolCallBlockSchemaPreFeedbackDraft,
  toolCallBlockSchemaPreDelivery,
} from "@traycer/protocol/persistence/epic/content-blocks";
import { tokenUsageSchemaPreCostEstimated } from "@traycer/protocol/persistence/epic/foundation";
import {
  assistantMessageSchema,
  assistantMessageSchemaPreFeedbackOrigin,
  assistantMessageSchemaPreMultiSelect,
  userMessageSchema,
  userMessageSchemaPreExternal,
  userMessageSchemaPreCanvas,
  userMessageSchemaPreConversation,
  userMessageSchemaPreSlack,
  userMessageSenderTypeFor,
} from "@traycer/protocol/persistence/epic/messages";
import {
  agentSenderSchema,
  userSenderSchema,
} from "@traycer/protocol/persistence/epic/senders";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * A harness id as a reader takes it: any non-empty string. The closed enum is
 * the writer's; a reader renders an id it does not recognise as a generic
 * agent rather than failing the record.
 */
export const openHarnessIdSchema = lazySchema(() => z.string().min(1));

// ---- Senders ----------------------------------------------------------- //

export const openAgentSenderSchema = lazySchema(() =>
  agentSenderSchema.extend({
    harnessId: openHarnessIdSchema,
  }),
);
export type OpenAgentSender = z.infer<typeof openAgentSenderSchema>;

export const openUserMessageSenderSchema = lazySchema(() =>
  z.discriminatedUnion("type", [userSenderSchema, openAgentSenderSchema]),
);
export type OpenUserMessageSender = z.infer<typeof openUserMessageSenderSchema>;

// ---- Content blocks ---------------------------------------------------- //

// A spread of the live shape, not `.extend()`: the base carries a refinement
// (`noticeKind` must match `metadata.type`), which Zod's derivation helpers
// refuse to widen through. Only `harnessId` is reopened; `noticeKind` stays
// the closed enum the GUI's notice renderers were written against.
export const openProviderNoticeMetadataSchema = lazySchema(() =>
  z
    .object({
      ...providerNoticeMetadataSchema.shape,
      harnessId: openHarnessIdSchema,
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
export type OpenProviderNoticeMetadata = z.infer<
  typeof openProviderNoticeMetadataSchema
>;

export const openTextBlockSchema = lazySchema(() =>
  textBlockSchema.extend({
    providerNotice: openProviderNoticeMetadataSchema.nullable().default(null),
  }),
);
export type OpenTextBlock = z.infer<typeof openTextBlockSchema>;

const openTextBlockSchemaPreOutsideConversations = lazySchema(() =>
  textBlockSchemaPreOutsideConversations.extend({
    providerNotice: openProviderNoticeMetadataSchema.nullable().default(null),
  }),
);

export const openTextBlockSchemaPreExternalReply = lazySchema(() =>
  textBlockSchemaPreExternalReply.extend({
    providerNotice: openProviderNoticeMetadataSchema.nullable().default(null),
  }),
);

export const openPlanSourceSchema = lazySchema(() =>
  planSourceSchema.extend({
    harnessId: openHarnessIdSchema,
  }),
);
export type OpenPlanSource = z.infer<typeof openPlanSourceSchema>;

export const openPlanBlockSchema = lazySchema(() =>
  planBlockSchema.extend({
    harnessId: openHarnessIdSchema,
    source: openPlanSourceSchema,
  }),
);
export type OpenPlanBlock = z.infer<typeof openPlanBlockSchema>;

export const openSteerBlockSchema = lazySchema(() =>
  steerBlockSchema.extend({
    sender: openUserMessageSenderSchema.nullable().default(null),
  }),
);
export type OpenSteerBlock = z.infer<typeof openSteerBlockSchema>;

export const openContentBlockSchemaPreHtml = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreArtifact,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

export const openContentBlockSchemaPreArtifact = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreArtifact,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchema,
  ]),
);
/** Open blocks before the not-applied outcome flag. */
export const openContentBlockSchemaPreNotApplied = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreBotSendReceipt,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchema,
  ]),
);

/** Open blocks `chat.subscribe@1.44` ships: a tool call without 1.45's feedback draft origin. */
export const openContentBlockSchemaPreFeedbackOrigin = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreFeedbackOrigin,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchema,
    autonomousResumeBlockSchemaPreCodexGoal,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchema,
  ]),
);
/**
 * The content-block union with its three harness-bearing members reopened.
 * Every other member is the live schema; a NEW member has to be added here,
 * which `open-harness-wire.test.ts` enforces by comparing member sets.
 */
const openBlockOptionsBeforeToolCall = [
  openTextBlockSchemaPreExternalReply,
  reasoningBlockSchema,
] as const;
const openBlockOptionsBeforeApprovalPreRequest = [
  fileChangeBlockSchemaPreRequest,
  commandBlockSchema,
  subAgentBlockSchema,
] as const;
const openBlockOptionsBeforeApproval = [
  fileChangeBlockSchema,
  commandBlockSchema,
  subAgentBlockSchema,
] as const;
/** The members after the approval that every line through `1.66` ships: no Codex goal on a resume trigger. */
const openBlockOptionsAfterApproval = [
  todoBlockSchema,
  openPlanBlockSchema,
  errorBlockSchema,
  compactionBlockSchema,
  autonomousResumeBlockSchemaPreCodexGoal,
  openSteerBlockSchema,
  interviewBlockSchemaPreOutsideConversations,
  artifactOperationBlockSchema,
] as const;
/** The members after the approval that `1.67` through `1.70` ship: no answered message on a question. */
const openBlockOptionsAfterApprovalPreOutsideConversations = [
  todoBlockSchema,
  openPlanBlockSchema,
  errorBlockSchema,
  compactionBlockSchema,
  autonomousResumeBlockSchema,
  openSteerBlockSchema,
  interviewBlockSchemaPreOutsideConversations,
  artifactOperationBlockSchema,
] as const;
const openBlockOptionsAfterApprovalLive = [
  todoBlockSchema,
  openPlanBlockSchema,
  errorBlockSchema,
  compactionBlockSchema,
  autonomousResumeBlockSchema,
  openSteerBlockSchema,
  interviewBlockSchema,
  artifactOperationBlockSchema,
] as const;
const openContentBlockSchemaPreSandboxSetupProposal = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openBlockOptionsBeforeToolCall,
    toolCallBlockSchemaPreSandboxSetupProposal,
    ...openBlockOptionsBeforeApprovalPreRequest,
    approvalBlockSchemaPreRequest,
    ...openBlockOptionsAfterApproval,
  ]),
);
const openContentBlockSchemaPreSandbox = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openBlockOptionsBeforeToolCall,
    toolCallBlockSchemaPreSandbox,
    ...openBlockOptionsBeforeApprovalPreRequest,
    approvalBlockSchemaPreRequest,
    ...openBlockOptionsAfterApproval,
  ]),
);
const openContentBlockSchemaPreRemoteShell = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openBlockOptionsBeforeToolCall,
    toolCallBlockSchemaPreRemoteShell,
    ...openBlockOptionsBeforeApprovalPreRequest,
    approvalBlockSchemaPreRequest,
    ...openBlockOptionsAfterApproval,
  ]),
);
const openContentBlockSchemaPreQuotedPerson = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openBlockOptionsBeforeToolCall,
    toolCallBlockSchemaPreQuotedPerson,
    ...openBlockOptionsBeforeApprovalPreRequest,
    approvalBlockSchemaPreRequest,
    ...openBlockOptionsAfterApproval,
  ]),
);
/** Open blocks `chat.subscribe@1.52` ships: no reaction stamp, no request stamp. */
const openContentBlockSchemaPrePersonReaction = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openBlockOptionsBeforeToolCall,
    toolCallBlockSchemaPrePersonReaction,
    ...openBlockOptionsBeforeApprovalPreRequest,
    approvalBlockSchemaPreRequest,
    ...openBlockOptionsAfterApproval,
  ]),
);
/** Open blocks `chat.subscribe@1.53` ships: the reaction stamp, no request stamp. */
const openContentBlockSchemaPreRequest = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openBlockOptionsBeforeToolCall,
    toolCallBlockSchemaPreRequest,
    ...openBlockOptionsBeforeApprovalPreRequest,
    approvalBlockSchemaPreRequest,
    ...openBlockOptionsAfterApproval,
  ]),
);
const openContentBlockSchemaPreExternalReply = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openBlockOptionsBeforeToolCall,
    toolCallBlockSchemaPreExternalReply,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchemaPreOutsideConversations,
    ...openBlockOptionsAfterApproval,
  ]),
);
const openContentBlockSchemaPreConnectorProposal = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreOutsideConversations,
    reasoningBlockSchema,
    toolCallBlockSchemaPreConnectorProposal,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchemaPreOutsideConversations,
    ...openBlockOptionsAfterApproval,
  ]),
);
/** Open blocks `chat.subscribe@1.58` ships: the connector proposal, no next steps. */
const openContentBlockSchemaPreNextSteps = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreOutsideConversations,
    reasoningBlockSchema,
    toolCallBlockSchemaPreNextSteps,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchemaPreOutsideConversations,
    ...openBlockOptionsAfterApproval,
  ]),
);
/** Open blocks `chat.subscribe@1.59` and `@1.60` ship: the next steps, no skill change. */
const openContentBlockSchemaPreSkillChange = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreOutsideConversations,
    reasoningBlockSchema,
    toolCallBlockSchemaPreSkillChange,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchemaPreOutsideConversations,
    ...openBlockOptionsAfterApproval,
  ]),
);
/** Frozen for chat.subscribe 1.61. */
const openContentBlockSchemaPreTriggerProposal = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreOutsideConversations,
    reasoningBlockSchema,
    toolCallBlockSchemaPreTriggerProposal,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchemaPreOutsideConversations,
    ...openBlockOptionsAfterApproval,
  ]),
);
/** Open blocks `chat.subscribe@1.62` through `@1.66` ship: no Codex goal on a resume trigger. */
const openContentBlockSchemaPreCodexGoal = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreOutsideConversations,
    reasoningBlockSchema,
    toolCallBlockSchemaPreDeferredTriggerProposal,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchemaPreOutsideConversations,
    ...openBlockOptionsAfterApproval,
  ]),
);
const openContentBlockSchemaPreDeferredTriggerProposal = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreOutsideConversations,
    reasoningBlockSchema,
    toolCallBlockSchemaPreDeferredTriggerProposal,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchemaPreOutsideConversations,
    ...openBlockOptionsAfterApprovalPreOutsideConversations,
  ]),
);
/** Open blocks `chat.subscribe@1.68` through `@1.70` ship: no webhook card, post, line or answered message on a tool call. */
const openContentBlockSchemaPreOutsideConversations = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreOutsideConversations,
    reasoningBlockSchema,
    toolCallBlockSchemaPreOutsideConversations,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchemaPreOutsideConversations,
    ...openBlockOptionsAfterApprovalPreOutsideConversations,
  ]),
);
const openContentBlockSchemaV174 = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchema,
    reasoningBlockSchema,
    toolCallBlockSchemaV174,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchema,
    ...openBlockOptionsAfterApprovalLive,
  ]),
);
export const openContentBlockSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchema,
    reasoningBlockSchema,
    toolCallBlockSchema,
    ...openBlockOptionsBeforeApproval,
    approvalBlockSchema,
    ...openBlockOptionsAfterApprovalLive,
  ]),
);
export type OpenContentBlock = z.infer<typeof openContentBlockSchema>;

/**
 * Open blocks `chat.subscribe@1.43` ships: the resume divider before `1.44`'s
 * images on a trigger's member's message, and a tool call without `1.45`'s
 * feedback draft origin.
 */
const openContentBlockSchemaPreConversationImages = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreFeedbackOrigin,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchema,
    autonomousResumeBlockSchemaPreConversationImages,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchema,
  ]),
);

/**
 * Open blocks `chat.subscribe@1.42` ships: the live union with the resume
 * divider before `1.43`'s member's message on a trigger.
 */
export const openContentBlockSchemaPreConversationMessage = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreFeedbackOrigin,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchema,
    autonomousResumeBlockSchemaPreConversationMessage,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchema,
  ]),
);

/** Open blocks through `chat.subscribe@1.41`, before the feedback-draft stamp. */
export const openContentBlockSchemaPreFeedbackDraft = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreFeedbackDraft,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchema,
    autonomousResumeBlockSchemaPreConversationMessage,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchema,
  ]),
);

/**
 * The open content-block union as `chat.subscribe@1.23` through `@1.28` ship
 * it: the tool block without `1.29`'s `agentMessageDelivery` stamp. Listed
 * explicitly, like the live union above, so a member joins it by a visible
 * edit.
 */
export const openContentBlockSchemaPreDelivery = lazySchema(() =>
  z.discriminatedUnion("type", [
    openTextBlockSchemaPreExternalReply,
    reasoningBlockSchema,
    toolCallBlockSchemaPreDelivery,
    fileChangeBlockSchemaPreRequest,
    commandBlockSchema,
    subAgentBlockSchema,
    approvalBlockSchemaPreRequest,
    todoBlockSchema,
    openPlanBlockSchema,
    errorBlockSchema,
    compactionBlockSchemaPreNotApplied,
    autonomousResumeBlockSchemaPreConversationMessage,
    openSteerBlockSchema,
    interviewBlockSchemaPreOutsideConversations,
    artifactOperationBlockSchemaPreHtml,
  ]),
);

// ---- Messages, events, the chat --------------------------------------- //

// A spread of the live shape with the `sender.type === message.kind` check
// re-applied, for the reason the notice gives. `sessionAnchor` is KEPT, closed:
// see the module note.
export const openUserMessageSchemaPreCanvas = lazySchema(() =>
  z
    .object({
      ...userMessageSchemaPreCanvas.shape,
      sender: openUserMessageSenderSchema,
    })
    .superRefine((message, ctx) => {
      if (message.sender.type === message.message.kind) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["message", "kind"],
        message: "User message sender.type must match message.kind.",
      });
    }),
);
/** The open user row `chat.subscribe` lines through `1.42` ship: no `slack` payload. */
export const openUserMessageSchemaPreSlack = lazySchema(() =>
  z
    .object({
      ...userMessageSchemaPreSlack.shape,
      sender: openUserMessageSenderSchema,
    })
    .superRefine((message, ctx) => {
      if (message.sender.type === message.message.kind) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["message", "kind"],
        message: "User message sender.type must match message.kind.",
      });
    }),
);
export const openUserMessageSchema = lazySchema(() =>
  z
    .object({
      ...userMessageSchema.shape,
      sender: openUserMessageSenderSchema,
    })
    .superRefine((message, ctx) => {
      if (
        message.sender.type === userMessageSenderTypeFor(message.message.kind)
      )
        return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["message", "kind"],
        message: "User message sender.type must match message.kind.",
      });
    }),
);
/** The user row through chat.subscribe 1.54, before external senders. */
export const openUserMessageSchemaPreExternal = lazySchema(() =>
  z
    .object({
      ...userMessageSchemaPreExternal.shape,
      sender: openUserMessageSenderSchema,
    })
    .superRefine((message, ctx) => {
      if (
        message.sender.type === userMessageSenderTypeFor(message.message.kind)
      )
        return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["message", "kind"],
        message: "User message sender.type must match message.kind.",
      });
    }),
);
export type OpenUserMessage = z.infer<typeof openUserMessageSchema>;

// The open user row as `chat.subscribe@1.22` through `@1.24` ship it: the
// pre-conversation field set (`messages.ts`) with the sender reopened. Spread
// off the FROZEN copy, not the live one, so the `1.25` `conversationRequest`
// key cannot reach those lines through it.
export const openUserMessageSchemaPreConversation = lazySchema(() =>
  z
    .object({
      ...userMessageSchemaPreConversation.shape,
      sender: openUserMessageSenderSchema,
    })
    .superRefine((message, ctx) => {
      if (message.sender.type === message.message.kind) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["message", "kind"],
        message: "User message sender.type must match message.kind.",
      });
    }),
);

/** Assistant rows carried by stream minors through 1.35. */
export const openAssistantMessageSchemaPreNotApplied = lazySchema(() =>
  assistantMessageSchemaPreMultiSelect.extend({
    sender: openAgentSenderSchema,
    blocks: z.array(openContentBlockSchemaPreNotApplied),
  }),
);

/** The open assistant row `chat.subscribe@1.44` ships: no 1.45 feedback draft projection. */
export const openAssistantMessageSchemaPreFeedbackOrigin = lazySchema(() =>
  assistantMessageSchemaPreFeedbackOrigin.extend({
    sender: openAgentSenderSchema,
    blocks: z.array(openContentBlockSchemaPreFeedbackOrigin),
  }),
);
export const openAssistantMessageSchema = lazySchema(() =>
  assistantMessageSchema.extend({
    sender: openAgentSenderSchema,
    blocks: z.array(openContentBlockSchema),
  }),
);
export type OpenAssistantMessage = z.infer<typeof openAssistantMessageSchema>;

/** Frozen open assistant row for `chat.subscribe@1.45–1.52`, before `costEstimated`. */
const openAssistantMessageSchemaPreCostEstimated = lazySchema(() =>
  openAssistantMessageSchema.extend({
    usage: tokenUsageSchemaPreCostEstimated.nullable(),
  }),
);

/**
 * The open assistant row `chat.subscribe@1.43` ships: no images on a trigger
 * and no `1.45` feedback draft projection.
 */
const openAssistantMessageSchemaPreConversationImages = lazySchema(() =>
  assistantMessageSchemaPreFeedbackOrigin.extend({
    sender: openAgentSenderSchema,
    blocks: z.array(openContentBlockSchemaPreConversationImages),
  }),
);

/**
 * The open assistant row `chat.subscribe@1.42` ships: its questions say no
 * `multiSelect`, and its resume dividers' triggers no `conversationMessage`.
 */
const openAssistantMessageSchemaPreMultiSelect = lazySchema(() =>
  assistantMessageSchemaPreMultiSelect.extend({
    sender: openAgentSenderSchema,
    blocks: z.array(openContentBlockSchemaPreConversationMessage),
  }),
);

/** The open assistant row `chat.subscribe@1.37` through `@1.41` ship. */
export const openAssistantMessageSchemaPreFeedbackDraft = lazySchema(() =>
  assistantMessageSchemaPreMultiSelect.extend({
    sender: openAgentSenderSchema,
    blocks: z.array(openContentBlockSchemaPreFeedbackDraft),
  }),
);

/** The open assistant row `chat.subscribe@1.23` through `@1.28` ship. */
export const openAssistantMessageSchemaPreDelivery = lazySchema(() =>
  assistantMessageSchemaPreMultiSelect.extend({
    sender: openAgentSenderSchema,
    blocks: z.array(openContentBlockSchemaPreDelivery),
  }),
);

/** Canvas-aware rows before the not-applied outcome flag. */
export const openMessageSchemaPreNotApplied = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreSlack,
    openAssistantMessageSchemaPreNotApplied,
  ]),
);

/** The open row `chat.subscribe@1.44` ships: images on a resume trigger, no feedback draft leaves. */
export const openMessageSchemaPreFeedbackOrigin = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchemaPreFeedbackOrigin,
  ]),
);
/** The open rows through chat.subscribe@1.47. */
export const openMessageSchemaPreSandboxSetupProposal = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchemaPreCostEstimated.extend({
      blocks: z.array(openContentBlockSchemaPreSandboxSetupProposal),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.48` and `@1.49` ship: no sandbox created stamp, no quoted person message. */
export const openMessageSchemaPreSandbox = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchemaPreCostEstimated.extend({
      blocks: z.array(openContentBlockSchemaPreSandbox),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.50` ships: the shell stamp names no host, and no quoted person message. */
export const openMessageSchemaPreRemoteShell = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchemaPreCostEstimated.extend({
      blocks: z.array(openContentBlockSchemaPreRemoteShell),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.51` ships: shell stamps that name their host, and no quoted person message. */
export const openMessageSchemaPreQuotedPerson = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchemaPreCostEstimated.extend({
      blocks: z.array(openContentBlockSchemaPreQuotedPerson),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.52` ships: the quoted person message, and no reaction stamp. */
export const openMessageSchemaPrePersonReaction = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchemaPreCostEstimated.extend({
      blocks: z.array(openContentBlockSchemaPrePersonReaction),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.53` ships: the reaction stamp, and no request stamp. */
export const openMessageSchemaPreRequest = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreRequest),
    }),
  ]),
);
export const openMessageSchemaPreExternal = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreExternalReply),
    }),
  ]),
);
export const openMessageSchemaPreConnectorProposal = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreConnectorProposal),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.58` ships: the connector proposal, and no next steps. */
export const openMessageSchemaPreNextSteps = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreNextSteps),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.59` and `@1.60` ship: the next steps, and no skill change. */
export const openMessageSchemaPreSkillChange = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreSkillChange),
    }),
  ]),
);
/** Frozen for chat.subscribe 1.61. */
export const openMessageSchemaPreTriggerProposal = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreTriggerProposal),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.62` through `@1.66` ship: no Codex goal on a resume trigger. */
export const openMessageSchemaPreCodexGoal = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreCodexGoal),
    }),
  ]),
);
export const openMessageSchemaPreDeferredTriggerProposal = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreDeferredTriggerProposal),
    }),
  ]),
);
/** The open rows `chat.subscribe@1.68` through `@1.70` ship. */
export const openMessageSchemaPreOutsideConversations = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaPreOutsideConversations),
    }),
  ]),
);
export const openMessageSchemaV174 = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema.extend({
      blocks: z.array(openContentBlockSchemaV174),
    }),
  ]),
);
export const openMessageSchema = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchema,
    openAssistantMessageSchema,
  ]),
);
/** The open row `chat.subscribe@1.43` ships: no images on a resume trigger. */
export const openMessageSchemaPreConversationImages = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreExternal,
    openAssistantMessageSchemaPreConversationImages,
  ]),
);
/** The open row `chat.subscribe@1.37` through `@1.41` ship. */
export const openMessageSchemaPreFeedbackDraft = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreSlack,
    openAssistantMessageSchemaPreFeedbackDraft,
  ]),
);
/**
 * The open row `chat.subscribe@1.42` ships: `tool_call.feedbackDraft`, no
 * `slack` user row, no `multiSelect` on a question, no `conversationMessage`
 * on a resume trigger.
 */
export const openMessageSchemaPreSlack = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreSlack,
    openAssistantMessageSchemaPreMultiSelect,
  ]),
);
export const openMessageSchemaPreCanvas = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreCanvas,
    openAssistantMessageSchemaPreNotApplied,
  ]),
);
export type OpenMessage = z.infer<typeof openMessageSchema>;

export const openAssistantMessageSchemaPreArtifact = lazySchema(() =>
  openAssistantMessageSchemaPreMultiSelect.extend({
    blocks: z.array(openContentBlockSchemaPreArtifact),
  }),
);
export const openMessageSchemaPreArtifact = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreCanvas,
    openAssistantMessageSchemaPreArtifact,
  ]),
);

export const openAssistantMessageSchemaPreHtml = lazySchema(() =>
  openAssistantMessageSchemaPreMultiSelect.extend({
    blocks: z.array(openContentBlockSchemaPreHtml),
  }),
);
export const openMessageSchemaPreHtml = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreCanvas,
    openAssistantMessageSchemaPreHtml,
  ]),
);

/** The open message union `chat.subscribe@1.23` and `@1.24` ship. */
export const openMessageSchemaPreConversation = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreConversation,
    openAssistantMessageSchemaPreDelivery,
  ]),
);

/**
 * The open message union `chat.subscribe@1.25` through `@1.28` ship: the live
 * user row, the assistant row without `1.29`'s `agentMessageDelivery`.
 */
export const openMessageSchemaPreDelivery = lazySchema(() =>
  z.discriminatedUnion("role", [
    openUserMessageSchemaPreCanvas,
    openAssistantMessageSchemaPreDelivery,
  ]),
);

export const openChatEventSchema = lazySchema(() =>
  chatEventSchema.extend({
    actor: openUserMessageSenderSchema.nullable(),
  }),
);
/** The wire event `chat.subscribe@1.44` through `@1.52` ship: no `request.*` types. */
export const openChatEventSchemaPreRequest = lazySchema(() =>
  chatEventSchemaPreRequest.extend({
    actor: openUserMessageSenderSchema.nullable(),
  }),
);
/** The pre-1.44 wire event, with the actor vocabulary used since 1.22. */
export const openChatEventSchemaPreProviderSelection = lazySchema(() =>
  chatEventSchemaPreProviderSelection.extend({
    actor: openUserMessageSenderSchema.nullable(),
  }),
);
export type OpenChatEvent = z.infer<typeof openChatEventSchema>;

/**
 * The whole chat record as a reader holds it: open rows and events, with the
 * head (`settings`, `activeSessionChain`, the held wake chains) still closed,
 * because a reader that also drives the chat seeds its pickers from the head.
 */
export const openChatSchema = lazySchema(() =>
  chatSchema.extend({
    messages: z.array(openMessageSchema),
    events: z.array(openChatEventSchema),
  }),
);
export type OpenChat = z.infer<typeof openChatSchema>;

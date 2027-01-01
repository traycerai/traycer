/**
 * On chat.subscribe@1.22, observed harness ids travel as strings. Render
 * unknown ids as generic agents. Through 1.21, a closed enum can force
 * CHAT_HARNESS_REQUIRES_NEWER_CLIENT even for a sender the chat only heard
 * from.
 *
 * Keep ids closed where the client must drive the harness through the
 * composer, pickers or send path. This includes run settings, active and
 * held wake session chains, active turns, queued settings and fallback
 * tuples. Session anchors also stay closed because each union member has
 * its own resume payload. Withhold message and row-context anchors a peer
 * cannot decode.
 *
 * Derive widened schemas from live shapes and reapply refinements when
 * spreading. Frozen wire variants must instead exclude later additions.
 * Cloud records share openHarnessIdSchema but differ in run settings and
 * session anchors.
 *
 * The leaves, as the `chat.subscribe` server frames carry them:
 *
 * | Leaf | Reopened via |
 * |---|---|
 * | user row `sender`, queued prompt `sender` | `openUserMessageSenderSchema` |
 * | assistant row `sender` | `openAgentSenderSchema` |
 * | `blocks[].text.providerNotice.harnessId` | `openProviderNoticeMetadataSchema` |
 * | `blocks[].plan.harnessId` / `.source.harnessId` | `openPlanBlockSchema` |
 * | `blocks[].steer.sender` | `openSteerBlockSchema` |
 * | `events[].actor` | `openChatEventSchema` |
 * | `blockDelta` `session.created` / `session.resumed` `.session.harnessId` | `openRuntimeEventSchema` |
 * | `blockDelta` `plan.*` `.source.harnessId` | `openRuntimeEventSchema` |
 * | `blockDelta` `provider_notice.upsert` `.harnessId` | `openRuntimeEventSchema` |
 * | `blockDelta` `steer.submitted` `.sender` | `openRuntimeEventSchema` |
 *
 * The queue state, the snapshot's tail, the `range` response and the frames
 * that bind these live in `subscribe.ts`, beside the frame builders.
 * `open-harness-wire.test.ts` sweeps the `1.22` server-frame surface and fails
 * if a closed harness-id leaf remains outside the drive set named above, and
 * compares the member sets of the two unions re-listed here against the live
 * ones, so a member added to either cannot silently drop out of this line.
 */
import {
  approvalRequestedEventSchema,
  approvalResolvedEventSchema,
  artifactOperationEventSchema,
  artifactOperationEventSchemaPreHtml,
  commandCompletedEventSchema,
  commandStartedEventSchema,
  compactionCompletedEventSchema,
  compactionErroredEventSchema,
  compactionErroredEventSchemaPreNotApplied,
  compactionStartedEventSchema,
  errorEventSchema,
  fileChangeCompletedEventSchema,
  fileChangeStartedEventSchema,
  imageResolutionUpdatedEventSchema,
  connectorLineStampedEventSchema,
  requestStampedEventSchema,
  interviewErroredEventSchema,
  interviewRequestedEventSchema,
  interviewRequestedEventSchemaPreOutsideConversations,
  interviewResolvedEventSchema,
  planCompletedEventSchema,
  planDeltaEventSchema,
  planUpdatedEventSchema,
  providerNoticeUpsertEventSchema,
  reasoningCompletedEventSchema,
  reasoningDeltaEventSchema,
  runtimePlanSourceSchema,
  runtimeSessionInfoSchema,
  sessionCreatedEventSchema,
  sessionResumedEventSchema,
  steerSubmittedEventSchema,
  subAgentCompletedEventSchema,
  subAgentProgressEventSchema,
  subAgentStartedEventSchema,
  textCompletedEventSchema,
  textDeltaEventSchema,
  textDeltaEventSchemaPreOutsideConversations,
  todoUpdatedEventSchema,
  toolCallCompletedEventSchemaV174,
  toolCallCompletedEventSchema,
  toolCallCompletedEventSchemaPreExternalReply,
  toolCallCompletedEventSchemaPreConnectorProposal,
  toolCallCompletedEventSchemaPreNextSteps,
  toolCallCompletedEventSchemaPreSkillChange,
  toolCallCompletedEventSchemaPreTriggerProposal,
  toolCallCompletedEventSchemaPreDeferredTriggerProposal,
  toolCallCompletedEventSchemaPreOutsideConversations,
  toolCallCompletedEventSchemaPreRemoteShell,
  toolCallCompletedEventSchemaPreQuotedPerson,
  toolCallCompletedEventSchemaPrePersonReaction,
  toolCallCompletedEventSchemaPreSandboxSetupProposal,
  toolCallCompletedEventSchemaPreSandbox,
  toolCallCompletedEventSchemaPreArtifact,
  toolCallCompletedEventSchemaPreMcpApp,
  toolCallCompletedEventSchemaPreDelivery,
  toolCallCompletedEventSchemaPreBotSendReceipt,
  toolCallErroredEventSchema,
  toolCallErroredEventSchemaPreBotSendReceipt,
  toolCallProgressEventSchema,
  toolCallStartedEventSchema,
  turnCompletedEventSchema,
  turnCompletedEventSchemaPreProviderUsage,
  turnInterruptedEventSchema,
  turnStartedEventSchema,
  turnStoppedEventSchema,
  usageUpdatedEventSchema,
  userMessageAnchorResolvedEventSchema,
  userMessageAnchorTailUpdatedEventSchema,
  workflowCompletedEventSchema,
  workflowProgressEventSchema,
  workflowStartedEventSchema,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import {
  openHarnessIdSchema,
  openUserMessageSenderSchema,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import { z } from "zod";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

// ---- Records ----------------------------------------------------------- //
//
// Keep record schemas in persistence so transcript readers need no wire
// dependency. Re-export them here for clients using the 1.22 surface.
export {
  openAgentSenderSchema,
  openAssistantMessageSchema,
  openChatEventSchema,
  openChatEventSchemaPreProviderSelection,
  openChatEventSchemaPreRequest,
  openChatSchema,
  openContentBlockSchema,
  openHarnessIdSchema,
  openMessageSchema,
  openMessageSchemaPreExternal,
  openMessageSchemaPreConnectorProposal,
  openMessageSchemaPreNextSteps,
  openMessageSchemaPreSkillChange,
  openMessageSchemaPreTriggerProposal,
  openMessageSchemaPreDeferredTriggerProposal,
  openMessageSchemaPreOutsideConversations,
  openMessageSchemaV174,
  openMessageSchemaPreCodexGoal,
  openMessageSchemaPreRemoteShell,
  openMessageSchemaPreQuotedPerson,
  openMessageSchemaPreRequest,
  openMessageSchemaPrePersonReaction,
  openMessageSchemaPreSandboxSetupProposal,
  openMessageSchemaPreSandbox,
  openMessageSchemaPreFeedbackOrigin,
  openMessageSchemaPreConversationImages,
  openMessageSchemaPreFeedbackDraft,
  openMessageSchemaPreNotApplied,
  openMessageSchemaPreCanvas,
  openMessageSchemaPreHtml,
  openMessageSchemaPreArtifact,
  openMessageSchemaPreConversation,
  openMessageSchemaPreDelivery,
  openMessageSchemaPreSlack,
  openPlanBlockSchema,
  openPlanSourceSchema,
  openProviderNoticeMetadataSchema,
  openSteerBlockSchema,
  openTextBlockSchema,
  openUserMessageSchema,
  openUserMessageSchemaPreExternal,
  openUserMessageSchemaPreCanvas,
  openUserMessageSchemaPreConversation,
  openUserMessageSchemaPreSlack,
  openUserMessageSenderSchema,
} from "@traycer/protocol/persistence/epic/open-harness-records";
export type {
  OpenAgentSender,
  OpenAssistantMessage,
  OpenChat,
  OpenChatEvent,
  OpenContentBlock,
  OpenMessage,
  OpenPlanBlock,
  OpenPlanSource,
  OpenProviderNoticeMetadata,
  OpenSteerBlock,
  OpenTextBlock,
  OpenUserMessage,
  OpenUserMessageSender,
} from "@traycer/protocol/persistence/epic/open-harness-records";

// ---- Runtime events (`blockDelta`) ------------------------------------- //

export const openRuntimeSessionInfoSchema = lazySchema(() =>
  runtimeSessionInfoSchema.extend({
    harnessId: openHarnessIdSchema,
  }),
);
export type OpenRuntimeSessionInfo = z.infer<
  typeof openRuntimeSessionInfoSchema
>;

export const openSessionCreatedEventSchema = lazySchema(() =>
  sessionCreatedEventSchema.extend({
    session: openRuntimeSessionInfoSchema,
  }),
);

export const openSessionResumedEventSchema = lazySchema(() =>
  sessionResumedEventSchema.extend({
    session: openRuntimeSessionInfoSchema,
  }),
);

export const openRuntimePlanSourceSchema = lazySchema(() =>
  runtimePlanSourceSchema.extend({
    harnessId: openHarnessIdSchema,
  }),
);

export const openPlanDeltaEventSchema = lazySchema(() =>
  planDeltaEventSchema.extend({
    source: openRuntimePlanSourceSchema,
  }),
);

export const openPlanUpdatedEventSchema = lazySchema(() =>
  planUpdatedEventSchema.extend({
    source: openRuntimePlanSourceSchema,
  }),
);

export const openPlanCompletedEventSchema = lazySchema(() =>
  planCompletedEventSchema.extend({
    source: openRuntimePlanSourceSchema,
  }),
);

export const openProviderNoticeUpsertEventSchema = lazySchema(() =>
  providerNoticeUpsertEventSchema.extend({
    harnessId: openHarnessIdSchema,
  }),
);

export const openSteerSubmittedEventSchema = lazySchema(() =>
  steerSubmittedEventSchema.extend({
    sender: openUserMessageSenderSchema.nullable().default(null),
  }),
);

export const openRuntimeEventSchemaPreHtml = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreOutsideConversations,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreArtifact,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchema,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    openPlanDeltaEventSchema,
    openPlanUpdatedEventSchema,
    openPlanCompletedEventSchema,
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
    openSessionCreatedEventSchema,
    openSessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    openSteerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    openProviderNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

export const openRuntimeEventSchemaPreArtifact = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreOutsideConversations,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreArtifact,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchema,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    openPlanDeltaEventSchema,
    openPlanUpdatedEventSchema,
    openPlanCompletedEventSchema,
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
    artifactOperationEventSchema,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    openSessionCreatedEventSchema,
    openSessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    openSteerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    openProviderNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);
/** Runtime events carried by stream minors through 1.35. */
export const openRuntimeEventSchemaPreNotApplied = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreOutsideConversations,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreBotSendReceipt,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchema,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    openPlanDeltaEventSchema,
    openPlanUpdatedEventSchema,
    openPlanCompletedEventSchema,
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
    artifactOperationEventSchema,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    openSessionCreatedEventSchema,
    openSessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    openSteerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    openProviderNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

// The harness-bearing members use open harness ids. The user-message anchor
// keeps the same closed per-harness union as the stored session anchor.
function openRuntimeEventsOf<
  T extends
    | typeof toolCallCompletedEventSchema
    | typeof toolCallCompletedEventSchemaPreSandboxSetupProposal
    | typeof toolCallCompletedEventSchemaPreSandbox
    | typeof toolCallCompletedEventSchemaPreRemoteShell
    | typeof toolCallCompletedEventSchemaPreQuotedPerson
    | typeof toolCallCompletedEventSchemaPrePersonReaction
    | typeof toolCallCompletedEventSchemaPreExternalReply
    | typeof toolCallCompletedEventSchemaPreConnectorProposal
    | typeof toolCallCompletedEventSchemaPreNextSteps
    | typeof toolCallCompletedEventSchemaPreSkillChange
    | typeof toolCallCompletedEventSchemaPreTriggerProposal
    | typeof toolCallCompletedEventSchemaPreDeferredTriggerProposal
    | typeof toolCallCompletedEventSchemaPreOutsideConversations,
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
    openPlanDeltaEventSchema,
    openPlanUpdatedEventSchema,
    openPlanCompletedEventSchema,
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
    artifactOperationEventSchema,
    commandStartedEventSchema,
    commandCompletedEventSchema,
    openSessionCreatedEventSchema,
    openSessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    completion,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    openSteerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    openProviderNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ] as const;
}
/** The events of a line through `1.70`: no answered message on a text or a question. */
function openRuntimeEvents<
  T extends
    | typeof toolCallCompletedEventSchemaPreSandboxSetupProposal
    | typeof toolCallCompletedEventSchemaPreSandbox
    | typeof toolCallCompletedEventSchemaPreRemoteShell
    | typeof toolCallCompletedEventSchemaPreQuotedPerson
    | typeof toolCallCompletedEventSchemaPrePersonReaction
    | typeof toolCallCompletedEventSchemaPreExternalReply
    | typeof toolCallCompletedEventSchemaPreConnectorProposal
    | typeof toolCallCompletedEventSchemaPreNextSteps
    | typeof toolCallCompletedEventSchemaPreSkillChange
    | typeof toolCallCompletedEventSchemaPreTriggerProposal
    | typeof toolCallCompletedEventSchemaPreDeferredTriggerProposal
    | typeof toolCallCompletedEventSchemaPreOutsideConversations,
>(toolCallCompleted: T) {
  return openRuntimeEventsOf(
    toolCallCompleted,
    textDeltaEventSchemaPreOutsideConversations,
    interviewRequestedEventSchemaPreOutsideConversations,
    turnCompletedEventSchemaPreProviderUsage,
  );
}

export const openRuntimeEventSchemaPreSandboxSetupProposal = lazySchema(() =>
  z.discriminatedUnion(
    "type",
    openRuntimeEvents(toolCallCompletedEventSchemaPreSandboxSetupProposal),
  ),
);
/** The open runtime events `chat.subscribe@1.48` and `@1.49` ship: no sandbox created stamp, no quoted person message. */
export const openRuntimeEventSchemaPreSandbox = lazySchema(() =>
  z.discriminatedUnion(
    "type",
    openRuntimeEvents(toolCallCompletedEventSchemaPreSandbox),
  ),
);
/** The open runtime events `chat.subscribe@1.50` ships: the shell stamp names no host, and no quoted person message. */
export const openRuntimeEventSchemaPreRemoteShell = lazySchema(() =>
  z.discriminatedUnion(
    "type",
    openRuntimeEvents(toolCallCompletedEventSchemaPreRemoteShell),
  ),
);
/** The open runtime events `chat.subscribe@1.51` ships: the shell stamp names its host, and no quoted person message. */
export const openRuntimeEventSchemaPreQuotedPerson = lazySchema(() =>
  z.discriminatedUnion(
    "type",
    openRuntimeEvents(toolCallCompletedEventSchemaPreQuotedPerson),
  ),
);
/** The open runtime events `chat.subscribe@1.52` ships: the quoted person message, and no reaction stamp. */
export const openRuntimeEventSchemaPrePersonReaction = lazySchema(() =>
  z.discriminatedUnion(
    "type",
    openRuntimeEvents(toolCallCompletedEventSchemaPrePersonReaction),
  ),
);
/** The open runtime events `chat.subscribe@1.53` ships: the reaction stamp, and no `request.stamped`. */
export const openRuntimeEventSchemaPreRequestStamped = lazySchema(() =>
  z.discriminatedUnion(
    "type",
    openRuntimeEvents(toolCallCompletedEventSchemaPreExternalReply),
  ),
);
export const openRuntimeEventSchemaPreExternalReply = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEvents(toolCallCompletedEventSchemaPreExternalReply),
    requestStampedEventSchema,
  ]),
);
export const openRuntimeEventSchemaPreConnectorProposal = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEvents(toolCallCompletedEventSchemaPreConnectorProposal),
    requestStampedEventSchema,
  ]),
);
/** The open runtime events `chat.subscribe@1.58` ships: the connector proposal, and no next steps. */
export const openRuntimeEventSchemaPreNextSteps = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEvents(toolCallCompletedEventSchemaPreNextSteps),
    requestStampedEventSchema,
  ]),
);
/** The open runtime events `chat.subscribe@1.59` and `@1.60` ship: the next steps, and no skill change. */
export const openRuntimeEventSchemaPreSkillChange = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEvents(toolCallCompletedEventSchemaPreSkillChange),
    requestStampedEventSchema,
  ]),
);
/** Frozen for chat.subscribe 1.61. */
export const openRuntimeEventSchemaPreTriggerProposal = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEvents(toolCallCompletedEventSchemaPreTriggerProposal),
    requestStampedEventSchema,
  ]),
);
export const openRuntimeEventSchemaPreDeferredTriggerProposal = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEvents(
      toolCallCompletedEventSchemaPreDeferredTriggerProposal,
    ),
    requestStampedEventSchema,
  ]),
);
/** The runtime events `chat.subscribe@1.68` through `@1.70` ship. */
export const openRuntimeEventSchemaPreOutsideConversations = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEvents(toolCallCompletedEventSchemaPreOutsideConversations),
    requestStampedEventSchema,
  ]),
);
export const openRuntimeEventSchemaV174 = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEventsOf(
      toolCallCompletedEventSchemaV174,
      textDeltaEventSchema,
      interviewRequestedEventSchema,
      turnCompletedEventSchemaPreProviderUsage,
    ),
    requestStampedEventSchema,
    connectorLineStampedEventSchema,
  ]),
);
export const openRuntimeEventSchemaV176 = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEventsOf(
      toolCallCompletedEventSchema,
      textDeltaEventSchema,
      interviewRequestedEventSchema,
      turnCompletedEventSchemaPreProviderUsage,
    ),
    requestStampedEventSchema,
    connectorLineStampedEventSchema,
  ]),
);
export const openRuntimeEventSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    ...openRuntimeEventsOf(
      toolCallCompletedEventSchema,
      textDeltaEventSchema,
      interviewRequestedEventSchema,
      turnCompletedEventSchema,
    ),
    requestStampedEventSchema,
    connectorLineStampedEventSchema,
  ]),
);
export type OpenRuntimeEvent = z.infer<typeof openRuntimeEventSchema>;

/**
 * The open runtime-event union as `chat.subscribe@1.23` through `@1.28` ship
 * it: `tool_call.completed` without `1.29`'s `agentMessageDelivery` stamp.
 * Listed explicitly, like every frozen copy.
 */
export const openRuntimeEventSchemaPreDelivery = lazySchema(() =>
  z.discriminatedUnion("type", [
    textDeltaEventSchemaPreOutsideConversations,
    textCompletedEventSchema,
    reasoningDeltaEventSchema,
    reasoningCompletedEventSchema,
    toolCallStartedEventSchema,
    toolCallCompletedEventSchemaPreDelivery,
    toolCallErroredEventSchemaPreBotSendReceipt,
    toolCallProgressEventSchema,
    approvalRequestedEventSchema,
    approvalResolvedEventSchema,
    todoUpdatedEventSchema,
    openPlanDeltaEventSchema,
    openPlanUpdatedEventSchema,
    openPlanCompletedEventSchema,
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
    openSessionCreatedEventSchema,
    openSessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    openSteerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    openProviderNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

/** Frozen 1.22 runtime events, before MCP App stamps. */
export const openRuntimeEventSchemaPreMcpApp = lazySchema(() =>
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
    openPlanDeltaEventSchema,
    openPlanUpdatedEventSchema,
    openPlanCompletedEventSchema,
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
    openSessionCreatedEventSchema,
    openSessionResumedEventSchema,
    turnStartedEventSchema,
    userMessageAnchorResolvedEventSchema,
    turnCompletedEventSchemaPreProviderUsage,
    turnStoppedEventSchema,
    turnInterruptedEventSchema,
    openSteerSubmittedEventSchema,
    usageUpdatedEventSchema,
    errorEventSchema,
    workflowStartedEventSchema,
    workflowProgressEventSchema,
    workflowCompletedEventSchema,
    openProviderNoticeUpsertEventSchema,
    imageResolutionUpdatedEventSchema,
    userMessageAnchorTailUpdatedEventSchema,
  ]),
);

export { openMessageSchemaPreMcpApp } from "@traycer/protocol/host/agent/gui/open-harness-pre-mcp-app";

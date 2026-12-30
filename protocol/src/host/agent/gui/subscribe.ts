import {
  closedRecordFrames,
  openRecordFrames,
  readTurnSchema,
  releaseTurnSchema,
  exactTags,
  completeRoster,
  turnBatchFields,
  recordIndexFields,
} from "./subscribe-records";
import {
  compactIndexSuffixSchema,
  type CompactIndexSuffix,
} from "@traycer/protocol/persistence/chat-transcript/compact-index-suffix";
import {
  rowSkeletonEntrySchemaV172,
  rowSkeletonEntrySchemaV176,
} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import {
  CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
  CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR,
  CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
  CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR,
  CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR,
  CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR,
  CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR,
  CHAT_SUBSCRIBE_HISTORY_FACT_MINOR,
  CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR,
  CHAT_SUBSCRIBE_LOW_PORT_FORWARDS_MINOR,
  CHAT_SUBSCRIBE_SECRET_SAVED_MINOR,
  CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR,
  CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR,
  CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR,
  CHAT_SUBSCRIBE_OPENING_ELSEWHERE_MINOR,
  CHAT_SUBSCRIBE_WORKER_ANSWER_MINOR,
  CHAT_SUBSCRIBE_HELD_TURN_MINOR,
  CHAT_SUBSCRIBE_SEND_CHECK_MINOR,
  CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR,
  CHAT_SUBSCRIBE_RELAYED_PERMISSION_MINOR,
  CHAT_SUBSCRIBE_RECORDS_MINOR,
} from "./chat-subscribe-connector-minors";
import { CHAT_SUBSCRIBE_HELD_RECORDS_MINOR } from "./chat-subscribe-held-records";
import { CHAT_SUBSCRIBE_CODEX_GOAL_MINOR, codexGoalSchema } from "./codex-goal";
import {
  CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR,
  chatAccessVerdictSchema,
  chatPublicationFactSchema,
  chatRoleFactSchema,
  chatSubscribeAccessPublicationChangedServerFrameSchema,
} from "./chat-subscribe-access-publication";
export {
  CHAT_KIND_CONFLICT_CODE,
  CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR,
  chatAccessPublicationStatesEqual,
  chatAccessRefusalCodeSchema,
  chatAccessUnavailableReasonSchema,
  chatAccessVerdictSchema,
  chatAccessVerdictsEqual,
  chatHistoricalRoleSchema,
  chatPublicationFactSchema,
  chatPublicationFactsEqual,
  chatPublicationOwedReasonSchema,
  chatPublicationUnavailableReasonSchema,
  chatRoleFactSchema,
  chatRoleFactsEqual,
  chatRoleUnavailableReasonSchema,
  chatSubscribeAccessPublicationChangedServerFrameSchema,
  chatSubscribeSupportsAccessPublication,
  type ChatAccessPublicationState,
  type ChatAccessRefusalCode,
  type ChatAccessUnavailableReason,
  type ChatAccessVerdict,
  type ChatHistoricalRole,
  type ChatPublicationFact,
  type ChatPublicationOwedReason,
  type ChatPublicationUnavailableReason,
  type ChatRoleFact,
  type ChatRoleUnavailableReason,
  type ChatSubscribeAccessPublicationChangedServerFrame,
} from "./chat-subscribe-access-publication";
import {
  chatRunSettingsSchema,
  chatRunSettingsSchemaPreProfileBinding,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  chatKindSchema,
  chatRevisionedHistoryFactSchema,
} from "@traycer/protocol/host/bot/schemas";
/**
 * `chat.subscribe` - versioned streaming-RPC contract for a single host-owned
 * GUI chat session. The LATEST minor is whatever `registry.ts` says it is
 * (this header named a number once, and the number went stale four minors
 * ago); every earlier minor is frozen in this file at the exact shape it
 * shipped with. Later minors only add to them, so the newest app still
 * bridges to a host that only knows the older ones. Streams have no cross-major downgrade
 * bridge (see `stream-compat.ts`'s `canBridgeStream()`), so once a method
 * ships, its major must never move again - only additive minors.
 *
 * `1.8` is the WINDOWED line and is the one place that generalization bends:
 * it does not merely add to `1.7`, it replaces the snapshot's embedded
 * transcript with a skeleton plus on-demand ranges. That is a behaviour
 * change selected by version rather than by a flag, and the host serves whole
 * snapshots to anything below it. See `chatSubscribeV18` at the bottom. (It
 * was drafted as `1.7` and re-based when the interview-settlement + Reasonix
 * line took that minor first - see the note above `chatSubscribeV17`.)
 *
 * This stream is intentionally text-frame-only. The existing `epic.subscribe`
 * stream remains responsible for Y.Doc binary updates; chat execution frames
 * carry typed snapshots, action acknowledgements, live turn deltas, queue
 * state, approval state, durable event appends, and concise error notices.
 */
import { commonRecordRegistry } from "@traycer/protocol/common/registry";
import { getRecordSchema } from "@traycer/protocol/framework/index";
import { defineStreamRpcContract } from "@traycer/protocol/framework/versioned-stream-rpc";
import { chatRecordSummaryV116Schema } from "@traycer/protocol/host/epic/chat-records";
import {
  browserAnnotationRecordSchemaPreCanvas,
  browserAnnotationRecordSchema,
  chatEventSchema,
  chatEventSchemaPreProviderSelection,
  chatEventSchemaPreInReplyTo,
  chatEventSchemaPreReasonix,
  chatRunSettingsSchemaPreUltracode,
  chatRunSettingsSchemaPreAuto,
  chatRunSettingsSchemaPreReasonix,
  chatSchema as chatSchemaLive,
  chatSchemaV18,
  messageSchemaV18,
  messageSchemaPreSlack,
  chatSchemaPreInReplyTo,
  chatSchemaV14,
  chatSchemaV15,
  chatSchemaV16,
  interviewDeliveryProjectionSchema,
  userMessagePayloadSchemaPreCanvas,
  userMessagePayloadSchema,
  userMessagePayloadSchemaPreExternal,
  userMessagePayloadSchemaPreSlack,
  userMessagePayloadSchemaPreAnnotation,
  userMessageSchema,
  userMessageSchemaPreConversation,
  userMessageSchemaV18,
  userMessageSchemaPreInReplyTo,
  userMessageSchemaPreReasonix,
  userMessageSchemaV16,
  userMessageSenderSchema,
  userMessageSenderSchemaPreInReplyTo,
  userMessageSenderSchemaPreReasonix,
  type ChatEvent,
  type ChatRunSettings,
  type Message,
} from "@traycer/protocol/persistence/epic/schemas";
import {
  agentModeSchema,
  permissionModeSchema,
  permissionModeSchemaPreAuto,
} from "@traycer/protocol/persistence/epic/foundation";
import {
  DEFAULT_ACCOUNT_CONTEXT,
  accountContextSchema,
} from "@traycer/protocol/common/schemas";
import {
  checkpointArtifactTagSchema,
  checkpointArtifactTagSchemaPreHtml,
  checkpointFileOperationSchema,
  restoreResultEntrySchema,
  restoreStartedManifestSchema,
} from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import {
  agentFailureSchema,
  chatRequestFieldValueSchema,
  chatRequestInputSchema,
  chatRequestSettlementSchema,
  diffSourceSchema,
  fileEditReasonSchema,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  chatRequestChangeSchema,
  chatRequestListeningSchema,
} from "@traycer/protocol/persistence/epic/outside-conversation";
import {
  chatQueueSteerModeSchema,
  runtimeApprovalDecisionSchema,
  runtimeApprovalDisplayFactSchema,
  runtimeEventSchema,
  runtimeEventSchemaPreSandboxSetupProposal,
  runtimeEventSchemaPreBrowser,
  runtimeEventSchemaPreDisplayFacts,
  runtimeEventSchemaPreFallback,
  runtimeEventSchemaPreImage,
  runtimeEventSchemaPreInReplyTo,
  runtimeEventSchemaPreMcpApp,
  runtimeEventSchemaPreSettlement,
  runtimeEventSchemaV12PreInReplyTo,
  runtimeInterviewAnswerSchema,
  runtimeInterviewAnswerSchemaPreSettlement,
  runtimePlanActionSchema,
  type ImageResolutionUpdatedEvent,
} from "@traycer/protocol/host/agent/gui/agent-runtime";

export {
  chatQueueSteerModeSchema,
  type ChatQueueSteerMode,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import { z } from "zod";
import {
  chatMessageDeliverySchema,
  chatMessageDeliverySchemaV142,
  chatMessageDeliverySchemaV169,
} from "./message-delivery";
import {
  chatPortForwardSchema,
  chatPortForwardSchemaPreLowPorts,
} from "@traycer/protocol/host/port-forward";
import {
  guiHarnessIdSchema,
  guiHarnessIdSchemaPreReasonix,
} from "@traycer/protocol/host/agent/shared";
import {
  openChatEventSchema,
  openChatEventSchemaPreProviderSelection,
  openChatEventSchemaPreRequest,
  openChatSchema as openChatSchemaLive,
  openRuntimeEventSchema,
  openRuntimeEventSchemaV176,
  openRuntimeEventSchemaPreRemoteShell,
  openRuntimeEventSchemaPreQuotedPerson,
  openRuntimeEventSchemaPreRequestStamped,
  openRuntimeEventSchemaPrePersonReaction,
  openRuntimeEventSchemaPreExternalReply,
  openRuntimeEventSchemaPreConnectorProposal,
  openRuntimeEventSchemaPreNextSteps,
  openRuntimeEventSchemaPreSkillChange,
  openRuntimeEventSchemaPreTriggerProposal,
  openRuntimeEventSchemaPreDeferredTriggerProposal,
  openRuntimeEventSchemaPreOutsideConversations,
  openRuntimeEventSchemaV174,
  openRuntimeEventSchemaPreSandboxSetupProposal,
  openRuntimeEventSchemaPreSandbox,
  openRuntimeEventSchemaPreNotApplied,
  openRuntimeEventSchemaPreDelivery,
  openRuntimeEventSchemaPreHtml,
  openRuntimeEventSchemaPreArtifact,
  openRuntimeEventSchemaPreMcpApp,
  openUserMessageSchemaPreCanvas,
  openUserMessageSchema,
  openUserMessageSchemaPreExternal,
  openUserMessageSchemaPreConversation,
  openUserMessageSchemaPreSlack,
  openUserMessageSenderSchema,
  openMessageSchemaPreSlack,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  worktreeBindingSchema,
  worktreeIntentSchema,
  worktreeIntentSchemaV10,
} from "@traycer/protocol/host/worktree-schemas";
import {
  chatManagedCommandSchema,
  heldManagedCommandUpdateSchema,
  managedCommandSchema,
  managedCommandSchemaPreRelaunch,
} from "@traycer/protocol/host/managed-command/unary-schemas";
// The windowed line's payload shapes. They live in their own module (and import
// nothing from here) so this file can stay the one place every `chat.subscribe`
// FRAME union is assembled - the aux frames are shared between the two lines,
// and splitting the unions across files would hide that.
import {
  chatAccumulatedChangeChunkSchema,
  chatAccumulatedChangeChunkSchemaPreHtml,
  chatIndexChangeSchema,
  chatIndexChangeSchemaV153,
  chatIndexChangeSchemaV172,
  chatIndexChangeSchemaV176,
  chatLoadRangeRequestSchema,
  chatLoadRangeRequestSchemaV178,
  transcriptRecordTagsSchema,
  chatLoadRangeRequestSchemaPreHeldRecords,
  chatRangeResponseSchema,
  chatRangeResponseSchemaPreProviderSelection,
  chatRangeResponseSchemaPreMessageDelivery,
  chatRangeResponseSchemaPreBrowser,
  chatRangeResponseSchemaPreCommandCode,
  chatRangeResponseSchemaPreFallback,
  chatRangeResponseSchemaPreMcpApp,
  chatRangeResponseSchemaPreReceipt,
  chatRangeResponseSchemaPreShellHost,
  chatRecordSchema as chatRecordSchemaLive,
  chatSkeletonChunkSchema,
  chatSkeletonChunkSchemaV153,
  chatSkeletonChunkSchemaV172,
  chatSkeletonChunkSchemaV176,
  chatTranscriptDerivedSchema,
  chatTranscriptDerivedSchemaPreProviderUsage,
  chatTranscriptDerivedSchemaPreCostEstimated,
  chatTranscriptDerivedSchemaPreSetupPlacement,
  chatTranscriptWindowSchema,
  chatTranscriptWindowSchemaPreProviderSelection,
  chatTranscriptWindowSchemaPreMessageDelivery,
  openChatRangeResponseSchema,
  openChatRangeResponseSchemaV178,
  openChatRangeResponseSchemaPreExternal,
  openChatRangeResponseSchemaPreConnectorProposal,
  openChatRangeResponseSchemaPreHeldRecords,
  openChatRangeResponseSchemaPreNextSteps,
  openChatRangeResponseSchemaPreSkillChange,
  openChatRangeResponseSchemaPreTriggerProposal,
  openChatRangeResponseSchemaPreDeferredTriggerProposal,
  openChatRangeResponseSchemaPreOutsideConversations,
  openChatRangeResponseSchemaV174,
  openChatRangeResponseSchemaPreCodexGoal,
  openChatRangeResponseSchemaPreRemoteShell,
  openChatRangeResponseSchemaPreQuotedPerson,
  openChatRangeResponseSchemaPreRequest,
  openChatRangeResponseSchemaPrePersonReaction,
  openChatRangeResponseSchemaPreSandboxSetupProposal,
  openChatRangeResponseSchemaPreSandbox,
  openChatRangeResponseSchemaPreFeedbackOrigin,
  openChatRangeResponseSchemaPreProviderSelection,
  openChatRangeResponseSchemaPreFeedbackDraft,
  openChatRangeResponseSchemaPreSlack,
  openChatRangeResponseSchemaPreNotApplied,
  openChatRangeResponseSchemaPreCanvas,
  openChatRangeResponseSchemaPreDelivery,
  openChatRangeResponseSchemaPreHtml,
  openChatRangeResponseSchemaPreArtifact,
  openChatRangeResponseSchemaPreConversation,
  openChatRangeResponseSchemaPreMcpApp,
  openChatTranscriptWindowSchemaPreConversation,
  openChatTranscriptWindowSchemaPreMcpApp,
  openChatTranscriptWindowSchema,
  openChatTranscriptWindowSchemaPreExternal,
  openChatTranscriptWindowSchemaPreConnectorProposal,
  openChatTranscriptWindowSchemaPreNextSteps,
  openChatTranscriptWindowSchemaPreSkillChange,
  openChatTranscriptWindowSchemaPreTriggerProposal,
  openChatTranscriptWindowSchemaPreDeferredTriggerProposal,
  openChatTranscriptWindowSchemaPreOutsideConversations,
  openChatTranscriptWindowSchemaV174,
  openChatTranscriptWindowSchemaPreCodexGoal,
  openChatTranscriptWindowSchemaPreRemoteShell,
  openChatTranscriptWindowSchemaPreQuotedPerson,
  openChatTranscriptWindowSchemaPreRequest,
  openChatTranscriptWindowSchemaPrePersonReaction,
  openChatTranscriptWindowSchemaPreSandboxSetupProposal,
  openChatTranscriptWindowSchemaPreSandbox,
  openChatTranscriptWindowSchemaPreFeedbackOrigin,
  openChatTranscriptWindowSchemaPreProviderSelection,
  openChatTranscriptWindowSchemaPreFeedbackDraft,
  openChatTranscriptWindowSchemaPreSlack,
  openChatTranscriptWindowSchemaPreNotApplied,
  openChatTranscriptWindowSchemaPreCanvas,
  openChatTranscriptWindowSchemaPreDelivery,
  openChatTranscriptWindowSchemaPreHtml,
  openChatTranscriptWindowSchemaPreArtifact,
  chatTranscriptWindowSchemaPreBrowser,
  chatTranscriptWindowSchemaPreCommandCode,
  chatTranscriptWindowSchemaPreFallback,
  chatTranscriptWindowSchemaPreMcpApp,
  chatTranscriptWindowSchemaPreReceipt,
  chatTranscriptWindowSchemaPreShellHost,
} from "@traycer/protocol/host/agent/gui/subscribe-windowed";
import {
  transcriptRowContextSchemaPreAntigravity,
  transcriptRowContextSchemaPreCommandCode,
} from "@traycer/protocol/persistence/chat-transcript/row-context";
import { chatSkeletonResumeSchema } from "@traycer/protocol/persistence/chat-transcript/skeleton-resume";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";
import { autoJudgeTierSchema } from "@traycer/protocol/host/auto-mode/contracts";
import { opencodeLineHeldSchema } from "@traycer/protocol/common/opencode-line";

const jsonContentSchema = getRecordSchema(
  commonRecordRegistry,
  "json-content",
  "latest",
);

// The persisted head is live; every existing wire binding freezes its tuple.
const chatSchema = lazySchema(() =>
  chatSchemaLive.extend({
    lastDeliveredRolesDigest: chatSchemaV18.shape.lastDeliveredRolesDigest,
    settings: chatRunSettingsSchemaPreUltracode.nullable().default(null),
    messages: z.array(messageSchemaPreSlack),
    events: z.array(chatEventSchemaPreProviderSelection).default([]),
  }),
);
const openChatSchema = lazySchema(() =>
  openChatSchemaLive.extend({
    lastDeliveredRolesDigest: chatSchemaV18.shape.lastDeliveredRolesDigest,
    settings: chatRunSettingsSchemaPreUltracode.nullable().default(null),
    messages: z.array(openMessageSchemaPreSlack),
    events: z.array(openChatEventSchemaPreProviderSelection).default([]),
  }),
);
const chatRecordSchema = lazySchema(() =>
  chatRecordSchemaLive.extend({
    lastDeliveredRolesDigest: chatSchemaV18.shape.lastDeliveredRolesDigest,
    settings: chatRunSettingsSchemaPreUltracode.nullable().default(null),
  }),
);

const textFrameFields = {
  hasBinaryPayload: lazySchema(() => z.literal(false)),
} as const;

const chatReferenceFields = {
  epicId: lazySchema(() => z.string()),
  chatId: lazySchema(() => z.string()),
} as const;

const ownerActionFrameFields = {
  ...textFrameFields,
  ...chatReferenceFields,
  clientActionId: lazySchema(() => z.string()),
} as const;

export const chatSubscribeOpenRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
  }),
);
export type ChatSubscribeOpenRequest = z.infer<
  typeof chatSubscribeOpenRequestSchema
>;

/**
 * `1.19` and later require an explicit nullable claim. `null` states that this
 * client holds nothing; omission is an invalid request on those lines. A
 * malformed present claim is a cache miss, so normalize it to null at the
 * transport validation boundary before a resolver is constructed. Every older
 * line keeps the base schema, so its parser strips a claim from a downgraded
 * request.
 */
export const chatSubscribeOpenRequestSchemaV119 = lazySchema(() =>
  chatSubscribeOpenRequestSchema.extend({
    resume: z
      .unknown()
      .refine((value) => value !== undefined)
      .pipe(chatSkeletonResumeSchema.nullable().catch(null)),
  }),
);
export type ChatSubscribeOpenRequestV119 = z.infer<
  typeof chatSubscribeOpenRequestSchemaV119
>;

/**
 * What an open states it expects the chat to be (`chat.subscribe@1.49`): the
 * owner key and, when known, the public id. A not-cloud-confirmed answer,
 * a reference drawn from a pool row without a public id, or a saved tile
 * with only an owner tag can send an owner-only expectation.
 *
 * `ownerUserId` is an account identifier: the host never logs it above DEBUG.
 */
export const chatOpenExpectationSchema = lazySchema(() =>
  z.object({
    ownerUserId: z.string().min(1),
    publicId: z.string().min(1).nullable(),
  }),
);
export type ChatOpenExpectation = z.infer<typeof chatOpenExpectationSchema>;

/**
 * `1.49` and later require an explicit nullable `expected`; `null` is an open
 * that expects nothing, as every open before it. The serving host checks the
 * expectation only after its visibility check passes, so a caller with no
 * access gets `CHAT_NOT_VISIBLE` whatever it sends. Then a different owner or
 * public id closes {@link CHAT_EXPECTATION_MISMATCH_CODE}, and a public id the
 * host cannot prove for its chat closes
 * {@link CHAT_EXPECTATION_UNCONFIRMED_CODE}. A peer below 1.49 (an older host
 * that does not check it) strips the key, so a client
 * pins its first open with an expectation at this minor. Only after a 1.49
 * peer has accepted one may a resubscribe on a peer below go without it.
 */
export const chatSubscribeOpenRequestSchemaV149 = lazySchema(() =>
  chatSubscribeOpenRequestSchemaV119.extend({
    expected: chatOpenExpectationSchema.nullable(),
  }),
);
export type ChatSubscribeOpenRequestV149 = z.infer<
  typeof chatSubscribeOpenRequestSchemaV149
>;

/** The first `chat.subscribe` minor that carries an open's expectation. */
export const CHAT_SUBSCRIBE_OPEN_EXPECTATION_MINOR = 49;

/**
 * The open request of `chat.subscribe@1.72`: 1.49's, and the client may ask
 * for Focused view's own index at the rule version it draws with.
 *
 * A host that holds a complete Focused index at that version answers with
 * `snapshot.focusedIndex`; any other host, or a chat whose index is not
 * complete yet, answers the stream it answers today and leaves the field out.
 * So a client must read the snapshot, not its own request, to know which
 * index it was given.
 */
export const chatSubscribeOpenRequestSchemaV172 = lazySchema(() =>
  chatSubscribeOpenRequestSchemaV149.extend({
    focused: z
      .object({ ruleVersion: z.number().int().nonnegative() })
      .optional(),
  }),
);
export type ChatSubscribeOpenRequestV172 = z.infer<
  typeof chatSubscribeOpenRequestSchemaV172
>;

/**
 * The open request of `chat.subscribe@1.75`: 1.74's, and the client may say it
 * has nothing of this chat on screen (`openingTranscript`), so that a host that
 * may not attach the window yet can send the chat ahead of the first snapshot.
 * Read again on every subscribe: a client that came back with the chat still
 * drawn leaves the key out.
 */
export const chatSubscribeOpenRequestSchemaV175 = lazySchema(() =>
  chatSubscribeOpenRequestSchemaV172.extend({
    openingTranscript: z.literal(true).optional(),
  }),
);
export type ChatSubscribeOpenRequestV175 = z.infer<
  typeof chatSubscribeOpenRequestSchemaV175
>;

/**
 * Fatal close: the chat this host holds is not the one the open expected (its
 * owner or its public id differs). The message echoes neither.
 */
export const CHAT_EXPECTATION_MISMATCH_CODE = "CHAT_EXPECTATION_MISMATCH";

/**
 * Fatal close: the open expected a public id this host could not prove for its
 * chat, after one attempt when the cloud was reachable.
 */
export const CHAT_EXPECTATION_UNCONFIRMED_CODE = "CHAT_EXPECTATION_UNCONFIRMED";

/**
 * Fatal close: the chat's own host set it aside when it updated the task's
 * chats, and its store refuses to open it. Nothing in it was deleted; no
 * retry changes it, so a reader shows the set-aside card with Report. An
 * older reader shows its generic fatal pane with the close's sentence.
 */
export const CHAT_SET_ASIDE_CODE = "CHAT_SET_ASIDE";

// Frozen action set of the RELEASED `chat.subscribe@≤1.5` lines. `actionAck`
// echoes the action kind back, so a new action literal is a host→client
// surface change and must not reach a released line - the frozen bundles below
// bind this copy while the live line binds `chatActionSchema`.
export const chatActionSchemaV15 = lazySchema(() =>
  z.enum([
    "send",
    "deleteMessageSuffix",
    "editUserMessage",
    "stop",
    "pauseQueue",
    "resumeQueue",
    "queueEdit",
    "queueCancel",
    "queueReorder",
    "queueSteerNow",
    "queueAbortSteer",
    "queueSettingsUpdate",
    "queueSettingsRestamp",
    "activePermissionModeUpdate",
    "activeProfileUpdate",
    "approvalDecision",
    "fileEditApprovalDecision",
    "interviewAnswer",
    "interviewError",
    "restoreCheckpoint",
    "revertFileChanges",
    // Background-items controls for the v2 chat stream. The renderer still gates
    // sends on the host advertising `backgroundItems` in snapshots so test hosts
    // and unsupported providers remain inert.
    "stopBackgroundItem",
    "stopAllBackgroundItems",
  ]),
);

// Frozen action set of the `chat.subscribe@1.7`-`@1.9` lines. Same reason
// `chatActionSchemaV15`/`V16` exist: `actionAck` echoes the action kind back,
// so a new literal is a host->client surface change, and those three minors
// have shipped (`1.7`/`1.8` in `host-v1.3.0`, `1.9` in the staging builds).
export const chatActionSchemaV17ToV19 = lazySchema(() =>
  z.enum([
    ...chatActionSchemaV15.options,
    // `1.6`: the session-scoped escalation for provider builds whose per-item
    // command stop doesn't exist (see `individualStopUnavailable` on command
    // background items). The renderer gates sending on that capability field
    // being present, so an old host is never asked for an action it lacks.
    "stopBackgroundSession",
    // `1.7`: requeue an existing detached interview delivery. The action names
    // immutable outbox identities so retry cannot create another settlement.
    "interviewDeliveryRetry",
  ]),
);

const chatActionSchemaV110ToV114 = lazySchema(() =>
  z.enum([
    ...chatActionSchemaV17ToV19.options,
    // `1.10`: the fallback grace card's menu open/close.
    //
    // STREAM actions, not unary RPCs, and deliberately so: `holdForChoice`
    // freezes the remaining grace window and acks a lease token, and a lease
    // has to bind to the subscription that owns it. A unary call cannot name
    // its owning subscription - it has no `connectionId` on the wire - so two
    // windows opening the same menu would be indistinguishable. Sent here, the
    // lease binds to the stream's `connectionId` for free, and subscriber
    // detach resumes the frozen remainder with no extra message.
    "fallback.holdForChoice",
    "fallback.releaseChoice",
  ]),
);
// Frozen action set of `chat.subscribe@1.15` through `@1.52`.
const chatActionSchemaV115ToV152 = lazySchema(() =>
  z.enum([
    ...chatActionSchemaV110ToV114.options,
    // `1.15`: a client has put a withdrawn opening's prompt back in its
    // composer, so the host may drop the copy it kept for that.
    "messageDeliveryRestored",
  ]),
);
const chatActionSchemaV154ToV167 = lazySchema(() =>
  z.enum([
    ...chatActionSchemaV115ToV152.options,
    // `1.54`: a person answers or decides a request an agent raised, or ends
    // the turn so the agent takes an answer now.
    "requestAnswer",
    "requestDecide",
    "requestInterruptNow",
    "requestProvideSecret",
  ]),
);
const chatActionSchemaV168ToV169 = lazySchema(() =>
  z.enum([...chatActionSchemaV154ToV167.options, "dismissWaitingTrigger"]),
);
export const chatActionSchema = lazySchema(() =>
  z.enum([...chatActionSchemaV168ToV169.options, "requestSecretSaved"]),
);
export type ChatAction = z.infer<typeof chatActionSchema>;

// `1.6` is a shipped RC line. Keep its action-ack vocabulary frozen instead
// of allowing the live `1.7` retry literal to leak through an ack.
export const chatActionSchemaV16 = lazySchema(() =>
  z.enum([...chatActionSchemaV15.options, "stopBackgroundSession"]),
);

/**
 * One file in the chat-level **accumulated changes** view (the pinned panel
 * above the composer). Mirrors the `file_change` content block so the
 * renderer can reuse its diff components, but the `before`/`after` here are
 * cumulative: `beforeContent` is the snapshot captured the *first* time the
 * file was edited in the chat, `afterContent` is the file's *current* on-disk
 * content. Files whose current content equals their first snapshot are omitted
 * (already reverted / unchanged). `undoable` reflects whether that first
 * snapshot can be restored.
 */
export const chatAccumulatedFileChangeSchema = lazySchema(() =>
  z.object({
    filePath: z.string(),
    operation: checkpointFileOperationSchema,
    diffSource: diffSourceSchema,
    beforeContent: z.string().nullable(),
    afterContent: z.string().nullable(),
    reason: fileEditReasonSchema,
    undoable: z.boolean(),
    // Present + non-null ⇒ this accumulated change is a Traycer artifact
    // `index.md`. The panel renders it as a titled artifact row (click → diff,
    // per-row undo) rather than a raw file path. Carried through from the manifest
    // entry's tag. Optional for the same reasons as the manifest entry's tag.
    artifact: checkpointArtifactTagSchema.nullish(),
  }),
);
const chatAccumulatedFileChangeSchemaPreHtml = lazySchema(() =>
  chatAccumulatedFileChangeSchema.extend({
    artifact: checkpointArtifactTagSchemaPreHtml.nullish(),
  }),
);
export type ChatAccumulatedFileChange = z.infer<
  typeof chatAccumulatedFileChangeSchema
>;

/**
 * One currently-running background work item in this chat - a backgrounded
 * subagent, a `run_in_background` command, a Monitor, a scheduled wakeup, or
 * (from `chat.subscribe@1.3`) a workflow run. The host is the only
 * correctness source for the running set: it removes an item in the same update
 * cycle that finalizes the originating transcript card. Surfaced so the
 * renderer can list running items above the composer, scroll to / expand the
 * originating card, and stop them.
 *
 * `taskId` is the SDK task id - the stop handle and identity. `blockId` is the
 * rendered card's block id (a subagent's `blockId` equals its `taskId`; a
 * command/monitor's equals its originating `toolUseId`), used to scroll/expand.
 * Host-internal scheduling metadata such as tool-use id and start time must not
 * leak onto this wire contract.
 */
const backgroundItemBaseFields = {
  taskId: lazySchema(() => z.string()),
  title: lazySchema(() => z.string()),
  blockId: lazySchema(() => z.string()),
  // Parent task id for nested background items. Optional/defaulted so a
  // new-client parse of an old-host frame succeeds, while old clients strip it.
  parentTaskId: lazySchema(() => z.string().nullable().default(null)),
} as const;

// ─── Frozen `chat.subscribe@1.2` background-item shapes (pre-`workflow`) ───
//
// Kept so frozen snapshot/turnStateChanged frame schemas parse only shapes a
// real 1.2 peer could produce. Do not add the 1.3-only `workflow` kind here -
// a 1.2 peer must never observe it.
export const backgroundItemKindSchemaV12 = lazySchema(() =>
  z.enum(["subagent", "command", "monitor", "wakeup"]),
);

const runningBackgroundItemKindSchema = lazySchema(() =>
  z.enum(["subagent", "command", "monitor"]),
);

const runningBackgroundItemSchema = lazySchema(() =>
  z.object({
    ...backgroundItemBaseFields,
    kind: runningBackgroundItemKindSchema,
    // Epoch milliseconds when a wakeup item is scheduled to fire. Null for
    // ordinary background work and optional for old-host compatibility.
    scheduledFor: z.number().nullable().default(null),
  }),
);

const wakeupBackgroundItemSchema = lazySchema(() =>
  z.object({
    ...backgroundItemBaseFields,
    kind: z.literal("wakeup"),
    // Wakeup items represent a concrete scheduled wake and must carry its due
    // timestamp. Parent metadata remains defaulted for old-host compatibility.
    scheduledFor: z.number(),
  }),
);

export const backgroundItemSchemaV12 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    runningBackgroundItemSchema,
    wakeupBackgroundItemSchema,
  ]),
);

// One currently-running WORKFLOW background item (`chat.subscribe@1.3`) - the
// aggregate view of a Workflow tool run, not a per-fleet-agent row (inner
// `agent()` calls have no individually addressable identity on the wire - see
// the detection findings). `phase`/`activeLabel` mirror the rotating
// `task_progress` line; `agentsStarted`/`agentsFinished` are fleet counts.
// All nullable-defaulted so a snapshot taken before any progress arrives still
// parses.
const workflowBackgroundItemSchema = lazySchema(() =>
  z.object({
    ...backgroundItemBaseFields,
    kind: z.literal("workflow"),
    phase: z.string().nullable().default(null),
    activeLabel: z.string().nullable().default(null),
    agentsStarted: z.number().nullable().default(null),
    agentsFinished: z.number().nullable().default(null),
  }),
);

// ─── Frozen `chat.subscribe@1.3` background-item shapes (pre-`mcp`) ────────
//
// `1.4` adds the `mcp` kind below. A released ≤1.3 peer must never observe
// it - the host degrades `mcp` items to `command` for those lines - and these
// frozen schemas keep the `1.3` frames parsing only shapes a real 1.3 peer
// could produce. Do not add `1.4`-only kinds here.
export const backgroundItemKindSchemaV13 = lazySchema(() =>
  z.enum([...backgroundItemKindSchemaV12.options, "workflow"]),
);
export const backgroundItemSchemaV13 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...backgroundItemSchemaV12.def.options,
    workflowBackgroundItemSchema,
  ]),
);

// One currently-running MCP background item (`chat.subscribe@1.4`) - an MCP
// tool call the CLI moved to the background after it outlived the
// auto-background threshold (CLI 2.1.212+, `task_started` with task_type
// "mcp_task"). Unlike a `command` row there is no shell command line to echo:
// `serverName`/`toolName` carry the MCP identity (split from
// `mcp__<server>__<tool>`) so the renderer can title the row and give MCP
// work its own presentation instead of a pseudo-command one.
const mcpBackgroundItemSchema = lazySchema(() =>
  z.object({
    ...backgroundItemBaseFields,
    kind: z.literal("mcp"),
    serverName: z.string(),
    toolName: z.string(),
    // Epoch ms of the promotion moment (the CLI's `task_started`), anchoring the
    // row's live elapsed counter. Nullable-defaulted so a frame from a host that
    // predates the field still parses; the renderer hides the counter on null.
    startedAt: z.number().nullable().default(null),
  }),
);

export const backgroundItemKindSchemaV14ToV19 = lazySchema(() =>
  z.enum([...backgroundItemKindSchemaV13.options, "mcp"]),
);

export const backgroundItemKindSchema = lazySchema(() =>
  z.enum([
    ...backgroundItemKindSchemaV14ToV19.options,
    // `1.10`: a chat parked on a provider's rate-limit reset by the fallback
    // engine's wait rung. It is background work in the sense that matters to
    // this panel - the chat is doing something, the user can see when it will
    // end, and the user can stop it - even though nothing is executing.
    "fallback-wait",
    // `1.20`: a job the model scheduled with the CLI's cron tools. Unlike
    // every kind above it has no stop control - see `cronBackgroundItemSchema`.
    "cron",
  ]),
);
export type BackgroundItemKind = z.infer<typeof backgroundItemKindSchema>;

// ─── Frozen `chat.subscribe@1.4–1.5` background-item shapes ────────────────
//
// `1.6` splits `command` out of the shared running-item shape below so it can
// carry `individualStopUnavailable`. A released ≤1.5 peer must never observe
// that key - this frozen union keeps the released `1.4`/`1.5` frames parsing
// only shapes a real peer of those lines could produce. Do not add
// `1.6`-only fields here.
export const backgroundItemSchemaV14ToV15 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...backgroundItemSchemaV13.def.options,
    mcpBackgroundItemSchema,
  ]),
);

// ─── Live background-item shapes (`chat.subscribe@1.6`) ────────────────────

const subagentOrMonitorBackgroundItemSchema = lazySchema(() =>
  z.object({
    ...backgroundItemBaseFields,
    kind: z.enum(["subagent", "monitor"]),
    scheduledFor: z.number().nullable().default(null),
  }),
);

// A `command` row splits from the shared running-item shape on `1.6` to say
// whether its own stop button can work. Some provider builds run commands in
// the background but expose no per-command stop (e.g. codex below the
// background-terminals floor); the panel needs that fact BEFORE the user
// clicks, not as a failing ack after.
const commandBackgroundItemSchema = lazySchema(() =>
  z.object({
    ...backgroundItemBaseFields,
    kind: z.literal("command"),
    scheduledFor: z.number().nullable().default(null),
    // Present ⇒ this command cannot be stopped individually on the provider
    // build that owns it, and only a session-scoped stop can end it. Carries
    // the copy ingredients (provider display name, minimum version with the
    // per-command lever) as DATA so the renderer never hardcodes a provider
    // version. Null (the default, and what every non-gated host sends) ⇒ the
    // per-item stop works normally.
    individualStopUnavailable: z
      .object({
        providerLabel: z.string(),
        minVersion: z.string().nullable(),
      })
      .nullable()
      .default(null),
  }),
);

// ─── Frozen `chat.subscribe@1.6–1.9` background-item shapes ────────────────
//
// `1.10` adds the `fallback-wait` kind below. Every line through `1.9` binds
// this union, which is a literal pre-image rather than an alias for the live
// one: `1.6`-`1.9` have all shipped, and an alias over a schema that grows is
// not a freeze. A released peer's decoder is a
// closed discriminated union - an unknown `kind` fails the WHOLE frame, not
// just the row - so the host degrades a wait item out of those lines'
// `backgroundItems` rather than sending one.
export const backgroundItemSchemaPreFallbackWait = lazySchema(() =>
  z.discriminatedUnion("kind", [
    subagentOrMonitorBackgroundItemSchema,
    commandBackgroundItemSchema,
    wakeupBackgroundItemSchema,
    workflowBackgroundItemSchema,
    mcpBackgroundItemSchema,
  ]),
);

// ─── Live background-item shapes (`chat.subscribe@1.10`) ───────────────────

/**
 * A chat parked on a provider rate-limit reset by the fallback engine's wait
 * rung (`chat.subscribe@1.10`).
 *
 * `scheduledFor` is REQUIRED, like a wakeup's: a wait exists because a
 * verified reset boundary was read, so a wait row without one is a
 * contradiction, not a degraded row. `providerId` and `profileLabel` name the
 * account being waited on - the row's identity chip - so the panel never has
 * to join against a providers list to title itself; `profileLabel` is null for
 * the ambient (unnamed) profile, which is a real state and not a missing one.
 */
const fallbackWaitBackgroundItemSchema = lazySchema(() =>
  z.object({
    ...backgroundItemBaseFields,
    kind: z.literal("fallback-wait"),
    scheduledFor: z.number(),
    providerId: z.string(),
    profileLabel: z.string().nullable(),
  }),
);

// ─── Frozen `chat.subscribe@1.10–1.19` background-item shapes ──────────────
//
// `1.20` adds the `cron` kind below. Every line from `1.10` through `1.19`
// binds this union - the live one as it stood when `1.20` opened above it -
// and not an alias for the live one, for the reason the pre-`fallback-wait`
// freeze above gives: a released peer's decoder is a closed discriminated
// union, so an unknown `kind` fails the WHOLE frame. The host omits a cron
// item from those lines' `backgroundItems` rather than sending one.
export const backgroundItemSchemaPreCron = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...backgroundItemSchemaPreFallbackWait.def.options,
    fallbackWaitBackgroundItemSchema,
  ]),
);

// ─── Frozen `chat.subscribe@1.20–1.23` background-item shapes ──────────────

/**
 * A job the model scheduled with the CLI's `CronCreate` tool
 * (`chat.subscribe@1.20`).
 *
 * Its own kind rather than a reused `wakeup`, and the differences are the
 * reason:
 *
 * - **Optional next run (`1.24`).** `scheduledFor` is the CLI's reported
 *   next-fire time, never a host calculation from the schedule. It may be
 *   null when the CLI has not supplied it, it has passed, or the session's
 *   armed idle-teardown deadline is no later than the fire. A client must
 *   never render a past value as a future run. The row still states the
 *   schedule (`humanSchedule`, e.g. "Every 5 minutes", with the raw
 *   `schedule` expression beside it) and never a countdown.
 * - **No stop affordance, by construction.** A job ends only when the model
 *   deletes it (`CronDelete` is a model tool call and nothing else) or when its
 *   session ends. The wake-cancel path cannot delete a CLI job, so a client
 *   must not offer `stopBackgroundItem` for this kind and a host must refuse
 *   one. A cron-fired turn that is RUNNING is stopped with the ordinary Stop.
 * - **Never a live background signal.** A job keeps no session alive and holds
 *   no process; it is listed so a scheduled job is visible, not so it can be
 *   managed from the panel.
 *
 * Identity rides the shared base fields: `taskId` is the CLI's job id (the
 * same id a lost job is reported under) and `title` is `humanSchedule`.
 * `prompt` is the model-authored text the job re-sends, rendered as plain
 * text. `recurring` is false for a one-shot job.
 */
const cronBackgroundItemSchemaV120ToV123 = lazySchema(() =>
  z.object({
    ...backgroundItemBaseFields,
    kind: z.literal("cron"),
    schedule: z.string(),
    humanSchedule: z.string(),
    prompt: z.string(),
    recurring: z.boolean(),
  }),
);

// A literal pre-image: a released peer on 1.20–1.23 must never receive the
// next-run key, even though its Zod object could silently drop it on parse.
export const backgroundItemSchemaPreCronNextRun = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...backgroundItemSchemaPreCron.def.options,
    cronBackgroundItemSchemaV120ToV123,
  ]),
);

// ─── Live background-item shapes (`chat.subscribe@1.24`) ───────────────────

const cronBackgroundItemSchema = lazySchema(() =>
  cronBackgroundItemSchemaV120ToV123.extend({
    scheduledFor: z.number().nullable().default(null),
  }),
);

export const backgroundItemSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...backgroundItemSchemaPreCron.def.options,
    cronBackgroundItemSchema,
  ]),
);
export type BackgroundItem = z.infer<typeof backgroundItemSchema>;
export type CommandBackgroundItem = z.infer<typeof commandBackgroundItemSchema>;
export type FallbackWaitBackgroundItem = z.infer<
  typeof fallbackWaitBackgroundItemSchema
>;
export type CronBackgroundItem = z.infer<typeof cronBackgroundItemSchema>;

export const chatActionAckStatusSchema = lazySchema(() =>
  z.enum(["accepted", "rejected"]),
);
export type ChatActionAckStatus = z.infer<typeof chatActionAckStatusSchema>;

export { chatRunSettingsSchema, chatRunSettingsSchemaPreUltracode };
export type { ChatRunSettings };

export const chatQueueDeliveryPolicySchema = lazySchema(() =>
  z.enum(["auto", "after_safe_point", "after_turn"]),
);
export type ChatQueueDeliveryPolicy = z.infer<
  typeof chatQueueDeliveryPolicySchema
>;

export const chatQueueItemDeliverySchema = lazySchema(() =>
  z.enum(["same_turn", "next_turn"]),
);
export type ChatQueueItemDelivery = z.infer<typeof chatQueueItemDeliverySchema>;

export const chatQueueItemStatusSchema = lazySchema(() =>
  z.enum([
    "pending",
    "steer_requested",
    "steering",
    "injected",
    "fallback",
    "paused",
  ]),
);
export type ChatQueueItemStatus = z.infer<typeof chatQueueItemStatusSchema>;

export const chatQueueSteerRequestSchema = lazySchema(() =>
  z.object({
    mode: chatQueueSteerModeSchema,
    targetTurnId: z.string(),
    requestedAt: z.number(),
  }),
);
export type ChatQueueSteerRequest = z.infer<typeof chatQueueSteerRequestSchema>;

/**
 * A prompt someone put in the queue - a user send, or an A2A response received
 * from another agent (the `sender` discriminates). Carries the message content
 * and the settings tuple its turn will run under.
 */
export const chatQueuedPromptItemSchemaPreCanvas = lazySchema(() =>
  z.object({
    // Defaulted so every pre-`1.6` payload parses as a prompt item with no
    // migration: persisted `queue.added` metadata written by older hosts, and
    // frames from a `1.5` host parsed by a newer GUI, both carry no `kind`.
    kind: z.literal("prompt").default("prompt"),
    queueItemId: z.string(),
    messageId: z.string(),
    message: userMessagePayloadSchemaPreCanvas,
    sender: userMessageSenderSchema,
    settings: chatRunSettingsSchemaPreUltracode,
    // Billing/account context the queued turn runs under. Global app-wide
    // selection (not per-chat), captured from the send frame at queue time.
    // Defaulted PERSONAL so older queued items still parse.
    accountContext: accountContextSchema.default(DEFAULT_ACCOUNT_CONTEXT),
    // The machine the queued message was sent from (the send frame's
    // `sentFromHostId`), captured at queue time like `accountContext`, so a
    // queued send is placed by where it was SENT from rather than where the
    // queue happened to drain. The queue is durable, so it is defaulted: a row
    // written before the key rehydrates as "no machine named". Null for every
    // host-authored item (A2A prompts, deliveries). Lives on the live item
    // (`chat.subscribe@1.17`) only: `1.13`–`1.16` bind the hand-frozen
    // `chatQueuedPromptItemSchemaPreSentFromHost` below, and every line below
    // `1.13` the hand-frozen `chatQueuedPromptItemSchemaPreAuto`, neither of
    // which has the key.
    sentFromHostId: z.string().nullable().default(null),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    status: chatQueueItemStatusSchema.default("pending"),
    targetTurnId: z.string().nullable().default(null),
    steerRequest: chatQueueSteerRequestSchema.nullable().default(null),
    fallbackReason: z.string().nullable().default(null),
    // Whether the host holds this prompt for a provider sign-in
    // (`chat.subscribe@1.28`): an agent's prompt that arrived while its
    // provider was signed out, paused until the sign-in returns. It is the one
    // agent-sent item a person may cancel, so the GUI keys that control on it.
    // Spelled `.optional()` for the reason the queue's `pausedReason` is: a
    // defaulted key is REQUIRED on the inferred type, and this item is built
    // as an object literal across the host, the GUI and their suites. Absent
    // reads as false. Lines below `1.28` bind the hand-frozen
    // `chatQueuedPromptItemSchemaPreSignInParked`, so a peer on one strips it.
    signInParked: z.boolean().optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);
export type ChatQueuedPromptItem = z.infer<typeof chatQueuedPromptItemSchema>;

/**
 * Wire-freeze copy of the queued prompt item as every line from
 * `chat.subscribe@1.17` through `@1.27` ships it: the live item without the
 * `signInParked` that `1.28` added. Hand-frozen field-for-field, NOT
 * `.omit()`-derived from the live item, so a later key cannot reach those
 * lines through it. Bound to every queue union those lines bind, closed and
 * open alike.
 */
const chatQueuedPromptItemSchemaPreSignInParked = lazySchema(() =>
  z.object({
    kind: z.literal("prompt").default("prompt"),
    queueItemId: z.string(),
    messageId: z.string(),
    message: userMessagePayloadSchemaPreCanvas,
    sender: userMessageSenderSchema,
    settings: chatRunSettingsSchemaPreUltracode,
    accountContext: accountContextSchema.default(DEFAULT_ACCOUNT_CONTEXT),
    sentFromHostId: z.string().nullable().default(null),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    status: chatQueueItemStatusSchema.default("pending"),
    targetTurnId: z.string().nullable().default(null),
    steerRequest: chatQueueSteerRequestSchema.nullable().default(null),
    fallbackReason: z.string().nullable().default(null),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);

/**
 * A pending delivery of a managed command's output (a Monitor's log digest, a
 * backgrounded shell's completion digest) into this chat's next turn.
 *
 * Deliberately CONTENT-FREE: the digest is rendered from the command's log and
 * delivery cursor at dispatch, so the item carries only the durable dispatch
 * key and a label for the queue chip. There is no `message`/`sender`/
 * `messageId` to fabricate, and no `settings`/`accountContext` stamp to go
 * stale - dispatch runs on the chat's *current* settings. There is no
 * `steerRequest` either: a delivery is never hand-steered by a person, so that
 * state stays unrepresentable rather than merely unused.
 *
 * `delivery`/`targetTurnId` ARE carried, because a digest that comes due while
 * the consuming agent is mid-turn on a harness that can take a mid-turn
 * injection AND report whether the provider consumed it is injected into that
 * turn rather than waiting for it to end. Every other case - unsupported
 * harness, idle agent, exhausted budget - stays `next_turn`, which is the
 * universal fallback.
 *
 * The shared `queueItemId`/`status`/timestamp fields are what keep the
 * status-only machinery (reorder, queue pause, runnability) working across the
 * union without narrowing.
 */
export const chatQueuedManagedCommandItemSchema = lazySchema(() =>
  z.object({
    kind: z.literal("managed-command"),
    queueItemId: z.string(),
    // Durable dispatch key: the render is keyed by this, not by a closure, so an
    // item rehydrated after a host restart dispatches identically.
    commandId: z.string(),
    // The command's human label (the shell's description), shown on the queue
    // chip.
    description: z.string(),
    // Whether the shell this delivery came from is monitoring, so the chip can
    // carry the same watcher glyph its row does.
    //
    // Nullable and defaulted rather than required even though this line is
    // unshipped: the queue is DURABLE, so an item written by an earlier build of
    // this same line must still rehydrate. Absent means "not recorded", which the
    // chip renders generically - it never stands in for a guessed flag.
    monitoring: z.boolean().nullable().default(null),
    // The host the shell runs on when that is not the chat's own host (a shell
    // created through a cross-host dial), so the chip can open the output
    // window there while the delivery is still queued. Null - and absent, for
    // an item written before the key - means the chat's own host. Added on
    // `chat.subscribe@1.11`; every line through `1.10` binds the pre-shell-host
    // freeze below, and a peer on one of them drops the key on parse.
    hostId: z.string().nullable().default(null),
    // Whether this digest opens its own turn or lands inside the turn already
    // running. Defaulted `next_turn` so a row written by an earlier build of this
    // line - and every delivery that has no eligible turn to join - rehydrates as
    // the fallback shape.
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    // The turn a `same_turn` delivery is aimed at. A turn that ends before the
    // injection lands leaves this pointing at a finished turn, which is exactly
    // the signal that returns the item to `next_turn`.
    targetTurnId: z.string().nullable().default(null),
    // Narrower than the prompt lifecycle enum on purpose. `steering` (handed to
    // the runtime, awaiting its delivery outcome) is the only steering state a
    // delivery can reach: `steer_requested` is a person hand-steering, `injected`
    // is a row rendered in the transcript, and `fallback` carries a reason string
    // the content-free variant has nowhere to put - all three stay
    // unrepresentable here.
    status: z.enum(["pending", "steering", "paused"]).default("pending"),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);
export type ChatQueuedManagedCommandItem = z.infer<
  typeof chatQueuedManagedCommandItemSchema
>;

/**
 * The one notification a port forward raises - it went to `interrupted` -
 * waiting to open a turn in the chat of the agent that owns it
 * (`chat.subscribe@1.14`).
 *
 * CONTENT-FREE for the same reasons the managed-command item is: the wake text
 * is rendered from the forward's record at dispatch, so the item carries only
 * its durable key (`forwardId`) and a label for the queue chip. It is its own
 * arm rather than a managed-command item under a borrowed key because the chip
 * is a DOOR: a managed-command chip opens a shell's output window, and a
 * forward has none.
 *
 * Same narrowed status enum as the managed-command arm, and the same
 * `delivery` / `targetTurnId` pair, so the status-only queue machinery
 * (reorder, pause, runnability) works across the union without narrowing.
 *
 * A peer at `1.13` or below is never sent one: the host's per-minor frame
 * projection OMITS it, from the queue and from the queue events alike, since
 * there is no sibling shape to degrade it into.
 */
export const chatQueuedPortForwardItemSchema = lazySchema(() =>
  z.object({
    kind: z.literal("port-forward"),
    queueItemId: z.string(),
    forwardId: z.string(),
    description: z.string(),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    targetTurnId: z.string().nullable().default(null),
    status: z.enum(["pending", "steering", "paused"]).default("pending"),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);
export type ChatQueuedPortForwardItem = z.infer<
  typeof chatQueuedPortForwardItemSchema
>;

/**
 * One human message in a bot's conversation waiting to reach the bot's trunk
 * (Tracy Bots, `chat.subscribe@1.25`). Queued on the TRUNK chat, never on the
 * conversation record, which carries only user and bot-reply rows.
 *
 * CONTENT-FREE like the two host-authored arms above it: the trunk's prompt
 * is rendered at dispatch from the conversation record - the message, its
 * request id and a capped window of what came before - so the item carries
 * only its durable keys (`conversationId`, `messageId`, `requestId`) and a
 * label for the queue chip. Its own arm rather than a prompt item because a
 * prompt item IS the message, and this is a pointer to a row that already
 * exists in another record; a redelivery after a crash therefore re-reads
 * that row rather than duplicating it.
 *
 * Same narrowed status enum and `delivery` / `targetTurnId` pair as the other
 * host-authored arms, so the status-only queue machinery works across the
 * union without narrowing. A peer below `1.25` is never sent one: the host's
 * per-minor frame projection OMITS it, from the queue and from the queue
 * events alike, as it omits the port-forward item below `1.14`.
 */
export const chatQueuedConversationMessageItemSchema = lazySchema(() =>
  z.object({
    kind: z.literal("conversation-message"),
    queueItemId: z.string(),
    conversationId: z.string(),
    messageId: z.string(),
    requestId: z.string(),
    description: z.string(),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    targetTurnId: z.string().nullable().default(null),
    status: z.enum(["pending", "steering", "paused"]).default("pending"),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);
export type ChatQueuedConversationMessageItem = z.infer<
  typeof chatQueuedConversationMessageItemSchema
>;

/**
 * A check-in on the tasks a bot tracks, waiting to reach the bot's trunk
 * (Tracy Bots, `chat.subscribe@1.26`). Queued on the TRUNK chat, like the
 * conversation-message item above it.
 *
 * CONTENT-FREE like every other host-authored arm, and more so: the item
 * carries no task ids. The host composes the report at dispatch from its own
 * records - which tasks are due, what changed in each since its last
 * check-in - so a check-in that queues while the trunk is mid-turn, and the
 * check-ins that fall due while it waits, all coalesce into THIS item and
 * one turn. The item is one per trunk at a time; `description` is the chip's
 * label and nothing more.
 *
 * Same narrowed status enum and `delivery` / `targetTurnId` pair as the other
 * host-authored arms. A peer below `1.26` is never sent one: the host's
 * per-minor frame projection OMITS it, from the queue and from the queue
 * events alike, as it omits the conversation-message item below `1.25`.
 */
export const chatQueuedTaskCheckinItemSchema = lazySchema(() =>
  z.object({
    kind: z.literal("task-checkin"),
    queueItemId: z.string(),
    description: z.string(),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    targetTurnId: z.string().nullable().default(null),
    status: z.enum(["pending", "steering", "paused"]).default("pending"),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);
export type ChatQueuedTaskCheckinItem = z.infer<
  typeof chatQueuedTaskCheckinItemSchema
>;

/**
 * The nudge that a tracked task's periodic check-in is overdue (Tracy Bots,
 * `chat.subscribe@1.27`): the task's host has not composed one for a whole
 * period past its due time, so that machine is off, has not opened the task,
 * or cannot reach the cloud. Queued on the TRUNK chat, like the task-checkin
 * item above it, and CONTENT-FREE the same way: the overdue set is read from
 * the bot's cloud row at dispatch, one item per trunk at a time, every task
 * found overdue while it waits riding it. `description` is the chip's label
 * and nothing more.
 *
 * Same narrowed status enum and `delivery` / `targetTurnId` pair as the other
 * host-authored arms. A peer below `1.27` is never sent one: the host's
 * per-minor frame projection OMITS it, from the queue and from the queue
 * events alike, as it omits the task-checkin item below `1.26`.
 */
export const chatQueuedTaskOverdueItemSchema = lazySchema(() =>
  z.object({
    kind: z.literal("task-overdue"),
    queueItemId: z.string(),
    description: z.string(),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    targetTurnId: z.string().nullable().default(null),
    status: z.enum(["pending", "steering", "paused"]).default("pending"),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);
export type ChatQueuedTaskOverdueItem = z.infer<
  typeof chatQueuedTaskOverdueItemSchema
>;

/**
 * The ask that the environment's main bot curate its shared memory
 * (Tracy Bots, `chat.subscribe@1.35`): the memory tag every bot of the
 * environment reads has passed its ceiling. Queued on the main bot's TRUNK
 * chat, by the host that runs it, and CONTENT-FREE like the task-checkin and
 * task-overdue items: the usage is read from the environment room at
 * dispatch, one item per trunk at a time. `description` is the chip's label
 * and nothing more.
 *
 * Same narrowed status enum and `delivery` / `targetTurnId` pair as the other
 * host-authored arms. A peer below `1.35` is never sent one: the host's
 * per-minor frame projection OMITS it, from the queue and from the queue
 * events alike, as it omits the task-overdue item below `1.27`.
 *
 * No host queues one any more, and bots keep no memory. The arm stays because
 * hosts on `1.35` and later may still send one, and a saved `queue.*` event
 * that holds one fails to read as a whole if this arm is missing.
 */
export const chatQueuedMemoryCurationItemSchema = lazySchema(() =>
  z.object({
    kind: z.literal("memory-curation"),
    queueItemId: z.string(),
    description: z.string(),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    targetTurnId: z.string().nullable().default(null),
    status: z.enum(["pending", "steering", "paused"]).default("pending"),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);
export type ChatQueuedMemoryCurationItem = z.infer<
  typeof chatQueuedMemoryCurationItemSchema
>;

/**
 * One row of the person's notification feed as a digest lists it (Tracy
 * Bots T84). `entity` is what the row addresses - a task, a chat of one, or
 * a bot - with the title the feed knows for it, `null` for a row that
 * addresses none. `severity` and `operation` are the feed's own strings,
 * open on purpose: a feed value a peer has never heard of still decodes.
 * `read` is the row's read state when the digest was composed.
 */
export const chatNotificationDigestRowSchema = lazySchema(() =>
  z.object({
    notificationId: z.string(),
    entity: z
      .object({
        kind: z.enum(["task", "chat", "bot"]),
        id: z.string(),
        title: z.string().nullable(),
      })
      .nullable(),
    severity: z.string(),
    operation: z.string(),
    title: z.string(),
    at: z.number(),
    read: z.boolean(),
  }),
);
export type ChatNotificationDigestRow = z.infer<
  typeof chatNotificationDigestRowSchema
>;

/**
 * A digest of the person's notification feed, waiting to reach the bot chat
 * that subscribed to it (Tracy Bots T84, `chat.subscribe@1.39`): the trunk or
 * a thread session of a personal bot. Unlike the arms above it CARRIES its
 * content, composed by the bot's host when the item is queued: the window it
 * covers (`fromVersion` exclusive to `throughVersion` inclusive, in feed
 * versions, and the wall-clock span; `from` is `null` when the window
 * restarted from the feed's current snapshot because the last one fell out of
 * the feed's retention), the rows that need the person (`attention`), the
 * other rows of the window unless the subscription is attention-only
 * (`recent`, `null` then), and whether rows past the cap were left for the
 * next digest (`truncated`). `description` is the chip's label.
 *
 * Same narrowed status enum and `delivery` / `targetTurnId` pair as the other
 * host-authored arms. A peer below `1.39` is never sent one: the host's
 * per-minor frame projection OMITS it, from the queue and from the queue
 * events alike, as it omits the memory-curation item below `1.35`.
 */
export const chatQueuedNotificationDigestItemSchema = lazySchema(() =>
  z.object({
    kind: z.literal("notification-digest"),
    queueItemId: z.string(),
    description: z.string(),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    targetTurnId: z.string().nullable().default(null),
    status: z.enum(["pending", "steering", "paused"]).default("pending"),
    createdAt: z.number(),
    updatedAt: z.number(),
    window: z.object({
      fromVersion: z.number().int().nonnegative(),
      throughVersion: z.number().int().nonnegative(),
      from: z.number().nullable(),
      through: z.number(),
    }),
    attention: z.array(chatNotificationDigestRowSchema),
    recent: z.array(chatNotificationDigestRowSchema).nullable(),
    truncated: z.boolean(),
  }),
);
export type ChatQueuedNotificationDigestItem = z.infer<
  typeof chatQueuedNotificationDigestItemSchema
>;

// A plain `z.union` with the REQUIRED-`kind` arms FIRST - deliberately not
// a `z.discriminatedUnion`, which rejects a payload missing the discriminant
// even when the literal is defaulted (verified against this repo's zod). Legacy
// payloads carry no `kind`: they fail every host-authored arm (whose `kind` is
// required) and land on the prompt arm, where the default fills the
// discriminant in. The prompt arm must therefore stay LAST. The inferred TS
// type is still a proper discriminated union on `kind`, so `switch`/narrowing
// stay exhaustive for consumers.
export const chatQueuedItemSchemaPreCanvas = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedPromptItemSchemaPreCanvas,
  ]),
);
export type ChatQueuedItem = z.infer<typeof chatQueuedItemSchema>;

// Wire-freeze of the queued-item union as `chat.subscribe@1.17` through
// `@1.21` ship it: the three arms that existed before `1.25` added the
// conversation-message item. Written out as its own union, NOT derived from
// the live one, so a later arm cannot reach those lines through it. Bound by
// `chatQueueStateSchemaPrePausedReason` (`1.17`) and
// `chatQueueStateSchemaPreConversation` (`1.18`-`1.21`). Its prompt arm is
// the pre-`1.28` copy, without `signInParked`.
const chatQueuedItemSchemaPreConversation = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedPromptItemSchemaPreSignInParked,
  ]),
);

export const chatQueueStateSchemaPreCanvas = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPreCanvas),
    // Why the queue is paused, as the host knows it (`chat.subscribe@1.18`):
    // `"turn_error"`, `"routing"`, `"queued_prompt"`, `"managed_command"`,
    // `"user"`, and whatever the host adds later. An OPEN string, not an enum:
    // a reason a released client has never heard of must still leave it a
    // queue it can decode, and a client that does not recognise one renders
    // the generic paused pill. Lines `1.13`-`1.17` bind hand-frozen queue
    // states without the key (`chatQueueStateSchemaPrePausedReason` and the
    // older freezes below), so a peer on one of them strips it.
    //
    // `null` means the host says the queue is not paused; ABSENT means NOT
    // RECORDED - a host too old to say, or a queue this client built itself.
    // A reader folds both with `?? null` and renders the generic pill.
    // Spelled `.optional()` rather than `.default(null)`, as
    // `assistantMessageSchema.turnProfile` is: a defaulted key is REQUIRED on
    // the inferred type, and a queue state is built as an object literal
    // across the host, the GUI and their suites. What that costs is the
    // compiler's help on a COPY: a rebuild that picks fields
    // (`{ status: queue.status, items }`) now drops the reason silently
    // instead of failing to compile, so every rebuild must spread the queue
    // (`{ ...queue, items }`) - the GUI's `chat-queue-utils.ts` and
    // `chat-tile-lower-surfaces.tsx` rebuilds among them.
    pausedReason: z.string().nullable().optional(),
  }),
);
export type ChatQueueState = z.infer<typeof chatQueueStateSchema>;

// Wire-freeze of the queue as `chat.subscribe@1.18` through `@1.21` ship it:
// the live state (`pausedReason` included) over the pre-conversation item
// union. A hand-copied object, NOT `.extend()` off the live one, so a later
// key cannot reach those lines through it. Bound to their snapshot and
// `queueChanged` frames.
const chatQueueStateSchemaPreConversation = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPreConversation),
    pausedReason: z.string().nullable().optional(),
  }),
);
// ─── Open-harness-id queue (`chat.subscribe@1.22`) ──────────────────────────
//
// The live queue with the prompt item's `sender` reopened: an A2A prompt
// queued by an agent on a harness the peer cannot name is still a prompt the
// peer can show. `settings` stays the closed tuple - a queued prompt's settings
// are what its turn will RUN under, which the composer and the pickers key on,
// so a harness they cannot name still floors the chat (see
// `open-harness-wire.ts` for the heard / drive line). Derived from the live
// item, not hand-copied: a field added to the live prompt item must reach this
// line, and the plain `z.union` keeps the prompt arm LAST for the reason
// `chatQueuedItemSchemaPreCanvas` gives.
export const openChatQueuedPromptItemSchemaPreCanvas = lazySchema(() =>
  chatQueuedPromptItemSchemaPreCanvas.extend({
    sender: openUserMessageSenderSchema,
  }),
);
export type OpenChatQueuedPromptItem = z.infer<
  typeof openChatQueuedPromptItemSchema
>;
export const openChatQueuedItemSchemaPreCanvas = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    openChatQueuedPromptItemSchemaPreCanvas,
  ]),
);
export type OpenChatQueuedItem = z.infer<typeof openChatQueuedItemSchema>;
export const openChatQueueStateSchemaPreCanvas = lazySchema(() =>
  chatQueueStateSchemaPreCanvas.extend({
    items: z.array(openChatQueuedItemSchemaPreCanvas),
  }),
);
export type OpenChatQueueState = z.infer<typeof openChatQueueStateSchema>;

// Live 1.32 queue: the prompt payload carries canvas annotations.
export const chatQueuedPromptItemSchemaPreUltracode = lazySchema(() =>
  chatQueuedPromptItemSchemaPreCanvas.extend({
    message: userMessagePayloadSchemaPreSlack,
  }),
);

export const chatQueuedItemSchemaPreUltracode = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    chatQueuedPromptItemSchemaPreUltracode,
  ]),
);

export const chatQueueStateSchemaPreUltracode = lazySchema(() =>
  chatQueueStateSchemaPreCanvas.extend({
    items: z.array(chatQueuedItemSchemaPreUltracode),
  }),
);

export const openChatQueuedPromptItemSchemaPreUltracode = lazySchema(() =>
  chatQueuedPromptItemSchemaPreUltracode.extend({
    sender: openUserMessageSenderSchema,
  }),
);

export const openChatQueuedItemSchemaPreUltracode = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    openChatQueuedPromptItemSchemaPreUltracode,
  ]),
);

export const openChatQueueStateSchemaPreUltracode = lazySchema(() =>
  chatQueueStateSchemaPreUltracode.extend({
    items: z.array(openChatQueuedItemSchemaPreUltracode),
  }),
);

// Wire-freeze of the open queue as `chat.subscribe@1.35` through `@1.38` ship
// it: the seven arms that existed before `1.39` added the notification-digest
// item, over the live prompt item with its sender reopened. Its own union, NOT
// derived from the live open one, so a later arm cannot reach those lines
// through it. Bound to their snapshot and `queueChanged` frames.
const openChatQueuedItemSchemaPreNotificationDigest = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    openChatQueuedPromptItemSchemaPreUltracode,
  ]),
);
const openChatQueueStateSchemaPreNotificationDigest = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(openChatQueuedItemSchemaPreNotificationDigest),
    pausedReason: z.string().nullable().optional(),
  }),
);

// Wire-freeze of the open queue as `chat.subscribe@1.32` through `@1.34` ship
// it: the six arms that existed before `1.35` added the memory-curation item,
// over the live prompt item with its sender reopened. Its own union, NOT
// derived from the live open one, so a later arm cannot reach those lines
// through it. Bound to their snapshot and `queueChanged` frames.
const openChatQueuedItemSchemaPreMemoryCuration = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    openChatQueuedPromptItemSchemaPreUltracode,
  ]),
);
const openChatQueueStateSchemaPreMemoryCuration = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(openChatQueuedItemSchemaPreMemoryCuration),
    pausedReason: z.string().nullable().optional(),
  }),
);

// The open prompt item as `chat.subscribe@1.22` through `@1.27` ship it: the
// pre-`1.28` copy with its sender reopened. Bound to every open queue union
// those lines bind.
const openChatQueuedPromptItemSchemaPreSignInParked = lazySchema(() =>
  chatQueuedPromptItemSchemaPreSignInParked.extend({
    sender: openUserMessageSenderSchema,
  }),
);

// Wire-freeze of the open queue as `chat.subscribe@1.27` ships it: the live
// six arms, with the prompt item's sender reopened and without the
// `signInParked` that `1.28` added. Its own union, NOT derived from the live
// open one, so a later key cannot reach that line through it. Bound to its
// snapshot and `queueChanged` frames.
const openChatQueuedItemSchemaPreSignInParked = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    openChatQueuedPromptItemSchemaPreSignInParked,
  ]),
);
const openChatQueueStateSchemaPreSignInParked = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(openChatQueuedItemSchemaPreSignInParked),
    pausedReason: z.string().nullable().optional(),
  }),
);

// Wire-freeze of the open queue as `chat.subscribe@1.25` ships it: the four
// arms that existed before `1.26` added the task-checkin item, with the
// prompt item's sender reopened. Its own union, NOT derived from the live open
// one, so a later arm cannot reach that line through it. Bound to `1.25`'s
// snapshot and `queueChanged` frames.

const openChatQueuedItemSchemaPreTaskCheckin = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    openChatQueuedPromptItemSchemaPreSignInParked,
  ]),
);
const openChatQueueStateSchemaPreTaskCheckin = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(openChatQueuedItemSchemaPreTaskCheckin),
    pausedReason: z.string().nullable().optional(),
  }),
);

// Wire-freeze of the open queue as `chat.subscribe@1.26` ships it: the five
// arms that existed before `1.27` added the task-overdue item, with the
// prompt item's sender reopened. Its own union, NOT derived from the live open
// one, so a later arm cannot reach that line through it. Bound to `1.26`'s
// snapshot and `queueChanged` frames.
const openChatQueuedItemSchemaPreTaskOverdue = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    openChatQueuedPromptItemSchemaPreSignInParked,
  ]),
);
const openChatQueueStateSchemaPreTaskOverdue = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(openChatQueuedItemSchemaPreTaskOverdue),
    pausedReason: z.string().nullable().optional(),
  }),
);

// Wire-freeze of the open queue as `chat.subscribe@1.22` through `@1.24` ship
// it: the three pre-`1.25` arms with the prompt item's sender reopened. Its own
// union, NOT derived from the live open one, so the conversation-message arm
// cannot reach those lines through it. Bound to their snapshot and
// `queueChanged` frames.
const openChatQueuedItemSchemaPreConversation = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    openChatQueuedPromptItemSchemaPreSignInParked,
  ]),
);
const openChatQueueStateSchemaPreConversation = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(openChatQueuedItemSchemaPreConversation),
    pausedReason: z.string().nullable().optional(),
  }),
);

// Wire-freeze of the queue as `chat.subscribe@1.17` ships it: the three arms
// of that line and the live prompt item (sender host included), without the
// `pausedReason` that `1.18` added. A hand-copied object, NOT `.omit()` off the
// live one, so a later key cannot reach `1.17` through it. Bound to that
// line's snapshot and `queueChanged` frames.
const chatQueueStateSchemaPrePausedReason = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPreConversation),
  }),
);

/**
 * Wire-freeze copy of the queued prompt item as every line from
 * `chat.subscribe@1.13` through `@1.16` ships it: the live item without the
 * `sentFromHostId` that `1.17` added. Hand-frozen field-for-field, NOT
 * `.omit()`-derived from the live item, so a later key cannot reach those
 * lines through it - the derivation leak `chatQueuedPromptItemSchemaPreAuto`'s
 * own comment records. Bound to `1.13`'s pre-port-forward union and to the
 * `1.14`–`1.16` union below.
 */
const chatQueuedPromptItemSchemaPreSentFromHost = lazySchema(() =>
  z.object({
    kind: z.literal("prompt").default("prompt"),
    queueItemId: z.string(),
    messageId: z.string(),
    message: userMessagePayloadSchemaPreCanvas,
    sender: userMessageSenderSchema,
    settings: chatRunSettingsSchemaPreUltracode,
    accountContext: accountContextSchema.default(DEFAULT_ACCOUNT_CONTEXT),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    status: chatQueueItemStatusSchema.default("pending"),
    targetTurnId: z.string().nullable().default(null),
    steerRequest: chatQueueSteerRequestSchema.nullable().default(null),
    fallbackReason: z.string().nullable().default(null),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);

// Wire-freeze of the queue as `chat.subscribe@1.13` ships it: the two arms
// that existed before `1.14` added the port-forward item, with the prompt
// item as it was before `1.17` added the sender host. Written out as its own
// union, NOT derived from the live one, so a later arm cannot reach `1.13`
// through it. Bound to that line's snapshot and `queueChanged` frames.
const chatQueuedItemSchemaPrePortForward = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPromptItemSchemaPreSentFromHost,
  ]),
);
const chatQueueStateSchemaPrePortForward = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPrePortForward),
  }),
);

// Wire-freeze of the queue as `chat.subscribe@1.14` through `@1.16` ship it:
// the live three arms, with the prompt item as it was before `1.17` added the
// sender host. Same arm order as the live union, for the same `z.union`
// reasons. Bound to those lines' snapshot and `queueChanged` frames.
const chatQueuedItemSchemaPreSentFromHost = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedPromptItemSchemaPreSentFromHost,
  ]),
);
const chatQueueStateSchemaPreSentFromHost = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPreSentFromHost),
  }),
);

// Wire-freeze copy of the managed-command queue item as every line from
// `chat.subscribe@1.6` through `@1.10` ships it - the live item without the
// shell's `hostId` that `1.11` added. Bound to those lines' snapshot and
// `queueChanged` frames through `chatQueueStateSchemaPreShellHost` (and, for
// `1.6`, its own frozen union below). Hand-frozen field-for-field, NOT
// `.omit()` off the live shape.
const chatQueuedManagedCommandItemSchemaPreShellHost = lazySchema(() =>
  z.object({
    kind: z.literal("managed-command"),
    queueItemId: z.string(),
    commandId: z.string(),
    description: z.string(),
    monitoring: z.boolean().nullable().default(null),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    targetTurnId: z.string().nullable().default(null),
    status: z.enum(["pending", "steering", "paused"]).default("pending"),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);

// NOTE: main's `chatQueuedItemSchemaPreShellHost` /
// `chatQueueStateSchemaPreShellHost` (pre-shell-host item + LIVE prompt item)
// are deliberately NOT carried through this merge. They described the lines
// below `1.11` when `auto` did not exist; now that `auto` sits at `1.13`,
// every line below `1.11` is pre-`auto` as well, so that pairing describes no
// line that exists. `chatQueueStateSchemaPreShellHostPreAuto` below replaced
// all six of its bindings. The managed-command item above survives - `1.6`'s
// own union and the composed freeze both build on it.

/**
 * Wire-freeze of the queued prompt item as every line from `1.7` through
 * `1.12` ships it: the queued turn's `permissionMode` pre-`auto`, and no
 * `sentFromHostId`, which entered the live item at `1.13`.
 *
 * Hand-frozen field-for-field, NOT `.extend()` off the live item as it once
 * was: that derivation carried every later live key down to the released
 * `1.7`/`1.8` snapshot and `queueChanged` frames, which is exactly what the
 * released-baseline gate exists to refuse.
 *
 * `chatQueuedItemSchemaPreAuto` pairs it with the LIVE managed-command item,
 * which is what `1.11` needs: that line carries the shell host but predates
 * `auto`. Lines below `1.11` want the pre-shell-host pairing instead - see
 * `chatQueueStateSchemaPreShellHostPreAuto` below.
 */
const chatQueuedPromptItemSchemaPreAuto = lazySchema(() =>
  z.object({
    kind: z.literal("prompt").default("prompt"),
    queueItemId: z.string(),
    messageId: z.string(),
    message: userMessagePayloadSchemaPreCanvas,
    sender: userMessageSenderSchema,
    settings: chatRunSettingsSchemaPreAuto,
    accountContext: accountContextSchema.default(DEFAULT_ACCOUNT_CONTEXT),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    status: chatQueueItemStatusSchema.default("pending"),
    targetTurnId: z.string().nullable().default(null),
    steerRequest: chatQueueSteerRequestSchema.nullable().default(null),
    fallbackReason: z.string().nullable().default(null),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);
// A plain `z.union`, managed-command arm FIRST - mirroring
// `chatQueuedItemSchemaPreCanvas` exactly. A `z.discriminatedUnion` here rejects the
// legacy payload that carries no `kind` (see that schema's comment), and it
// renders as `oneOf` rather than `anyOf`, which moves every field path the
// released-line narrowing guard compares against the baseline.
const chatQueuedItemSchemaPreAuto = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPromptItemSchemaPreAuto,
  ]),
);
const chatQueueStateSchemaPreAuto = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPreAuto),
  }),
);

// Below `1.11` a line has NEITHER the shell host on the queued
// managed-command item NOR `auto` in the queued turn's settings, so every
// such line binds this pair rather than either single-dimension freeze above.
// The two freezes are independent and both apply; binding only one was the
// merge's live trap, since each side's own freeze looked complete on its own.
const chatQueuedItemSchemaPreShellHostPreAuto = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchemaPreShellHost,
    chatQueuedPromptItemSchemaPreAuto,
  ]),
);
const chatQueueStateSchemaPreShellHostPreAuto = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPreShellHostPreAuto),
  }),
);

// Wire-freeze copies with the queue item's `sender` swapped for its
// pre-`inReplyTo` freeze. Bound to the released `chat.subscribe@1.0–1.3`
// snapshot + `queueChanged` serverFrames. `message` reuses the live
// `userMessagePayloadSchemaPreCanvas` (unaffected — `inReplyTo` lives on the sender, not
// the message payload). Hand-frozen, not derived from the live shape.
const chatQueuedItemSchemaPreInReplyTo = lazySchema(() =>
  z.object({
    queueItemId: z.string(),
    messageId: z.string(),
    message: userMessagePayloadSchemaPreAnnotation,
    sender: userMessageSenderSchemaPreInReplyTo,
    // Pre-Reasonix freeze: a queued item's settings tuple carries the harness id
    // the turn will run under, and released peers cannot decode `"reasonix"`.
    settings: chatRunSettingsSchemaPreReasonix,
    accountContext: accountContextSchema.default(DEFAULT_ACCOUNT_CONTEXT),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    status: chatQueueItemStatusSchema.default("pending"),
    targetTurnId: z.string().nullable().default(null),
    steerRequest: chatQueueSteerRequestSchema.nullable().default(null),
    fallbackReason: z.string().nullable().default(null),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);

const chatQueueStateSchemaPreInReplyTo = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPreInReplyTo),
  }),
);

// Wire-freeze copy of the queue item as `chat.subscribe@1.5` shipped it: a
// plain object with a mandatory `message`, before `1.6` split it into the
// `prompt | managed-command` union. Senders here are the LIVE (`inReplyTo`-
// bearing) shape - `1.4` is the minor that introduced them. Hand-frozen, not
// derived from the live shape.
//
// Unlike the `mcp` background-item downgrade, a managed-command queue item has
// no sibling shape to degrade into: this schema cannot parse one at all
// (`message`/`sender`/`settings` are required and there is nothing honest to
// put in them). That is deliberate, and it is why the host's per-minor frame
// projection OMITS managed-command items for ≤1.5 peers rather than reshaping
// them - see `projectManagedCommandsForPreV16` in the host's
// `chat-frame-projection.ts`.
const chatQueuedItemSchemaPreManagedCommand = lazySchema(() =>
  z.object({
    queueItemId: z.string(),
    messageId: z.string(),
    message: userMessagePayloadSchemaPreAnnotation,
    // Pre-Reasonix freeze on BOTH leaves: an A2A queue item's sender carries the
    // sending agent's harness id, and the settings tuple carries the harness the
    // queued turn will run under. Released peers cannot decode `"reasonix"` in
    // either position.
    sender: userMessageSenderSchemaPreReasonix,
    settings: chatRunSettingsSchemaPreReasonix,
    accountContext: accountContextSchema.default(DEFAULT_ACCOUNT_CONTEXT),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    status: chatQueueItemStatusSchema.default("pending"),
    targetTurnId: z.string().nullable().default(null),
    steerRequest: chatQueueSteerRequestSchema.nullable().default(null),
    fallbackReason: z.string().nullable().default(null),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);

const chatQueueStateSchemaPreManagedCommand = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaPreManagedCommand),
  }),
);

/**
 * Authoritative chat-level run state, owned by the host and the single source
 * the GUI reads for the in-progress indicator (assistant response row, composer
 * stop affordance, sidebar/tab marker). Unlike the per-turn `activeTurn` - which
 * is null between turns and only set once a turn is built - `runStatus` flips to
 * `running` the instant a turn is requested (before harness/worktree setup) and
 * to `stopping` the instant stop is pressed, so the UI always reflects what the
 * chat is actually doing across the first turn and every multi-turn send.
 */
export const chatRunStatusSchema = lazySchema(() =>
  z.enum(["idle", "running", "stopping"]),
);
export type ChatRunStatus = z.infer<typeof chatRunStatusSchema>;

// Frozen `chat.subscribe@1.0–1.4` active-turn shape (pre-`sameTurnSteeringSupported`).
// Every released ≤1.4 line binds this frozen copy so the host strips the newer
// field for those subscribers (see `chat-frame-projection.ts`).
//
// `harnessId` is ALSO pinned to the pre-Reasonix enum here: ≤1.4 needs both
// freezes, and the two later rungs re-widen exactly one field each -
// `chatActiveTurnSchemaPreReasonix` adds the `1.5` steering flag (and serves
// `1.5`/`1.6`), and the live `chatActiveTurnSchema` restores the full enum for
// the `1.7` line.
export const chatActiveTurnSchemaPreV15 = lazySchema(() =>
  z.object({
    turnId: z.string(),
    status: z.enum([
      "starting",
      "running",
      "stopping",
      "completed",
      "stopped",
      "interrupted",
      "errored",
    ]),
    harnessId: guiHarnessIdSchemaPreReasonix,
    model: z.string().min(1),
    // Reasoning effort + service tier the active turn is running with, mirrored
    // from its `ChatRunSettings` so the GUI can surface them per turn. `null`
    // when the harness/model exposes no such control (or uses the default tier).
    reasoningEffort: z.string().nullable().default(null),
    serviceTier: z.string().nullable().default(null),
    // agentMode the turn started under, mirrored from its `ChatRunSettings`.
    // Epic Mode was removed from the product and nothing in a current client
    // reads this, but it is RETAINED until the released client floor passes this
    // version: a v1.1.8 client still compares it against its own persisted
    // settings, and an omitted field would default to "regular" there and
    // manufacture a spurious "agent mode changed" restart prompt on a legacy
    // Epic chat. Goes with `chatRunSettings.agentMode`, not before it.
    agentMode: agentModeSchema.default("regular"),
    // profileId the turn's provider process was spawned under, mirrored from its
    // `ChatRunSettings` so the GUI can detect a mid-turn profile switch against the
    // live toolbar (see `decideSteerSettings`) - steering a differently-profiled
    // prompt into the running turn would deliver it under the wrong account.
    // `null` for the ambient/default profile. Defaults to `null` so turns
    // persisted (or received from a host) before this field was added still
    // parse - see `decideSteerSettings` for how the renderer treats that case.
    profileId: z.string().nullable().default(null),
    userMessageId: z.string().nullable(),
    startedAt: z.number(),
    updatedAt: z.number(),
  }),
);

// Frozen `chat.subscribe@1.5` active-turn shape: the steering-capability field
// that minor shipped, still on the pre-Reasonix harness enum. `1.5` is RELEASED,
// so it cannot follow the live shape by reference - binding the live schema here
// is exactly how `harnessId: "reasonix"` would reach an installed `1.5`/`1.6`
// client whose strict enum rejects the whole frame.
export const chatActiveTurnSchemaPreReasonix = lazySchema(() =>
  chatActiveTurnSchemaPreV15.extend({
    // Whether the running turn's harness supports same-turn steering (`chat.subscribe@1.5`).
    // The renderer reads this to gate the Cmd+Enter steer behavior and its
    // discovery hints instead of duplicating the host's capability table. Defaults
    // to `false` so a ≤1.4 host (or a turn persisted before this field) parses as
    // "not steer-capable" - a safe, hint-suppressing fallback.
    sameTurnSteeringSupported: z.boolean().default(false),
  }),
);

// Frozen `chat.subscribe@1.7`-`1.64` shape: re-widens `harnessId` to the full
// enum so a Reasonix turn is expressible on the wire it ships with.
const chatActiveTurnSchemaPreMidTurnSettings = lazySchema(() =>
  chatActiveTurnSchemaPreReasonix.extend({
    harnessId: guiHarnessIdSchema,
  }),
);

// Live shape, from `chat.subscribe@1.65`
// (`CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR`).
export const chatActiveTurnSchema = lazySchema(() =>
  chatActiveTurnSchemaPreMidTurnSettings.extend({
    // The settings the turn's harness switches to inside the running turn: a
    // person's steer that changes only these folds into the turn with the new
    // value instead of ending it, so the renderer asks nothing. Absent (a host
    // below 1.65) means none.
    midTurnSettings: z
      .object({ model: z.boolean(), reasoningEffort: z.boolean() })
      .optional(),
  }),
);
export type ChatActiveTurn = z.infer<typeof chatActiveTurnSchema>;

/**
 * Why a judge verdict rides the approval card.
 *
 * Under the `auto` permission mode a host-side judge answers most approvals
 * without the human ever seeing them; the ones it blocks, or cannot decide,
 * are released onto this card. A card that says only "approve this?" after a
 * judge already refused it is strictly worse than one that never ran a judge,
 * because the user cannot tell WHY they are being asked. So the verdict travels
 * with the request.
 */
export const chatApprovalReasonSchemaPreTier = lazySchema(() =>
  z.object({
    /** The rule the judge matched, as a short label ("Force push"). */
    rule: z.string(),
    /** One or two sentences of the judge's own reasoning. */
    text: z.string(),
  }),
);
export type ChatApprovalReasonPreTier = z.infer<
  typeof chatApprovalReasonSchemaPreTier
>;

/**
 * The live reason (`chat.subscribe@1.16`): the frozen pair plus the TIER the
 * matched rule belongs to, which is what lets the card say WHY the call came to
 * a person ("Always sent to you", "Sent to you by one of your rules", ...)
 * without keeping its own copy of `defaults.md`. See `autoJudgeTierSchema` for
 * the members.
 *
 * `.nullable().default(null)`, like the card's other judge fields: a host that
 * predates the tier sends none, and "no tier" is exactly what the card renders
 * for it (no extra line). A `<=1.15` peer's non-strict decoder drops the key,
 * so the host writes it at every minor and withholds nothing.
 */
export const chatApprovalReasonSchema = lazySchema(() =>
  chatApprovalReasonSchemaPreTier.extend({
    tier: autoJudgeTierSchema.nullable().default(null),
  }),
);
export type ChatApprovalReason = z.infer<typeof chatApprovalReasonSchema>;

/**
 * Frozen approval card as the released `chat.subscribe@1.0–1.6` lines ship it.
 *
 * The judge fields below are additive and defaulted, which is exactly the shape
 * that LOOKS safe to let a released line track live - and is not. A key a
 * released host never emits, on a host→client slot, leaves every consumer of
 * that line reading `undefined` from a field its own types say is always
 * present; `released-baseline-compat.test.ts` classifies that as breaking, and
 * it caught this addition on all seven released minors before it shipped.
 *
 * Do NOT add fields here. Add them to `chatApprovalStateSchema` below, which
 * only the unreleased `1.7`+ lines bind.
 */
export const chatApprovalStateSchemaPreAuto = lazySchema(() =>
  z.object({
    approvalId: z.string(),
    toolName: z.string(),
    description: z.string(),
    input: z.unknown().nullable(),
    requestedAt: z.number(),
    kind: z.enum(["tool", "plan"]).default("tool"),
    planId: z.string().nullable().default(null),
    actions: z.array(runtimePlanActionSchema).default([]),
  }),
);
export type ChatApprovalStatePreAuto = z.infer<
  typeof chatApprovalStateSchemaPreAuto
>;

/**
 * Frozen approval card as `chat.subscribe@1.13`-`1.15` ship it: the judge
 * fields, with the reason still the `{ rule, text }` pair. `1.16` adds the
 * reason's `tier` on the live schema below.
 *
 * `1.15` is unreleased and could have taken `tier` in place. It does not, so
 * that a `1.16` client's minor is ahead of a `1.15` host's: that is what puts
 * the older host's frame through this schema and the `null` default, rather
 * than handing the client a frame whose declared type promises a key the wire
 * never carried.
 *
 * Do NOT add fields here. Add them to `chatApprovalStateSchema` below.
 */
export const chatApprovalStateSchemaPreTier = lazySchema(() =>
  chatApprovalStateSchemaPreAuto.extend({
    /**
     * Why this call reached a human, when a judge decided it should. `null` for
     * every approval that was never judged - a supervised chat, a provider-native
     * classifier's own denial, or a judge that was never consulted.
     *
     * Defaulted rather than optional: absent and "not judged" are the same fact
     * for every consumer, and a host too old to send it ran no judge at all.
     */
    reason: chatApprovalReasonSchemaPreTier.nullable().default(null),
    /**
     * The judge stage currently running, for the transient "Reviewing…" state on
     * the tool card (plan decision 7/19). `"checking"` is the fast one-shot pass,
     * `"reviewing"` the deep transcript-reading pass; `null` means no judge is
     * running, which is every approval a human is genuinely parked on.
     *
     * **This field rides the FRAME, not the journal.** The judging state is
     * deliberately not durable: it is a property of a turn in flight, and a card
     * restored from history must never come back claiming a judge is still
     * thinking about it. It is also why the card carries no buttons while this is
     * non-null - there is no human override during a judge run, and the stage-2
     * cap is what bounds the wait instead.
     */
    reviewing: z.enum(["checking", "reviewing"]).nullable().default(null),
  }),
);
export type ChatApprovalStatePreTier = z.infer<
  typeof chatApprovalStateSchemaPreTier
>;

/**
 * Frozen approval card as `chat.subscribe@1.16` and `1.17` ship it: the reason
 * carries its `tier`. `.extend` over an existing key keeps that key's position,
 * so the shape differs from `1.15`'s by the one nested key. `1.20` adds the
 * card's display facts and `cautious` on the live schema below.
 *
 * Do NOT add fields here. Add them to `chatApprovalStateSchema` below.
 */
export const chatApprovalStateSchemaPreDisplayFacts = lazySchema(() =>
  chatApprovalStateSchemaPreTier.extend({
    reason: chatApprovalReasonSchema.nullable().default(null),
  }),
);
export type ChatApprovalStatePreDisplayFacts = z.infer<
  typeof chatApprovalStateSchemaPreDisplayFacts
>;

/**
 * The live approval card (`chat.subscribe@1.20`): `1.18`'s card plus what the
 * provider said about the ask.
 *
 * Both keys are OPTIONAL and stripped, the opposite call from `1.16`'s `tier`
 * (defaulted, tolerated): the host deletes them by name for every peer below
 * `1.20` (`chat-frame-projection.ts`), so an older line never carries a key
 * its contract does not name, and a `1.20` client reading an older host's
 * frame sees absence - "the provider said nothing" - which is what an older
 * host means.
 *
 * Pending-only, like `reviewing`: neither key reaches the accumulated
 * approval block or the journal, so a card restored from history carries
 * neither.
 */
export const chatApprovalStateSchema = lazySchema(() =>
  chatApprovalStateSchemaPreDisplayFacts.extend({
    /** Card-only facts - see `runtimeApprovalDisplayFactSchema`. */
    displayFacts: z.array(runtimeApprovalDisplayFactSchema).optional(),
    /**
     * The provider stamped this ask for individual human review: Claude's
     * `defaultToNo` or `matchedAskRule`, or Copilot's managed-approval marker.
     * "Approve all" skips it. Distinct from the judge's `tier`, which says why
     * Traycer's judge escalated. This stamp exists in every mode, judge or none.
     */
    cautious: z.boolean().optional(),
  }),
);
export type ChatApprovalState = z.infer<typeof chatApprovalStateSchema>;

/**
 * Frozen file-edit approval card, as every line through `chat.subscribe@1.19`
 * ships it. `1.20` adds `cautious` and `displayFacts` on the live schema below.
 *
 * Do NOT add fields here. Add them to `chatFileEditApprovalStateSchema` below.
 */
export const chatFileEditApprovalStateSchemaPreCautious = lazySchema(() =>
  z.object({
    approvalId: z.string(),
    toolName: z.string(),
    description: z.string(),
    paths: z.array(z.string()),
    operation: checkpointFileOperationSchema,
    input: z.unknown().nullable(),
    requestedAt: z.number(),
  }),
);
export type ChatFileEditApprovalStatePreCautious = z.infer<
  typeof chatFileEditApprovalStateSchemaPreCautious
>;

/**
 * The live file-edit approval card (`chat.subscribe@1.20`): `1.18`'s card plus
 * the two keys the command card gained on the same line, for the same reason.
 *
 * Set when a user's ask rule forced this edit to a person: `cautious`, so the
 * edit is never approved by "Approve all" or a one-key shortcut, and the one
 * `displayFacts` line saying which settings' rule asked - never the rule's
 * content. Optional and stripped by name below `1.20`, exactly as on
 * `chatApprovalStateSchema`, and pending-only: neither key is journaled.
 */
export const chatFileEditApprovalStateSchema = lazySchema(() =>
  chatFileEditApprovalStateSchemaPreCautious.extend({
    /** Card-only facts - see `runtimeApprovalDisplayFactSchema`. */
    displayFacts: z.array(runtimeApprovalDisplayFactSchema).optional(),
    /** See `chatApprovalStateSchema.cautious`. */
    cautious: z.boolean().optional(),
  }),
);
export type ChatFileEditApprovalState = z.infer<
  typeof chatFileEditApprovalStateSchema
>;

const chatRequestResponderSchema = lazySchema(() =>
  z.enum(["owner", "members"]),
);

const chatRequestAnswerSchema = lazySchema(() =>
  z.object({
    fieldId: z.string(),
    value: chatRequestFieldValueSchema,
  }),
);

const chatRequestFields = {
  id: lazySchema(() => z.string().min(1)),
  blockId: lazySchema(() => z.string()),
  responders: chatRequestResponderSchema,
  settlement: lazySchema(() => chatRequestSettlementSchema.nullable()),
} as const;

const permissionRequestApprovalSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("tool"), card: chatApprovalStateSchema }),
    z.object({
      kind: z.literal("fileEdit"),
      card: chatFileEditApprovalStateSchema,
    }),
  ]),
);

export const permissionRequestAllowScopeSchema = lazySchema(() =>
  z.enum(["once", "chat", "always"]),
);

export const relayedApprovalFingerprintSchema = lazySchema(() =>
  z.string().regex(/^[a-f0-9]{64}$/),
);

const relayedChatPermissionSchema = lazySchema(() =>
  z.object({
    approval: permissionRequestApprovalSchema,
    allowScopes: z.array(permissionRequestAllowScopeSchema),
    change: chatRequestChangeSchema.optional().catch(undefined),
    listening: chatRequestListeningSchema.optional().catch(undefined),
    source: z.object({
      epicId: z.string(),
      epicTitle: z.string().nullable(),
      chatId: z.string(),
      agentId: z.string(),
      agentName: z.string().nullable(),
    }),
    target: z.object({
      hostId: z.string(),
      requestId: z.string(),
      fingerprint: relayedApprovalFingerprintSchema,
    }),
  }),
);
export type RelayedChatPermission = z.infer<typeof relayedChatPermissionSchema>;

/**
 * A request an agent raised for a person (`chat.subscribe@1.54`): a question,
 * a permission or a secret. It is open while `settlement` is null. A settled
 * request stays on the stream until its answer reaches the agent, then
 * `requestClosed` removes it; the settled card is drawn from the block's
 * stamp after that.
 *
 * - input: the question, with the value the agent recommends per field.
 * - permission: the approval card the prompt raised, as `approvalRequested`
 *   or `fileEditApprovalRequested` carry it, and the scopes it may be allowed
 *   for. `linkedRequestId` is the earlier request a retry that did not match
 *   its approval follows.
 * - secret: the environment variable the agent asked the person to save.
 */
export const chatRequestSchemaV154 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      ...chatRequestFields,
      kind: z.literal("input"),
      payload: chatRequestInputSchema,
    }),
    z.object({
      ...chatRequestFields,
      kind: z.literal("permission"),
      payload: z.object({
        approval: permissionRequestApprovalSchema,
        allowScopes: z.array(permissionRequestAllowScopeSchema),
        linkedRequestId: z.string().nullable(),
        /** A change in a service. The card draws its words, not the approval's. */
        change: chatRequestChangeSchema.optional().catch(undefined),
        /** More to hear in a place. The card draws it, not the approval. */
        listening: chatRequestListeningSchema.optional().catch(undefined),
      }),
    }),
    z.object({
      ...chatRequestFields,
      kind: z.literal("secret"),
      payload: z.object({ name: z.string() }),
    }),
  ]),
);
export const chatRequestSchema = lazySchema(() => {
  const [input, permission, secret] = chatRequestSchemaV154.options;
  return z.discriminatedUnion("kind", [
    input,
    permission.extend({
      payload: permission.shape.payload.extend({
        /** The owning host's approval card for a confirmation through Tracy. */
        relayed: relayedChatPermissionSchema.optional().catch(undefined),
      }),
    }),
    secret,
  ]);
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

/**
 * How the reason begins on every prompt the host answers as waiting on a
 * permission request (the approval's denial, so its block's decision): the
 * call did not run and nobody refused it. A client draws such an attempt as
 * neither run nor denied; the request's own card says what it waits on.
 */
export const PERMISSION_WAITING_REASON_OPENING =
  "Not done yet, and not refused";

export const chatPendingInterviewStateSchema = lazySchema(() =>
  z.object({
    blockId: z.string(),
    requestedAt: z.number(),
  }),
);
export type ChatPendingInterviewState = z.infer<
  typeof chatPendingInterviewStateSchema
>;

/**
 * A subscriber's standing on ONE CHAT: its owner, or somebody else watching
 * it.
 *
 * Its own two-value vocabulary, not the task-collaborator role - which has no
 * view-only value at all any more. A chat is owned by the account that
 * created it whatever that account's role on the task is, and every other
 * subscriber watches it: a task editor reading somebody else's chat is a
 * `viewer` here and may still edit the task. The word means "watching this
 * chat", the same sense the browser and terminal session tiers use it in, and
 * nothing resolves it as a grant.
 */
export const chatAccessSchema = lazySchema(() =>
  z.object({
    role: z.enum(["owner", "viewer"]),
    ownerUserId: z.string(),
    canAct: z.boolean(),
  }),
);
export type ChatAccess = z.infer<typeof chatAccessSchema>;

/**
 * The traversal states a client is ever shown (`chat.subscribe@1.10`).
 *
 * A strict SUBSET of the host's own record states, and the omissions are the
 * contract rather than an oversight. The three terminal states say only that a
 * traversal has finished, which is exactly when the DTO is absent; and
 * `completed_awaiting_return` is not a pending fallback at all - the gate is
 * open, the queue is running, and the chat is merely being asked whether to go
 * back. It has its own banner.
 */
// The literal list is the enum's source, and what module-scope consumers read:
// reading `.options` at module scope would build the schema at import.
export const PENDING_FALLBACK_STATE_VALUES = [
  "retrying",
  "hold",
  "choosing",
  "switching",
  "waiting",
] as const;
export const pendingFallbackStateSchema = lazySchema(() =>
  z.enum(PENDING_FALLBACK_STATE_VALUES),
);
export type PendingFallbackState = z.infer<typeof pendingFallbackStateSchema>;

/**
 * The ladder rung an impending action will take (`chat.subscribe@1.10`).
 *
 * `retry` is here even though it is not a ladder rung: during the transient
 * pre-retry series the thing that happens when the countdown ends IS another
 * attempt on the same tuple, and a client asking "what happens next" wants that
 * answer in the same field as the others rather than by inferring it from
 * `state`.
 */
export const fallbackImpendingRungSchema = lazySchema(() =>
  z.enum([
    /** The same tuple, again - the transient pre-retry series. */
    "retry",
    /** The same provider, a different account. */
    "profile",
    /** An equivalent model from the user's own groups, usually elsewhere. */
    "tier",
    /** Park until the failed tuple's verified reset boundary. */
    "wait",
    /** Nothing left to try: stop and say so. */
    "notify",
  ]),
);
export type FallbackImpendingRung = z.infer<typeof fallbackImpendingRungSchema>;

/** Why the host cannot name a destination yet (`chat.subscribe@1.10`). */
export const fallbackImpendingPendingSchema = lazySchema(() =>
  z.enum([
    /** The candidate walk has not produced an answer. */
    "resolving",
    /** A provider reset probe is in flight and may change the plan. */
    "awaiting_reset_check",
  ]),
);
export type FallbackImpendingPending = z.infer<
  typeof fallbackImpendingPendingSchema
>;

/**
 * What the host will do when the current countdown ends
 * (`chat.subscribe@1.10`).
 *
 * ## The contract, in one sentence
 *
 * This is what happens when `pendingFallback.deadline` elapses - during
 * `retrying` another attempt on the same tuple, during `hold` the ladder rung
 * the cursor is on, walked forward past rungs that cannot be taken.
 *
 * ## Why it exists
 *
 * The whole point of the grace window is that the user can stop what is about
 * to happen. Before this the frame carried `targetTuple: null` for the entire
 * hold - the host resolved and COMMITTED its destination only after expiry - so
 * the card could say "deciding what to do in 12s" and nothing else. A cancel
 * window that will not say what it is cancelling is a countdown, not a choice.
 *
 * ## `impendingAction.target` versus `targetTuple`
 *
 * `targetTuple` is where the chat is GOING - written when a destination has
 * been chosen, by the user or by the host's own commit. This is the host's
 * PREDICTION, published before anything is committed. Once a destination is
 * settled both carry it, so a surface that reads only this one is still right.
 */
export const fallbackImpendingActionSchemaPreUltracode = lazySchema(() =>
  z.object({
    /**
     * The identity of this plan, opaque and for comparison only.
     *
     * Changes if and only if `rung`, `target`, `targetModelFamily`, `resumesAt`
     * or `pending` change. A `siblingSwitching` change, a `revision` bump that
     * moved nothing else, and every countdown tick all carry the SAME value -
     * which is what lets a screen-reader announcer speak a plan once instead of
     * once per frame, without diffing four fields itself and getting the
     * "unchanged" case subtly wrong.
     */
    planId: z.string(),
    rung: fallbackImpendingRungSchema,
    /**
     * Where a switch would move the chat. `null` for `wait`, `notify` and
     * `retry`, which move nothing, and while `pending` is non-null.
     */
    target: chatRunSettingsSchemaPreUltracode.nullable(),
    /**
     * The equivalence-group family a `tier` hop matched, when it differs from the
     * resolved `target.model`. `null` on every other rung, and `null` when the
     * group names the resolved slug itself - so a row rendering "family · model"
     * never says the same word twice.
     */
    targetModelFamily: z.string().nullable(),
    /** When a `wait` rung would resume, epoch ms. `null` on every other rung. */
    resumesAt: z.number().nullable(),
    /** `null` once the plan is fully resolved. */
    pending: fallbackImpendingPendingSchema.nullable(),
  }),
);
export type FallbackImpendingAction = z.infer<
  typeof fallbackImpendingActionSchema
>;

/**
 * The live fallback traversal on this chat, derived from the durable record
 * (`chat.subscribe@1.10`).
 *
 * DERIVED, never authoritative, and the distinction is load-bearing: a
 * live-lane DTO does not survive idle eviction, so anything a client needs
 * after a reconnect has to be re-derivable from the record. What arrives here
 * is a projection of the record as of this frame - never a thing the client
 * accumulates.
 *
 * Additive-optional on the live line only. Every released `1.0`-`1.8` snapshot
 * and `turnStateChanged` shape is a hand-frozen literal pre-image, so none of
 * them can grow this key; `undefined` on the live line means "no traversal",
 * which is the same thing an older host's silence means, so a renderer needs
 * one code path rather than two.
 */
export const pendingFallbackSchemaPreUltracode = lazySchema(() =>
  z.object({
    traversalId: z.string(),
    /**
     * The client's expected-state handle. Every external action carries it back,
     * and a mismatch is `traversal_advanced` - so a menu rendered from a stale
     * frame refuses instead of acting on a world that moved.
     */
    revision: z.number().int().nonnegative(),
    state: pendingFallbackStateSchema,
    /**
     * Why the attempt failed, as the stopped-reason vocabulary spells it. An
     * open string rather than an enum: the reason travels from a provider
     * adapter, and a strict enum here would fail the WHOLE frame on a reason a
     * released client has not heard of - for a field it only renders as a label.
     */
    reason: z.string(),
    /**
     * The tuple the step on screen is moving the chat FROM - never the chat's
     * current settings, which a hop may already have moved.
     *
     * On a `switching` frame that is not a wait's resume (the host's
     * `commit_settings`, `restamp_queue` and `redispatch` phases, none of which
     * the wire names) it is the tuple the hop is LEAVING: on the first hop the
     * tuple whose turn failed, on a later hop the previous destination - the one
     * that failed last. After A -> B failed, the hop to C names B.
     *
     * `hold`, `choosing`, `waiting`, `retrying` and a wait's resume carry the
     * traversal's original failed tuple - a wait waits for that tuple's reset
     * and resumes onto it.
     *
     * An older host always sends the original failed tuple, on every frame.
     */
    failedTuple: chatRunSettingsSchemaPreUltracode,
    /**
     * The tuple a switch is heading for, once one is COMMITTED.
     *
     * Null during the grace hold, and that no longer means the destination is
     * unknown: since F5 the host publishes its intended destination on
     * `impendingAction.target` while the hold is still cancellable. Read this
     * field for "where the chat has been moved", `impendingAction.target` for
     * "where it is about to move" - a card that waits for this one to render a
     * destination shows nothing for the entire window the user could act in.
     */
    targetTuple: chatRunSettingsSchemaPreUltracode.nullable(),
    /**
     * What the host will do when this window ends - published DURING the hold and
     * before any settings commit.
     *
     * `null` in two unrelated cases, and a reader that treats them as one will
     * misread the second:
     *
     * 1. The host can name no takeable rung at all - a traversal about to settle
     *    as exhausted.
     * 2. The prediction has been SPENT because the chat already took the action.
     *    Both wait paths clear it - the automatic `waiting` transition and a
     *    manual `wait_once` - because `waitDeadline` then carries everything the
     *    card needs, and a plan left behind would keep announcing an impending
     *    action for a move that has already happened.
     *
     * So `null` means "nothing is coming from this field", never "nothing is
     * happening": in case 2 the chat is mid-wait and `waitDeadline` is non-null.
     *
     * Required-and-nullable rather than optional: `1.10` is the live line and
     * the host always sets this key, so `null` is a FACT - one of the two above -
     * rather than an absence a reader has to distinguish from an older host. It
     * is deliberately not restated here as "nothing is takeable": that is case 1
     * alone, and reading it as the meaning of `null` is exactly the collapse the
     * two cases above exist to prevent. Every
     * released `1.0`-`1.8` line drops the whole `pendingFallback` container at the
     * projector's explicit-delete sites, so a nested key never reaches one.
     */
    impendingAction: fallbackImpendingActionSchemaPreUltracode.nullable(),
    /**
     * When the current state's countdown ends, epoch ms.
     *
     * `null` covers three genuinely different situations - an effect phase that
     * is due now, a `choosing` whose countdown a menu has frozen, and a state
     * with no timer at all - and the client does not need to tell them apart: in
     * all three there is no time to render. `graceRemainingMs` is what a frozen
     * countdown shows instead.
     */
    deadline: z.number().nullable(),
    /** The frozen remainder while `choosing`, so the menu can render a paused countdown. */
    graceRemainingMs: z.number().nullable(),
    attempt: z.number().int().nonnegative(),
    maxAttempts: z.number().int().nonnegative(),
    /**
     * How many queued items this traversal is holding, and would carry across a
     * switch. Rendered as "N queued messages will move with it", which is the
     * one number that makes the consequence of the switch legible.
     */
    queuedItemsMoving: z.number().int().nonnegative(),
    /**
     * How many OTHER chats on this host are mid-switch right now
     * (`hold`/`choosing`/`switching`), so a user changing one chat's provider can
     * see they are not doing it alone.
     *
     * Re-derived and re-broadcast to every affected chat whenever any sibling
     * enters or leaves those states - which is why it is a count on the DTO
     * rather than something a client could total up from frames it happens to
     * hold: it has no view of its siblings at all.
     */
    siblingSwitching: z.number().int().nonnegative(),
  }),
);
export type PendingFallback = z.infer<typeof pendingFallbackSchema>;

/**
 * The offer to move this chat back to the provider it started on
 * (`chat.subscribe@1.10`).
 *
 * A separate key from {@link pendingFallbackSchemaPreUltracode} rather than a sixth state
 * on it, because the two describe opposite situations. A pending fallback is a
 * chat whose dispatch is HELD while the host tries to rescue a failed turn; a
 * pending return is a chat that was already rescued, is running normally, and
 * is being asked one question. Folding them together would put the waiting
 * card's "N queued messages will move" and its cancel actions on a chat with
 * nothing to cancel.
 *
 * Present only once the offer has actually SURFACED - the traversal's return
 * deadline is the preferred provider's own reset boundary, and before it there
 * is nothing to ask. Absent for the `auto` policy, which acts instead of
 * asking, and for `stay`, which never arms a return at all.
 *
 * DERIVED per frame from the durable record, never accumulated: like the
 * pending fallback, this outlives the session that produced it, so a client
 * that reconnects re-reads it rather than remembering it.
 */
export const pendingReturnSchemaPreUltracode = lazySchema(() =>
  z.object({
    traversalId: z.string(),
    /**
     * The expected-state handle the banner's action carries back. A mismatch is
     * `traversal_advanced` - a new failure armed on this chat while the banner
     * was on screen, and the offer it describes no longer exists.
     */
    revision: z.number().int().nonnegative(),
    /** Where the chat would go back TO - the tuple the user last chose. */
    preferredTuple: chatRunSettingsSchemaPreUltracode,
    /** Where the chat is NOW - the traversal's final committed target. */
    fallbackTuple: chatRunSettingsSchemaPreUltracode,
    /**
     * How many queued messages the switch-back would move with it.
     *
     * Counted at frame time from the live queue rather than replayed from the
     * forward switch, because a message queued after the switch is stamped with
     * the fallback tuple too and moves as well. Rendered as the concrete half of
     * the one-sentence rule: switching back moves queued messages too.
     *
     * An UPPER bound, not a guarantee, and for one reason: the switch-back
     * re-validates each item's tuple as it moves it (the item keeps its own
     * permission mode, which the preferred harness may not support) and leaves a
     * failing item where it is rather than failing the whole return. Counting
     * that here would mean a model-catalog read per queued item on every frame,
     * which is not what a derived DTO may cost. The forward `pendingFallback`
     * count has the identical property, so the two agree.
     */
    queuedItemsMoving: z.number().int().nonnegative(),
    /** When the offer surfaced, epoch ms. */
    offeredAt: z.number(),
  }),
);
export type PendingReturn = z.infer<typeof pendingReturnSchema>;

/**
 * The failed attempt the error card's manual rungs act on
 * (`chat.subscribe@1.10`, D152).
 *
 * `chat.fallback.runManualRung` is bound to the FAILED ATTEMPT rather than to a
 * traversal, and it needs both halves of that identity - `userMessageId` alone
 * cannot name an attempt, because the reuse path deliberately re-sends the same
 * persisted user message across retries. After the turn ends nothing on the
 * frame carried the pair: `activeTurn` has it only while the turn is running,
 * the persisted assistant record has a `turnId` and no edge back to its user
 * message, and the transcript row key `assistant:<turnId>` is a presentation
 * key a client must not mine for wire identity. So the card either had this or
 * had to guess, and a guess here re-runs the wrong turn.
 *
 * DEFINED IFF THE HOST WOULD ADMIT A RUNG. The value is present only when the
 * chat's latest attempt is a terminal failure that passes the same eligibility
 * chain `runManualFallbackRungLocked` walks - it is the latest attempt, nothing
 * is running, no dispatch-holding traversal is live OTHER THAN A GRACE `hold`,
 * and a terminal traversal record counts as a failure only when its settlement
 * notifies failure (D122/D133). Three of those four are host facts a renderer
 * cannot see without racing, and a client that re-derived them would be a
 * second decider that disagrees on exactly the frames that matter.
 *
 * The `hold` carve-out is deliberate and is the one case where this value and
 * `pendingFallback` are BOTH defined. A hold is the only dispatch-holding state
 * whose purpose is to ask the user a question, and withholding the rungs there
 * made the countdown's answer unreachable from the card - a user who had
 * already fixed the failure by hand could neither say so nor pick a different
 * destination. So a renderer must not treat a live `pendingFallback` as a
 * reason to suppress these affordances; the two surfaces coexist, and the host
 * settles the traversal itself when a rung is actually run. Every other
 * dispatch-holding state (`retrying`, `choosing`, `switching`, `waiting`) still
 * clears this value.
 *
 * What it deliberately does NOT answer is whether any PARTICULAR rung is
 * available for this failure's reason - that stays the verb's, which answers
 * `rung_unavailable`. The card renders when this value is defined and sends the
 * ids it was given; the verb remains the single authority on the rung itself.
 *
 * DERIVED per frame, never accumulated, and the key is always present on a live
 * frame so an `undefined` VALUE clears a card that is no longer offered - the
 * `pendingReturn` contract exactly (D102/D115).
 */
/**
 * Why a failed attempt is not offering a wait (`chat.subscribe@1.10`).
 *
 * HOST-AUTHORED, every value. A client must not derive any of these from the
 * failure payload: the host is the only party that knows the user's wait cap,
 * whether a boundary was VERIFIED rather than estimated, whether a reset probe
 * is running, and whether the attempt's replay envelope survives.
 */
export const fallbackWaitDispositionSchema = lazySchema(() =>
  z.enum([
    /** A wait is on offer - `wait_once` is in `eligibleRungs`. */
    "eligible",
    /**
     * A provider reset probe for THIS attempt is in flight. Transient by
     * construction, and asserted only while one is actually running - never as a
     * placeholder for "the host has not looked".
     */
    "checking",
    /**
     * No verified reset boundary exists for the failed tuple: the provider named
     * none, or what exists is a gauge estimate. A wait on a guessed boundary
     * parks a chat on nothing, which is the one thing the wait rung may not do.
     */
    "no_verified_reset",
    /**
     * A verified boundary exists but is further out than the longest wait the
     * user's policy allows. `failure.resetsAt` carries that boundary - the
     * failure payload is read WITHOUT a cap, because when a limit resets is a
     * fact and whether to wait for it is a decision.
     */
    "beyond_cap",
    /**
     * The failed attempt's replay envelope is not available, so no wait can be
     * armed for it whatever the provider says. The envelope carries the billing
     * account the attempt ran under and the error block a waiting row anchors to;
     * arming without it would re-dispatch billed to the wrong account.
     */
    "attempt_unavailable",
  ]),
);
export type FallbackWaitDisposition = z.infer<
  typeof fallbackWaitDispositionSchema
>;

/**
 * Whether this chat's failed attempt may be switched (`chat.subscribe@1.10`).
 *
 * HOST-AUTHORED, and it once carried a verdict a renderer could not derive:
 * whether the user's setup named any other destination for the model that
 * failed, decided ONCE when the failure was recorded (walking the user's
 * equivalence groups against live provider catalogs is async, and the DTO is
 * derived synchronously per frame) and stored on the attempt's durable
 * envelope. That verdict existed because the failed-turn card's "Switch…"
 * opened a menu of routing destinations, which could list nothing.
 *
 * It no longer does. "Switch to…" opens the full model picker, and
 * `chat.fallback.runManualRung` validates the target it is handed, so a
 * current host emits only `eligible` (the chat has settings) and `unknown`
 * (it has none) - never `no_destination`. That member stays in the enum
 * because attempts recorded, and hosts built, before the change still carry
 * and send it, and older GUIs still read it.
 *
 * No current GUI reads this value: `eligibleRungs` is the only source of the
 * Switch control (see `lastFailedAttemptSchemaPreUltracode.switchDisposition`).
 */
export const fallbackSwitchDispositionSchema = lazySchema(() =>
  z.enum([
    /**
     * The chat can be switched - `switch` is in `eligibleRungs`. A current host
     * emits this whenever the chat has settings to switch from.
     */
    "eligible",
    /**
     * LEGACY - written only by hosts before the full-picker change, and still
     * found on attempts they recorded. It meant this chat's own setup named NO
     * routing destination: no other enabled account on the failed provider,
     * and the failed model in no equivalence group. `switch` was withheld.
     *
     * It was a statement about CONFIGURATION, never about the world, which is
     * what made a verdict frozen at failure time sound: "signed out", "rate
     * limited" and "provider not runnable" can all become false while the card
     * is on screen, so none of them ever produced it.
     */
    "no_destination",
    /**
     * From a current host: the chat carries no settings to switch from, so
     * `switch` is not in `eligibleRungs` (and neither is `retry`).
     *
     * From an older host it could also mean no verdict was available - the
     * attempt predates the field, the envelope was missing, or a catalog or
     * account registry could not be read - and `switch` was still OFFERED
     * wherever the chat had settings: "we could not check" is not "you have
     * nothing set up".
     */
    "unknown",
  ]),
);
export type FallbackSwitchDisposition = z.infer<
  typeof fallbackSwitchDispositionSchema
>;

export const lastFailedAttemptSchemaPreUltracode = lazySchema(() =>
  z.object({
    /** The persisted user message the attempt ran. */
    userMessageId: z.string(),
    /** What distinguishes this attempt from a retry of the same message. */
    turnId: z.string(),
    /**
     * The typed failure, as the error block already carries it - with the wait's
     * boundary restated on it whenever the host found one.
     *
     * Reused rather than flattened to a reason string: `resetsAt` +
     * `resetsAtSource` are exactly what the `wait_once` rung's boundary copy
     * needs, and they arrive here under the same guarantee the block gives - a
     * provider-reported or probe-read boundary only, never a gauge estimate - so
     * a card may render it as a time without qualifying it.
     *
     * RESTATED, not copied, which is the one difference from the block. The
     * stamp is what the error said when it was emitted, and for a Codex usage
     * limit that is no reset at all: the post-limit probe that learns one
     * answers after the stamp. So whenever {@link waitDisposition} was decided
     * against a verified boundary (`eligible`, `beyond_cap`), the host writes
     * THAT boundary's `resetsAt` / `resetsAtSource` / `scope` here - the
     * boundary the wait is armed FROM - and a card naming it cannot disagree
     * with the verdict it names it under. Otherwise this is the stamp,
     * unchanged. The time the wait RESUMES at is later, by a margin and a
     * per-chat jitter, and is {@link waitResumesAt}.
     */
    failure: agentFailureSchema,
    /**
     * Which manual rungs the host would admit for THIS failure, right now
     * (D156).
     *
     * Without it the value could be defined with nothing offerable and the card
     * would render three buttons that all answer `rung_unavailable` - `auth` is
     * exactly that shape. A client cannot compute this itself without building a
     * per-reason table that has to agree with the ladder's and disagrees on
     * exactly the frames that matter, which is the second-decider problem this
     * whole DTO exists to avoid.
     *
     * An UPPER BOUND, not a guarantee - the same contract as
     * `pendingReturn.queuedItemsMoving`. It is computed at frame time and is
     * therefore already stale when a click arrives, so
     * `chat.fallback.runManualRung` stays the sole authority and still answers
     * `rung_unavailable` on a race. What this buys is not correctness at the
     * click, which the verb owns; it is not offering a button that was never
     * going to work.
     *
     * MAY BE EMPTY, and a client must render no actions rather than falling back
     * to offering all three: empty means the host walked the chain and admitted
     * nothing, which is a different fact from an older host that never sent the
     * key at all (absent value, no card).
     *
     * `wait_once` is present iff the failure carries a verified `resetsAt` within
     * the policy's longest-wait cap. That is the verb's own rule rather than a
     * second one - the host computes it from the same guard chain
     * `runManualFallbackRungLocked` walks, so a rung offered here and a rung
     * accepted there cannot diverge. It is also why the cap never reaches the
     * client: a renderer that had to know the policy to decide whether to draw a
     * button would be re-deciding eligibility by another name.
     */
    eligibleRungs: z.array(z.enum(["retry", "switch", "wait_once"])),
    /**
     * Why `wait_once` is absent from {@link eligibleRungs}, or `eligible` when it
     * is present (`chat.subscribe@1.10`).
     *
     * ONE host decision, not a second opinion: the host computes this and
     * `eligibleRungs` in the same pass, so `eligible` holds if and only if
     * `wait_once` is in the array.
     *
     * ## Why the host has to say this
     *
     * Four different situations used to render as the same missing button, and
     * the only thing a card could reason from was `failure.resetsAt` - which is
     * PRESENT for a boundary beyond the user's cap and ABSENT for one the host
     * never verified. So the two states a user can actually do something about
     * (raise the cap; wait for the provider to report a boundary) looked
     * identical, and the state where a wait is genuinely impossible looked like
     * the state where it is merely far away.
     *
     * Rendering rule: never infer any of these from the failure payload, and
     * say anything only for a failure whose reason has a reset boundary at all
     * (`REASON_ELIGIBLE_RUNGS` lists `wait` for it). The value is decided from
     * the failed tuple's reset gauge alone, so a reason with no limit behind it
     * can still arrive `no_verified_reset` or `beyond_cap`. The GUI's failed-turn
     * card stands a line for `beyond_cap` only, and says `no_verified_reset`
     * only as the answer to a refused Wait press. `beyond_cap` is the one value
     * that pairs with `failure.resetsAt` - the boundary IS known, and the
     * payload carries it uncapped - so a card may name the time and point at
     * Settings. The cap itself deliberately never reaches the client, for the
     * reason {@link eligibleRungs} gives.
     */
    waitDisposition: fallbackWaitDispositionSchema,
    /**
     * Why `switch` is absent from {@link eligibleRungs}, or `eligible` when it is
     * present - {@link fallbackSwitchDispositionSchema}.
     *
     * A current host emits `eligible` when the chat has settings and `unknown`
     * when it has none - never `no_destination`: the chooser is the full model
     * picker, and `chat.fallback.runManualRung` validates the target it is
     * named. `no_destination` is kept for attempts recorded, and hosts built,
     * before that change.
     *
     * The same shape as {@link waitDisposition} and the same invariant, true of
     * old hosts and new: `switch` is in the array iff this is not
     * `no_destination` and the chat has settings to switch from (which is also
     * what removes `retry`).
     *
     * No current GUI reads this field. {@link eligibleRungs} is the only source
     * of the Switch control.
     */
    switchDisposition: fallbackSwitchDispositionSchema,
    /**
     * The tuple the failed attempt ran on, or `null` when its replay envelope is
     * gone (the same absence {@link waitDisposition}'s `attempt_unavailable`
     * reports).
     *
     * Two readers in the GUI. The failed-turn card seeds the routing picker
     * with it (the chat's persisted settings stand in when it is `null`): the
     * picker seeds its store from that tuple until the host's target listing
     * names the failed tuple itself, and opens on the failed tuple whenever the
     * listing recommends no other account. And the composer's rate-limit
     * banner compares it with the composer's own selection, to decide whether
     * a settled routing card already covers the limit the banner would name.
     *
     * The FAILED tuple specifically, never the chat's current settings: the card
     * is bound to an attempt, and a chat reconfigured since the failure would
     * otherwise be explained in terms of a model that never ran.
     */
    failedTuple: chatRunSettingsSchemaPreUltracode.nullable(),
    /**
     * When a `wait_once` pressed now would resume the chat
     * (`chat.subscribe@1.18`): the HOST's deadline, not the provider's
     * boundary.
     *
     * The host arms the wait FROM the boundary {@link failure} carries, plus a
     * margin for the provider's approximate clock and this chat's place in a
     * jitter window (so a user's parked chats do not all resume in the same
     * second). That sum is the one derivation the waiting card and its
     * countdown read once the wait is running, so a card offering the wait
     * names THIS time and the card the press opens names the same one. Naming
     * `failure.resetsAt` instead offered a time minutes earlier than the one
     * the press armed.
     *
     * A number exactly when {@link eligibleRungs} offers `wait_once`, `null`
     * otherwise. ABSENT means a host too old to publish it: a card falls back
     * to `failure.resetsAt`, the boundary, which is early by the margin and the
     * jitter but is the closest time that host gives it. Computed at frame
     * time, like {@link eligibleRungs}: `chat.fallback.runManualRung` arms the
     * deadline, and this value only names it in advance.
     *
     * Lines `1.10`-`1.17` bind the hand-frozen
     * `lastFailedAttemptSchemaPreWaitResume` below, which does not carry it.
     */
    waitResumesAt: z.number().nullable().optional(),
  }),
);
export type LastFailedAttempt = z.infer<typeof lastFailedAttemptSchema>;

// Wire-freeze of the failed-attempt DTO as every line from `chat.subscribe@1.10`
// through `@1.17` ships it: the live DTO without the `waitResumesAt` that
// `1.18` added. A hand-copied object, NOT `.omit()` off the live one, so a
// later key cannot reach those lines through it. `1.13`-`1.17` bind it
// directly (the windowed snapshot and the turn-state frame); `1.10`-`1.12`
// reach it through `lastFailedAttemptSchemaPreAuto`, which narrows its tuple.
const lastFailedAttemptSchemaPreWaitResume = lazySchema(() =>
  z.object({
    userMessageId: z.string(),
    turnId: z.string(),
    failure: agentFailureSchema,
    eligibleRungs: z.array(z.enum(["retry", "switch", "wait_once"])),
    waitDisposition: fallbackWaitDispositionSchema,
    switchDisposition: fallbackSwitchDispositionSchema,
    failedTuple: chatRunSettingsSchemaPreUltracode.nullable(),
  }),
);

// ─── Pre-`auto` freezes of the provider-fallback tuples ─────────────────────
//
// Every one of these carries a run-settings TUPLE, and a tuple names a
// permission mode. `chat.subscribe@1.10` and `@1.11` are both pre-`auto`, so
// neither may advertise `auto` anywhere - including in a tuple describing
// where a fallback came FROM or is going TO, which is not the chat's own mode
// and is a wire value all the same.
//
// This was already wrong before the merge and nothing caught it: this branch
// pinned digests for `1.0`-`1.9` only, and `1.9` predates provider fallback,
// so no frozen line bound these schemas. Main's `1.10` pin (captured at
// `320fc0bac`, before `auto` existed anywhere) is what made it fail - 17 paths
// under `pendingFallback`, `pendingReturn` and `lastFailedAttempt` still
// reached the live enum.
const fallbackImpendingActionSchemaPreAuto = lazySchema(() =>
  fallbackImpendingActionSchemaPreUltracode.extend({
    target: chatRunSettingsSchemaPreAuto.nullable(),
  }),
);
const pendingFallbackSchemaPreAuto = lazySchema(() =>
  pendingFallbackSchemaPreUltracode.extend({
    failedTuple: chatRunSettingsSchemaPreAuto,
    targetTuple: chatRunSettingsSchemaPreAuto.nullable(),
    impendingAction: fallbackImpendingActionSchemaPreAuto.nullable(),
  }),
);
const pendingReturnSchemaPreAuto = lazySchema(() =>
  pendingReturnSchemaPreUltracode.extend({
    preferredTuple: chatRunSettingsSchemaPreAuto,
    fallbackTuple: chatRunSettingsSchemaPreAuto,
  }),
);
const lastFailedAttemptSchemaPreAuto = lazySchema(() =>
  lastFailedAttemptSchemaPreWaitResume.extend({
    failedTuple: chatRunSettingsSchemaPreAuto.nullable(),
  }),
);

/**
 * Which automatic outcome the host CONFIRMED (D215).
 *
 * One member per caller of the host's notice funnel
 * (`appendFallbackNoticeBlock`) - the enum is closed against the FUNNEL, not
 * against a curated subset, so a new appender cannot ship without widening
 * this. `return_unavailable` and `return_limited` are two members rather than
 * one because they are two different statements: the preferred provider is
 * gone, versus it is still rate limited. `superseded` is D134's row for a
 * traversal the user's own `agent.configure` ended - not a failure, but an
 * outcome all the same.
 */
export const fallbackOutcomeKindSchema = lazySchema(() =>
  z.enum([
    "applied",
    "wait_resumed",
    "switched_back",
    "return_unavailable",
    "return_limited",
    "settled",
    "superseded",
  ]),
);
export type FallbackOutcomeKind = z.infer<typeof fallbackOutcomeKindSchema>;

export const fallbackOutcomeDetailSchema = lazySchema(() =>
  z.object({
    label: z.string(),
    value: z.string(),
  }),
);
export type FallbackOutcomeDetail = z.infer<typeof fallbackOutcomeDetailSchema>;

/**
 * The last automatic fallback outcome the host confirmed, independent of
 * whether the transcript row carrying its notice is still in the bounded tail
 * (D215).
 *
 * ## Why this key exists at all
 *
 * Every automatic outcome is written as a provider-notice block appended to
 * `record.failed.assistantMessageId` and broadcast as a snapshot. That row is
 * the FAILED turn's row, so on a chat that has kept talking it falls out of the
 * bounded tail - and a consumer that must SPEAK a confirmed outcome then never
 * receives the notice body at all. Transcript residency is not a channel.
 *
 * ## Absence is not an outcome
 *
 * The key is cleared when a new traversal arms. Absent therefore means "no
 * confirmed outcome for the current incident" - it never means success,
 * cancellation or failure. Do not infer an outcome from this key
 * disappearing, and do not infer one from `pendingFallback` disappearing
 * either: terminal success, cancel and failure are all absent there too.
 */
export const lastFallbackOutcomeSchema = lazySchema(() =>
  z.object({
    /**
     * The notice block's id: `<prefix>:<traversalId>[:<hop>]`, minted
     * deterministically so a replayed phase re-derives the same string and the
     * funnel's idempotence makes it unique for the life of the outcome. THE
     * dedupe key for a consumer that must speak an outcome exactly once.
     */
    blockId: z.string(),
    /**
     * The assistant row the notice was appended to. May be OUTSIDE the bounded
     * tail - that is the whole reason this key exists - so treat it as an anchor
     * for later hydration, never as a row that can be read from this frame.
     */
    assistantMessageId: z.string(),
    kind: fallbackOutcomeKindSchema,
    title: z.string(),
    /**
     * The notice's explanatory sentence, or `null` when the title is the whole
     * statement.
     *
     * Not decorative, and not droppable: `return_unavailable`, `return_limited`,
     * `settled` and `superseded` carry their reason HERE and nowhere else. For
     * `superseded` the host picks between two sentences on the settlement's own
     * `heldCount`, so without this field a consumer cannot tell a settle that
     * paused the user's queue from one that did not.
     */
    message: z.string().nullable(),
    details: z.array(fallbackOutcomeDetailSchema),
    /**
     * A counter over writes to this slot, starting at 1 and reset when a new
     * traversal arms.
     *
     * Deliberately NOT the traversal's revision, which cannot order these: the
     * settled notice is written BEFORE the terminal transition commits, so a
     * settle with no transition between it and the preceding hop carries the
     * identical revision, and a consumer ordering by it would see a tie where
     * there is a real sequence.
     *
     * It orders writes within ONE incident and nothing else - it restarts across
     * the clear, so `2` on this incident is not "after" `7` on the last. It is
     * not an identity either: {@link blockId} is, and it is globally unique, so a
     * consumer that dedupes on `blockId` needs nothing from this field, and one
     * that asks "is this frame newer than what I hold" gets a total order.
     */
    sequence: z.number().int().positive(),
  }),
);
export type LastFallbackOutcome = z.infer<typeof lastFallbackOutcomeSchema>;

/**
 * Current hosts never set `suggestedPrompt`, and current clients ignore it. It
 * stays because no minor on this line may remove a key an earlier minor had.
 */
export const chatSuggestedPromptSchema = lazySchema(() => z.string());

/**
 * The provider's running estimate of the thinking tokens the active turn has
 * spent (`chat.subscribe@1.20`), shown beside the streaming "Thinking" label.
 *
 * An ESTIMATE for a progress indicator, not usage: the turn's final usage
 * carries the real output tokens, so this is never written to a message, a
 * journal or a publication. A whole, non-negative count - the host rounds the
 * provider's value before it reaches the wire.
 */
export const chatThinkingTokensEstimateSchema = lazySchema(() =>
  z.number().int().nonnegative(),
);

// Historical snapshot field set. The live snapshot grows from this base;
// additions must not flow backwards into chat.subscribe 1.7.
const chatSnapshotSchemaV17 = lazySchema(() =>
  z.object({
    chat: chatSchemaV18.extend({
      events: z.array(chatEventSchemaPreProviderSelection).default([]),
    }),
    access: chatAccessSchema,
    // Neither the shell host (`1.11`) nor `auto` (`1.13`).
    queue: chatQueueStateSchemaPreShellHostPreAuto,
    // Authoritative in-progress state (see `chatRunStatusSchema`). The GUI's
    // in-progress indicators read this, not `activeTurn`.
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreMidTurnSettings.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    // Local-only worktree binding projected from host SQLite at subscribe
    // time. `null` means the binding has not been decided for this owner yet.
    // Not part of the cloud-synced chat record - see worktree-schemas.ts.
    worktreeBinding: worktreeBindingSchema.nullable(),
    // Computed, ephemeral disk-truth: the `workspacePath` of every binding entry
    // whose effective directory (`worktreePath ?? workspacePath`) is missing on
    // disk, recomputed host-side whenever the binding changes. Drives the
    // composer's missing-worktree error + send gate. `[]` when the binding is null
    // or every bound directory exists. Never persisted - see worktree-schemas.ts.
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    // Cumulative file changes for the whole chat (first-snapshot → current),
    // computed host-side from checkpoint manifests + current disk content.
    // Drives the pinned accumulated-changes panel above the composer.
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchemaPreHtml),
    // In-flight background work (backgrounded subagents, run_in_background
    // commands, Monitors). OPTIONAL on purpose: `undefined` means this host/session
    // does not expose background-item controls, so the renderer hides the
    // Background section and never sends stop actions; a present (possibly empty)
    // array means the controls are supported. This is the capability sentinel.
    // Frozen at the arms 1.7 shipped (no `fallback-wait`); the live snapshot
    // below re-binds the live union.
    backgroundItems: z.array(backgroundItemSchemaPreFallbackWait).optional(),
    // The shells this chat created (`createdByAgentId === chatId`), whatever
    // their state - a shell keeps running long after the turn that started it,
    // so this is NOT a subset of `backgroundItems`. Chat-scoped
    // because every surface that reads it is: the chat tile's menu and the
    // chat's Background panel.
    //
    // `default([])`, NOT `optional()`, unlike `backgroundItems`: optional only on
    // the wire INPUT, always present after parsing, so no consumer null-checks it
    // (the same input/output split the queue item's delivery fields use). That
    // deliberately gives up the capability sentinel `backgroundItems` gets from
    // its optionality - and nothing is lost with it. A host too old to send this
    // has no managed-command subsystem at all, so it genuinely owns no commands
    // and `[]` is the truth rather than a fallback; and the UI is presence-based,
    // rendering "old host" and "none yet" identically either way.
    managedCommands: z.array(managedCommandSchema).default([]),
    // The subset of this chat's shells whose last output a committed Stop fence
    // is holding back (`chat.subscribe@1.6`). A SUBSET, not a parallel set: every
    // entry has a `managedCommands` row under the same id, and this only marks
    // which of them are waiting on an explicit Deliver.
    //
    // It rides the snapshot rather than being derived client-side because a hold
    // is DURABLE - it outlives the host process that installed it, so the client
    // cannot reconstruct it from anything it watched happen, and a shell whose
    // FINAL batch was captured never produces the later output that would
    // otherwise reveal one.
    //
    // `default([])` for the same reason `managedCommands` is defaulted rather
    // than optional, and the capability sentinel is given up just as deliberately:
    // a host too old to send this cannot install holds either, so `[]` is the
    // truth and not a fallback.
    heldUpdates: z.array(heldManagedCommandUpdateSchema).default([]),
    // Whether the host considers a turn genuinely active or activating right
    // now - exactly its own `isTurnInProgress()` (backs `stop`'s
    // `NO_ACTIVE_TURN` rejection). Narrower than `runStatus !== "idle"`, which
    // also reads "running" while a queued item is pending or visible
    // background work outlives the turn - neither of which corresponds to an
    // active turn. Consumers that need "is there a turn to stop/attribute an
    // indicator to/block a restore against" should read this, not derive it
    // from `runStatus`. OPTIONAL for the same rolling-update reason as
    // `backgroundItems`: an older host omits it, and the renderer falls back to
    // its own `runStatus`/`activeTurn`/`queue`/`backgroundItems`-derived
    // approximation (see `chat-tile-session-state.ts`) rather than treating a
    // missing value as either "always active" or "never active" - both would
    // be wrong for the whole session against an older host.
    turnInProgress: z.boolean().optional(),
  }),
);
export const chatSnapshotSchemaPreUltracode = lazySchema(() =>
  chatSnapshotSchemaV17.extend({
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchema),
    messageDelivery: chatMessageDeliverySchema.nullable().optional(),
    chat: chatSchema,
    // Re-widened for the same reason `chatSchema` re-widens `settings`: the V17
    // base is pre-`auto` because 1.7 and 1.8 embed it.
    queue: chatQueueStateSchemaPreUltracode,
    // This agent's port forwards (`chat.subscribe@1.14`). No contract binds this
    // full-snapshot shape any more - it is the client's one snapshot TYPE - so
    // the field is here to keep that type in step with the windowed snapshot,
    // and `[]` is simply true of every line that carries a full snapshot.
    portForwards: z.array(chatPortForwardSchemaPreLowPorts).default([]),
    pendingApprovals: z.array(chatApprovalStateSchema),
    // The live file-edit card (`1.20`); the V17 base is frozen pre-`cautious`.
    pendingFileEditApprovals: z.array(chatFileEditApprovalStateSchema),
    backgroundItems: z.array(backgroundItemSchema).optional(),
    // The live fallback traversal, or absent when there is none
    // (`chat.subscribe@1.10`). Optional rather than nullable so an older host's
    // silence and a newer host's "no traversal" are the same value to a
    // renderer - see `pendingFallbackSchemaPreUltracode`.
    pendingFallback: pendingFallbackSchemaPreUltracode.optional(),
    // The switch-back offer, or absent when none has surfaced
    // (`chat.subscribe@1.10`). Same optionality contract as `pendingFallback`,
    // and stripped by the same pre-1.10 projection.
    pendingReturn: pendingReturnSchemaPreUltracode.optional(),
    // The failed attempt the error card's rungs act on, or absent when the chat
    // is not in the state those rungs are for at all (`chat.subscribe@1.10`,
    // D152). NOT "absent when the host would not admit a rung" - that was true
    // until F6, and `waitDisposition` falsified it: the DTO's job now includes
    // saying why a rung is WITHHELD, so it is present in exactly the cases where
    // `eligibleRungs` is missing one. Same optionality contract and the same
    // pre-1.10 strip as the two above.
    lastFailedAttempt: lastFailedAttemptSchemaPreUltracode.optional(),
    // The last CONFIRMED automatic outcome (`chat.subscribe@1.10`, D215). A
    // FOURTH explicit key on the same 1.10 gate and the same pre-1.10 strip.
    // Unlike the three above it is not derived from the live traversal - it
    // outlives the traversal that produced it and is cleared by the next ARM,
    // because its whole job is to be readable after the incident's transcript
    // row has left the bounded tail.
    lastFallbackOutcome: lastFallbackOutcomeSchema.optional(),
    // Current hosts never set it and current clients ignore it; it stays
    // because a minor on this line cannot remove a key - see
    // `chatSuggestedPromptSchema`.
    suggestedPrompt: chatSuggestedPromptSchema.optional(),
    // The `1.20` live-only estimate, kept in step with the windowed snapshot
    // for the reason `portForwards` is above. No line that binds this shape can
    // carry it - every full-snapshot line is below `1.20` - so the host deletes
    // it from every snapshot it sends on one.
    thinkingTokensEstimate: chatThinkingTokensEstimateSchema.optional(),
    // Absent on older hosts; clients then approximate queue admission locally.
    sendWouldQueue: z.boolean().optional(),
  }),
);
export type ChatSnapshot = z.infer<typeof chatSnapshotSchema>;

// The full snapshot as a READER holds it: open rows, events and queue, the head
// still closed. No line binds this shape - the legacy full-snapshot lines are
// frozen closed - it is the client's one snapshot TYPE, which it also builds
// itself from a windowed transcript, so it has to admit what `1.22` delivers.
export const openChatSnapshotSchemaPreUltracode = lazySchema(() =>
  chatSnapshotSchemaPreUltracode.extend({
    chat: openChatSchema,
    queue: openChatQueueStateSchemaPreUltracode,
  }),
);
export type OpenChatSnapshot = z.infer<typeof openChatSnapshotSchema>;

export const chatErrorNoticeSchema = lazySchema(() =>
  z.object({
    code: z.string(),
    message: z.string(),
    severity: z.enum(["info", "warning", "error"]),
    clientActionId: z.string().nullable(),
  }),
);
export type ChatErrorNotice = z.infer<typeof chatErrorNoticeSchema>;

const chatSubscribeSnapshotServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaPreUltracode,
  }),
);

// The frame as `chat.subscribe@1.13`-`1.17` ship it. `1.18` widens its failed
// attempt and `1.20` widens it again on the live frame below; the pre-`auto`
// freeze grows from this one too, so nothing either added can reach a line
// below it.
const chatSubscribeTurnStateChangedServerFrameSchemaV113ToV117 = lazySchema(
  () =>
    z.object({
      kind: z.literal("turnStateChanged"),
      ...textFrameFields,
      ...chatReferenceFields,
      // `runStatus` rides every turn-state broadcast so the GUI's in-progress
      // indicator updates the instant a turn is requested, stops, or completes
      // - including the request→activeTurn window where `activeTurn` is still
      // null.
      runStatus: chatRunStatusSchema,
      activeTurn: chatActiveTurnSchemaPreMidTurnSettings.nullable(),
      // Background-items deltas ride this same broadcast (added/settled/
      // stopped). Optional for the same capability-sentinel reason as the
      // snapshot field; an older host omits it and the renderer keeps its last
      // snapshot value. Frozen at the kinds `1.16` shipped (no `cron`).
      backgroundItems: z.array(backgroundItemSchemaPreCron).optional(),
      // See `chatSnapshotSchemaPreUltracode.turnInProgress` - same predicate, same
      // optionality, same conservative-fallback contract.
      turnInProgress: z.boolean().optional(),
      // Rides this broadcast for the same reason `backgroundItems` does: every
      // transition the DTO describes is a turn-state transition too, so a
      // separate frame would be a second ordering to get wrong. Absent means
      // "no traversal", and unlike `backgroundItems` the renderer must NOT keep
      // its last value - that is how a settled traversal's card would outlive
      // it.
      pendingFallback: pendingFallbackSchemaPreUltracode.optional(),
      // Same rule, same reason: the banner must vanish when the offer is
      // answered, so an absent key CLEARS rather than preserving the last
      // value.
      pendingReturn: pendingReturnSchemaPreUltracode.optional(),
      // Same rule again (D152). The card must vanish when a replacement lands
      // or a traversal takes the chat back over, so an absent key CLEARS - a
      // renderer that kept its last value would offer Retry on a turn that has
      // since succeeded, which is the exact defect D122 closed on the host
      // side. Frozen before `1.18`'s `waitResumesAt`.
      lastFailedAttempt: lastFailedAttemptSchemaPreWaitResume.optional(),
      // The last confirmed automatic outcome (D215). The clearing rule is the
      // same in mechanism and OPPOSITE in timing: an absent key clears, but this
      // one is cleared by the next ARM rather than by the traversal ending - a
      // settled traversal's outcome is exactly what a consumer still needs to
      // speak.
      lastFallbackOutcome: lastFallbackOutcomeSchema.optional(),
    }),
);

// The frame as `chat.subscribe@1.18` ships it: the failed attempt names when
// its wait would resume (`waitResumesAt`). `.extend` over the existing key
// keeps its position, so the shape moves by that nested key alone.
const chatSubscribeTurnStateChangedServerFrameSchemaV118 = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchemaV113ToV117.extend({
    lastFailedAttempt: lastFailedAttemptSchemaPreUltracode.optional(),
  }),
);

// The live frame (`chat.subscribe@1.20`): the cron kind in `backgroundItems`
// and `suggestedPrompt`. `.extend` over an existing key keeps its position, so
// the new key lands last and nothing else moves.
const chatSubscribeTurnStateChangedServerFrameSchema = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchemaV118.extend({
    backgroundItems: z.array(backgroundItemSchema).optional(),
    // Current hosts never set it and current clients ignore it; it stays
    // because a minor on this line cannot remove a key - see
    // `chatSuggestedPromptSchema`.
    suggestedPrompt: chatSuggestedPromptSchema.optional(),
  }),
);

// `1.34` also licenses publishing an activation's starting turn before the
// provider turn exists. Older subscribers keep the pre-activation projection.
const chatSubscribeTurnStateChangedServerFrameSchemaV134 = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchema.extend({
    sendWouldQueue: z.boolean().optional(),
  }),
);

// Frozen at 1.20–1.23: those peers have cron items but no next-run key.
const chatSubscribeTurnStateChangedServerFrameSchemaPreCronNextRun = lazySchema(
  () =>
    chatSubscribeTurnStateChangedServerFrameSchemaV118.extend({
      backgroundItems: z.array(backgroundItemSchemaPreCronNextRun).optional(),
      suggestedPrompt: chatSuggestedPromptSchema.optional(),
    }),
);

// The same frame as every line below `1.13` ships it. It broadcasts the
// fallback traversal state, and all three of those keys carry run-settings
// TUPLES that name a permission mode - so on a pre-`auto` line they must be
// the frozen tuples, exactly as the snapshot's copies are. This frame is
// shared by every minor, which is why freezing the snapshot alone left `1.10`
// still advertising `auto` through it. Built over the `1.13`-`1.17` freeze,
// never the live frame, so nothing `1.20` added reaches these lines.
const chatSubscribeTurnStateChangedServerFrameSchemaPreAuto = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchemaV113ToV117.extend({
    pendingFallback: pendingFallbackSchemaPreAuto.optional(),
    pendingReturn: pendingReturnSchemaPreAuto.optional(),
    lastFailedAttempt: lastFailedAttemptSchemaPreAuto.optional(),
  }),
);

/**
 * The chat's managed commands changed (`chat.subscribe@1.6`). Carries the WHOLE
 * set, not a delta - the same "upsert the world" shape `backgroundItems` uses
 * on `turnStateChanged`, so the renderer's reducer is one assignment and a
 * dropped frame can never leave a stale row behind.
 *
 * It is its own frame rather than another field on `turnStateChanged` because
 * its trigger is not a turn: a shell exits, is restarted, or is deleted long
 * after the turn that created it ended, and the host's turn broadcast carries
 * run-status side effects (activity/presence tiering) that a command's
 * lifecycle must not fire.
 *
 * Never sent to a peer that negotiated ≤1.5: it has no variant for this kind,
 * and the whole surface arrives together or not at all.
 */
// Parameterised over the command schema for the same reason `blockDelta` is
// parameterised over its event schema: a frozen bundle and the live one can
// disagree about the command shape. Only the LIVE `1.6` calls it today - the
// collapse deleted the frozen `1.6` bundle that was the second caller - so the
// parameter is momentarily single-use. It stays because the freeze discipline
// above brings the second caller straight back: the moment `1.6` ships, this
// frame gets a hand-frozen command schema alongside the live one again.
function managedCommandsChangedServerFrameSchema<
  CommandSchema extends z.ZodType,
>(commandSchema: CommandSchema) {
  return z.object({
    kind: z.literal("managedCommandsChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    // Defaulted for the same reason as the snapshot's field: a consumer reads
    // one array shape on both channels and never null-checks either.
    managedCommands: z.array(commandSchema).default([]),
  });
}

const chatSubscribeManagedCommandsChangedServerFrameSchema = lazySchema(() =>
  managedCommandsChangedServerFrameSchema(managedCommandSchema),
);

const chatSubscribeManagedCommandsChangedServerFrameSchemaV151 = lazySchema(
  () => managedCommandsChangedServerFrameSchema(chatManagedCommandSchema),
);

/**
 * This agent's port forwards changed (`chat.subscribe@1.14`): the WHOLE set,
 * re-sent on every change, exactly as `managedCommandsChanged` re-sends its
 * set - a forward that is gone is simply absent from the next frame, so there
 * is no removal frame to lose. The set is small (a forward is a deliberate
 * act, and the row carries no counters to churn it), which is what makes
 * whole-set cheap enough to be the only shape.
 *
 * Never sent to a peer that negotiated <=1.13: it has no variant for this
 * kind, and the host's per-minor projection drops the frame.
 */
const chatSubscribePortForwardsChangedServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("portForwardsChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    // Defaulted for the same reason as the snapshot's field: a consumer reads
    // one array shape on both channels and never null-checks either.
    portForwards: z.array(chatPortForwardSchemaPreLowPorts).default([]),
  }),
);

/** `1.66`: the same frame with forwards on any port from 1. */
const chatSubscribePortForwardsChangedServerFrameSchemaV166 = lazySchema(() =>
  chatSubscribePortForwardsChangedServerFrameSchema.extend({
    portForwards: z.array(chatPortForwardSchema).default([]),
  }),
);

/**
 * The active turn's thinking-token estimate moved (`chat.subscribe@1.20`) -
 * see `chatThinkingTokensEstimateSchema`.
 *
 * Its own LIGHT frame rather than a key on `turnStateChanged`, because that
 * frame is the WHOLE turn state (background items, the fallback DTOs) and
 * recomputing and queueing all of it once a second for one number is the cost
 * this frame exists to avoid. The host coalesces it to at most one per second.
 * The snapshot carries the latest value too (`thinkingTokensEstimate`), so a
 * reconnect mid-thought is not blank.
 *
 * Turn-scoped, because the provider's estimate is: a renderer applies it only
 * while `turnId` is the active turn and clears it on the turn-end state it
 * already receives.
 *
 * Never sent to a peer that negotiated `<=1.18`: it has no variant for this
 * kind, and the host's per-minor projection drops the frame whole.
 */
const chatSubscribeThinkingTokensServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("thinkingTokens"),
    ...textFrameFields,
    ...chatReferenceFields,
    turnId: z.string(),
    estimate: chatThinkingTokensEstimateSchema,
  }),
);

// `1.6` shipped (cli-v1.2.0) binding the command shape as it then was, so it
// is pinned to the pre-relaunch literal: the live schema's
// `relaunchOnHostRestart` belongs to `1.7`+ only, and the host strips it for a
// `1.6` peer (`chat-frame-projection.ts`).
const chatSubscribeManagedCommandsChangedServerFrameSchemaV16 = lazySchema(() =>
  managedCommandsChangedServerFrameSchema(managedCommandSchemaPreRelaunch),
);

/**
 * The chat's HELD updates changed (`chat.subscribe@1.6`). Same "upsert the
 * world" shape as `managedCommandsChanged`, and its own frame for the same
 * reason that one is: its trigger is neither a turn nor a command lifecycle
 * transition. A hold appears when a Stop commits and disappears when the
 * command's next line crosses the hold boundary or a Deliver releases it -
 * none of which move the command's own status, so a held change would ride
 * `managedCommandsChanged` only by re-broadcasting an unchanged command set.
 *
 * Sent only to a peer that negotiated ≥1.6. A `1.5` peer has no variant for
 * this kind and would fail its strict decode of the frame, so the host drops
 * it there rather than degrading the surface halfway - exactly how
 * `managedCommandsChanged` is withheld from ≤1.5.
 */
const chatSubscribeHeldUpdatesChangedServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("heldUpdatesChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    // Defaulted for the same reason the sibling frames' arrays are: one array
    // shape on both channels, and no consumer null-checks either.
    heldUpdates: z.array(heldManagedCommandUpdateSchema).default([]),
  }),
);

// ─── Interview lifecycle frames ────────────────────────────────────────────
//
// Both frames changed on `1.7`, so each has a hand-frozen pre-`1.7` copy and a
// live one, and the common-frame factory below is parameterized over the pair.
// The frozen copies are what every line through `@1.6` binds.

const interviewAnsweredServerFrameSchemaPreSettlement = lazySchema(() =>
  z.object({
    kind: z.literal("interviewAnswered"),
    ...textFrameFields,
    ...chatReferenceFields,
    blockId: z.string(),
    answers: z.array(runtimeInterviewAnswerSchemaPreSettlement),
    resolvedAt: z.number(),
  }),
);

const interviewErroredServerFrameSchemaPreSettlement = lazySchema(() =>
  z.object({
    kind: z.literal("interviewErrored"),
    ...textFrameFields,
    ...chatReferenceFields,
    blockId: z.string(),
    reason: z.string(),
    resolvedAt: z.number(),
  }),
);

// Live (`chat.subscribe@1.7`). `answers` carries selection evidence, and
// `delivery` is the content-free outbox projection for a DETACHED settlement,
// joined by `settlementId`. It rides the lifecycle frame - rather than
// requiring a fresh settlement - precisely so a `pending → delivering →
// delivered` transition can be broadcast without inventing a second settlement
// for the same answer. Defaulted null so an active waiter (which has no outbox
// item at all) is representable as "no delivery to speak of", never as failure.
const interviewAnsweredServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("interviewAnswered"),
    ...textFrameFields,
    ...chatReferenceFields,
    blockId: z.string(),
    answers: z.array(runtimeInterviewAnswerSchema),
    resolvedAt: z.number(),
    settlementId: z.string().nullable().default(null),
    settlementSource: z.enum(["gui", "runtime"]).nullable().default(null),
    delivery: interviewDeliveryProjectionSchema.nullable().default(null),
  }),
);

// Live (`chat.subscribe@1.7`). `reason` stays exactly what it was - the
// user-visible text - and the canonical facts ride ALONGSIDE it: `outcome`
// distinguishes an explicit Skip from a genuine failure (both of which this
// frame has always represented identically), and `draftAnswers` carries the
// saved-but-unsent values a Skip may have kept. Both defaulted, so a host that
// settles without canonical metadata produces the pre-`1.7` meaning unchanged.
//
// TWO LIFECYCLE INVARIANTS ARE ENCODED, not merely documented, because this
// frame is where an untruthful combination would enter history:
//
//   1. `outcome` here is `skipped | failed | null` - never `answered`. An
//      answered interview settles through `interviewAnswered`; the same block
//      arriving as "errored but answered" is a contradiction no consumer
//      should have to reconcile.
//   2. `draftAnswers` are saved-but-unsent values from an explicit Skip, so
//      they are only meaningful when `outcome === "skipped"`. Drafts attached
//      to a failure or to an unknown outcome would make the card claim the
//      user saved work it has no basis for.
//
// Enforced with `superRefine` rather than a discriminated union, deliberately.
// A union here would make `Extract<ChatSubscribeServerFrame, { kind:
// "interviewErrored" }>` a union of three shapes, so every consumer -
// `ChatStreamCallbacks.onInterviewErrored`, the GUI chat store - would have to
// narrow before reading `reason`, a field whose meaning does not vary. That
// trades real ergonomic cost across the client for no additional safety: the
// refinement rejects the same payloads at the same boundary. This file's
// `chatQueuedItemSchemaPreCanvas` records the mirror-image tradeoff for a case where
// the union genuinely was worth it.
const interviewErroredServerFrameSchema = lazySchema(() =>
  z
    .object({
      kind: z.literal("interviewErrored"),
      ...textFrameFields,
      ...chatReferenceFields,
      blockId: z.string(),
      reason: z.string(),
      resolvedAt: z.number(),
      outcome: z.enum(["skipped", "failed"]).nullable().default(null),
      draftAnswers: z.array(runtimeInterviewAnswerSchema).default([]),
      settlementId: z.string().nullable().default(null),
      settlementSource: z.enum(["gui", "runtime"]).nullable().default(null),
      delivery: interviewDeliveryProjectionSchema.nullable().default(null),
    })
    .superRefine((frame, ctx) => {
      if (frame.draftAnswers.length === 0) return;
      if (frame.outcome === "skipped") return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["draftAnswers"],
        message:
          "interviewErrored.draftAnswers require outcome === 'skipped': saved drafts only exist for an explicit Skip.",
      });
    }),
);

// `blockDelta`'s `event` schema is the one shared-frame shape that changes
// incompatibly across `chat.subscribe` minors (`runtimeEventSchema` gained
// `workflow.*` in `1.3`), so it is versioned separately from the rest of the
// shared frames via this factory - see `chatSubscribeSharedServerFrameSchemasV12`
// (frozen) vs `chatSubscribeSharedServerFrameSchemas` (live) below.
function blockDeltaServerFrameSchema<EventSchema extends z.ZodType>(
  eventSchema: EventSchema,
) {
  return z.object({
    kind: z.literal("blockDelta"),
    ...textFrameFields,
    ...chatReferenceFields,
    event: eventSchema,
  });
}

// Common frame membership through chat.subscribe 1.8. Add newer frame kinds
// to the current list rather than changing this shared historical factory.
// Order-preserving factory for the common (non-blockDelta) shared frames. The
// three sender-bearing frames (`messageAccepted`/`queueChanged`/`eventAppended`)
// are parameterized so the released `chat.subscribe@1.0–1.3` lines can bind the
// pre-`inReplyTo` frozen chat-tree while the live line binds the current one;
// `action` is parameterized because `actionAck` echoes the action-kind enum,
// which grew on `1.6` (`stopBackgroundSession`) after `1.5` shipped; and the
// two interview lifecycle frames are parameterized because `1.7` grows both
// (selection evidence, canonical outcome, saved drafts, and the detached
// delivery projection).
// Everything else is byte-identical across live and frozen. Variant order is
// preserved (the wire-compat differ matches union variants by `kind`, but
// keeping order avoids churn in any order-sensitive fixture).
function buildChatSubscribeCommonServerFrameSchemas<
  MessageSchema extends z.ZodType,
  QueueSchema extends z.ZodType,
  EventSchema extends z.ZodType,
  ActionSchema extends z.ZodType,
  ApprovalSchema extends z.ZodType,
  FileEditApprovalSchema extends z.ZodType,
  InterviewAnsweredSchema extends z.ZodType,
  InterviewErroredSchema extends z.ZodType,
  ExtraActionAckFields extends z.ZodRawShape,
  ExtraQueueChangedFields extends z.ZodRawShape,
>(schemas: {
  readonly message: MessageSchema;
  readonly queue: QueueSchema;
  readonly event: EventSchema;
  readonly action: ActionSchema;
  readonly approval: ApprovalSchema;
  /**
   * The file-edit card: frozen pre-`cautious` on every line through `1.19`,
   * live on `1.20`, the same axis `approval` moves on.
   */
  readonly fileEditApproval: FileEditApprovalSchema;
  readonly interviewAnswered: InterviewAnsweredSchema;
  readonly interviewErrored: InterviewErroredSchema;
  /**
   * Extra `actionAck` members that exist only on the lines that mint them -
   * `{}` on every released family, the fallback grace-hold `token` from `1.10`,
   * and the draft-image refusal `cause` from `1.12`.
   *
   * Parameterized rather than defaulted onto the shared shape, which is the
   * mistake this parameter exists to prevent. `backgroundStopTaskIds` above
   * looks like a precedent for adding a defaulted key here, and is not: it is
   * in the released baseline already, so it reads as always-present to every
   * shipped peer. A key added to this factory TODAY lands on all eleven
   * bindings at once, and `released-baseline-compat` calls that breaking on
   * each released host→client slot - correctly, since a released host never
   * emits it and a consumer that assumes it is populated reads undefined.
   */
  readonly extraActionAckFields: ExtraActionAckFields;
  readonly extraQueueChangedFields: ExtraQueueChangedFields;
}) {
  return [
    lazySchema(() =>
      z.object({
        kind: z.literal("actionAck"),
        ...textFrameFields,
        ...chatReferenceFields,
        clientActionId: z.string(),
        action: schemas.action,
        status: chatActionAckStatusSchema,
        reason: z.string().nullable(),
        code: z.string().nullable(),
        // For background stop-all, task ids whose provider stop request was accepted
        // even when the aggregate action is rejected for partial failure. Defaulted
        // so a `chat.subscribe@1.0` host (no background-items support) still
        // parses - it never emits a background-stop ack, so `[]` is the correct
        // reading, not a lossy fallback.
        backgroundStopTaskIds: z.array(z.string()).default([]),
        // The per-line members - see `extraActionAckFields` on the parameter
        // object above for why they arrive that way and not as members here.
        ...schemas.extraActionAckFields,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("messageAccepted"),
        ...textFrameFields,
        ...chatReferenceFields,
        message: schemas.message,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("queueChanged"),
        ...textFrameFields,
        ...chatReferenceFields,
        queue: schemas.queue,
        ...schemas.extraQueueChangedFields,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("approvalRequested"),
        ...textFrameFields,
        ...chatReferenceFields,
        approval: schemas.approval,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("approvalResolved"),
        ...textFrameFields,
        ...chatReferenceFields,
        approvalId: z.string(),
        decision: runtimeApprovalDecisionSchema,
        resolvedAt: z.number(),
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("fileEditApprovalRequested"),
        ...textFrameFields,
        ...chatReferenceFields,
        approval: schemas.fileEditApproval,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("fileEditApprovalResolved"),
        ...textFrameFields,
        ...chatReferenceFields,
        approvalId: z.string(),
        decision: runtimeApprovalDecisionSchema,
        resolvedAt: z.number(),
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("interviewRequested"),
        ...textFrameFields,
        ...chatReferenceFields,
        blockId: z.string(),
        requestedAt: z.number(),
      }),
    ),
    schemas.interviewAnswered,
    schemas.interviewErrored,
    lazySchema(() =>
      z.object({
        kind: z.literal("eventAppended"),
        ...textFrameFields,
        ...chatReferenceFields,
        event: schemas.event,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("restoreStarted"),
        ...textFrameFields,
        ...chatReferenceFields,
        ...restoreStartedManifestSchema.shape,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("restoreProgress"),
        ...textFrameFields,
        ...chatReferenceFields,
        checkpointId: z.string(),
        processedCount: z.number(),
        totalCount: z.number(),
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("restoreCompleted"),
        ...textFrameFields,
        ...chatReferenceFields,
        checkpointId: z.string(),
        finishedAt: z.number(),
        results: z.array(restoreResultEntrySchema),
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("errorNotice"),
        ...textFrameFields,
        ...chatReferenceFields,
        notice: chatErrorNoticeSchema,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("worktreeStateChanged"),
        ...textFrameFields,
        ...chatReferenceFields,
        worktreeBinding: worktreeBindingSchema.nullable(),
        // Recomputed alongside `worktreeBinding` (see chatSnapshotSchemaPreUltracode) so the
        // composer's missing-worktree gate updates reactively on every binding edit.
        missingWorktreePaths: z.array(z.string()),
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("pong"),
        ...textFrameFields,
      }),
    ),
  ];
}

// Frozen common frames bound to `chat.subscribe@1.7`-`1.9`: the pre-fallback
// action set, no grace-hold lease on `actionAck`, the pre-shell-host queue
// item, and pre-`auto` on both leaves the permission mode reaches - the queued
// turn's settings and the approval card's judge fields. `1.10` added the first
// two, `1.11` the shell host, `1.12` the rejected-attachment cause and `1.13`
// the last, so no list below aliases this one.
const chatSubscribeCommonServerFrameSchemasV18 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaV18,
    queue: chatQueueStateSchemaPreShellHostPreAuto,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV17ToV19,
    approval: chatApprovalStateSchemaPreAuto,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {},
  });

// The grace-hold LEASE minted by an accepted `fallback.holdForChoice`, and the
// handle a later `chat.fallback.chooseTarget` presents to prove it is acting
// on the hold it took. One live lease per traversal; a stale or foreign token
// is rejected `CHOICE_LEASE_STALE` (`actionAck.code` is an open string, so the
// new rejection codes need no enum growth).
//
// It rides the ACK rather than a frame of its own so the lease and the
// acceptance are one message: a token delivered separately could arrive after
// the client had already given up on the hold. Bound by `1.10` and up.
const fallbackGraceHoldLeaseFields = {
  token: lazySchema(() => z.string().nullable().default(null)),
};

// Why the host could not bridge a hash-only draft image. Meaningful only for a
// `rejected` ack with code `MISSING_ATTACHMENT_BYTES`; hosts omit it otherwise,
// and `projectChatActionAckForVersion` strips it below `1.12`.
//
// Main's `1.12` addition, and it rides a DIFFERENT axis from `auto`: a line can
// carry the cause without carrying `auto` - that is exactly what `1.12` is - so
// the two freezes compose rather than nesting. Optional rather than nullable
// for the same reason `pendingFallback` is on `1.10`: a stripped optional
// member and an absent one are the same frame.
const draftImageAckCauseFields = {
  cause: lazySchema(() =>
    z.enum(["unsupported-format", "too-large", "not-on-host"]).optional(),
  ),
};

/**
 * Why steering a queued prompt would end the running turn and restart it on
 * that prompt instead of folding it in:
 *
 * - `harness`: the running harness cannot take a message mid-turn;
 * - `settings`: the prompt's model, reasoning effort, service tier or profile
 *   differs from the running turn's;
 * - `images`: the prompt carries images the harness cannot take mid-turn.
 *
 * `slash_command` and `skills` remain decodable for compatibility. Hosts queue
 * those prompts for the next turn when the running session cannot admit them.
 */
export const chatQueueSteerRestartReasonSchema = lazySchema(() =>
  z.enum(["harness", "settings", "images", "slash_command", "skills"]),
);
export type ChatQueueSteerRestartReason = z.infer<
  typeof chatQueueSteerRestartReasonSchema
>;

/** The `actionAck.code` of a queued steer refused for want of confirmation. */
export const QUEUE_STEER_RESTART_UNCONFIRMED_CODE =
  "QUEUE_STEER_RESTART_UNCONFIRMED";

/**
 * The `actionAck.code` of a person's message, edit or steer refused because
 * the chat's host could not check it after an update: it stays read-only
 * until a later check gives it a kind.
 */
export const CHAT_NOT_CHECKED_CODE = "CHAT_NOT_CHECKED";

/**
 * The `actionAck.code` (and `errorNotice` code) of an edit or a
 * delete-from-here refused because a message it would change or remove, in
 * the chat or waiting in its queue, was written by a different person than
 * the one asking. Nothing changes. Like every code, it travels as an open
 * string: a client that does not know it shows the notice's sentence.
 */
export const OTHER_PERSON_IN_CUT_CODE = "OTHER_PERSON_IN_CUT";

// Every reason a queued steer would restart the turn, on a `rejected` ack
// carrying `QUEUE_STEER_RESTART_UNCONFIRMED`: the host refuses a restart the
// client did not confirm, and names each cause so the confirm dialog can.
// Absent on every other ack. `1.40`; `projectChatActionAckForVersion` strips
// it below. Optional for the same reason `cause` is.
const steerRestartAckFields = {
  steerRestartReasons: lazySchema(() =>
    z.array(chatQueueSteerRestartReasonSchema).optional(),
  ),
};

// Frozen common frames bound to `chat.subscribe@1.10`: provider fallback's
// action set and lease token, on the pre-shell-host queue item and still
// pre-`auto` on the queue and the approval card. `1.11` added the shell host,
// `1.12` the rejected-attachment cause and `1.13` re-widened the permission
// mode, so no list below aliases this one.
const chatSubscribeCommonServerFrameSchemasV110 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaV18,
    queue: chatQueueStateSchemaPreShellHostPreAuto,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV110ToV114,
    approval: chatApprovalStateSchemaPreAuto,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: fallbackGraceHoldLeaseFields,
  });

// Frozen common frames bound to `chat.subscribe@1.11` - the tier this merge
// created. `1.11` is main's shell-host line: the queued managed-command item
// carries `hostId`, so the queue is NOT the pre-shell-host freeze, but the
// permission mode is still pre-`auto` because `auto` only arrives at `1.13`.
// That combination existed on neither side before the merge, which is exactly
// why it needs its own list rather than an alias of either neighbour.
const chatSubscribeCommonServerFrameSchemasV111 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaV18,
    queue: chatQueueStateSchemaPreAuto,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV110ToV114,
    approval: chatApprovalStateSchemaPreAuto,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: fallbackGraceHoldLeaseFields,
  });

// Frozen common frames bound to `chat.subscribe@1.12` - the tier THIS merge
// created, for the same reason the merge before it minted `1.11`.
//
// `1.12` is main's draft-image line: a rejected attachment ack may carry the
// typed `cause`, so it is NOT the `1.11` freeze - and the permission mode is
// still pre-`auto`, because `auto` only arrives at `1.13`. Neither side had
// that combination: ours had pre-auto without the cause, main's had the cause
// on a line that knows nothing of `auto`. Aliasing either neighbour would hand
// a `1.12` peer a frame it cannot parse, in one direction or the other.
const chatSubscribeCommonServerFrameSchemasV112 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaV18,
    queue: chatQueueStateSchemaPreAuto,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV110ToV114,
    approval: chatApprovalStateSchemaPreAuto,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// `chat.subscribe@1.13`'s common frames: `auto` on the queue and the approval
// card, over main's draft-image ack cause - and the queue as it was BEFORE the
// port-forward item, which is the one axis `1.14` adds here. The card is the
// pre-tier one, which `1.16` re-widens.
const chatSubscribeCommonServerFrameSchemasV113 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaV18,
    queue: chatQueueStateSchemaPrePortForward,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV110ToV114,
    approval: chatApprovalStateSchemaPreTier,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// `chat.subscribe@1.14`'s common frames: the port-forward item on the queue,
// over `1.13`'s `auto`, with the pre-tier approval card and the pre-sender-host
// prompt item.
const chatSubscribeCommonServerFrameSchemasV114 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaV18,
    queue: chatQueueStateSchemaPreSentFromHost,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV110ToV114,
    approval: chatApprovalStateSchemaPreTier,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// `chat.subscribe@1.15`'s common frames: the live set with the pre-tier
// approval card (the axis `1.16` adds) and the pre-sender-host prompt item
// (the axis `1.17` adds).
const chatSubscribeCommonServerFrameSchemasV115 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaPreConversation,
    queue: chatQueueStateSchemaPreSentFromHost,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchemaPreTier,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// `chat.subscribe@1.16`'s common frames: the approval card's reason carries
// its tier, with no display facts (the axis `1.20` adds), and the prompt item
// has no sender host (the axis `1.17` adds).
const chatSubscribeCommonServerFrameSchemasV116 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaPreConversation,
    queue: chatQueueStateSchemaPreSentFromHost,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchemaPreDisplayFacts,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// `chat.subscribe@1.17`'s common frames: `1.16`'s with the queued prompt item
// naming the machine it was sent from, without the `pausedReason` `1.18` added
// to the queue, and the approval cards without display facts or `cautious` -
// the axis `1.20` adds.
const chatSubscribeCommonServerFrameSchemasV117 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaPreConversation,
    queue: chatQueueStateSchemaPrePausedReason,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchemaPreDisplayFacts,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// `chat.subscribe@1.18`'s common frames: `1.17`'s with the queue saying why it
// is paused, and the approval cards still without display facts or `cautious`.
const chatSubscribeCommonServerFrameSchemasV118 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaPreConversation,
    queue: chatQueueStateSchemaPreConversation,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchemaPreDisplayFacts,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames as `chat.subscribe@1.20` and `@1.21` ship them: the
// approval card carries the provider's display facts and `cautious`, and the
// three sender-bearing frames bind the closed harness enum. Frozen at the
// pre-conversation user row and queue since `1.25` opened above them.
const chatSubscribeCommonServerFrameSchemasV121 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaPreConversation,
    queue: chatQueueStateSchemaPreConversation,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The live CLOSED common frames: `1.21`'s bindings over the live user row and
// queue. No contract binds these - the closed live unions below are the
// writer's TYPE - so they follow the live record shapes rather than freezing.
const chatSubscribeCommonServerFrameSchemas =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchema,
    queue: chatQueueStateSchemaPreUltracode,
    event: chatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: { sendWouldQueue: z.boolean().optional() },
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
      ...steerRestartAckFields,
    },
  });
// The open-harness common frames as `chat.subscribe@1.32` and `@1.33` ship
// them: the queue frozen at its six pre-memory-curation arms.
const chatSubscribeCommonServerFrameSchemasOpenHarness =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreSlack,
    queue: openChatQueueStateSchemaPreMemoryCuration,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames as `chat.subscribe@1.34` ships them: `queueChanged`
// carries `sendWouldQueue`, over the queue frozen at its six
// pre-memory-curation arms.
const chatSubscribeCommonServerFrameSchemasOpenHarnessV134 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreSlack,
    queue: openChatQueueStateSchemaPreMemoryCuration,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: { sendWouldQueue: z.boolean().optional() },
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames as `chat.subscribe@1.35` through `@1.38` ship them:
// `1.34`'s over the open queue frozen at its seven pre-notification-digest
// arms, which may carry a memory-curation item.
const chatSubscribeCommonServerFrameSchemasOpenHarnessV135 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreSlack,
    queue: openChatQueueStateSchemaPreNotificationDigest,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: { sendWouldQueue: z.boolean().optional() },
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames as `chat.subscribe@1.39` ships them: `1.35`'s over the
// live open queue, which may carry a notification-digest item. Frozen without
// the steer restart reasons `1.40` adds to `actionAck`.
const chatSubscribeCommonServerFrameSchemasOpenHarnessV139 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreSlack,
    queue: openChatQueueStateSchemaPreUltracode,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: { sendWouldQueue: z.boolean().optional() },
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames frozen at `chat.subscribe@1.40`: `1.39`'s with the steer
// restart reasons on a rejected `actionAck`.
const chatSubscribeCommonServerFrameSchemasOpenHarnessV140 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreSlack,
    queue: openChatQueueStateSchemaPreUltracode,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: { sendWouldQueue: z.boolean().optional() },
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
      ...steerRestartAckFields,
    },
  });

// The common frames as `chat.subscribe@1.22` through `@1.24` ship them:
// `1.21`'s with the three sender-bearing frames - `messageAccepted`,
// `queueChanged`, `eventAppended` - reopened to the open harness id
// (`open-harness-wire.ts`), on the pre-conversation user row and queue.
const chatSubscribeCommonServerFrameSchemasOpenHarnessPreConversation =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreConversation,
    queue: openChatQueueStateSchemaPreConversation,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames as `chat.subscribe@1.25` ships them: the open-harness set
// over the user row that may carry a bot-conversation request and the queue
// frozen at its four pre-task-checkin arms.
const chatSubscribeCommonServerFrameSchemasOpenHarnessPreTaskCheckin =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreCanvas,
    queue: openChatQueueStateSchemaPreTaskCheckin,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames as `chat.subscribe@1.26` ships them: the open-harness set
// over the user row that may carry a bot-conversation request and the queue
// frozen at its five pre-task-overdue arms.
const chatSubscribeCommonServerFrameSchemasOpenHarnessPreTaskOverdue =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreCanvas,
    queue: openChatQueueStateSchemaPreTaskOverdue,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames as `chat.subscribe@1.27` ships them: the open-harness set
// over the user row that may carry a bot-conversation request and the six-arm
// queue frozen without `1.28`'s `signInParked`.
const chatSubscribeCommonServerFrameSchemasOpenHarnessPreSignInParked =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreCanvas,
    queue: openChatQueueStateSchemaPreSignInParked,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// The common frames as `chat.subscribe@1.28` through `@1.31` ship them: the
// open-harness set over the user row that may carry a bot-conversation request
// and the queue that may carry a conversation-message, a task-checkin or a
// task-overdue item and a prompt held for a sign-in. Neither the user row nor
// the queued prompt carries the canvas annotations `1.32` added.
const chatSubscribeCommonServerFrameSchemasOpenHarnessPreCanvas =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreCanvas,
    queue: openChatQueueStateSchemaPreCanvas,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {},
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
    },
  });

// Frozen common frames bound to `chat.subscribe@1.0–1.3` (pre-`inReplyTo`).
const chatSubscribeCommonServerFrameSchemasPreInReplyTo =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaPreInReplyTo,
    queue: chatQueueStateSchemaPreInReplyTo,
    event: chatEventSchemaPreInReplyTo,
    action: chatActionSchemaV15,
    approval: chatApprovalStateSchemaPreAuto,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchemaPreSettlement,
    interviewErrored: interviewErroredServerFrameSchemaPreSettlement,
    extraQueueChangedFields: {},
    extraActionAckFields: {},
  });

// Frozen common frames bound to `chat.subscribe@1.4–1.5`: `inReplyTo` shipped
// in 1.4, but the message anchor remains on the pre-Reasonix union and the
// queue remains pre-managed-command. Released peers therefore cannot receive
// either an unknown harness discriminant or a managed-command queue item.
const chatSubscribeCommonServerFrameSchemasPreManagedCommand =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaPreReasonix,
    queue: chatQueueStateSchemaPreManagedCommand,
    // Frozen on both axes (pre-Reasonix actor, pre-`chat.imported` type):
    // an A2A chat event names the acting agent's harness, `eventAppended`
    // rides this released line, and a released client's strict enum accepts
    // neither the new harness nor the new event type.
    event: chatEventSchemaPreReasonix,
    action: chatActionSchemaV15,
    approval: chatApprovalStateSchemaPreAuto,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchemaPreSettlement,
    interviewErrored: interviewErroredServerFrameSchemaPreSettlement,
    extraQueueChangedFields: {},
    extraActionAckFields: {},
  });

// Frozen for `chat.subscribe@1.2` and earlier.
const chatSubscribeSharedServerFrameSchemasV12 = [
  ...chatSubscribeCommonServerFrameSchemasPreInReplyTo,
  blockDeltaServerFrameSchema(runtimeEventSchemaV12PreInReplyTo),
];

// The shared frames `chat.subscribe@1.7`-`1.9` ship, unchanged across the
// three. `1.10` changed both halves - the fallback actions and lease token on
// the common frames, and the fallback notice kinds and error `failure` on
// `blockDelta` - so the live list is built from the live halves rather than
// extending this one. New frame kinds belong in the live list.
const chatSubscribeSharedServerFrameSchemasV18 = [
  ...chatSubscribeCommonServerFrameSchemasV18,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreFallback),
];
// `chat.subscribe@1.10`'s shared frames: the live `blockDelta` (fallback
// notice kinds and error `failure`) over the pre-`auto` common set.
const chatSubscribeSharedServerFrameSchemasV110 = [
  ...chatSubscribeCommonServerFrameSchemasV110,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreBrowser),
];
// `chat.subscribe@1.11`'s shared frames: the live `blockDelta` over the
// shell-host-but-pre-`auto` common set.
const chatSubscribeSharedServerFrameSchemasV111 = [
  ...chatSubscribeCommonServerFrameSchemasV111,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreBrowser),
];

// `chat.subscribe@1.12`'s shared frames: the same live `blockDelta`, over the
// pre-`auto`-with-draft-cause common set.
const chatSubscribeSharedServerFrameSchemasV112 = [
  ...chatSubscribeCommonServerFrameSchemasV112,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreBrowser),
];
// `chat.subscribe@1.13`'s shared frames: the pre-`1.20` `blockDelta` (no
// approval display facts) over the pre-port-forward common set. `1.13` through
// `1.19` bind the same frozen event union.
const chatSubscribeSharedServerFrameSchemasV113 = [
  ...chatSubscribeCommonServerFrameSchemasV113,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreDisplayFacts),
];
const chatSubscribeSharedServerFrameSchemasV114 = [
  ...chatSubscribeCommonServerFrameSchemasV114,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreDisplayFacts),
];
const messageDeliveryChangedServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("messageDeliveryChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    delivery: chatMessageDeliverySchema.nullable(),
  }),
);
// `chat.subscribe@1.15`'s shared frames: the `1.16` list with the pre-tier
// card.
const chatSubscribeSharedServerFrameSchemasV115 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasV115,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreDisplayFacts),
];
// `chat.subscribe@1.16`'s shared frames: the tiered card with no display
// facts, the pre-sender-host prompt item, and the `blockDelta` whose
// `approval.requested` carries no display facts either.
const chatSubscribeSharedServerFrameSchemasV116 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasV116,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreDisplayFacts),
];
// `chat.subscribe@1.17`'s shared frames: `1.16`'s with the sender-host prompt
// item, on the pre-`pausedReason` queue and still on the pre-display-facts
// `blockDelta`. `1.18`'s receipt needs no `blockDelta` freeze:
// `provider_notice.upsert` carries its own field list, not the notice
// metadata, so the receipt never reaches it.
const chatSubscribeSharedServerFrameSchemasV117 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasV117,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreDisplayFacts),
];
// `chat.subscribe@1.18`'s shared frames: `1.17`'s with the queue's
// `pausedReason`, still on the pre-display-facts `blockDelta`.
const chatSubscribeSharedServerFrameSchemasV118 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasV118,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreDisplayFacts),
];
// `chat.subscribe@1.20`/`@1.21`'s shared frames: the live list with the
// pre-MCP-App `blockDelta`, whose `tool_call.completed` carries no `mcpApp`
// stamp (`1.23`).
const chatSubscribeSharedServerFrameSchemasV121 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasV121,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreMcpApp),
];
const chatSubscribeSharedServerFrameSchemas = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemas,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreSandboxSetupProposal),
];
// The shared frames `chat.subscribe@1.22` through `@1.24` ship: the
// open-harness common set, pre-conversation, over the `blockDelta` whose seven
// harness-bearing events are reopened.
const chatSubscribeSharedServerFrameSchemasOpenHarnessPreConversation = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreConversation,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreDelivery),
];
// The shared frames `chat.subscribe@1.25` ships: the open-harness common set
// with the pre-task-checkin queue, over the same `blockDelta`.
const chatSubscribeSharedServerFrameSchemasOpenHarnessPreTaskCheckin = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreTaskCheckin,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreDelivery),
];
// The shared frames `chat.subscribe@1.26` ships: the open-harness common set
// with the pre-task-overdue queue, over the same `blockDelta`.
const chatSubscribeSharedServerFrameSchemasOpenHarnessPreTaskOverdue = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreTaskOverdue,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreDelivery),
];
// The shared frames frozen at `chat.subscribe@1.33`: the live open-harness common
// set over the same `blockDelta`.
const chatSubscribeSharedServerFrameSchemasOpenHarness = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarness,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreNotApplied),
];

// The shared frames `chat.subscribe@1.34` ships: its common set over the same
// `blockDelta`.
const chatSubscribeSharedServerFrameSchemasOpenHarnessV134 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarnessV134,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreNotApplied),
];

// The shared frames shipped at `chat.subscribe@1.35`: its open-harness common
// set over the same `blockDelta`.
const chatSubscribeSharedServerFrameSchemasOpenHarnessV135 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarnessV135,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreNotApplied),
];

// The shared frames shipped at `chat.subscribe@1.37` and `@1.38`: the current
// compaction outcome schema over the pre-notification-digest common set.
const chatSubscribeSharedServerFrameSchemasOpenHarnessV137 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarnessV135,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreSandboxSetupProposal),
];

// The shared frames shipped at `chat.subscribe@1.39`: the notification-digest
// common set, without the steer restart reasons `1.40` adds.
const chatSubscribeSharedServerFrameSchemasOpenHarnessV139 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarnessV139,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreSandboxSetupProposal),
];

// The shared frames frozen at `chat.subscribe@1.40`: its matching common set.
const chatSubscribeSharedServerFrameSchemasOpenHarnessV140 = [
  messageDeliveryChangedServerFrameSchema,
  ...chatSubscribeCommonServerFrameSchemasOpenHarnessV140,
  blockDeltaServerFrameSchema(openRuntimeEventSchemaPreSandboxSetupProposal),
];

// Frozen live-shape shared frames for `chat.subscribe@1.3` (workflow-bearing
// blockDelta, but pre-`inReplyTo` senders throughout).
const chatSubscribeSharedServerFrameSchemasPreInReplyTo = [
  ...chatSubscribeCommonServerFrameSchemasPreInReplyTo,
  blockDeltaServerFrameSchema(runtimeEventSchemaPreInReplyTo),
];

export const chatSubscribeServerFrameSchemaPreUltracode = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchema,
    chatSubscribeTurnStateChangedServerFrameSchemaV134,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    // `1.20`. The host emits it through the funnel typed by this union and
    // drops it for every line below `1.20`, all of which a full-snapshot peer
    // negotiates.
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemas,
  ]),
);
export type ChatSubscribeServerFrame = z.infer<
  typeof chatSubscribeServerFrameSchema
>;

/** Cheap structural stand-in for a deep parse: is it a plain object at all? */
function isStructuralRecord(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * `snapshot` frame schema with the two unbounded arrays — `chat.messages`
 * and `chat.events` — validated STRUCTURALLY (each element is a plain
 * object) instead of deeply. Snapshots are the one frame whose size scales
 * with chat history (10s–100s of MB under full-chat-on-subscribe), and a
 * deep zod parse over that is seconds of render-thread CPU per snapshot; the
 * arrays' elements live in the same trust domain as the `blockDelta` frames
 * that stream the same content, so validating the envelope + every bounded
 * field deeply and the histories structurally trades no trust for the time.
 * `z.custom<...>` keeps the inferred type identical to the deep schema's, so
 * a shallow-parsed snapshot IS a `ChatSubscribeServerFrame` to consumers.
 *
 * ONLY SOUND ON THE FULL-SNAPSHOT LINE (`chatSubscribeFullSnapshotSchemaVersion`). The deep
 * message/event schemas carry compatibility defaults (`imageResolutions`,
 * `serviceTier`, …) that up-convert a down-negotiated host's pre-image
 * objects; the structural check skips them, so a `1.5` assistant message
 * would reach consumers with `imageResolutions` genuinely absent while typed
 * as present. A host serving the client's own live line emits fully live
 * shapes (its in-memory objects are post-parse normalized and its frame
 * projection is the identity on the live line), so the shallow path is
 * exact there — callers MUST fall back to the deep parse for any other
 * negotiated version, EXCEPT `1.6` — see the companion schema below.
 */
export const chatSubscribeSnapshotServerFrameShallowSchema = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchema.extend({
      chat: chatSchemaLive.extend({
        messages: z.array(z.custom<Message>(isStructuralRecord)),
        events: z.array(z.custom<ChatEvent>(isStructuralRecord)).default([]),
      }),
    }),
  }),
);

export function createImageResolutionUpdatedFrame(input: {
  readonly epicId: string;
  readonly chatId: string;
  readonly event: ImageResolutionUpdatedEvent;
}): Extract<ChatSubscribeServerFrame, { readonly kind: "blockDelta" }> {
  return {
    kind: "blockDelta",
    hasBinaryPayload: false,
    epicId: input.epicId,
    chatId: input.chatId,
    event: input.event,
  };
}

const pauseQueueClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("pauseQueue"),
    ...ownerActionFrameFields,
  }),
);

// Narrow live-turn field update, parallel to `activePermissionModeUpdate`:
// move the chat's IN-FLIGHT work onto another logged-in profile of the same
// harness. Sent by the composer on a profile switch while a run is in
// progress; the host stamps a pre-spawn profile override from it at frame
// intake, so a turn still parked on worktree setup adopts the switch before
// it spawns instead of erroring on the rate-limited profile the user just
// moved off. `harnessId` scopes application: profile ids are harness-scoped,
// so the switch only applies to a turn on the same harness. Deliberately NOT
// a whole-settings frame - model/harness never late-bind into an accepted
// turn (a model change invalidates the reasoning/thinking selection and is
// only expressible as a full tuple on a new send).
const activeProfileUpdateClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("activeProfileUpdate"),
    ...ownerActionFrameFields,
    harnessId: guiHarnessIdSchema,
    profileId: z.string().nullable(),
  }),
);

// The client-frame options that precede the two interview actions. Split out
// (rather than written inline in one array) because `1.7` swaps ONLY the
// interview pair: keeping the surrounding options in their own consts lets the
// frozen `≤1.6` union and the live one be composed from the same pieces in the
// same order, instead of one being a hand-maintained copy of the other.
//
// **This list is the PRE-`auto` tier, and every line from `1.1` through `1.10`
// reaches the permission mode through it.** Client→host slots normally stay on
// the live enum (see `chatRunSettingsSchemaPreReasonix`'s asymmetry note), and
// that is still right for the harness roster here: a `1.7` peer legitimately
// has to be able to send `reasonix`, because its own build can spell it.
// `auto` is the case that argument does not cover. No released client can spell
// it, so there is no honest sender to keep permissive - and unlike an unknown
// harness id, a mode accepted on one of these lines mints durable state the
// SAME line cannot then be served (`chatSubscribeSupportsPermissionMode`
// refuses an `auto` chat below `1.13`). So the mode axis is pinned here and
// only `1.13` re-widens it, in `chatSubscribeClientFrameSchemaOptionsPreCanvas` below.
// `1.11` does NOT: main's shell-host tier widened the server direction only.
const chatSubscribeClientFrameSchemaOptionsBeforeInterview = [
  lazySchema(() =>
    z.object({
      kind: z.literal("send"),
      ...ownerActionFrameFields,
      messageId: z.string(),
      content: jsonContentSchema,
      sender: userMessageSenderSchema,
      settings: chatRunSettingsSchemaPreAuto,
      // Billing/account context the turn runs under (Personal vs a specific
      // Team). Global app-wide selection (not per-chat), stamped onto the frame
      // at send time.
      accountContext: accountContextSchema,
      deliveryPolicy: chatQueueDeliveryPolicySchema.default("auto"),
      // A worktree staged in the composer (mid-chat "Create new worktree",
      // and — from the lifecycle minors — a draft rebind committed at
      // send) rides with the send so the host materializes it at
      // turn-start. Same `WorktreeIntent` shape as `worktree.create`.
      // `null` / absent ⇒ binding-as-stored (today).
      worktreeIntent: worktreeIntentSchemaV10.nullable().default(null),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("deleteMessageSuffix"),
      ...ownerActionFrameFields,
      fromMessageId: z.string(),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("editUserMessage"),
      ...ownerActionFrameFields,
      targetMessageId: z.string(),
      messageId: z.string(),
      content: jsonContentSchema,
      sender: userMessageSenderSchema,
      settings: chatRunSettingsSchemaPreAuto,
      // Billing/account context the turn runs under. Global app-wide selection
      // (not per-chat), stamped onto the frame at send time.
      accountContext: accountContextSchema,
      // Editing and resending a stopped message is another turn-start path. A
      // worktree staged in the composer (create or draft rebind) must ride on
      // this frame just as it does on a normal send.
      worktreeIntent: worktreeIntentSchemaV10.nullable().default(null),
      // When true, revert all file changes made by the edited message's turn
      // and every turn after it (cumulative, to the state before this message)
      // before trimming history and starting the new turn. Set by the
      // "Submit from a previous message?" modal's Revert action.
      revertFileChanges: z.boolean(),
      // When reverting (above), also revert the artifact changes in scope. The
      // revert dialog's checked-by-default "Also revert N artifacts" checkbox
      // sets this; unchecking leaves artifacts untouched. Defaulted true so
      // pre-existing clients keep reverting artifacts alongside files.
      revertArtifacts: z.boolean().default(true),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("stop"),
      ...ownerActionFrameFields,
      turnId: z.string().nullable(),
    }),
  ),
  // Stop a single background item (subagent/command/monitor) by its SDK task id,
  // WITHOUT aborting the foreground turn (unlike `stop`). The host calls
  // `query.stopTask(taskId)`; the SDK emits a `stopped` notification that
  // finalizes the card. Renderer gates sending on snapshot `backgroundItems`.
  lazySchema(() =>
    z.object({
      kind: z.literal("stopBackgroundItem"),
      ...ownerActionFrameFields,
      taskId: z.string(),
    }),
  ),
  // Stop every in-flight background item in this chat (the section's "Stop all").
  lazySchema(() =>
    z.object({
      kind: z.literal("stopAllBackgroundItems"),
      ...ownerActionFrameFields,
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("resumeQueue"),
      ...ownerActionFrameFields,
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("queueEdit"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
      content: jsonContentSchema,
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("queueCancel"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("queueReorder"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
      beforeQueueItemId: z.string().nullable(),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("queueSteerNow"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
      // Settings to apply when steering forces an interrupt_restart (the live
      // toolbar differs from the running turn on a turn-start-baked setting:
      // model / reasoningEffort / serviceTier / agentMode). null = no override:
      // a silent safe_point inject that keeps the running turn's settings.
      newSettings: chatRunSettingsSchemaPreAuto.nullable().default(null),
    }),
  ),
  lazySchema(() =>
    z.object({
      // Abort a steer that is still `steer_requested` (the harness has not begun
      // folding it into the running turn): the item reverts to a plain pending
      // queue item. Rejected once the steer advances to `steering`/`injected`.
      kind: z.literal("queueAbortSteer"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("queueSettingsUpdate"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
      settings: chatRunSettingsSchemaPreAuto,
      // Billing/account context the turn runs under. Global app-wide selection
      // (not per-chat), stamped onto the frame at send time.
      accountContext: accountContextSchema,
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("queueSettingsRestamp"),
      ...ownerActionFrameFields,
      settings: chatRunSettingsSchemaPreAuto,
      // Billing/account context the turn runs under. Global app-wide selection
      // (not per-chat), stamped onto the frame at send time.
      accountContext: accountContextSchema,
      excludeQueueItemId: z.string().nullable(),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("activePermissionModeUpdate"),
      ...ownerActionFrameFields,
      permissionMode: permissionModeSchemaPreAuto,
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("approvalDecision"),
      ...ownerActionFrameFields,
      approvalId: z.string(),
      decision: runtimeApprovalDecisionSchema,
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("fileEditApprovalDecision"),
      ...ownerActionFrameFields,
      approvalId: z.string(),
      decision: runtimeApprovalDecisionSchema,
    }),
  ),
] as const;

// ─── Interview action frames ───────────────────────────────────────────────
//
// Frozen pre-`1.7` pair, bound to every line through `@1.6`.
const interviewAnswerClientFrameSchemaPreSettlement = lazySchema(() =>
  z.object({
    kind: z.literal("interviewAnswer"),
    ...ownerActionFrameFields,
    blockId: z.string(),
    answers: z.array(runtimeInterviewAnswerSchemaPreSettlement),
  }),
);

const interviewErrorClientFrameSchemaPreSettlement = lazySchema(() =>
  z.object({
    kind: z.literal("interviewError"),
    ...ownerActionFrameFields,
    blockId: z.string(),
    reason: z.string(),
  }),
);

/**
 * Explicit Skip intent (`chat.subscribe@1.7`), carried on the EXISTING
 * `interviewError` wire kind rather than a new action literal.
 *
 * `actionAck` echoes the action-kind enum back, so a new literal would be a
 * host→client surface change on a line that already has peers. The GUI is free
 * to call this affordance `interviewSkip`; on the wire it stays
 * `interviewError` with this intent attached, which is also what makes the
 * ≤`1.6` downgrade a pure field strip rather than an action rewrite.
 *
 * Its presence - not a match against the reason string - is what distinguishes
 * a deliberate Skip from an unanswerable-dismiss or a genuine error. Those two
 * omit the intent entirely.
 *
 * `draftAnswers` are saved-but-unsent values. The host persists them as
 * history and never forwards them to the harness/provider result, so a Skip
 * remains a Skip from the agent's point of view.
 */
const interviewSkipIntentSchema = lazySchema(() =>
  z.object({
    outcome: z.literal("skipped"),
    draftAnswers: z.array(runtimeInterviewAnswerSchema),
  }),
);
export type InterviewSkipIntent = z.infer<typeof interviewSkipIntentSchema>;

// Live pair (`chat.subscribe@1.7`).
const interviewAnswerClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("interviewAnswer"),
    ...ownerActionFrameFields,
    blockId: z.string(),
    answers: z.array(runtimeInterviewAnswerSchema),
  }),
);

const interviewErrorClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("interviewError"),
    ...ownerActionFrameFields,
    blockId: z.string(),
    reason: z.string(),
    // Null (the default) ⇒ the pre-`1.7` meaning, unchanged: an error or an
    // unanswerable dismiss, with no drafts to save.
    settlement: interviewSkipIntentSchema.nullable().default(null),
  }),
);

/**
 * Requeue the SAME durable detached delivery. `blockId` selects the visible
 * card; settlement and delivery ids are the immutable join guard, while the
 * generation proves the visible failure is still the current attempt.
 */
const interviewDeliveryRetryClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("interviewDeliveryRetry"),
    ...ownerActionFrameFields,
    blockId: z.string(),
    settlementId: z.string(),
    deliveryId: z.string(),
    generation: z.number().int().nonnegative(),
  }),
);

// The client-frame options that follow the interview pair, split out for the
// same reason as the leading ones above.
const chatSubscribeClientFrameSchemaOptionsAfterInterview = [
  lazySchema(() =>
    z.object({
      kind: z.literal("restoreCheckpoint"),
      ...ownerActionFrameFields,
      checkpointId: z.string(),
      // When false, the turn's artifact changes are excluded from the restore
      // (the "Also revert N artifacts" opt-out, checked by default). Defaulted
      // true so pre-existing clients keep restoring artifacts with the turn.
      revertArtifacts: z.boolean().default(true),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("revertFileChanges"),
      ...ownerActionFrameFields,
      // null = revert from the start of the chat (whole-chat scope). Otherwise
      // revert the turn triggered by this message and every turn after it.
      fromMessageId: z.string().nullable(),
      // null = every file in scope. Otherwise restrict the revert to these
      // paths (used by the panel's per-file Undo).
      filePaths: z.array(z.string()).nullable(),
      // When false, artifact changes are excluded from the revert (the bulk
      // "Also revert N artifacts" opt-out). A per-row artifact Undo passes the
      // artifact path in `filePaths` with this true. Defaulted true.
      revertArtifacts: z.boolean().default(true),
    }),
  ),
  lazySchema(() =>
    z.object({
      kind: z.literal("ping"),
      ...textFrameFields,
    }),
  ),
] as const;

const chatSubscribeClientFrameSchemaBeforeV13Options = [
  ...chatSubscribeClientFrameSchemaOptionsBeforeInterview,
  interviewAnswerClientFrameSchemaPreSettlement,
  interviewErrorClientFrameSchemaPreSettlement,
  ...chatSubscribeClientFrameSchemaOptionsAfterInterview,
] as const;

export const chatSubscribeClientFrameSchemaBeforeV13 = lazySchema(() =>
  z.discriminatedUnion("kind", chatSubscribeClientFrameSchemaBeforeV13Options),
);

const chatSubscribeClientFrameSchemaBeforeV14Options = [
  ...chatSubscribeClientFrameSchemaBeforeV13Options,
  pauseQueueClientFrameSchema,
] as const;

// Frozen client frame of the RELEASED `1.3` line (pauseQueue, but no
// `activeProfileUpdate`). Kept as its own union so the shipped 1.3 shape
// stays verbatim while the live schema below grows the minor-4 delta.
export const chatSubscribeClientFrameSchemaBeforeV14 = lazySchema(() =>
  z.discriminatedUnion("kind", chatSubscribeClientFrameSchemaBeforeV14Options),
);

const [
  ,
  deleteMessageSuffixClientFrameSchema,
  ,
  ...chatSubscribeClientFrameSchemaRestOptions
] = chatSubscribeClientFrameSchemaBeforeV14Options;

// The same drop-the-first-three destructure applied to the pre-interview
// segment alone, so the live `1.7` union can re-splice its own interview pair
// into the middle instead of inheriting the frozen one.
const [, , , ...chatSubscribeClientFrameSchemaMiddleOptions] =
  chatSubscribeClientFrameSchemaOptionsBeforeInterview;

// The middle segment again, this time by name. Four of these carry the
// permission mode - three through the settings tuple and one directly - and
// `1.13` re-widens exactly those four to the live enum
// (`chatSubscribeClientFrameSchemaMiddleOptionsLive` below). Destructured from
// the pre-auto list rather than re-declared, so the two lists can never come to
// describe different frames.
//
// A mis-counted position here is silent in the SHAPE - the live list re-lists
// the same handles in the same order, so the union's `kind` list does not move;
// what moves is which frame got the widening. What catches it is
// `chat-subscribe-auto-mode-lines.test.ts` asserting `1.13` accepts `auto` on
// each of the six mode-bearing kinds BY KIND, which goes red on whichever frame
// lost its rebind.
const [
  stopClientFrameSchema,
  stopBackgroundItemClientFrameSchema,
  stopAllBackgroundItemsClientFrameSchema,
  resumeQueueClientFrameSchema,
  queueEditClientFrameSchema,
  queueCancelClientFrameSchema,
  queueReorderClientFrameSchema,
  queueSteerNowClientFrameSchemaPreAuto,
  queueAbortSteerClientFrameSchema,
  queueSettingsUpdateClientFrameSchemaPreAuto,
  queueSettingsRestampClientFrameSchemaPreAuto,
  activePermissionModeUpdateClientFrameSchemaPreAuto,
  approvalDecisionClientFrameSchema,
  fileEditApprovalDecisionClientFrameSchema,
] = chatSubscribeClientFrameSchemaMiddleOptions;

// `1.11`'s middle segment: the same fourteen frames in the same order, with the
// four mode-bearing ones re-bound to the live enum.
const chatSubscribeClientFrameSchemaMiddleOptionsLive = [
  stopClientFrameSchema,
  stopBackgroundItemClientFrameSchema,
  stopAllBackgroundItemsClientFrameSchema,
  resumeQueueClientFrameSchema,
  queueEditClientFrameSchema,
  queueCancelClientFrameSchema,
  queueReorderClientFrameSchema,
  lazySchema(() =>
    queueSteerNowClientFrameSchemaPreAuto.extend({
      newSettings: chatRunSettingsSchemaPreUltracode.nullable().default(null),
    }),
  ),
  queueAbortSteerClientFrameSchema,
  lazySchema(() =>
    queueSettingsUpdateClientFrameSchemaPreAuto.extend({
      settings: chatRunSettingsSchemaPreUltracode,
    }),
  ),
  lazySchema(() =>
    queueSettingsRestampClientFrameSchemaPreAuto.extend({
      settings: chatRunSettingsSchemaPreUltracode,
    }),
  ),
  lazySchema(() =>
    activePermissionModeUpdateClientFrameSchemaPreAuto.extend({
      permissionMode: permissionModeSchema,
    }),
  ),
  approvalDecisionClientFrameSchema,
  fileEditApprovalDecisionClientFrameSchema,
] as const;

// `1.6`: the session-scoped background stop - the escalation the renderer
// offers when a command item carries `individualStopUnavailable`. Kills the
// chat's provider session process, ending every background item in it. Live
// line only: a released ≤1.5 host has no handler for it, and the renderer's
// capability gate (the item field) means it never sends one there either.
const stopBackgroundSessionClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("stopBackgroundSession"),
    ...ownerActionFrameFields,
  }),
);

// `1.10`: the fallback grace card's "Choose differently…" menu opening.
//
// Freezes the remaining grace window so the countdown cannot expire under an
// open menu, and acks a lease token (`actionAck.token`). `traversalId` names
// what is being held; a hold for a traversal that has already advanced is
// rejected rather than freezing the wrong thing.
const fallbackHoldForChoiceClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("fallback.holdForChoice"),
    ...ownerActionFrameFields,
    traversalId: z.string(),
  }),
);

// The menu closing. Resumes the frozen remainder - as do subscriber detach,
// chat close and host restart, none of which send anything, which is why the
// host can never treat this frame as the only way a hold ends.
//
// `token` proves the release belongs to the hold that was taken: a second
// window that never held the lease must not be able to resume someone else's
// frozen window.
const fallbackReleaseChoiceClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("fallback.releaseChoice"),
    ...ownerActionFrameFields,
    traversalId: z.string(),
    token: z.string(),
  }),
);

// Frozen client frame of the `1.6` line as `host-v1.2.0-rc.1` shipped it.
// Exported for the same reason `chatSubscribeClientFrameSchemaV14ToV15` is:
// the host's stream resolver must parse a `1.6` connection against the
// contract it actually negotiated, so a stale or crafted peer cannot dispatch
// `1.7`-only action fields (Skip intent, saved drafts, selection evidence) on
// a line that has no handling for them.
const chatSubscribeClientFrameSchemaV16Options = [
  lazySchema(() =>
    chatSubscribeClientFrameSchemaOptionsBeforeInterview[0].extend({
      worktreeIntent: worktreeIntentSchema.nullable().default(null),
    }),
  ),
  deleteMessageSuffixClientFrameSchema,
  lazySchema(() =>
    chatSubscribeClientFrameSchemaOptionsBeforeInterview[2].extend({
      worktreeIntent: worktreeIntentSchema.nullable().default(null),
    }),
  ),
  ...chatSubscribeClientFrameSchemaRestOptions,
  activeProfileUpdateClientFrameSchema,
  stopBackgroundSessionClientFrameSchema,
] as const;

export const chatSubscribeClientFrameSchemaV16 = lazySchema(() =>
  z.discriminatedUnion("kind", chatSubscribeClientFrameSchemaV16Options),
);

// Frozen client frame of the `chat.subscribe@1.7`-`@1.9` lines - the `1.6`
// composition with the interview pair swapped for the enhanced one, and
// nothing else. Variant order is preserved so the two unions differ only where
// `1.10` genuinely differs.
//
// The `1.6` block above warned that "the next action added to the live client
// frame must pin `1.6` to its own frozen option list FIRST" - `1.6` already
// has one (`chatSubscribeClientFrameSchemaV16Options`), and this is the same
// pin one line up, for the same reason: the compat checker's oracle only
// guards host->client additions, so a new action appended to the LIVE list
// would otherwise silently join `1.7`-`1.9` and let a stale or crafted peer of
// those lines dispatch it.
const chatSubscribeClientFrameSchemaV17ToV19Options = [
  lazySchema(() =>
    chatSubscribeClientFrameSchemaOptionsBeforeInterview[0].extend({
      worktreeIntent: worktreeIntentSchema.nullable().default(null),
      // Browser annotations entered on the `1.7` line. Every released 1.0–1.6
      // union above stays frozen without this field.
      browserAnnotations: z
        .array(browserAnnotationRecordSchemaPreCanvas)
        .default([]),
    }),
  ),
  deleteMessageSuffixClientFrameSchema,
  lazySchema(() =>
    chatSubscribeClientFrameSchemaOptionsBeforeInterview[2].extend({
      worktreeIntent: worktreeIntentSchema.nullable().default(null),
    }),
  ),
  ...chatSubscribeClientFrameSchemaMiddleOptions,
  interviewAnswerClientFrameSchema,
  interviewErrorClientFrameSchema,
  interviewDeliveryRetryClientFrameSchema,
  ...chatSubscribeClientFrameSchemaOptionsAfterInterview,
  pauseQueueClientFrameSchema,
  activeProfileUpdateClientFrameSchema,
  stopBackgroundSessionClientFrameSchema,
] as const;

export const chatSubscribeClientFrameSchemaV17ToV19 = lazySchema(() =>
  z.discriminatedUnion("kind", chatSubscribeClientFrameSchemaV17ToV19Options),
);

// The `chat.subscribe@1.10` client frame - the `1.7`-`1.9` composition plus the
// two fallback grace-hold actions.
//
// Frozen pre-`auto`, and the first time this composition has needed its own
// name: `1.10` and `1.11` were one union until the mode axis split them. The
// grace-hold pair is all `1.10` adds, so nothing else here differs from the
// line below it.
const chatSubscribeClientFrameSchemaOptionsPreAuto = [
  ...chatSubscribeClientFrameSchemaV17ToV19Options,
  fallbackHoldForChoiceClientFrameSchema,
  fallbackReleaseChoiceClientFrameSchema,
] as const;

/**
 * The host id of the machine the sending app runs on - the app's LOCAL host,
 * never the tab's `hostId` - carried on the two turn-starting client frames
 * (`send`, `editUserMessage`) and stamped at send time exactly as
 * `accountContext` is. `null` from web and mobile, from a desktop app whose
 * local host has not published yet, and from every client below `1.13`, whose
 * frozen frames have no such key and whose frames are normalized up through
 * the live schema, which fills the default.
 *
 * What it decides: where a routed browser realm born on that turn is placed
 * (the machine the message was sent from, when it is one of the user's hosts
 * and can place a tab natively), and nothing else. It is a client claim; the
 * host checks membership against its own host inventory before dialing.
 *
 * Bound to the live lines (`1.17` through `1.20`; no line after `1.17`
 * changes a client frame) only. Every line from `1.13` through `1.16`
 * keeps the pre-key `send` / `editUserMessage` objects below, and every line
 * below `1.13` its own `send` object above. A new minor although `1.16` is
 * unreleased, for the reason `1.16` itself gives: the minor is what tells a
 * peer whether the key can be present, and the checkpoint gate
 * (`chat-schema-checkpoints.test.ts`) freezes every line but the newest.
 */
const sentFromHostIdFrameField = {
  sentFromHostId: z.string().nullable().default(null),
} as const;

// `send` and `editUserMessage` as every line from `chat.subscribe@1.11`
// through `@1.16` ships them: the `1.10` objects re-bound to the live
// permission-mode enum, without the sender host `1.17` adds. The live line's
// objects extend these two, so a later key cannot reach `1.11`–`1.16` except
// by being added here on purpose.
const sendClientFrameSchemaPreSentFromHost = lazySchema(() =>
  chatSubscribeClientFrameSchemaV17ToV19Options[0].extend({
    settings: chatRunSettingsSchemaPreUltracode,
  }),
);
const editUserMessageClientFrameSchemaPreSentFromHost = lazySchema(() =>
  chatSubscribeClientFrameSchemaV17ToV19Options[2].extend({
    settings: chatRunSettingsSchemaPreUltracode,
  }),
);

// The client frames after the three message frames, shared by every line
// from `chat.subscribe@1.11` up: the `1.10` composition with the six
// mode-bearing frames re-bound to the live permission-mode enum. Same frames
// in the same order; `1.11` is the first line whose client may say `auto`.
const chatSubscribeClientFrameSchemaTailOptionsLive = [
  ...chatSubscribeClientFrameSchemaMiddleOptionsLive,
  interviewAnswerClientFrameSchema,
  interviewErrorClientFrameSchema,
  interviewDeliveryRetryClientFrameSchema,
  ...chatSubscribeClientFrameSchemaOptionsAfterInterview,
  pauseQueueClientFrameSchema,
  activeProfileUpdateClientFrameSchema,
  stopBackgroundSessionClientFrameSchema,
  fallbackHoldForChoiceClientFrameSchema,
  fallbackReleaseChoiceClientFrameSchema,
] as const;

// Client frames of `chat.subscribe@1.11` through `@1.14`: no message-delivery
// acknowledgement (`1.15`), no sender host (`1.17`).
const chatSubscribeClientFrameSchemaOptionsPreMessageDelivery = [
  sendClientFrameSchemaPreSentFromHost,
  deleteMessageSuffixClientFrameSchema,
  editUserMessageClientFrameSchemaPreSentFromHost,
  ...chatSubscribeClientFrameSchemaTailOptionsLive,
] as const;

// The one lifecycle action a client has. An opening is sent or withdrawn by
// the host alone; a client only acknowledges that it restored a withdrawn
// prompt, naming the revision it restored from. Acknowledging a prompt that
// is already claimed is a no-op, never an error: another device got there
// first.
const messageDeliveryRestoredClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("messageDeliveryRestored"),
    ...ownerActionFrameFields,
    messageId: z.string(),
    expectedRevision: z.number().int().positive(),
  }),
);

// Client frames of `chat.subscribe@1.15` and `@1.16`: `1.14`'s plus the
// message-delivery acknowledgement, still without the sender host.
const chatSubscribeClientFrameSchemaOptionsPreSentFromHost = [
  ...chatSubscribeClientFrameSchemaOptionsPreMessageDelivery,
  messageDeliveryRestoredClientFrameSchema,
] as const;

// Live client frames (`chat.subscribe@1.17`): `1.16`'s with `send` and
// `editUserMessage` naming the machine they were sent from. Same frames in
// the same order.
const chatSubscribeClientFrameSchemaOptionsPreCanvas = [
  lazySchema(() =>
    sendClientFrameSchemaPreSentFromHost.extend(sentFromHostIdFrameField),
  ),
  deleteMessageSuffixClientFrameSchema,
  lazySchema(() =>
    editUserMessageClientFrameSchemaPreSentFromHost.extend(
      sentFromHostIdFrameField,
    ),
  ),
  ...chatSubscribeClientFrameSchemaTailOptionsLive,
  messageDeliveryRestoredClientFrameSchema,
] as const;

const [sendClientFrameSchemaPreCanvas, ...clientFrameOptionsAfterSend] =
  chatSubscribeClientFrameSchemaOptionsPreCanvas;
// Client frames of `chat.subscribe@1.32` through `@1.39`: `send` carries
// browser annotations; `queueSteerNow` has no restart confirmation (`1.40`).
const chatSubscribeClientFrameSchemaOptionsPreSteerRestartConfirm = [
  lazySchema(() =>
    sendClientFrameSchemaPreCanvas.extend({
      browserAnnotations: z.array(browserAnnotationRecordSchema).default([]),
    }),
  ),
  ...clientFrameOptionsAfterSend,
] as const;

// Positional, like the destructure of the middle options above: `send`, then
// the two message frames and the seven frames ahead of `queueSteerNow` in
// `chatSubscribeClientFrameSchemaMiddleOptionsLive`. A miscount re-binds the
// wrong frame; `chat-subscribe-steer-restart-v140.test.ts` asserts the new key
// on `queueSteerNow` by kind.
const [
  sendClientFrameSchemaPreSteerRestartConfirm,
  deleteMessageSuffixClientFrameSchemaLive,
  editUserMessageClientFrameSchemaLive,
  stopClientFrameSchemaLive,
  stopBackgroundItemClientFrameSchemaLive,
  stopAllBackgroundItemsClientFrameSchemaLive,
  resumeQueueClientFrameSchemaLive,
  queueEditClientFrameSchemaLive,
  queueCancelClientFrameSchemaLive,
  queueReorderClientFrameSchemaLive,
  queueSteerNowClientFrameSchemaPreSteerRestartConfirm,
  ...clientFrameOptionsAfterQueueSteerNow
] = chatSubscribeClientFrameSchemaOptionsPreSteerRestartConfirm;

// Current client frames: `queueSteerNow` says whether the
// person confirmed ending the running turn. A host on this line refuses a
// steer that would restart the turn unless it is confirmed, and names why
// (`steerRestartReasons` on the rejected ack); the client confirms and sends
// again. Defaulted, so an unconfirmed steer may omit it.
const chatSubscribeClientFrameSchemaOptions = [
  sendClientFrameSchemaPreSteerRestartConfirm,
  deleteMessageSuffixClientFrameSchemaLive,
  editUserMessageClientFrameSchemaLive,
  stopClientFrameSchemaLive,
  stopBackgroundItemClientFrameSchemaLive,
  stopAllBackgroundItemsClientFrameSchemaLive,
  resumeQueueClientFrameSchemaLive,
  queueEditClientFrameSchemaLive,
  queueCancelClientFrameSchemaLive,
  queueReorderClientFrameSchemaLive,
  lazySchema(() =>
    queueSteerNowClientFrameSchemaPreSteerRestartConfirm.extend({
      restartConfirmed: z.boolean().default(false),
    }),
  ),
  ...clientFrameOptionsAfterQueueSteerNow,
] as const;

export const chatSubscribeClientFrameSchemaPreUltracode = lazySchema(() =>
  z.discriminatedUnion("kind", chatSubscribeClientFrameSchemaOptions),
);
export type ChatSubscribeClientFrame = z.infer<
  typeof chatSubscribeClientFrameSchema
>;

// `1.4` and `1.5` are released lines. Keep their client frames on the
// pre-collision intent shape while the live `1.6` line uses the current one.
// Exported so the host's stream resolver can parse a 1.4/1.5 connection
// against the contract it actually negotiated - the live schema would let a
// stale or crafted peer dispatch actions those lines do not contain (e.g.
// `stopBackgroundSession`).
export const chatSubscribeClientFrameSchemaV14ToV15 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaBeforeV14Options,
    activeProfileUpdateClientFrameSchema,
  ]),
);

// ─── Frozen `chat.subscribe@1.0` shape (host-v1.0.0, as shipped) ──────────
//
// Sourced verbatim from `release-v1.0.0` and kept registered (never edited)
// so `chatSubscribeV10` below stays an honest record of what that host
// actually speaks - `canBridgeStream()` needs the `{1,0}` line to be present
// in the registry to bridge a `1.1` app down to it. Do not add fields or
// variants here; extend the live schemas above instead.

const chatActionSchemaV10 = lazySchema(() =>
  z.enum([
    "send",
    "deleteMessageSuffix",
    "editUserMessage",
    "stop",
    "resumeQueue",
    "queueEdit",
    "queueCancel",
    "queueReorder",
    "queueSteerNow",
    "queueAbortSteer",
    "queueSettingsUpdate",
    "queueSettingsRestamp",
    "activePermissionModeUpdate",
    "approvalDecision",
    "fileEditApprovalDecision",
    "interviewAnswer",
    "interviewError",
    "restoreCheckpoint",
    "revertFileChanges",
  ]),
);

const chatSubscribeOpenRequestSchemaV10 = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
  }),
);

// Pinned field-for-field, not derived via `.omit()` from `chatSnapshotSchemaPreUltracode`
// - a later required field added to the live schema must not silently leak
// into this frozen contract.
const chatSnapshotSchemaV10 = lazySchema(() =>
  z.object({
    chat: chatSchemaPreInReplyTo,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreInReplyTo,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchemaPreHtml),
  }),
);

const chatSubscribeServerFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...chatReferenceFields,
      snapshot: chatSnapshotSchemaV10,
    }),
    z.object({
      kind: z.literal("actionAck"),
      ...textFrameFields,
      ...chatReferenceFields,
      clientActionId: z.string(),
      action: chatActionSchemaV10,
      status: chatActionAckStatusSchema,
      reason: z.string().nullable(),
      code: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("messageAccepted"),
      ...textFrameFields,
      ...chatReferenceFields,
      message: userMessageSchemaPreInReplyTo,
    }),
    z.object({
      kind: z.literal("queueChanged"),
      ...textFrameFields,
      ...chatReferenceFields,
      queue: chatQueueStateSchemaPreInReplyTo,
    }),
    z.object({
      kind: z.literal("turnStateChanged"),
      ...textFrameFields,
      ...chatReferenceFields,
      runStatus: chatRunStatusSchema,
      activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    }),
    z.object({
      kind: z.literal("blockDelta"),
      ...textFrameFields,
      ...chatReferenceFields,
      event: runtimeEventSchemaPreInReplyTo,
    }),
    z.object({
      kind: z.literal("approvalRequested"),
      ...textFrameFields,
      ...chatReferenceFields,
      approval: chatApprovalStateSchemaPreAuto,
    }),
    z.object({
      kind: z.literal("approvalResolved"),
      ...textFrameFields,
      ...chatReferenceFields,
      approvalId: z.string(),
      decision: runtimeApprovalDecisionSchema,
      resolvedAt: z.number(),
    }),
    z.object({
      kind: z.literal("fileEditApprovalRequested"),
      ...textFrameFields,
      ...chatReferenceFields,
      approval: chatFileEditApprovalStateSchemaPreCautious,
    }),
    z.object({
      kind: z.literal("fileEditApprovalResolved"),
      ...textFrameFields,
      ...chatReferenceFields,
      approvalId: z.string(),
      decision: runtimeApprovalDecisionSchema,
      resolvedAt: z.number(),
    }),
    z.object({
      kind: z.literal("interviewRequested"),
      ...textFrameFields,
      ...chatReferenceFields,
      blockId: z.string(),
      requestedAt: z.number(),
    }),
    z.object({
      kind: z.literal("interviewAnswered"),
      ...textFrameFields,
      ...chatReferenceFields,
      blockId: z.string(),
      answers: z.array(runtimeInterviewAnswerSchemaPreSettlement),
      resolvedAt: z.number(),
    }),
    z.object({
      kind: z.literal("interviewErrored"),
      ...textFrameFields,
      ...chatReferenceFields,
      blockId: z.string(),
      reason: z.string(),
      resolvedAt: z.number(),
    }),
    z.object({
      kind: z.literal("eventAppended"),
      ...textFrameFields,
      ...chatReferenceFields,
      event: chatEventSchemaPreInReplyTo,
    }),
    z.object({
      kind: z.literal("restoreStarted"),
      ...textFrameFields,
      ...chatReferenceFields,
      ...restoreStartedManifestSchema.shape,
    }),
    z.object({
      kind: z.literal("restoreProgress"),
      ...textFrameFields,
      ...chatReferenceFields,
      checkpointId: z.string(),
      processedCount: z.number(),
      totalCount: z.number(),
    }),
    z.object({
      kind: z.literal("restoreCompleted"),
      ...textFrameFields,
      ...chatReferenceFields,
      checkpointId: z.string(),
      finishedAt: z.number(),
      results: z.array(restoreResultEntrySchema),
    }),
    z.object({
      kind: z.literal("errorNotice"),
      ...textFrameFields,
      ...chatReferenceFields,
      notice: chatErrorNoticeSchema,
    }),
    z.object({
      kind: z.literal("worktreeStateChanged"),
      ...textFrameFields,
      ...chatReferenceFields,
      worktreeBinding: worktreeBindingSchema.nullable(),
      missingWorktreePaths: z.array(z.string()),
    }),
    z.object({
      kind: z.literal("pong"),
      ...textFrameFields,
    }),
  ]),
);

const chatSubscribeClientFrameSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("send"),
      ...ownerActionFrameFields,
      messageId: z.string(),
      content: jsonContentSchema,
      sender: userMessageSenderSchema,
      settings: chatRunSettingsSchemaPreReasonix,
      accountContext: accountContextSchema,
      deliveryPolicy: chatQueueDeliveryPolicySchema.default("auto"),
      worktreeIntent: worktreeIntentSchemaV10.nullable().default(null),
    }),
    z.object({
      kind: z.literal("deleteMessageSuffix"),
      ...ownerActionFrameFields,
      fromMessageId: z.string(),
    }),
    z.object({
      kind: z.literal("editUserMessage"),
      ...ownerActionFrameFields,
      targetMessageId: z.string(),
      messageId: z.string(),
      content: jsonContentSchema,
      sender: userMessageSenderSchema,
      settings: chatRunSettingsSchemaPreReasonix,
      accountContext: accountContextSchema,
      revertFileChanges: z.boolean(),
      revertArtifacts: z.boolean().default(true),
    }),
    z.object({
      kind: z.literal("stop"),
      ...ownerActionFrameFields,
      turnId: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("resumeQueue"),
      ...ownerActionFrameFields,
    }),
    z.object({
      kind: z.literal("queueEdit"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
      content: jsonContentSchema,
    }),
    z.object({
      kind: z.literal("queueCancel"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
    }),
    z.object({
      kind: z.literal("queueReorder"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
      beforeQueueItemId: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("queueSteerNow"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
      newSettings: chatRunSettingsSchemaPreReasonix.nullable().default(null),
    }),
    z.object({
      kind: z.literal("queueAbortSteer"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
    }),
    z.object({
      kind: z.literal("queueSettingsUpdate"),
      ...ownerActionFrameFields,
      queueItemId: z.string(),
      settings: chatRunSettingsSchemaPreReasonix,
      accountContext: accountContextSchema,
    }),
    z.object({
      kind: z.literal("queueSettingsRestamp"),
      ...ownerActionFrameFields,
      settings: chatRunSettingsSchemaPreReasonix,
      accountContext: accountContextSchema,
      excludeQueueItemId: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("activePermissionModeUpdate"),
      ...ownerActionFrameFields,
      // The one mode slot on this hand-frozen union that does NOT arrive through
      // `chatRunSettingsSchemaPreReasonix`, and so the one that has to name the
      // frozen enum itself. It read `permissionModeSchema` until `auto` widened
      // that enum, at which point `1.0` - the most frozen line in the file -
      // became the only one able to spell a mode invented three lines above it.
      permissionMode: permissionModeSchemaPreAuto,
    }),
    z.object({
      kind: z.literal("approvalDecision"),
      ...ownerActionFrameFields,
      approvalId: z.string(),
      decision: runtimeApprovalDecisionSchema,
    }),
    z.object({
      kind: z.literal("fileEditApprovalDecision"),
      ...ownerActionFrameFields,
      approvalId: z.string(),
      decision: runtimeApprovalDecisionSchema,
    }),
    z.object({
      kind: z.literal("interviewAnswer"),
      ...ownerActionFrameFields,
      blockId: z.string(),
      answers: z.array(runtimeInterviewAnswerSchemaPreSettlement),
    }),
    z.object({
      kind: z.literal("interviewError"),
      ...ownerActionFrameFields,
      blockId: z.string(),
      reason: z.string(),
    }),
    z.object({
      kind: z.literal("restoreCheckpoint"),
      ...ownerActionFrameFields,
      checkpointId: z.string(),
      revertArtifacts: z.boolean().default(true),
    }),
    z.object({
      kind: z.literal("revertFileChanges"),
      ...ownerActionFrameFields,
      fromMessageId: z.string().nullable(),
      filePaths: z.array(z.string()).nullable(),
      revertArtifacts: z.boolean().default(true),
    }),
    z.object({
      kind: z.literal("ping"),
      ...textFrameFields,
    }),
  ]),
);

export const chatSubscribeV10 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 0 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV10,
  serverFrameSchema: chatSubscribeServerFrameSchemaV10,
  clientFrameSchema: chatSubscribeClientFrameSchemaV10,
});

// ─── Frozen `chat.subscribe@1.1` shape (background-items controls) ──────────
//
// Kept registered so `chat.subscribe@1.2` clients can still bridge to a host
// that only advertises `1.1`. Do not add the 1.2-only wakeup enum or metadata
// fields here; old 1.1 peers must never receive those values on this line.

const backgroundItemKindSchemaV11 = lazySchema(() =>
  z.enum(["subagent", "command", "monitor"]),
);

const backgroundItemSchemaV11 = lazySchema(() =>
  z.object({
    taskId: z.string(),
    kind: backgroundItemKindSchemaV11,
    title: z.string(),
    blockId: z.string(),
  }),
);

const chatSnapshotSchemaV11 = lazySchema(() =>
  z.object({
    chat: chatSchemaPreInReplyTo,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreInReplyTo,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchemaPreHtml),
    backgroundItems: z.array(backgroundItemSchemaV11).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeSnapshotServerFrameSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaV11,
  }),
);

const chatSubscribeTurnStateChangedServerFrameSchemaV11 = lazySchema(() =>
  z.object({
    kind: z.literal("turnStateChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    backgroundItems: z.array(backgroundItemSchemaV11).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

// `1.1`'s shared frames are pinned to the frozen `1.2` set (not the live one)
// so this frozen contract can never silently absorb a construct added on a
// later minor - see `chatSubscribeSharedServerFrameSchemasV12` above. This is
// a pure pin, not a behavior change: until `1.3` added `workflow.*`, the live
// and frozen sets were byte-identical.
const chatSubscribeServerFrameSchemaV11 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchemaV11,
    chatSubscribeTurnStateChangedServerFrameSchemaV11,
    ...chatSubscribeSharedServerFrameSchemasV12,
  ]),
);

export const chatSubscribeV11 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 1 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV11,
  clientFrameSchema: chatSubscribeClientFrameSchemaBeforeV13,
});

// ─── Frozen `chat.subscribe@1.2` shape (host-v1.1.4, as shipped) ──────────
//
// Kept so `chat.subscribe@1.3` clients can still bridge to a host that only
// advertises `1.2`, and so the in-repo `1.2` contract tests can't silently
// absorb a `1.3`-only construct (`pauseQueue` client frames, `workflow`
// background items, `workflow.*` blockDelta events). Do not add post-1.2
// fields or variants here.
const chatSnapshotSchemaV12 = lazySchema(() =>
  z.object({
    chat: chatSchemaPreInReplyTo,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreInReplyTo,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchemaPreHtml),
    backgroundItems: z.array(backgroundItemSchemaV12).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeSnapshotServerFrameSchemaV12 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaV12,
  }),
);

const chatSubscribeTurnStateChangedServerFrameSchemaV12 = lazySchema(() =>
  z.object({
    kind: z.literal("turnStateChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    backgroundItems: z.array(backgroundItemSchemaV12).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeServerFrameSchemaV12 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchemaV12,
    chatSubscribeTurnStateChangedServerFrameSchemaV12,
    ...chatSubscribeSharedServerFrameSchemasV12,
  ]),
);

// ─── `chat.subscribe@1.2` contract ─────────────────────────────────────────

export const chatSubscribeV12 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 2 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV12,
  clientFrameSchema: chatSubscribeClientFrameSchemaBeforeV13,
});

// ─── Frozen `chat.subscribe@1.3` shape (host-v1.x, as shipped) ──────────────
//
// `1.3` shipped the live-shape serverFrame (workflow background items +
// `workflow.*` blockDelta events + `pauseQueue` client frames) but PRE-
// `inReplyTo`. Pinned here so `1.4` (which adds `inReplyTo` to every sender) can
// no longer mutate this released line: the frozen chat-tree / runtime-event
// variants strip `inReplyTo` for a `1.3` peer. `turnStateChanged` carries no
// sender, so it reuses the live frame. Do not add `1.4`-only fields here.
const chatSnapshotSchemaV13 = lazySchema(() =>
  z.object({
    chat: chatSchemaPreInReplyTo,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreInReplyTo,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchemaPreHtml),
    backgroundItems: z.array(backgroundItemSchemaV13).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeSnapshotServerFrameSchemaV13 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaV13,
  }),
);

// `turnStateChanged` carries no sender, so `1.3` originally reused the live
// frame - until `1.4` added the `mcp` background-item kind, which rides this
// broadcast too. Pinned with the pre-`mcp` item union so the released `1.3`
// line cannot observe the new kind.
const chatSubscribeTurnStateChangedServerFrameSchemaV13 = lazySchema(() =>
  z.object({
    kind: z.literal("turnStateChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    backgroundItems: z.array(backgroundItemSchemaV13).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeServerFrameSchemaV13 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchemaV13,
    chatSubscribeTurnStateChangedServerFrameSchemaV13,
    ...chatSubscribeSharedServerFrameSchemasPreInReplyTo,
  ]),
);

export const chatSubscribeV13 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 3 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV13,
  clientFrameSchema: chatSubscribeClientFrameSchemaBeforeV14,
});

// ─── Frozen `chat.subscribe@1.4` shape (`inReplyTo` + `mcp` items) ──────────
//
// `1.4` shipped `inReplyTo` on every agent sender (user-message, assistant,
// queue item, event `actor`, steer) and the `mcp` background-item kind (CLI
// auto-backgrounded MCP tool calls) - but PRE-`archivedAt`,
// PRE-`sameTurnSteeringSupported`, and PRE-managed-command queue items. Pinned
// here so no later minor can mutate this released line: the frozen snapshot has
// no `archivedAt` key on `chat`, `activeTurn` strips the steering-capability
// field in both the snapshot and `turnStateChanged` frames, and the queue stays
// the single plain-object prompt shape so a real 1.4 peer can never observe a
// managed-command item.
const chatSnapshotSchemaV14 = lazySchema(() =>
  z.object({
    chat: chatSchemaV14,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreManagedCommand,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchemaPreHtml),
    backgroundItems: z.array(backgroundItemSchemaV14ToV15).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeSnapshotServerFrameSchemaV14 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaV14,
  }),
);

const chatSubscribeTurnStateChangedServerFrameSchemaV14 = lazySchema(() =>
  z.object({
    kind: z.literal("turnStateChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreV15.nullable(),
    backgroundItems: z.array(backgroundItemSchemaV14ToV15).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeServerFrameSchemaV14 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchemaV14,
    chatSubscribeTurnStateChangedServerFrameSchemaV14,
    ...chatSubscribeCommonServerFrameSchemasPreManagedCommand,
    blockDeltaServerFrameSchema(runtimeEventSchemaPreImage),
  ]),
);

export const chatSubscribeV14 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 4 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV14,
  clientFrameSchema: chatSubscribeClientFrameSchemaV14ToV15,
});

// ─── Frozen `chat.subscribe@1.5` shape (`archivedAt` + steering capability) ─
//
// `1.5` shipped `chat.archivedAt` on the snapshot and `sameTurnSteeringSupported`
// on `activeTurn` (so the renderer can gate Cmd+Enter steering without
// duplicating the harness capability table) - but PRE-managed-command queue
// items. Pinned here so `1.6` cannot mutate this released line: the queue stays
// the plain prompt shape. `turnStateChanged` originally reused the live frame
// ("retro-pin if a later minor touches background items again") - `1.6`'s
// command stop-capability field did exactly that, so it now binds the `V15`
// pin below.
//
// `chat: chatSchemaV15` (not live `chatSchema`) for the same reason `1.4`
// uses `chatSchemaV14`: a released line must not follow the persistence
// schema by reference, or every later field addition to `chatSchema` (e.g.
// `pinnedUserProviderHandle`) silently leaks onto
// this frozen wire shape. Caught by `released-baseline-compat.test.ts`.
const chatSnapshotSchemaV15 = lazySchema(() =>
  z.object({
    chat: chatSchemaV15,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreManagedCommand,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreReasonix.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchemaPreHtml),
    backgroundItems: z.array(backgroundItemSchemaV14ToV15).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeSnapshotServerFrameSchemaV15 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaV15,
  }),
);

// The retro-pin the `1.5` doc comment above promised: `1.5` originally reused
// the live `turnStateChanged` frame, which was safe only while nothing
// touched background items. `1.6`'s command stop-capability field ends that -
// pinned with the pre-capability item union so the released line cannot
// observe it.
const chatSubscribeTurnStateChangedServerFrameSchemaV15 = lazySchema(() =>
  z.object({
    kind: z.literal("turnStateChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreReasonix.nullable(),
    backgroundItems: z.array(backgroundItemSchemaV14ToV15).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeServerFrameSchemaV15 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchemaV15,
    chatSubscribeTurnStateChangedServerFrameSchemaV15,
    ...chatSubscribeCommonServerFrameSchemasPreManagedCommand,
    blockDeltaServerFrameSchema(runtimeEventSchemaPreImage),
  ]),
);

export const chatSubscribeV15 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 5 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV15,
  clientFrameSchema: chatSubscribeClientFrameSchemaV14ToV15,
});

// ─── Frozen `chat.subscribe@1.6` shape (host-v1.2.0-rc.1, as shipped) ──────
//
// `1.6` is where the whole Shells surface joined the chat stream: the chat's
// own commands (`snapshot.managedCommands` + `managedCommandsChanged`) and the
// queue items their deliveries ride as. There is no epic-wide list stream to
// pair with it - see the re-entry note in `host/managed-command/subscribe.ts`.
//
// The serverFrame's queue is the `prompt | managed-command` union: a pending
// managed-command delivery (a monitoring shell's log digest, a shell's
// completion) is a first-class, content-free queue item the user can see,
// reorder, and cancel - and, on a harness that confirms it consumed a mid-turn
// steer, one that can be injected into the running turn rather than waiting
// for it (`delivery`/`targetTurnId` on the variant). A released ≤1.5 peer
// negotiates a frozen line above, which cannot represent the variant at all;
// the host's frame projection omits those items for such peers rather than
// fabricating a prompt shape for them. The client frame is unchanged from
// `1.4` - cancel/reorder of a managed-command item ride the existing
// `queueCancel`/`queueReorder` actions, which are keyed by `queueItemId` alone.
//
// It also carries image generation - `imageResults` on the `tool_call` content
// block and `tool_call.completed` runtime event, the durable image resolution
// record on assistant messages (`assistantMessageSchema.imageResolutions`), the
// typed `image_resolution.updated` runtime event - and the Stop fence's held
// updates: the snapshot's `heldUpdates` and the `heldUpdatesChanged` frame, the
// pair that gives `managedCommand.deliverHeld` something to act on. The
// background-command stop capability (`individualStopUnavailable` on command
// items, the `stopBackgroundSession` action) rides this same unreleased line.
//
// Those last two arrived on a `1.7` opened above a `1.6` that was itself
// pinned to a hand-written pre-image bundle, so that the live schemas could
// grow without mutating it. The release collapsed the two: at that point no
// peer in the field had ever negotiated `1.6` or `1.7`, so a pre-image that
// froze `1.6` against `1.7` froze it against nothing, and shipping both minors
// would have announced two negotiable lines where one peer set exists.
//
// `host-v1.2.0` then SHIPPED this line, and the note the collapse left behind
// said exactly what to do next: "the moment `1.6` ships, or the moment a `1.7`
// opens above it, whichever comes first, this line must be re-pinned to a
// hand-written pre-image bundle the way `1.4` and `1.5` are above." Both have
// now happened, and this block is that re-pin. Every schema below is
// hand-frozen from the `host-v1.2.0` tag.
//
// Because that tag is STABLE, `1.6` needs no line-specific fixture: it is an
// ordinary released baseline. The `protocol-compat` CI workflow resolves it
// from `git ls-remote` and dumps its surface from the tag, and the local
// tripwire (`__fixtures__/released-baseline-surface.json`) now carries `1.6`
// as well. Both read the tag and never the working tree, so neither can be
// regenerated to green around drift in the schemas below - a red there means
// freeze the offending sub-schema here. The support floor stays at `1.0.0`
// with `includeReleaseCandidates: false`; with `1.6` stable there is no longer
// an RC that would need to look released.
// ─── Frozen `chat.subscribe@1.6` shape (pre-settlement + pre-Reasonix) ───
//
// The comment above described `1.6` as peerless and therefore safe to leave on
// the live schemas, on the reading that no released baseline carried a minor
// above `1.5`. That is not true: the committed
// `released-baseline-surface.json` (synced by #1385, on `main`) advertises
// `chat.subscribe` `latestMinor: 6` with a NINETEEN-id harness enum. A shipped
// client can negotiate `1.6` and strict-decodes exactly those ids, so Reasonix
// on this line is the same break as Reasonix on `1.5`.
//
// This is the re-pinning that comment asked for, on the trigger it named ("the
// moment a `1.7` opens above it"). Every leaf below is a hand-frozen
// pre-Reasonix copy of the LIVE shape - `1.6` shipped the full live surface, so
// these freeze the harness enum ONLY, not the shape.
const chatQueuedPromptItemSchemaV16 = lazySchema(() =>
  z.object({
    kind: z.literal("prompt").default("prompt"),
    queueItemId: z.string(),
    messageId: z.string(),
    message: userMessagePayloadSchemaPreAnnotation,
    sender: userMessageSenderSchemaPreReasonix,
    settings: chatRunSettingsSchemaPreReasonix,
    accountContext: accountContextSchema.default(DEFAULT_ACCOUNT_CONTEXT),
    delivery: chatQueueItemDeliverySchema.default("next_turn"),
    status: chatQueueItemStatusSchema.default("pending"),
    targetTurnId: z.string().nullable().default(null),
    steerRequest: chatQueueSteerRequestSchema.nullable().default(null),
    fallbackReason: z.string().nullable().default(null),
    createdAt: z.number(),
    updatedAt: z.number(),
  }),
);

// Same `z.union` (not `discriminatedUnion`) ordering rationale as the live
// `chatQueuedItemSchemaPreCanvas`: managed-command arm first, legacy no-`kind` payloads
// fall through to the defaulted prompt arm.
const chatQueuedItemSchemaV16 = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchemaPreShellHost,
    chatQueuedPromptItemSchemaV16,
  ]),
);

const chatQueueStateSchemaV16 = lazySchema(() =>
  z.object({
    status: z.enum(["idle", "running", "paused"]),
    items: z.array(chatQueuedItemSchemaV16),
  }),
);

const chatSnapshotSchemaV16 = lazySchema(() =>
  z.object({
    chat: chatSchemaV16,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaV16,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreReasonix.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChanges: z.array(chatAccumulatedFileChangeSchemaPreHtml),
    backgroundItems: z.array(backgroundItemSchemaPreFallbackWait).optional(),
    // The shipped command shape - see the `V16` managedCommandsChanged frame.
    managedCommands: z.array(managedCommandSchemaPreRelaunch).default([]),
    heldUpdates: z.array(heldManagedCommandUpdateSchema).default([]),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeSnapshotServerFrameSchemaV16 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaV16,
  }),
);

// `turnStateChanged` carries no interview content, so `1.6` and the live line
// agree on it there. It is pinned regardless - for the reason the `1.5`
// retro-pin above records, and because `activeTurn.harnessId` DOES differ:
// `1.6`'s enum has no Reasonix id.
const chatSubscribeTurnStateChangedServerFrameSchemaV16 = lazySchema(() =>
  z.object({
    kind: z.literal("turnStateChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreReasonix.nullable(),
    backgroundItems: z.array(backgroundItemSchemaPreFallbackWait).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeCommonServerFrameSchemasV16 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchemaV16,
    queue: chatQueueStateSchemaV16,
    event: chatEventSchemaPreReasonix,
    action: chatActionSchemaV16,
    approval: chatApprovalStateSchemaPreAuto,
    fileEditApproval: chatFileEditApprovalStateSchemaPreCautious,
    interviewAnswered: interviewAnsweredServerFrameSchemaPreSettlement,
    interviewErrored: interviewErroredServerFrameSchemaPreSettlement,
    extraQueueChangedFields: {},
    extraActionAckFields: {},
  });

const chatSubscribeServerFrameSchemaV16 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchemaV16,
    chatSubscribeTurnStateChangedServerFrameSchemaV16,
    chatSubscribeManagedCommandsChangedServerFrameSchemaV16,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasV16,
    blockDeltaServerFrameSchema(runtimeEventSchemaPreSettlement),
  ]),
);

// `clientFrameSchema` is DELIBERATELY the live union, unlike the frozen
// serverFrame above. `1.6`'s action set is identical to the live one - diffing
// its clientFrame against the released baseline shows only the deliberate
// post-freeze enum adds (`reasonix`, `antigravity`) - so nothing is
// unrepresentable today, and the enum grows on a client→HOST slot, where a
// wider host is the safe direction.
//
// It is not free, though, and the compat checker cannot catch the regression:
// its oracle only guards host→client additions, so a new action appended to
// `chatSubscribeClientFrameSchemaOptionsPreCanvas` would silently join this released
// line and let a stale or crafted `1.6` peer dispatch it. That is exactly why
// `chatSubscribeClientFrameSchemaV14ToV15` exists below.
//
// THEREFORE: the next action added to the live client frame must pin `1.6` to
// its own frozen option list FIRST. Doing that today means naming the five
// settings-bearing frames, which the positional destructure above
// (`const [, deleteMessageSuffixClientFrameSchema, , ...rest] = …`) currently
// leaves anonymous.
export const chatSubscribeV16 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 6 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV16,
  clientFrameSchema: chatSubscribeClientFrameSchemaV16,
});

/**
 * The same shallow snapshot frame for a peer that negotiated `@1.6`.
 *
 * Opening `1.7` moved the live line, and without this a `1.6` full-chat
 * snapshot — the biggest frame this stream has, 10s–100s of MB — would fall
 * straight into the generic deep parser it was explicitly built to avoid.
 * That is a performance cliff for the entire shipped RC cohort, caused by a
 * change they cannot observe. So the fast path is retained per-line, not
 * per-"is this the newest line".
 *
 * `1.6` lacks interview settlement and browser payload fields, and this schema
 * walks NEITHER history that can carry them: `chat.messages` holds the
 * interview blocks, and `chat.events` holds the same settlement facts as
 * metadata on a durable event. Both are `z.custom(isStructuralRecord)` below,
 * so nothing here validates or strips what is inside either.
 *
 * So this is deliberately paired with `normalizeV16InterviewFieldsInFrame`,
 * which covers both — it delegates the message history to
 * `normalizeV16MessagesInShallowSnapshot` and walks the event log beside it.
 * Callers MUST run it on the whole frame before handing the snapshot to
 * consumers, and the two omissions fail DIFFERENTLY. Omitting the pass
 * entirely leaves consumers reading message fields typed as present that are
 * genuinely missing — the exact hazard the live schema's doc above describes.
 * Pairing this schema with the message pass ALONE repairs the messages and
 * still hands the event log to consumers carrying `1.7` metadata this line
 * cannot express; nothing reads as missing, which is why it went unnoticed.
 *
 * Every bounded envelope field is still validated deeply, against the FROZEN
 * `1.6` shapes, which is what makes this exact rather than merely permissive.
 */
export const chatSubscribeSnapshotServerFrameShallowSchemaV16 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaV16.extend({
      chat: chatSchemaV16.extend({
        messages: z.array(z.custom<Message>(isStructuralRecord)),
        events: z.array(z.custom<ChatEvent>(isStructuralRecord)).default([]),
      }),
    }),
  }),
);

// ─── Live `chat.subscribe@1.7` contract ────────────────────────────────────
//
// `1.7` carries TWO independent reasons to exist. It is the
// interview-history line, and it is the line Reasonix rides: `1.6` turned out
// to be released with a nineteen-id harness enum, so neither the interview
// fields nor a new harness id could grow on it.
//
// Everything the interview work adds is additive and
// defaulted, and all of it exists so a settled interview can state what
// actually happened instead of leaving a renderer to infer it:
//
//   - `interviewAnswer.answers[]` and every persisted/streamed answer carry
//     `selection` — structured provenance for what the user actually picked.
//     `values` stays canonical and is still the only form a provider sees.
//   - `interviewError` carries optional Skip intent plus saved `draftAnswers`,
//     over the existing wire kind (see `interviewSkipIntentSchema` for why no
//     new action literal). Drafts are history; they never reach the harness.
//   - `interviewAnswered`/`interviewErrored` echo the canonical outcome, the
//     saved drafts, and the content-free detached `delivery` projection, so
//     `pending → delivered` needs no second settlement.
//   - Snapshot/message interview blocks expose `outcome`, `draftAnswers`,
//     answer evidence, settlement authority, diagnostics, and `delivery`.
//
// A `1.6` peer sees none of it: the frozen bundle above strips every field,
// and a new client talking to a `1.6` host must strip them on the way OUT too
// (`projectChatClientFrameForVersion`) — negotiation is the mechanism, not
// permissive unknown-field parsing.
//
// The harness half is the same story in the enum dimension: every
// harness-bearing leaf on `1.6` is pinned to the nineteen-id set above, and
// `1.7` and up admit the ids added since (`reasonix`, `antigravity`).
//
// ─── Frozen `chat.subscribe@1.7` shape ─────────────────────────────────────
//
// `host-v1.3.0` shipped `1.7`, so the `1.6` block's own rule applies to it
// verbatim: "the moment a `1.8`/`1.9` opens above it, this line must be
// re-pinned to a hand-written pre-image bundle". This is that re-pin. It holds
// back what `1.9` added - delivery placement, through `chatSchemaV18` - and
// what `1.10` added: the `fallback-wait` background item, the fallback DTO
// keys, the two fallback stream actions (in the ack's action enum and the
// client union), the grace-hold `actionAck.token`, and the fallback
// provider-notice kinds and error `failure` (through `contentBlockSchemaV18`
// and `runtimeEventSchemaPreFallback`). Every other leaf stays the live
// sub-schema, which is what `1.7` genuinely ships.
const chatSubscribeSnapshotServerFrameSchemaV17 = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatSnapshotSchemaV17,
  }),
);

// Shared by `1.7`-`1.9`: the three lines agree on turn state, and all of them
// hold back the `fallback-wait` item and the fallback DTO keys.
const chatSubscribeTurnStateChangedServerFrameSchemaV17ToV19 = lazySchema(() =>
  z.object({
    kind: z.literal("turnStateChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreMidTurnSettings.nullable(),
    backgroundItems: z.array(backgroundItemSchemaPreFallbackWait).optional(),
    turnInProgress: z.boolean().optional(),
  }),
);

const chatSubscribeServerFrameSchemaV17 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchemaV17,
    chatSubscribeTurnStateChangedServerFrameSchemaV17ToV19,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV18,
  ]),
);

export const chatSubscribeV17 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 7 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV17,
  clientFrameSchema: chatSubscribeClientFrameSchemaV17ToV19,
});

/**
 * The newest line whose snapshot embeds the whole chat record.
 *
 * This is what `chatSubscribeSnapshotServerFrameShallowSchema` is gated on,
 * and the two must move together: the shallow parse exists only to skip a deep
 * zod walk over `chat.messages` / `chat.events`, and the windowed line
 * (`1.8`, below) has neither array on its snapshot at all. So this is
 * deliberately NOT "the highest minor" — it is "the highest minor with an
 * unbounded snapshot", and it stops moving once later minors are windowed.
 *
 * Renamed from `chatSubscribeLiveSchemaVersion` when the windowed line opened,
 * because "live" had quietly come to mean two things: the newest negotiable
 * line, and the line whose shapes the shallow parse is exact for. `1.8` is
 * registered, so those have already come apart: the newest negotiable line is
 * `1.8` and this stays at `1.7`. The old name invited exactly the edit that
 * would have broken it, since it was declared "next to the live contract so a
 * future line bump cannot miss it". A future line bump MUST miss this one.
 */
export const chatSubscribeFullSnapshotSchemaVersion =
  chatSubscribeV17.schemaVersion;

// ─── The windowed `chat.subscribe@1.8` contract ────────────────────────────
//
// `1.8` stops shipping the transcript with the snapshot. See
// `subscribe-windowed.ts` for the design; the short version is that today's
// snapshot embeds the entire persisted chat (20-40 MB on a long one) and every
// one of the host's ~27 emit sites re-serializes it, so this line replaces that
// with a bounded snapshot, a row skeleton streamed in chunks, and ranges of
// bodies fetched on demand.
//
// **It is `1.7` plus windowing, not an alternative to it.** This line was
// drafted as `1.7` while `1.7` was still free, and the number was taken in the
// meantime by the interview-settlement + Reasonix line. The windowed contract
// retained that line's interview outcomes, answer selection evidence, saved
// drafts, detached delivery projection and harness vocabulary while changing
// transcript delivery. Released bindings now retain their own frozen record,
// message, event and auxiliary frame shapes. The separate current line carries
// later additions; sharing a leaf must never grow a released contract.
//
// **Version implies behaviour.** There is no `windowed` flag and no
// full-snapshot mode on this line. Two behaviours behind one version is the
// arrangement where a host and a client can each believe the other is in the
// mode it is not; a peer too old for this negotiates `1.7` or below and the
// host serves it whole snapshots from its own fallback path.
//
// That is also why this union is built from scratch rather than by extending
// `chatSubscribeServerFrameSchemaPreUltracode`: the two lines do not differ by a few added
// variants, they carry different snapshots. Sharing the aux frames (everything
// that is not about the transcript) is deliberate and is what keeps the
// renderer's reducers identical across the two modes.

const chatTranscriptWindowSchemaV18 = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()).optional(),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaV18),
    events: z.array(chatEventSchemaPreProviderSelection),
    // Overridden by the one line that binds this tail (`1.8`, with the
    // pre-Antigravity copy); a frozen copy here so nothing released names the
    // live row context.
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .optional(),
  }),
);

/**
 * The bounded snapshot.
 *
 * Aux state exactly as `1.7` sends it, with three substitutions and four
 * additions. The substitutions are the transcript itself (`chat` loses its two
 * arrays), the accumulated-changes panel (summaries now, contents on demand -
 * full file bodies were one of the larger byte offenders), and nothing else:
 * every field a renderer already reads keeps its name, its type, and its
 * optionality, because the zero-regression bar is about mixed-version fleets
 * and a reducer that has to branch per line is where that bar gets missed.
 *
 * `backgroundItems` in particular keeps `.optional()` even though every `1.8`
 * host populates it. Its optionality is a capability sentinel on the older
 * lines, and making it required here would fork the one reducer that reads it
 * for no gain.
 */
// The pre-placement envelope is fixed; 1.9 binds its own frozen bundle and
// 1.10 the current message schema.
const chatWindowedSnapshotSchemaV18 = lazySchema(() =>
  z.object({
    /** The chat record WITHOUT `messages` / `events` — see `chatRecordSchema`. */
    chat: chatSchemaV18.omit({ messages: true, events: true }),
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreShellHostPreAuto,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreMidTurnSettings.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    /**
     * How many files the chat has touched. The SUMMARIES arrive on their own
     * chunked frames, for the reason the skeleton never joined the snapshot:
     * their count is a property of the chat's HISTORY, not of its current state,
     * and a broad refactor touches thousands. This count is what lets the panel
     * paint its collapsed header immediately and tell a complete list from a
     * lossy one when the final chunk lands.
     */
    accumulatedFileChangeCount: z.number().int().nonnegative(),
    // Frozen at the arms 1.8 shipped (no `fallback-wait`); the live snapshot
    // below re-binds the live union.
    backgroundItems: z.array(backgroundItemSchemaPreFallbackWait).optional(),
    managedCommands: z.array(managedCommandSchema).default([]),
    heldUpdates: z.array(heldManagedCommandUpdateSchema).default([]),
    turnInProgress: z.boolean().optional(),
    /**
     * The epoch every ordinal in this session is relative to. The host advances
     * it only when an ordinal no longer names the row it named before; appends
     * and in-place row updates retain it. A `range` response carrying a different
     * epoch is discarded rather than applied.
     */
    transcriptEpoch: z.number().int().nonnegative(),
    /**
     * How many rows the transcript has, so the client can size the scrollbar and
     * seat the tail before the skeleton has finished arriving — and so it can
     * tell a complete skeleton from a lossy one when the final chunk lands.
     */
    rowCount: z.number().int().nonnegative(),
    /**
     * The index revision this snapshot's skeleton corresponds to - see the same
     * field on the `indexChanged` frame.
     *
     * Present on EVERY snapshot, including an aux-only rebroadcast that
     * restreams no skeleton, and that is the case it is for: it is how a client
     * holding a same-epoch skeleton learns that deltas were emitted against it
     * which the client never saw. Without it a lost update-only frame followed
     * by any number of auxiliary snapshots leaves the client's stale body
     * looking perfectly current on both sides.
     *
     * `null` means the host holds no index for this subscriber and is about to
     * stream a fresh skeleton - a bootstrap, or a rebuild after a `resnapshot`.
     * There is nothing to compare against then, and a client that treated it as
     * a gap would void the window the chunks are about to fill and request
     * another resnapshot for it, which is a loop.
     */
    indexRevision: z.number().int().nonnegative().nullable(),
    /**
     * The hydrated tail. Always present, because the tail is where a live turn
     * happens and the client must paint it without a round trip.
     */
    tail: chatTranscriptWindowSchemaV18,
    /** Whole-transcript folds a windowed client cannot compute for itself. */
    derived: chatTranscriptDerivedSchemaPreSetupPlacement,
  }),
);
// The chat record as every pre-`auto` windowed line ships it: `chatRecordSchema`
// with the settings tuple held to the pre-`auto` enum (`chatSchemaV18` is the
// live record minus `messages`, `events` and that one leaf). The V18 base
// inlines the same expression; `1.9` and `1.10` bind this one.
const chatRecordSchemaPreAuto = lazySchema(() =>
  chatSchemaV18.omit({
    messages: true,
    events: true,
  }),
);

// The chat record as every windowed line through `1.22` ships it: the live
// record without `routing` and `opencodeLine`, which first ride `1.23` (the
// line joined the unreleased lines above it in place). `1.13`-`1.22` include
// lines the 1.5.1 tags shipped, so they must not follow `chatRecordSchema` by
// reference (`released-baseline-compat.test.ts` catches the leak).
const chatRecordSchemaPreRouting = lazySchema(() =>
  chatRecordSchema.omit({ routing: true, opencodeLine: true }),
);

// Frozen windowed snapshot bound to `chat.subscribe@1.10`: provider fallback
// on the V18 base, whose `chat`, `queue` and `pendingApprovals` are pre-`auto`
// because `1.8` binds it and `1.8` shipped in `cli-v1.3.0`. The live shape
// below re-widens exactly those three.
const chatWindowedSnapshotSchemaV110 = lazySchema(() =>
  z.object({
    // Field-for-field hand copy of the live windowed snapshot in the LIVE KEY
    // ORDER, from main, with every key `1.11`, `1.12` or `1.13` widened swapped
    // freeze. Deliberately not `chatWindowedSnapshotSchemaV18.extend(...)`: an
    // `.extend` appends keys the base lacks, which reorders the shape and moves
    // the digest `chat-schema-checkpoints.test.ts` pins for this line. That pin
    // is main's capture of `320fc0bac` - the line as the staging builds shipped
    // it - so the order is part of the freeze, not a style choice.
    chat: chatRecordSchemaPreAuto,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreShellHostPreAuto,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreMidTurnSettings.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChangeCount: z.number().int().nonnegative(),
    // Pre-cron: `1.10` through `1.19` inherit this binding, and only the live
    // snapshot (`1.20`) re-widens it.
    backgroundItems: z.array(backgroundItemSchemaPreCron).optional(),
    managedCommands: z.array(managedCommandSchema).default([]),
    heldUpdates: z.array(heldManagedCommandUpdateSchema).default([]),
    turnInProgress: z.boolean().optional(),
    transcriptEpoch: z.number().int().nonnegative(),
    rowCount: z.number().int().nonnegative(),
    indexRevision: z.number().int().nonnegative().nullable(),
    tail: chatTranscriptWindowSchemaPreShellHost,
    derived: chatTranscriptDerivedSchemaPreSetupPlacement,
    pendingFallback: pendingFallbackSchemaPreAuto.optional(),
    pendingReturn: pendingReturnSchemaPreAuto.optional(),
    lastFailedAttempt: lastFailedAttemptSchemaPreAuto.optional(),
    lastFallbackOutcome: lastFallbackOutcomeSchema.optional(),
  }),
);
// Frozen windowed snapshot bound to `chat.subscribe@1.11` - main's shell-host
// line, which this merge turned into an intervening tier. It re-widens exactly
// what `1.11` adds over `1.10` (the shell host, on the queued managed-command
// item and on the resume trigger a tail row can carry) and NOTHING else: its
// `chat` and `pendingApprovals` stay pre-`auto` by inheritance, because `auto`
// arrives a minor later.
const chatWindowedSnapshotSchemaV111 = lazySchema(() =>
  chatWindowedSnapshotSchemaV110.extend({
    queue: chatQueueStateSchemaPreAuto,
    tail: chatTranscriptWindowSchemaPreBrowser,
    // `pendingFallback` / `pendingReturn` / `lastFailedAttempt` are deliberately
    // NOT re-widened here: `1.11` is pre-`auto` as well, so it inherits V110's
    // frozen fallback tuples. Only `1.13` re-widens them.
  }),
);

// Frozen windowed snapshot bound to `chat.subscribe@1.13` - the `auto` line,
// which the port-forward surface turned into an intervening tier. It is built
// on the `1.12` tier, not on `1.10`: basing it on `1.10` would silently inherit
// that line's pre-shell-host `tail` and strip the shell host from the peer.
//
// Its queue is the pre-port-forward one and its approval card the pre-tier one.
// The record, tail and fallback bindings retain the shapes this line shipped.
// A shared leaf may remain shared only while its serialized shape is unchanged;
// freeze it here before adding a field on the separate current line.
const chatWindowedSnapshotSchemaV113 = lazySchema(() =>
  chatWindowedSnapshotSchemaV111.extend({
    chat: chatRecordSchemaPreRouting,
    queue: chatQueueStateSchemaPrePortForward,
    // Pre-tier: `1.16` is where the card's reason gains its tier, and every
    // line from here to `1.15` inherits this binding.
    pendingApprovals: z.array(chatApprovalStateSchemaPreTier),
    tail: chatTranscriptWindowSchemaPreMessageDelivery,
    derived: chatTranscriptDerivedSchemaPreCostEstimated,
    // Re-widened here and only here: `1.10` froze the fallback tuples pre-`auto`
    // and `1.11` inherited that freeze, so `1.13` is where a tuple may name the
    // mode again. The failed attempt binds its pre-`waitResumesAt` freeze,
    // which `1.14`-`1.17` inherit and only the live line re-widens.
    pendingFallback: pendingFallbackSchemaPreUltracode.optional(),
    pendingReturn: pendingReturnSchemaPreUltracode.optional(),
    lastFailedAttempt: lastFailedAttemptSchemaPreWaitResume.optional(),
  }),
);

// The windowed snapshot as `chat.subscribe@1.14` ships it: `1.13` plus the
// agent's port forwards and the queue item that reports one going
// `interrupted`, with the prompt item as it was before `1.17` added the
// sender host - a binding `1.15` and `1.16` inherit.
const chatWindowedSnapshotSchemaV114 = lazySchema(() =>
  chatWindowedSnapshotSchemaV113.extend({
    queue: chatQueueStateSchemaPreSentFromHost,
    // `default([])`, not optional, for the reason `managedCommands` is: one
    // array shape on the snapshot and on `portForwardsChanged`, and a host too
    // old to send it has no forwards to show, so `[]` is the truth.
    portForwards: z.array(chatPortForwardSchemaPreLowPorts).default([]),
  }),
);
// The windowed snapshot as `chat.subscribe@1.15` ships it: `1.14` plus the
// message delivery state and the delivery-aware tail, with the pre-tier card.
// The tail is the pre-receipt one, which `1.16` and `1.17` inherit and only
// the live line re-widens.
const chatWindowedSnapshotSchemaV115 = lazySchema(() =>
  chatWindowedSnapshotSchemaV114.extend({
    messageDelivery: chatMessageDeliverySchema.nullable().optional(),
    tail: chatTranscriptWindowSchemaPreReceipt,
  }),
);
// The windowed snapshot as `chat.subscribe@1.16` ships it: `1.15` with the
// approval card re-widened to carry its reason's tier. `.extend` over the
// existing key keeps its position, so the shape moves by that nested key
// alone.
const chatWindowedSnapshotSchemaV116 = lazySchema(() =>
  chatWindowedSnapshotSchemaV115.extend({
    pendingApprovals: z.array(chatApprovalStateSchemaPreDisplayFacts),
  }),
);
// The windowed snapshot as `chat.subscribe@1.17` ships it: `1.16` with the
// queue re-widened so its prompt item names the machine it was sent from, but
// without the `pausedReason` `1.18` added to the queue.
const chatWindowedSnapshotSchemaV117 = lazySchema(() =>
  chatWindowedSnapshotSchemaV116.extend({
    queue: chatQueueStateSchemaPrePausedReason,
  }),
);
// The windowed snapshot as `chat.subscribe@1.18` ships it: `1.17` with the
// queue's `pausedReason`, a tail whose notices may carry a settled `receipt`,
// and a failed attempt that names when its wait would resume
// (`waitResumesAt`). All three are existing keys, so `.extend` keeps their
// positions.
//
// The tail is the copy `1.18`-`1.20` share: the live tail with the row
// context's anchor union as the 1.5.0 tags shipped it.
const chatWindowedSnapshotSchemaV118 = lazySchema(() =>
  chatWindowedSnapshotSchemaV117.extend({
    queue: chatQueueStateSchemaPreConversation,
    tail: chatTranscriptWindowSchemaPreCommandCode,
    lastFailedAttempt: lastFailedAttemptSchemaPreUltracode.optional(),
  }),
);
// The windowed snapshot as `chat.subscribe@1.20` ships it: `1.18` with the
// approval card's display facts, the cron background kind, and two live-only
// keys. Both new keys are optional and stripped by name below `1.20`, like
// `1.10`'s fallback DTOs: absent is "nothing to show", which is also what an
// older host's silence means.
//
// Frozen since `1.21` opened above it; its tail is `1.18`'s, inherited.
const chatWindowedSnapshotSchemaV120 = lazySchema(() =>
  chatWindowedSnapshotSchemaV118.extend({
    pendingApprovals: z.array(chatApprovalStateSchema),
    // Both cards gain `cautious` and `displayFacts` on this line.
    pendingFileEditApprovals: z.array(chatFileEditApprovalStateSchema),
    backgroundItems: z.array(backgroundItemSchemaPreCronNextRun).optional(),
    // Current hosts never set it and current clients ignore it; it stays
    // because a minor on this line cannot remove a key - see
    // `chatSuggestedPromptSchema`.
    suggestedPrompt: chatSuggestedPromptSchema.optional(),
    // The latest thinking-token estimate for the active turn, so a reconnect
    // mid-thought is not blank - see `thinkingTokens` for the live updates.
    thinkingTokensEstimate: chatThinkingTokensEstimateSchema.optional(),
  }),
);
// The windowed snapshot as `chat.subscribe@1.21` ships it: `1.20` with a tail
// whose row context may carry the session anchor of a harness added after
// 1.5.0, and whose bodies are the pre-MCP-App ones. An existing key, so `.extend`
// keeps its position.
const chatWindowedSnapshotSchemaV121 = lazySchema(() =>
  chatWindowedSnapshotSchemaV120.extend({
    tail: chatTranscriptWindowSchemaPreMcpApp,
  }),
);
// 1.23's exact snapshot shape before the cron next-run key opened above it.
const chatWindowedSnapshotSchemaV123 = lazySchema(() =>
  chatWindowedSnapshotSchemaV121.extend({
    tail: chatTranscriptWindowSchemaPreProviderSelection,
    // The first line whose record may carry `routing`.
    chat: chatRecordSchema,
  }),
);
// The windowed snapshot as `chat.subscribe@1.24` ships it: `1.23` with the
// cron next-run key. The tail already carries MCP App stamps; the
// queue is `1.18`'s pre-conversation freeze, inherited.
const chatWindowedSnapshotSchemaV124 = lazySchema(() =>
  chatWindowedSnapshotSchemaV123.extend({
    backgroundItems: z.array(backgroundItemSchema).optional(),
  }),
);
// The live windowed snapshot (`chat.subscribe@1.25`): `1.24` with the queue
// re-widened to carry the conversation-message item. An existing key, so
// `.extend` keeps its position.
export const chatWindowedSnapshotSchemaPreUltracode = lazySchema(() =>
  chatWindowedSnapshotSchemaV124.extend({
    queue: chatQueueStateSchemaPreUltracode,
    sendWouldQueue: z.boolean().optional(),
  }),
);
export type ChatWindowedSnapshot = z.infer<typeof chatWindowedSnapshotSchema>;

/** Complete snapshot shipped through 1.35, before the not-applied outcome flag. */
const openChatWindowedSnapshotSchemaPreNotApplied = lazySchema(() =>
  z.object({
    chat: chatRecordSchema,
    access: chatAccessSchema,
    queue: openChatQueueStateSchemaPreNotificationDigest,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreMidTurnSettings.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchema),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(chatFileEditApprovalStateSchema),
    accumulatedFileChangeCount: z.number().int().nonnegative(),
    backgroundItems: z.array(backgroundItemSchema).optional(),
    managedCommands: z.array(managedCommandSchema).default([]),
    heldUpdates: z.array(heldManagedCommandUpdateSchema).default([]),
    turnInProgress: z.boolean().optional(),
    transcriptEpoch: z.number().int().nonnegative(),
    rowCount: z.number().int().nonnegative(),
    indexRevision: z.number().int().nonnegative().nullable(),
    tail: openChatTranscriptWindowSchemaPreNotApplied,
    derived: chatTranscriptDerivedSchemaPreCostEstimated,
    pendingFallback: pendingFallbackSchemaPreUltracode.optional(),
    pendingReturn: pendingReturnSchemaPreUltracode.optional(),
    lastFailedAttempt: lastFailedAttemptSchemaPreUltracode.optional(),
    lastFallbackOutcome: lastFallbackOutcomeSchema.optional(),
    portForwards: z.array(chatPortForwardSchemaPreLowPorts).default([]),
    messageDelivery: chatMessageDeliverySchema.nullable().optional(),
    suggestedPrompt: chatSuggestedPromptSchema.optional(),
    thinkingTokensEstimate: chatThinkingTokensEstimateSchema.optional(),
    sendWouldQueue: z.boolean().optional(),
  }),
);

// The windowed snapshot shipped at `chat.subscribe@1.37`: harness ids reopened
// in the queue and tail. The record head, active turn and fallback tuples keep
// the closed enum: they are what a peer drives (`open-harness-wire.ts`).
const openChatWindowedSnapshotSchemaPreLineHeld = lazySchema(() =>
  chatWindowedSnapshotSchemaPreUltracode.extend({
    queue: openChatQueueStateSchemaPreNotificationDigest,
    tail: openChatTranscriptWindowSchemaPreFeedbackDraft,
  }),
);

// The windowed snapshot shipped at `chat.subscribe@1.38`: `1.37`'s with
// `opencodeLineHeld`, present while the chat stays on its recorded OpenCode
// line although the saved selection names the other one, and absent otherwise.
const openChatWindowedSnapshotSchemaPreNotificationDigest = lazySchema(() =>
  openChatWindowedSnapshotSchemaPreLineHeld.extend({
    opencodeLineHeld: opencodeLineHeldSchema.optional(),
  }),
);

// The live windowed snapshot (`chat.subscribe@1.39`): `1.38`'s over the live
// open queue, which may carry a notification-digest item. An existing key, so
// `.extend` keeps its position.
export const openChatWindowedSnapshotSchemaPreUltracode = lazySchema(() =>
  openChatWindowedSnapshotSchemaPreNotificationDigest.extend({
    queue: openChatQueueStateSchemaPreUltracode,
  }),
);
export type OpenChatWindowedSnapshot = z.infer<
  typeof openChatWindowedSnapshotSchema
>;

const chatSubscribeWindowedSnapshotServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("snapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
    snapshot: chatWindowedSnapshotSchemaPreUltracode,
  }),
);

// The snapshot as `chat.subscribe@1.32` and `@1.33` ship it: no
// `sendWouldQueue` (`1.34`) and the queue frozen at its six
// pre-memory-curation arms (`1.35`). Older lines extend it with their own
// queue and tail.
const chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness = lazySchema(
  () =>
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...chatReferenceFields,
      snapshot: openChatWindowedSnapshotSchemaPreNotApplied
        .omit({ sendWouldQueue: true })
        .extend({ queue: openChatQueueStateSchemaPreMemoryCuration }),
    }),
);

// The snapshot as `chat.subscribe@1.34` ships it: the queue frozen at its six
// pre-memory-curation arms.
const chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV134 =
  lazySchema(() =>
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...chatReferenceFields,
      snapshot: openChatWindowedSnapshotSchemaPreNotApplied.extend({
        queue: openChatQueueStateSchemaPreMemoryCuration,
      }),
    }),
  );

// The snapshot shipped at `chat.subscribe@1.35`.
const chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV135 =
  lazySchema(() =>
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...chatReferenceFields,
      snapshot: openChatWindowedSnapshotSchemaPreNotApplied,
    }),
  );

// The snapshot shipped at `chat.subscribe@1.37`: the not-applied outcome flag,
// no `opencodeLineHeld`.
const chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV137 =
  lazySchema(() =>
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...chatReferenceFields,
      snapshot: openChatWindowedSnapshotSchemaPreLineHeld,
    }),
  );

// The snapshot shipped at `chat.subscribe@1.38`: `opencodeLineHeld`, the queue
// frozen at its seven pre-notification-digest arms.
const chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV138 =
  lazySchema(() =>
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...chatReferenceFields,
      snapshot: openChatWindowedSnapshotSchemaPreNotificationDigest,
    }),
  );

// The live snapshot (`chat.subscribe@1.39`).
const chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139 =
  lazySchema(() =>
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...chatReferenceFields,
      snapshot: openChatWindowedSnapshotSchemaPreUltracode,
    }),
  );

const chatSubscribeAccumulatedChangesServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("accumulatedChanges"),
    ...textFrameFields,
    ...chatReferenceFields,
    chunk: chatAccumulatedChangeChunkSchema,
  }),
);

const chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml = lazySchema(() =>
  chatSubscribeAccumulatedChangesServerFrameSchema.extend({
    chunk: chatAccumulatedChangeChunkSchemaPreHtml,
  }),
);

const chatSubscribeSkeletonChunkServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("skeletonChunk"),
    ...textFrameFields,
    ...chatReferenceFields,
    chunk: chatSkeletonChunkSchema,
  }),
);

/**
 * Only a resumed stream (`1.19` and later) may put `retainedRows` on its first
 * chunk.
 * It names whole claimed blocks, equals that chunk's `fromOrdinal`, and is
 * absent from later chunks and all full streams. The host enforces those
 * relationships; the client checks them before using cached entries.
 */
const chatSubscribeSkeletonChunkServerFrameSchemaV119 = lazySchema(() =>
  chatSubscribeSkeletonChunkServerFrameSchema.extend({
    retainedRows: z.number().int().positive().optional(),
  }),
);

const chatSubscribeIndexChangedServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("indexChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    /**
     * The epoch AFTER the change — what subsequent `loadRange`s must carry.
     *
     * Unchanged from the previous frame for an `appended` or `updated` change,
     * because neither renumbers an ordinal: the epoch versions the COORDINATE
     * SPACE, not the index's content. It advances on `reindexed`, which is
     * exactly the case where a client's in-flight `range` must be discarded.
     */
    epoch: z.number().int().nonnegative(),
    /** Row count after the change, kept in step with the snapshot's field. */
    rowCount: z.number().int().nonnegative(),
    /**
     * A per-epoch counter of index deltas, incremented by every frame the host
     * emits and restarted at 0 by the snapshot that seats a fresh index.
     *
     * ## What it makes detectable
     *
     * The pump is allowed to drop a queued frame on a non-deterministic send
     * failure while the stream survives, and backpressure compaction drops
     * queued `indexChanged` frames by design. For an `appended` change the loss
     * is self-announcing: `rowCount` moves, and the client's own append
     * accounting notices it.
     *
     * An `updated`-only change moves NOTHING observable. Same epoch (an update
     * renumbers no ordinal), same `rowCount` (it adds no row), and later
     * same-epoch snapshots retain the existing skeleton rather than restreaming
     * it. So a lost update-only frame left the client rendering a superseded
     * body indefinitely - and a visible row's span is protected from eviction,
     * so the ordinary churn that would have refetched it never fires either.
     *
     * A client that sees a gap here re-requests the index instead. Cheap enough
     * to spend on every frame: one small integer against the alternative of a
     * transcript that is quietly wrong at one row.
     *
     * Deliberately NOT the epoch. The epoch versions the coordinate SPACE, and
     * conflating "your ordinals moved" with "you missed an edit" would force a
     * full rebase for a one-row body change - the O(history) frame this whole
     * line exists to remove.
     */
    indexRevision: z.number().int().nonnegative(),
    /**
     * Every change this frame applies, atomically. See
     * {@link chatIndexChangeSchema} for why a mutation is routinely two of them
     * and why splitting them across frames is unsafe.
     */
    changes: z.array(chatIndexChangeSchema),
  }),
);

/**
 * The skeleton frames `chat.subscribe@1.53` ships: entries that may carry
 * `personReaction`. Every older line binds the two frames above, frozen.
 */
const chatSubscribeSkeletonChunkServerFrameSchemaV153 = lazySchema(() =>
  chatSubscribeSkeletonChunkServerFrameSchemaV119.extend({
    chunk: chatSkeletonChunkSchemaV153,
  }),
);
const chatSubscribeIndexChangedServerFrameSchemaV153 = lazySchema(() =>
  chatSubscribeIndexChangedServerFrameSchema.extend({
    changes: z.array(chatIndexChangeSchemaV153),
  }),
);

/**
 * The skeleton frames `chat.subscribe@1.72` ships: entries that may carry
 * `focusedClass` and `focusedExchangeAgentIds`, and an index change that may
 * restate `derived`.
 *
 * `derived` otherwise rides the snapshot alone. On a subscription with a
 * Focused index, a part of a running turn that settles is reduced, and what
 * the pinned to-dos read from it leaves the rows; a question's row may change
 * position. The host restates `derived` on the index change that does it, so
 * the two never disagree for a frame. Absent means unchanged.
 */
const chatSubscribeSkeletonChunkServerFrameSchemaV172 = lazySchema(() =>
  chatSubscribeSkeletonChunkServerFrameSchemaV119.extend({
    chunk: chatSkeletonChunkSchemaV172,
  }),
);
const chatSubscribeIndexChangedServerFrameSchemaV172 = lazySchema(() =>
  chatSubscribeIndexChangedServerFrameSchema.extend({
    changes: z.array(chatIndexChangeSchemaV172),
    derived: chatTranscriptDerivedSchemaPreProviderUsage.optional(),
  }),
);

const chatSubscribeSkeletonChunkServerFrameSchemaV176 = lazySchema(() =>
  chatSubscribeSkeletonChunkServerFrameSchemaV119.extend({
    chunk: chatSkeletonChunkSchemaV176,
  }),
);
const chatSubscribeIndexChangedServerFrameSchemaV176 = lazySchema(() =>
  chatSubscribeIndexChangedServerFrameSchema.extend({
    changes: z.array(chatIndexChangeSchemaV176),
    derived: chatTranscriptDerivedSchemaPreProviderUsage.optional(),
  }),
);

const chatSubscribeIndexChangedServerFrameSchemaV181 = lazySchema(() =>
  chatSubscribeIndexChangedServerFrameSchemaV176.extend({
    derived: chatTranscriptDerivedSchema.optional(),
  }),
);

const chatSubscribeRangeServerFrameSchemaPreMessageDelivery = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: chatRangeResponseSchemaPreMessageDelivery,
  }),
);

const chatSubscribeRangeServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: chatRangeResponseSchemaPreProviderSelection,
  }),
);

// The same frame as `1.21` ships it: a scrolled-back row is the second channel
// a tool call's `mcpApp` stamp could reach that line on, frozen for
// the reason the snapshot's `tail` is.
const chatSubscribeRangeServerFrameSchemaPreMcpApp = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: chatRangeResponseSchemaPreMcpApp,
  }),
);

const chatSubscribeRangeServerFrameSchemaOpenHarness = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: openChatRangeResponseSchemaPreNotApplied,
  }),
);

const chatSubscribeRangeServerFrameSchemaOpenHarnessV137 = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: openChatRangeResponseSchemaPreFeedbackDraft,
  }),
);

const chatSubscribeRangeServerFrameSchemaOpenHarnessV142 = lazySchema(() =>
  chatSubscribeRangeServerFrameSchemaOpenHarnessV137.extend({
    range: openChatRangeResponseSchemaPreSlack,
  }),
);

// The same frame as `1.23` and `1.24` ship it: a scrolled-back user row is the
// second channel a bot-conversation request could reach those lines on, frozen
// for the reason the snapshot's `tail` is.
const chatSubscribeRangeServerFrameSchemaOpenHarnessPreConversation =
  lazySchema(() =>
    z.object({
      kind: z.literal("range"),
      ...textFrameFields,
      ...chatReferenceFields,
      range: openChatRangeResponseSchemaPreConversation,
    }),
  );

// The same frame as `1.18`-`1.20` ship it: the live range with the row
// context's anchor union as the 1.5.0 tags shipped it, frozen for the reason
// the snapshot's `tail` is.
const chatSubscribeRangeServerFrameSchemaPreCommandCode = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: chatRangeResponseSchemaPreCommandCode,
  }),
);

// The same frame as every line below `1.11` ships it. A `range` response
// carries transcript rows, and a row can carry a resume trigger's
// `managedCommand` - which `1.11` gave a `hostId`. Frozen for the same reason
// the snapshot's `tail` is, and bound by `chatSubscribeServerFrameSchemaV110`.
const chatSubscribeRangeServerFrameSchemaPreShellHost = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: chatRangeResponseSchemaPreShellHost,
  }),
);

const chatSubscribeRangeServerFrameSchemaPreBrowser = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: chatRangeResponseSchemaPreBrowser,
  }),
);

// The same frame as `1.15`-`1.17` ship it: a scrolled-back row is the second
// channel a settled notice's `receipt` could reach those lines on, frozen for
// the reason the snapshot's `tail` is.
const chatSubscribeRangeServerFrameSchemaPreReceipt = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: chatRangeResponseSchemaPreReceipt,
  }),
);

const chatRangeResponseSchemaV18 = lazySchema(() =>
  z.object({
    // Reuse this unchanged scalar validator, not the live response's field set.
    requestId: chatRangeResponseSchemaPreProviderSelection.shape.requestId,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaV18),
    events: z.array(chatEventSchemaPreProviderSelection),
    // Overridden by `1.8`, like the tail's above.
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

const chatSubscribeServerFrameSchemaV114 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV114,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreMessageDelivery,
    chatSubscribeTurnStateChangedServerFrameSchemaV113ToV117,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV114,
  ]),
);

// `chat.subscribe@1.15`'s server frames: the `1.16` union with the pre-tier
// approval card, on the snapshot and on the approval frames alike, and the
// pre-receipt message bodies on the tail and on `range`.
const chatSubscribeServerFrameSchemaV115 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV115,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreReceipt,
    chatSubscribeTurnStateChangedServerFrameSchemaV113ToV117,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV115,
  ]),
);

/**
 * `chat.subscribe@1.16`'s server frames, frozen when `1.17` opened above it
 * and again when `1.18` and `1.20` did.
 *
 * Every arm a later line widens is swapped for its `1.16` copy: the snapshot
 * (the prompt item without its sender host; no `pausedReason`, no notice
 * `receipt`, no `waitResumesAt`; no `suggestedPrompt`, no
 * `thinkingTokensEstimate`, no cron item, no approval display facts),
 * `turnStateChanged` (no `waitResumesAt`, no `suggestedPrompt`, no cron item),
 * `range` (no notice `receipt`), the queue and approval frames, and
 * `blockDelta`'s `approval.requested` (no display facts, `cautious` or
 * `ruleForced`). There is no `thinkingTokens` arm. Other arms retain their
 * published shapes: freeze a shared arm here before extending it on the
 * separate current line.
 */
const chatSubscribeServerFrameSchemaV116 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV116,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreReceipt,
    chatSubscribeTurnStateChangedServerFrameSchemaV113ToV117,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV116,
  ]),
);

/**
 * `chat.subscribe@1.17`'s server frames, frozen when `1.18` opened above it
 * and again when `1.20` did: `1.16`'s with the queued prompt item naming its
 * sender host, on the snapshot and on the queue frames alike.
 *
 * Without the three keys `1.18` added - the queue's `pausedReason` (on the
 * snapshot and on `queueChanged`), a notice's `receipt` (on the tail and on
 * `range`), and the failed attempt's `waitResumesAt` (on the snapshot and on
 * `turnStateChanged`, a freeze `1.13`-`1.16` share) - and with every
 * Claude-parity arm at its `1.16` copy: `1.17` never carried any of them.
 */
const chatSubscribeServerFrameSchemaV117 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV117,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreReceipt,
    chatSubscribeTurnStateChangedServerFrameSchemaV113ToV117,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV117,
  ]),
);

/**
 * `chat.subscribe@1.18`'s server frames, frozen when `1.19` and `1.20` opened
 * above it: `1.17`'s with the queue's `pausedReason`, a notice's `receipt` and
 * the failed attempt's `waitResumesAt`, and every Claude-parity arm still at
 * its `1.16` copy - `1.18` never carried any of them.
 */
const chatSubscribeServerFrameSchemaV118 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV118,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreCommandCode,
    chatSubscribeTurnStateChangedServerFrameSchemaV118,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV118,
  ]),
);

/**
 * `chat.subscribe@1.19`'s server frames, frozen when `1.20` opened above it:
 * `1.18`'s with `retainedRows` on a resumed stream's first skeleton chunk, and
 * every Claude-parity arm still at its `1.16` copy - `1.19` never carried any
 * of them.
 */
const chatSubscribeServerFrameSchemaV119 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV118,
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreCommandCode,
    chatSubscribeTurnStateChangedServerFrameSchemaV118,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV118,
  ]),
);

/**
 * `chat.subscribe@1.20`'s server frames, frozen when `1.21` opened above it:
 * the Claude-parity line as the 1.5.0 tags shipped it. Arm for arm the live
 * union below, except that the snapshot's tail and the `range` response carry
 * the row context those tags shipped
 * (`transcriptRowContextSchemaPreCommandCode`).
 */
const chatSubscribeServerFrameSchemaV120 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV120,
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreCommandCode,
    chatSubscribeTurnStateChangedServerFrameSchemaPreCronNextRun,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV121,
  ]),
);

/**
 * `chat.subscribe@1.21`'s server frames, frozen when `1.23` opened above it:
 * arm for arm the live union below, except that the message bodies - on the
 * snapshot's tail, on a `range` response and on `blockDelta`'s
 * `tool_call.completed` - carry no `mcpApp` stamp.
 */
const chatSubscribeServerFrameSchemaV121 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV121,
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreMcpApp,
    chatSubscribeTurnStateChangedServerFrameSchemaPreCronNextRun,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV121,
  ]),
);

/**
 * The live windowed union as the WRITER builds it: every harness-bearing leaf
 * on the closed enum, because the host emits only ids it knows. `1.23` binds
 * the open twin below for readers. The released `1.21` closed union and
 * `1.22` open union are frozen separately with pre-MCP-App bodies.
 */
export const chatSubscribeWindowedServerFrameSchemaPreUltracode = lazySchema(
  () =>
    z.discriminatedUnion("kind", [
      chatSubscribeWindowedSnapshotServerFrameSchema,
      chatSubscribeSkeletonChunkServerFrameSchemaV119,
      chatSubscribeAccumulatedChangesServerFrameSchema,
      chatSubscribeIndexChangedServerFrameSchema,
      chatSubscribeRangeServerFrameSchema,
      chatSubscribeTurnStateChangedServerFrameSchemaV134,
      chatSubscribeManagedCommandsChangedServerFrameSchema,
      chatSubscribePortForwardsChangedServerFrameSchema,
      chatSubscribeHeldUpdatesChangedServerFrameSchema,
      chatSubscribeThinkingTokensServerFrameSchema,
      ...chatSubscribeSharedServerFrameSchemas,
    ]),
);

export type ChatSubscribeWindowedServerFrame = z.infer<
  typeof chatSubscribeWindowedServerFrameSchema
>;

/** Frozen 1.22: open harness ids with pre-MCP-App bodies on every channel. */
const chatSubscribeServerFrameSchemaV122 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV121.extend({
        queue: openChatQueueStateSchemaPreConversation,
        tail: openChatTranscriptWindowSchemaPreMcpApp,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness.extend({
      range: openChatRangeResponseSchemaPreMcpApp,
    }),
    chatSubscribeTurnStateChangedServerFrameSchemaPreCronNextRun,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreConversation,
    blockDeltaServerFrameSchema(openRuntimeEventSchemaPreMcpApp),
  ]),
);

/** Frozen 1.23: MCP App stamps are live, cron next-run remains absent. */
const chatSubscribeServerFrameSchemaV123 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV123.extend({
        queue: openChatQueueStateSchemaPreConversation,
        tail: openChatTranscriptWindowSchemaPreConversation,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarnessPreConversation,
    chatSubscribeTurnStateChangedServerFrameSchemaPreCronNextRun,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessPreConversation,
  ]),
);

/**
 * Frozen 1.24: the cron next-run key is live; the user row carries no
 * bot-conversation request and the queue no conversation-message item (both
 * `1.25`). Frozen byte for byte since `1.25` opened above it.
 */
const chatSubscribeServerFrameSchemaV124 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV124.extend({
        queue: openChatQueueStateSchemaPreConversation,
        tail: openChatTranscriptWindowSchemaPreConversation,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarnessPreConversation,
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessPreConversation,
  ]),
);

/**
 * Frozen 1.25: the bot-conversation line - the user row carries its request
 * and the queue its conversation-message item - with no task-checkin item
 * (`1.26`). Frozen byte for byte since `1.26` opened above it: the snapshot
 * and `queueChanged` bind the four-arm open queue, the rest is `1.26`'s.
 */
const chatSubscribeServerFrameSchemaV125 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV124.extend({
        queue: openChatQueueStateSchemaPreTaskCheckin,
        tail: openChatTranscriptWindowSchemaPreDelivery,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness.extend({
      range: openChatRangeResponseSchemaPreDelivery,
    }),
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessPreTaskCheckin,
  ]),
);

/**
 * Frozen 1.26: the task check-in line - the queue carries its task-checkin
 * item - with no task-overdue item (`1.27`). Frozen byte for byte since
 * `1.27` opened above it: the snapshot and `queueChanged` bind the five-arm
 * open queue, the rest is `1.27`'s.
 */
const chatSubscribeServerFrameSchemaV126 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV124.extend({
        queue: openChatQueueStateSchemaPreTaskOverdue,
        tail: openChatTranscriptWindowSchemaPreDelivery,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness.extend({
      range: openChatRangeResponseSchemaPreDelivery,
    }),
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessPreTaskOverdue,
  ]),
);

/**
 * Frozen 1.27: the task-overdue line - the queue may carry its task-overdue
 * item - with no `signInParked` on a queued prompt (`1.28`), and operation
 * blocks and events on the four markdown kinds (`1.30`). Frozen since `1.28`
 * opened above it: the snapshot and `queueChanged` bind the pre-sign-in-park
 * queue, the rest is `1.28`'s.
 */
const chatSubscribeServerFrameSchemaV127 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV124.extend({
        queue: openChatQueueStateSchemaPreSignInParked,
        tail: openChatTranscriptWindowSchemaPreDelivery,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness.extend({
      range: openChatRangeResponseSchemaPreDelivery,
    }),
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreSignInParked,
    blockDeltaServerFrameSchema(openRuntimeEventSchemaPreDelivery),
  ]),
);

/**
 * Frozen 1.28: the sign-in park line - a queued prompt may carry
 * `signInParked` - with operation blocks and events on the four markdown kinds
 * (`1.30`).
 */
const chatSubscribeServerFrameSchemaV128 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV124.extend({
        queue: openChatQueueStateSchemaPreCanvas,
        tail: openChatTranscriptWindowSchemaPreDelivery,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness.extend({
      range: openChatRangeResponseSchemaPreDelivery,
    }),
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreCanvas,
    blockDeltaServerFrameSchema(openRuntimeEventSchemaPreDelivery),
  ]),
);

/** 1.29 carries the cross-host send delivery stamp, before HTML artifacts. */
const chatSubscribeServerFrameSchemaV129 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV124.extend({
        queue: openChatQueueStateSchemaPreCanvas,
        tail: openChatTranscriptWindowSchemaPreHtml,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness.extend({
      range: openChatRangeResponseSchemaPreHtml,
    }),
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreCanvas,
    blockDeltaServerFrameSchema(openRuntimeEventSchemaPreHtml),
  ]),
);

/** Frozen 1.30: tool calls carry no artifact stamp (`1.31`). */
const chatSubscribeServerFrameSchemaV130 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV124.extend({
        queue: openChatQueueStateSchemaPreCanvas,
        tail: openChatTranscriptWindowSchemaPreArtifact,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness.extend({
      range: openChatRangeResponseSchemaPreArtifact,
    }),
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreCanvas,
    blockDeltaServerFrameSchema(openRuntimeEventSchemaPreArtifact),
  ]),
);

/** Frozen 1.31: no canvas annotations (`1.32`) or new-kind checkpoint tags (`1.33`). */
const chatSubscribeServerFrameSchemaV131 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness.extend({
      snapshot: chatWindowedSnapshotSchemaV124.extend({
        queue: openChatQueueStateSchemaPreCanvas,
        tail: openChatTranscriptWindowSchemaPreCanvas,
      }),
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness.extend({
      range: openChatRangeResponseSchemaPreCanvas,
    }),
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasOpenHarnessPreCanvas,
    blockDeltaServerFrameSchema(openRuntimeEventSchemaPreNotApplied),
  ]),
);

/** Frozen 1.32: accumulated-change tags keep the four markdown kinds (`1.33`). */
const chatSubscribeServerFrameSchemaV132 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness,
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness,
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarness,
  ]),
);

/**
 * The reader union frozen at `chat.subscribe@1.33`: the
 * union above with the snapshot, the `range` response, the three
 * sender-bearing common frames and the `blockDelta` bound to their
 * open-harness copies. The frames a peer DRIVES through - `turnStateChanged`
 * (the active turn, the fallback tuples) and the snapshot's record head - keep
 * the closed enum; see `open-harness-wire.ts`. Every frame the writer builds
 * on this line is assignable to this type; its client parses with this schema.
 */
const chatSubscribeServerFrameSchemaV133 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarness,
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness,
    chatSubscribeTurnStateChangedServerFrameSchema,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarness,
  ]),
);
/** Frozen 1.34: the queue carries no memory-curation item (`1.35`). */
const chatSubscribeServerFrameSchemaV134 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV134,
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness,
    chatSubscribeTurnStateChangedServerFrameSchemaV134,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessV134,
  ]),
);

/** Frozen 1.35 and 1.36: memory-curation queue, no not-applied outcome flag. */
const chatSubscribeServerFrameSchemaV135 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV135,
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarness,
    chatSubscribeTurnStateChangedServerFrameSchemaV134,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessV135,
  ]),
);

/** Frozen 1.37: the not-applied outcome flag, no `opencodeLineHeld`. */
const chatSubscribeServerFrameSchemaV137 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV137,
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarnessV137,
    chatSubscribeTurnStateChangedServerFrameSchemaV134,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessV137,
  ]),
);

/**
 * Frozen 1.38: `opencodeLineHeld`, the queue carries no notification-digest
 * item (`1.39`).
 */
const chatSubscribeServerFrameSchemaV138 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV138,
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarnessV137,
    chatSubscribeTurnStateChangedServerFrameSchemaV134,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessV137,
  ]),
);

/**
 * Frozen 1.39: the notification-digest queue, no steer restart reasons
 * (`1.40`).
 */
const chatSubscribeServerFrameSchemaV139 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139,
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarnessV137,
    chatSubscribeTurnStateChangedServerFrameSchemaV134,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasOpenHarnessV139,
  ]),
);

/**
 * The windowed reader union frozen at `chat.subscribe@1.40`: the union
 * above with the snapshot, the `range` response, the three
 * sender-bearing common frames and the `blockDelta` bound to their
 * open-harness copies. The frames a peer DRIVES through - `turnStateChanged`
 * (the active turn, the fallback tuples) and the snapshot's record head - keep
 * the closed enum; see `open-harness-wire.ts`. Every frame the writer builds
 * on this line is assignable to this type; its client parses with this schema.
 */
export const openChatSubscribeWindowedServerFrameSchemaPreUltracode =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139,
      chatSubscribeSkeletonChunkServerFrameSchemaV119,
      chatSubscribeAccumulatedChangesServerFrameSchema,
      chatSubscribeIndexChangedServerFrameSchema,
      chatSubscribeRangeServerFrameSchemaOpenHarnessV137,
      chatSubscribeTurnStateChangedServerFrameSchemaV134,
      chatSubscribeManagedCommandsChangedServerFrameSchema,
      chatSubscribePortForwardsChangedServerFrameSchema,
      chatSubscribeHeldUpdatesChangedServerFrameSchema,
      chatSubscribeThinkingTokensServerFrameSchema,
      ...chatSubscribeSharedServerFrameSchemasOpenHarnessV140,
    ]),
  );
export type OpenChatSubscribeWindowedServerFrame = z.infer<
  typeof openChatSubscribeWindowedServerFrameSchema
>;

// ─── Frozen `chat.subscribe@1.8` shape (pre-fallback) ─────────────────────
//
// `1.9` is the windowed line as the `v1.3.x` staging builds shipped it:
// Antigravity anchors and delivery placement, no provider fallback. It bound
// the live windowed frames by reference until provider fallback took `1.10`
// above it, and it holds back exactly what `1.10` adds.
//
// The windowed line is the one where "freeze the notice enum" is genuinely
// THREE bindings, not one: message bodies reach a peer on the snapshot's
// tail, on a `range` response, AND on a live `blockDelta` upsert. That is
// round-4 finding F1, and it is why `chatTranscriptWindowSchemaPreFallback` /
// `chatRangeResponseSchemaPreFallback` exist beside the frozen event union
// rather than the upsert being frozen alone. Their frozen `rowContext` keeps
// the Antigravity anchor this line shipped.
//
// `chatRecordSchema` needs no FALLBACK freeze: it is `chatSchema` with
// `messages` and `events` omitted, so no notice kind can reach a `1.9` peer
// through it. It does need the pre-`auto` one, for its settings tuple.
//
// `chat`, `queue` and `pendingApprovals` are the pre-`auto` freezes for the
// same reason the V18 base carries them: `1.9` is pre-auto, and the `auto`
// line (`1.13`) re-widens all three. See `chatSubscribeV113`. Byte-stability
// against what staging shipped is pinned by `chat-schema-checkpoints.test.ts`.
const chatWindowedSnapshotSchemaV19 = lazySchema(() =>
  z.object({
    chat: chatRecordSchemaPreAuto,
    access: chatAccessSchema,
    queue: chatQueueStateSchemaPreShellHostPreAuto,
    runStatus: chatRunStatusSchema,
    activeTurn: chatActiveTurnSchemaPreMidTurnSettings.nullable(),
    pendingApprovals: z.array(chatApprovalStateSchemaPreAuto),
    pendingInterviews: z.array(chatPendingInterviewStateSchema),
    worktreeBinding: worktreeBindingSchema.nullable(),
    missingWorktreePaths: z.array(z.string()),
    pendingFileEditApprovals: z.array(
      chatFileEditApprovalStateSchemaPreCautious,
    ),
    accumulatedFileChangeCount: z.number().int().nonnegative(),
    backgroundItems: z.array(backgroundItemSchemaPreFallbackWait).optional(),
    managedCommands: z.array(managedCommandSchema).default([]),
    heldUpdates: z.array(heldManagedCommandUpdateSchema).default([]),
    turnInProgress: z.boolean().optional(),
    transcriptEpoch: z.number().int().nonnegative(),
    rowCount: z.number().int().nonnegative(),
    indexRevision: z.number().int().nonnegative().nullable(),
    tail: chatTranscriptWindowSchemaPreFallback,
    derived: chatTranscriptDerivedSchemaPreSetupPlacement,
  }),
);

const chatSubscribeServerFrameSchemaV19 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("snapshot"),
      ...textFrameFields,
      ...chatReferenceFields,
      snapshot: chatWindowedSnapshotSchemaV19,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    z.object({
      kind: z.literal("range"),
      ...textFrameFields,
      ...chatReferenceFields,
      range: chatRangeResponseSchemaPreFallback,
    }),
    chatSubscribeTurnStateChangedServerFrameSchemaV17ToV19,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV18,
  ]),
);

// ─── Frozen `chat.subscribe@1.10` shape (pre-`auto`) ──────────────────────
//
// `1.10` is provider fallback as mainline minted it. It bound the live windowed
// frames by reference until the shell host took `1.11`, draft-image bridging
// took `1.12`, and the `auto` permission mode took `1.13` above them. It holds
// back what `1.13` adds: the `auto` member on a queued turn's settings and the
// judge fields on the approval card. Every other arm is the live one - the
// fallback DTOs, the live `range` and `turnStateChanged`, the live
// `blockDelta`.
const chatSubscribeServerFrameSchemaV110 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV110,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    // Pre-shell-host, same reason as `tail` on the snapshot above.
    chatSubscribeRangeServerFrameSchemaPreShellHost,
    chatSubscribeTurnStateChangedServerFrameSchemaPreAuto,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV110,
  ]),
);

// `chat.subscribe@1.11`'s server frames: the shell host is present on the
// snapshot's queue and tail and on a `range` response, while the permission
// mode everywhere is still pre-`auto`.
const chatSubscribeServerFrameSchemaV111 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV111,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreBrowser,
    chatSubscribeTurnStateChangedServerFrameSchemaPreAuto,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV111,
  ]),
);

// `1.12` differs from `1.11` on ONE axis: the ack may carry the draft-image
// cause. Everything else - the windowed snapshot, the pre-`auto` turn state -
// is `1.11`'s, which is why only the shared list is swapped.
const chatSubscribeServerFrameSchemaV112 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV111,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreBrowser,
    chatSubscribeTurnStateChangedServerFrameSchemaPreAuto,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV112,
  ]),
);

// `chat.subscribe@1.13`'s server frames: everything the live line has except
// the port-forward surface - no `portForwardsChanged` arm, no
// `snapshot.portForwards`, and a queue (on the snapshot and on `queueChanged`)
// that cannot carry the port-forward item.
const chatSubscribeServerFrameSchemaV113 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchemaV113,
    }),
    chatSubscribeSkeletonChunkServerFrameSchema,
    chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaPreMessageDelivery,
    chatSubscribeTurnStateChangedServerFrameSchemaV113ToV117,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    ...chatSubscribeSharedServerFrameSchemasV113,
  ]),
);

/**
 * Frozen windowed server frame as `cli-v1.3.0` / `host-v1.3.0` shipped `@1.8`.
 *
 * Against `@1.9`, the difference is delivery placement and the anchor union
 * reachable through `rowContext` on the two arms that carry one: 1.3.0 was cut
 * before Antigravity, so a released `@1.8` peer's `discriminatedUnion` has
 * twenty arms and rejects a frame carrying the twenty-first outright - the
 * whole frame, not the one row.
 *
 * Built from the pre-placement checkpoint (whose message bodies also hold back
 * `@1.10`'s fallback notice kinds and `failure`), overriding the two
 * anchor-bearing arms, plus the turn-state and shared frames `@1.7`-`@1.9`
 * ship. `@1.9` adds Antigravity anchors and delivery placement; `@1.10` adds
 * provider fallback.
 */
export const chatSubscribeWindowedServerFrameSchemaPreAntigravity = lazySchema(
  () =>
    z.discriminatedUnion("kind", [
      chatSubscribeWindowedSnapshotServerFrameSchema.extend({
        snapshot: chatWindowedSnapshotSchemaV18.extend({
          tail: chatTranscriptWindowSchemaV18.extend({
            rowContext: z
              .record(z.string(), transcriptRowContextSchemaPreAntigravity)
              .optional(),
          }),
        }),
      }),
      chatSubscribeSkeletonChunkServerFrameSchema,
      chatSubscribeAccumulatedChangesServerFrameSchemaPreHtml,
      chatSubscribeIndexChangedServerFrameSchema,
      chatSubscribeRangeServerFrameSchema.extend({
        range: chatRangeResponseSchemaV18.extend({
          rowContext: z
            .record(z.string(), transcriptRowContextSchemaPreAntigravity)
            .default({}),
        }),
      }),
      chatSubscribeTurnStateChangedServerFrameSchemaV17ToV19,
      chatSubscribeManagedCommandsChangedServerFrameSchema,
      chatSubscribeHeldUpdatesChangedServerFrameSchema,
      ...chatSubscribeSharedServerFrameSchemasV18,
    ]),
);

/**
 * Ask for a span of bodies.
 *
 * Not an owner action: it carries no `clientActionId` and is never acked,
 * because it is a READ. A viewer scrolling a chat they do not own must be able
 * to hydrate what they are looking at, and routing that through the action
 * machinery would gate it on `canAct` and mint an ack per scroll.
 */
const loadRangeClientFrameSchemaPreHeldRecords = lazySchema(() =>
  z.object({
    kind: z.literal("loadRange"),
    ...textFrameFields,
    ...chatReferenceFields,
    request: chatLoadRangeRequestSchemaPreHeldRecords,
  }),
);

/** The live `loadRange`: `chat.subscribe@1.60` adds the request's `held`. */
const loadRangeClientFrameSchema = lazySchema(() =>
  loadRangeClientFrameSchemaPreHeldRecords.extend({
    request: chatLoadRangeRequestSchemaV178,
  }),
);

/**
 * Re-base from scratch: a fresh bounded snapshot and a fresh skeleton.
 *
 * The client's recovery path for the cases where its own index cannot be
 * trusted — a reconnect, an epoch it never saw the `indexChanged` for, a
 * `reindexed` change. A read, so it is not an owner action either.
 */
const resnapshotClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("resnapshot"),
    ...textFrameFields,
    ...chatReferenceFields,
  }),
);

export const chatSubscribeWindowedClientFrameSchemaV113ToV114 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsPreMessageDelivery,
    loadRangeClientFrameSchemaPreHeldRecords,
    resnapshotClientFrameSchema,
  ]),
);

// The windowed client union of `chat.subscribe@1.15` and `@1.16`: the live
// frames without the sender host. Exported so the host's stream resolver can
// parse those connections against the contract they negotiated.
export const chatSubscribeWindowedClientFrameSchemaV115ToV116 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsPreSentFromHost,
    loadRangeClientFrameSchemaPreHeldRecords,
    resnapshotClientFrameSchema,
  ]),
);

export const chatSubscribeWindowedClientFrameSchemaPreCanvas = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsPreCanvas,
    loadRangeClientFrameSchemaPreHeldRecords,
    resnapshotClientFrameSchema,
  ]),
);

export const chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      ...chatSubscribeClientFrameSchemaOptionsPreSteerRestartConfirm,
      loadRangeClientFrameSchemaPreHeldRecords,
      resnapshotClientFrameSchema,
    ]),
  );

export const chatSubscribeWindowedClientFrameSchemaPreUltracode = lazySchema(
  () =>
    z.discriminatedUnion("kind", [
      ...chatSubscribeClientFrameSchemaOptions,
      loadRangeClientFrameSchemaPreHeldRecords,
      resnapshotClientFrameSchema,
    ]),
);
export type ChatSubscribeWindowedClientFrame = z.infer<
  typeof chatSubscribeWindowedClientFrameSchema
>;

/**
 * The frozen windowed client union for EVERY windowed line below `auto` -
 * today `1.10`, `1.11` and `1.12`.
 *
 * Stated as "every line below" rather than as a list, because the list is the
 * part that has been wrong. Each of those three shared
 * `chatSubscribeWindowedClientFrameSchemaPreUltracode` until the permission mode arrived
 * above it and split them off, and the split is one-directional: every frame
 * here is a strict subset of the live union above, so the resolver's
 * re-parse-through-live normalization stays the no-op its own comment claims.
 *
 * They bind it for one reason, and it is about the CLIENT direction only.
 * `1.11` (main's shell host) widened the server frames; `1.12` (main's
 * hash-only draft images) widened the `actionAck` with a typed refusal
 * `cause`. Neither touched the permission enum. So a settings write or an
 * `activePermissionModeUpdate` saying `auto` accepted on any of them would
 * mint a chat that very line is then refused
 * (`chatSubscribeSupportsPermissionMode`). A line can carry a newer server
 * surface and an older client one; they are separate freezes.
 *
 * Enforcement is two repos wide, and only one side of it can be stated as a
 * list safely. The registry binds this union to each of those minors
 * explicitly. The host used to match them the same way, and that is precisely
 * where it broke: `windowedClientFrameSchemaForVersion`
 * (`chat-stream-resolver.ts`) enumerated `1.10 || 1.11`, so when `auto` moved
 * to `1.13` the newly-pre-auto `1.12` fell through to live and a peer on
 * main's own released line was accepted into a mode its server frames cannot
 * represent - the exact gap that selector exists to close. It now compares
 * against the auto floor instead, so the next line minted below `auto`
 * arrives here with no edit. `1.8`/`1.9` keep their own frozen union ahead of
 * that comparison; those two numbers are released history and cannot move.
 */
export const chatSubscribeWindowedClientFrameSchemaPreAuto = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsPreAuto,
    loadRangeClientFrameSchemaPreHeldRecords,
    resnapshotClientFrameSchema,
  ]),
);

// The frozen `1.8`/`1.9` client union - the pre-fallback action set plus the
// two windowed reads. Declared here rather than beside the frozen server
// bundles above because the two read frames are `const`s declared between the
// two, and a frozen union may not reference them before they initialize.
export const chatSubscribeWindowedClientFrameSchemaV18ToV19 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaV17ToV19Options,
    loadRangeClientFrameSchemaPreHeldRecords,
    resnapshotClientFrameSchema,
  ]),
);

/**
 * The windowed line.
 *
 * **Registered in `hostStreamRpcRegistry`, and that registration IS the
 * switch.** Stream minors are negotiated to the highest the two peers share,
 * so every `1.8`-capable GUI talking to a `1.8`-capable host now lands here;
 * anything older settles on its own minor and is served whole snapshots by the
 * legacy handlers. It was held out of the registry until this contract, the
 * host's windowed producers and the GUI's windowed appliers could land
 * together, because registering it alone would have left both sides
 * negotiating a line neither implements - on the one stream where a broken
 * subscribe means a blank chat.
 */
export const chatSubscribeV18 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 8 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeWindowedServerFrameSchemaPreAntigravity,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV18ToV19,
});

/**
 * The windowed line, with Antigravity session anchors and delivery placement -
 * frozen as the `v1.3.x` staging builds shipped it.
 *
 * `@1.8` shipped in 1.3.0 and is frozen at the twenty-arm anchor union; this
 * is the first minor whose `rowContext` may carry an Antigravity anchor and
 * whose notification blocks carry recorded delivery placement. The windowing
 * design and open request are shared by reference; the server and client
 * frames are the frozen pre-fallback bundles, because provider fallback
 * re-minted above this line at `@1.10` rather than folding into it.
 *
 * Streams have no downgrade bridge, so the host must GATE on the negotiated
 * minor: an `@1.8` subscriber gets rows whose `sessionAnchor` is withheld
 * rather than a frame it cannot decode. That projection is
 * `projectChatHistoryForSchemaVersion` in the internal repo's
 * `traycer-host/src/domain/chat/chat-frame-projection.ts`, applied at
 * `emitWindowedFrameToSubscriber` - the same per-minor discipline
 * `chatSubscribeClientFrameSchemaForVersion` already applies in the client
 * direction.
 *
 * A SECOND, independent gate covers the harness id itself:
 * `HARNESS_MINIMUM_CHAT_SUBSCRIBE_MINOR` refuses to serve an Antigravity CHAT
 * below `1.9` at all. The two are not redundant - that one keys on the chat's
 * harness, this one on an anchor that can appear on a row of a chat the peer
 * can otherwise render.
 */
export const chatSubscribeV19 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 9 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV19,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV18ToV19,
});

// ─── The `chat.subscribe@1.10` contract (provider fallback) ────────────────
//
// `1.9` plus provider fallback. WINDOWED, like `1.8` and unlike everything
// below it: registering a full-snapshot line above the windowed one would
// silently move every up-to-date peer back onto whole-transcript snapshots,
// which is the regression the windowed line exists to remove. So `1.10` binds
// the windowed frames and `chatSubscribeFullSnapshotSchemaVersion` stays at
// `1.7`, exactly as its own doc says it must.
//
// Frozen pre-`auto` since the `auto` permission mode re-minted above it at
// `1.13` - on BOTH directions. The server frames are
// `chatSubscribeServerFrameSchemaV110`; the client frames are
// `chatSubscribeWindowedClientFrameSchemaPreAuto`, because a settings write or
// an `activePermissionModeUpdate` accepted here would mint a chat this very
// line is then refused (`chatSubscribeSupportsPermissionMode`).
//
// What this line adds. Everything in the list below is host-gated so a lower
// peer never observes it; the lease `token` is not, and the paragraph after
// the list states what holds it back instead:
//
//   - the `fallback-wait` background item (a chat parked on a rate-limit
//     reset), which the host degrades OUT of a `≤1.9` peer's
//     `backgroundItems` rather than sending;
//   - the `fallback.holdForChoice` / `fallback.releaseChoice` stream actions,
//     which a `≤1.9` peer cannot dispatch: the host parses each client frame
//     against the union that peer negotiated, where neither exists, and drops
//     it as malformed before any session sees it;
//   - every provider-fallback attribution notice kind (`fallback_applied`,
//     `fallback_returned`, `fallback_return_blocked`, `fallback_wait_resumed`,
//     `fallback_settled`), which `chat-frame-projection.ts` strips for any peer
//     whose negotiated minor does not bind them - on live upserts, on persisted
//     snapshot bodies, and on the windowed tail/range bodies. The strip is
//     written as an allow-list read off the frozen enums, so a kind added after
//     this line was written is covered without editing it;
//   - the `pendingFallback`, `pendingReturn`, `lastFailedAttempt` and
//     `lastFallbackOutcome` DTOs on both snapshot shapes and on
//     `turnStateChanged`, stripped as whole KEYS by the same projection - both
//     funnels, since the windowed snapshot has its own producer.
//
// The grace-hold lease `token` on `actionAck` is NOT stripped: the host puts
// the key on every ack at every minor. A non-null token is minted only by an
// accepted `fallback.holdForChoice`, and that ack - first emission or replay
// to a re-sender - goes only to a connection that sent that frame, which the
// drop above confines to `1.10` and later. Every other ack carries
// `token: null`, and a `≤1.9` decoder drops the key as an unknown member (the
// frozen `actionAck` is built with `lease: {}` and is not strict).
//
// The typed `failure` payload on `error` / `turn.interrupted` and the
// persisted `error` block is held back by every frozen line's SCHEMA
// (`errorBlockSchemaPreFallback`, `runtimeEventSchemaPreFallback`) but is not
// stripped by the host: it is an additive-optional member, so a lower peer's
// deep decoder drops it as an unknown key and the shallow/raw paths carry it
// uninspected. What older lines owe it is tolerance, not stripping.
//
// `profileWalkUnprovable` on a row's `rowContext` is the same shape one level
// down. It is this line's profile attribution refusing a walk, and the frozen
// lines hold it back with their own copy of the row context
// (`transcriptRowContextSchemaPreFallback`), which `@1.8`'s pre-Antigravity
// copy now extends rather than the live schema. The host writes the flag at
// every minor; a `≤1.9` peer drops the key and falls back to its own walk, as
// it did before the flag existed. Byte-stability of those two lines - and of
// this one, since `1.11` took the shell host above it - is pinned by
// `__tests__/chat-schema-checkpoints.test.ts`.
export const chatSubscribeV110 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 10 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV110,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreAuto,
});

/**
 * The shell-host line, from main.
 *
 * `1.11` adds `hostId` on a resume trigger's `managedCommand`
 * (`autonomousResumeTriggerSchema`) and on the queued managed-command item -
 * the host a shell created through a cross-host dial runs on, so the chat's
 * shell chip can open the output window there. Both are nullable and
 * defaulted, and `null` IS the pre-feature semantic, so neither is host-gated:
 * the host writes the key at every minor, a `<=1.10` peer's decoder drops it as
 * an unknown member of a non-strict object, and a `1.11` client reading a
 * `<=1.10` host's frame treats absence as `null`. What older lines owe it is
 * tolerance, not stripping.
 *
 * It became an INTERVENING FROZEN TIER on the merge. It is not the live line
 * any more - `1.13` is - and it is not a pre-shell-host line either, so it
 * aliases neither neighbour: its queue carries the shell host while its
 * permission mode is still pre-`auto`, and its client frames stay
 * `PreAuto` because a settings write accepted here would mint a chat this very
 * line is then refused.
 */
export const chatSubscribeV111 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 11 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV111,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreAuto,
});

/**
 * Main's draft-image line.
 *
 * `1.11` plus draft-image bridging. Two facts ride this one minor, and only the
 * second is a wire change:
 *
 *   - the host materializes hash-only draft images into epic attachments at
 *     send, so a client may send content naming an image by hash with no bytes
 *     attached. Nothing on the wire says so; the MINOR is the signal, which is
 *     why the client gates on its OWN session's negotiated version
 *     (`ChatStreamClient.draftBlobBridgeSupported`) rather than on any frame;
 *   - a rejected `MISSING_ATTACHMENT_BYTES` acknowledgement may carry a typed
 *     `cause` - `unsupported-format`, `too-large` or `not-on-host` - so the
 *     client can act on the refusal instead of parsing the human `reason`.
 *
 * Streams have no registry downgrade bridge, so the `cause` is held back by the
 * host's own projection: `projectChatServerFrameForVersion` applies
 * `projectChatActionAckForVersion`, which strips the key below `1.12`.
 *
 * **Still pre-`auto`.** Main shipped this line knowing nothing of the
 * permission mode, so it binds the pre-`auto` client frame and a server frame
 * that is `1.11`'s with the cause added. That combination is this merge's own
 * tier (`chatSubscribeServerFrameSchemaV112`) - it existed on neither side, and
 * aliasing either neighbour would hand a `1.12` peer a frame it cannot parse.
 */
export const chatSubscribeV112 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 12 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV112,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreAuto,
});

/**
 * The `auto` permission-mode line.
 *
 * `1.13` is the first minor a host may serve an `auto` chat on, and the version
 * the host's floor gate keys off: a chat whose run settings say `auto` is
 * REFUSED to a subscriber below this minor, exactly as an Antigravity chat is
 * refused below `1.9` (`HARNESS_MINIMUM_CHAT_SUBSCRIBE_MINOR` /
 * `CHAT_HARNESS_REQUIRES_NEWER_CLIENT`). Refusal, not projection: a projected
 * `auto_accept_edits` would come straight back as the old client's next
 * whole-tuple settings replace (`chatRunSettingsStrictSchema`'s WYSIWYG note)
 * and silently end auto on a chat the user set to it.
 *
 * Unlike `1.9`, whose delta is one anchor arm, this line's delta is spread
 * across every frame that carries run settings or an approval card - so `1.8`
 * through `1.12` bind a `PreAuto` queue and approval card. `1.13` first carries
 * auto through its own frozen bindings. The freezes compose: `1.8` is pre-Antigravity, pre-fallback,
 * pre-shell-host, pre-draft-cause AND pre-auto; `1.9` drops pre-Antigravity;
 * `1.10` is pre-shell-host, pre-draft-cause and pre-auto; `1.11` is
 * pre-draft-cause and pre-auto; `1.12` is pre-auto alone.
 *
 * **Renumbered four times** - from `1.10` when main took that minor for
 * provider fallback, from `1.11` when main took THAT one for the shell host,
 * and from `1.12` when main took it for draft-image bridging. The lesson is in
 * the pattern rather than any one move: a long-lived branch does not own an
 * unreleased minor, so nothing may derive this number by counting. Read it off
 * the contract.
 */
export const chatSubscribeV113 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 13 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV113,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV113ToV114,
});

/**
 * The port-forward line.
 *
 * `1.14` adds one surface, in three places that arrive together or not at all:
 * `snapshot.portForwards`, the whole-set `portForwardsChanged` frame, and the
 * `port-forward` queue item that carries a forward's one notification (it went
 * `interrupted`) into its agent's chat.
 *
 * PROJECTION, not refusal - the opposite call from `1.13`, for the opposite
 * reason. Nothing a `1.13` peer sends back can undo a forward: the row is
 * read-only on this stream and the queue item is host-authored, so an older
 * app simply does not see forwards, and the host's per-minor projection drops
 * the frame, strips the snapshot field and omits the item from the queue and
 * from the queue events. The wake still opens its turn; the old app just shows
 * no chip for it while it waits.
 *
 * The client frames are `1.13`'s, unchanged: a forward is stopped over
 * `portForward.stop`, not over this stream.
 */
export const chatSubscribeV114 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 14 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV114,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV113ToV114,
});

/**
 * Accepted conversation messages retain explicit execution state on the host.
 *
 * Frozen at the pre-tier approval card since `1.16` opened above it
 * (`chatSubscribeServerFrameSchemaV115`), and at the pre-sender-host client
 * frames and queue item since `1.17` did. Its client frames are `1.16`'s,
 * unchanged.
 */
export const chatSubscribeV115 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 15 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV115,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV115ToV116,
});

/**
 * The approval-tier line.
 *
 * `1.16` adds one optional key: `tier` on the approval card's judge reason
 * (`chatApprovalReasonSchema`), on the snapshot's `pendingApprovals` and on
 * the approval frames. It says which tier of the judge's policy sent the call
 * to a person, so the card can say why without a client-side copy of the host's
 * rules.
 *
 * TOLERANCE, not projection. The key is `.nullable().default(null)` inside a
 * non-strict object, so the host writes it at every minor: a `<=1.15` peer's
 * decoder drops it as an unknown member, and a `1.16` client reading a
 * `<=1.15` host's frame fills `null`, which renders no tier line. Nothing is
 * withheld and nothing is refused.
 *
 * A new minor although `1.15` is unreleased, because the minor is what tells
 * a client whether the key can be present. The client frames are `1.15`'s,
 * unchanged: the tier is host-authored.
 *
 * Frozen at the pre-sender-host client frames and queue item since `1.17`
 * opened above it, and at the pre-parity approval cards, events and
 * `turnStateChanged` since `1.20` did (`chatSubscribeServerFrameSchemaV116`).
 */
export const chatSubscribeV116 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 16 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV116,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV115ToV116,
});

/**
 * The sender-host line.
 *
 * `1.17` adds one optional key, `sentFromHostId`, in three places: on the
 * `send` and `editUserMessage` client frames (`sentFromHostIdFrameField`, the
 * app's LOCAL host at send time, stamped like `accountContext`), and on the
 * queued prompt item the host echoes back, so a queued send is placed by
 * where it was SENT from rather than where the queue drained. It decides
 * where a routed browser realm born on that turn is placed, and nothing else.
 *
 * TOLERANCE, not projection, in both directions. The key is
 * `.nullable().default(null)` inside a non-strict object: a `<=1.16` client's
 * frames have no such key and are normalized up through the live schema,
 * which fills `null` (no machine named, so the realm is placed by the other
 * rules); a `<=1.16` client's decoder drops the queue item's key as an
 * unknown member; a `1.17` client reading a `<=1.16` host's item fills
 * `null`. Nothing is withheld and nothing is refused.
 *
 * A new minor although `1.16` is unreleased, because the minor is what tells
 * a peer whether the key can be present - and because the checkpoint gate
 * freezes every line but the newest, so adding the key to `1.13`–`1.16` in
 * place moved their captured surfaces.
 *
 * Frozen at the pre-`pausedReason` queue and the pre-receipt message bodies
 * since `1.18` opened above it, and at the pre-parity approval cards, events
 * and `turnStateChanged` since `1.20` did
 * (`chatSubscribeServerFrameSchemaV117`). Its client frames are the live ones:
 * no later line changes a client frame (`1.19`'s resume claim rides the open
 * request, and this line keeps the pre-claim one).
 */
export const chatSubscribeV117 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 17 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV117,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The model-routing line.
 *
 * `1.18` adds three optional keys, and deliberately no union member:
 *
 *   - `receipt` on a provider notice's metadata
 *     (`providerNoticeMetadataSchema`): the structured account of a traversal
 *     that ended - the rendered cause and one row per hop - carried on the one
 *     `fallback_settled` notice a failure settlement writes. Every superseded
 *     `fallback_settled` notice carries `null` and every other notice `null`
 *     or nothing, which is what lets the settled card key on the receipt
 *     rather than the kind;
 *   - `pausedReason` on the queue (`chatQueueStateSchemaPreCanvas`): why the host paused
 *     it, as an open string, so a client stops inferring "paused after an
 *     error" from state that cannot tell it from a hand pause;
 *   - `waitResumesAt` on the failed attempt (`lastFailedAttemptSchemaPreUltracode`): when
 *     the card's wait would resume, the host's deadline rather than the
 *     provider's boundary, so the card offers the time the press arms.
 *
 * What an old DECODER tolerates: all three keys. Each is
 * `.nullable().optional()` inside a non-strict object, so a `<=1.17` peer's
 * decoder - the frozen `1.13`-`1.17` schemas, which hold none of them, and for
 * `waitResumesAt` the `1.10`-`1.12` ones as well - drops a key it does not
 * know as an unknown member and keeps the row, the queue and the card. A new
 * notice KIND or metadata ARM would instead fail an old peer's whole row,
 * which is why neither is used.
 *
 * What the PRODUCER sends differs by key. `receipt` and `pausedReason` are
 * written at every minor and nothing projects them away, so that tolerance is
 * what a `<=1.17` peer actually exercises: the settled notice degrades to the
 * divider it rendered before, the pill to the generic one. `waitResumesAt` is
 * sent from `1.18` only - the host's per-line projection withholds it below
 * that minor, by name - so a `<=1.17` peer of a current host never receives
 * it and keeps the wait button on the provider's boundary; its decoder's
 * tolerance covers only a producer that did send it.
 *
 * A `1.18` client reading a `<=1.17` host's frame sees the keys absent:
 * `receipt` and `pausedReason` it reads as `null`, and a missing
 * `waitResumesAt` sends the card back to `failure.resetsAt`.
 *
 * Optional rather than defaulted for the `turnProfile` reason (see the keys'
 * own comments): absence means "not recorded", and a defaulted key would be
 * required on every object literal of its type.
 *
 * The client frames are `1.17`'s, unchanged.
 *
 * Frozen at the pre-resume skeleton chunk since `1.19` opened above it, and at
 * the pre-parity approval cards, events and `turnStateChanged` since `1.20`
 * did (`chatSubscribeServerFrameSchemaV118`).
 */
export const chatSubscribeV118 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 18 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV118,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * Main's model-routing `1.18` plus a resume claim and confirmed prefix.
 *
 * Frozen at the pre-parity approval cards, events and `turnStateChanged`
 * since `1.20` opened above it (`chatSubscribeServerFrameSchemaV119`).
 */
export const chatSubscribeV119 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 19 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV119,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The Claude-parity line.
 *
 * `1.20` adds six host-authored surfaces, every one of them live-only state -
 * nothing here is persisted, published or written to a chat-sync record:
 *
 *   - `suggestedPrompt` on the snapshot and on `turnStateChanged` (current
 *     hosts never set it - see `chatSuggestedPromptSchema`);
 *   - `thinkingTokensEstimate` on the snapshot, and the light `thinkingTokens`
 *     frame that updates it;
 *   - the `cron` background-item kind, which has no `scheduledFor` and no stop
 *     affordance;
 *   - `displayFacts` and `cautious` on the approval card, on the
 *     `approval.requested` runtime event (and on the host-internal
 *     `RuntimeApprovalRequest`);
 *   - `ruleForced` on the `approval.requested` runtime event only.
 *
 * PROJECTION, not tolerance - the opposite call from `1.16`'s `tier` and
 * `1.17`'s `sentFromHostId`. Each key is deleted by name for every peer below
 * `1.20`, the frame is dropped whole and a cron item is omitted from
 * `backgroundItems` (`chat-frame-projection.ts`, one `chatSubscribeSupports…`
 * predicate per surface). A new enum value and a new frame kind would fail an
 * older peer's closed decoder outright, so those two could not be tolerated
 * anyway; the keys are stripped as well, for the reason `1.10`'s fallback DTOs
 * are - a card's worth of state sent to a peer that cannot render it is bytes
 * for nothing, and a decoder's leniency is how a field ends up load-bearing on
 * a line that never agreed to carry it.
 *
 * It also carries one behaviour with no schema change: a subagent's `text` and
 * `reasoning` blocks may now be emitted parented under its card. A peer below
 * `1.20` would render them flat, in the parent agent's voice, so the host's
 * `< 1.20` projection tier blanks them in place for it rather than dropping
 * them - dropping would renumber the rows that peer plans for itself.
 *
 * Opened above `1.19`: `main` took `1.17` for the sender-host line, `1.18` for
 * the model-routing line and `1.19` for skeleton resume while this line was in
 * flight under each of those numbers in turn - a long-lived branch does not
 * own an unreleased minor. It inherits `1.19`'s open request (the resume
 * claim) and its `retainedRows` chunk; the client frames are `1.17`'s,
 * unchanged: everything above is host-authored.
 */
export const chatSubscribeV120 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 20 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV120,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The first line that may carry a harness added after 1.5.0 (Command Code is
 * the first).
 *
 * `1.21` adds no key, no frame and no enum value of its own. Every shape is
 * `1.20`'s; what differs is which harnesses those shapes may name, and one
 * binding says so in the schema: a row's `rowContext.sessionAnchor`, on the
 * snapshot's tail and on a `range` response, takes the live anchor union here
 * and the 1.5.0 one on `1.9`-`1.20`.
 *
 * The rest of the harness axis is held by the host, as it was for Reasonix
 * (`1.7`) and Antigravity (`1.9`): a chat whose harness a line cannot name is
 * REFUSED to a subscriber below this minor rather than projected
 * (`minimumChatSubscribeMinorForHarness`), and a row context naming such an
 * anchor inside an otherwise servable chat has the anchor withheld.
 *
 * The open request and the client frames are `1.20`'s, unchanged.
 *
 * Frozen at the pre-MCP-App message bodies since `1.23` opened above it
 * (`chatSubscribeServerFrameSchemaV121`).
 */
export const chatSubscribeV121 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 21 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV121,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The open-harness-id line: the first on which a client is refused a chat
 * only for a harness it would have to DRIVE, never for one it merely heard
 * from.
 *
 * `1.22` adds no key and no frame. Every leaf a chat names a harness through
 * without the peer acting on it - a user row's or queued prompt's agent
 * `sender`, an assistant row's `sender`, a steer block's `sender`, an event's
 * `actor`, a provider notice, a plan block and its source, and the
 * `session.created` / `session.resumed` / `plan.*` / `provider_notice.upsert` /
 * `steer.submitted` runtime events - takes an open string here
 * (`open-harness-wire.ts`), where `1.0`-`1.21` take the closed enum. The host's
 * per-harness floor therefore binds a `1.22` peer only through the carriers it
 * drives (the chat's settings, its session chains, the active turn, a queued
 * prompt's settings), and a row's session anchor it cannot decode is withheld,
 * never floored: a Claude chat that received one reply from an agent on a
 * harness this peer's enum ends before now opens here. The protocol's twin of
 * that floor is `CHAT_SUBSCRIBE_OPEN_HARNESS_MINOR` in `chat-frame-compat.ts`.
 *
 * The open request and the client frames are `1.21`'s, unchanged: a client
 * still cannot WRITE a harness id the host does not know.
 */
export const chatSubscribeV122 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 22 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV122,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The MCP App line. 1.23 adds `mcpApp` to tool-call blocks and completed
 * events, with no new frame, union member or enum value.
 *
 * Older lines bind the hand-frozen `toolCallBlockSchemaPreMcpApp` and
 * `toolCallCompletedEventSchemaPreMcpApp` on every body channel. The host
 * projects the stamp away below 1.23, leaving the plain tool row.
 *
 * The block defaults to null; the event field is optional so a completion
 * without a stamp does not erase an earlier one. Open requests and client
 * frames are unchanged from 1.22.
 */
export const chatSubscribeV123 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 23 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV123,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * `1.24` adds one key and no frame, union member or enum value:
 * `scheduledFor` on a cron background item. It is nullable and defaulted, so
 * a new client can read an older host's schedule-only row. The host projects
 * the key away for every peer on `1.20`–`1.23` and omits the cron item below
 * `1.20`, as before. The open request and client frames are unchanged.
 */
export const chatSubscribeV124 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 24 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV124,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The bot-conversation line (Tracy Bots).
 *
 * `1.25` adds one key and one union member, no frame and no enum value:
 * `conversationRequest` on a user row (`conversationRequestSchema`) - the
 * request a human's message in a bot conversation opened, and whether the
 * bot's trunk has resolved it - and the `conversation-message` queue item
 * (`chatQueuedConversationMessageItemSchema`), one such message waiting on
 * the TRUNK chat's queue to reach the bot.
 *
 * Two different compatibility postures, one per addition, each the posture its
 * nearest precedent took:
 *
 * - The row key is TOLERANCE, like `1.18`'s `pausedReason`: optional in a
 *   non-strict object, bound off every line below `1.25` through the
 *   hand-frozen `userMessageSchemaPreConversation` /
 *   `openUserMessageSchemaPreConversation`, and stripped on decode by a peer
 *   on one of them, which renders the row as the plain user message it is.
 *   The host withholds nothing.
 * - The queue item is PROJECTION, like `1.14`'s port-forward item: every line
 *   below `1.25` binds a hand-frozen three-arm queue union, and the host OMITS
 *   the item - from the queue and from the queue events alike - for every
 *   peer below `1.25` (`chat-frame-projection.ts`), since there is no sibling
 *   shape to degrade it into.
 *
 * The open request and the client frames are `1.24`'s, unchanged. Frozen at
 * the four-arm queue since `1.26` opened above it.
 */
export const chatSubscribeV125 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 25 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV125,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The task check-in line (Tracy Bots).
 *
 * `1.26` adds one union member and no key, frame or enum value: the
 * `task-checkin` queue item (`chatQueuedTaskCheckinItemSchema`), a report on
 * the tasks a bot tracks waiting on the TRUNK chat's queue to reach the bot.
 * The host composes it at dispatch from its own records, so the item carries
 * no task ids and several due check-ins coalesce into the one item.
 *
 * PROJECTION, like `1.25`'s conversation-message item and `1.14`'s
 * port-forward item: `1.25` binds the hand-frozen four-arm open queue
 * (`openChatQueueStateSchemaPreTaskCheckin`), every older line its own
 * freeze, and the host OMITS the item - from the queue and from the queue
 * events alike - for every peer below `1.26` (`chat-frame-projection.ts`),
 * since there is no sibling shape to degrade it into.
 *
 * The open request and the client frames are `1.25`'s, unchanged. Frozen at
 * the five-arm queue since `1.27` opened above it.
 */
export const chatSubscribeV126 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 26 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV126,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The task-overdue line (Tracy Bots T14).
 *
 * `1.27` adds one union member and no key, frame or enum value: the
 * `task-overdue` queue item (`chatQueuedTaskOverdueItemSchema`), the nudge
 * that a tracked task's periodic check-in is a whole period late, waiting on
 * the TRUNK chat's queue to reach the bot. The host reads the overdue set
 * from the bot's cloud row at dispatch, so the item carries no task ids and
 * every task found overdue while it waits rides the one item.
 *
 * PROJECTION, like `1.26`'s task-checkin item: `1.26` binds the hand-frozen
 * five-arm open queue (`openChatQueueStateSchemaPreTaskOverdue`), every older
 * line its own freeze, and the host OMITS the item - from the queue and from
 * the queue events alike - for every peer below `1.27`
 * (`chat-frame-projection.ts`), since there is no sibling shape to degrade
 * it into.
 *
 * The open request and the client frames are `1.26`'s, unchanged. Frozen at
 * the pre-sign-in-park queue since `1.28` opened above it.
 */
export const chatSubscribeV127 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 27 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV127,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/**
 * The sign-in park line.
 *
 * `1.28` adds one optional key and no frame, union member or enum value:
 * `signInParked` on the queued prompt item. The host sets it on an agent's
 * prompt it holds because the prompt's provider was signed out when it came
 * due; the prompt runs when the sign-in returns. It is the one agent-sent
 * item a person may cancel, and the key is what tells the GUI to offer that.
 *
 * TOLERANCE, not projection, like `1.17`'s `sentFromHostId` on the same item:
 * an optional key inside a non-strict object. Every line from `1.17` through
 * `1.27` binds the hand-frozen `chatQueuedPromptItemSchemaPreSignInParked`
 * (its open twin from `1.22`), so a peer on one of them drops the key as an
 * unknown member and shows the prompt as it always did, with no cancel. A
 * `1.28` client reading an older host's item finds no key and reads it as
 * false. Nothing is withheld and nothing is refused.
 *
 * The open request and the client frames are `1.27`'s, unchanged. Frozen at
 * the four markdown kinds since `1.30` opened above it.
 */
export const chatSubscribeV128 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 28 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV128,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/** 1.29 adds agentMessageDelivery; 1.28 and earlier strip it. */
export const chatSubscribeV129 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 29 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV129,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/** 1.30 carries HTML, canvas and file operation kinds. */
export const chatSubscribeV130 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 30 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV130,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/** 1.31 stamps the manifest rendered by an inline HTML artifact. */
export const chatSubscribeV131 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 31 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV131,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreCanvas,
});

/** 1.32 carries canvas annotations, including selections with no crop. */
export const chatSubscribeV132 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 32 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV132,
  clientFrameSchema:
    chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm,
});

/** 1.33 carries all seven artifact kinds in accumulated-change tags. */
export const chatSubscribeV133 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 33 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV133,
  clientFrameSchema:
    chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm,
});

/**
 * `1.34` carries queue admission and licenses `activeTurn.status: "starting"`
 * during activation, before the provider turn exists. Hosts emit the bit and
 * the activation projection only to subscribers negotiated on this minor.
 * Absent `sendWouldQueue` means an older host; clients approximate locally.
 */
export const chatSubscribeV134 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 34 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV134,
  clientFrameSchema:
    chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm,
});

/**
 * The memory-curation line (Tracy Bots T44b).
 *
 * `1.35` adds one union member and no key, frame or enum value: the
 * `memory-curation` queue item (`chatQueuedMemoryCurationItemSchema`), the
 * ask that the environment's main bot curate the shared memory tag that
 * passed its ceiling, waiting on the main bot's TRUNK chat's queue. The host
 * reads the usage from the environment room at dispatch, so the item carries
 * no content.
 *
 * PROJECTION, like `1.27`'s task-overdue item: `1.32` through `1.34` bind the
 * hand-frozen six-arm open queue (`openChatQueueStateSchemaPreMemoryCuration`),
 * every older line its own freeze, and the host OMITS the item - from the
 * queue and from the queue events alike - for every peer below `1.35`, since
 * there is no sibling shape to degrade it into.
 *
 * The open request and the client frames are `1.34`'s, unchanged.
 */
export const chatSubscribeV135 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 35 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV119,
  serverFrameSchema: chatSubscribeServerFrameSchemaV135,
  clientFrameSchema:
    chatSubscribeWindowedClientFrameSchemaPreSteerRestartConfirm,
});

/**
 * 1.36 has 1.35's frames. It ships with `providers.list@10.6`, so a send on
 * it comes from a client that shows both Managed OpenCode rows, and a plain
 * Managed selection there means OpenCode 2.
 */
export const chatSubscribeV136 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 36 } as const,
  openRequestSchema: chatSubscribeV135.openRequestSchema,
  serverFrameSchema: chatSubscribeV135.serverFrameSchema,
  clientFrameSchema: chatSubscribeV135.clientFrameSchema,
});

/** 1.37 distinguishes an unsuccessful compaction that was not applied. */
export const chatSubscribeV137 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 37 } as const,
  openRequestSchema: chatSubscribeV136.openRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV137,
  clientFrameSchema: chatSubscribeV136.clientFrameSchema,
});

/**
 * 1.38 adds `opencodeLineHeld` to the snapshot: why a chat stays on its
 * recorded OpenCode line although the saved selection names the other one.
 * Optional, and stripped by name below `1.38`, where absent reads as "not
 * held", which is also all an older host can say.
 */
export const chatSubscribeV138 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 38 } as const,
  openRequestSchema: chatSubscribeV137.openRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV138,
  clientFrameSchema: chatSubscribeV137.clientFrameSchema,
});

/**
 * The notification-digest line (Tracy Bots T84).
 *
 * `1.39` adds one union member and no key, frame or enum value: the
 * `notification-digest` queue item (`chatQueuedNotificationDigestItemSchema`),
 * a bounded digest of the person's notification feed waiting on the queue of
 * the personal bot chat that subscribed to it. It carries its rows, composed
 * when the host queues it.
 *
 * PROJECTION, like `1.35`'s memory-curation item: `1.35` through `1.38` bind
 * the hand-frozen seven-arm open queue
 * (`openChatQueueStateSchemaPreNotificationDigest`), every older line its own
 * freeze, and the host OMITS the item - from the queue and from the queue
 * events alike - for every peer below `1.39`, since there is no sibling shape
 * to degrade it into.
 *
 * The open request and the client frames are `1.38`'s, unchanged.
 */
export const chatSubscribeV139 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 39 } as const,
  openRequestSchema: chatSubscribeV138.openRequestSchema,
  serverFrameSchema: chatSubscribeServerFrameSchemaV139,
  clientFrameSchema: chatSubscribeV138.clientFrameSchema,
});

/**
 * 1.40: a queued steer that would end the running turn needs the person's
 * confirmation. `queueSteerNow` carries `restartConfirmed`; the host refuses
 * an unconfirmed restart with `QUEUE_STEER_RESTART_UNCONFIRMED` and every
 * cause in `steerRestartReasons` on the rejected ack, and stages nothing. A
 * peer below 1.40 cannot confirm a restart, and the host strips the reasons
 * from its acks. Payloads the running session admits steer without adding a
 * restart cause. Unsupported commands and skills fall back to the next turn;
 * an unsupported image requires confirmation before a restart. Independent
 * settings changes still require confirmation.
 */
export const chatSubscribeV140 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 40 } as const,
  openRequestSchema: chatSubscribeV139.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaPreUltracode,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreUltracode,
});

/**
 * The workspace choice a queued prompt carries of its own
 * (`chat.subscribe@1.47`), so a client can show it while that row is edited.
 * Spelled `.optional()` for the reason `signInParked` is: the item is built as
 * an object literal across the host, the GUI and their suites. Null or absent
 * reads as "no choice of its own". The host strips it below 1.47
 * (`CHAT_SUBSCRIBE_QUEUED_WORKTREE_INTENT_MINOR`), and `1.46` and every older
 * line bind a prompt item without it.
 */
const queuedPromptWorktreeIntentFields = {
  worktreeIntent: lazySchema(() => worktreeIntentSchema.nullable().optional()),
};

/**
 * `chat.subscribe@1.71`: the queued prompt's words were spoken on a call, so
 * the user row its turn writes says so too. `1.70` and every older line bind a
 * prompt item without it (`CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR`).
 */
const queuedPromptSpokenFields = {
  spoken: lazySchema(() => z.literal(true).optional()),
};

// 1.41 carries the per-chat request. Earlier lines keep settings, queues,
// fallback views and message tails exactly as their contracts defined them.
// 1.43 adds the `slack` user payload to the live prompt item; the open queue
// of 1.42 and below is frozen without it.
export const chatQueuedPromptItemSchema = lazySchema(() =>
  chatQueuedPromptItemSchemaPreUltracode.extend({
    settings: chatRunSettingsSchema,
    message: userMessagePayloadSchema,
    ...queuedPromptWorktreeIntentFields,
    ...queuedPromptSpokenFields,
  }),
);
const openChatQueuedPromptItemSchemaPreSlack = lazySchema(() =>
  openChatQueuedPromptItemSchemaPreUltracode.extend({
    settings: chatRunSettingsSchemaPreProfileBinding,
  }),
);
/**
 * The open prompt item `chat.subscribe@1.44` through `1.46` ship, and `1.43`
 * re-binds to the pre-profile settings: no `worktreeIntent`.
 */
const openChatQueuedPromptItemSchemaPreQueuedWorktreeIntent = lazySchema(() =>
  openChatQueuedPromptItemSchemaPreSlack.extend({
    settings: chatRunSettingsSchema,
    message: userMessagePayloadSchemaPreExternal,
  }),
);
/** The open prompt item `chat.subscribe` lines through `1.70` ship: no `spoken`. */
const openChatQueuedPromptItemSchemaPreSpoken = lazySchema(() =>
  openChatQueuedPromptItemSchemaPreQueuedWorktreeIntent.extend({
    ...queuedPromptWorktreeIntentFields,
    message: userMessagePayloadSchema,
  }),
);
export const openChatQueuedPromptItemSchema = lazySchema(() =>
  openChatQueuedPromptItemSchemaPreSpoken.extend(queuedPromptSpokenFields),
);
const openChatQueuedPromptItemSchemaPreExternal = lazySchema(() =>
  openChatQueuedPromptItemSchemaPreQueuedWorktreeIntent.extend(
    queuedPromptWorktreeIntentFields,
  ),
);
export const chatQueuedItemSchema = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    chatQueuedPromptItemSchema,
  ]),
);
const openChatQueuedItemSchemaPreSlack = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    openChatQueuedPromptItemSchemaPreSlack,
  ]),
);
const openChatQueuedItemSchemaPreQueuedWorktreeIntent = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    openChatQueuedPromptItemSchemaPreQueuedWorktreeIntent,
  ]),
);
const openChatQueuedItemSchemaPreSpoken = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    openChatQueuedPromptItemSchemaPreSpoken,
  ]),
);
export const openChatQueuedItemSchema = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    openChatQueuedPromptItemSchema,
  ]),
);
const openChatQueuedItemSchemaPreExternal = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    openChatQueuedPromptItemSchemaPreExternal,
  ]),
);
export const chatQueueStateSchema = lazySchema(() =>
  chatQueueStateSchemaPreUltracode.extend({
    items: z.array(chatQueuedItemSchema),
  }),
);
/** The open queue `chat.subscribe` lines through `1.42` ship: prompt items without the `slack` payload. */
const openChatQueueStateSchemaPreSlack = lazySchema(() =>
  openChatQueueStateSchemaPreUltracode.extend({
    items: z.array(openChatQueuedItemSchemaPreSlack),
  }),
);
/** The open queue `chat.subscribe@1.44` through `1.46` ship: prompt items without `worktreeIntent`. */
const openChatQueueStateSchemaPreQueuedWorktreeIntent = lazySchema(() =>
  openChatQueueStateSchemaPreUltracode.extend({
    items: z.array(openChatQueuedItemSchemaPreQueuedWorktreeIntent),
  }),
);
/** The open queue `chat.subscribe` lines through `1.70` ship: prompt items without `spoken`. */
const openChatQueueStateSchemaPreSpoken = lazySchema(() =>
  openChatQueueStateSchemaPreUltracode.extend({
    items: z.array(openChatQueuedItemSchemaPreSpoken),
  }),
);
export const openChatQueueStateSchema = lazySchema(() =>
  openChatQueueStateSchemaPreUltracode.extend({
    items: z.array(openChatQueuedItemSchema),
  }),
);
const openChatQueueStateSchemaPreExternal = lazySchema(() =>
  openChatQueueStateSchemaPreUltracode.extend({
    items: z.array(openChatQueuedItemSchemaPreExternal),
  }),
);
const openChatQueuedPromptItemSchemaPreProfileBinding = lazySchema(() =>
  openChatQueuedPromptItemSchemaPreQueuedWorktreeIntent.extend({
    settings: chatRunSettingsSchemaPreProfileBinding,
  }),
);
const openChatQueuedItemSchemaPreProfileBinding = lazySchema(() =>
  z.union([
    chatQueuedManagedCommandItemSchema,
    chatQueuedPortForwardItemSchema,
    chatQueuedConversationMessageItemSchema,
    chatQueuedTaskCheckinItemSchema,
    chatQueuedTaskOverdueItemSchema,
    chatQueuedMemoryCurationItemSchema,
    chatQueuedNotificationDigestItemSchema,
    openChatQueuedPromptItemSchemaPreProfileBinding,
  ]),
);
const openChatQueueStateSchemaPreProfileBinding = lazySchema(() =>
  openChatQueueStateSchema.extend({
    items: z.array(openChatQueuedItemSchemaPreProfileBinding),
  }),
);

export const fallbackImpendingActionSchema = lazySchema(() =>
  fallbackImpendingActionSchemaPreUltracode.extend({
    target: chatRunSettingsSchema.nullable(),
  }),
);
export const pendingFallbackSchema = lazySchema(() =>
  pendingFallbackSchemaPreUltracode.extend({
    failedTuple: chatRunSettingsSchema,
    targetTuple: chatRunSettingsSchema.nullable(),
    impendingAction: fallbackImpendingActionSchema.nullable(),
  }),
);
export const pendingReturnSchema = lazySchema(() =>
  pendingReturnSchemaPreUltracode.extend({
    preferredTuple: chatRunSettingsSchema,
    fallbackTuple: chatRunSettingsSchema,
  }),
);
export const lastFailedAttemptSchema = lazySchema(() =>
  lastFailedAttemptSchemaPreUltracode.extend({
    failedTuple: chatRunSettingsSchema.nullable(),
  }),
);
const ultracodeFallbackFields = {
  pendingFallback: lazySchema(() => pendingFallbackSchema.optional()),
  pendingReturn: lazySchema(() => pendingReturnSchema.optional()),
  lastFailedAttempt: lazySchema(() => lastFailedAttemptSchema.optional()),
};
const fallbackImpendingActionSchemaPreProfileBinding = lazySchema(() =>
  fallbackImpendingActionSchemaPreUltracode.extend({
    target: chatRunSettingsSchemaPreProfileBinding.nullable(),
  }),
);
const pendingFallbackSchemaPreProfileBinding = lazySchema(() =>
  pendingFallbackSchemaPreUltracode.extend({
    failedTuple: chatRunSettingsSchemaPreProfileBinding,
    targetTuple: chatRunSettingsSchemaPreProfileBinding.nullable(),
    impendingAction: fallbackImpendingActionSchemaPreProfileBinding.nullable(),
  }),
);
const pendingReturnSchemaPreProfileBinding = lazySchema(() =>
  pendingReturnSchemaPreUltracode.extend({
    preferredTuple: chatRunSettingsSchemaPreProfileBinding,
    fallbackTuple: chatRunSettingsSchemaPreProfileBinding,
  }),
);
const lastFailedAttemptSchemaPreProfileBinding = lazySchema(() =>
  lastFailedAttemptSchemaPreUltracode.extend({
    failedTuple: chatRunSettingsSchemaPreProfileBinding.nullable(),
  }),
);
const fallbackFieldsPreProfileBinding = {
  pendingFallback: lazySchema(() =>
    pendingFallbackSchemaPreProfileBinding.optional(),
  ),
  pendingReturn: lazySchema(() =>
    pendingReturnSchemaPreProfileBinding.optional(),
  ),
  lastFailedAttempt: lazySchema(() =>
    lastFailedAttemptSchemaPreProfileBinding.optional(),
  ),
};
// The delivery with its worktree obligation (`chat.subscribe@1.42`).
const deliveryWorktreeIntentFields = {
  messageDelivery: lazySchema(() =>
    chatMessageDeliverySchemaV142.nullable().optional(),
  ),
};
// The delivery with its sender (`chat.subscribe@1.69`).
const deliverySenderFieldsV169 = {
  messageDelivery: lazySchema(() =>
    chatMessageDeliverySchemaV169.nullable().optional(),
  ),
};

// The registered 1.46 and 1.47 lines retain their original optional field.
const chatAccountWaitSchemaV146 = lazySchema(() =>
  z.object({
    reason: z.enum(["needs-sign-in", "removed", "waiting-for-traycer"]),
    source: z
      .object({
        providerId: z.string().min(1),
        profileId: z.string().min(1),
      })
      .nullable(),
  }),
);
const accountWaitFieldsV146 = {
  accountWait: lazySchema(() =>
    chatAccountWaitSchemaV146.nullable().optional().catch(null),
  ),
};

/**
 * The chat's own host's answer to a person's write: the code and sentence the
 * chat stream's ack carries when it refuses one (an agent's chat, or an old
 * chat being updated or not checked). `code` is an open string.
 */
export const chatPersonWriteRefusalSchema = lazySchema(() =>
  z.object({
    code: z.string().min(1),
    reason: z.string().min(1),
  }),
);
export type ChatPersonWriteRefusal = z.infer<
  typeof chatPersonWriteRefusalSchema
>;

/**
 * `chat.subscribe@1.52`: the snapshot states the chat's committed kind
 * (`null`: none stated) and the host's answer to a person's write (`null`:
 * accepted), read the way the host's own gate reads it. Absent means the host
 * does not say: an older host, or a line below 1.52. A reader takes that as
 * unknown, never as open, so a value it cannot read decodes as absent too,
 * never as `null`.
 */
const personWriteFieldsV152 = {
  chatKind: lazySchema(() =>
    chatKindSchema.nullable().optional().catch(undefined),
  ),
  personWriteRefusal: lazySchema(() =>
    chatPersonWriteRefusalSchema.nullable().optional().catch(undefined),
  ),
};

/** A turn is waiting for its previous run to retire. */
export const chatRetirementHoldSchema = lazySchema(() =>
  z.object({ kind: z.literal("previous_run") }),
);
export type ChatRetirementHold = z.infer<typeof chatRetirementHoldSchema>;
const retirementHoldFieldsV155 = {
  retirementHold: lazySchema(() =>
    chatRetirementHoldSchema.nullable().optional(),
  ),
};

/**
 * `chat.subscribe@1.52`: the snapshot's `chatKind` and `personWriteRefusal`
 * changed. Sent to a subscriber only when they differ from what it was last
 * sent; never below 1.52 (dropped there, not a floor).
 */
const chatSubscribePersonWriteChangedServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("personWriteChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    chatKind: chatKindSchema.nullable(),
    personWriteRefusal: chatPersonWriteRefusalSchema.nullable(),
  }),
);

const accessPublicationFieldsOptionalV163 = {
  chatRole: lazySchema(() => chatRoleFactSchema.optional()),
  accessVerdict: lazySchema(() => chatAccessVerdictSchema.optional()),
  publication: lazySchema(() => chatPublicationFactSchema.optional()),
};
const accessPublicationFieldsRequiredV163 = {
  chatRole: chatRoleFactSchema,
  accessVerdict: chatAccessVerdictSchema,
  publication: chatPublicationFactSchema,
};

/**
 * `chat.subscribe@1.64`: the snapshot carries the chat's revisioned live
 * history fact (`history: { value, revision }`) when the chat has a committed
 * kind. Absent on an uncommitted-kind chat, an older host, or a line below
 * 1.64; `chatHistoryChanged` restates it on every transition.
 */
/** `1.65`: the active turn with the settings it switches mid-turn. */
const activeTurnFieldsV165 = {
  activeTurn: lazySchema(() => chatActiveTurnSchema.nullable()),
} as const;
const historyFieldsV164 = {
  history: lazySchema(() =>
    chatRevisionedHistoryFactSchema.optional().catch(undefined),
  ),
};

/**
 * `chat.subscribe@1.66`: the agent's forwards on any port from 1. Below 1.66
 * the host leaves out a forward with a port below 1024 (snapshot and
 * `portForwardsChanged`), so an older reader loses that row, never the frame.
 */
const portForwardsFieldsV166 = {
  portForwards: lazySchema(() => z.array(chatPortForwardSchema).default([])),
};

const chatSubscribeHistoryChangedServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("chatHistoryChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    history: chatRevisionedHistoryFactSchema,
  }),
);

/**
 * `chat.subscribe@1.67`: a Codex chat's latest goal (`codexGoal`), `null`
 * when its thread holds none. Absent on any other chat, an older host, or a
 * line below 1.67; `codexGoalChanged` restates it on every change.
 */
const codexGoalFieldsV167 = {
  codexGoal: lazySchema(() =>
    codexGoalSchema.nullable().optional().catch(undefined),
  ),
};

/**
 * `chat.subscribe@1.70`: whether programs on this host get its environment's
 * secrets. Absent from an older host.
 */
const environmentSecretsFieldsV170 = {
  environmentSecretsUsable: lazySchema(() => z.boolean().optional()),
};

/**
 * `chat.subscribe@1.72`: present when this subscription is numbered in Focused
 * view's own index, at the rule version the client asked for. Then every
 * position on the stream (row count, index revision, tail, chunks, index
 * changes, ranges, the reconnect claim, a waiting question's row) is a
 * position in that index, `epoch` is that index's own, entries carry
 * `focusedClass`, and settled turns arrive reduced to what Focused draws.
 * Absent: the stream is 1.71's.
 */
const focusedIndexFieldsV172 = {
  focusedIndex: lazySchema(() =>
    z.object({ ruleVersion: z.number().int().nonnegative() }).optional(),
  ),
};

/**
 * A suffix ends at snapshot.rowCount. With a base, this snapshot replaces
 * [fromOrdinal, rowCount) and drops any old rows beyond rowCount. It proves
 * all earlier entries and bodies (except explicit in-place updates) unchanged
 * for that exact complete index on this subscription. If the base is
 * missing, ask for a resnapshot.
 *
 * With a null base the ordinary stream from zero follows. These entries let
 * the app draw the tail early. They give no credit toward completion.
 * indexRevision names the streamed index even though the enclosing
 * snapshot's revision is null to announce that stream.
 */
function indexSuffixFor<
  Entry extends
    | typeof rowSkeletonEntrySchemaV172
    | typeof rowSkeletonEntrySchemaV176,
>(entry: Entry) {
  return {
    indexSuffix: lazySchema(() =>
      z
        .object({
          base: z
            .object({
              epoch: z.number().int().nonnegative(),
              indexRevision: z.number().int().nonnegative(),
            })
            .nullable(),
          indexRevision: z.number().int().nonnegative(),
          fromOrdinal: z.number().int().nonnegative(),
          entries: z
            .array(entry)
            .max(entry === rowSkeletonEntrySchemaV176 ? 4096 : 256),
          // Earlier Focused rows may settle during the same publication.
          // Deliver those changes atomically, even if no later frame arrives.
          updated: z
            .array(
              z.object({
                ordinal: z.number().int().nonnegative(),
                entry,
              }),
            )
            .max(256)
            .optional(),
        })
        .refine(({ base, entries }) => base === null || entries.length <= 256)
        .optional(),
    ),
  };
}
const MAX_OPENING_ROWS = 64;

/** A Focused 1.76 primer can serve the ordinary rows above a folded
 * tail. Each run names its rows in the same index, before the tail. */
function orderedOpeningRows(
  runs: readonly { fromOrdinal: number; rowIds?: string[] | undefined }[],
): boolean {
  let end = 0;
  let count = 0;
  for (const { fromOrdinal, rowIds } of runs) {
    if (!rowIds?.length || fromOrdinal < end) return false;
    count += rowIds.length;
    end = fromOrdinal + rowIds.length;
  }
  return count <= MAX_OPENING_ROWS;
}

const indexSuffixFieldsV173 = indexSuffixFor(rowSkeletonEntrySchemaV172);
const indexSuffixFields = {
  ...indexSuffixFor(rowSkeletonEntrySchemaV176),
  compactIndexSuffix: lazySchema(() => compactIndexSuffixSchema.optional()),
};

const openingRowsSchema = lazySchema(() =>
  z
    .array(chatTranscriptWindowSchema)
    .min(1)
    .max(MAX_OPENING_ROWS)
    .refine(orderedOpeningRows)
    .optional(),
);
const openOpeningRowsSchema = lazySchema(() =>
  z
    .array(openChatTranscriptWindowSchema)
    .min(1)
    .max(MAX_OPENING_ROWS)
    .refine(orderedOpeningRows)
    .optional(),
);

function validOpeningSuffix(snapshot: {
  readonly rowCount: number;
  readonly indexSuffix?: unknown;
  readonly compactIndexSuffix?: CompactIndexSuffix | undefined;
}): boolean {
  const compact = snapshot.compactIndexSuffix;
  return (
    !compact ||
    (snapshot.indexSuffix === undefined &&
      compact.fromOrdinal + compact.rows.length === snapshot.rowCount)
  );
}

/**
 * `chat.subscribe@1.75`: the chat before its first snapshot, sent at most once
 * and only to an open that asked for it, while the host still asks whether the
 * reader may open it.
 *
 * Every field is the one of that name in the snapshot that follows if they
 * may, so that a reader can draw the chat once and leave it as it is.
 * `accessVerdict` is what the host will state then, and no leave to act now.
 * What the snapshot would show beyond these fields is not in the frame: for a
 * chat with a queue, an open question, request or approval, or work under way,
 * the host sends none. `derived` leaves out `interviewAnswerability`, which
 * only an open question needs.
 *
 * `taskChats` is every chat of the task as `epic.listChatRecords` lists them,
 * so that the list beside the chat can be drawn with it. The host sends the
 * frame only for a task known to belong to the viewer alone. Below 1.77 every
 * chat must be on this host. From 1.77 the list may include the viewer's
 * other computers. Each `publicId` stays `null` until the list answers.
 *
 * The row index follows in `skeletonChunk` frames of the same epoch, and
 * `loadRange` is answered in it, until an `openingTranscriptState` says not.
 */
const openingTranscriptFields = {
  ...textFrameFields,
  ...chatReferenceFields,
  chat: chatRecordSchemaLive,
  access: chatAccessSchema,
  ...personWriteFieldsV152,
  ...accessPublicationFieldsRequiredV163,
  ...deliverySenderFieldsV169,
  worktreeBinding: lazySchema(() => worktreeBindingSchema.nullable()),
  missingWorktreePaths: lazySchema(() => z.array(z.string())),
  transcriptEpoch: lazySchema(() => z.number().int().nonnegative()),
  rowCount: lazySchema(() => z.number().int().nonnegative()),
  indexRevision: lazySchema(() => z.number().int().nonnegative().nullable()),
  derived: lazySchema(() =>
    chatTranscriptDerivedSchemaPreProviderUsage.omit({
      interviewAnswerability: true,
    }),
  ),
  ...historyFieldsV164,
  ...focusedIndexFieldsV172,
  taskChats: lazySchema(() => z.array(chatRecordSummaryV116Schema)),
};
const chatSubscribeOpeningTranscriptServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("openingTranscript"),
    ...openingTranscriptFields,
    derived: chatTranscriptDerivedSchema.omit({ interviewAnswerability: true }),
    tail: chatTranscriptWindowSchema,
  }),
);
const openChatSubscribeOpeningTranscriptServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("openingTranscript"),
    ...openingTranscriptFields,
    tail: openChatTranscriptWindowSchema,
  }),
);

/**
 * What became of the `openingTranscript` this stream was sent, while the first
 * `snapshot` is still out or `taskChats` are still shown.
 *
 * - `frozen`: no more of it is served. What is on screen may stay; what is not
 *   drawn yet is not to be drawn.
 * - `questioned`: as `frozen`, and the host was refused the task without a
 *   reason and is asking for one. Nothing the person has asked for meanwhile is
 *   to be carried out. Another state follows within seconds.
 * - `ended`: it is not to be shown any longer, `taskChats` included.
 * - `refused`: as `ended`, because the person may not open the task any more.
 * - `deleted`: as `ended`, because the task is gone.
 *
 * Nothing follows the last three. A snapshot that has arrived is not touched by
 * any of them.
 */
export const chatOpeningTranscriptStateSchema = lazySchema(() =>
  z.enum(["frozen", "questioned", "ended", "refused", "deleted"]),
);
export type ChatOpeningTranscriptState = z.infer<
  typeof chatOpeningTranscriptStateSchema
>;

const chatSubscribeOpeningTranscriptStateServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("openingTranscriptState"),
    ...textFrameFields,
    ...chatReferenceFields,
    state: chatOpeningTranscriptStateSchema,
  }),
);

const chatSubscribeCodexGoalChangedServerFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("codexGoalChanged"),
    ...textFrameFields,
    ...chatReferenceFields,
    codexGoal: codexGoalSchema.nullable(),
  }),
);

export const chatSnapshotSchema = lazySchema(() =>
  chatSnapshotSchemaPreUltracode.extend({
    chat: chatSchemaLive,
    queue: chatQueueStateSchema,
    managedCommands: z.array(chatManagedCommandSchema).default([]),
    ...ultracodeFallbackFields,
    ...deliverySenderFieldsV169,
    ...pendingRequestsFields,
    ...personWriteFieldsV152,
    ...retirementHoldFieldsV155,
    ...accessPublicationFieldsOptionalV163,
    ...historyFieldsV164,
    ...portForwardsFieldsV166,
    ...codexGoalFieldsV167,
    ...environmentSecretsFieldsV170,
  }),
);
export const openChatSnapshotSchema = lazySchema(() =>
  openChatSnapshotSchemaPreUltracode.extend({
    chat: openChatSchemaLive,
    queue: openChatQueueStateSchema,
    managedCommands: z.array(chatManagedCommandSchema).default([]),
    ...ultracodeFallbackFields,
    ...deliverySenderFieldsV169,
    ...personWriteFieldsV152,
    ...retirementHoldFieldsV155,
    ...accessPublicationFieldsOptionalV163,
    ...historyFieldsV164,
    ...portForwardsFieldsV166,
    ...codexGoalFieldsV167,
    ...environmentSecretsFieldsV170,
  }),
);

/** A top-level clientActionId would make the host record the check as a mutation. */
export const chatSendTargetSchema = lazySchema(() =>
  z.strictObject({
    messageId: z.string().min(1),
    clientActionId: z.string().min(1),
  }),
);
export type ChatSendTarget = z.infer<typeof chatSendTargetSchema>;

const sendCheckFields = {
  ...textFrameFields,
  epicId: lazySchema(() => z.string().min(1)),
  chatId: lazySchema(() => z.string().min(1)),
  requestId: lazySchema(() => z.string().min(1)),
  target: chatSendTargetSchema,
};

/** Read a receipt without admitting a send or reserving the IDs. */
export const chatCheckSendSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("checkSend"),
    ...sendCheckFields,
  }),
);
export type ChatCheckSend = z.infer<typeof chatCheckSendSchema>;

/**
 * Reply only to the requesting subscriber while authorized. Accepted includes
 * queued sends. Changed means accepted before an edit, cancellation or deletion.
 * Absence and incomplete evidence both mean unknown.
 */
export const chatSendStatusSchema = lazySchema(() =>
  z.strictObject({
    kind: z.literal("sendStatus"),
    ...sendCheckFields,
    status: z.enum(["accepted", "changed", "unknown"]),
  }),
);
export type ChatSendStatus = z.infer<typeof chatSendStatusSchema>;

/**
 * Issue a fresh requestId per check. Retire it on resubscription, authority
 * or epoch change, editing or withdrawal before matching a parsed reply.
 */
export function matchesChatSendCheck(
  pending: ChatCheckSend | null,
  reply: ChatSendStatus,
): boolean {
  return (
    pending !== null &&
    pending.requestId === reply.requestId &&
    pending.epicId === reply.epicId &&
    pending.chatId === reply.chatId &&
    pending.target.messageId === reply.target.messageId &&
    pending.target.clientActionId === reply.target.clientActionId
  );
}

export const chatWindowedSnapshotSchema = lazySchema(() =>
  chatWindowedSnapshotSchemaPreUltracode
    .extend({
      tail: chatTranscriptWindowSchema,
      derived: chatTranscriptDerivedSchema,
      chat: chatRecordSchemaLive,
      queue: chatQueueStateSchema,
      managedCommands: z.array(chatManagedCommandSchema).default([]),
      ...ultracodeFallbackFields,
      ...deliverySenderFieldsV169,
      ...relayedPendingRequestsFields,
      ...personWriteFieldsV152,
      ...retirementHoldFieldsV155,
      ...accessPublicationFieldsOptionalV163,
      ...historyFieldsV164,
      ...portForwardsFieldsV166,
      ...codexGoalFieldsV167,
      ...environmentSecretsFieldsV170,
      ...focusedIndexFieldsV172,
      ...indexSuffixFields,
      openingRows: openingRowsSchema,
    })
    .refine(validOpeningSuffix),
);
const openChatWindowedSnapshotSchemaV141 = lazySchema(() =>
  openChatWindowedSnapshotSchemaPreUltracode.extend({
    chat: chatRecordSchemaLive.extend({
      lastDeliveredRolesDigest: chatSchemaV18.shape.lastDeliveredRolesDigest,
      settings: chatRunSettingsSchemaPreProfileBinding.nullable().default(null),
    }),
    queue: openChatQueueStateSchemaPreSlack,
    ...fallbackFieldsPreProfileBinding,
  }),
);
/** The open windowed snapshot `chat.subscribe@1.42` ships: no `slack` row or queued payload. */
const openChatWindowedSnapshotSchemaPreSlack = lazySchema(() =>
  openChatWindowedSnapshotSchemaV141.extend({
    ...deliveryWorktreeIntentFields,
    tail: openChatTranscriptWindowSchemaPreSlack,
  }),
);
const openChatWindowedSnapshotSchemaPreProviderSelection = lazySchema(() =>
  openChatWindowedSnapshotSchemaPreSlack.extend({
    queue: openChatQueueStateSchemaPreProfileBinding,
    tail: openChatTranscriptWindowSchemaPreProviderSelection,
  }),
);
const openChatWindowedSnapshotSchemaPreAccountWait = lazySchema(() =>
  openChatWindowedSnapshotSchemaPreProviderSelection.extend({
    chat: chatRecordSchemaLive.extend({
      lastDeliveredRolesDigest: chatSchemaV18.shape.lastDeliveredRolesDigest,
    }),
    queue: openChatQueueStateSchemaPreQueuedWorktreeIntent,
    ...ultracodeFallbackFields,
    tail: openChatTranscriptWindowSchemaPreFeedbackOrigin,
  }),
);
/** The open windowed snapshot `chat.subscribe@1.46` ships: no queued `worktreeIntent`. */
const openChatWindowedSnapshotSchemaV146 = lazySchema(() =>
  openChatWindowedSnapshotSchemaPreAccountWait.extend(accountWaitFieldsV146),
);
/**
 * `1.54`: the chat's open requests, and the settled ones whose answer has not
 * reached the agent yet. Defaulted: a host below `1.54` has none to send.
 */
const pendingRequestsFields = {
  pendingRequests: lazySchema(() => z.array(chatRequestSchemaV154).default([])),
} as const;
const relayedPendingRequestsFields = {
  pendingRequests: lazySchema(() => z.array(chatRequestSchema).default([])),
} as const;
const openChatWindowedSnapshotSchemaV147 = lazySchema(() =>
  openChatWindowedSnapshotSchemaV146.extend({
    queue: openChatQueueStateSchemaPreExternal,
  }),
);
const openChatWindowedSnapshotSchemaPreAccessPublication = lazySchema(() =>
  openChatWindowedSnapshotSchemaPreAccountWait.extend({
    chat: chatRecordSchemaLive,
    tail: openChatTranscriptWindowSchema,
    derived: chatTranscriptDerivedSchemaPreProviderUsage,
    queue: openChatQueueStateSchemaPreSpoken,
    managedCommands: z.array(chatManagedCommandSchema).default([]),
    ...personWriteFieldsV152,
    ...retirementHoldFieldsV155,
  }),
);
export const openChatWindowedSnapshotSchema = lazySchema(() =>
  openChatWindowedSnapshotSchemaPreAccessPublication
    .extend({
      derived: chatTranscriptDerivedSchema,
      queue: openChatQueueStateSchema,
      ...deliverySenderFieldsV169,
      ...accessPublicationFieldsOptionalV163,
      ...historyFieldsV164,
      ...activeTurnFieldsV165,
      ...portForwardsFieldsV166,
      ...codexGoalFieldsV167,
      ...environmentSecretsFieldsV170,
      ...focusedIndexFieldsV172,
      ...indexSuffixFields,
      openingRows: openOpeningRowsSchema,
    })
    .refine(validOpeningSuffix),
);
const chatSubscribeCommonServerFrameSchemasOpenHarnessV141 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreSlack,
    queue: openChatQueueStateSchemaPreSlack,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {
      sendWouldQueue: lazySchema(() => z.boolean().optional()),
    },
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
      ...steerRestartAckFields,
    },
  });
const chatSubscribeTurnStateChangedServerFrameSchemaV141 = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchemaV134.extend(
    fallbackFieldsPreProfileBinding,
  ),
);
const chatSubscribeTurnStateChangedServerFrameSchemaV144 = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchemaV134.extend(
    ultracodeFallbackFields,
  ),
);
const chatSubscribeTurnStateChangedServerFrameSchemaV146 = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchemaV144.extend(
    accountWaitFieldsV146,
  ),
);
const chatSubscribeTurnStateChangedServerFrameSchemaV155 = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchemaV146.extend(
    retirementHoldFieldsV155,
  ),
);
const chatSubscribeTurnStateChangedServerFrameSchemaLive = lazySchema(() =>
  chatSubscribeTurnStateChangedServerFrameSchemaV144.extend({
    ...retirementHoldFieldsV155,
    ...activeTurnFieldsV165,
  }),
);
const openChatSubscribeWindowedServerFrameSchemaV141 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139.extend({
      snapshot: openChatWindowedSnapshotSchemaV141,
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarnessV137,
    chatSubscribeTurnStateChangedServerFrameSchemaV141,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasOpenHarnessV141,
    blockDeltaServerFrameSchema(openRuntimeEventSchemaPreSandboxSetupProposal),
  ]),
);
const messageDeliveryChangedServerFrameSchemaV142 = lazySchema(() =>
  messageDeliveryChangedServerFrameSchema.extend({
    delivery: chatMessageDeliverySchemaV142.nullable(),
  }),
);
const messageDeliveryChangedServerFrameSchemaV169 = lazySchema(() =>
  messageDeliveryChangedServerFrameSchema.extend({
    delivery: chatMessageDeliverySchemaV169.nullable(),
  }),
);
/** The open server frame `chat.subscribe@1.42` ships: no `slack` row or queued payload. */
const openChatSubscribeWindowedServerFrameSchemaPreSlack = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139.extend({
      snapshot: openChatWindowedSnapshotSchemaPreSlack,
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV119,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchema,
    chatSubscribeRangeServerFrameSchemaOpenHarnessV142,
    chatSubscribeTurnStateChangedServerFrameSchemaV141,
    chatSubscribeManagedCommandsChangedServerFrameSchema,
    chatSubscribePortForwardsChangedServerFrameSchema,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchemaV142,
    ...chatSubscribeCommonServerFrameSchemasOpenHarnessV141,
    blockDeltaServerFrameSchema(openRuntimeEventSchemaPreSandboxSetupProposal),
  ]),
);
const chatSubscribeCommonServerFrameSchemasOpenHarnessV143 =
  buildChatSubscribeCommonServerFrameSchemas({
    message: openUserMessageSchemaPreExternal,
    queue: openChatQueueStateSchemaPreProfileBinding,
    event: openChatEventSchemaPreProviderSelection,
    action: chatActionSchemaV115ToV152,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {
      sendWouldQueue: lazySchema(() => z.boolean().optional()),
    },
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
      ...steerRestartAckFields,
    },
  });
const chatSubscribeCommonServerFrameOptionsOpenHarnessV144 = {
  message: openUserMessageSchemaPreExternal,
  queue: openChatQueueStateSchemaPreQueuedWorktreeIntent,
  event: openChatEventSchemaPreRequest,
  action: chatActionSchemaV115ToV152,
  approval: chatApprovalStateSchema,
  fileEditApproval: chatFileEditApprovalStateSchema,
  interviewAnswered: interviewAnsweredServerFrameSchema,
  interviewErrored: interviewErroredServerFrameSchema,
  extraQueueChangedFields: {
    sendWouldQueue: lazySchema(() => z.boolean().optional()),
  },
  extraActionAckFields: {
    ...fallbackGraceHoldLeaseFields,
    ...draftImageAckCauseFields,
    ...steerRestartAckFields,
  },
};
const chatSubscribeCommonServerFrameSchemasOpenHarnessV144 =
  buildChatSubscribeCommonServerFrameSchemas(
    chatSubscribeCommonServerFrameOptionsOpenHarnessV144,
  );
// 1.47: `queueChanged` carries prompt items with their `worktreeIntent`.
const chatSubscribeCommonServerFrameSchemasOpenHarnessV147 =
  buildChatSubscribeCommonServerFrameSchemas({
    ...chatSubscribeCommonServerFrameOptionsOpenHarnessV144,
    queue: openChatQueueStateSchemaPreExternal,
  });
/**
 * `1.54`: a request opened, or changed (settled, its responders widened). Each
 * carries the request's whole current state. `requestClosed` removes a settled
 * request once its answer has reached the agent.
 */
function requestServerFrames<Request extends z.ZodType>(request: Request) {
  return [
    lazySchema(() =>
      z.object({
        kind: z.literal("requestOpened"),
        ...textFrameFields,
        ...chatReferenceFields,
        request,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("requestChanged"),
        ...textFrameFields,
        ...chatReferenceFields,
        request,
      }),
    ),
    lazySchema(() =>
      z.object({
        kind: z.literal("requestClosed"),
        ...textFrameFields,
        ...chatReferenceFields,
        requestId: z.string(),
      }),
    ),
  ] as const;
}
const chatSubscribeRequestServerFrameSchemas = requestServerFrames(
  chatRequestSchemaV154,
);
// 1.54: the request actions on `actionAck`, the `request.*` events, and the
// request frames.
const chatSubscribeCommonServerFrameSchemasOpenHarnessV154 = [
  ...buildChatSubscribeCommonServerFrameSchemas({
    ...chatSubscribeCommonServerFrameOptionsOpenHarnessV144,
    queue: openChatQueueStateSchemaPreExternal,
    event: openChatEventSchema,
    action: chatActionSchemaV154ToV167,
  }),
  ...chatSubscribeRequestServerFrameSchemas,
];
function openCommonFrames<
  Action extends
    | typeof chatActionSchemaV154ToV167
    | typeof chatActionSchemaV168ToV169
    | typeof chatActionSchema,
  // Not a union of the two queues: that infers the frame's `queue` as `unknown`.
  Queue extends z.ZodType,
  Request extends z.ZodType,
>(action: Action, queue: Queue, request: Request) {
  return [
    ...buildChatSubscribeCommonServerFrameSchemas({
      ...chatSubscribeCommonServerFrameOptionsOpenHarnessV144,
      message: openUserMessageSchema,
      queue,
      event: openChatEventSchema,
      action,
    }),
    ...requestServerFrames(request),
  ] as const;
}
const chatSubscribeCommonServerFrameSchemasOpenHarnessV155 = openCommonFrames(
  chatActionSchemaV154ToV167,
  openChatQueueStateSchemaPreSpoken,
  chatRequestSchemaV154,
);
const chatSubscribeCommonServerFrameSchemasOpenHarnessV168 = openCommonFrames(
  chatActionSchemaV168ToV169,
  openChatQueueStateSchemaPreSpoken,
  chatRequestSchemaV154,
);
const chatSubscribeCommonServerFrameSchemasOpenHarnessV170 = openCommonFrames(
  chatActionSchema,
  openChatQueueStateSchemaPreSpoken,
  chatRequestSchemaV154,
);
// 1.71: `queueChanged` carries prompt items that may say `spoken`.
const chatSubscribeCommonServerFrameSchemasOpenHarnessV171 = openCommonFrames(
  chatActionSchema,
  openChatQueueStateSchema,
  chatRequestSchemaV154,
);
const chatSubscribeCommonServerFrameSchemasWithRelayedRequests =
  openCommonFrames(
    chatActionSchema,
    openChatQueueStateSchema,
    chatRequestSchema,
  );
const chatSubscribeRangeServerFrameSchemaOpenHarnessV143 = lazySchema(() =>
  z.object({
    kind: z.literal("range"),
    ...textFrameFields,
    ...chatReferenceFields,
    range: openChatRangeResponseSchemaPreProviderSelection,
  }),
);
const openChatSubscribeWindowedServerFrameSchemaPreProviderSelection =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139.extend({
        snapshot: openChatWindowedSnapshotSchemaPreProviderSelection,
      }),
      chatSubscribeSkeletonChunkServerFrameSchemaV119,
      chatSubscribeAccumulatedChangesServerFrameSchema,
      chatSubscribeIndexChangedServerFrameSchema,
      chatSubscribeRangeServerFrameSchemaOpenHarnessV143,
      chatSubscribeTurnStateChangedServerFrameSchemaV141,
      chatSubscribeManagedCommandsChangedServerFrameSchema,
      chatSubscribePortForwardsChangedServerFrameSchema,
      chatSubscribeHeldUpdatesChangedServerFrameSchema,
      chatSubscribeThinkingTokensServerFrameSchema,
      messageDeliveryChangedServerFrameSchemaV142,
      ...chatSubscribeCommonServerFrameSchemasOpenHarnessV143,
      blockDeltaServerFrameSchema(
        openRuntimeEventSchemaPreSandboxSetupProposal,
      ),
    ]),
  );
const openChatSubscribeWindowedServerFrameSchemaPreFeedbackOrigin = lazySchema(
  () =>
    z.discriminatedUnion("kind", [
      chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139.extend({
        snapshot: openChatWindowedSnapshotSchemaPreAccountWait,
      }),
      chatSubscribeSkeletonChunkServerFrameSchemaV119,
      chatSubscribeAccumulatedChangesServerFrameSchema,
      chatSubscribeIndexChangedServerFrameSchema,
      chatSubscribeRangeServerFrameSchemaOpenHarnessV143.extend({
        range: openChatRangeResponseSchemaPreFeedbackOrigin,
      }),
      chatSubscribeTurnStateChangedServerFrameSchemaV144,
      chatSubscribeManagedCommandsChangedServerFrameSchema,
      chatSubscribePortForwardsChangedServerFrameSchema,
      chatSubscribeHeldUpdatesChangedServerFrameSchema,
      chatSubscribeThinkingTokensServerFrameSchema,
      messageDeliveryChangedServerFrameSchemaV142,
      ...chatSubscribeCommonServerFrameSchemasOpenHarnessV144,
      blockDeltaServerFrameSchema(
        openRuntimeEventSchemaPreSandboxSetupProposal,
      ),
    ]),
);
const openChatSubscribeWindowedServerFrameSchemaPreAccountWait = lazySchema(
  () =>
    z.discriminatedUnion("kind", [
      chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139.extend({
        snapshot: openChatWindowedSnapshotSchemaPreAccountWait.extend({
          tail: openChatTranscriptWindowSchemaPreSandboxSetupProposal,
        }),
      }),
      chatSubscribeSkeletonChunkServerFrameSchemaV119,
      chatSubscribeAccumulatedChangesServerFrameSchema,
      chatSubscribeIndexChangedServerFrameSchema,
      chatSubscribeRangeServerFrameSchemaOpenHarnessV143.extend({
        range: openChatRangeResponseSchemaPreSandboxSetupProposal,
      }),
      chatSubscribeTurnStateChangedServerFrameSchemaV144,
      chatSubscribeManagedCommandsChangedServerFrameSchema,
      chatSubscribePortForwardsChangedServerFrameSchema,
      chatSubscribeHeldUpdatesChangedServerFrameSchema,
      chatSubscribeThinkingTokensServerFrameSchema,
      messageDeliveryChangedServerFrameSchemaV142,
      ...chatSubscribeCommonServerFrameSchemasOpenHarnessV144,
      blockDeltaServerFrameSchema(
        openRuntimeEventSchemaPreSandboxSetupProposal,
      ),
    ]),
);
/** The open server frame `chat.subscribe@1.46` ships: queued prompts without `worktreeIntent`. */
const openChatSubscribeWindowedServerFrameSchemaPreQueuedWorktreeIntent =
  lazySchema(() =>
    z.discriminatedUnion("kind", [
      chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139.extend({
        snapshot: openChatWindowedSnapshotSchemaV146.extend({
          tail: openChatTranscriptWindowSchemaPreSandboxSetupProposal,
        }),
      }),
      chatSubscribeSkeletonChunkServerFrameSchemaV119,
      chatSubscribeAccumulatedChangesServerFrameSchema,
      chatSubscribeIndexChangedServerFrameSchema,
      chatSubscribeRangeServerFrameSchemaOpenHarnessV143.extend({
        range: openChatRangeResponseSchemaPreSandboxSetupProposal,
      }),
      chatSubscribeTurnStateChangedServerFrameSchemaV146,
      chatSubscribeManagedCommandsChangedServerFrameSchema,
      chatSubscribePortForwardsChangedServerFrameSchema,
      chatSubscribeHeldUpdatesChangedServerFrameSchema,
      chatSubscribeThinkingTokensServerFrameSchema,
      messageDeliveryChangedServerFrameSchemaV142,
      ...chatSubscribeCommonServerFrameSchemasOpenHarnessV144,
      blockDeltaServerFrameSchema(
        openRuntimeEventSchemaPreSandboxSetupProposal,
      ),
    ]),
  );
function composeOpenChatWindowedServerFrameSchema<
  Snapshot extends z.ZodType,
  TurnState extends typeof chatSubscribeTurnStateChangedServerFrameSchemaV144,
  Range extends z.ZodType,
  RuntimeEvent extends z.ZodType,
  ManagedCommandsChanged extends
    | typeof chatSubscribeManagedCommandsChangedServerFrameSchema
    | typeof chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
  Common extends
    | typeof chatSubscribeCommonServerFrameSchemasOpenHarnessV147
    | typeof chatSubscribeCommonServerFrameSchemasOpenHarnessV154
    | typeof chatSubscribeCommonServerFrameSchemasOpenHarnessV155
    | typeof chatSubscribeCommonServerFrameSchemasOpenHarnessV168
    | typeof chatSubscribeCommonServerFrameSchemasOpenHarnessV170
    | typeof chatSubscribeCommonServerFrameSchemasOpenHarnessV171
    | typeof chatSubscribeCommonServerFrameSchemasWithRelayedRequests,
  SkeletonChunk extends
    | typeof chatSubscribeSkeletonChunkServerFrameSchemaV119
    | typeof chatSubscribeSkeletonChunkServerFrameSchemaV153
    | typeof chatSubscribeSkeletonChunkServerFrameSchemaV172
    | typeof chatSubscribeSkeletonChunkServerFrameSchemaV176,
  IndexChanged extends
    | typeof chatSubscribeIndexChangedServerFrameSchema
    | typeof chatSubscribeIndexChangedServerFrameSchemaV153
    | typeof chatSubscribeIndexChangedServerFrameSchemaV172
    | typeof chatSubscribeIndexChangedServerFrameSchemaV176
    | typeof chatSubscribeIndexChangedServerFrameSchemaV181,
  PortForwardsChanged extends
    | typeof chatSubscribePortForwardsChangedServerFrameSchema
    | typeof chatSubscribePortForwardsChangedServerFrameSchemaV166,
  MessageDeliveryChanged extends
    | typeof messageDeliveryChangedServerFrameSchemaV142
    | typeof messageDeliveryChangedServerFrameSchemaV169,
>(parts: {
  snapshot: Snapshot;
  turnState: TurnState;
  range: Range;
  runtimeEvent: RuntimeEvent;
  managedCommandsChanged: ManagedCommandsChanged;
  common: Common;
  /** The skeleton chunk frame: the frozen one through 1.52, 1.53's with `personReaction`. */
  skeletonChunk: SkeletonChunk;
  /** The `indexChanged` frame, frozen as {@link SkeletonChunk} is. */
  indexChanged: IndexChanged;
  /** The `portForwardsChanged` frame: ports from 1024 through 1.65, from 1 on 1.66. */
  portForwardsChanged: PortForwardsChanged;
  /** The `messageDeliveryChanged` frame: `senderUserId` from 1.69. */
  messageDeliveryChanged: MessageDeliveryChanged;
}) {
  return z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchemaOpenHarnessV139.extend({
      snapshot: parts.snapshot,
    }),
    parts.skeletonChunk,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    parts.indexChanged,
    chatSubscribeRangeServerFrameSchemaOpenHarnessV143.extend({
      range: parts.range,
    }),
    parts.turnState,
    parts.managedCommandsChanged,
    parts.portForwardsChanged,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    parts.messageDeliveryChanged,
    ...parts.common,
    blockDeltaServerFrameSchema(parts.runtimeEvent),
  ]);
}

/** The open server frame `chat.subscribe@1.47` ships: no sandbox setup proposal stamp. */
const openChatSubscribeWindowedServerFrameSchemaV147 = lazySchema(() =>
  composeOpenChatWindowedServerFrameSchema({
    snapshot: openChatWindowedSnapshotSchemaV147.extend({
      tail: openChatTranscriptWindowSchemaPreSandboxSetupProposal,
    }),
    turnState: chatSubscribeTurnStateChangedServerFrameSchemaV146,
    range: openChatRangeResponseSchemaPreSandboxSetupProposal,
    runtimeEvent: openRuntimeEventSchemaPreSandboxSetupProposal,
    managedCommandsChanged:
      chatSubscribeManagedCommandsChangedServerFrameSchema,
    common: chatSubscribeCommonServerFrameSchemasOpenHarnessV147,
    skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV119,
    indexChanged: chatSubscribeIndexChangedServerFrameSchema,
    portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
    messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
  }),
);
/**
 * The open server frame `chat.subscribe@1.48` ships: 1.47's frames with the
 * sandbox setup proposal stamp. A minor keeps every field the one below it
 * carries, so the account wait stays optional here though the live frames
 * dropped it.
 */
const openChatSubscribeWindowedServerFrameSchemaV148 = lazySchema(() =>
  composeOpenChatWindowedServerFrameSchema({
    snapshot: openChatWindowedSnapshotSchemaV147.extend({
      tail: openChatTranscriptWindowSchemaPreSandbox,
    }),
    turnState: chatSubscribeTurnStateChangedServerFrameSchemaV146,
    range: openChatRangeResponseSchemaPreSandbox,
    runtimeEvent: openRuntimeEventSchemaPreSandbox,
    managedCommandsChanged:
      chatSubscribeManagedCommandsChangedServerFrameSchema,
    common: chatSubscribeCommonServerFrameSchemasOpenHarnessV147,
    skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV119,
    indexChanged: chatSubscribeIndexChangedServerFrameSchema,
    portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
    messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
  }),
);

/** The open server frame `chat.subscribe@1.50` ships: 1.49's frames with the host's sandbox card. */
const openChatSubscribeWindowedServerFrameSchemaV150 = lazySchema(() =>
  composeOpenChatWindowedServerFrameSchema({
    snapshot: openChatWindowedSnapshotSchemaV147.extend({
      tail: openChatTranscriptWindowSchemaPreRemoteShell,
    }),
    turnState: chatSubscribeTurnStateChangedServerFrameSchemaV146,
    range: openChatRangeResponseSchemaPreRemoteShell,
    runtimeEvent: openRuntimeEventSchemaPreRemoteShell,
    managedCommandsChanged:
      chatSubscribeManagedCommandsChangedServerFrameSchema,
    common: chatSubscribeCommonServerFrameSchemasOpenHarnessV147,
    skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV119,
    indexChanged: chatSubscribeIndexChangedServerFrameSchema,
    portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
    messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
  }),
);

/**
 * The open server frame `chat.subscribe@1.51` ships: 1.50's frames, with
 * `managedCommands` rows that can name another host (`hostId`, `stopPending`,
 * `starting`, `statusUnknown`) and shell cards stamped with host, last status
 * and deleted.
 */
const openChatSubscribeWindowedServerFrameSchemaV151 = lazySchema(() =>
  composeOpenChatWindowedServerFrameSchema({
    snapshot: openChatWindowedSnapshotSchemaV147.extend({
      managedCommands: z.array(chatManagedCommandSchema).default([]),
      tail: openChatTranscriptWindowSchemaPreQuotedPerson,
    }),
    turnState: chatSubscribeTurnStateChangedServerFrameSchemaV146,
    range: openChatRangeResponseSchemaPreQuotedPerson,
    runtimeEvent: openRuntimeEventSchemaPreQuotedPerson,
    managedCommandsChanged:
      chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
    common: chatSubscribeCommonServerFrameSchemasOpenHarnessV147,
    skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV119,
    indexChanged: chatSubscribeIndexChangedServerFrameSchema,
    portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
    messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
  }),
);

/**
 * The open server frame `chat.subscribe@1.52` ships: 1.51's frames with a tool
 * call's quoted person message, the snapshot's `chatKind` and
 * `personWriteRefusal`, and `personWriteChanged`.
 */
const openChatSubscribeWindowedServerFrameSchemaV152 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaV147.extend({
        managedCommands: z.array(chatManagedCommandSchema).default([]),
        tail: openChatTranscriptWindowSchemaPrePersonReaction,
        ...personWriteFieldsV152,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV146,
      range: openChatRangeResponseSchemaPrePersonReaction,
      runtimeEvent: openRuntimeEventSchemaPrePersonReaction,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV147,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV119,
      indexChanged: chatSubscribeIndexChangedServerFrameSchema,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);

/**
 * The open server frame `chat.subscribe@1.53` ships: 1.52's frames with the
 * bot's reaction stamp on a tool call (`personReaction`), and no requests.
 */
const openChatSubscribeWindowedServerFrameSchemaV153 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaV147.extend({
        managedCommands: z.array(chatManagedCommandSchema).default([]),
        tail: openChatTranscriptWindowSchemaPreRequest,
        derived: chatTranscriptDerivedSchemaPreProviderUsage,
        ...personWriteFieldsV152,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV146,
      range: openChatRangeResponseSchemaPreRequest,
      runtimeEvent: openRuntimeEventSchemaPreRequestStamped,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV147,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);

/**
 * The open server frame `chat.subscribe@1.54` ships: 1.53's frames with the
 * pending requests on the snapshot, the request stamp on rows, the `request.*`
 * events and the request frames.
 */
const openChatSubscribeWindowedServerFrameSchemaV154 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaV147.extend({
        managedCommands: z.array(chatManagedCommandSchema).default([]),
        tail: openChatTranscriptWindowSchemaPreExternal,
        derived: chatTranscriptDerivedSchemaPreProviderUsage,
        ...personWriteFieldsV152,
        ...pendingRequestsFields,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV146,
      range: openChatRangeResponseSchemaPreExternal,
      runtimeEvent: openRuntimeEventSchemaPreExternalReply,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV154,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);

/** The 1.55 retirement-hold frame, frozen before external messages. */
const openChatSubscribeWindowedServerFrameSchemaV155 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaV147.extend({
        managedCommands: z.array(chatManagedCommandSchema).default([]),
        tail: openChatTranscriptWindowSchemaPreExternal,
        derived: chatTranscriptDerivedSchemaPreProviderUsage,
        ...personWriteFieldsV152,
        ...pendingRequestsFields,
        ...retirementHoldFieldsV155,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreExternal,
      runtimeEvent: openRuntimeEventSchemaPreExternalReply,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV154,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);

const openChatSubscribeWindowedServerFrameSchemaV157 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreConnectorProposal,
        ...pendingRequestsFields,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreConnectorProposal,
      runtimeEvent: openRuntimeEventSchemaPreConnectorProposal,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);
/** The open server frame `chat.subscribe@1.58` ships: 1.57's frames with the connector proposal, and no next steps. */
const openChatSubscribeWindowedServerFrameSchemaV158 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreNextSteps,
        ...pendingRequestsFields,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreNextSteps,
      runtimeEvent: openRuntimeEventSchemaPreNextSteps,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);
/** The open server frame `chat.subscribe@1.59` ships: 1.58's frames with a send's next steps. */
const openChatSubscribeWindowedServerFrameSchemaV159 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreSkillChange,
        ...pendingRequestsFields,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreHeldRecords,
      runtimeEvent: openRuntimeEventSchemaPreSkillChange,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.60` ships: 1.59's frames with record tags and omissions on `range`, and no skill change. */
const openChatSubscribeWindowedServerFrameSchemaV160 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreSkillChange,
        ...pendingRequestsFields,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreSkillChange,
      runtimeEvent: openRuntimeEventSchemaPreSkillChange,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.61` ships: 1.60's frames with a skill change on the tool block. */
const openChatSubscribeWindowedServerFrameSchemaV161 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreTriggerProposal,
        ...pendingRequestsFields,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreTriggerProposal,
      runtimeEvent: openRuntimeEventSchemaPreTriggerProposal,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);

/** A host-stamped trigger proposal on rows and live completions. */
const openChatSubscribeWindowedServerFrameSchemaV162 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreCodexGoal,
        ...pendingRequestsFields,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreCodexGoal,
      runtimeEvent: openRuntimeEventSchemaPreDeferredTriggerProposal,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.63` ships: 1.62's frames with required per-subscriber `chatRole`, `accessVerdict` and `publication`, and `accessPublicationChanged`. */
const openChatSubscribeWindowedServerFrameSchemaV163 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreCodexGoal,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreCodexGoal,
      runtimeEvent: openRuntimeEventSchemaPreDeferredTriggerProposal,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.64` ships: 1.63's frames with the revisioned `history` fact and `chatHistoryChanged`. */
const openChatSubscribeWindowedServerFrameSchemaV164 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreCodexGoal,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaV155,
      range: openChatRangeResponseSchemaPreCodexGoal,
      runtimeEvent: openRuntimeEventSchemaPreDeferredTriggerProposal,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
  ]),
);

const openChatSubscribeWindowedServerFrameSchemaV165 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreCodexGoal,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreCodexGoal,
      runtimeEvent: openRuntimeEventSchemaPreDeferredTriggerProposal,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged: chatSubscribePortForwardsChangedServerFrameSchema,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.66` ships: 1.65's frames with forwards on any port from 1. */
const openChatSubscribeWindowedServerFrameSchemaV166 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreCodexGoal,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreCodexGoal,
      runtimeEvent: openRuntimeEventSchemaPreDeferredTriggerProposal,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.67` ships: 1.66's frames with a Codex chat's `codexGoal` and `codexGoalChanged`. */
const openChatSubscribeWindowedServerFrameSchemaV167 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreDeferredTriggerProposal,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
        ...codexGoalFieldsV167,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreDeferredTriggerProposal,
      runtimeEvent: openRuntimeEventSchemaPreDeferredTriggerProposal,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV155,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
  ]),
);

const waitingTriggerStatusServerFrameSchema = lazySchema(() =>
  z.strictObject({
    ...textFrameFields,
    ...chatReferenceFields,
    kind: z.literal("waitingTriggerStatus"),
    blockId: z.string().min(1).max(64),
    status: z.enum(["checking", "refused", "failed"]),
  }),
);

// The registered contract retains required access facts and accountWait.
// The shared live decoder below also accepts earlier negotiated snapshots.
const openChatSubscribeWindowedServerFrameSchemaV168 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreOutsideConversations,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
        ...codexGoalFieldsV167,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreOutsideConversations,
      runtimeEvent: openRuntimeEventSchemaPreOutsideConversations,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV168,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV142,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.69` ships: 1.68's frames whose delivery names its sender. */
const openChatSubscribeWindowedServerFrameSchemaV169 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreOutsideConversations,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
        ...codexGoalFieldsV167,
        ...deliverySenderFieldsV169,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreOutsideConversations,
      runtimeEvent: openRuntimeEventSchemaPreOutsideConversations,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV168,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV169,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.70` ships: 1.69's frames, whose snapshot says whether the host gets its environment's secrets. */
const openChatSubscribeWindowedServerFrameSchemaV170 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        tail: openChatTranscriptWindowSchemaPreOutsideConversations,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
        ...codexGoalFieldsV167,
        ...deliverySenderFieldsV169,
        ...environmentSecretsFieldsV170,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreOutsideConversations,
      runtimeEvent: openRuntimeEventSchemaPreOutsideConversations,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV170,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV169,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.71` ships: 1.70's frames, whose queued prompts may say `spoken`. */
const openChatSubscribeWindowedServerFrameSchemaV171 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        queue: openChatQueueStateSchema,
        tail: openChatTranscriptWindowSchemaPreOutsideConversations,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
        ...codexGoalFieldsV167,
        ...deliverySenderFieldsV169,
        ...environmentSecretsFieldsV170,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreOutsideConversations,
      runtimeEvent: openRuntimeEventSchemaPreOutsideConversations,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV171,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV153,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV153,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV169,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
  ]),
);

/**
 * The open server frame `chat.subscribe@1.72` ships: 1.71's frames, whose
 * snapshot may say it is numbered in Focused view's own index and whose
 * skeleton frames carry what that index needs.
 */
const openChatSubscribeWindowedServerFrameSchemaV172 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        queue: openChatQueueStateSchema,
        tail: openChatTranscriptWindowSchemaPreOutsideConversations,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
        ...codexGoalFieldsV167,
        ...deliverySenderFieldsV169,
        ...environmentSecretsFieldsV170,
        ...focusedIndexFieldsV172,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreOutsideConversations,
      runtimeEvent: openRuntimeEventSchemaPreOutsideConversations,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV171,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV172,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV172,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV169,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
  ]),
);

/** The index suffix is available before outside conversation stamps. */
const openChatSubscribeWindowedServerFrameSchemaV173 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        queue: openChatQueueStateSchema,
        tail: openChatTranscriptWindowSchemaPreOutsideConversations,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
        ...codexGoalFieldsV167,
        ...deliverySenderFieldsV169,
        ...environmentSecretsFieldsV170,
        ...focusedIndexFieldsV172,
        ...indexSuffixFieldsV173,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaPreOutsideConversations,
      runtimeEvent: openRuntimeEventSchemaPreOutsideConversations,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV171,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV172,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV172,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV169,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
  ]),
);

const openChatSubscribeWindowedServerFrameSchemaV174 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchemaPreAccessPublication.extend({
        ...accountWaitFieldsV146,
        queue: openChatQueueStateSchema,
        tail: openChatTranscriptWindowSchemaV174,
        ...pendingRequestsFields,
        ...accessPublicationFieldsRequiredV163,
        ...historyFieldsV164,
        ...activeTurnFieldsV165,
        ...portForwardsFieldsV166,
        ...codexGoalFieldsV167,
        ...deliverySenderFieldsV169,
        ...environmentSecretsFieldsV170,
        ...focusedIndexFieldsV172,
        ...indexSuffixFieldsV173,
      }),
      turnState:
        chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
          activeTurnFieldsV165,
        ),
      range: openChatRangeResponseSchemaV174,
      runtimeEvent: openRuntimeEventSchemaV174,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasOpenHarnessV171,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV172,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV172,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV169,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
  ]),
);

/** The open server frame `chat.subscribe@1.75` ships: 1.74's frames, the chat before its first snapshot and what became of it. */
const openChatSubscribeWindowedServerFrameSchemaV175 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...openChatSubscribeWindowedServerFrameSchemaV174.options,
    openChatSubscribeOpeningTranscriptServerFrameSchema.extend({
      tail: openChatTranscriptWindowSchemaV174,
    }),
    chatSubscribeOpeningTranscriptStateServerFrameSchema,
  ]),
);

const openOpeningTranscriptWithUsage = lazySchema(() =>
  openChatSubscribeOpeningTranscriptServerFrameSchema.extend({
    derived: chatTranscriptDerivedSchema.omit({ interviewAnswerability: true }),
  }),
);

function windowedFramesSinceOutsideActivity<
  R extends
    | typeof openChatRangeResponseSchemaV178
    | typeof openChatRangeResponseSchema,
  T extends typeof openRuntimeEventSchemaV176 | typeof openRuntimeEventSchema,
  D extends
    | typeof chatTranscriptDerivedSchemaPreProviderUsage
    | typeof chatTranscriptDerivedSchema,
  O extends
    | typeof openChatSubscribeOpeningTranscriptServerFrameSchema
    | typeof openOpeningTranscriptWithUsage,
  I extends
    | typeof chatSubscribeIndexChangedServerFrameSchemaV176
    | typeof chatSubscribeIndexChangedServerFrameSchemaV181,
  Requests extends
    | typeof pendingRequestsFields
    | typeof relayedPendingRequestsFields,
  Common extends
    | typeof chatSubscribeCommonServerFrameSchemasOpenHarnessV171
    | typeof chatSubscribeCommonServerFrameSchemasWithRelayedRequests,
>(
  range: R,
  runtimeEvent: T,
  derived: D,
  openingTranscript: O,
  indexChanged: I,
  requests: Requests,
  common: Common,
) {
  return lazySchema(() =>
    z.discriminatedUnion("kind", [
      ...composeOpenChatWindowedServerFrameSchema({
        snapshot: openChatWindowedSnapshotSchemaPreAccessPublication
          .extend({
            derived,
            ...accountWaitFieldsV146,
            queue: openChatQueueStateSchema,
            tail: openChatTranscriptWindowSchema,
            pendingRequests: requests.pendingRequests,
            ...accessPublicationFieldsRequiredV163,
            ...historyFieldsV164,
            ...activeTurnFieldsV165,
            ...portForwardsFieldsV166,
            ...codexGoalFieldsV167,
            ...deliverySenderFieldsV169,
            ...environmentSecretsFieldsV170,
            ...focusedIndexFieldsV172,
            ...indexSuffixFields,
            openingRows: openOpeningRowsSchema,
          })
          .refine(validOpeningSuffix),
        turnState:
          chatSubscribeTurnStateChangedServerFrameSchemaV155.extend(
            activeTurnFieldsV165,
          ),
        range,
        runtimeEvent,
        managedCommandsChanged:
          chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
        common,
        skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV176,
        indexChanged,
        portForwardsChanged:
          chatSubscribePortForwardsChangedServerFrameSchemaV166,
        messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV169,
      }).options,
      chatSubscribePersonWriteChangedServerFrameSchema,
      chatSubscribeAccessPublicationChangedServerFrameSchema,
      chatSubscribeHistoryChangedServerFrameSchema,
      chatSubscribeCodexGoalChangedServerFrameSchema,
      waitingTriggerStatusServerFrameSchema,
      openingTranscript,
      chatSubscribeOpeningTranscriptStateServerFrameSchema,
    ]),
  );
}

const openChatSubscribeWindowedServerFrameSchemaV176 =
  windowedFramesSinceOutsideActivity(
    openChatRangeResponseSchemaV178,
    openRuntimeEventSchemaV176,
    chatTranscriptDerivedSchemaPreProviderUsage,
    openChatSubscribeOpeningTranscriptServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchemaV176,
    pendingRequestsFields,
    chatSubscribeCommonServerFrameSchemasOpenHarnessV171,
  );
const openChatSubscribeWindowedServerFrameSchemaV179 =
  windowedFramesSinceOutsideActivity(
    openChatRangeResponseSchema,
    openRuntimeEventSchemaV176,
    chatTranscriptDerivedSchemaPreProviderUsage,
    openChatSubscribeOpeningTranscriptServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchemaV176,
    pendingRequestsFields,
    chatSubscribeCommonServerFrameSchemasOpenHarnessV171,
  );

const openChatSubscribeWindowedServerFrameSchemaV180 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...openChatSubscribeWindowedServerFrameSchemaV179.options,
    chatSendStatusSchema,
  ]),
);

export const openChatSubscribeWindowedServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...composeOpenChatWindowedServerFrameSchema({
      snapshot: openChatWindowedSnapshotSchema.safeExtend({
        tail: openChatTranscriptWindowSchema,
        ...relayedPendingRequestsFields,
      }),
      turnState: chatSubscribeTurnStateChangedServerFrameSchemaLive,
      range: openChatRangeResponseSchema,
      runtimeEvent: openRuntimeEventSchema,
      managedCommandsChanged:
        chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
      common: chatSubscribeCommonServerFrameSchemasWithRelayedRequests,
      skeletonChunk: chatSubscribeSkeletonChunkServerFrameSchemaV176,
      indexChanged: chatSubscribeIndexChangedServerFrameSchemaV181,
      portForwardsChanged:
        chatSubscribePortForwardsChangedServerFrameSchemaV166,
      messageDeliveryChanged: messageDeliveryChangedServerFrameSchemaV169,
    }).options,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
    openOpeningTranscriptWithUsage,
    chatSubscribeOpeningTranscriptStateServerFrameSchema,
    chatSendStatusSchema,
  ]),
);
export const chatSubscribeServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeSnapshotServerFrameSchema.extend({
      snapshot: chatSnapshotSchema,
    }),
    chatSubscribeTurnStateChangedServerFrameSchemaLive,
    chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
    chatSubscribePortForwardsChangedServerFrameSchemaV166,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchemaV169,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
    ...chatSubscribeCommonServerFrameSchemasLive,
    blockDeltaServerFrameSchema(runtimeEventSchema),
  ]),
);

const [
  queueAbortSteerV140,
  queueSettingsUpdateV140,
  queueSettingsRestampV140,
  ...clientFrameOptionsAfterSettingsV140
] = clientFrameOptionsAfterQueueSteerNow;
const chatSubscribeClientFrameSchemaOptionsV141 = [
  lazySchema(() =>
    z.object({
      ...sendClientFrameSchemaPreSteerRestartConfirm.shape,
      settings: chatRunSettingsSchemaPreProfileBinding,
    }),
  ),
  deleteMessageSuffixClientFrameSchemaLive,
  lazySchema(() =>
    z.object({
      ...editUserMessageClientFrameSchemaLive.shape,
      settings: chatRunSettingsSchemaPreProfileBinding,
    }),
  ),
  stopClientFrameSchemaLive,
  stopBackgroundItemClientFrameSchemaLive,
  stopAllBackgroundItemsClientFrameSchemaLive,
  resumeQueueClientFrameSchemaLive,
  queueEditClientFrameSchemaLive,
  queueCancelClientFrameSchemaLive,
  queueReorderClientFrameSchemaLive,
  lazySchema(() =>
    z.object({
      ...queueSteerNowClientFrameSchemaPreSteerRestartConfirm.shape,
      newSettings: chatRunSettingsSchemaPreProfileBinding
        .nullable()
        .default(null),
      restartConfirmed: z.boolean().default(false),
    }),
  ),
  queueAbortSteerV140,
  lazySchema(() =>
    z.object({
      ...queueSettingsUpdateV140.shape,
      settings: chatRunSettingsSchemaPreProfileBinding,
    }),
  ),
  lazySchema(() =>
    z.object({
      ...queueSettingsRestampV140.shape,
      settings: chatRunSettingsSchemaPreProfileBinding,
    }),
  ),
  ...clientFrameOptionsAfterSettingsV140,
] as const;
// The 1.44 client frames either side of `queueEdit`, so 1.47 can swap that one
// frame and keep every other frame and its position.
const chatSubscribeClientFrameSchemaOptionsBeforeQueueEditV144 = [
  lazySchema(() =>
    z.object({
      ...sendClientFrameSchemaPreSteerRestartConfirm.shape,
      settings: chatRunSettingsSchema,
    }),
  ),
  deleteMessageSuffixClientFrameSchemaLive,
  lazySchema(() =>
    z.object({
      ...editUserMessageClientFrameSchemaLive.shape,
      settings: chatRunSettingsSchema,
    }),
  ),
  stopClientFrameSchemaLive,
  stopBackgroundItemClientFrameSchemaLive,
  stopAllBackgroundItemsClientFrameSchemaLive,
  resumeQueueClientFrameSchemaLive,
] as const;
const chatSubscribeClientFrameSchemaOptionsAfterQueueEditV144 = [
  queueCancelClientFrameSchemaLive,
  queueReorderClientFrameSchemaLive,
  lazySchema(() =>
    z.object({
      ...queueSteerNowClientFrameSchemaPreSteerRestartConfirm.shape,
      newSettings: chatRunSettingsSchema.nullable().default(null),
      restartConfirmed: z.boolean().default(false),
    }),
  ),
  queueAbortSteerV140,
  lazySchema(() =>
    z.object({
      ...queueSettingsUpdateV140.shape,
      settings: chatRunSettingsSchema,
    }),
  ),
  lazySchema(() =>
    z.object({
      ...queueSettingsRestampV140.shape,
      settings: chatRunSettingsSchema,
    }),
  ),
  ...clientFrameOptionsAfterSettingsV140,
] as const;
const chatSubscribeClientFrameSchemaOptionsV144 = [
  ...chatSubscribeClientFrameSchemaOptionsBeforeQueueEditV144,
  queueEditClientFrameSchemaLive,
  ...chatSubscribeClientFrameSchemaOptionsAfterQueueEditV144,
] as const;
/**
 * 1.47: a queue edit may carry the workspace the edited prompt runs in. Its
 * entries are only the folders the edit changes; null leaves the prompt's
 * workspace as it was. Defaulted, so a frame from a client below 1.47 upgrades
 * to null through the live schema.
 */
const queueEditClientFrameSchemaV147 = lazySchema(() =>
  z.object({
    ...queueEditClientFrameSchemaLive.shape,
    worktreeIntent: worktreeIntentSchema.nullable().default(null),
  }),
);
const chatSubscribeClientFrameSchemaOptionsV147 = [
  ...chatSubscribeClientFrameSchemaOptionsBeforeQueueEditV144,
  queueEditClientFrameSchemaV147,
  ...chatSubscribeClientFrameSchemaOptionsAfterQueueEditV144,
] as const;
const chatSubscribeWindowedClientFrameSchemaV141 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV141,
    loadRangeClientFrameSchemaPreHeldRecords,
    resnapshotClientFrameSchema,
  ]),
);
/** The windowed client frames `chat.subscribe@1.44` through `1.46` accept. */
const chatSubscribeWindowedClientFrameSchemaV144 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV144,
    loadRangeClientFrameSchemaPreHeldRecords,
    resnapshotClientFrameSchema,
  ]),
);
/** The windowed client frames `chat.subscribe@1.47` through `1.52` accept. */
const chatSubscribeWindowedClientFrameSchemaV147 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV147,
    loadRangeClientFrameSchemaPreHeldRecords,
    resnapshotClientFrameSchema,
  ]),
);

/**
 * `1.54`: a person settles a request an agent raised. `answers` null skips a
 * question. The host checks who may act against the request's `responders`.
 */
const requestAnswerClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("requestAnswer"),
    ...ownerActionFrameFields,
    requestId: z.string(),
    answers: z.array(chatRequestAnswerSchema).nullable(),
  }),
);
const requestDecideClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("requestDecide"),
    ...ownerActionFrameFields,
    requestId: z.string(),
    decision: z.enum(["allowOnce", "allowInChat", "allowAlways", "deny"]),
    /** The person's note to the agent; only a denial carries one. */
    note: z.string().nullable(),
  }),
);
/**
 * The owner saves the secret a request asked for on this host, or skips it
 * with `null`. From `1.70` a secret for the host's environment is saved by the
 * app and answered with `requestSecretSaved`.
 * The only frame that carries the value: no frame, event or record the host
 * writes afterwards does.
 */
const requestProvideSecretClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("requestProvideSecret"),
    ...ownerActionFrameFields,
    requestId: z.string(),
    value: z.string().min(1).max(65_536).nullable(),
  }),
);
/**
 * The person's app saved the secret a request asked for in this host's
 * environment, or keeps the one saved there. It names the environment and
 * never carries the value.
 */
const requestSecretSavedClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("requestSecretSaved"),
    ...ownerActionFrameFields,
    requestId: z.string(),
    environmentId: z.string(),
  }),
);
/** Ends the running turn so the agent takes a settled request's answer now. */
const requestInterruptNowClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("requestInterruptNow"),
    ...ownerActionFrameFields,
    requestId: z.string(),
  }),
);
/**
 * Whether the chat is visible and focused on this client, sent on each
 * change. While a client who may act attends, a host pushes no notice of a
 * request it is shown, and keeps a permission prompt Auto's judge escalated
 * as a blocking card for a short while before it becomes a request. A client
 * below `1.54` cannot say so, and counts as attending a permission prompt
 * while it is subscribed. Not an action: no ack.
 */
const attentionClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("attention"),
    ...textFrameFields,
    ...chatReferenceFields,
    attending: z.boolean(),
  }),
);
// Older readers strip this optional hint. An unmarked stop can also be
// the first step of closing a background session.
const [sendV147, deleteV147, editV147, stopV147, ...afterStopV147] =
  chatSubscribeClientFrameSchemaOptionsV147;
const chatSubscribeClientFrameSchemaOptionsV154 = [
  sendV147,
  deleteV147,
  editV147,
  lazySchema(() =>
    z.object({
      ...stopV147.shape,
      fromStopButton: z.literal(true).optional(),
    }),
  ),
  ...afterStopV147,
  requestAnswerClientFrameSchema,
  requestDecideClientFrameSchema,
  requestInterruptNowClientFrameSchema,
  requestProvideSecretClientFrameSchema,
  attentionClientFrameSchema,
] as const;

/**
 * `1.64`: asks the host to retry history backfill on a chat whose history fact
 * is `pending`. Not an action: no ack; a transition publishes
 * `chatHistoryChanged` with an advanced revision.
 */
const retryHistoryBackfillClientFrameSchema = lazySchema(() =>
  z.object({
    kind: z.literal("retryHistoryBackfill"),
    ...textFrameFields,
    ...chatReferenceFields,
  }),
);
const chatSubscribeClientFrameSchemaOptionsV164 = [
  ...chatSubscribeClientFrameSchemaOptionsV154,
  retryHistoryBackfillClientFrameSchema,
] as const;

const chatSubscribeClientFrameSchemaOptionsV168 = [
  ...chatSubscribeClientFrameSchemaOptionsV164,
  lazySchema(() =>
    z.strictObject({
      ...textFrameFields,
      ...chatReferenceFields,
      kind: z.literal("resolveWaitingTriggers"),
    }),
  ),
  lazySchema(() =>
    z.strictObject({
      ...ownerActionFrameFields,
      kind: z.literal("dismissWaitingTrigger"),
      blockId: z.string().min(1).max(64),
    }),
  ),
] as const;

const chatSubscribeClientFrameSchemaOptionsV170 = [
  ...chatSubscribeClientFrameSchemaOptionsV168,
  requestSecretSavedClientFrameSchema,
] as const;

/**
 * `1.71`: `spoken` says the message's words were said aloud on a call. A typed
 * message leaves it out. The host stores it on the user row, whichever way the
 * message reaches a turn, and tells the agent.
 */
const [sendV170, ...afterSendV170] = chatSubscribeClientFrameSchemaOptionsV170;
const chatSubscribeClientFrameSchemaOptionsV171 = [
  lazySchema(() =>
    z.object({
      ...sendV170.shape,
      spoken: z.literal(true).optional(),
    }),
  ),
  ...afterSendV170,
] as const;

export const chatSubscribeClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV171,
    chatCheckSendSchema,
  ]),
);
/** The windowed client union `chat.subscribe@1.54` through `@1.59` ship. */
export const chatSubscribeWindowedClientFrameSchemaPreHeldRecords = lazySchema(
  () =>
    z.discriminatedUnion("kind", [
      ...chatSubscribeClientFrameSchemaOptionsV154,
      loadRangeClientFrameSchemaPreHeldRecords,
      resnapshotClientFrameSchema,
    ]),
);
/** The windowed client union `chat.subscribe@1.60` through `@1.63` ship. */
export const chatSubscribeWindowedClientFrameSchemaPreHistoryFact = lazySchema(
  () =>
    z.discriminatedUnion("kind", [
      ...chatSubscribeClientFrameSchemaOptionsV154,
      loadRangeClientFrameSchema,
      resnapshotClientFrameSchema,
    ]),
);
const chatSubscribeWindowedClientFrameSchemaV164 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV164,
    loadRangeClientFrameSchema,
    resnapshotClientFrameSchema,
  ]),
);
const chatSubscribeWindowedClientFrameSchemaV168 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV168,
    loadRangeClientFrameSchema,
    resnapshotClientFrameSchema,
  ]),
);
const chatSubscribeWindowedClientFrameSchemaV170 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV170,
    loadRangeClientFrameSchema,
    resnapshotClientFrameSchema,
  ]),
);
const chatSubscribeWindowedClientFrameSchemaV178 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV171,
    loadRangeClientFrameSchema,
    resnapshotClientFrameSchema,
  ]),
);
const chatSubscribeWindowedClientFrameSchemaV179 = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeClientFrameSchemaOptionsV171,
    loadRangeClientFrameSchema.extend({ request: chatLoadRangeRequestSchema }),
    resnapshotClientFrameSchema,
  ]),
);
export const chatSubscribeWindowedClientFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    ...chatSubscribeWindowedClientFrameSchemaV179.options,
    chatCheckSendSchema,
  ]),
);
export const chatSubscribeV141 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 41 } as const,
  openRequestSchema: chatSubscribeV140.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV141,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV141,
});

/**
 * 1.42: the delivery carries the opening's worktree obligation
 * (`worktreeIntent`), on both the snapshot and `messageDeliveryChanged`, so the
 * directory picker can show the worktree a seeded chat is waiting for. The host
 * strips it below 1.42 (`CHAT_SUBSCRIBE_DELIVERY_INTENT_MINOR`). A host below
 * 1.42 omits it, which parses to null: the picker shows the binding it has.
 *
 * It also carries `tool_call.feedbackDraft` on the tail and range rows; 1.37
 * through 1.41 bind the frozen rows, and the host strips the stamp below 1.42
 * (`CHAT_SUBSCRIBE_FEEDBACK_DRAFT_MINOR`). A host below 1.42 writes none.
 */
export const chatSubscribeV142 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 42 } as const,
  openRequestSchema: chatSubscribeV141.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaPreSlack,
  clientFrameSchema: chatSubscribeV141.clientFrameSchema,
});

/**
 * 1.43: a Slack message delivered to a bot's session is a user row of its
 * own kind (`slackUserMessageSchema`): its text and images, its Slack author
 * and the files it did not carry. One union arm and no key, frame or enum
 * value elsewhere: the user row (`messageAccepted`, the tail, a range) and the
 * queued prompt item carry it.
 *
 * PROJECTION, like `1.32`'s canvas annotations: `1.42` and every older line
 * bind payload unions without the arm, and the host renders a Slack message
 * for a peer below `1.43` as the plain user message it degrades to
 * (`chat-frame-compat.ts`). The open request and the client frames are
 * `1.42`'s, unchanged.
 *
 * A user row may also say `spoken`, a member's message spoken on a call.
 * Optional, so a peer below 1.43 strips it on decode and reads the row as the
 * plain message it is.
 *
 * A bot's question may say `multiSelect`: several of its options may be
 * picked. Optional, so a peer below 1.43 strips it on decode and draws the
 * question as one pick; `1.42` and every older line bind the assistant row
 * without it (`assistantMessageSchemaPreMultiSelect`).
 *
 * A member's row may say `questionAnswers`, the bot's questions it answers
 * together, and a question's settlement the `requestId` of that row (T167).
 * Both optional, so a peer below 1.43 strips them on decode and draws the
 * row's text and the settled card it always did; `1.42` and every older line
 * bind the rows without them.
 *
 * A member's row may say `repliesTo`, the message of its conversation the
 * member chose to reply to (T166). Optional, so a peer below 1.43 strips it on
 * decode and draws the row without its badge; `1.42` and every older line
 * bind the user row without it.
 *
 * A resume divider's trigger may carry `conversationMessage`, the member's
 * message a bot conversation delivery carried. Defaulted `null`, so a peer
 * below 1.43 drops it on decode and draws the divider it always did; `1.42`
 * and every older line bind the trigger without it
 * (`autonomousResumeTriggerSchemaPreConversationMessage`).
 */
export const chatSubscribeV143 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 43 } as const,
  openRequestSchema: chatSubscribeV142.openRequestSchema,
  serverFrameSchema:
    openChatSubscribeWindowedServerFrameSchemaPreProviderSelection,
  clientFrameSchema: chatSubscribeV142.clientFrameSchema,
});

/**
 * Optional provider dispatch provenance on durable event carriers.
 *
 * A resume divider's trigger's `conversationMessage` may carry `images`, the
 * images a bot conversation delivery carried. Defaulted `[]`, so a peer below
 * 1.44 drops it on decode and draws the divider it always did; `1.43` binds
 * the rows without it (`openMessageSchemaPreConversationImages`).
 */
export const chatSubscribeV144 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 44 } as const,
  openRequestSchema: chatSubscribeV143.openRequestSchema,
  serverFrameSchema:
    openChatSubscribeWindowedServerFrameSchemaPreFeedbackOrigin,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV144,
});

/** Bot feedback projections and canonical tool origins are reader-only additions. */
export const chatSubscribeV145 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 45 } as const,
  openRequestSchema: chatSubscribeV144.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaPreAccountWait,
  clientFrameSchema: chatSubscribeV144.clientFrameSchema,
});

/** Optional account wait on windowed snapshots and turn-state frames. */
export const chatSubscribeV146 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 46 } as const,
  openRequestSchema: chatSubscribeV145.openRequestSchema,
  serverFrameSchema:
    openChatSubscribeWindowedServerFrameSchemaPreQueuedWorktreeIntent,
  clientFrameSchema: chatSubscribeV145.clientFrameSchema,
});

/**
 * 1.47: a queued prompt's own workspace choice. `queueEdit` carries
 * `worktreeIntent`, the folders the edit changes (null: unchanged), and a
 * queued prompt item carries its `worktreeIntent`, on the snapshot's queue and
 * on `queueChanged`, so a client can show it while that row is edited.
 *
 * `1.46` and every older line bind the frozen prompt item and `queueEdit`. The
 * host strips the item's key below 1.47, and a client strips the frame's key
 * for a host below 1.47 (`CHAT_SUBSCRIBE_QUEUED_WORKTREE_INTENT_MINOR`). A
 * `queueEdit` from a client below 1.47 upgrades to `worktreeIntent: null`.
 */
export const chatSubscribeV147 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 47 } as const,
  openRequestSchema: chatSubscribeV146.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV147,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV147,
});
/** Durable ordinary-task links and the stamp from a successful Propose. */
export const chatSubscribeV148 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 48 } as const,
  openRequestSchema: chatSubscribeV147.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV148,
  clientFrameSchema: chatSubscribeV147.clientFrameSchema,
});

/**
 * 1.49: the open request's `expected` (see
 * {@link chatSubscribeOpenRequestSchemaV149}). Frames are 1.48's. The two
 * expectation closes are sent only in reply to an expectation, which only a
 * client on 1.49 or later sends.
 */
export const chatSubscribeV149 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 49 } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV149,
  serverFrameSchema: chatSubscribeV148.serverFrameSchema,
  clientFrameSchema: chatSubscribeV148.clientFrameSchema,
});

/** 1.50 carries the host's block for a sandbox the agent created. */
export const chatSubscribeV150 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 50 } as const,
  openRequestSchema: chatSubscribeV149.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV150,
  clientFrameSchema: chatSubscribeV149.clientFrameSchema,
});

/**
 * 1.51 carries a chat's open shells only, and shells on another host.
 * `managedCommands` rows carry `hostId`, `stopPending`, `starting` and
 * `statusUnknown`; shell start and restart cards carry `hostId`, and start
 * cards carry `lastStatus` and `deleted`. Below 1.51 the host omits shells on
 * another host and strips the new keys.
 */
export const chatSubscribeV151 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 51 } as const,
  openRequestSchema: chatSubscribeV150.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV151,
  clientFrameSchema: chatSubscribeV150.clientFrameSchema,
});

/**
 * 1.52: a tool call's `quotedPersonMessage`, the person's message a send to
 * them answers, on rows in snapshots, tails and ranges and on
 * `tool_call.completed`; the snapshot's `chatKind` and `personWriteRefusal`;
 * and `personWriteChanged`. Optional and reader-only. The open request is
 * 1.49's.
 *
 * `1.51` and every older line bind the frozen tool block and completed event
 * and never carry the person-write keys. The host strips them below 1.52 and
 * for a peer that has not negotiated yet
 * (`CHAT_SUBSCRIBE_QUOTED_PERSON_MESSAGE_MINOR`,
 * `CHAT_SUBSCRIBE_PERSON_WRITE_MINOR`); a client reading an older host simply
 * never sees them.
 */
export const chatSubscribeV152 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 52 } as const,
  openRequestSchema: chatSubscribeV151.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV152,
  clientFrameSchema: chatSubscribeV151.clientFrameSchema,
});

/**
 * 1.53: the bot's reaction to one of the person's messages, a tool call's
 * `personReaction`, on rows in snapshots, tails and ranges and on
 * `tool_call.completed`. Optional and reader-only. The open request and the
 * client frames are 1.52's: the person's own reaction is an ordinary send
 * whose content is one `personReaction` node (`host/courier/person-reaction.ts`).
 *
 * `1.52` and every older line bind the frozen tool block and completed event;
 * the host strips the key below 1.53
 * (`CHAT_SUBSCRIBE_PERSON_REACTION_MINOR`), and a client reading an older host
 * simply never sees it.
 */
export const chatSubscribeV153 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 53 } as const,
  openRequestSchema: chatSubscribeV152.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV153,
  clientFrameSchema: chatSubscribeV152.clientFrameSchema,
});

/**
 * 1.54: requests an agent raises for a person. The snapshot carries
 * `pendingRequests`; `requestOpened`, `requestChanged` and `requestClosed`
 * keep it current; rows carry the request stamp on `tool_call`, `approval`
 * and `file_change` blocks, and the running turn's `blockDelta` carries it as
 * `request.stamped`; the events carry the `request.*` types. A client settles
 * a request with `requestAnswer`, `requestDecide` or `requestProvideSecret`,
 * asks for `requestInterruptNow`, and says whether it is looking at the chat
 * with `attention`. The open request is 1.49's; the rest is 1.53's.
 *
 * `1.53` and every older line bind the frozen blocks, events and action set.
 * The host strips the stamp and drops the events below 1.54
 * (`CHAT_SUBSCRIBE_REQUEST_MINOR`), and shows such a peer an open permission
 * request as an ordinary approval card.
 */
export const chatSubscribeV154 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 54 } as const,
  openRequestSchema: chatSubscribeV153.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV154,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreHeldRecords,
});

/** 1.55 reports when a turn waits for its previous run to retire. */
export const chatSubscribeV155 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 55 } as const,
  openRequestSchema: chatSubscribeV154.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV155,
  clientFrameSchema: chatSubscribeV154.clientFrameSchema,
});

/**
 * 1.56 is 1.55's schema; a host serving it handles reactions
 * (`CHAT_SUBSCRIBE_PERSON_REACTION_HOST_MINOR`). Coupled to the reactions host PR in the root repository. Do not advance the root pin across this commit without it.
 */
export const chatSubscribeV156 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: 56 } as const,
  openRequestSchema: chatSubscribeV155.openRequestSchema,
  serverFrameSchema: chatSubscribeV155.serverFrameSchema,
  clientFrameSchema: chatSubscribeV155.clientFrameSchema,
});

/** External messages and reply stamps extend the 1.56 frames. */
export const chatSubscribeV157 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_EXTERNAL_MESSAGE_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV156.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV157,
  clientFrameSchema: chatSubscribeV156.clientFrameSchema,
});

/** A connector proposal on a tool completion and its transcript row. */
export const chatSubscribeV158 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_CONNECTOR_PROPOSAL_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV157.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV158,
  clientFrameSchema: chatSubscribeV157.clientFrameSchema,
});

/**
 * 1.59: a send to the person's `nextSteps`, the messages it offers the person
 * to send back with one click, on rows in snapshots, tails and ranges and on
 * `tool_call.completed`. Optional and reader-only. The open request and the
 * client frames are 1.58's.
 *
 * `1.58` and every older line bind the frozen tool block and completed event;
 * the host strips the key below 1.59
 * (`CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR`), and a client reading an older
 * host simply never sees it.
 */
export const chatSubscribeV159 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_REPLY_NEXT_STEPS_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV158.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV159,
  clientFrameSchema: chatSubscribeV158.clientFrameSchema,
});

/**
 * 1.60: held records. A `loadRange` may name records its client holds, each
 * at the tag it came with (`held`); a `range` answer carries the tags of the
 * records it serves whole (`recordTags`) and leaves out the bodies of declared
 * records that have not changed (`omitted`). The rules are on
 * `TRANSCRIPT_RANGE_HELD_RECORDS_MAX` in `subscribe-windowed.ts`.
 *
 * Everything else is 1.59's. A request without `held` gets every record
 * whole, and a client sends `held` only on 1.60 or later
 * (`chatSubscribeSupportsHeldRecords`), so neither peer needs a projection.
 */
export const chatSubscribeV160 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_HELD_RECORDS_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV159.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV160,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaPreHistoryFact,
});

/**
 * 1.61: `skillChange`, the change an agent made to a skill, on the tool block
 * of the card the host writes for it: on rows in snapshots, tails and ranges
 * and on `tool_call.completed`. Optional and reader-only. The open request and
 * the client frames are 1.60's.
 *
 * `1.60` and every older line bind the frozen tool block and completed event
 * and are sent no such card: the host drops the completion and projection
 * drops the block from rows (`CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR`). A client
 * reading an older host simply never sees one.
 */
export const chatSubscribeV161 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_SKILL_CHANGE_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV160.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV161,
  clientFrameSchema: chatSubscribeV160.clientFrameSchema,
});

export const chatSubscribeV162 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_TRIGGER_PROPOSAL_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV161.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV162,
  clientFrameSchema: chatSubscribeV161.clientFrameSchema,
});

/**
 * 1.63: per-subscriber `chatRole`, `accessVerdict` and `publication` on the
 * snapshot, and `accessPublicationChanged` on every change. Below 1.63 the host
 * drops the change frame and strips all three keys from snapshots
 * (`CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR`).
 */
export const chatSubscribeV163 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_ACCESS_PUBLICATION_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV162.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV163,
  clientFrameSchema: chatSubscribeV162.clientFrameSchema,
});

/**
 * 1.64: every committed-kind chat carries a revisioned live `history` fact on
 * the snapshot (`{ value, revision }`), restates transitions on
 * `chatHistoryChanged`, and accepts `retryHistoryBackfill` while `pending`.
 *
 * `1.63` and every older line receive no `chatHistoryChanged` frame, strip
 * `history` off snapshots (`CHAT_SUBSCRIBE_HISTORY_FACT_MINOR`), and do not
 * accept `retryHistoryBackfill`.
 */
export const chatSubscribeV164 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_HISTORY_FACT_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV163.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV164,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV164,
});
/**
 * 1.65: a host serving it ends the running turn at its next step gap for a
 * person's steer whose settings differ from the turn's, except settings the
 * turn's harness switches to mid-turn, which fold in with the message; the
 * active turn names those (`midTurnSettings`)
 * (`CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR`). Otherwise 1.64's schema.
 */
export const chatSubscribeV165 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_STEER_SETTINGS_RESTART_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV164.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV165,
  clientFrameSchema: chatSubscribeV164.clientFrameSchema,
});

/**
 * 1.66: the agent's forwards, on the snapshot and `portForwardsChanged`, may
 * be on any port from 1. `1.65` and every older line from `1.14` are sent
 * only the forwards whose ports are all 1024 or above
 * (`CHAT_SUBSCRIBE_LOW_PORT_FORWARDS_MINOR`).
 */
export const chatSubscribeV166 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_LOW_PORT_FORWARDS_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV165.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV166,
  clientFrameSchema: chatSubscribeV165.clientFrameSchema,
});

/**
 * 1.67: a Codex chat's latest goal on the snapshot (`codexGoal`) and
 * `codexGoalChanged` on every change. The open request and the client frames
 * are 1.66's.
 *
 * `1.66` and every older line receive no `codexGoalChanged` frame and strip
 * `codexGoal` off snapshots (`CHAT_SUBSCRIBE_CODEX_GOAL_MINOR`).
 */
export const chatSubscribeV167 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_CODEX_GOAL_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV166.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV167,
  clientFrameSchema: chatSubscribeV166.clientFrameSchema,
});

/** A foreground request activates only the sending subscription. Status stays private. */
export const chatSubscribeV168 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_DEFERRED_TRIGGER_PROPOSAL_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV167.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV168,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV168,
});

/**
 * 1.69: the delivery names the person who sent the opening (`senderUserId`),
 * on the snapshot's `messageDelivery` and on `messageDeliveryChanged`. The
 * open request and the client frames are 1.68's.
 *
 * `1.68` and every older line are sent the delivery without the key
 * (`CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR`).
 */
export const chatSubscribeV169 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_DELIVERY_SENDER_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV168.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV169,
  clientFrameSchema: chatSubscribeV168.clientFrameSchema,
});

/**
 * 1.70: a secret an agent asked for is saved in the host's environment by the
 * person's own app, which then says so with `requestSecretSaved`. The
 * snapshot's `environmentSecretsUsable` says whether programs on the host get
 * the environment's secrets. The open request is 1.69's.
 *
 * `1.69` and every older line send no such frame, see it in no `actionAck`,
 * and are sent the snapshot without the field
 * (`CHAT_SUBSCRIBE_SECRET_SAVED_MINOR`).
 */
export const chatSubscribeV170 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_SECRET_SAVED_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV169.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV170,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV170,
});

/**
 * 1.71: a `send` may say its words were spoken on a call (`spoken`), and a
 * queued prompt carries the mark on the snapshot's queue and on `queueChanged`.
 * The open request is 1.70's.
 *
 * `1.70` and every older line send no such mark and are sent queued prompts
 * without it (`CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR`). The stored user row has had
 * the key since 1.43.
 */
export const chatSubscribeV171 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_SPOKEN_SEND_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV170.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV171,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV178,
});

/**
 * `chat.subscribe@1.72`: Focused view's own index.
 *
 * The open request may carry `focused: { ruleVersion }`
 * ({@link chatSubscribeOpenRequestSchemaV172}). A host that holds a complete
 * Focused index at that version answers `snapshot.focusedIndex`, and that
 * subscription is then numbered in the Focused index throughout; see
 * `focusedIndexFieldsV172`. A second subscription of the same chat without
 * `focused` is the whole transcript, as on 1.71. Client frames are 1.71's:
 * `loadRange` keeps its shape, its ordinals are the subscription's.
 *
 * `1.71` and every older line never see the three additions
 * (`CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR`).
 */
export const chatSubscribeV172 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_FOCUSED_INDEX_MINOR,
  } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV172,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV172,
  clientFrameSchema: chatSubscribeV171.clientFrameSchema,
});

/** A bounded index suffix on the snapshot. Earlier peers still reindex. */
export const chatSubscribeV173 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_INDEX_SUFFIX_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV172.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV173,
  clientFrameSchema: chatSubscribeV172.clientFrameSchema,
});

/**
 * A bot's outside conversations on top of 1.73's index suffix. The host
 * strips connectorPost, connectorLine and answersEvent for older readers,
 * omits webhook cards and suppresses connector_line.stamped. Unknown fields
 * nested inside messages still go to older readers, which drop them.
 */
export const chatSubscribeV174 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_OUTSIDE_CONVERSATIONS_MINOR,
  } as const,
  openRequestSchema: chatSubscribeV173.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV174,
  clientFrameSchema: chatSubscribeV173.clientFrameSchema,
});

/**
 * `chat.subscribe@1.75`: the chat before its first snapshot.
 *
 * The open request may carry `openingTranscript: true`
 * ({@link chatSubscribeOpenRequestSchemaV175}), and the host may answer with one
 * `openingTranscript` frame ahead of the first `snapshot`; see
 * `openingTranscriptFields`. A host that has nothing to wait for sends none.
 * `openingTranscriptState` takes back what it may no longer show.
 * Client frames are 1.74's; of them only `loadRange` is answered before the
 * first `snapshot`.
 *
 * `1.74` and every older line cannot ask, so they are sent no such frame
 * (`CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR`).
 */
export const chatSubscribeV175 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_OPENING_TRANSCRIPT_MINOR,
  } as const,
  openRequestSchema: chatSubscribeOpenRequestSchemaV175,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV175,
  clientFrameSchema: chatSubscribeV174.clientFrameSchema,
});

export const chatSubscribeV176 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_OUTSIDE_ACTIVITY_MINOR,
  },
  openRequestSchema: chatSubscribeV175.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV176,
  clientFrameSchema: chatSubscribeV175.clientFrameSchema,
});

/** The owner's other computers can appear in the opening list. The
 * frame is unchanged. An earlier window still needs every chat on this host. */
export const chatSubscribeV177 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: {
    major: 1,
    minor: CHAT_SUBSCRIBE_OPENING_ELSEWHERE_MINOR,
  },
  openRequestSchema: chatSubscribeV176.openRequestSchema,
  serverFrameSchema: chatSubscribeV176.serverFrameSchema,
  clientFrameSchema: chatSubscribeV176.clientFrameSchema,
});

export const chatSubscribeV178 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: CHAT_SUBSCRIBE_WORKER_ANSWER_MINOR },
  openRequestSchema: chatSubscribeV177.openRequestSchema,
  serverFrameSchema: chatSubscribeV177.serverFrameSchema,
  clientFrameSchema: chatSubscribeV177.clientFrameSchema,
});

export const chatSubscribeV179 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: CHAT_SUBSCRIBE_HELD_TURN_MINOR },
  openRequestSchema: chatSubscribeV178.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV179,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchemaV179,
});

/** Read the outcome of a send on the resubscribed chat. */
export const chatSubscribeV180 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: CHAT_SUBSCRIBE_SEND_CHECK_MINOR },
  openRequestSchema: chatSubscribeV179.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV180,
  clientFrameSchema: chatSubscribeWindowedClientFrameSchema,
});

const providerUsageFrames = windowedFramesSinceOutsideActivity(
  openChatRangeResponseSchema,
  openRuntimeEventSchema,
  chatTranscriptDerivedSchema,
  openOpeningTranscriptWithUsage,
  chatSubscribeIndexChangedServerFrameSchemaV181,
  pendingRequestsFields,
  chatSubscribeCommonServerFrameSchemasOpenHarnessV171,
);

export const chatSubscribeV181 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: CHAT_SUBSCRIBE_PROVIDER_USAGE_MINOR },
  openRequestSchema: chatSubscribeV180.openRequestSchema,
  serverFrameSchema: lazySchema(() =>
    z.discriminatedUnion("kind", [
      ...providerUsageFrames.options,
      chatSendStatusSchema,
    ]),
  ),
  clientFrameSchema: chatSubscribeV180.clientFrameSchema,
});

const relayedRequestFrames = windowedFramesSinceOutsideActivity(
  openChatRangeResponseSchema,
  openRuntimeEventSchema,
  chatTranscriptDerivedSchema,
  openOpeningTranscriptWithUsage,
  chatSubscribeIndexChangedServerFrameSchemaV181,
  relayedPendingRequestsFields,
  chatSubscribeCommonServerFrameSchemasWithRelayedRequests,
);

export const chatSubscribeV182 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: CHAT_SUBSCRIBE_RELAYED_PERMISSION_MINOR },
  openRequestSchema: chatSubscribeV181.openRequestSchema,
  serverFrameSchema: lazySchema(() =>
    z.discriminatedUnion("kind", [
      ...relayedRequestFrames.options,
      chatSendStatusSchema,
    ]),
  ),
  clientFrameSchema: chatSubscribeV181.clientFrameSchema,
});

const chatSubscribeCommonServerFrameSchemasLive = [
  ...buildChatSubscribeCommonServerFrameSchemas({
    message: userMessageSchema,
    queue: chatQueueStateSchema,
    event: chatEventSchema,
    action: chatActionSchema,
    approval: chatApprovalStateSchema,
    fileEditApproval: chatFileEditApprovalStateSchema,
    interviewAnswered: interviewAnsweredServerFrameSchema,
    interviewErrored: interviewErroredServerFrameSchema,
    extraQueueChangedFields: {
      sendWouldQueue: lazySchema(() => z.boolean().optional()),
    },
    extraActionAckFields: {
      ...fallbackGraceHoldLeaseFields,
      ...draftImageAckCauseFields,
      ...steerRestartAckFields,
    },
  }),
  ...requestServerFrames(chatRequestSchema),
];
export const chatSubscribeWindowedServerFrameSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchema,
    }),
    chatSubscribeSkeletonChunkServerFrameSchemaV176,
    chatSubscribeAccumulatedChangesServerFrameSchema,
    chatSubscribeIndexChangedServerFrameSchemaV181,
    chatSubscribeRangeServerFrameSchema.extend({
      range: chatRangeResponseSchema,
    }),
    chatSubscribeTurnStateChangedServerFrameSchemaLive,
    chatSubscribeManagedCommandsChangedServerFrameSchemaV151,
    chatSubscribePortForwardsChangedServerFrameSchemaV166,
    chatSubscribeHeldUpdatesChangedServerFrameSchema,
    chatSubscribeThinkingTokensServerFrameSchema,
    messageDeliveryChangedServerFrameSchemaV169,
    chatSubscribePersonWriteChangedServerFrameSchema,
    chatSubscribeAccessPublicationChangedServerFrameSchema,
    chatSubscribeHistoryChangedServerFrameSchema,
    chatSubscribeCodexGoalChangedServerFrameSchema,
    waitingTriggerStatusServerFrameSchema,
    chatSubscribeOpeningTranscriptServerFrameSchema,
    chatSubscribeOpeningTranscriptStateServerFrameSchema,
    chatSendStatusSchema,
    ...chatSubscribeCommonServerFrameSchemasLive,
    blockDeltaServerFrameSchema(runtimeEventSchema),
  ]),
);

// Only replace the frames carrying record bodies or index parts.
function controlFrame<T extends { shape: { kind: { value: string } } }>(
  frame: T,
): frame is Exclude<
  T,
  {
    shape: {
      kind: {
        value: "snapshot" | "range" | "openingTranscript" | "skeletonChunk";
      };
    };
  }
> {
  const kind = frame.shape.kind.value;
  return (
    kind !== "snapshot" &&
    kind !== "range" &&
    kind !== "openingTranscript" &&
    kind !== "skeletonChunk"
  );
}
const recordSkeletonFrame = lazySchema(() =>
  chatSubscribeSkeletonChunkServerFrameSchemaV176.extend({
    chunk: chatSkeletonChunkSchemaV176.extend(recordIndexFields),
  }),
);
const taggedFields = { recordTags: transcriptRecordTagsSchema };
// A held turn proves neither the owner set nor the projected tags for record subscriptions.
const recordRangeFields = {
  ...taggedFields,
  heldTurn: lazySchema(() => z.never().optional()),
};
export const openChatSubscribeWindowedServerFrameSchemaV183 = lazySchema(() => {
  const tail = openChatTranscriptWindowSchema
    .extend(taggedFields)
    .refine(exactTags);
  const snapshot = relayedRequestFrames.options[0].shape.snapshot
    .safeExtend({
      ...turnBatchFields,
      tail,
      openingRows: z
        .array(tail)
        .min(1)
        .max(MAX_OPENING_ROWS)
        .refine(orderedOpeningRows)
        .optional(),
    })
    .refine(completeRoster);
  return z.discriminatedUnion("kind", [
    relayedRequestFrames.options[0].extend({ snapshot }),
    openOpeningTranscriptWithUsage.extend({ tail }),
    chatSubscribeRangeServerFrameSchemaOpenHarnessV143.extend({
      range: openChatRangeResponseSchema
        .safeExtend(recordRangeFields)
        .refine(exactTags),
    }),
    recordSkeletonFrame,
    ...openRecordFrames.options,
    ...chatSubscribeV182.serverFrameSchema.options.filter(controlFrame),
  ]);
});
export const chatSubscribeWindowedServerFrameSchemaV183 = lazySchema(() => {
  const tail = chatTranscriptWindowSchema
    .extend(taggedFields)
    .refine(exactTags);
  return z.discriminatedUnion("kind", [
    chatSubscribeWindowedSnapshotServerFrameSchema.extend({
      snapshot: chatWindowedSnapshotSchema
        .safeExtend({
          ...turnBatchFields,
          tail,
          openingRows: z
            .array(tail)
            .min(1)
            .max(MAX_OPENING_ROWS)
            .refine(orderedOpeningRows)
            .optional(),
        })
        .refine(completeRoster),
    }),
    chatSubscribeOpeningTranscriptServerFrameSchema.extend({ tail }),
    chatSubscribeRangeServerFrameSchema.extend({
      range: chatRangeResponseSchema
        .safeExtend(recordRangeFields)
        .refine(exactTags),
    }),
    recordSkeletonFrame,
    ...closedRecordFrames.options,
    ...chatSubscribeWindowedServerFrameSchema.options.filter(controlFrame),
  ]);
});
export type OpenChatSubscribeWindowedServerFrameV183 = z.infer<
  typeof openChatSubscribeWindowedServerFrameSchemaV183
>;
export type ChatSubscribeWindowedServerFrameV183 = z.infer<
  typeof chatSubscribeWindowedServerFrameSchemaV183
>;

export const chatSubscribeV183 = defineStreamRpcContract({
  method: "chat.subscribe",
  schemaVersion: { major: 1, minor: CHAT_SUBSCRIBE_RECORDS_MINOR },
  openRequestSchema: chatSubscribeV182.openRequestSchema,
  serverFrameSchema: openChatSubscribeWindowedServerFrameSchemaV183,
  clientFrameSchema: lazySchema(() =>
    z.discriminatedUnion("kind", [
      ...chatSubscribeClientFrameSchemaOptionsV171,
      loadRangeClientFrameSchema.extend({
        request: chatLoadRangeRequestSchemaV178.extend({
          heldTurn: z.never().optional(),
        }),
      }),
      resnapshotClientFrameSchema,
      chatCheckSendSchema,
      readTurnSchema,
      releaseTurnSchema,
    ]),
  ),
});
export type ChatSubscribeWindowedClientFrameV183 = z.infer<
  typeof chatSubscribeV183.clientFrameSchema
>;

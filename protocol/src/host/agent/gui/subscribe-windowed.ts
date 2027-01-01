import { z } from "zod";

import {
  defineRpcContract,
  defineUpgradePath,
} from "@traycer/protocol/framework/index";
import { chatSchema } from "@traycer/protocol/persistence/epic/chat";
import {
  chatEventSchema,
  chatEventSchemaPreProviderSelection,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  openChatEventSchema,
  openChatEventSchemaPreProviderSelection,
  openChatEventSchemaPreRequest,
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
  openMessageSchemaPreSlack,
  openMessageSchemaPreNotApplied,
  openMessageSchemaPreCanvas,
  openMessageSchemaPreHtml,
  openMessageSchemaPreArtifact,
  openMessageSchemaPreConversation,
  openMessageSchemaPreMcpApp,
  openMessageSchemaPreDelivery,
} from "@traycer/protocol/host/agent/gui/open-harness-wire";
import {
  messageSchema,
  messageSchemaPreFeedbackOrigin,
  messageSchemaPreMessageDelivery,
  messageSchemaPreBrowser,
  messageSchemaPreFallback,
  messageSchemaPreMcpApp,
  messageSchemaPreReceipt,
  messageSchemaPreShellHost,
} from "@traycer/protocol/persistence/epic/messages";
import {
  tokenUsageSchema,
  tokenUsageSchemaPreCostEstimated,
} from "@traycer/protocol/persistence/epic/foundation";
import type {
  OpenChatEvent,
  OpenMessage,
} from "@traycer/protocol/persistence/epic/open-harness-records";
import {
  checkpointArtifactTagSchema,
  checkpointArtifactTagSchemaPreHtml,
  checkpointFileOperationSchema,
} from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import {
  diffSourceSchema,
  fileEditReasonSchema,
} from "@traycer/protocol/persistence/epic/content-blocks";
import {
  rowSkeletonEntrySchema,
  rowSkeletonEntrySchemaV153,
  rowSkeletonEntrySchemaV172,
  rowSkeletonEntrySchemaV176,
  type RowSkeletonEntry,
} from "@traycer/protocol/persistence/chat-transcript/row-skeleton";
import { transcriptRowContextSchema } from "@traycer/protocol/persistence/chat-transcript/row-context";
import {
  transcriptRowContextSchemaPreCommandCode,
  transcriptRowContextSchemaPreFallback,
} from "@traycer/protocol/persistence/chat-transcript/row-context";
import {
  interviewAnswerabilitySchema,
  judgeInterviewAnswerability,
  type InterviewAnswerability,
} from "@traycer/protocol/persistence/chat-transcript/interview-answerability";
import { latestAssistantAuthFailureTurnKey } from "@traycer/protocol/persistence/chat-transcript/provider-auth-failure";
import {
  LOCATOR_MESSAGE_TEXT_MAX_CHARS,
  transcriptRowLocatorSchema,
  type TranscriptRowLocator,
} from "@traycer/protocol/persistence/chat-transcript/locate-row";
import {
  restorableSetupInterruptionSchema,
  selectRestorableSetupInterruption,
  type RestorableSetupInterruption,
} from "@traycer/protocol/persistence/chat-transcript/setup-interruption";
import { utf8ByteLength } from "@traycer/protocol/utils/text/utf8";
import {
  providerUsageSchema,
  runtimeTodoStatusSchema,
} from "@traycer/protocol/host/agent/gui/agent-runtime";
import { lazySchema } from "@traycer/protocol/framework/lazy-schema";

/**
 * The pinned todo stack's state, as the host folds it. Modelled here rather
 * than in the GUI because only the host sees the whole transcript once the
 * client holds a window, and the published index stores the same shape.
 */
export const pinnedTodoItemSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    // Reuse the runtime enum so changes in harness adapters stay in sync.
    status: runtimeTodoStatusSchema,
    text: z.string(),
    priority: z.string().nullable(),
    activeForm: z.string().nullable(),
  }),
);
export type PinnedTodoItem = z.infer<typeof pinnedTodoItemSchema>;

export const pinnedTodoSnapshotSchema = lazySchema(() =>
  z.object({
    id: z.string(),
    items: z.array(pinnedTodoItemSchema),
  }),
);
export type PinnedTodoSnapshot = z.infer<typeof pinnedTodoSnapshotSchema>;

/**
 * # The windowed `chat.subscribe` line
 *
 * Frames for a transcript served as a bounded snapshot, a session-long row
 * skeleton, and on-demand body ranges.
 *
 * ## Version implies behaviour; there is no `windowed` flag
 *
 * A peer that negotiates this line gets windowed frames, with no per-connection
 * opt-in or full-snapshot mode on the same line. A peer too old for this
 * negotiates an older minor and the host serves it whole snapshots from its own
 * fallback path. One mode per version keeps peers from disagreeing about
 * which kind of snapshot to expect.
 *
 * ## The 1 MiB frame invariant
 *
 * The relay reclassifies any body over 1 MiB onto the BULK QoS lane
 * PER-MESSAGE (`host-transport/chunking.ts`), where it can be reordered
 * against INTERACTIVE deltas. Same-pump ordering is the whole safety argument
 * for serving ranges on the subscribe stream, so it holds only while every
 * frame here stays under that threshold. Two consequences are structural
 * rather than advisory:
 *
 * - the skeleton is delivered in CHUNKS, never as one array, because a
 *   20k-row skeleton is ~1-2 MB;
 * - `indexChanged` carries a DELTA, never a fresh index.
 *
 * ## The coordinate
 *
 * A row is addressed by its ORDINAL - its index in canonical order
 * (`persistence/chat-transcript/row-order.ts`) under a given
 * `transcriptEpoch`. Ordinals are only meaningful relative to their epoch, so
 * every frame that names one also names the epoch, and every response carries
 * the row IDS it is answering for. A client that receives a range whose ids do
 * not match its skeleton at that span discards it and refetches. That is what
 * turns a missed coordinate invalidation into a wasted round trip instead of bodies
 * rendered under the wrong rows.
 */

/**
 * Bound on a client-chosen `requestId`.
 *
 * The host reserves a FIXED number of bytes for the range frame's envelope when
 * it budgets a response (`TRANSCRIPT_RANGE_ENVELOPE_RESERVE_BYTES`), and
 * `requestId` is the only envelope field the client fills in. Without a bound
 * here that reserve would be a guess about a value the other side controls -
 * i.e. a way to push the frame past the relay's 1 MiB threshold from outside
 * the host. 128 is far more than any id generator needs.
 */
export const RANGE_REQUEST_ID_MAX_CHARS = 128;

/**
 * And a CHARSET, because a character bound is not a byte bound.
 *
 * The reserve is measured in bytes; `z.string().max(128)` counts UTF-16 code
 * units. `"\u0000".repeat(128)` satisfies that bound and JSON-encodes to 770
 * bytes - it escapes to six characters each - against 130 for 128 ASCII
 * characters, exceeding a 512-byte reserve on its own. Each allowed character
 * costs one byte without JSON escaping, plus two quotes for the whole id.
 */
export const RANGE_REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

/** A `requestId` bounded in bytes, not just in code units. */
export const rangeRequestIdSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(RANGE_REQUEST_ID_MAX_CHARS)
    .regex(RANGE_REQUEST_ID_PATTERN),
);

/**
 * Bound on the host-minted accumulated-change digest.
 *
 * Bounded for the same class of reason as `requestId`: it appears once per
 * summary and the snapshot carries every summary, so an unbounded token would
 * multiply by the number of files a chat has touched.
 */
export const ACCUMULATED_CHANGE_DIGEST_MAX_CHARS = 128;

/**
 * The chat record includes the title, settings, archive state and identity.
 * Omit only messages and events from `chatSchema` so new fields appear
 * automatically. The transcript arrives as a skeleton and body ranges.
 */
export const chatRecordSchema = lazySchema(() =>
  chatSchema.omit({
    messages: true,
    events: true,
  }),
);
export type ChatRecord = z.infer<typeof chatRecordSchema>;

/**
 * The snapshot carries `accumulatedFileChangeCount`. The `accumulatedChanges`
 * stream carries summaries without before or after contents. The unary
 * `chat.readAccumulatedFileChange` call fetches contents on demand over the
 * BULK lane, independently of the delta stream.
 */
export const chatAccumulatedFileChangeSummarySchema = lazySchema(() =>
  z.object({
    filePath: z.string(),
    operation: checkpointFileOperationSchema,
    diffSource: diffSourceSchema,
    reason: fileEditReasonSchema,
    undoable: z.boolean(),
    /**
     * Whether contents are fetchable at all. A change whose diff source is
     * `none` has no before/after to ask for, and the client must render it as a
     * plain row rather than offering a diff that would come back empty.
     */
    hasContents: z.boolean(),
    /**
     * Which VERSION of this file's accumulated change the summary describes.
     *
     * Opaque to the client: echo it verbatim on
     * {@link chatReadAccumulatedFileChangeRequestSchema}, never parse it. The host
     * mints it and is free to change how.
     *
     * Present because a path is not a version. The client renders the summary
     * (operation, reason, undoable) at one instant and asks for contents at
     * another, and the agent can edit the same file in between - so a request
     * keyed on `{chatId, path}` alone can pair NEWER bodies with the STALE
     * metadata still on screen, with nothing in either message able to detect it.
     * The digest makes that a rejected request rather than a wrong diff.
     */
    digest: z.string().max(ACCUMULATED_CHANGE_DIGEST_MAX_CHARS),
    /**
     * The `+`/`-` the panel shows BEFORE anyone opens a diff, host-computed
     * because the client holds no contents to count from.
     *
     * `null` when there is nothing to count: a change whose `diffSource` is
     * `none` has no before/after at all, which the panel must render as a bare
     * row rather than as a zero-line diff. Distinct from `{0, 0}`, which means
     * "counted, and the file came back unchanged".
     *
     * The active turn is NOT counted here. Its rows carry per-edit streaming
     * counts the panel already overlays, and the host only recomputes cumulative
     * contents at turn end - so a host-computed value mid-turn would be the
     * stale one, and would replace a live number with an older one.
     */
    counts: z
      .object({
        additions: z.number().int().nonnegative(),
        deletions: z.number().int().nonnegative(),
      })
      .nullable(),
    artifact: checkpointArtifactTagSchema.nullish(),
  }),
);
export type ChatAccumulatedFileChangeSummary = z.infer<
  typeof chatAccumulatedFileChangeSummarySchema
>;

/**
 * Request for `chat.readAccumulatedFileChange`. Its unary response can
 * travel on BULK above 1 MiB because this read needs no ordering against
 * stream deltas.
 */
export const chatReadAccumulatedFileChangeRequestSchema = lazySchema(() =>
  z.object({
    /**
     * Live sessions are keyed by `(epicId, chatId)`, matching
     * `chatReferenceFields`.
     */
    epicId: z.string(),
    chatId: z.string(),
    filePath: z.string(),
    /** Copied verbatim from the summary being displayed. */
    digest: z.string().max(ACCUMULATED_CHANGE_DIGEST_MAX_CHARS),
  }),
);
export type ChatReadAccumulatedFileChangeRequest = z.infer<
  typeof chatReadAccumulatedFileChangeRequestSchema
>;

/**
 * Contents for one accumulated change.
 *
 * `stale: true` is the answer when the digest names a version the host no
 * longer holds - the file was edited again between render and click. It carries
 * no contents, and the client re-reads the summary rather than showing a diff
 * whose metadata describes a different edit. Modelled as a normal response
 * rather than an error because it is an ordinary race, not a fault.
 */
export const chatReadAccumulatedFileChangeResponseSchema = lazySchema(() =>
  z.discriminatedUnion("stale", [
    z.object({
      stale: z.literal(false),
      beforeContent: z.string().nullable(),
      afterContent: z.string().nullable(),
    }),
    z.object({ stale: z.literal(true) }),
  ]),
);
export type ChatReadAccumulatedFileChangeResponse = z.infer<
  typeof chatReadAccumulatedFileChangeResponseSchema
>;

/**
 * The contents fetch behind an accumulated-change summary.
 *
 * Registered `degrade: { kind: "unsupported" }`, which is what lets a GUI fall
 * back to its legacy full-contents-in-snapshot path against an older host
 * rather than failing the panel. Safe to register immediately, unlike the
 * windowed stream line: a unary method flips no negotiation, so a client that
 * never calls it is unaffected by its presence.
 */
export const chatReadAccumulatedFileChangeV10 = defineRpcContract({
  method: "chat.readAccumulatedFileChange",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatReadAccumulatedFileChangeRequestSchema,
  responseSchema: chatReadAccumulatedFileChangeResponseSchema,
});

/** Paths select from this chat's checkpoints. They are never read directly. */
export const undoScopeSchema = lazySchema(() =>
  z.object({
    checkpointId: z.string().nullable(),
    fromMessageId: z.string().nullable(),
    filePaths: z.array(z.string()).nullable(),
    revertArtifacts: z.boolean(),
  }),
);
export type UndoScope = z.infer<typeof undoScopeSchema>;

const chatPreviewUndoRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    scope: undoScopeSchema,
  }),
);
export type ChatPreviewUndoRequest = z.infer<
  typeof chatPreviewUndoRequestSchema
>;

const chatPreviewUndoResponseSchema = lazySchema(() =>
  z.object({
    changes: z.array(
      z.object({
        filePath: z.string(),
        artifact: checkpointArtifactTagSchema.nullable(),
      }),
    ),
  }),
);
export type ChatPreviewUndoResponse = z.infer<
  typeof chatPreviewUndoResponseSchema
>;

export const chatPreviewUndoV10 = defineRpcContract({
  method: "chat.previewUndo",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatPreviewUndoRequestSchema,
  responseSchema: chatPreviewUndoResponseSchema,
});

/**
 * One read of a bot's replies in (after, upTo], in milliseconds. Both
 * transcript views use the same row id. A long turn can hold several sends,
 * so the first reply also names the block the person can jump to.
 *
 * A missing capability, a refused read and an incomplete walk give the
 * caller no count. Only a complete read can return zero.
 */
export const chatUnreadRepliesRequestSchema = lazySchema(() =>
  z.object({
    epicId: z.string(),
    chatId: z.string(),
    after: z.number().finite(),
    upTo: z.number().finite(),
  }),
);
export type ChatUnreadRepliesRequest = z.infer<
  typeof chatUnreadRepliesRequestSchema
>;

export const UNKNOWN_UNREAD_REPLIES = {
  count: null,
  firstRowId: null,
  firstBlockId: null,
} as const;

export const chatUnreadRepliesResponseSchema = lazySchema(() =>
  z.union([
    z.object({ count: z.null(), firstRowId: z.null(), firstBlockId: z.null() }),
    z.object({
      count: z.literal(0),
      firstRowId: z.null(),
      firstBlockId: z.null(),
    }),
    z.object({
      count: z.number().int().positive(),
      firstRowId: z.string().min(1),
      firstBlockId: z.string().min(1),
    }),
  ]),
);
export type ChatUnreadRepliesResponse = z.infer<
  typeof chatUnreadRepliesResponseSchema
>;

export const chatUnreadRepliesV10 = defineRpcContract({
  method: "chat.unreadReplies",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatUnreadRepliesRequestSchema,
  responseSchema: chatUnreadRepliesResponseSchema,
});

/**
 * The locator shape a `chat.locateRow` request carries, and its search.
 *
 * Re-exported here for the same reason the setup interruption is: a producer
 * reads the windowed line's payloads from this module alone. Both live in
 * `persistence/chat-transcript/locate-row.ts`, beside the row projection whose
 * enumeration defines what an ordinal MEANS.
 */
export {
  transcriptRowLocatorSchema,
  type TranscriptRowLocator,
  LOCATOR_MESSAGE_TEXT_MAX_CHARS,
};

/**
 * Where a jump target sits in the transcript - `chat.locateRow`.
 *
 * The windowed line's other half of a cross-tile jump. A client resolves some
 * targets itself and reads the ordinal off the skeleton it holds, but `block`,
 * `sent-message`, `receipt` and `approval` anchors are identified by walking
 * RENDERED models, which a cold row has none of - and a `message` anchor
 * naming an ASSISTANT record has no row id to read at all, because those
 * rows are turn-keyed and keep the durable id only on the rendered model.
 * Without this the jump deadlocks rather than degrading: the scroll drives
 * hydration and the scroll is what is being held back, so the target is
 * never requested and the request parks forever.
 */
export const chatLocateRowRequestSchemaV10 = lazySchema(() =>
  z.object({
    /** Live sessions on this host are keyed by `(epicId, chatId)`. */
    epicId: z.string(),
    chatId: z.string(),
    target: transcriptRowLocatorSchema,
  }),
);

/**
 * `chat.locateRow@1.1`: the request may ask for the answer in the positions of
 * Focused view's own index.
 *
 * A client sends `focused` only for a window whose subscription came with
 * `snapshot.focusedIndex` (`chat.subscribe@1.72`), with that index's rule
 * version. The host finds the target over ALL rows exactly as it does without
 * the field - a `message` target is still the last row that renders the
 * record - and only then places that row in the Focused index. It never
 * searches the listed rows alone: that would land on an earlier bubble where
 * today the jump lands nowhere.
 */
export const chatLocateRowRequestSchema = lazySchema(() =>
  chatLocateRowRequestSchemaV10.extend({
    focused: z
      .object({ ruleVersion: z.number().int().nonnegative() })
      .optional(),
  }),
);
export type ChatLocateRowRequest = z.infer<typeof chatLocateRowRequestSchema>;

/**
 * The ordinal, or the one opaque refusal.
 *
 * `found: false` answers all of "no live session", "no row matches this
 * target", and "you may not read this chat" - deliberately, and for the reason
 * spelled out on `ChatSessionManager.readAccumulatedFileChange`. Splitting them
 * would rebuild the liveness oracle that method closed: a caller holding chat
 * ids it may not read could sort them by which ones threw. A legitimate caller
 * loses nothing, because a chat it cannot read has no row for it to jump to.
 *
 * The ordinal is an index into the row enumeration the skeleton publishes, so
 * the client feeds it straight to its hydration planner - but only after
 * checking the `epoch` it came stamped with, which is what the rest of this
 * doc is about.
 *
 * ## Why an ordinal alone is not an answer
 *
 * An ordinal is a coordinate, and a coordinate means nothing without the space
 * it is in. This is a unary RPC on a different connection from the stream, so
 * between the host numbering the row and the client consuming the number the
 * transcript can be re-based - a restore, a checkpoint, a compaction. Every one
 * of those advances the epoch, and the client is then handed a position in a
 * space it has left. Nothing downstream can detect that: the ordinal is
 * in-range, the planner fetches it, and the reader is scrolled to a plausible
 * wrong row. So the space rides with the coordinate and the client refuses an
 * answer stamped with an epoch it is not in.
 *
 * The EPOCH suffices without a row id here: once hydrated, the client resolves
 * the anchor through its rendered models, and within an epoch an existing
 * ordinal keeps naming the same row (`appended` adds beyond it, `updated` moves
 * no ordinal, and anything that moves a row emits `reindexed` and advances the
 * epoch).
 */
export const chatLocateRowResponseSchemaV10 = lazySchema(() =>
  z.discriminatedUnion("found", [
    z.object({
      found: z.literal(true),
      ordinal: z.number().int().nonnegative(),
      /**
       * Transcript epoch the ordinal is numbered in; discard on mismatch, as in
       * `loadRange`.
       */
      epoch: z.number().int().nonnegative(),
    }),
    z.object({ found: z.literal(false) }),
  ]),
);

/**
 * `chat.locateRow@1.1`'s answer. Without `focused` in the request it is 1.0's.
 * With it there are three answers:
 *
 * - The row is in the Focused index: `found: true` with `ordinal` and `epoch`
 *   in the Focused index's own numbering and epoch, the row's `rowId`, and
 *   `blockId`. `rowId` is present ONLY on an answer in Focused positions, so
 *   an answer without it is never read as one. A Focused numbering belongs to
 *   one host session, so a client refuses an answer when it already holds an
 *   entry at that ordinal with another row id.
 * - The row exists and Focused does not list it: `found: false` with
 *   `hiddenInFocused`. Find drops such a hit without a load; a jump does
 *   nothing, as before. `lastListedOrdinal` is the last listed row that
 *   renders the same record, or `null`.
 * - No such row, or the host holds no complete Focused index at that rule
 *   version: plain `found: false`.
 *
 * `blockId` is the block a `sent-message`, `receipt`, `approval` or `block`
 * target resolved to, `null` for a target that names no block. A reduced turn
 * may have dropped that block, so the client can no longer find it by walking
 * the row, and scrolls to the row that held it.
 */
export const chatLocateRowResponseSchema = lazySchema(() =>
  z.discriminatedUnion("found", [
    z.object({
      found: z.literal(true),
      ordinal: z.number().int().nonnegative(),
      epoch: z.number().int().nonnegative(),
      rowId: z.string().optional(),
      blockId: z.string().nullable().optional(),
    }),
    z.object({
      found: z.literal(false),
      hiddenInFocused: z
        .object({
          epoch: z.number().int().nonnegative(),
          rowId: z.string(),
          blockId: z.string().nullable(),
          lastListedOrdinal: z.number().int().nonnegative().nullable(),
        })
        .optional(),
    }),
  ]),
);
export type ChatLocateRowResponse = z.infer<typeof chatLocateRowResponseSchema>;

/**
 * Registered `degrade: { kind: "unsupported" }`, like the accumulated-change
 * read beside it: a GUI meeting an older host falls back to waiting for the
 * target to arrive on its own, which is the pre-windowed behavior and correct
 * there, because that host serves the whole transcript and the row is never
 * cold. A unary method flips no negotiation, so registering it cannot disturb a
 * client that never calls it.
 */
export const chatLocateRowV10 = defineRpcContract({
  method: "chat.locateRow",
  schemaVersion: { major: 1, minor: 0 } as const,
  requestSchema: chatLocateRowRequestSchemaV10,
  responseSchema: chatLocateRowResponseSchemaV10,
});

/**
 * `1.1`: an answer in the positions of Focused view's own index, see
 * {@link chatLocateRowRequestSchema}. A 1.0 host answers in the whole index's
 * positions and knows no `focused`, so a client sends the field only at 1.1.
 */
export const chatLocateRowV11 = defineRpcContract({
  method: "chat.locateRow",
  schemaVersion: { major: 1, minor: 1 } as const,
  requestSchema: chatLocateRowRequestSchema,
  responseSchema: chatLocateRowResponseSchema,
});

export const chatLocateRowUpgradeV10ToV11 = defineUpgradePath<
  typeof chatLocateRowV10,
  typeof chatLocateRowV11
>({
  from: chatLocateRowV10.schemaVersion,
  to: chatLocateRowV11.schemaVersion,
  upgradeRequest: (request) => request,
  upgradeResponse: (response) => response,
});

/**
 * The host selects a setup failure or cancellation for draft restoration
 * from the whole transcript, which a windowed client cannot scan. Both the
 * shape and selection rule live in
 * `persistence/chat-transcript/setup-interruption.ts` and are re-exported here
 * with just the fields needed to restore a draft. Sending the whole event
 * would let consumers depend on unrelated transcript fields.
 */
export {
  restorableSetupInterruptionSchema,
  selectRestorableSetupInterruption,
  type RestorableSetupInterruption,
};

/**
 * The two answers a windowed client would otherwise read out of an ABSENCE.
 *
 * Both back a destructive consumer. `findUnanswerableInterviews` offers to
 * error out a question whose block it cannot find, and the store's persisted
 * auth nudge declines to mount the re-auth banner for a failure it cannot see -
 * one destroys an answer, the other leaves a chat sending against a credential
 * the host has already poisoned. Their derivations and the reasoning live in
 * `persistence/chat-transcript/`, beside the row projection they read; they are
 * re-exported here for the same reason the setup interruption is, so a producer
 * reads this module alone.
 */
export {
  interviewAnswerabilitySchema,
  judgeInterviewAnswerability,
  latestAssistantAuthFailureTurnKey,
  type InterviewAnswerability,
};

/**
 * One setup lifecycle window's identity, as the WHOLE-LOG partition sees it.
 *
 * Deliberately not the window's events or its view model - the card renders
 * from the events a range already serves it. What it cannot derive in isolation
 * is where the window sits in the sequence and whether it is still open, and
 * that is exactly what this carries.
 */
export const setupCardWindowIdentitySchema = lazySchema(() =>
  z.object({
    /**
     * The window's anchor - the earliest setup-event timestamp in it.
     *
     * The MATCH KEY, and the reason this works: a client re-partitioning one
     * window's events computes the same value, because it is a property of those
     * events and not of the window's position. Ties are broken by array order,
     * so two lifecycles stamped in the same millisecond still map one-to-one.
     */
    createdAt: z.number(),
    /** The window's position in the whole-log partition. */
    windowIndex: z.number().int().nonnegative(),
    /**
     * True only for the window still OPEN at the end of the log. A closed window
     * keeps whatever state its last event left it in - which CAN be `setting-up`
     * when the worktree vanished mid-setup - so a client must read this rather
     * than infer liveness from the state.
     */
    isActive: z.boolean(),
    /**
     * The timestamp of the event that CLOSED this window, or `null` while it is
     * still open.
     *
     * The boundary a slice cannot see, published because the client cannot derive
     * it. A lifecycle ends either at a `worktree.missing` - which is not a setup
     * event, so a range serving only setup rows never carries it - or at one of
     * `closesWindow`'s defensive re-bind boundaries. Either way the host holds
     * that stamp at partition time and the client holds nothing that implies it.
     *
     * What it settles: whether a live setup event stamped after the last known
     * window belongs to that window or opens a new lifecycle, which cannot be
     * told from timestamps and window contents alone.
     *
     * Older hosts may omit this field. The client then looks for an observed
     * boundary and, if none is found, checks whether the preceding bucket
     * is empty.
     */
    closedAt: z.number().nullable().optional(),
    /**
     * Whether the window holds a `setup.creating` event, which is what
     * distinguishes a live mid-conversation creation from the back-filled genesis
     * worktree the transcript pins to the top.
     */
    hasCreatingEvent: z.boolean(),
    /** Whole-log placement: fork-created worktrees belong after inherited history.
     * Optional for hosts predating this field; a range can omit the fork event. */
    isGenesisPin: z.boolean().optional(),
  }),
);
export type SetupCardWindowIdentity = z.infer<
  typeof setupCardWindowIdentitySchema
>;

/** Frozen derived shape for `chat.subscribe@1.13–1.52`, before `costEstimated`. */
export const chatTranscriptDerivedSchemaPreCostEstimated = lazySchema(() =>
  z.object({
    /**
     * The most recent assistant usage report, for the context chip. Nullable
     * rather than optional: "no assistant row has reported usage" is a real
     * state on a fresh chat, and the client must render the chip's empty form
     * rather than treat it as "not supported".
     */
    latestAssistantUsage: tokenUsageSchemaPreCostEstimated.nullable(),
    /**
     * The pinned-todo fold's result. The fold is a stateful accumulator with a
     * reset rule keyed on user rows, so it cannot be evaluated over a window -
     * a client holding the tail alone would show the todos of whatever turn it
     * happens to have hydrated. `null` means the fold found no live todo, which
     * is the ordinary state for most chats, or that the host does not know yet:
     * it is still reading an older chat's todos, and a later snapshot carries
     * them.
     */
    pinnedTodo: pinnedTodoSnapshotSchema.nullable(),
    /**
     * The task-tool accumulator behind {@link pinnedTodo}, as of the same fold.
     *
     * Carried SEPARATELY because the fold maintains it separately: the task
     * tools are a delta protocol, and a semantic `todo` block outranks the task
     * list without stopping it. So `pinnedTodo` is regularly a semantic todo
     * while the accumulator holds an unrelated checklist that the live turn's
     * next `update`/`complete` is going to address.
     *
     * The client resumes the fold from this to overlay the running turn. Seeding
     * from `pinnedTodo.items` instead - the same field, read as if it were the
     * accumulator - drops an update whose id is absent, or rewrites a semantic
     * item on an id collision, and the dock then sits on the wrong checklist for
     * the rest of the turn.
     *
     * Empty for a chat that used no task tools, which is most of them.
     */
    pinnedTaskTodoItems: z.array(pinnedTodoItemSchema),
    /**
     * The message id a fork of this chat would cut at - what the composer's
     * switch-host gesture means by "fork the chat as it stands". `null` when the
     * chat has no boundary yet (the agent has never replied, or its only
     * assistant turn is the one running right now), which the gesture reports
     * rather than opening a dialog pointed at nothing.
     *
     * A scalar rather than per-row skeleton fields: see `fork-boundary.ts`, which
     * holds the derivation and the reasoning. Note this is only the CHAT-level
     * boundary - the per-message fork buttons read the row the user pointed at,
     * which is hydrated by construction.
     */
    latestForkableAssistantMessageId: z.string().nullable(),
    /**
     * Setup interruption for restoring a draft, or `null` if none.
     *
     * `partitionSetupCardWindows` skips a `setup.failed` without a path.
     * It cannot name a workspace or drive a retry, so it has no card.
     * The host can still select it with `selectRestorableSetupInterruption`.
     * Without a row ordinal, neither `sliceTranscriptTail` nor `loadRange`
     * can reach it. Events the client needs but no row renders must travel
     * with the snapshot.
     */
    restorableSetupInterruption: restorableSetupInterruptionSchema.nullable(),
    /**
     * Where each host-pending interview's answer card would render.
     *
     * One entry per id in the same snapshot's own `pendingInterviews` (see
     * `chatWindowedSnapshotSchema`), so the two are read as a pair: an `ordinal`
     * says the card is merely cold and names the row to hydrate, a `null` ordinal
     * says no row can ever draw it, and a pending id with no entry at all says
     * the host has not judged it yet. The dismiss affordance is gated on the
     * second of those three and nothing else - see `interview-answerability.ts`
     * for why the third is a real state on this line and not on the legacy one.
     *
     * Empty for the overwhelming majority of snapshots, because it is bounded by
     * a pending set that is usually empty.
     */
    interviewAnswerability: z.array(interviewAnswerabilitySchema),
    /**
     * The nudge key of the latest assistant turn when that turn ended in a
     * recoverable provider-auth failure, `null` when it did not.
     *
     * `null` is the ordinary state and means "the last turn did not fail on a
     * credential" - never "not hydrated". That distinction is the whole point:
     * the store's own backwards scan cannot tell the two apart once `messages` is
     * a window, and it resolves the ambiguity by staying silent, so a headless
     * failure followed by a few user rows silently stops mounting the re-auth
     * banner. See `provider-auth-failure.ts`, which both lines call.
     */
    latestAssistantAuthFailureTurnKey: z.string().nullable(),
    /**
     * Every setup lifecycle window in the chat, in chronological order.
     *
     * ## Why this is chat-level and not per-row context
     *
     * A setup card's row id is `setup-card:<chatId>:<windowIndex>:<createdAt>`,
     * and `windowIndex` is a position in a partition over the chat's WHOLE event
     * log. A client hydrating one card in isolation re-runs that partition over
     * that window's events alone, renumbers the card to 0, and can revive a
     * historically closed window as active.
     *
     * `TranscriptRowContext` carries the right answers and cannot deliver them,
     * because the lookup is CIRCULAR: the context map is keyed by row id, and a
     * client that renumbered the window computes a different row id, so it cannot
     * find the entry that would have corrected it. Every repair keyed on the row
     * id has that shape.
     *
     * So the answer travels as chat-level aux, keyed on `createdAt` - which the
     * client derives identically from the window's own events, because it is the
     * earliest setup-event timestamp IN that window. That is what breaks the
     * circle: the match key is local, the index is not.
     *
     * Bounded by the number of setup lifecycles a chat has had - one for most
     * chats, a handful for a heavily re-bound one - never by rows.
     */
    setupCardWindows: z.array(setupCardWindowIdentitySchema),
  }),
);

export const chatTranscriptDerivedSchemaPreProviderUsage = lazySchema(() =>
  chatTranscriptDerivedSchemaPreCostEstimated.extend({
    latestAssistantUsage: tokenUsageSchema.nullable(),
  }),
);
export const chatTranscriptDerivedSchema = lazySchema(() =>
  chatTranscriptDerivedSchemaPreProviderUsage.extend({
    latestProviderUsage: providerUsageSchema.optional(),
  }),
);
export type ChatTranscriptDerived = z.infer<typeof chatTranscriptDerivedSchema>;

/** Frozen derived shape for chat.subscribe@1.8–1.12, before fork-aware placement. */
export const chatTranscriptDerivedSchemaPreSetupPlacement = lazySchema(() =>
  chatTranscriptDerivedSchemaPreCostEstimated.extend({
    setupCardWindows: z.array(
      setupCardWindowIdentitySchema.omit({ isGenesisPin: true }),
    ),
  }),
);

/**
 * The hydrated rows a snapshot ships inline - the streaming tail.
 *
 * Always present and always hydrated, because the tail is where a live turn
 * happens: the client must be able to render the active turn and the last few
 * rows the instant the snapshot lands, without a round trip. `fromOrdinal`
 * places it, so the client can seat the tail against a skeleton it has not
 * finished receiving yet.
 *
 * It is always a suffix `[fromOrdinal, rowCount)`, but not always the newest
 * rows up to the byte budget. To a subscriber whose index the host knows is
 * current at the snapshot's epoch and its `indexRevision`, the host may send
 * only the suffix from the lowest row, among those a full tail would carry,
 * that was appended or updated since that revision. It starts lower where an
 * unchanged row must be served again: a row of a turn the client held active
 * and has since been told was replaced, because the client keeps its own copy
 * of the active turn's records over a serve, and an incomplete row, which a
 * client counts as hydrated only inside a tail. A row below `fromOrdinal`
 * that changed is announced by the `indexChanged` frames that follow, as a row
 * outside a full tail always is. With nothing changed the tail is empty with
 * `fromOrdinal` equal to `rowCount`. A re-base (`indexRevision: null`) always
 * carries the full tail.
 */
export const chatTranscriptWindowSchemaPreMessageDelivery = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    /**
     * One ROW id per row in the tail, in order - the same identity echo a
     * `range` carries, and read the same way.
     *
     * The tail is emitted BEFORE the skeleton streams, so the client cannot check
     * these against an index it does not have yet. That is not what they are for
     * here: without them the client has to take the tail's extent positionally
     * (`fromOrdinal` to `rowCount`) and leave every id blank until a skeleton
     * chunk supplies one, which also leaves {@link rowContext} with nothing to
     * key on.
     *
     * Optional rather than defaulted, for the reason `row-context.ts` gives:
     * absent is a producer that has nothing to say, not an empty answer. A host
     * that predates the field leaves the client on the positional read it used
     * before; an empty ARRAY would be indistinguishable from "this tail served no
     * rows", which is a real and different state.
     */
    rowIds: z.array(z.string()).optional(),
    /** Rows whose required record set is incomplete in this tail. */
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreMessageDelivery),
    events: z.array(chatEventSchemaPreProviderSelection),
    /**
     * What the tail's rows render WITH, by row id - see
     * {@link chatRangeResponseSchemaPreProviderSelection}'s field of the same name.
     *
     * The tail needs this for the same reason a range does and with less chance
     * of repair: the planner counts these rows hydrated, so no range is ever
     * asked for them and a wrong elapsed time or profile label persists until the
     * rows are evicted. Most tails have nothing to say and omit it.
     */
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .optional(),
  }),
);

export const chatTranscriptWindowSchemaPreProviderSelection = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    /** See {@link chatTranscriptWindowSchemaPreMessageDelivery}'s `rowIds`. */
    rowIds: z.array(z.string()).optional(),
    /** Rows whose required record set is incomplete in this tail. */
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreFeedbackOrigin),
    events: z.array(chatEventSchemaPreProviderSelection),
    /** See {@link chatTranscriptWindowSchemaPreMessageDelivery} for usage. */
    rowContext: z.record(z.string(), transcriptRowContextSchema).optional(),
  }),
);
/** The live tail: rows with the `chat.subscribe@1.54` request stamp. */
export const chatTranscriptWindowSchema = lazySchema(() =>
  chatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(messageSchema),
    events: z.array(chatEventSchema),
  }),
);
export type ChatTranscriptWindow = z.infer<typeof chatTranscriptWindowSchema>;

/** Full pre-notApplied wire shape; keep field order and optionality frozen. */
export const openChatTranscriptWindowSchemaPreNotApplied = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()).optional(),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(openMessageSchemaPreNotApplied),
    events: z.array(openChatEventSchemaPreProviderSelection),
    rowContext: z.record(z.string(), transcriptRowContextSchema).optional(),
  }),
);

export const openChatTranscriptWindowSchemaPreHtml = lazySchema(() =>
  chatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreHtml),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

export const openChatTranscriptWindowSchemaPreArtifact = lazySchema(() =>
  chatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreArtifact),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

export const openChatTranscriptWindowSchemaPreCanvas = lazySchema(() =>
  chatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreCanvas),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

/**
 * The tail `chat.subscribe@1.43` ships, with senders, actors, notices, plans
 * and steer blocks reopened to the open harness id (`open-harness-wire.ts`),
 * and no images on a resume trigger's member's message. `rowContext` keeps the
 * live anchor union: the host withholds an anchor the peer cannot decode
 * rather than this schema widening it.
 */
export const openChatTranscriptWindowSchemaPreProviderSelection = lazySchema(
  () =>
    chatTranscriptWindowSchemaPreProviderSelection.extend({
      messages: z.array(openMessageSchemaPreConversationImages),
      events: z.array(openChatEventSchemaPreProviderSelection),
    }),
);
/** The tail `chat.subscribe@1.37` through `@1.41` ship. */
export const openChatTranscriptWindowSchemaPreFeedbackDraft = lazySchema(() =>
  chatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreFeedbackDraft),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);
/**
 * The tail `chat.subscribe@1.44` ships: provider dispatch provenance and a
 * resume trigger's images, no feedback draft projection or origin.
 */
export const openChatTranscriptWindowSchemaPreFeedbackOrigin = lazySchema(() =>
  openChatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreFeedbackOrigin),
    events: z.array(openChatEventSchemaPreRequest),
  }),
);
/**
 * The tail `chat.subscribe@1.45` through `@1.47` ship: `1.45` adds the
 * feedback draft leaves; no setup proposal stamp.
 */
export const openChatTranscriptWindowSchemaPreSandboxSetupProposal = lazySchema(
  () =>
    openChatTranscriptWindowSchemaPreFeedbackOrigin.extend({
      messages: z.array(openMessageSchemaPreSandboxSetupProposal),
    }),
);
/**
 * The tail `chat.subscribe@1.48` and `@1.49` ship: the setup proposal stamp,
 * no sandbox created stamp and no quoted person message.
 */
export const openChatTranscriptWindowSchemaPreSandbox = lazySchema(() =>
  openChatTranscriptWindowSchemaPreSandboxSetupProposal.extend({
    messages: z.array(openMessageSchemaPreSandbox),
  }),
);
/** The tail `chat.subscribe@1.50` ships: the sandbox card, and a shell stamp that names no host, and no quoted person message. */
export const openChatTranscriptWindowSchemaPreRemoteShell = lazySchema(() =>
  openChatTranscriptWindowSchemaPreSandbox.extend({
    messages: z.array(openMessageSchemaPreRemoteShell),
  }),
);
/** The tail `chat.subscribe@1.51` ships: host, last status and deleted on shell cards, and no quoted person message. */
export const openChatTranscriptWindowSchemaPreQuotedPerson = lazySchema(() =>
  openChatTranscriptWindowSchemaPreRemoteShell.extend({
    messages: z.array(openMessageSchemaPreQuotedPerson),
  }),
);
/** The tail `chat.subscribe@1.52` ships: a tool call's quoted person message, and no reaction stamp. */
export const openChatTranscriptWindowSchemaPrePersonReaction = lazySchema(() =>
  openChatTranscriptWindowSchemaPreQuotedPerson.extend({
    messages: z.array(openMessageSchemaPrePersonReaction),
  }),
);
/** The tail `chat.subscribe@1.53` ships: the bot's reaction stamp on a tool call, and no request stamp. */
export const openChatTranscriptWindowSchemaPreRequest = lazySchema(() =>
  openChatTranscriptWindowSchemaPreQuotedPerson.extend({
    messages: z.array(openMessageSchemaPreRequest),
  }),
);
/** The live tail: `chat.subscribe@1.54` adds the request stamp and the `request.*` events. */
export const openChatTranscriptWindowSchema = lazySchema(() =>
  openChatTranscriptWindowSchemaPreRequest.extend({
    messages: z.array(openMessageSchema),
    events: z.array(openChatEventSchema),
  }),
);
/** The 1.54 tail has the same block fields but no external sender payload. */
export const openChatTranscriptWindowSchemaPreExternal = lazySchema(() =>
  openChatTranscriptWindowSchema.extend({
    messages: z.array(openMessageSchemaPreExternal),
  }),
);
export const openChatTranscriptWindowSchemaPreConnectorProposal = lazySchema(
  () =>
    openChatTranscriptWindowSchema.extend({
      messages: z.array(openMessageSchemaPreConnectorProposal),
    }),
);
/** The tail `chat.subscribe@1.58` ships: the connector proposal, and no next steps. */
export const openChatTranscriptWindowSchemaPreNextSteps = lazySchema(() =>
  openChatTranscriptWindowSchema.extend({
    messages: z.array(openMessageSchemaPreNextSteps),
  }),
);
/** The tail `chat.subscribe@1.59` and `@1.60` ship: the next steps, and no skill change. */
export const openChatTranscriptWindowSchemaPreSkillChange = lazySchema(() =>
  openChatTranscriptWindowSchema.extend({
    messages: z.array(openMessageSchemaPreSkillChange),
  }),
);
/** Frozen for chat.subscribe 1.61. */
export const openChatTranscriptWindowSchemaPreTriggerProposal = lazySchema(() =>
  openChatTranscriptWindowSchema.extend({
    messages: z.array(openMessageSchemaPreTriggerProposal),
  }),
);
/** The tail `chat.subscribe@1.62` through `@1.66` ship: no Codex goal on a resume trigger. */
export const openChatTranscriptWindowSchemaPreCodexGoal = lazySchema(() =>
  openChatTranscriptWindowSchema.extend({
    messages: z.array(openMessageSchemaPreCodexGoal),
  }),
);
export const openChatTranscriptWindowSchemaPreDeferredTriggerProposal =
  lazySchema(() =>
    openChatTranscriptWindowSchema.extend({
      messages: z.array(openMessageSchemaPreDeferredTriggerProposal),
    }),
  );
/** The tail `chat.subscribe@1.68` through `@1.70` ship. */
export const openChatTranscriptWindowSchemaPreOutsideConversations = lazySchema(
  () =>
    openChatTranscriptWindowSchema.extend({
      messages: z.array(openMessageSchemaPreOutsideConversations),
    }),
);
export const openChatTranscriptWindowSchemaV174 = lazySchema(() =>
  openChatTranscriptWindowSchema.extend({
    messages: z.array(openMessageSchemaV174),
  }),
);
export type OpenChatTranscriptWindow = z.infer<
  typeof openChatTranscriptWindowSchema
>;

/** The open tail `chat.subscribe@1.42` ships: no `slack` user row. */
export const openChatTranscriptWindowSchemaPreSlack = lazySchema(() =>
  openChatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreSlack),
  }),
);

/**
 * Wire-freeze copy of the tail bound to `chat.subscribe@1.9`.
 *
 * `@1.9`, not `@1.8`: this copy binds `messageSchemaPreFallback` and
 * `transcriptRowContextSchemaPreFallback` below, which is 1.9's contract.
 * 1.8 has its own pair - `chatTranscriptWindowSchemaV18` /
 * `chatRangeResponseSchemaV18` in `subscribe.ts`, carrying
 * `transcriptRowContextSchemaPreAntigravity` - because 1.8 predates the
 * Antigravity session-anchor arm and 1.9 does not. Naming the wrong minor here
 * is not cosmetic: these two lines are frozen against DIFFERENT byte shapes,
 * and the checkpoint digests are per minor.
 *
 * Freeze provider notices in the snapshot tail, the range response
 * ({@link chatRangeResponseSchemaPreFallback}) and the live blockDelta
 * upsert so older peers can also decode historical notices.
 *
 * Hand-frozen field-for-field, NOT `.extend()` off the live shape.
 */
export const chatTranscriptWindowSchemaPreFallback = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()).optional(),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreFallback),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreFallback)
      .optional(),
  }),
);

/**
 * Wire-freeze copy of the tail bound to `chat.subscribe@1.10`: the live tail
 * with `messages` swapped for `messageSchemaPreShellHost`, so a resume
 * trigger's shell host - which `1.11` added - reaches none of that line's
 * three body channels. `rowContext` is the copy `1.10` through `1.20` share
 * (`transcriptRowContextSchemaPreCommandCode`): `1.10` is the line that
 * introduced `profileWalkUnprovable`. Hand-frozen field-for-field.
 */
export const chatTranscriptWindowSchemaPreShellHost = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()).optional(),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreShellHost),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .optional(),
  }),
);

/**
 * Wire-freeze copy of the tail bound to `chat.subscribe@1.11`/`@1.12`.
 * Shell-host fields are present, but browser-session references are not.
 */
export const chatTranscriptWindowSchemaPreBrowser = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()).optional(),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreBrowser),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .optional(),
  }),
);

/**
 * Wire-freeze copy of the tail bound to `chat.subscribe@1.15`-`@1.17`: the
 * live tail with `messages` swapped for `messageSchemaPreReceipt`, so a settled
 * notice's `receipt` (`1.18`) reaches none of those lines' body channels.
 * Hand-frozen field-for-field, in the live key order.
 */
export const chatTranscriptWindowSchemaPreReceipt = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()).optional(),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreReceipt),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .optional(),
  }),
);

/**
 * Wire-freeze copy of the tail bound to `chat.subscribe@1.21`: the live tail
 * with `messages` swapped for `messageSchemaPreMcpApp`, so a tool call's `mcpApp` stamps (`1.23`) reach none of that line's body channels.
 * Hand-frozen field-for-field, in the live key order.
 */
export const chatTranscriptWindowSchemaPreMcpApp = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()).optional(),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreMcpApp),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z.record(z.string(), transcriptRowContextSchema).optional(),
  }),
);

/**
 * Wire-freeze copy of the tail bound to `chat.subscribe@1.18`-`@1.20`: the
 * live tail with `rowContext` taking the anchor union the 1.5.0 tags shipped
 * (`transcriptRowContextSchemaPreCommandCode`), so a session anchor of a
 * harness added since reaches none of those lines through it, and with the
 * pre-MCP-App message bodies (`1.23`'s tool-call stamps). Hand-frozen
 * field-for-field, in the live key order.
 */
export const chatTranscriptWindowSchemaPreCommandCode = lazySchema(() =>
  z.object({
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()).optional(),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreMcpApp),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .optional(),
  }),
);

/**
 * A slice of the skeleton.
 *
 * The skeleton is delivered in chunks rather than inline on the snapshot for
 * the 1 MiB reason above, and that turns out to be the better UX as well: the
 * snapshot carries the hydrated tail, so the client paints the live turn
 * immediately and the scrollback fills in behind it, instead of waiting on an
 * index it needs only to draw the minimap and size the scrollbar.
 *
 * Chunks are contiguous and in order. `isFinal` marks the last one - the point
 * at which the client's skeleton is complete and `rowCount` must agree with
 * what it has assembled. A mismatch means chunks were lost and the client
 * re-requests rather than rendering a short transcript.
 */
export const chatSkeletonChunkSchema = lazySchema(() =>
  z.object({
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    entries: z.array(rowSkeletonEntrySchema),
    isFinal: z.boolean(),
  }),
);
/** The chunk `chat.subscribe@1.53` ships: entries that may carry `personReaction`. */
export const chatSkeletonChunkSchemaV153 = lazySchema(() =>
  chatSkeletonChunkSchema.extend({
    entries: z.array(rowSkeletonEntrySchemaV153),
  }),
);
/** The chunk `chat.subscribe@1.72` ships: entries that may carry `focusedClass`. */
export const chatSkeletonChunkSchemaV172 = lazySchema(() =>
  chatSkeletonChunkSchema.extend({
    entries: z.array(rowSkeletonEntrySchemaV172),
  }),
);
export const chatSkeletonChunkSchemaV176 = lazySchema(() =>
  chatSkeletonChunkSchema.extend({
    entries: z.array(rowSkeletonEntrySchemaV176),
  }),
);
export type ChatSkeletonChunk = z.infer<typeof chatSkeletonChunkSchemaV176>;

/**
 * What changed about the index, as a DELTA.
 *
 * Never a fresh index: on a long chat that would be a megabyte-scale frame per
 * mutation, which is both the cost this feature exists to remove and a
 * violation of the 1 MiB invariant.
 *
 * ## One frame carries an ARRAY of these
 *
 * A single mutation is routinely two of these at once: a turn finishing APPENDS
 * rows and UPDATES the streaming row that preceded them with its final size and
 * usage. They ride one `indexChanged` frame together (see that frame's
 * `changes` field) rather than two frames, because after applying `appended`
 * alone the client's skeleton LENGTH already equals the frame's `rowCount` - so
 * a lost or dropped second frame leaves an index that looks complete and is
 * silently wrong at one entry, which neither side can detect. Same-pump
 * ordering makes that unlikely, not impossible: backpressure compaction
 * explicitly drops queued `indexChanged` frames.
 *
 * Within one frame the members' ordinals are disjoint by construction -
 * `appended` names only ordinals at or past the old length, `updated` only
 * ordinals below it - so they may be applied in either order and the frame is
 * atomic.
 *
 * The three cases are not arbitrary - they are what the store can actually do
 * to the row set:
 *
 * - `appended` is the steady state. A new row at the tail shifts no existing
 *   ordinal, so the client appends and nothing it holds is invalidated.
 * - `updated` is a row rewritten in place (a streaming row finalizing, an
 *   image resolving). Ordinals are untouched; the named rows' bodies are
 *   stale and the client drops them. Inclusion IS the staleness signal - there
 *   is no per-row write stamp to compare, and none is needed.
 * - `reindexed` is the honest answer for anything that MOVES rows: a
 *   checkpoint trim removing rows, or a restore re-appending one whose
 *   timestamp seats it mid-history. Every ordinal after the change is
 *   different, so rather than describe the shift the host declares the index
 *   invalid and the client re-requests it. These are user-initiated history
 *   mutations - rare, and worth a refetch to avoid a delta format whose edge
 *   cases nobody would exercise often enough to trust.
 */
export const chatIndexChangeSchema = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("appended"),
      entries: z.array(rowSkeletonEntrySchema),
    }),
    z.object({
      type: z.literal("updated"),
      entries: z.array(
        z.object({
          ordinal: z.number().int().nonnegative(),
          entry: rowSkeletonEntrySchema,
        }),
      ),
    }),
    z.object({ type: z.literal("reindexed") }),
  ]),
);
/** The index changes `chat.subscribe@1.53` ships: entries that may carry `personReaction`. */
export const chatIndexChangeSchemaV153 = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("appended"),
      entries: z.array(rowSkeletonEntrySchemaV153),
    }),
    z.object({
      type: z.literal("updated"),
      entries: z.array(
        z.object({
          ordinal: z.number().int().nonnegative(),
          entry: rowSkeletonEntrySchemaV153,
        }),
      ),
    }),
    z.object({ type: z.literal("reindexed") }),
  ]),
);
/** The index change `chat.subscribe@1.72` ships: entries that may carry `focusedClass`. */
export const chatIndexChangeSchemaV172 = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("appended"),
      entries: z.array(rowSkeletonEntrySchemaV172),
    }),
    z.object({
      type: z.literal("updated"),
      entries: z.array(
        z.object({
          ordinal: z.number().int().nonnegative(),
          entry: rowSkeletonEntrySchemaV172,
        }),
      ),
    }),
    z.object({ type: z.literal("reindexed") }),
  ]),
);
export const chatIndexChangeSchemaV176 = lazySchema(() =>
  z.discriminatedUnion("type", [
    z.object({
      type: z.literal("appended"),
      entries: z.array(rowSkeletonEntrySchemaV176),
    }),
    z.object({
      type: z.literal("updated"),
      entries: z.array(
        z.object({
          ordinal: z.number().int().nonnegative(),
          entry: rowSkeletonEntrySchemaV176,
        }),
      ),
    }),
    z.object({ type: z.literal("reindexed") }),
  ]),
);
export type ChatIndexChange = z.infer<typeof chatIndexChangeSchemaV176>;

/**
 * Held records, `chat.subscribe@1.60`: a `loadRange` names records the client
 * already holds, and the answer leaves out the body of each one that has not
 * changed. Repeated asks for an old turn - a saved row, its siblings, a jump,
 * Find, a rebuild, a late answer - then cost a few bytes after the first
 * download instead of the turn again.
 *
 * The rules, for both peers:
 *
 * 1. A TAG is a version the host defines for one record and the client never
 *    reads: equal tags for the same kind and id mean the host would serve the
 *    same record on the same negotiated line. The host derives it from the
 *    stored write the body came from together with the store's lineage (for
 *    example a hash of its lineage witness and the record's `last_seq`), so
 *    every write of the record, an image resolution included, gives a new
 *    tag. A record the host cannot vouch for this way gets no tag: the running
 *    turn's records, anything served from the session's live overlay, and
 *    anything read while the lineage is uncertain. An untagged record is
 *    always sent whole.
 * 2. Every `1.60` answer names, in `recordTags`, the tag of each record it
 *    serves whole, whether or not the request declared anything - the first
 *    answer for a turn is where the client learns them. Tags are part of the
 *    answer and count toward its byte budget.
 * 3. The client declares only records it holds as the exact copy that came
 *    with that tag, kept apart per host, epic, chat and negotiated line. It
 *    may declare any records it holds for this scope, up to
 *    {@link TRANSCRIPT_RANGE_HELD_RECORDS_MAX}. The host never rejects a
 *    declared record the answer does not serve: by rule 4 such a record
 *    changes nothing in the answer.
 * 4. The host plans the answer exactly as it would without the list - the same
 *    rows, row context, incomplete rows, truncation and reach - and then
 *    leaves out the body of each record the request declared whose current
 *    tag equals the declared one. Nothing else is ever left out, so a request
 *    without a list gets every record whole.
 * 5. Each record left out is named once in `omitted`, with its kind, id, tag
 *    and its position in the complete `messages` or `events` array, so the
 *    client restores the arrays in the host's order. A record several rows
 *    share is named once, as it appears once in the arrays.
 * 6. The client restores an omission only from the exact copy it declared
 *    under that tag, never from a newer copy of the same id. The client keeps
 *    that copy for as long as it tracks the request; an answer it cannot
 *    rebuild exactly is treated as never received.
 * 7. Compatibility: below `1.60` the host sends no tags and leaves nothing
 *    out, and a client sends the list only when `1.60` or later was
 *    negotiated. An old client on a new host sees no change, and an old host
 *    never receives a list.
 *
 * What this does not make cheap: a second ask sent before the first answer
 * for a record arrives (the client holds nothing to declare yet), snapshot
 * tails (a snapshot is not a `loadRange`, and its records carry no tag), the
 * running turn's records (never tagged), and records the client's cache
 * dropped between asks.
 *
 * The bound holds a whole turn: stored turns over 1 MiB have been seen with up
 * to 1,140 message records, and nearly half of them with more than 64. With ids
 * of ASCII characters JSON does not escape, a full list at the contract's
 * maxima (2,048 entries, 256-character ids, 64-character tags) is at most
 * 729,089 bytes of JSON, under the 1 MiB interactive body threshold; an entry
 * with a UUID id and a 22-character tag is about 94 bytes.
 */
export const TRANSCRIPT_RANGE_HELD_RECORDS_MAX = 2048;

/** The longest record id a held-record declaration may name. */
export const TRANSCRIPT_HELD_RECORD_ID_MAX_CHARS = 256;

/** The longest record tag, and its byte-safe alphabet as for `requestId`. */
export const TRANSCRIPT_RECORD_TAG_MAX_CHARS = 64;

/** A record's version as its host defines it (rule 1); opaque to the client. */
export const transcriptRecordTagSchema = lazySchema(() =>
  z
    .string()
    .min(1)
    .max(TRANSCRIPT_RECORD_TAG_MAX_CHARS)
    .regex(RANGE_REQUEST_ID_PATTERN),
);
export type TranscriptRecordTag = z.infer<typeof transcriptRecordTagSchema>;

/** Which of a range's two record arrays a held or omitted record belongs to. */
export const transcriptRecordKindSchema = lazySchema(() =>
  z.enum(["message", "event"]),
);

/** One record a `loadRange` declares it holds, at the tag it came with. */
export const transcriptHeldRecordSchema = lazySchema(() =>
  z.object({
    kind: transcriptRecordKindSchema,
    id: z.string().min(1).max(TRANSCRIPT_HELD_RECORD_ID_MAX_CHARS),
    tag: transcriptRecordTagSchema,
  }),
);
export type TranscriptHeldRecord = z.infer<typeof transcriptHeldRecordSchema>;

/** One record an answer left out (rule 5). */
export const transcriptOmittedRecordSchema = lazySchema(() =>
  z.object({
    kind: transcriptRecordKindSchema,
    id: z.string().min(1).max(TRANSCRIPT_HELD_RECORD_ID_MAX_CHARS),
    tag: transcriptRecordTagSchema,
    /**
     * Where the record sits in the complete `messages` or `events` array -
     * the array the host would have sent with nothing left out. Entries of
     * one kind are listed in ascending order of this index.
     */
    index: z.number().int().nonnegative(),
  }),
);
export type TranscriptOmittedRecord = z.infer<
  typeof transcriptOmittedRecordSchema
>;

/** The tags of the records an answer serves whole, by kind and id. */
export const transcriptRecordTagsSchema = lazySchema(() =>
  z.object({
    messages: z.record(z.string(), transcriptRecordTagSchema).default({}),
    events: z.record(z.string(), transcriptRecordTagSchema).default({}),
  }),
);
export type TranscriptRecordTags = z.infer<typeof transcriptRecordTagsSchema>;

/**
 * A range of hydrated bodies, answering one `loadRange`.
 *
 * `rowIds` is the identity check and is not optional. The client compares it
 * against its own skeleton at `fromOrdinal` and discards the response on any
 * mismatch. That check is what makes the ordinal coordinate safe: a missed
 * coordinate invalidation degrades to a wasted round trip instead of bodies
 * rendered under the wrong rows.
 *
 * `truncatedAtOrdinal` is present when the host stopped early to respect
 * `maxBytes` - a single message can be over a megabyte, so a range the client
 * asked for is not always a range that fits. The client requests the remainder
 * from there; it is not an error.
 */
export const chatRangeResponseSchemaPreMessageDelivery = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    /**
     * One ROW id per served row, in order.
     *
     * Not `(kind, messageId | eventId)`: a row can be several records (a folded
     * assistant turn), several rows can share one record set (that turn's slices
     * and the steer bubbles between them), and a setup card or a synthesized
     * stopped row has no single record to name. Record identity cannot address a
     * row - see `row-projection.ts`.
     */
    rowIds: z.array(z.string()),
    /** Rows whose required record set is incomplete in this response. */
    incompleteRowIds: z.array(z.string()).optional(),
    /**
     * The DEDUPLICATED union of records the served rows render from - not a
     * parallel array to `rowIds`. A turn's records appear once however many of
     * its slices are in the span.
     */
    messages: z.array(messageSchemaPreMessageDelivery),
    events: z.array(chatEventSchemaPreProviderSelection),
    /**
     * What the served rows render WITH, by row id.
     *
     * The host projects a row against whole history; this response serves that
     * row's records alone. Anything the renderer derives by looking at rows
     * AROUND the one it is drawing therefore gets a different answer from an
     * isolated span - and in two cases the re-derived row id then disagrees with
     * the skeleton, so the ordinal is suppressed and the row draws unplaced at
     * the tail. Those derivations read this instead.
     *
     * A map holding only rows with something to say, not a parallel array to
     * `rowIds`: most rows need none, and `{}` per row is real bytes on a frame
     * that has already overshot its budget once.
     *
     * Absent for a row means "the projection has nothing to add", NOT a default -
     * a consumer falls back to its own derivation, which is what keeps a host
     * predating a field from silently asserting one.
     */
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

export const chatRangeResponseSchemaPreProviderSelection = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    /** One row ID per served row in order. Records can span rows. */
    rowIds: z.array(z.string()),
    /** Rows whose required record set is incomplete in this response. */
    incompleteRowIds: z.array(z.string()).optional(),
    /**
     * Deduplicated records for the served rows; see
     * {@link chatRangeResponseSchemaPreMessageDelivery}.
     */
    messages: z.array(messageSchemaPreFeedbackOrigin),
    events: z.array(chatEventSchemaPreProviderSelection),
    /**
     * Whole-history context by row id (absent means fall back); see
     * {@link chatRangeResponseSchemaPreMessageDelivery}.
     */
    rowContext: z.record(z.string(), transcriptRowContextSchema).default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);
/** Scoped to one subscription, publication lineage and active assistant. */
const heldTurnOfferSchema = lazySchema(() =>
  z.object({
    generation: z.string().min(1).max(128),
    turnId: z.string().min(1).max(256),
    messageId: z.string().min(1).max(256),
    blocksVersion: z.number().int().nonnegative(),
    digest: z.string().min(1).max(128),
  }),
);
export type HeldTurnOffer = z.infer<typeof heldTurnOfferSchema>;

const heldTurnAnswerSchema = lazySchema(() =>
  z.discriminatedUnion("kind", [
    heldTurnOfferSchema.extend({
      kind: z.literal("coverage"),
      fromOrdinal: z.number().int().nonnegative(),
      count: z.number().int().positive(),
    }),
    heldTurnOfferSchema.extend({ kind: z.literal("unchanged") }),
  ]),
);

function validHeldTurnAnswer(range: {
  heldTurn?: z.infer<typeof heldTurnAnswerSchema>;
  messages: readonly unknown[];
  events: readonly unknown[];
  rowIds: readonly string[];
  rowContext: object;
  recordTags?: unknown;
  omitted?: readonly unknown[];
  incompleteRowIds?: readonly string[];
}): boolean {
  if (!range.heldTurn) return true;
  if (
    !range.rowIds.length ||
    range.omitted?.length ||
    range.incompleteRowIds?.length
  )
    return false;
  return range.heldTurn.kind === "coverage"
    ? range.messages.length > 0
    : range.messages.length === 0 &&
        range.events.length === 0 &&
        Object.keys(range.rowContext).length === 0 &&
        range.recordTags === undefined;
}

/**
 * The live range response: rows with the `chat.subscribe@1.54` request stamp,
 * and from `@1.60` the record tags and omissions of
 * {@link openChatRangeResponseSchema}.
 */
export const chatRangeResponseSchema = lazySchema(() =>
  chatRangeResponseSchemaPreProviderSelection
    .extend({
      heldTurn: heldTurnAnswerSchema.optional(),
      messages: z.array(messageSchema),
      events: z.array(chatEventSchema),
      recordTags: transcriptRecordTagsSchema.optional(),
      omitted: z
        .array(transcriptOmittedRecordSchema)
        .max(TRANSCRIPT_RANGE_HELD_RECORDS_MAX)
        .optional(),
    })
    .refine(validHeldTurnAnswer),
);
export type ChatRangeResponse = z.infer<typeof chatRangeResponseSchema>;

/**
 * Wire-freeze copy of the range response bound to `chat.subscribe@1.21`, for
 * the reason {@link chatTranscriptWindowSchemaPreMcpApp} exists: a scrolled-back
 * range is the second channel a message body reaches that line on.
 * Hand-frozen field-for-field, in the live key order.
 */
export const chatRangeResponseSchemaPreMcpApp = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreMcpApp),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z.record(z.string(), transcriptRowContextSchema).default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

/** Full pre-notApplied wire shape; keep field order and optionality frozen. */
export const openChatRangeResponseSchemaPreNotApplied = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(openMessageSchemaPreNotApplied),
    events: z.array(openChatEventSchemaPreProviderSelection),
    rowContext: z.record(z.string(), transcriptRowContextSchema).default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

export const openChatRangeResponseSchemaPreHtml = lazySchema(() =>
  chatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreHtml),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

export const openChatRangeResponseSchemaPreArtifact = lazySchema(() =>
  chatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreArtifact),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

export const openChatRangeResponseSchemaPreCanvas = lazySchema(() =>
  chatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreCanvas),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

/**
 * The range response `chat.subscribe@1.43` ships, its rows reopened for the
 * reason {@link openChatTranscriptWindowSchemaPreProviderSelection} gives.
 */
export const openChatRangeResponseSchemaPreProviderSelection = lazySchema(() =>
  chatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreConversationImages),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);
/**
 * The range response `chat.subscribe@1.44` ships: provider dispatch
 * provenance and a resume trigger's images, no feedback draft projection or
 * origin.
 */
export const openChatRangeResponseSchemaPreFeedbackOrigin = lazySchema(() =>
  openChatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreFeedbackOrigin),
    events: z.array(openChatEventSchemaPreRequest),
  }),
);
/**
 * The range response `chat.subscribe@1.45` through `@1.47` ship: `1.45` adds
 * the feedback draft leaves; no setup proposal stamp.
 */
export const openChatRangeResponseSchemaPreSandboxSetupProposal = lazySchema(
  () =>
    openChatRangeResponseSchemaPreFeedbackOrigin.extend({
      messages: z.array(openMessageSchemaPreSandboxSetupProposal),
    }),
);
/**
 * The range response `chat.subscribe@1.48` and `@1.49` ship: the setup
 * proposal stamp, no sandbox created stamp and no quoted person message.
 */
export const openChatRangeResponseSchemaPreSandbox = lazySchema(() =>
  openChatRangeResponseSchemaPreSandboxSetupProposal.extend({
    messages: z.array(openMessageSchemaPreSandbox),
  }),
);
/** The range response `chat.subscribe@1.50` ships: the sandbox card, and a shell stamp that names no host, and no quoted person message. */
export const openChatRangeResponseSchemaPreRemoteShell = lazySchema(() =>
  openChatRangeResponseSchemaPreSandbox.extend({
    messages: z.array(openMessageSchemaPreRemoteShell),
  }),
);
/** The range response `chat.subscribe@1.51` ships: host, last status and deleted on shell cards, and no quoted person message. */
export const openChatRangeResponseSchemaPreQuotedPerson = lazySchema(() =>
  openChatRangeResponseSchemaPreRemoteShell.extend({
    messages: z.array(openMessageSchemaPreQuotedPerson),
  }),
);
/** The range response `chat.subscribe@1.52` ships: a tool call's quoted person message, and no reaction stamp. */
export const openChatRangeResponseSchemaPrePersonReaction = lazySchema(() =>
  openChatRangeResponseSchemaPreQuotedPerson.extend({
    messages: z.array(openMessageSchemaPrePersonReaction),
  }),
);
/** The range response `chat.subscribe@1.53` ships: the bot's reaction stamp on a tool call, and no request stamp. */
export const openChatRangeResponseSchemaPreRequest = lazySchema(() =>
  openChatRangeResponseSchemaPreQuotedPerson.extend({
    messages: z.array(openMessageSchemaPreRequest),
  }),
);
/**
 * The range response `chat.subscribe@1.59` ships: `1.54` adds the request stamp
 * and the `request.*` events, `1.59` a send's next steps; no record tags or
 * omissions, and no skill change.
 */
export const openChatRangeResponseSchemaPreHeldRecords = lazySchema(() =>
  openChatRangeResponseSchemaPreRequest.extend({
    messages: z.array(openMessageSchemaPreSkillChange),
    events: z.array(openChatEventSchema),
  }),
);
/**
 * The live range response: `chat.subscribe@1.60` adds the tags of the records
 * served whole and the records left out because the request declared them
 * unchanged (see {@link TRANSCRIPT_RANGE_HELD_RECORDS_MAX} for the rules), and
 * `1.61` a skill change. With `omitted` present, `messages` and `events` are
 * the complete arrays minus those records.
 */
export const openChatRangeResponseSchemaV178 = lazySchema(() =>
  openChatRangeResponseSchemaPreHeldRecords.extend({
    messages: z.array(openMessageSchema),
    /** Absent for a record the host cannot vouch for; it is never left out. */
    recordTags: transcriptRecordTagsSchema.optional(),
    /** Only records the request declared, at their current tag. */
    omitted: z
      .array(transcriptOmittedRecordSchema)
      .max(TRANSCRIPT_RANGE_HELD_RECORDS_MAX)
      .optional(),
  }),
);
export const openChatRangeResponseSchemaPreExternal = lazySchema(() =>
  openChatRangeResponseSchemaPreHeldRecords.extend({
    messages: z.array(openMessageSchemaPreExternal),
  }),
);
export const openChatRangeResponseSchemaPreConnectorProposal = lazySchema(() =>
  openChatRangeResponseSchemaPreHeldRecords.extend({
    messages: z.array(openMessageSchemaPreConnectorProposal),
  }),
);
/** The range response `chat.subscribe@1.58` ships: the connector proposal, and no next steps. */
export const openChatRangeResponseSchemaPreNextSteps = lazySchema(() =>
  openChatRangeResponseSchemaPreHeldRecords.extend({
    messages: z.array(openMessageSchemaPreNextSteps),
  }),
);
/** The range response `chat.subscribe@1.60` ships: record tags and omissions, and no skill change. */
export const openChatRangeResponseSchemaPreSkillChange = lazySchema(() =>
  openChatRangeResponseSchemaV178.extend({
    messages: z.array(openMessageSchemaPreSkillChange),
  }),
);
/** Frozen for chat.subscribe 1.61. */
export const openChatRangeResponseSchemaPreTriggerProposal = lazySchema(() =>
  openChatRangeResponseSchemaV178.extend({
    messages: z.array(openMessageSchemaPreTriggerProposal),
  }),
);
/** The range response `chat.subscribe@1.62` through `@1.66` ship: no Codex goal on a resume trigger. */
export const openChatRangeResponseSchemaPreCodexGoal = lazySchema(() =>
  openChatRangeResponseSchemaV178.extend({
    messages: z.array(openMessageSchemaPreCodexGoal),
  }),
);
export const openChatRangeResponseSchemaPreDeferredTriggerProposal = lazySchema(
  () =>
    openChatRangeResponseSchemaV178.extend({
      messages: z.array(openMessageSchemaPreDeferredTriggerProposal),
    }),
);
/** The range response `chat.subscribe@1.68` through `@1.70` ship. */
export const openChatRangeResponseSchemaPreOutsideConversations = lazySchema(
  () =>
    openChatRangeResponseSchemaV178.extend({
      messages: z.array(openMessageSchemaPreOutsideConversations),
    }),
);
export const openChatRangeResponseSchemaV174 = lazySchema(() =>
  openChatRangeResponseSchemaV178.extend({
    messages: z.array(openMessageSchemaV174),
  }),
);
export const openChatRangeResponseSchema = lazySchema(() =>
  openChatRangeResponseSchemaV178
    .extend({
      heldTurn: heldTurnAnswerSchema.optional(),
    })
    .refine(validHeldTurnAnswer),
);
export type OpenChatRangeResponse = z.infer<typeof openChatRangeResponseSchema>;

/** The range response `chat.subscribe@1.37` through `@1.41` ship. */
export const openChatRangeResponseSchemaPreFeedbackDraft = lazySchema(() =>
  chatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreFeedbackDraft),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

/** The open range `chat.subscribe@1.42` ships: no `slack` user row. */
export const openChatRangeResponseSchemaPreSlack = lazySchema(() =>
  openChatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreSlack),
  }),
);

/**
 * Wire-freeze copy of the range response bound to `chat.subscribe@1.18`-
 * `@1.20`, for the reason {@link chatTranscriptWindowSchemaPreCommandCode}
 * exists: a scrolled-back range is the second channel a row's context reaches
 * those lines on. Hand-frozen field-for-field, in the live key order.
 */
export const chatRangeResponseSchemaPreCommandCode = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreMcpApp),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

/**
 * Wire-freeze copy of the range response bound to `chat.subscribe@1.15`-
 * `@1.17`, for the reason {@link chatTranscriptWindowSchemaPreReceipt} exists:
 * a scrolled-back range is the second channel a message body reaches those
 * lines on. Hand-frozen field-for-field, in the live key order.
 */
export const chatRangeResponseSchemaPreReceipt = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreReceipt),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

/**
 * Wire-freeze copy of the `range` response bound to `chat.subscribe@1.9` -
 * the second of the windowed line's three body channels. See
 * {@link chatTranscriptWindowSchemaPreFallback} for why all three are frozen
 * together. Hand-frozen field-for-field.
 */
export const chatRangeResponseSchemaPreFallback = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreFallback),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreFallback)
      .default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

/**
 * Wire-freeze copy of the `range` response bound to `chat.subscribe@1.10` -
 * see {@link chatTranscriptWindowSchemaPreShellHost}. Hand-frozen
 * field-for-field.
 */
export const chatRangeResponseSchemaPreShellHost = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreShellHost),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

/** Wire-freeze copy of the range response for `@1.11`/`@1.12`. */
export const chatRangeResponseSchemaPreBrowser = lazySchema(() =>
  z.object({
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    rowIds: z.array(z.string()),
    incompleteRowIds: z.array(z.string()).optional(),
    messages: z.array(messageSchemaPreBrowser),
    events: z.array(chatEventSchemaPreProviderSelection),
    rowContext: z
      .record(z.string(), transcriptRowContextSchemaPreCommandCode)
      .default({}),
    reachedStart: z.boolean(),
    reachedEnd: z.boolean(),
    truncatedAtOrdinal: z.number().int().nonnegative().optional(),
  }),
);

/**
 * # Keeping the invariant real
 *
 * Encoded-byte budgets for skeleton chunks and index deltas, kept well under
 * the relay's 1 MiB encoded-body BULK threshold to leave envelope headroom.
 */
export const SKELETON_CHUNK_MAX_BYTES = 256 * 1024;
export const INDEX_CHANGE_MAX_BYTES = 256 * 1024;

/** Hard ceiling on a bounded snapshot's encoded size. */
export const WINDOWED_SNAPSHOT_MAX_BYTES = 1024 * 1024;

/**
 * Envelope reserve on top of the snapshot payload.
 *
 * {@link windowedSnapshotFitsFrame} takes the snapshot's size. The mux
 * classifies the entire encoded body, including the envelope and 5-byte
 * header. Leave room for envelope growth below the 1 MiB BULK threshold
 * so snapshots can stay interactive without waiting for bulk credits.
 */
export const WINDOWED_SNAPSHOT_FRAME_OVERHEAD_BYTES = 4 * 1024;

/** A contiguous run of items small enough to ship as one frame. */
export interface EncodedChunk<Item> {
  readonly fromIndex: number;
  readonly items: readonly Item[];
  readonly isFinal: boolean;
}

/**
 * Splits a list into frame-sized chunks, measured on the ENCODED bytes.
 *
 * Shared by the skeleton and the accumulated-change summaries because they have
 * the same shape of problem - a list whose length is a property of the chat's
 * history rather than of its current state - and a second chunker would be a
 * second set of boundary decisions for two producers to disagree about.
 *
 * An item too large for a whole chunk still ships ALONE rather than being
 * dropped: a list with a hole in it is worse than a list that took an extra
 * frame, and every item here is bounded by construction anyway.
 *
 * An EMPTY list yields one empty final chunk, not zero chunks. A client that
 * receives no chunk cannot tell "there is nothing" from "the chunks were lost".
 */
export function chunkByEncodedBytes<Item>(
  items: readonly Item[],
  maxBytes: number,
): readonly EncodedChunk<Item>[] {
  const chunks: EncodedChunk<Item>[] = [];
  let start = 0;
  let spent = 0;

  for (let index = 0; index < items.length; index += 1) {
    const cost = utf8ByteLength(JSON.stringify(items[index])) + 1;
    if (index > start && spent + cost > maxBytes) {
      chunks.push({
        fromIndex: start,
        items: items.slice(start, index),
        isFinal: false,
      });
      start = index;
      spent = 0;
    }
    spent += cost;
  }

  chunks.push({ fromIndex: start, items: items.slice(start), isFinal: true });
  return chunks;
}

/** A contiguous run of skeleton entries small enough to ship as one frame. */
export interface RowSkeletonChunkPlan {
  readonly fromOrdinal: number;
  readonly entries: readonly RowSkeletonEntry[];
  readonly isFinal: boolean;
}

/**
 * The live host and at-rest reader split skeletons by encoded size so
 * `fromOrdinal` tracks each slice. Unlike `sliceTranscriptTail`, an
 * oversized entry (`ROW_SKELETON_PREVIEW_MAX_CHARS` caps free text) ships alone
 * because a dropped skeleton entry cannot be refetched, and an empty skeleton
 * yields one empty final chunk so "no rows" is distinct from lost chunks.
 */
export function chunkRowSkeleton(
  entries: readonly RowSkeletonEntry[],
  maxBytes: number,
): readonly RowSkeletonChunkPlan[] {
  return chunkByEncodedBytes(
    entries,
    Math.min(maxBytes, SKELETON_CHUNK_MAX_BYTES),
  ).map((chunk) => ({
    fromOrdinal: chunk.fromIndex,
    entries: chunk.items,
    isFinal: chunk.isFinal,
  }));
}

/**
 * Whether one frame's worth of index changes is small enough to send as one.
 *
 * Takes the whole ARRAY the frame carries, not a single change, because that is
 * the unit whose encoded size the relay threshold applies to - measuring the
 * members separately would pass a pair that individually fit and together did
 * not.
 *
 * The producer's fallback when this is `false` is **not** to split the delta -
 * it is to send `[{type: "reindexed"}]` and let the client re-request. That is
 * already the honest answer for anything that moves rows, and reusing it here
 * means the index-change path has exactly one oversized-delta behaviour instead
 * of a chunking protocol whose edge cases nobody would exercise often enough to
 * trust.
 *
 * Which is why the fallback array is exempt from the measurement: an answer
 * that could itself fail to fit is not an answer. The exemption is on an array
 * that is NOTHING BUT `reindexed` - the shape the fallback actually produces -
 * and deliberately not on any array that happens to contain one. Exempting the
 * latter would let `[{appended, 4000 entries}, {reindexed}]` skip the ceiling
 * altogether, which is the measurement being waived by the very member that
 * exists to make waiving unnecessary.
 */
export function indexChangeFits(
  changes: readonly ChatIndexChange[],
  maxBytes: number,
): boolean {
  const isFallback =
    changes.length > 0 &&
    changes.every((change) => change.type === "reindexed");
  if (isFallback) return true;
  return (
    utf8ByteLength(JSON.stringify(changes)) <
    Math.min(maxBytes, INDEX_CHANGE_MAX_BYTES)
  );
}

/**
 * The byte budget for one accumulated-change chunk.
 *
 * These summaries leave the snapshot for the same reason the skeleton never
 * joined it: their count is a property of the chat's HISTORY - one entry per
 * file ever touched - not of its current state. A broad refactor touches
 * thousands, and at ~200 encoded bytes each that is the whole frame budget
 * spent on a panel the user may never open.
 *
 * The other aux arrays stay inline deliberately, and the distinction is worth
 * stating because it is the rule for anything added later: `pendingApprovals`,
 * `queue`, `managedCommands` and `heldUpdates` scale with CONCURRENT state -
 * approvals in flight, shells alive, items queued - which is bounded by what a
 * user and an agent can hold open at once. History-scaled lists are chunked;
 * state-scaled lists ride the snapshot and are measured by
 * {@link windowedSnapshotFitsFrame}.
 */
export const ACCUMULATED_CHANGE_CHUNK_MAX_BYTES = 256 * 1024;

/**
 * A slice of the accumulated-change summaries.
 *
 * `isFinal` marks the last one, at which point the client's list must agree
 * with the snapshot's `accumulatedFileChangeCount`. A mismatch means chunks
 * were lost, and the panel re-requests rather than rendering a total that
 * silently under-counts the files it would revert.
 */
export const chatAccumulatedChangeChunkSchema = lazySchema(() =>
  z.object({
    epoch: z.number().int().nonnegative(),
    /**
     * Which RE-STREAM this chunk belongs to. Incremented by the host every time
     * it starts the summary stream over, and unrelated to the transcript epoch.
     *
     * The client rebuilds from `fromIndex: 0` on every re-stream, so a chunk is
     * only ever an extension of chunks from its OWN generation. Without this the
     * client's only test is `fromIndex > assembled.length`, and the array it
     * measures is the PREVIOUS generation's - which the client deliberately
     * retains until a replacement chunk at index 0 arrives. Drop that first
     * chunk when an existing file changed without changing
     * `accumulatedFileChangeCount`, and the old array is still at the
     * authoritative length: a later chunk's `fromIndex` is not greater than it,
     * so it is accepted, and the panel ends up holding a prefix of the old set
     * spliced to a suffix of the new one. The stale digests then make every
     * content fetch return `stale`, and neither the gap check nor the
     * count-based watchdog has anything left to notice it with.
     */
    generation: z.number().int().nonnegative(),
    fromIndex: z.number().int().nonnegative(),
    summaries: z.array(chatAccumulatedFileChangeSummarySchema),
    isFinal: z.boolean(),
  }),
);
export const chatAccumulatedChangeChunkSchemaPreHtml = lazySchema(() =>
  chatAccumulatedChangeChunkSchema.extend({
    summaries: z.array(
      chatAccumulatedFileChangeSummarySchema.extend({
        artifact: checkpointArtifactTagSchemaPreHtml.nullish(),
      }),
    ),
  }),
);
export type ChatAccumulatedChangeChunk = z.infer<
  typeof chatAccumulatedChangeChunkSchema
>;

/**
 * Whether a bounded snapshot fits the frame ceiling after reserving
 * {@link WINDOWED_SNAPSHOT_FRAME_OVERHEAD_BYTES}, given its exact encoded size
 * from {@link windowedSnapshotEncodedBytes}. Accumulated changes travel in
 * chunks ({@link ACCUMULATED_CHANGE_CHUNK_MAX_BYTES}). If the snapshot is
 * too large, trim and remeasure the tail while rows remain. Only tail rows
 * can be fetched again with loadRange.
 */
export function windowedSnapshotFitsFrame(
  encodedBytes: number,
  maxBytes: number,
): boolean {
  return (
    encodedBytes + WINDOWED_SNAPSHOT_FRAME_OVERHEAD_BYTES <
    Math.min(maxBytes, WINDOWED_SNAPSHOT_MAX_BYTES)
  );
}

/**
 * The tail's record arrays as the snapshot carries them, with each record's
 * exact encoded size.
 *
 * `recordBytes` must answer `utf8ByteLength(encodeRecord(record))` for the very
 * object it is handed - a `RecordFingerprintMemo` lookup does, and so does
 * `recordByteLength`.
 */
export interface WindowedSnapshotTailRecords {
  readonly messages: readonly OpenMessage[];
  readonly events: readonly OpenChatEvent[];
  readonly recordBytes: (record: OpenMessage | OpenChatEvent) => number;
}

/**
 * The UTF-8 byte length of `JSON.stringify(snapshot)`, exactly.
 *
 * With `tailRecords`, the tail's records are not encoded again. A producer
 * that sheds tail rows measures one candidate per halving, every candidate
 * carries records the producer has already encoded once (its memo holds their
 * sizes), and those records are nearly all of a large snapshot's bytes. So only
 * the rest of the snapshot is stringified, with `tail.messages` and
 * `tail.events` emptied, and each record's size is added back.
 *
 * Exact, not an estimate, because a JSON array is encoded as `[`, its members'
 * own encodings joined by `,`, then `]`: the members' bytes plus one comma
 * between each pair is what the emptied `[]` stands in for. A record is an
 * object, so no member encodes as `null` in place of `undefined`. Spreading
 * keeps every key where it was, and the byte length of a concatenation is the
 * sum of its parts because every join falls on an ASCII character.
 *
 * The record path is taken only when `snapshot.tail.messages` and
 * `snapshot.tail.events` ARE the arrays `tailRecords` names. Anything else is
 * measured whole, so a caller that names other arrays gets an exact answer
 * slowly, never a wrong one quickly.
 */
export function windowedSnapshotEncodedBytes(
  snapshot: unknown,
  tailRecords: WindowedSnapshotTailRecords | null,
): number {
  if (
    tailRecords === null ||
    typeof snapshot !== "object" ||
    snapshot === null ||
    !("tail" in snapshot)
  ) {
    return utf8ByteLength(JSON.stringify(snapshot));
  }
  const tail = snapshot.tail;
  if (
    typeof tail !== "object" ||
    tail === null ||
    !("messages" in tail) ||
    !("events" in tail) ||
    tail.messages !== tailRecords.messages ||
    tail.events !== tailRecords.events
  ) {
    return utf8ByteLength(JSON.stringify(snapshot));
  }
  const withoutRecords = {
    ...snapshot,
    tail: { ...tail, messages: [], events: [] },
  };
  return (
    utf8ByteLength(JSON.stringify(withoutRecords)) +
    arrayMemberBytes(tailRecords.messages, tailRecords.recordBytes) +
    arrayMemberBytes(tailRecords.events, tailRecords.recordBytes)
  );
}

/** What a non-empty array's members add to its `[]`: their bytes and commas. */
function arrayMemberBytes<Item extends OpenMessage | OpenChatEvent>(
  members: readonly Item[],
  memberBytes: (member: Item) => number,
): number {
  if (members.length === 0) return 0;
  let bytes = members.length - 1;
  for (const member of members) bytes += memberBytes(member);
  return bytes;
}

/**
 * The `loadRange` request for `chat.subscribe@1.8` through `@1.59`.
 *
 * Retrying is safe. The host can reject a stale epoch. Both endpoints
 * are inclusive and `truncatedAtOrdinal` names the first row that did not fit.
 *
 * Serve the first row of a nonempty span even over budget. At full budget,
 * if that row alone exceeds 1 MiB and has complete records including a
 * message, `planTranscriptRange` allows up to 32 KiB more for contiguous
 * rows of the same turn with complete records and no new messages. Match
 * by `requestId` and check epoch and row ids to tolerate BULK reordering.
 */
export const chatLoadRangeRequestSchemaPreHeldRecords = lazySchema(() =>
  z.object({
    /**
     * Client-chosen id bounded in UTF-8 bytes within
     * `TRANSCRIPT_RANGE_ENVELOPE_RESERVE_BYTES`; see
     * {@link RANGE_REQUEST_ID_PATTERN}.
     */
    requestId: rangeRequestIdSchema,
    epoch: z.number().int().nonnegative(),
    fromOrdinal: z.number().int().nonnegative(),
    toOrdinal: z.number().int().nonnegative(),
    /**
     * The client's budget. The host CLAMPS this to
     * `TRANSCRIPT_RANGE_MAX_BYTES` - a client asking for 10 MiB is not a reason
     * to emit a 10 MiB frame. Positive rather than nonnegative because a zero
     * budget is a request that can only be answered by the always-serve-one
     * exception, which is a confusing thing to ask for deliberately.
     */
    maxBytes: z.number().int().positive(),
  }),
);

/** The live `loadRange` request: `chat.subscribe@1.60` adds `held`. */
export const chatLoadRangeRequestSchemaV178 = lazySchema(() =>
  chatLoadRangeRequestSchemaPreHeldRecords.extend({
    /**
     * Records the client holds, each at the tag it came with (see
     * {@link TRANSCRIPT_RANGE_HELD_RECORDS_MAX} for the rules). Absent or
     * empty: the answer leaves nothing out.
     */
    held: z
      .array(transcriptHeldRecordSchema)
      .max(TRANSCRIPT_RANGE_HELD_RECORDS_MAX)
      .optional(),
  }),
);
export const chatLoadRangeRequestSchema = lazySchema(() =>
  chatLoadRangeRequestSchemaV178.extend({
    heldTurn: heldTurnOfferSchema.optional(),
  }),
);
export type ChatLoadRangeRequest = z.infer<typeof chatLoadRangeRequestSchema>;

/** The released 1.22 tail: open harness ids, without MCP App stamps. */
export const openChatTranscriptWindowSchemaPreMcpApp = lazySchema(() =>
  chatTranscriptWindowSchemaPreMcpApp.extend({
    messages: z.array(openMessageSchemaPreMcpApp),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

/** The released 1.22 range, with the same pre-MCP-App body as its tail. */
export const openChatRangeResponseSchemaPreMcpApp = lazySchema(() =>
  chatRangeResponseSchemaPreMcpApp.extend({
    messages: z.array(openMessageSchemaPreMcpApp),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

/**
 * The tail as `chat.subscribe@1.23` and `@1.24` ship it: MCP App stamps live,
 * the user row without `1.25`'s `conversationRequest`.
 */
export const openChatTranscriptWindowSchemaPreConversation = lazySchema(() =>
  chatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreConversation),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

/** The `1.23`/`1.24` range, with the same pre-conversation body as its tail. */
export const openChatRangeResponseSchemaPreConversation = lazySchema(() =>
  chatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreConversation),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

/**
 * The tail as `chat.subscribe@1.25` through `@1.28` ship it: the live user row, the
 * tool block without `1.29`'s `agentMessageDelivery`.
 */
export const openChatTranscriptWindowSchemaPreDelivery = lazySchema(() =>
  chatTranscriptWindowSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreDelivery),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

/** The `1.25`-`1.28` range, with the same pre-delivery body as its tail. */
export const openChatRangeResponseSchemaPreDelivery = lazySchema(() =>
  chatRangeResponseSchemaPreProviderSelection.extend({
    messages: z.array(openMessageSchemaPreDelivery),
    events: z.array(openChatEventSchemaPreProviderSelection),
  }),
);

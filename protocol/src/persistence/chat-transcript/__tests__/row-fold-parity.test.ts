import { describe, expect, it } from "vitest";
import {
  chatEventSchema,
  type ChatEvent,
} from "@traycer/protocol/persistence/epic/chat-events";
import {
  messageSchema,
  type Message,
} from "@traycer/protocol/persistence/epic/messages";
import type { ChatSessionAnchor } from "@traycer/protocol/persistence/epic/senders";
import {
  foldTranscriptRows,
  projectTranscriptRows,
  turnKeysWithLaterOverlappingChanges,
  type TranscriptRowProjectionInput,
} from "@traycer/protocol/persistence/chat-transcript/row-projection";
import {
  checkpointChangePaths,
  overlappingCheckpointIds,
  overlappingCheckpointKeys,
  type TurnCheckpointManifest,
} from "@traycer/protocol/persistence/epic/checkpoint-manifests";
import {
  buildRowSkeleton,
  transcriptPreviewProjection,
} from "@traycer/protocol/persistence/chat-transcript/build-skeleton";
import {
  AUTO_JUDGE_NOTICE_MARKERS,
  type AutoJudgeNoticeMarker,
} from "@traycer/protocol/persistence/chat-transcript/row-order";
import {
  compareTranscriptRowOrder,
  encodeTranscriptRowOrder,
  EMPTY_TRANSCRIPT_FOLD_STATE,
  TRANSCRIPT_FOLD_STATE_VERSION,
  TRANSCRIPT_MESSAGE_FOLD_FACTS_VERSION,
  turnRowUnitKey,
  userRowUnitKey,
  type TranscriptFoldChange,
  type TranscriptFoldLoad,
  type TranscriptFoldLoadResult,
  type TranscriptFoldResult,
  type TranscriptFoldState,
} from "@traycer/protocol/persistence/chat-transcript/row-projection-fold-state";
import {
  CURRENT_ROW_FOLD_BUILD,
  RowFoldStore,
  type ApplyResult,
  type RowFoldBuild,
  type RowFoldChangeInput,
} from "./support/row-fold-store";
import { legacyProjectTranscriptRows } from "./support/legacy-row-projection-oracle";
import {
  foldTranscriptRows as v141FoldTranscriptRows,
  foldTranscriptRowsInMemory as v141FoldTranscriptRowsInMemory,
} from "./support/v1-4-1-row-projection";
import { steeredMessageIdsFromEvents } from "@traycer/protocol/persistence/chat-transcript/steer-lifecycle";
import {
  chatQueuedItemSchema,
  openChatQueuedItemSchema,
} from "@traycer/protocol/host/agent/gui/subscribe";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * Seeded, deterministic parity fuzz between the incremental fold
 * (`foldTranscriptRows`, driven through {@link RowFoldStore}) and the legacy
 * whole-history projection (the frozen oracle). Every op checks the store's
 * rows and skeleton against fresh oracle/`buildRowSkeleton`/
 * `projectTranscriptRows` runs over the SAME live records, and asserts the
 * increment declined only where the contract says it may.
 */

// ---------------------------------------------------------------------------
// Deterministic RNG
// ---------------------------------------------------------------------------

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function pick<T>(r: () => number, xs: readonly T[]): T {
  return xs[Math.floor(r() * xs.length)];
}

// ---------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------

let globalIdSeq = 0;
function freshId(prefix: string): string {
  globalIdSeq += 1;
  return `${prefix}${globalIdSeq}`;
}

function anchor(profileId: string): ChatSessionAnchor {
  return {
    harnessId: "claude",
    hostId: "host-1",
    sessionId: `session-${profileId}`,
    sessionWorkspaceSnapshot: {
      workspaceKind: "session-snapshot",
      primaryWorkspace: "/repo",
      secondaryWorkspaces: [],
    },
    claudeMessageUuid: "claude-msg-1",
    turnTailUuid: null,
    createdAt: 1000,
    coveredUntilMessageId: null,
    profileId,
    labelSnapshot: profileId,
    accountUuid: null,
    accentColor: null,
  };
}

/** An anchor whose turn ended at `turnTailUuid`. */
function endedAnchor(
  profileId: string,
  turnTailUuid: string,
): ChatSessionAnchor {
  return { ...anchor(profileId), turnTailUuid };
}

const ANCHORS: readonly (ChatSessionAnchor | null)[] = [
  null,
  anchor("a"),
  anchor("b"),
];

function userMessage(
  id: string,
  ts: number,
  sessionAnchor: ChatSessionAnchor | null,
): Message {
  return messageSchema.parse({
    role: "user",
    messageId: id,
    sender: { type: "user", userId: "u-1" },
    message: { kind: "user", content: { type: "doc" } },
    timestamp: ts,
    sessionAnchor,
  });
}

function textBlock(ts: number): unknown {
  return {
    blockId: freshId("blk"),
    status: "completed",
    timestamp: ts,
    type: "text",
    text: "hi",
    providerNotice: null,
  };
}

function autonomousResumeBlock(ts: number): unknown {
  return {
    blockId: freshId("blk"),
    status: "completed",
    timestamp: ts,
    type: "autonomous_resume",
    deliveryPlacement: null,
    triggers: [],
    wakeTriggers: [],
  };
}

function steerBlock(
  ts: number,
  queueItemId: string,
  messageId: string,
  mode: "safe_point" | "interrupt_restart",
): unknown {
  return {
    blockId: freshId("blk"),
    status: "completed",
    timestamp: ts,
    type: "steer",
    queueItemId,
    messageId,
    content: { type: "doc" },
    mode,
    sender: null,
  };
}

interface AssistantOpts {
  readonly turnProfile: boolean;
  readonly startedAt: number | null;
}

function assistantMessage(
  id: string,
  turnId: string | null,
  ts: number,
  blocks: readonly unknown[],
  opts: AssistantOpts,
): Message {
  return messageSchema.parse({
    role: "assistant",
    messageId: id,
    sender: {
      type: "agent",
      harnessId: "claude",
      agentId: "agent-1",
      displayName: null,
      reply: { expectsReply: false },
      inReplyTo: null,
    },
    blocks,
    startedAt: opts.startedAt,
    timestamp: ts,
    turnId,
    usage: null,
    reasoningEffort: null,
    serviceTier: null,
    imageResolutions: [],
    ...(opts.turnProfile
      ? { turnProfile: { profileId: "p", labelSnapshot: "P" } }
      : {}),
  });
}

interface EventFields {
  readonly id: string | null;
  readonly type: string;
  readonly ts: number;
  readonly turnId: string | null;
  readonly messageId: string | null;
  readonly queueItemId: string | null;
  readonly approvalId: string | null;
  readonly blockId: string | null;
  readonly metadata: Readonly<Record<string, unknown>> | null;
  readonly message: string | null;
}

const EVENT_DEFAULTS: EventFields = {
  id: null,
  type: "",
  ts: 0,
  turnId: null,
  messageId: null,
  queueItemId: null,
  approvalId: null,
  blockId: null,
  metadata: null,
  message: null,
};

function ev(fields: EventFields): ChatEvent {
  return chatEventSchema.parse({
    eventId: fields.id ?? freshId("ev"),
    type: fields.type,
    timestamp: fields.ts,
    clientActionId: null,
    actor: null,
    message: fields.message,
    turnId: fields.turnId,
    messageId: fields.messageId,
    queueItemId: fields.queueItemId,
    approvalId: fields.approvalId,
    blockId: fields.blockId,
    severity: "info",
    metadata: fields.metadata,
  });
}

function promptQueueItem(fields: {
  readonly queueItemId: string;
  readonly messageId: string;
  readonly ts: number;
  readonly status: string;
  readonly steerRequest: {
    readonly mode: "safe_point" | "interrupt_restart";
    readonly targetTurnId: string;
    readonly requestedAt: number;
  } | null;
}): Readonly<Record<string, unknown>> {
  return {
    kind: "prompt",
    queueItemId: fields.queueItemId,
    messageId: fields.messageId,
    message: { kind: "user", content: { type: "doc", content: [] } },
    sender: { type: "user", userId: "u-1" },
    settings: {
      harnessId: "codex",
      model: "gpt-5-codex",
      permissionMode: "supervised",
      reasoningEffort: null,
      agentMode: "epic",
    },
    status: fields.status,
    targetTurnId:
      fields.steerRequest === null ? null : fields.steerRequest.targetTurnId,
    steerRequest: fields.steerRequest,
    fallbackReason: null,
    createdAt: fields.ts,
    updatedAt: fields.ts,
  };
}

/** A `queue.steerRequested` event carrying a durable interrupt-restart request. */
function steerRequestedEvent(
  ts: number,
  turnId: string,
  queueItemId: string,
  messageId: string,
): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type: "queue.steerRequested",
    ts,
    turnId,
    messageId,
    queueItemId,
    metadata: {
      items: [
        promptQueueItem({
          queueItemId,
          messageId,
          ts,
          status: "steer_requested",
          steerRequest: {
            mode: "interrupt_restart",
            targetTurnId: turnId,
            requestedAt: ts,
          },
        }),
      ],
    },
  });
}

type SteerRetractionType =
  | "queue.fallback"
  | "queue.resumed"
  | "queue.cancelled"
  | "queue.steerAborted";

/** Retracts a steer by naming the messageId directly. */
function steerRetractByMessage(
  type: SteerRetractionType,
  ts: number,
  messageId: string,
): ChatEvent {
  return ev({ ...EVENT_DEFAULTS, type, ts, messageId });
}

/** Retracts a steer by naming the queueItemId directly. */
function steerRetractByQueueItem(
  type: SteerRetractionType,
  ts: number,
  queueItemId: string,
): ChatEvent {
  return ev({ ...EVENT_DEFAULTS, type, ts, queueItemId });
}

/** Retracts a steer via an `items` snapshot in which the item no longer holds an active steer. */
function steerRetractBySnapshot(
  type: SteerRetractionType,
  ts: number,
  queueItemId: string,
  messageId: string,
): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type,
    ts,
    metadata: {
      items: [
        promptQueueItem({
          queueItemId,
          messageId,
          ts,
          status: "pending",
          steerRequest: null,
        }),
      ],
    },
  });
}

function checkpointEvent(fields: {
  readonly ts: number;
  readonly turnId: string;
  readonly checkpointId: string;
  readonly entries: readonly {
    readonly filePath: string;
    readonly beforeHash: string;
    readonly afterHash: string;
  }[];
}): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type: "checkpoint.captured",
    ts: fields.ts,
    turnId: fields.turnId,
    metadata: {
      schemaVersion: 1,
      checkpointId: fields.checkpointId,
      capturingUserId: "u-1",
      capturingHostId: "h-1",
      allowedRoots: ["/w"],
      workingDirectory: "/w",
      capturedAt: fields.ts,
      entries: fields.entries.map((entry) => ({
        filePath: entry.filePath,
        operation: "edit" as const,
        beforeHash: entry.beforeHash,
        afterHash: entry.afterHash,
        undoable: true,
        reason: null,
        artifact: null,
      })),
    },
  });
}

type SetupEventType =
  | "setup.creating"
  | "setup.running"
  | "setup.succeeded"
  | "setup.failed"
  | "setup.cancelled"
  | "worktree.missing";

function setupEvent(
  type: SetupEventType,
  ts: number,
  workspacePath: string,
  triggeringMessageId: string | null,
): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type,
    ts,
    metadata: { workspacePath, triggeringMessageId },
  });
}

function pauseOpenEvent(
  type: "approval.requested" | "interview.requested",
  ts: number,
  turnId: string,
  correlation: {
    readonly approvalId: string | null;
    readonly blockId: string | null;
  },
): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type,
    ts,
    turnId,
    approvalId: correlation.approvalId,
    blockId: correlation.blockId,
  });
}

function pauseCloseEvent(
  type:
    | "approval.resolved"
    | "approval.denied"
    | "approval.abandoned"
    | "interview.resolved"
    | "interview.errored",
  ts: number,
  turnId: string | null,
  correlation: {
    readonly approvalId: string | null;
    readonly blockId: string | null;
  },
): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type,
    ts,
    turnId,
    approvalId: correlation.approvalId,
    blockId: correlation.blockId,
  });
}

function turnEvent(
  type: "turn.started" | "turn.completed" | "turn.stopped" | "turn.interrupted",
  ts: number,
  turnId: string,
  messageId: string | null,
): ChatEvent {
  return ev({ ...EVENT_DEFAULTS, type, ts, turnId, messageId });
}

/** An `approval.denied` the unattended-refusal pass draws a row for. */
function unattendedDenialEvent(ts: number): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type: "approval.denied",
    ts,
    metadata: {
      autoJudge: {
        attendanceReason: "agent-created",
        rule: "r1",
        reason: "no human attending",
      },
    },
  });
}

/**
 * An auto-mode judge notice as the host writes it: `permission.blocked` with
 * the notice as its `message` and a marker under `metadata.autoJudge`, in a
 * turn or outside one.
 */
function autoJudgeNoticeEvent(
  ts: number,
  marker: AutoJudgeNoticeMarker,
  turnId: string | null,
): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type: "permission.blocked",
    ts,
    turnId,
    message: `Judge notice (${marker}).`,
    metadata: { autoJudge: marker },
  });
}

/** An older `permission.blocked` emitter's shape: no marker, so no row. */
function markerlessBlockedEvent(ts: number, turnId: string | null): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type: "permission.blocked",
    ts,
    turnId,
    message: "Blocked by the sandbox.",
    metadata: { reason: "sandbox" },
  });
}

/** A `send.failed` the notification-anchor pass draws a row for. */
function notificationAnchorEvent(ts: number): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type: "send.failed",
    ts,
    message: "network error",
    metadata: { notificationAnchor: true, code: "ECONNRESET" },
  });
}

// ---------------------------------------------------------------------------
// Parity assertions
// ---------------------------------------------------------------------------

/**
 * What a chat should project to, as JSON. Every op compares whole histories, and
 * a deep `toEqual` of them was a quarter of this file's time, so equal JSON
 * answers first; a difference, including one only of key order, still gets
 * `toEqual`'s verdict and its diff.
 */
interface FreshProjections {
  readonly oracleRows: string;
  readonly projectedRows: string;
  readonly freshSkeleton: string;
}

function freshProjections(
  input: TranscriptRowProjectionInput,
): FreshProjections {
  return {
    oracleRows: JSON.stringify(legacyProjectTranscriptRows(input)),
    projectedRows: JSON.stringify(projectTranscriptRows(input)),
    freshSkeleton: JSON.stringify(
      buildRowSkeleton(input, transcriptPreviewProjection, null),
    ),
  };
}

function expectSameJson(actual: string, expected: string, label: string): void {
  if (actual === expected) return;
  expect(JSON.parse(actual), label).toEqual(JSON.parse(expected));
}

function assertRowParity(store: RowFoldStore, label: string): void {
  assertRowParityWith(store, label, freshProjections(store.projectionInput()));
}

function assertRowParityWith(
  store: RowFoldStore,
  label: string,
  { oracleRows, projectedRows, freshSkeleton }: FreshProjections,
): void {
  expectSameJson(
    JSON.stringify(store.rowsSorted()),
    oracleRows,
    `${label}: rows vs legacy oracle`,
  );
  expectSameJson(
    projectedRows,
    oracleRows,
    `${label}: projectTranscriptRows vs legacy oracle`,
  );
  expectSameJson(
    JSON.stringify(store.skeletonSorted()),
    freshSkeleton,
    `${label}: skeleton vs buildRowSkeleton`,
  );

  const orders = store.allOrders();
  const encoded = orders.map(encodeTranscriptRowOrder);
  expect(new Set(encoded).size, `${label}: order keys unique`).toBe(
    encoded.length,
  );
  const byComparator = [...orders]
    .sort(compareTranscriptRowOrder)
    .map(encodeTranscriptRowOrder);
  const byEncodedString = [...encoded].sort();
  expect(
    byEncodedString,
    `${label}: order key sort matches comparator sort`,
  ).toEqual(byComparator);
}

/** The turn end of the anchor on `turnKey`'s first assistant row. */
function turnEndOf(
  store: RowFoldStore,
  turnKey: string,
): string | null | undefined {
  for (const row of store.rowsSorted()) {
    if (row.source.kind !== "assistant-slice") continue;
    if (row.source.turnKey !== turnKey) continue;
    return row.context.sessionAnchor?.turnTailUuid;
  }
  return undefined;
}

interface StepOptions {
  readonly mayDecline: boolean;
}

function applyStep(
  store: RowFoldStore,
  change: RowFoldChangeInput,
  options: StepOptions,
  label: string,
) {
  const result = store.apply(change);
  if (!result.continued) {
    expect(
      options.mayDecline,
      `${label}: unexpected decline (${result.reason})`,
    ).toBe(true);
  }
  assertRowParity(store, label);
  return result;
}

function emptyChange(activeTurnId: string | null): RowFoldChangeInput {
  return { upserts: [], removes: [], events: [], activeTurnId };
}

// ---------------------------------------------------------------------------
// The randomized fuzz engine (scenario families a-f)
// ---------------------------------------------------------------------------

interface Features {
  readonly steerBlocks: boolean;
  readonly interruptRestart: boolean;
  readonly historyEdits: boolean;
  readonly pauseEvents: boolean;
  readonly checkpoints: boolean;
  /**
   * Swaps the checkpoint branch's simple one-entry/one-path emitter for
   * {@link checkpointHeavyOp}'s wider mix (P1): 1-4 entries over a 5-path
   * pool, no-ops, non-undoable null/null entries, unparseable/null metadata,
   * `turnId: null` checkpoints, and deliberate superseding-manifest overlap
   * shapes. It also draws that op on {@link CHECKPOINT_HEAVY_OP_SHARE} of all
   * ops before the shared mix is consulted. Requires `checkpoints: true`.
   */
  readonly checkpointHeavy: boolean;
  readonly setupCards: boolean;
  readonly legacyRecords: boolean;
  readonly activeTurnFlips: boolean;
  /**
   * Row-materializing events of the passes after the fork links - see
   * {@link eventRowsOp}. Its branch sits inside the range the pause events
   * otherwise take, so families without it draw the same ops as before.
   */
  readonly eventRows: boolean;
  /**
   * Rewrites of a user record's anchor alone - see {@link anchorEditOp}. Drawn
   * ahead of the shared mix, only where enabled.
   */
  readonly anchorEdits: boolean;
}

const LIVE_CHAT_FEATURES: Features = {
  steerBlocks: true,
  interruptRestart: true,
  historyEdits: false,
  pauseEvents: false,
  checkpoints: false,
  checkpointHeavy: false,
  setupCards: false,
  legacyRecords: false,
  activeTurnFlips: true,
  eventRows: false,
  anchorEdits: false,
};

const HISTORY_EDIT_FEATURES: Features = {
  ...LIVE_CHAT_FEATURES,
  historyEdits: true,
};

const EVENTS_FEATURES: Features = {
  ...LIVE_CHAT_FEATURES,
  pauseEvents: true,
  checkpoints: true,
  setupCards: true,
};

const LEGACY_FEATURES: Features = {
  ...LIVE_CHAT_FEATURES,
  legacyRecords: true,
  historyEdits: true,
};

/**
 * The no-flip control. Every other family flips the active turn (it rides in
 * `LIVE_CHAT_FEATURES`), so this is the one family that isolates the flips:
 * the event mix of `c-events` with the active turn left alone.
 */
const NO_FLIP_FEATURES: Features = {
  ...EVENTS_FEATURES,
  activeTurnFlips: false,
};

const BATCH_FEATURES: Features = { ...EVENTS_FEATURES, historyEdits: true };

/** The event-pass mix: notification anchors, unattended refusals, judge notices. */
const EVENT_ROWS_FEATURES: Features = { ...EVENTS_FEATURES, eventRows: true };

/** P1: the checkpoint-heavy fuzz feature mix. See {@link checkpointHeavyOp}. */
const CHECKPOINT_HEAVY_FEATURES: Features = {
  ...EVENTS_FEATURES,
  checkpointHeavy: true,
};

/** History edits and events, plus rewrites that keep a user record's timestamp. */
const ANCHOR_EDIT_FEATURES: Features = {
  ...BATCH_FEATURES,
  anchorEdits: true,
};

/**
 * What a family's {@link anchorEditOp} changes reached: those that read facts
 * from before the walk region without reading the whole chat, and the assistant
 * rows whose anchor such a change moved.
 */
interface AnchorEditTally {
  readsFromBeforeRegion: number;
  reanchoredRows: number;
}

/** P1: counters the checkpoint-heavy fuzz reports at the end of its run. */
interface CheckpointFuzzStats {
  ops: number;
  supersedes: number;
  subset: number;
  superset: number;
  disjoint: number;
  empty: number;
}

function newCheckpointFuzzStats(): CheckpointFuzzStats {
  return {
    ops: 0,
    supersedes: 0,
    subset: 0,
    superset: 0,
    disjoint: 0,
    empty: 0,
  };
}

/** Which branch of {@link randomOp} drew an op. */
type FuzzOpKind =
  | "user"
  | "assistant"
  | "history-edit"
  | "anchor-edit"
  | "event-rows"
  | "pause"
  | "checkpoint"
  | "setup"
  | "turn-end"
  | "active-flip";

/**
 * The op kinds a family's features let {@link randomOp} draw. `turn-end` has
 * no feature of its own: every family can end a turn once one exists.
 */
function opKindsEnabledBy(features: Features): readonly FuzzOpKind[] {
  const kinds: FuzzOpKind[] = ["user", "assistant", "turn-end"];
  if (features.historyEdits) kinds.push("history-edit");
  if (features.anchorEdits) kinds.push("anchor-edit");
  if (features.eventRows) kinds.push("event-rows");
  if (features.pauseEvents) kinds.push("pause");
  if (features.checkpoints) kinds.push("checkpoint");
  if (features.setupCards) kinds.push("setup");
  if (features.activeTurnFlips) kinds.push("active-flip");
  return kinds;
}

interface ChatModel {
  readonly users: string[];
  readonly turns: string[];
  readonly messages: string[];
  /** The live assistant records, and the turn each was written under. */
  readonly assistants: {
    readonly id: string;
    readonly turnId: string | null;
  }[];
  clock: number;
  /**
   * P1: each turn's last RETAINED checkpoint's changed paths, as this fuzz
   * model constructed it - used only by {@link checkpointHeavyOp} to build
   * deliberate subset/superset/disjoint/empty superseding relations. Other
   * families never touch it.
   */
  readonly checkpointPaths: Map<string, readonly string[]>;
  readonly checkpointStats: CheckpointFuzzStats;
  /** How many ops each branch of {@link randomOp} drew. */
  readonly opKinds: Map<FuzzOpKind, number>;
  readonly anchorEditTally: AnchorEditTally;
}

function newModel(): ChatModel {
  return {
    users: [],
    turns: [],
    messages: [],
    assistants: [],
    clock: 1000,
    checkpointPaths: new Map(),
    checkpointStats: newCheckpointFuzzStats(),
    opKinds: new Map(),
    anchorEditTally: { readsFromBeforeRegion: 0, reanchoredRows: 0 },
  };
}

// ---------------------------------------------------------------------------
// P1: the checkpoint-heavy manifest mix
// ---------------------------------------------------------------------------

const CHECKPOINT_PATH_POOL: readonly string[] = [
  "/w/a.ts",
  "/w/b.ts",
  "/w/c.ts",
  "/w/d.ts",
  "/w/e.ts",
];

function realCheckpointEntry(filePath: string): unknown {
  return {
    filePath,
    operation: "edit",
    beforeHash: "h0",
    afterHash: freshId("h"),
    undoable: true,
    reason: null,
    artifact: null,
  };
}

/** `undoable: true`, `beforeHash === afterHash` - a genuine no-op entry. */
function noOpCheckpointEntry(filePath: string): unknown {
  return {
    filePath,
    operation: "edit",
    beforeHash: "h-same",
    afterHash: "h-same",
    undoable: true,
    reason: null,
    artifact: null,
  };
}

/**
 * `undoable: false`, `beforeHash === afterHash === null` - a denied/binary
 * edit attempt. Despite the equal (null) hashes this is NOT a no-op per
 * `isNoOpCheckpointEntry`, because `undoable` is false: it counts as a real
 * change.
 */
function nonUndoableNullCheckpointEntry(filePath: string): unknown {
  return {
    filePath,
    operation: "edit",
    beforeHash: null,
    afterHash: null,
    undoable: false,
    reason: "denied",
    artifact: null,
  };
}

/**
 * Builds manifest entries whose changed-path set (per `checkpointChangePaths`)
 * is exactly `targetChangedPaths`. An empty target still produces content - a
 * manifest with entries that all turn out to be no-ops - rather than an empty
 * `entries` array, since that is the shape a real "touched nothing" turn
 * produces.
 */
function checkpointManifestEntriesFor(
  r: () => number,
  targetChangedPaths: readonly string[],
): unknown[] {
  if (targetChangedPaths.length === 0) {
    return [noOpCheckpointEntry(pick(r, CHECKPOINT_PATH_POOL))];
  }
  return targetChangedPaths.map((filePath) =>
    r() < 0.3
      ? nonUndoableNullCheckpointEntry(filePath)
      : realCheckpointEntry(filePath),
  );
}

function checkpointManifestMetadata(
  ts: number,
  checkpointId: string,
  entries: readonly unknown[],
): Readonly<Record<string, unknown>> {
  return {
    schemaVersion: 1,
    checkpointId,
    capturingUserId: "u-1",
    capturingHostId: "h-1",
    allowedRoots: ["/w"],
    workingDirectory: "/w",
    capturedAt: ts,
    entries,
  };
}

/** A `checkpoint.captured` event with metadata supplied verbatim (may be unparseable or null). */
function rawCheckpointEvent(fields: {
  readonly ts: number;
  readonly turnId: string | null;
  readonly metadata: Readonly<Record<string, unknown>> | null;
}): ChatEvent {
  return ev({
    ...EVENT_DEFAULTS,
    type: "checkpoint.captured",
    ts: fields.ts,
    turnId: fields.turnId,
    metadata: fields.metadata,
  });
}

/**
 * P1's op generator: 1-4 entries over the 5-path pool, no-ops, non-undoable
 * null/null entries, unparseable metadata, `metadata: null`, `turnId: null`
 * checkpoints, and - the case the simple one-entry emitter can never hit -
 * a checkpoint SUPERSEDING an existing turn's retained one, with its changed
 * paths deliberately a subset, a superset, disjoint from, or empty relative
 * to the turn's prior retained paths.
 */
function checkpointHeavyOp(
  r: () => number,
  model: ChatModel,
  events: ChatEvent[],
): void {
  model.checkpointStats.ops += 1;
  const roll = r();

  if (roll < 0.1 && model.turns.length > 0) {
    events.push(
      rawCheckpointEvent({
        ts: model.clock,
        turnId: pick(r, model.turns),
        metadata: { schemaVersion: 99, checkpointId: freshId("cp") },
      }),
    );
    return;
  }
  if (roll < 0.2 && model.turns.length > 0) {
    events.push(
      rawCheckpointEvent({
        ts: model.clock,
        turnId: pick(r, model.turns),
        metadata: null,
      }),
    );
    return;
  }
  if (roll < 0.3) {
    const count = 1 + Math.floor(r() * 4);
    const paths = [
      ...new Set(
        Array.from({ length: count }, () => pick(r, CHECKPOINT_PATH_POOL)),
      ),
    ];
    events.push(
      rawCheckpointEvent({
        ts: model.clock,
        turnId: null,
        metadata: checkpointManifestMetadata(
          model.clock,
          freshId("cp"),
          checkpointManifestEntriesFor(r, paths),
        ),
      }),
    );
    return;
  }

  if (model.turns.length === 0) return;
  const turnId = pick(r, model.turns);
  const prior = model.checkpointPaths.get(turnId);
  let targetPaths: string[];
  if (prior !== undefined && r() < 0.6) {
    model.checkpointStats.supersedes += 1;
    const relation = r();
    if (relation < 0.25 && prior.length > 1) {
      targetPaths = [...prior].slice(
        0,
        Math.max(1, Math.floor(prior.length / 2)),
      );
      model.checkpointStats.subset += 1;
    } else if (relation < 0.5) {
      const extra = CHECKPOINT_PATH_POOL.filter((p) => !prior.includes(p));
      targetPaths = extra.length > 0 ? [...prior, pick(r, extra)] : [...prior];
      model.checkpointStats.superset += 1;
    } else if (relation < 0.75) {
      const disjointPool = CHECKPOINT_PATH_POOL.filter(
        (p) => !prior.includes(p),
      );
      targetPaths = disjointPool.length > 0 ? [pick(r, disjointPool)] : [];
      model.checkpointStats.disjoint += 1;
    } else {
      targetPaths = [];
      model.checkpointStats.empty += 1;
    }
  } else {
    // At least 2 distinct paths so a later supersede has room to pick a
    // genuine (non-trivial) subset.
    const uniqueCount = 2 + Math.floor(r() * 3);
    const shuffled = [...CHECKPOINT_PATH_POOL].sort(() => r() - 0.5);
    targetPaths = shuffled.slice(0, Math.min(uniqueCount, shuffled.length));
  }

  const checkpointId = freshId("cp");
  const entries = checkpointManifestEntriesFor(r, targetPaths);
  events.push(
    rawCheckpointEvent({
      ts: model.clock,
      turnId,
      metadata: checkpointManifestMetadata(model.clock, checkpointId, entries),
    }),
  );
  model.checkpointPaths.set(turnId, targetPaths);
}

function blocksFor(
  r: () => number,
  model: ChatModel,
  features: Features,
): unknown[] {
  const kind = r();
  const text = textBlock(model.clock);
  if (kind < 0.1) return [];
  if (kind < 0.25) return [autonomousResumeBlock(model.clock), text];
  if (features.steerBlocks && kind < 0.4 && model.users.length > 0) {
    const targetUser = pick(r, model.users);
    const mode: "safe_point" | "interrupt_restart" =
      features.interruptRestart && r() < 0.5
        ? "interrupt_restart"
        : "safe_point";
    return [text, steerBlock(model.clock, freshId("q"), targetUser, mode)];
  }
  return [text];
}

/**
 * Row-materializing events of the three passes that follow the fork links: a
 * notification-anchor `send.failed` (pass 3), an unattended `approval.denied`
 * (4) and an auto-mode judge notice (5), plus a markerless `permission.blocked`
 * that must draw nothing. The most common op writes a notice and a denial on
 * ONE timestamp with the notice first in the log, so the pass order - not the
 * log order - has to decide the tie, exactly as the projector's passes do.
 */
function eventRowsOp(
  r: () => number,
  model: ChatModel,
  events: ChatEvent[],
): void {
  const turnId =
    model.turns.length > 0 && r() < 0.5 ? pick(r, model.turns) : null;
  const y = r();
  if (y < 0.4) {
    events.push(
      autoJudgeNoticeEvent(
        model.clock,
        pick(r, AUTO_JUDGE_NOTICE_MARKERS),
        turnId,
      ),
      unattendedDenialEvent(model.clock),
    );
  } else if (y < 0.6) {
    events.push(
      autoJudgeNoticeEvent(
        model.clock,
        pick(r, AUTO_JUDGE_NOTICE_MARKERS),
        turnId,
      ),
    );
  } else if (y < 0.75) {
    events.push(unattendedDenialEvent(model.clock));
  } else if (y < 0.9) {
    events.push(notificationAnchorEvent(model.clock));
  } else {
    events.push(markerlessBlockedEvent(model.clock, turnId));
  }
}

/** Each assistant row's anchor, as stored. */
function assistantRowAnchors(store: RowFoldStore): Map<string, string> {
  const anchors = new Map<string, string>();
  for (const row of store.rowsSorted()) {
    if (row.source.kind !== "assistant-slice") continue;
    anchors.set(
      row.rowId,
      JSON.stringify(row.context.sessionAnchor ?? null),
    );
  }
  return anchors;
}

/** The position the stored walk region starts at, `null` for the whole chat. */
function regionFromOf(store: RowFoldStore): number | null {
  const state = JSON.parse(store.stateJson()) as TranscriptFoldState;
  return state.region.from;
}

/** `null` gains an anchor; an anchor mostly only gets another turn end. */
function editedAnchor(
  r: () => number,
  held: ChatSessionAnchor | null,
): ChatSessionAnchor | null {
  if (held === null) return anchor(pick(r, ["a", "b"]));
  const roll = r();
  if (roll < 0.7) return { ...held, turnTailUuid: freshId("tail") };
  if (roll < 0.85) return anchor(held.profileId === "a" ? "b" : "a");
  return null;
}

/**
 * Rewrites one live user record's anchor and keeps its timestamp: the newest
 * record half the time, otherwise any.
 */
function anchorEditOp(
  store: RowFoldStore,
  model: ChatModel,
  r: () => number,
  label: string,
): ApplyResult {
  const users = store
    .projectionInput()
    .messages.filter((message) => message.role === "user");
  if (users.length === 0) {
    return applyStep(
      store,
      emptyChange(null),
      { mayDecline: false },
      label,
    );
  }
  countOpKind(model, "anchor-edit");
  const user = r() < 0.5 ? users[users.length - 1] : pick(r, users);
  const rewritten = userMessage(
    user.messageId,
    user.timestamp,
    editedAnchor(r, user.sessionAnchor),
  );
  const regionFrom = regionFromOf(store);
  const before = assistantRowAnchors(store);
  const result = applyStep(
    store,
    { upserts: [rewritten], removes: [], events: [], activeTurnId: null },
    { mayDecline: false },
    label,
  );
  const reads = result.loads.filter((load) => load.kind === "facts-from");
  const readFromBeforeRegion =
    regionFrom !== null &&
    reads.every((load) => load.position !== null) &&
    reads.some((load) => Number(load.position) < regionFrom);
  if (readFromBeforeRegion) {
    model.anchorEditTally.readsFromBeforeRegion += 1;
    for (const [rowId, held] of assistantRowAnchors(store)) {
      if (before.get(rowId) !== held) {
        model.anchorEditTally.reanchoredRows += 1;
      }
    }
  }
  return result;
}

/**
 * P1: the share of the checkpoint-heavy family's ops that
 * {@link checkpointHeavyOp} takes before the shared mix in {@link randomOp} is
 * consulted. Through the shared mix alone the family drew a checkpoint op on
 * about 3% of ops, so it needed 500 ops per seed to total 146 checkpoint ops
 * and a single disjoint supersede across all eight seeds. Every op checks the
 * whole history against the oracle, so a seed of that length costs O(ops^2):
 * about 1.4 s locally, and more than vitest's 5 s timeout on a loaded CI
 * runner. The ops this draw does not take keep the shared distribution.
 */
const CHECKPOINT_HEAVY_OP_SHARE = 0.3;

/** The share of the anchor-edit family's ops that {@link anchorEditOp} takes. */
const ANCHOR_EDIT_OP_SHARE = 0.25;

function countOpKind(model: ChatModel, kind: FuzzOpKind): void {
  model.opKinds.set(kind, (model.opKinds.get(kind) ?? 0) + 1);
}

/** One randomized op, applied and checked. */
function randomOp(
  store: RowFoldStore,
  model: ChatModel,
  r: () => number,
  features: Features,
  label: string,
): ApplyResult {
  model.clock += Math.floor(r() * 5);
  const upserts: Message[] = [];
  const removes: string[] = [];
  const events: ChatEvent[] = [];
  let activeTurnId: string | null = null;

  // Drawn only in the checkpoint-heavy family, so every other family's ops
  // come off the same random sequence as before.
  if (features.checkpointHeavy && r() < CHECKPOINT_HEAVY_OP_SHARE) {
    countOpKind(model, "checkpoint");
    checkpointHeavyOp(r, model, events);
    return applyStep(
      store,
      { upserts, removes, events, activeTurnId },
      { mayDecline: false },
      label,
    );
  }

  if (features.anchorEdits && r() < ANCHOR_EDIT_OP_SHARE) {
    return anchorEditOp(store, model, r, label);
  }

  const x = r();
  let kind: FuzzOpKind | null = null;
  if (x < 0.22) {
    kind = "user";
    const id = freshId("m");
    upserts.push(userMessage(id, model.clock, pick(r, ANCHORS)));
    model.users.push(id);
    model.messages.push(id);
  } else if (x < 0.5) {
    kind = "assistant";
    let turnId: string;
    const startedAt = features.legacyRecords && r() < 0.2 ? null : model.clock;
    if (model.turns.length === 0 || r() < 0.4) {
      turnId = freshId("t");
      model.turns.push(turnId);
      if (r() < 0.5)
        events.push(turnEvent("turn.started", model.clock, turnId, null));
    } else {
      turnId =
        r() < 0.8 ? model.turns[model.turns.length - 1] : pick(r, model.turns);
    }
    const blocks = blocksFor(r, model, features);
    const id = freshId("m");
    const recordTurnId = features.legacyRecords && r() < 0.15 ? null : turnId;
    upserts.push(
      assistantMessage(id, recordTurnId, model.clock, blocks, {
        turnProfile: r() < 0.15,
        startedAt,
      }),
    );
    model.messages.push(id);
    model.assistants.push({ id, turnId: recordTurnId });
    if (r() < 0.3) activeTurnId = turnId;
  } else if (features.historyEdits && x < 0.6) {
    kind = "history-edit";
    // Rewrite an existing user's session anchor (a fallback hop).
    if (model.users.length > 0) {
      const id = pick(r, model.users);
      upserts.push(userMessage(id, model.clock, pick(r, ANCHORS)));
    }
  } else if (features.historyEdits && x < 0.7) {
    kind = "history-edit";
    // Rewrite an existing assistant record's blocks (facts change), in place.
    if (model.assistants.length > 0) {
      const picked = pick(r, model.assistants);
      upserts.push(
        assistantMessage(
          picked.id,
          picked.turnId,
          model.clock,
          blocksFor(r, model, features),
          { turnProfile: r() < 0.2, startedAt: model.clock },
        ),
      );
    }
  } else if (features.historyEdits && x < 0.8) {
    kind = "history-edit";
    // Remove one or a few live records, tail-biased.
    if (model.messages.length > 0) {
      const count = r() < 0.3 ? 1 + Math.floor(r() * 3) : 1;
      const tail = r() < 0.7;
      for (let i = 0; i < count; i += 1) {
        const index = tail
          ? model.messages.length - 1 - Math.min(i, model.messages.length - 1)
          : Math.floor(r() * model.messages.length);
        const id = model.messages[index];
        if (id !== undefined) removes.push(id);
      }
      // A removed record is never rewritten afterwards.
      for (const removedId of removes) {
        const at = model.assistants.findIndex(
          (assistant) => assistant.id === removedId,
        );
        if (at !== -1) model.assistants.splice(at, 1);
      }
    }
  } else if (features.eventRows && x < 0.68) {
    kind = "event-rows";
    eventRowsOp(r, model, events);
  } else if (features.pauseEvents && x < 0.86 && model.turns.length > 0) {
    kind = "pause";
    const turnId = pick(r, model.turns);
    if (r() < 0.5) {
      events.push(
        pauseOpenEvent(
          r() < 0.5 ? "approval.requested" : "interview.requested",
          model.clock,
          turnId,
          {
            approvalId: r() < 0.5 ? freshId("appr") : null,
            blockId: r() < 0.5 ? freshId("blk") : null,
          },
        ),
      );
    } else {
      events.push(
        pauseCloseEvent("approval.resolved", model.clock, turnId, {
          approvalId: freshId("appr-unmatched"),
          blockId: null,
        }),
      );
    }
  } else if (
    features.checkpoints &&
    x < 0.9 &&
    (model.turns.length > 0 || features.checkpointHeavy)
  ) {
    kind = "checkpoint";
    if (features.checkpointHeavy) {
      checkpointHeavyOp(r, model, events);
    } else {
      const turnId = pick(r, model.turns);
      events.push(
        checkpointEvent({
          ts: model.clock,
          turnId,
          checkpointId: freshId("cp"),
          entries: [
            {
              filePath: pick(r, ["/w/a.ts", "/w/b.ts", "/w/c.ts"]),
              beforeHash: "h0",
              afterHash: "h1",
            },
          ],
        }),
      );
    }
  } else if (features.setupCards && x < 0.94) {
    kind = "setup";
    const triggering =
      model.users.length > 0 && r() < 0.5 ? pick(r, model.users) : null;
    events.push(
      setupEvent(
        pick(r, [
          "setup.creating",
          "setup.running",
          "setup.succeeded",
        ] as const),
        model.clock,
        "/repo",
        triggering,
      ),
    );
  } else if (model.turns.length > 0 && x < 0.97) {
    kind = "turn-end";
    const turnId = pick(r, model.turns);
    const type = pick(r, [
      "turn.completed",
      "turn.stopped",
      "turn.interrupted",
    ] as const);
    events.push(
      turnEvent(
        type,
        model.clock,
        turnId,
        type === "turn.stopped" && model.users.length > 0
          ? pick(r, model.users)
          : null,
      ),
    );
  } else if (features.activeTurnFlips) {
    kind = "active-flip";
    activeTurnId =
      model.turns.length > 0 && r() < 0.5 ? pick(r, model.turns) : null;
  }
  if (kind !== null) countOpKind(model, kind);

  return applyStep(
    store,
    { upserts, removes, events, activeTurnId },
    { mayDecline: false },
    label,
  );
}

// Every push runs half of each fuzz's seeds; the nightly `measurements.yml` runs
// them all.
const RUN_EVERY_SEED = process.env.HOST_MEASUREMENT_FULL === "1";

function runFuzzedFamily(
  name: string,
  features: Features,
  allSeeds: number,
  ops: number,
): void {
  const seeds = RUN_EVERY_SEED ? allSeeds : Math.ceil(allSeeds / 2);
  describe(`fuzz family: ${name}`, () => {
    // Per family, never a module global: one family cannot borrow another's count.
    const rewriteTally = { assistantRewrites: 0 };
    const anchorTally: AnchorEditTally = {
      readsFromBeforeRegion: 0,
      reanchoredRows: 0,
    };
    for (let seed = 1; seed <= seeds; seed += 1) {
      it(`seed ${seed}`, () => {
        const store = new RowFoldStore(`chat-${name}-${seed}`);
        const model = newModel();
        const r = rng(seed * 7919 + name.length);
        for (let op = 0; op < ops; op += 1) {
          randomOp(store, model, r, features, `${name} seed ${seed} op ${op}`);
        }
        rewriteTally.assistantRewrites += store.assistantRewrites;
        anchorTally.readsFromBeforeRegion +=
          model.anchorEditTally.readsFromBeforeRegion;
        anchorTally.reanchoredRows += model.anchorEditTally.reanchoredRows;
        expect(
          store.declines,
          `${name} seed ${seed}: unexpected declines`,
        ).toEqual([]);
        if (features.eventRows) tallyEventRows(store, eventRowTally);
      });
    }
    if (features.historyEdits) {
      // Without this the family could pass having never rewritten one.
      it("rewrote an assistant record in place", () => {
        expect(rewriteTally.assistantRewrites).toBeGreaterThan(0);
      });
    }
    if (features.anchorEdits) {
      // Without this every edit could have landed in the region or widened.
      it("moved turns' anchors by reading from before the walk region", () => {
        expect(anchorTally.readsFromBeforeRegion).toBeGreaterThan(0);
        expect(anchorTally.reanchoredRows).toBeGreaterThan(0);
      });
    }
    if (features.eventRows) {
      // Without this the family could pass having drawn no notice at all.
      it("exercised the judge-notice pass, including its tie with the refusals", () => {
        expect(eventRowTally.notices).toBeGreaterThan(0);
        expect(eventRowTally.noticeDenialTies).toBeGreaterThan(0);
      });
    }
  });
}

interface EventRowTally {
  notices: number;
  noticeDenialTies: number;
}

const eventRowTally: EventRowTally = { notices: 0, noticeDenialTies: 0 };

function tallyEventRows(store: RowFoldStore, tally: EventRowTally): void {
  const rows = store.rowsSorted();
  const denialTimestamps = new Set(
    rows
      .filter((row) => row.source.kind === "auto-judge-unattended-denial")
      .map((row) => row.createdAt),
  );
  for (const row of rows) {
    if (row.source.kind !== "auto-judge-notice") continue;
    tally.notices += 1;
    if (denialTimestamps.has(row.createdAt)) tally.noticeDenialTies += 1;
  }
}

runFuzzedFamily("a-live-chat", LIVE_CHAT_FEATURES, 8, 50);
runFuzzedFamily("b-history-edits", HISTORY_EDIT_FEATURES, 8, 50);
runFuzzedFamily("c-events", EVENTS_FEATURES, 8, 50);
runFuzzedFamily("d-legacy-scattered", LEGACY_FEATURES, 6, 40);
runFuzzedFamily("e-events-no-flips", NO_FLIP_FEATURES, 6, 40);
runFuzzedFamily("f-batches", BATCH_FEATURES, 6, 40);
runFuzzedFamily("g-event-rows", EVENT_ROWS_FEATURES, 8, 50);
runFuzzedFamily("h-anchor-edits", ANCHOR_EDIT_FEATURES, 8, 50);

// ---------------------------------------------------------------------------
// P1/P2: the checkpoint-heavy fuzz. `checkpointHeavyOp` supplies the ops;
// these two checks run on top of every op alongside the usual row/skeleton
// parity `applyStep` already asserts inside `randomOp`.
// ---------------------------------------------------------------------------

/**
 * P1's independent check: straight off `store.rowsSorted()`, every
 * re-described turn row's `context.hasLaterOverlappingChanges` must equal
 * what the pure whole-history rule computes from the SAME event log. This is
 * deliberately NOT the same comparison `assertRowParity` already makes
 * (store vs. legacy oracle, which could share a bug) - it triangulates
 * against `turnKeysWithLaterOverlappingChanges` itself.
 */
function assertOverlapMatchesWholeHistoryRule(
  store: RowFoldStore,
  label: string,
): void {
  const expected = turnKeysWithLaterOverlappingChanges(
    store.projectionInput().events,
  );
  for (const row of store.rowsSorted()) {
    const turnKey =
      row.source.kind === "assistant-slice"
        ? row.source.turnKey
        : row.source.kind === "steer"
          ? row.source.turnKey
          : null;
    if (turnKey === null) continue;
    expect(
      Boolean(row.context.hasLaterOverlappingChanges),
      `${label}: row ${row.rowId} (turn ${turnKey}) hasLaterOverlappingChanges`,
    ).toBe(expected.has(turnKey));
  }
}

/**
 * P2's mechanism checks over one op's loads: the fold never falls back to
 * loading every `checkpoint.captured` event, and neither checkpoint load
 * answers with more rows than the keys it was asked about.
 */
function assertCheckpointLoadMechanism(
  result: ApplyResult,
  label: string,
): void {
  for (const load of result.loads) {
    if (load.kind === "events-by-type") {
      expect(
        load.types?.includes("checkpoint.captured") ?? false,
        `${label}: an events-by-type load named checkpoint.captured`,
      ).toBe(false);
    }
    if (
      load.kind === "checkpoint-turns" ||
      load.kind === "checkpoint-last-changes"
    ) {
      expect(
        load.resultCount,
        `${label}: ${load.kind} answered with more rows than requested`,
      ).toBeLessThanOrEqual(load.requestedCount ?? Infinity);
    }
  }
}

describe("P1/P2: checkpoint-heavy fuzz", () => {
  const SEEDS = RUN_EVERY_SEED ? 8 : 5;
  /**
   * Every op checks the whole history against the oracle, so a seed's cost
   * grows with the square of this: 100 ops took 100 ms locally, 250 took 380
   * and 500 took 1,445. At 180, with {@link CHECKPOINT_HEAVY_OP_SHARE}, a seed
   * takes about 0.2 s locally and still draws every op kind the family enables,
   * and five seeds carry a mix of checkpoint ops and supersedes the coverage
   * test below holds to. Measure on CI before raising it.
   */
  const OPS = 180;
  const totals = newCheckpointFuzzStats();

  for (let seed = 1; seed <= SEEDS; seed += 1) {
    it(`seed ${seed}`, () => {
      const store = new RowFoldStore(`chat-checkpoint-heavy-${seed}`);
      const model = newModel();
      const r = rng(seed * 7919 + "checkpoint-heavy".length);
      for (let op = 0; op < OPS; op += 1) {
        const label = `checkpoint-heavy seed ${seed} op ${op}`;
        const result = randomOp(
          store,
          model,
          r,
          CHECKPOINT_HEAVY_FEATURES,
          label,
        );
        assertOverlapMatchesWholeHistoryRule(store, label);
        assertCheckpointLoadMechanism(result, label);
      }
      expect(
        store.declines,
        `checkpoint-heavy seed ${seed}: unexpected declines`,
      ).toEqual([]);
      // Every seed drew every op kind the family's features enable, not only
      // the checkpoint mix the coverage test below totals across seeds.
      for (const kind of opKindsEnabledBy(CHECKPOINT_HEAVY_FEATURES)) {
        expect(
          model.opKinds.get(kind) ?? 0,
          `checkpoint-heavy seed ${seed}: ${kind} ops drawn`,
        ).toBeGreaterThan(0);
      }
      totals.ops += model.checkpointStats.ops;
      totals.supersedes += model.checkpointStats.supersedes;
      totals.subset += model.checkpointStats.subset;
      totals.superset += model.checkpointStats.superset;
      totals.disjoint += model.checkpointStats.disjoint;
      totals.empty += model.checkpointStats.empty;
    });
  }

  it("covered a real mix of checkpoint ops, supersedes and path-set relations", () => {
    // Runs after the seeds above (vitest runs one describe's `it`s in
    // declaration order), so `totals` is fully accumulated here.
    expect(totals.ops, "checkpoint ops").toBeGreaterThan(50);
    expect(totals.supersedes, "superseding manifests").toBeGreaterThan(3);
    expect(totals.subset, "subset relations").toBeGreaterThan(0);
    expect(totals.superset, "superset relations").toBeGreaterThan(0);
    expect(totals.disjoint, "disjoint relations").toBeGreaterThan(0);
    expect(totals.empty, "empty relations").toBeGreaterThan(0);
    console.info(
      `P1 checkpoint-heavy fuzz coverage: ops=${totals.ops} ` +
        `supersedes=${totals.supersedes} subset=${totals.subset} ` +
        `superset=${totals.superset} disjoint=${totals.disjoint} ` +
        `empty=${totals.empty}`,
    );
  });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// P3: overlappingCheckpointKeys — subset sufficiency (property test)
// ---------------------------------------------------------------------------

describe("P3: overlappingCheckpointKeys — subset sufficiency", () => {
  it("the answer for S, computed from S plus the last changer of each of S's paths (in true order), equals the whole-list answer restricted to S", () => {
    for (let seed = 1; seed <= 60; seed += 1) {
      const r = rng(seed * 104729 + 17);
      const n = 3 + Math.floor(r() * 12); // 3-14 checkpoints
      const checkpoints = Array.from({ length: n }, (_unused, index) => ({
        key: `cp${index}`,
        paths: Array.from({ length: 1 + Math.floor(r() * 3) }, () =>
          pick(r, CHECKPOINT_PATH_POOL),
        ),
      }));
      const whole = overlappingCheckpointKeys(checkpoints);

      const sSize = 1 + Math.floor(r() * n);
      const sIndices = new Set<number>();
      while (sIndices.size < sSize) sIndices.add(Math.floor(r() * n));
      const sKeys = new Set(
        [...sIndices].map((index) => checkpoints[index].key),
      );
      const sPaths = new Set<string>();
      for (const index of sIndices) {
        for (const path of checkpoints[index].paths) sPaths.add(path);
      }

      // The last changer of each of S's paths, over the WHOLE list, in true
      // (index) order - exactly what a store limited to S can afford to load.
      const lastChangerIndexByPath = new Map<string, number>();
      checkpoints.forEach((checkpoint, index) => {
        for (const path of checkpoint.paths) {
          if (sPaths.has(path)) lastChangerIndexByPath.set(path, index);
        }
      });
      const subsetIndices = new Set<number>([
        ...sIndices,
        ...lastChangerIndexByPath.values(),
      ]);
      const orderedSubsetIndices = [...subsetIndices].sort((a, b) => a - b);
      const subsetAnswer = overlappingCheckpointKeys(
        orderedSubsetIndices.map((index) => checkpoints[index]),
      );

      const wholeRestrictedToS = new Set(
        [...whole].filter((key) => sKeys.has(key)),
      );
      const subsetAnswerRestrictedToS = new Set(
        [...subsetAnswer].filter((key) => sKeys.has(key)),
      );
      expect(
        subsetAnswerRestrictedToS,
        `seed ${seed}: |S|=${String(sSize)} of ${String(n)}`,
      ).toEqual(wholeRestrictedToS);
    }
  });
});

// ---------------------------------------------------------------------------
// P4: the tightening — turn-keyed overlap distinguishes what a shared
// checkpoint id could not.
// ---------------------------------------------------------------------------

function turnCheckpointManifest(
  checkpointId: string,
  paths: readonly string[],
): TurnCheckpointManifest {
  return {
    schemaVersion: 1,
    checkpointId,
    capturingUserId: "u-1",
    capturingHostId: "h-1",
    allowedRoots: ["/w"],
    workingDirectory: "/w",
    capturedAt: 1000,
    entries: paths.map((filePath) => ({
      filePath,
      operation: "edit" as const,
      beforeHash: "h0",
      afterHash: "h1",
      undoable: true,
      reason: null,
      artifact: null,
    })),
  };
}

describe("P4: the tightening", () => {
  it("two turns whose retained checkpoints share one checkpoint id, where only one overlaps: turnKeysWithLaterOverlappingChanges flags only that turn, but overlappingCheckpointIds still merges them under the shared id", () => {
    // t1 and t2 each retain a checkpoint under the SAME checkpointId
    // ("shared"), touching disjoint paths. A later checkpoint on t3 touches
    // only t1's path.
    const events: ChatEvent[] = [
      checkpointEvent({
        ts: 1000,
        turnId: "t1",
        checkpointId: "shared",
        entries: [{ filePath: "/w/a.ts", beforeHash: "h0", afterHash: "h1" }],
      }),
      checkpointEvent({
        ts: 1001,
        turnId: "t2",
        checkpointId: "shared",
        entries: [{ filePath: "/w/b.ts", beforeHash: "h0", afterHash: "h1" }],
      }),
      checkpointEvent({
        ts: 1002,
        turnId: "t3",
        checkpointId: "c3",
        entries: [{ filePath: "/w/a.ts", beforeHash: "h1", afterHash: "h2" }],
      }),
    ];

    // The NEW behaviour: keyed by turn, only t1 (whose path a.ts is touched
    // by t3's later checkpoint) is flagged - t2's path b.ts is never touched
    // again.
    expect(turnKeysWithLaterOverlappingChanges(events)).toEqual(
      new Set(["t1"]),
    );

    // The OLD behaviour, unchanged: keyed by checkpoint id, t1's and t2's
    // manifests collapse under the one shared id, so the id is reported
    // overlapping even though only t1's own retained checkpoint actually is.
    const manifests: TurnCheckpointManifest[] = [
      turnCheckpointManifest("shared", ["/w/a.ts"]),
      turnCheckpointManifest("shared", ["/w/b.ts"]),
      turnCheckpointManifest("c3", ["/w/a.ts"]),
    ];
    expect(overlappingCheckpointIds(manifests)).toEqual(new Set(["shared"]));
    expect(checkpointChangePaths(manifests[0])).toEqual(["/w/a.ts"]);
  });
});

// ---------------------------------------------------------------------------
// P5: fold state version guard
// ---------------------------------------------------------------------------

describe("P5: fold state version guard", () => {
  it("a fold state written by another version declines rather than crashing or misreading it", () => {
    const staleState: TranscriptFoldState = {
      ...EMPTY_TRANSCRIPT_FOLD_STATE,
      version: EMPTY_TRANSCRIPT_FOLD_STATE.version + 1,
    };
    const steps = foldTranscriptRows(staleState, {
      chatId: "chat-stale-version",
      activeTurnId: null,
      upsertedMessages: [],
      removedMessages: [],
      appendedEvents: [],
    });
    const step = steps.next();
    if (step.done !== true) {
      throw new Error("expected the fold to decline before yielding any load");
    }
    const result = step.value;
    if (result.continued) {
      throw new Error("expected the fold to decline on a version mismatch");
    }
    expect(result.reason).toBe("fold state written by another version");
  });
});

// b. History edits: explicit scenarios the fuzzer cannot reliably hit
// ---------------------------------------------------------------------------

describe("b. history edits: explicit scenarios", () => {
  it("removes a tail range (checkpoint restore), then re-upserts one removed id at a NEW position", () => {
    const store = new RowFoldStore("chat-tail-remove");
    const u1 = userMessage("u1", 1000, null);
    const a1 = assistantMessage("a1", "t1", 1001, [textBlock(1001)], {
      turnProfile: false,
      startedAt: 1001,
    });
    const u2 = userMessage("u2", 1002, null);
    const a2 = assistantMessage("a2", "t2", 1003, [textBlock(1003)], {
      turnProfile: false,
      startedAt: 1003,
    });
    applyStep(
      store,
      {
        upserts: [u1, a1, u2, a2],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "seed",
    );
    applyStep(
      store,
      { upserts: [], removes: ["u2", "a2"], events: [], activeTurnId: null },
      { mayDecline: false },
      "remove tail",
    );
    const reinserted = userMessage("u2", 1002, null);
    applyStep(
      store,
      { upserts: [reinserted], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "reinsert removed id",
    );
  });

  it("removes middle records", () => {
    const store = new RowFoldStore("chat-middle-remove");
    const msgs = [
      userMessage("u1", 1000, null),
      assistantMessage("a1", "t1", 1001, [textBlock(1001)], {
        turnProfile: false,
        startedAt: 1001,
      }),
      userMessage("u2", 1002, null),
      assistantMessage("a2", "t2", 1003, [textBlock(1003)], {
        turnProfile: false,
        startedAt: 1003,
      }),
      userMessage("u3", 1004, null),
      assistantMessage("a3", "t3", 1005, [textBlock(1005)], {
        turnProfile: false,
        startedAt: 1005,
      }),
    ];
    applyStep(
      store,
      { upserts: msgs, removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );
    applyStep(
      store,
      { upserts: [], removes: ["u2", "a2"], events: [], activeTurnId: null },
      { mayDecline: false },
      "remove middle",
    );
  });

  it("rewrites an old user's sessionAnchor (fallback hop)", () => {
    const store = new RowFoldStore("chat-fallback-hop");
    const users = Array.from({ length: 5 }, (_, i) =>
      userMessage(`u${i}`, 1000 + i, anchor("original")),
    );
    applyStep(
      store,
      { upserts: users, removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );
    const rewritten = userMessage("u0", 1000, anchor("hopped"));
    applyStep(
      store,
      { upserts: [rewritten], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "fallback hop",
    );
  });

  it("rewrites old assistant blocks so facts change (add/remove steer targets, autonomous toggle, turnProfile added)", () => {
    const store = new RowFoldStore("chat-facts-rewrite");
    const u1 = userMessage("u1", 1000, null);
    const a1 = assistantMessage("a1", "t1", 1001, [textBlock(1001)], {
      turnProfile: false,
      startedAt: 1001,
    });
    applyStep(
      store,
      { upserts: [u1, a1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );

    const addSteer = assistantMessage(
      "a1",
      "t1",
      1001,
      [textBlock(1001), steerBlock(1001, "q1", "u1", "safe_point")],
      {
        turnProfile: false,
        startedAt: 1001,
      },
    );
    applyStep(
      store,
      { upserts: [addSteer], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "add steer target",
    );

    const removeSteer = assistantMessage("a1", "t1", 1001, [textBlock(1001)], {
      turnProfile: false,
      startedAt: 1001,
    });
    applyStep(
      store,
      { upserts: [removeSteer], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "remove steer target",
    );

    const autonomousToggle = assistantMessage(
      "a1",
      "t1",
      1001,
      [autonomousResumeBlock(1001), textBlock(1001)],
      {
        turnProfile: false,
        startedAt: 1001,
      },
    );
    applyStep(
      store,
      {
        upserts: [autonomousToggle],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "autonomous toggle",
    );

    const withProfile = assistantMessage(
      "a1",
      "t1",
      1001,
      [autonomousResumeBlock(1001), textBlock(1001)],
      {
        turnProfile: true,
        startedAt: 1001,
      },
    );
    applyStep(
      store,
      { upserts: [withProfile], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "turnProfile added",
    );
  });

  it("appends a late record to an old turn, and interleaves a turn's records across two user records", () => {
    const store = new RowFoldStore("chat-late-append-split-turn");
    const u1 = userMessage("u1", 1000, null);
    const a1 = assistantMessage("a1", "t1", 1001, [textBlock(1001)], {
      turnProfile: false,
      startedAt: 1001,
    });
    applyStep(
      store,
      { upserts: [u1, a1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );

    for (let i = 0; i < 30; i += 1) {
      applyStep(
        store,
        {
          upserts: [
            userMessage(`filler-u${i}`, 1002 + i, null),
            assistantMessage(
              `filler-a${i}`,
              `filler-t${i}`,
              1002 + i,
              [textBlock(1002 + i)],
              { turnProfile: false, startedAt: 1002 + i },
            ),
          ],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `filler ${i}`,
      );
    }

    const lateRecord = assistantMessage(
      "a1-late",
      "t1",
      2500,
      [textBlock(2500)],
      { turnProfile: false, startedAt: 1001 },
    );
    applyStep(
      store,
      { upserts: [lateRecord], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "late record on old turn",
    );

    const u2 = userMessage("u2", 1001.5, null);
    applyStep(
      store,
      { upserts: [u2], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "interleaved user",
    );
  });
});

// ---------------------------------------------------------------------------
// c. Events: pause correlation, turn.stopped variants, checkpoint overlap,
//    setup windows, and every row-materializing event kind.
// ---------------------------------------------------------------------------

describe("c. events: pause correlation", () => {
  it("closes a pause open in a LATER change, correlated by approvalId", () => {
    const store = new RowFoldStore("chat-pause-later-close");
    const u1 = userMessage("u1", 1000, null);
    applyStep(
      store,
      { upserts: [u1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );
    const turnId = "t1";
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [turnEvent("turn.started", 1001, turnId, null)],
        activeTurnId: turnId,
      },
      { mayDecline: false },
      "turn.started",
    );
    const open = pauseOpenEvent("approval.requested", 1002, turnId, {
      approvalId: "appr-1",
      blockId: null,
    });
    applyStep(
      store,
      { upserts: [], removes: [], events: [open], activeTurnId: turnId },
      { mayDecline: false },
      "pause open",
    );
    applyStep(
      store,
      emptyChange(turnId),
      { mayDecline: false },
      "unrelated change",
    );
    const close = pauseCloseEvent("approval.resolved", 1010, null, {
      approvalId: "appr-1",
      blockId: null,
    });
    applyStep(
      store,
      { upserts: [], removes: [], events: [close], activeTurnId: turnId },
      { mayDecline: false },
      "pause close later",
    );
  });

  it("closes a pause carrying a DIFFERENT turnId than the open - attributed to the OPEN's turn", () => {
    const store = new RowFoldStore("chat-pause-different-turn");
    const turnA = "t-a";
    const turnB = "t-b";
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [turnEvent("turn.started", 1000, turnA, null)],
        activeTurnId: turnA,
      },
      { mayDecline: false },
      "turn A started",
    );
    const open = pauseOpenEvent("interview.requested", 1001, turnA, {
      approvalId: null,
      blockId: "blk-1",
    });
    applyStep(
      store,
      { upserts: [], removes: [], events: [open], activeTurnId: turnA },
      { mayDecline: false },
      "interview open",
    );
    const close = pauseCloseEvent("interview.resolved", 1005, turnB, {
      approvalId: null,
      blockId: "blk-1",
    });
    applyStep(
      store,
      { upserts: [], removes: [], events: [close], activeTurnId: turnB },
      { mayDecline: false },
      "interview close, different turnId",
    );
  });

  it("an identical re-append of a decorating event keeps its turn for a later fold of that turn", () => {
    const store = new RowFoldStore("chat-identical-reappend");
    applyStep(
      store,
      {
        upserts: [userMessage("u1", 1000, null)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "seed",
    );
    applyStep(
      store,
      {
        upserts: [
          assistantMessage("a1", "t1", 1001, [textBlock(1001)], {
            turnProfile: false,
            startedAt: 1001,
          }),
        ],
        removes: [],
        events: [turnEvent("turn.started", 1001, "t1", null)],
        activeTurnId: "t1",
      },
      { mayDecline: false },
      "turn t1",
    );
    const open = pauseOpenEvent("approval.requested", 1002, "t1", {
      approvalId: "appr-1",
      blockId: null,
    });
    applyStep(
      store,
      { upserts: [], removes: [], events: [open], activeTurnId: "t1" },
      { mayDecline: false },
      "pause open",
    );
    // The same event again, byte for byte: the fold skips it, so its turn
    // association has to survive in the store.
    applyStep(
      store,
      { upserts: [], removes: [], events: [open], activeTurnId: "t1" },
      { mayDecline: false },
      "identical re-append",
    );
    applyStep(
      store,
      {
        upserts: [
          assistantMessage("a2", "t1", 1003, [textBlock(1003)], {
            turnProfile: false,
            startedAt: 1001,
          }),
        ],
        removes: [],
        events: [],
        activeTurnId: "t1",
      },
      { mayDecline: false },
      "a later change to the same turn",
    );
  });
});

describe("c. events: turn.stopped variants", () => {
  it("stops a turn with no assistant records (synthesized stopped row), with and without a trigger user", () => {
    const store = new RowFoldStore("chat-stopped-no-records");
    const u1 = userMessage("u1", 1000, null);
    applyStep(
      store,
      { upserts: [u1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [turnEvent("turn.stopped", 1001, "t-empty", "u1")],
        activeTurnId: null,
      },
      { mayDecline: false },
      "stopped with trigger",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [turnEvent("turn.stopped", 1002, "t-empty-2", null)],
        activeTurnId: null,
      },
      { mayDecline: false },
      "stopped without trigger",
    );
  });

  it("removes the trigger user of an already-stopped turn", () => {
    const store = new RowFoldStore("chat-stopped-trigger-removed");
    const u1 = userMessage("u1", 1000, null);
    applyStep(
      store,
      {
        upserts: [u1],
        removes: [],
        events: [turnEvent("turn.stopped", 1001, "t-empty", "u1")],
        activeTurnId: null,
      },
      { mayDecline: false },
      "seed with trigger",
    );
    applyStep(
      store,
      { upserts: [], removes: ["u1"], events: [], activeTurnId: null },
      { mayDecline: false },
      "remove trigger",
    );
  });
});

describe("c. events: checkpoint overlap", () => {
  it("marks earlier turns whose files a LATER checkpoint touches again, and clears it when the later one stops overlapping", () => {
    const store = new RowFoldStore("chat-checkpoint-overlap");
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [
          checkpointEvent({
            ts: 1000,
            turnId: "t1",
            checkpointId: "c1",
            entries: [
              { filePath: "/w/a.ts", beforeHash: "h0", afterHash: "h1" },
            ],
          }),
        ],
        activeTurnId: null,
      },
      { mayDecline: false },
      "checkpoint 1",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [
          checkpointEvent({
            ts: 1001,
            turnId: "t2",
            checkpointId: "c2",
            entries: [
              { filePath: "/w/a.ts", beforeHash: "h1", afterHash: "h2" },
            ],
          }),
        ],
        activeTurnId: null,
      },
      { mayDecline: false },
      "checkpoint 2 overlaps",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [
          checkpointEvent({
            ts: 1001,
            turnId: "t2",
            checkpointId: "c2-rewrite",
            entries: [
              { filePath: "/w/b.ts", beforeHash: "h0", afterHash: "h1" },
            ],
          }),
        ],
        activeTurnId: null,
      },
      { mayDecline: false },
      "checkpoint 2 rewritten to not overlap",
    );
  });
});

describe("c. events: setup windows", () => {
  it("partitions creating/running/succeeded/failed/cancelled, a worktree.missing re-bind, and a genesis pin", () => {
    const store = new RowFoldStore("chat-setup-windows");
    const u1 = userMessage("u1", 1000, null);
    applyStep(
      store,
      { upserts: [u1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.creating", 999, "/repo", "u1")],
        activeTurnId: null,
      },
      { mayDecline: false },
      "genesis window creating",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.running", 1000, "/repo", "u1")],
        activeTurnId: null,
      },
      { mayDecline: false },
      "genesis window running",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.succeeded", 1001, "/repo", "u1")],
        activeTurnId: null,
      },
      { mayDecline: false },
      "genesis window succeeded",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("worktree.missing", 1002, "/repo", null)],
        activeTurnId: null,
      },
      { mayDecline: false },
      "worktree missing",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.running", 1003, "/repo", null)],
        activeTurnId: null,
      },
      { mayDecline: false },
      "re-bind window running",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.failed", 1004, "/repo", null)],
        activeTurnId: null,
      },
      { mayDecline: false },
      "re-bind window failed",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.running", 1005, "/repo", null)],
        activeTurnId: null,
      },
      { mayDecline: false },
      "re-bind window retried",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.cancelled", 1006, "/repo", null)],
        activeTurnId: null,
      },
      { mayDecline: false },
      "re-bind window cancelled",
    );
  });

  it("a mid-chat setup window anchors above its triggering message and moves the card when the anchor row moves", () => {
    const store = new RowFoldStore("chat-setup-anchor-move");
    const u1 = userMessage("u1", 1000, anchor("original"));
    applyStep(
      store,
      { upserts: [u1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.creating", 1000.5, "/repo", "u1")],
        activeTurnId: null,
      },
      { mayDecline: false },
      "mid-chat setup card",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [setupEvent("setup.succeeded", 1001, "/repo", "u1")],
        activeTurnId: null,
      },
      { mayDecline: false },
      "mid-chat setup succeeded",
    );
    const rewritten = userMessage("u1", 1000, anchor("hopped"));
    applyStep(
      store,
      { upserts: [rewritten], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "anchor row rewritten",
    );
  });
});

describe("c. events: interrupt_restart steer lifecycle retractions", () => {
  it("retracts by messageId, by queueItemId, and by an items snapshot", () => {
    const store = new RowFoldStore("chat-steer-retractions");
    const u1 = userMessage("u1", 1000, null);
    const u2 = userMessage("u2", 1001, null);
    const u3 = userMessage("u3", 1002, null);
    applyStep(
      store,
      { upserts: [u1, u2, u3], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );

    const turnId = "t1";
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [steerRequestedEvent(1003, turnId, "q1", "u1")],
        activeTurnId: turnId,
      },
      { mayDecline: false },
      "steer requested u1",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [steerRequestedEvent(1004, turnId, "q2", "u2")],
        activeTurnId: turnId,
      },
      { mayDecline: false },
      "steer requested u2",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [steerRequestedEvent(1005, turnId, "q3", "u3")],
        activeTurnId: turnId,
      },
      { mayDecline: false },
      "steer requested u3",
    );

    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [steerRetractByMessage("queue.fallback", 1006, "u1")],
        activeTurnId: turnId,
      },
      { mayDecline: false },
      "retract by messageId",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [steerRetractByQueueItem("queue.resumed", 1007, "q2")],
        activeTurnId: turnId,
      },
      { mayDecline: false },
      "retract by queueItemId",
    );
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [steerRetractBySnapshot("queue.cancelled", 1008, "q3", "u3")],
        activeTurnId: turnId,
      },
      { mayDecline: false },
      "retract by items snapshot",
    );
  });

  it("marks the steered row for a steer queued by an agent on a harness this build does not know", () => {
    const store = new RowFoldStore("chat-steer-unknown-agent-harness");
    const u1 = userMessage("u1", 1000, null);
    applyStep(
      store,
      { upserts: [u1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );

    const turnId = "t1";
    const knownItem = promptQueueItem({
      queueItemId: "q1",
      messageId: "u1",
      ts: 1001,
      status: "steer_requested",
      steerRequest: {
        mode: "interrupt_restart",
        targetTurnId: turnId,
        requestedAt: 1001,
      },
    });
    const unknownHarnessItem = {
      ...knownItem,
      sender: {
        type: "agent",
        harnessId: "harness-this-build-predates",
        agentId: "agent-1",
        displayName: null,
        reply: { expectsReply: false },
        inReplyTo: null,
      },
    };
    const steerEvent = ev({
      ...EVENT_DEFAULTS,
      type: "queue.steerRequested",
      ts: 1001,
      turnId,
      messageId: "u1",
      queueItemId: "q1",
      metadata: { items: [unknownHarnessItem] },
    });

    expect(
      chatQueuedItemSchema.safeParse(unknownHarnessItem).success,
      "the closed item schema rejects the unknown harness",
    ).toBe(false);
    expect(
      openChatQueuedItemSchema.safeParse(unknownHarnessItem).success,
      "the open item schema accepts it",
    ).toBe(true);

    const knownHarnessEvent = steerRequestedEvent(1001, turnId, "q1", "u1");
    expect(
      [...steeredMessageIdsFromEvents([knownHarnessEvent])],
      "known-harness sibling case",
    ).toEqual(["u1"]);
    expect(
      [...steeredMessageIdsFromEvents([steerEvent])],
      "steered ids for the unknown-harness steer",
    ).toEqual(["u1"]);

    // `store.apply`, not `applyStep`: the frozen legacy oracle parses queue
    // items with the closed schema, so it cannot agree on this one input.
    const applied = store.apply({
      upserts: [],
      removes: [],
      events: [steerEvent],
      activeTurnId: turnId,
    });
    expect(applied.continued).toBe(true);
    const userRow = store.rowsSorted().find((row) => row.rowId === "u1");
    expect(userRow?.context.completedSteer).toBe(true);
  });

  it("appends the steer user before AND after the block naming it", () => {
    const store = new RowFoldStore("chat-steer-user-before-and-after");
    const u1 = userMessage("u1", 1000, null);
    const a1 = assistantMessage(
      "a1",
      "t1",
      1001,
      [textBlock(1001), steerBlock(1001, "q1", "u1", "safe_point")],
      {
        turnProfile: false,
        startedAt: 1001,
      },
    );
    applyStep(
      store,
      { upserts: [u1, a1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "steer target exists before the block",
    );

    // A steer naming a user id BEFORE that record exists (orphaned until inserted).
    const a2 = assistantMessage(
      "a2",
      "t2",
      1002,
      [textBlock(1002), steerBlock(1002, "q2", "future-u", "safe_point")],
      {
        turnProfile: false,
        startedAt: 1002,
      },
    );
    applyStep(
      store,
      { upserts: [a2], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "steer block names a not-yet-existing user",
    );
    const futureUser = userMessage("future-u", 999, null);
    applyStep(
      store,
      { upserts: [futureUser], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "the named user appears afterward",
    );
  });
});

type ContinuedFold = Extract<
  TranscriptFoldResult,
  { readonly continued: true }
>;

interface CapturedFold {
  /** The state object the fold was handed, not a JSON copy of it. */
  readonly prior: TranscriptFoldState;
  readonly result: ContinuedFold;
}

function applyCapturedFold(
  store: RowFoldStore,
  change: RowFoldChangeInput,
): CapturedFold {
  const captured: { fold: CapturedFold | null } = { fold: null };
  const applied = store.applyWith(
    {
      name: "captured",
      fold: function* (prior, foldChange) {
        const result = yield* foldTranscriptRows(prior, foldChange);
        if (result.continued) captured.fold = { prior, result };
        return result;
      },
      foldInMemory: CURRENT_ROW_FOLD_BUILD.foldInMemory,
    },
    change,
  );
  expect(applied.continued, applied.reason ?? "continued").toBe(true);
  const fold = captured.fold;
  if (fold === null) {
    throw new Error("expected an incremental fold run, not a full rebuild");
  }
  return fold;
}

/** An assistant turn holding one text block and a steer of each named message. */
function steeringTurn(
  turnId: string,
  ts: number,
  steeredMessageIds: readonly string[],
): Message {
  return assistantMessage(
    `a-${turnId}`,
    turnId,
    ts,
    [
      textBlock(ts),
      ...steeredMessageIds.map((messageId) =>
        steerBlock(ts, `q-${turnId}-${messageId}`, messageId, "safe_point"),
      ),
    ],
    { turnProfile: false, startedAt: ts },
  );
}

describe("c. events: foldTranscriptRows copies a prior list map only to edit it", () => {
  it("hands back the prior's own maps after changes that edit none of them", () => {
    const store = new RowFoldStore("chat-copy-untouched-maps");
    const ids = Array.from({ length: 1000 }, (_, index) => `u${index}`);
    store.apply({
      upserts: [
        ...ids.map((id, index) => userMessage(id, 1000 + index, null)),
        steeringTurn("bulk", 3000, ids),
        steeringTurn("run", 3001, []),
      ],
      removes: [],
      events: [
        ...ids.map((id, index) =>
          turnEvent("turn.stopped", 3100 + index, `stopped-${id}`, id),
        ),
        steerRequestedEvent(5000, "bulk", "queued-1", "u1"),
        steerRequestedEvent(5001, "bulk", "queued-2", "u2"),
      ],
      activeTurnId: "run",
    });

    const changes: readonly RowFoldChangeInput[] = [
      {
        upserts: [steeringTurn("run", 3001, [])],
        removes: [],
        events: [],
        activeTurnId: "run",
      },
      {
        upserts: [],
        removes: [],
        events: [
          pauseOpenEvent("approval.requested", 6000, "run", {
            approvalId: "approval-1",
            blockId: null,
          }),
        ],
        activeTurnId: "run",
      },
      emptyChange("run"),
    ];
    for (const change of changes) {
      const { prior, result } = applyCapturedFold(store, change);
      expect(Object.keys(prior.steerTargets)).toHaveLength(1000);
      expect(Object.keys(prior.stopTriggers)).toHaveLength(1000);
      expect(prior.completedSteer.messageIds).toEqual(["u1", "u2"]);
      expect(result.state.steerTargets).toBe(prior.steerTargets);
      expect(result.state.stopTriggers).toBe(prior.stopTriggers);
      expect(result.state.completedSteer).toBe(prior.completedSteer);
    }
  });

  it("copies only the map a change edits", () => {
    const store = new RowFoldStore("chat-copy-one-map");
    store.apply({
      upserts: [
        userMessage("u1", 1000, null),
        userMessage("u2", 1001, null),
        userMessage("u3", 1002, null),
        steeringTurn("t1", 1003, ["u1", "u2"]),
      ],
      removes: [],
      events: [
        turnEvent("turn.stopped", 1004, "t8", "u3"),
        steerRequestedEvent(1005, "t1", "queued-1", "u3"),
      ],
      activeTurnId: null,
    });

    const steered = applyCapturedFold(store, {
      upserts: [steeringTurn("t2", 1006, ["u1"])],
      removes: [],
      events: [],
      activeTurnId: null,
    });
    expect(steered.result.state.steerTargets).not.toBe(
      steered.prior.steerTargets,
    );
    expect(Object.keys(steered.result.state.steerTargets)).toHaveLength(2);
    expect(steered.result.state.steerTargets.u1).toEqual(["t1", "t2"]);
    expect(steered.result.state.stopTriggers).toBe(steered.prior.stopTriggers);
    expect(steered.result.state.completedSteer).toBe(
      steered.prior.completedSteer,
    );

    const stopped = applyCapturedFold(store, {
      upserts: [],
      removes: [],
      events: [turnEvent("turn.stopped", 1007, "t9", "u3")],
      activeTurnId: null,
    });
    expect(stopped.result.state.stopTriggers).not.toBe(
      stopped.prior.stopTriggers,
    );
    expect(stopped.result.state.stopTriggers).toEqual({ u3: ["t8", "t9"] });
    expect(stopped.result.state.steerTargets).toBe(stopped.prior.steerTargets);
    expect(stopped.result.state.completedSteer).toBe(
      stopped.prior.completedSteer,
    );
  });

  it("keeps the other turn's steer of a message when one turn's steer is removed", () => {
    const store = new RowFoldStore("chat-copy-steer-remove");
    store.apply({
      upserts: [
        userMessage("u1", 1000, null),
        steeringTurn("t1", 1001, ["u1"]),
        steeringTurn("t2", 1002, ["u1"]),
      ],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    const { result } = applyCapturedFold(store, {
      upserts: [steeringTurn("t2", 1002, [])],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    expect(result.state.steerTargets).toEqual({ u1: ["t1"] });
    assertRowParity(store, "steer removed");
  });

  it("moves a steer target emptied and refilled in one change behind the others", () => {
    const store = new RowFoldStore("chat-copy-steer-empty-refill");
    store.apply({
      upserts: [
        userMessage("u1", 1000, null),
        userMessage("u2", 1001, null),
        steeringTurn("t1", 1002, ["u1"]),
        steeringTurn("t2", 1003, ["u2"]),
      ],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    const { result } = applyCapturedFold(store, {
      upserts: [steeringTurn("t1", 1002, []), steeringTurn("t3", 1004, ["u1"])],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    expect(result.state.steerTargets).toEqual({ u2: ["t2"], u1: ["t3"] });
    expect(Object.keys(result.state.steerTargets)).toEqual(["u2", "u1"]);
    assertRowParity(store, "steer refilled");
  });

  it("keeps the steered user's record on a turn described again only for its walked state", () => {
    const store = new RowFoldStore("chat-copy-late-turn");
    store.apply({
      upserts: [
        userMessage("u1", 1000, anchor("a")),
        userMessage("u2", 1001, null),
        steeringTurn("t1", 1002, ["u2"]),
      ],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    // Only the session anchor the walk carries into t1 moves.
    const { result } = applyCapturedFold(store, {
      upserts: [userMessage("u1", 1000, anchor("b"))],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    const turnUnit = result.units.find(
      (unit) => unit.unitKey === turnRowUnitKey("t1"),
    );
    expect(turnUnit?.messages.map((message) => message.messageId)).toEqual([
      "a-t1",
      "u2",
    ]);
    assertRowParity(store, "late turn");
  });

  it("leaves EMPTY_TRANSCRIPT_FOLD_STATE as it was after a fold that adds to every list", () => {
    const store = new RowFoldStore("chat-copy-empty-state");
    store.apply({
      upserts: [
        userMessage("u1", 1000, null),
        userMessage("u2", 1001, null),
        steeringTurn("t1", 1002, ["u1"]),
      ],
      removes: [],
      events: [
        turnEvent("turn.stopped", 1003, "t8", "u2"),
        steerRequestedEvent(1004, "t1", "queued-1", "u2"),
      ],
      activeTurnId: null,
    });

    expect(EMPTY_TRANSCRIPT_FOLD_STATE).toEqual({
      version: TRANSCRIPT_FOLD_STATE_VERSION,
      factsVersion: TRANSCRIPT_MESSAGE_FOLD_FACTS_VERSION,
      activeTurnId: null,
      messagesThrough: null,
      eventsThrough: null,
      region: {
        from: null,
        anchorBefore: null,
        lastUserTimestampBefore: null,
        spanKeysBefore: [],
        spanKeysMarkedElsewhere: [],
      },
      openTurnKeys: [],
      steerTargets: {},
      completedSteer: { messageIds: [], requestMessageIdByQueueItemId: {} },
      stopTriggers: {},
      setup: { windowCount: 0, openWindow: false, cardAnchors: [] },
    });
  });

  it("moves every turn's steer targets when one change describes many turns", () => {
    const store = new RowFoldStore("chat-copy-many-turns");
    const oldTargets: readonly (readonly string[])[] = [
      ["a1", "a2"],
      ["b1"],
      ["c1", "c2", "c3"],
      ["shared", "d1"],
      ["shared", "e1", "e2"],
    ];
    const userIds = [
      ...new Set(oldTargets.flat()),
      ...oldTargets.map((_, index) => `n${index}`),
    ];
    store.apply({
      upserts: [
        ...userIds.map((id, index) => userMessage(id, 1000 + index, null)),
        ...oldTargets.map((targets, index) =>
          steeringTurn(`t${index}`, 2000 + index, targets),
        ),
      ],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    const { result } = applyCapturedFold(store, {
      upserts: oldTargets.map((_, index) =>
        steeringTurn(`t${index}`, 2000 + index, [`n${index}`]),
      ),
      removes: [],
      events: [],
      activeTurnId: null,
    });

    expect(result.state.steerTargets).toEqual({
      n0: ["t0"],
      n1: ["t1"],
      n2: ["t2"],
      n3: ["t3"],
      n4: ["t4"],
    });
    assertRowParity(store, "many turns");
  });
});

describe("c. events: row-materializing event kinds", () => {
  it("chat.forked, chat.imported, an unattended approval.denied, and a notification-anchor send.failed", () => {
    const store = new RowFoldStore("chat-row-materializing-events");
    const forked = ev({
      ...EVENT_DEFAULTS,
      type: "chat.forked",
      ts: 1000,
      metadata: {
        sourceChatId: "src-1",
        sourceHostId: "host-1",
        sourceChatTitle: "Old chat",
      },
    });
    const imported = ev({
      ...EVENT_DEFAULTS,
      type: "chat.imported",
      ts: 999,
      metadata: {
        sourceProvider: "claude",
        nativeSessionId: "native-1",
        importedAt: 999,
        sourceCwd: "/repo",
      },
    });
    const denied = ev({
      ...EVENT_DEFAULTS,
      type: "approval.denied",
      ts: 1001,
      metadata: {
        autoJudge: {
          attendanceReason: "agent-created",
          rule: "r1",
          reason: "no human attending",
        },
      },
    });
    const failed = ev({
      ...EVENT_DEFAULTS,
      type: "send.failed",
      ts: 1002,
      message: "network error",
      metadata: { notificationAnchor: true, code: "ECONNRESET" },
    });
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [forked, imported, denied, failed],
        activeTurnId: null,
      },
      { mayDecline: false },
      "row-materializing events",
    );
  });

  it("an auto-judge notice and an unattended refusal on one timestamp: the refusal's pass wins the tie over log order", () => {
    const store = new RowFoldStore("chat-judge-notice-tie");
    applyStep(
      store,
      {
        upserts: [
          userMessage("u-before", 10, null),
          assistantMessage("a-1", "t-1", 20, [textBlock(20)], {
            turnProfile: false,
            startedAt: 20,
          }),
        ],
        removes: [],
        events: [turnEvent("turn.started", 20, "t-1", null)],
        activeTurnId: "t-1",
      },
      { mayDecline: false },
      "a running turn",
    );
    // The notice is first in the log and carries the running turn; the
    // refusal carries none. Both sort on their own timestamp, 50.
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [
          autoJudgeNoticeEvent(50, "fallback", "t-1"),
          unattendedDenialEvent(50),
          markerlessBlockedEvent(50, "t-1"),
        ],
        activeTurnId: "t-1",
      },
      { mayDecline: false },
      "notice, refusal and a markerless block on one timestamp",
    );
    applyStep(
      store,
      {
        upserts: [userMessage("u-after", 90, null)],
        removes: [],
        events: [autoJudgeNoticeEvent(90, "unavailable", null)],
        activeTurnId: null,
      },
      { mayDecline: false },
      "a later user row and a turnless notice on its timestamp",
    );
    expect(store.rowsSorted().map((row) => row.source.kind)).toEqual([
      "user",
      "assistant-slice",
      "auto-judge-unattended-denial",
      "auto-judge-notice",
      "user",
      "auto-judge-notice",
    ]);
  });
});

// ---------------------------------------------------------------------------
// Explicit decline tests
// ---------------------------------------------------------------------------

function runFold(
  prior: TranscriptFoldState,
  change: TranscriptFoldChange,
  answer: (load: TranscriptFoldLoad) => TranscriptFoldLoadResult,
) {
  const steps = foldTranscriptRows(prior, change);
  let step = steps.next();
  while (step.done !== true) step = steps.next(answer(step.value));
  return step.value;
}

const NO_LOADS = (load: TranscriptFoldLoad): TranscriptFoldLoadResult => {
  switch (load.kind) {
    case "facts-from":
    case "facts-of-turns":
      return { kind: "facts", facts: [] };
    case "messages-of-turns":
    case "messages-by-id":
      return { kind: "messages", messages: [] };
    case "events-of-turns":
      return { kind: "turn-events", events: [] };
    case "events-by-type":
      return { kind: "events", events: [] };
    case "pause-open":
      return { kind: "pause-open", turnId: null };
    case "checkpoint-turns":
      return { kind: "checkpoint-turns", turns: [] };
    case "checkpoint-last-changes":
      return { kind: "checkpoint-last-changes", changes: [] };
    case "unit-rows":
    case "rows-by-id":
      return { kind: "rows", rows: [] };
  }
};

describe("explicit decline tests", () => {
  it("declines when the prior state's version does not match", () => {
    const badState: TranscriptFoldState = {
      ...EMPTY_TRANSCRIPT_FOLD_STATE,
      version: TRANSCRIPT_FOLD_STATE_VERSION + 1,
    };
    const result = runFold(
      badState,
      {
        chatId: "c",
        activeTurnId: null,
        upsertedMessages: [],
        removedMessages: [],
        appendedEvents: [],
      },
      NO_LOADS,
    );
    expect(result.continued).toBe(false);
  });

  it("declines when a message's stored fold facts version does not match", () => {
    const message = userMessage("u1", 1000, null);
    const priorState: TranscriptFoldState = {
      ...EMPTY_TRANSCRIPT_FOLD_STATE,
      messagesThrough: 0,
    };
    const result = runFold(
      priorState,
      {
        chatId: "c",
        activeTurnId: null,
        upsertedMessages: [
          {
            position: 0,
            message,
            previous: {
              position: 0,
              facts: {
                v: TRANSCRIPT_MESSAGE_FOLD_FACTS_VERSION + 1,
                role: "user",
                timestamp: 1000,
                sessionAnchor: null,
              },
            },
          },
        ],
        removedMessages: [],
        appendedEvents: [],
      },
      NO_LOADS,
    );
    expect(result.continued).toBe(false);
  });

  it("declines when a row-relevant event is rewritten in place with a different body", () => {
    const original = ev({
      ...EVENT_DEFAULTS,
      id: "ev-fixed",
      type: "turn.started",
      ts: 1000,
      turnId: "t-a",
    });
    const rewritten = ev({
      ...EVENT_DEFAULTS,
      id: "ev-fixed",
      type: "turn.started",
      ts: 1000,
      turnId: "t-b",
    });
    const priorState: TranscriptFoldState = {
      ...EMPTY_TRANSCRIPT_FOLD_STATE,
      eventsThrough: 0,
    };
    const result = runFold(
      priorState,
      {
        chatId: "c",
        activeTurnId: null,
        upsertedMessages: [],
        removedMessages: [],
        appendedEvents: [{ position: 0, event: rewritten, previous: original }],
      },
      NO_LOADS,
    );
    expect(result.continued).toBe(false);
  });

  it("continues on an IDENTICAL rewrite of a row-relevant event", () => {
    const original = ev({
      ...EVENT_DEFAULTS,
      id: "ev-fixed",
      type: "turn.started",
      ts: 1000,
      turnId: "t-a",
    });
    const identical = ev({
      ...EVENT_DEFAULTS,
      id: "ev-fixed",
      type: "turn.started",
      ts: 1000,
      turnId: "t-a",
    });
    const priorState: TranscriptFoldState = {
      ...EMPTY_TRANSCRIPT_FOLD_STATE,
      eventsThrough: 0,
    };
    const result = runFold(
      priorState,
      {
        chatId: "c",
        activeTurnId: null,
        upsertedMessages: [],
        removedMessages: [],
        appendedEvents: [{ position: 0, event: identical, previous: original }],
      },
      NO_LOADS,
    );
    expect(result.continued).toBe(true);
  });

  it("declines when a markerless permission.blocked is rewritten in place into a judge notice", () => {
    const original = markerlessBlockedEvent(1000, null);
    const rewritten = ev({
      ...EVENT_DEFAULTS,
      id: original.eventId,
      type: "permission.blocked",
      ts: 1000,
      message: "Judge notice (fallback).",
      metadata: { autoJudge: "fallback" },
    });
    const priorState: TranscriptFoldState = {
      ...EMPTY_TRANSCRIPT_FOLD_STATE,
      eventsThrough: 0,
    };
    const result = runFold(
      priorState,
      {
        chatId: "c",
        activeTurnId: null,
        upsertedMessages: [],
        removedMessages: [],
        appendedEvents: [{ position: 0, event: rewritten, previous: original }],
      },
      NO_LOADS,
    );
    expect(result.continued).toBe(false);
  });

  it("continues on a rewrite of a NON-row-relevant event type", () => {
    const original = ev({
      ...EVENT_DEFAULTS,
      id: "ev-fixed",
      type: "queue.added",
      ts: 1000,
    });
    const rewritten = ev({
      ...EVENT_DEFAULTS,
      id: "ev-fixed",
      type: "queue.added",
      ts: 1000,
      message: "different",
    });
    const priorState: TranscriptFoldState = {
      ...EMPTY_TRANSCRIPT_FOLD_STATE,
      eventsThrough: 0,
    };
    const result = runFold(
      priorState,
      {
        chatId: "c",
        activeTurnId: null,
        upsertedMessages: [],
        removedMessages: [],
        appendedEvents: [{ position: 0, event: rewritten, previous: original }],
      },
      NO_LOADS,
    );
    expect(result.continued).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Mechanism tests, on a ~1000-record chat built through the store.
// ---------------------------------------------------------------------------

describe("mechanism tests on a large chat", () => {
  /**
   * Seeds through raw `store.apply` calls, without the O(record-count) oracle
   * comparison `applyStep` runs after every op - a ~1000-record chat built
   * through 500 checked increments would be O(n^2) and time out. Each
   * mechanism test still runs the full parity check once, on the resulting
   * store, via {@link assertRowParity}.
   */
  function buildLargeChat(): {
    readonly store: RowFoldStore;
    readonly earlyTurnKey: string;
    readonly earlyUserId: string;
  } {
    const store = new RowFoldStore("chat-large");
    let earlyTurnKey = "";
    let earlyUserId = "";
    for (let i = 0; i < 500; i += 1) {
      const uid = `u${i}`;
      const ts = 1000 + i * 2;
      const userResult = store.apply({
        upserts: [userMessage(uid, ts, null)],
        removes: [],
        events: [],
        activeTurnId: null,
      });
      expect(userResult.continued, `seed user ${i}`).toBe(true);
      const turnId = `t${i}`;
      if (i === 5) {
        earlyTurnKey = turnId;
        earlyUserId = uid;
      }
      const assistantResult = store.apply({
        upserts: [
          assistantMessage(`a${i}`, turnId, ts + 1, [textBlock(ts + 1)], {
            turnProfile: false,
            startedAt: ts + 1,
          }),
        ],
        removes: [],
        events: [],
        activeTurnId: null,
      });
      expect(assistantResult.continued, `seed assistant ${i}`).toBe(true);
    }
    return { store, earlyTurnKey, earlyUserId };
  }

  it("appending a tail record issues facts-from with a NON-null position and answers < 50 facts", () => {
    const { store } = buildLargeChat();
    const result = store.apply({
      upserts: [userMessage("tail-user", 999_999, null)],
      removes: [],
      events: [],
      activeTurnId: null,
    });
    expect(result.continued).toBe(true);
    const factsFrom = result.loads.filter((load) => load.kind === "facts-from");
    expect(factsFrom.length, "expected exactly one facts-from load").toBe(1);
    expect(factsFrom[0].position).not.toBeNull();
    expect(factsFrom[0].resultCount).toBeLessThan(50);
    assertRowParity(store, "tail append mechanism");
  });

  it("a streaming upsert with unchanged facts issues NO facts-from load", () => {
    const { store } = buildLargeChat();
    const ts = 1000 + 249 * 2 + 1;
    const streamed = assistantMessage(
      "a249",
      "t249",
      ts,
      [textBlock(ts), textBlock(ts)],
      { turnProfile: false, startedAt: ts },
    );
    const result = store.apply({
      upserts: [streamed],
      removes: [],
      events: [],
      activeTurnId: null,
    });
    expect(result.continued).toBe(true);
    expect(result.loads.filter((load) => load.kind === "facts-from")).toEqual(
      [],
    );
    assertRowParity(store, "streaming upsert mechanism");
  });

  it("a rewrite of an early user record that moves its timestamp reads the whole chat and still continues", () => {
    const { store, earlyUserId } = buildLargeChat();
    const rewritten = userMessage(earlyUserId, 1000, anchor("hopped"));
    const result = store.apply({
      upserts: [rewritten],
      removes: [],
      events: [],
      activeTurnId: null,
    });
    expect(result.continued).toBe(true);
    const factsFrom = result.loads.filter((load) => load.kind === "facts-from");
    expect(factsFrom.some((load) => load.position === null)).toBe(true);
    assertRowParity(store, "widen mechanism");
  });

  const STRETCH_TURNS = 12;
  const stretchTurnKeys = Array.from(
    { length: STRETCH_TURNS },
    (_, i) => `stretch-t${i}`,
  );

  /**
   * A last user record with an anchor, followed by enough finished turns that
   * the record lies before the walk region.
   */
  function appendAnchoredStretch(store: RowFoldStore): void {
    store.apply({
      upserts: [
        userMessage("anchored-user", 5000, endedAnchor("a", "tail-1")),
      ],
      removes: [],
      events: [],
      activeTurnId: null,
    });
    stretchTurnKeys.forEach((turnKey, i) => {
      const ts = 5001 + i;
      store.apply({
        upserts: [attemptMessage(`a-${turnKey}`, turnKey, ts, true)],
        removes: [],
        events: [turnEvent("turn.completed", ts, turnKey, null)],
        activeTurnId: null,
      });
    });
  }

  it("another turn end on a user record before the region reads facts from that record on, and the next turn carries it", () => {
    const { store } = buildLargeChat();
    appendAnchoredStretch(store);

    const result = store.apply({
      upserts: [
        userMessage("anchored-user", 5000, endedAnchor("a", "tail-2")),
      ],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    expect(result.continued).toBe(true);
    const recordsFromUser = 1 + STRETCH_TURNS;
    for (const load of result.loads) {
      if (load.kind === "facts-from") expect(load.position).not.toBeNull();
      if (load.kind === "facts-from" || load.kind === "facts-of-turns") {
        expect(load.resultCount).toBeLessThanOrEqual(recordsFromUser);
      }
    }
    expect([...result.touchedUnitKeys].sort()).toEqual(
      [
        userRowUnitKey("anchored-user"),
        ...stretchTurnKeys.map(turnRowUnitKey),
      ].sort(),
    );
    assertRowParity(store, "replaced anchor mechanism");

    store.apply({
      upserts: [attemptMessage("a-next", "next-turn", 6000, true)],
      removes: [],
      events: [],
      activeTurnId: null,
    });
    expect(turnEndOf(store, "next-turn")).toBe("tail-2");
    assertRowParity(store, "turn after a replaced anchor");
  });

  it("an anchor taken away from a user record before the region reads the whole chat", () => {
    const { store } = buildLargeChat();
    appendAnchoredStretch(store);

    const result = store.apply({
      upserts: [userMessage("anchored-user", 5000, null)],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    expect(result.continued).toBe(true);
    expect(
      result.loads.some(
        (load) => load.kind === "facts-from" && load.position === null,
      ),
    ).toBe(true);
    assertRowParity(store, "anchor taken away");
  });

  it("anchors replaced in one change are read from the earlier record, and stop at the next anchor", () => {
    const store = new RowFoldStore("chat-replaced-anchors");
    const stretches = ["first", "second", "third", "fourth"];
    let ts = 1000;
    const userTs = new Map<string, number>();
    for (const name of stretches) {
      ts += 1;
      userTs.set(name, ts);
      store.apply({
        upserts: [userMessage(name, ts, endedAnchor("a", `${name}-old`))],
        removes: [],
        events: [],
        activeTurnId: null,
      });
      for (const turnKey of [`${name}-t1`, `${name}-t2`, `${name}-t3`]) {
        ts += 1;
        store.apply({
          upserts: [attemptMessage(`a-${turnKey}`, turnKey, ts, true)],
          removes: [],
          events: [],
          activeTurnId: null,
        });
      }
    }
    const rewritten = (name: string): Message =>
      userMessage(
        name,
        userTs.get(name) ?? 0,
        endedAnchor("a", `${name}-new`),
      );

    // The earliest record is neither the first nor the last touch.
    const result = store.apply({
      upserts: [rewritten("second"), rewritten("first"), rewritten("third")],
      removes: [],
      events: [],
      activeTurnId: null,
    });

    expect(result.continued).toBe(true);
    expect(
      result.loads.filter(
        (load) => load.kind === "facts-from" && load.position === null,
      ),
    ).toEqual([]);
    expect(turnEndOf(store, "first-t1")).toBe("first-new");
    expect(turnEndOf(store, "second-t1")).toBe("second-new");
    expect(turnEndOf(store, "third-t1")).toBe("third-new");
    expect(turnEndOf(store, "fourth-t1")).toBe("fourth-old");
    expect(result.touchedUnitKeys).not.toContain(turnRowUnitKey("fourth-t1"));
    assertRowParity(store, "several replaced anchors");
  });

  it("another turn end on a mid-turn steer leaves the turn around it and moves the turns after it", () => {
    const store = new RowFoldStore("chat-steer-anchor");
    const apply = (upserts: readonly Message[]) =>
      store.apply({ upserts, removes: [], events: [], activeTurnId: null });
    apply([userMessage("opener", 1000, endedAnchor("a", "opener-tail"))]);
    apply([attemptMessage("a-host-1", "host-turn", 1001, true)]);
    apply([userMessage("steer", 1002, endedAnchor("a", "steer-old"))]);
    apply([
      assistantMessage(
        "a-host-2",
        "host-turn",
        1003,
        [steerBlock(1003, "q-steer", "steer", "safe_point")],
        { turnProfile: true, startedAt: 1001 },
      ),
    ]);
    // Enough turns that the steer lies before the walk region.
    for (let i = 1; i <= STRETCH_TURNS; i += 1) {
      apply([attemptMessage(`a-later-${i}`, `later-${i}`, 1003 + i, true)]);
    }

    const result = apply([
      userMessage("steer", 1002, endedAnchor("a", "steer-new")),
    ]);

    expect(result.continued).toBe(true);
    expect(
      result.loads.filter(
        (load) => load.kind === "facts-from" && load.position === null,
      ),
    ).toEqual([]);
    expect(turnEndOf(store, "host-turn")).toBe("opener-tail");
    expect(turnEndOf(store, "later-1")).toBe("steer-new");
    assertRowParity(store, "replaced anchor on a nested steer");
  });

  it("a turn whose walked state did not change is absent from the re-described units", () => {
    const { store, earlyTurnKey } = buildLargeChat();
    const result = store.apply({
      upserts: [userMessage("tail-user-2", 999_998, null)],
      removes: [],
      events: [],
      activeTurnId: null,
    });
    expect(result.continued).toBe(true);
    expect(result.touchedUnitKeys).not.toContain(turnRowUnitKey(earlyTurnKey));
    expect(result.touchedUnitKeys.length).toBeLessThan(500);
  });
});

// ---------------------------------------------------------------------------
// h. A span of attempts after one user record: guards the fix that stops
//    re-handling a span's turns once it already marks (2+ attempts), and caps
//    the persisted `spanKeysBefore` at its first two keys.
// ---------------------------------------------------------------------------

/**
 * One attempt turn: its own `turnId`, a single text block, `turnProfile`
 * mostly false (the fix's target - an unrecorded turn is one whose marking
 * matters) with a few true mixed in via `recorded`.
 */
function attemptMessage(
  id: string,
  turnId: string,
  ts: number,
  recorded: boolean,
): Message {
  return assistantMessage(id, turnId, ts, [textBlock(ts)], {
    turnProfile: recorded,
    startedAt: ts,
  });
}

describe("h. a span of attempts after one user record", () => {
  it("N attempts after one user record: 40 attempts, one appended per change", () => {
    const store = new RowFoldStore("chat-span-1");
    applyStep(
      store,
      {
        upserts: [userMessage("u1", 1000, null)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "seed user",
    );
    for (let i = 1; i <= 40; i += 1) {
      const recorded = i % 7 === 0;
      applyStep(
        store,
        {
          upserts: [attemptMessage(`a${i}`, `t${i}`, 1000 + i, recorded)],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `attempt ${i}`,
      );
    }
  });

  it("the 1->2 transition across the region boundary", () => {
    const store = new RowFoldStore("chat-span-2");
    applyStep(
      store,
      {
        upserts: [userMessage("u1", 1000, anchor("p1"))],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "seed user",
    );
    applyStep(
      store,
      {
        upserts: [attemptMessage("a-a", "t-a", 1001, false)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "the span's sole attempt A",
    );
    for (let i = 1; i <= 10; i += 1) {
      const ts = 1002 + i;
      const turnId = `t-auto-${i}`;
      applyStep(
        store,
        {
          upserts: [
            assistantMessage(
              `a-auto-${i}`,
              turnId,
              ts,
              [autonomousResumeBlock(ts), textBlock(ts)],
              { turnProfile: false, startedAt: ts },
            ),
          ],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `autonomous turn ${i}`,
      );
    }
    applyStep(
      store,
      {
        upserts: [attemptMessage("a-b", "t-b", 1200, false)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "attempt B: the span now marks (A, B)",
    );
    for (let i = 1; i <= 3; i += 1) {
      applyStep(
        store,
        {
          upserts: [attemptMessage(`a-c${i}`, `t-c${i}`, 1201 + i, i === 2)],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `attempt after the transition ${i}`,
      );
    }
  });

  it("a late record of an early attempt's turn", () => {
    const store = new RowFoldStore("chat-span-3");
    applyStep(
      store,
      {
        upserts: [userMessage("u1", 1000, null)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "seed user",
    );
    for (let i = 1; i <= 30; i += 1) {
      applyStep(
        store,
        {
          upserts: [attemptMessage(`a${i}`, `t${i}`, 1000 + i, i % 7 === 0)],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `attempt ${i}`,
      );
    }
    // Attempt #2's turn (t2) gets a new record, its own messageId, same turnKey.
    applyStep(
      store,
      {
        upserts: [attemptMessage("a2-late", "t2", 2000, false)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "a late record of attempt #2's turn",
    );
    for (let i = 31; i <= 32; i += 1) {
      applyStep(
        store,
        {
          upserts: [attemptMessage(`a${i}`, `t${i}`, 2001 + i, false)],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `attempt after the late record ${i}`,
      );
    }
  });

  it("a removal inside the span", () => {
    const store = new RowFoldStore("chat-span-4");
    applyStep(
      store,
      {
        upserts: [userMessage("u1", 1000, null)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "seed user",
    );
    for (let i = 1; i <= 30; i += 1) {
      applyStep(
        store,
        {
          upserts: [attemptMessage(`a${i}`, `t${i}`, 1000 + i, i % 7 === 0)],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `attempt ${i}`,
      );
    }
    // An early attempt, before the region: a3.
    applyStep(
      store,
      { upserts: [], removes: ["a3"], events: [], activeTurnId: null },
      { mayDecline: false },
      "remove an early attempt's record",
    );
    // One of the last two attempts, inside the region: a30.
    applyStep(
      store,
      { upserts: [], removes: ["a30"], events: [], activeTurnId: null },
      { mayDecline: false },
      "remove one of the last two attempts",
    );
    for (let i = 31; i <= 32; i += 1) {
      applyStep(
        store,
        {
          upserts: [attemptMessage(`a${i}`, `t${i}`, 2000 + i, false)],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `attempt after the removals ${i}`,
      );
    }
  });

  it("a removal inside a two-attempt span drops its mark", () => {
    const store = new RowFoldStore("chat-span-5");
    applyStep(
      store,
      {
        upserts: [userMessage("u1", 1000, anchor("p1"))],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "seed user",
    );
    applyStep(
      store,
      {
        upserts: [attemptMessage("a1", "t1", 1001, false)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "attempt A1",
    );
    applyStep(
      store,
      {
        upserts: [attemptMessage("a2", "t2", 1002, false)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "attempt A2: the span now marks (A1, A2)",
    );
    for (let i = 1; i <= 10; i += 1) {
      const ts = 1002 + i;
      const turnId = `t-auto-${i}`;
      applyStep(
        store,
        {
          upserts: [
            assistantMessage(
              `a-auto-${i}`,
              turnId,
              ts,
              [autonomousResumeBlock(ts), textBlock(ts)],
              { turnProfile: false, startedAt: ts },
            ),
          ],
          removes: [],
          events: [],
          activeTurnId: null,
        },
        { mayDecline: false },
        `autonomous turn ${i}: the region seats past A1 and A2`,
      );
    }
    applyStep(
      store,
      { upserts: [], removes: ["a2"], events: [], activeTurnId: null },
      { mayDecline: false },
      "remove A2: A1's span drops to one attempt, losing its mark",
    );
    applyStep(
      store,
      {
        upserts: [attemptMessage("a3", "t3", 2100, false)],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      { mayDecline: false },
      "one more ordinary attempt",
    );
  });
});

// ---------------------------------------------------------------------------
// mechanism: a span of attempts after one user record costs the same per
// append whatever its length - the defect this fix removes.
// ---------------------------------------------------------------------------

describe("mechanism: a span of attempts after one user record costs the same per append whatever its length", () => {
  /**
   * Seeds through raw `store.apply`, unchecked per step (see
   * `buildLargeChat`'s own note): one user record, then `n` attempts
   * (`turnProfile: false`, the unrecorded shape the fix targets), one change
   * each.
   */
  function buildSpanChat(n: number): RowFoldStore {
    const store = new RowFoldStore(`chat-span-mech-${String(n)}`);
    const userResult = store.apply({
      upserts: [userMessage("u1", 1000, null)],
      removes: [],
      events: [],
      activeTurnId: null,
    });
    expect(userResult.continued, "seed user").toBe(true);
    for (let i = 1; i <= n; i += 1) {
      const result = store.apply({
        upserts: [attemptMessage(`a${i}`, `t${i}`, 1000 + i, false)],
        removes: [],
        events: [],
        activeTurnId: null,
      });
      expect(result.continued, `seed attempt ${String(i)}`).toBe(true);
    }
    return store;
  }

  function appendOneMoreAttempt(store: RowFoldStore, n: number): ApplyResult {
    return store.apply({
      upserts: [attemptMessage(`a${n + 1}`, `t${n + 1}`, 2000 + n, false)],
      removes: [],
      events: [],
      activeTurnId: null,
    });
  }

  it.each([10, 1000])(
    "N=%i: one more attempt sums <= 16 loaded rows and touches <= 2 units",
    (n) => {
      const store = buildSpanChat(n);
      const result = appendOneMoreAttempt(store, n);
      expect(result.continued, "the append itself").toBe(true);
      const loadSum = result.loads.reduce(
        (sum, load) => sum + load.resultCount,
        0,
      );
      expect(
        loadSum,
        `N=${String(n)}: loads were ${JSON.stringify(result.loads)}`,
      ).toBeLessThanOrEqual(16);
      expect(
        result.touchedUnitKeys.length,
        `N=${String(n)}: touched ${JSON.stringify(result.touchedUnitKeys)}`,
      ).toBeLessThanOrEqual(2);
    },
    30_000,
  );

  it("full parity holds on the N=1000 store after the extra attempt", () => {
    const store = buildSpanChat(1000);
    const result = appendOneMoreAttempt(store, 1000);
    expect(result.continued).toBe(true);
    assertRowParity(store, "N=1000 span, one more attempt");
  });

  it("the persisted state length at N=1000 is within 64 bytes of N=10's", () => {
    const small = buildSpanChat(10);
    expect(appendOneMoreAttempt(small, 10).continued).toBe(true);
    const large = buildSpanChat(1000);
    expect(appendOneMoreAttempt(large, 1000).continued).toBe(true);
    const smallLength = small.stateJson().length;
    const largeLength = large.stateJson().length;
    expect(
      largeLength,
      `small state length ${String(smallLength)}, large ${String(largeLength)}`,
    ).toBeLessThanOrEqual(smallLength + 64);
  }, 30_000);
});

// ---------------------------------------------------------------------------
// g. Long agent chats: crosses MAX_TURNS_AFTER_LAST_USER (8) and
//    MAX_TURNS_AFTER_OPEN_TURN (32); an open turn gains a record after the
//    region moved past it; then an edit of the old user record.
// ---------------------------------------------------------------------------

describe("g. long agent chats", () => {
  it("one user message then 45 autonomous turns, an old open turn gaining a late record, then an old user edit - all continue", () => {
    const store = new RowFoldStore("chat-long-agent");
    const u1 = userMessage("u1", 1000, anchor("orig"));
    applyStep(
      store,
      { upserts: [u1], removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed user",
    );

    const openTurnId = "t-open-0";
    applyStep(
      store,
      {
        upserts: [],
        removes: [],
        events: [turnEvent("turn.started", 1001, openTurnId, null)],
        activeTurnId: openTurnId,
      },
      { mayDecline: false },
      "open turn started",
    );

    for (let i = 1; i <= 45; i += 1) {
      const turnId = `t-auto-${i}`;
      const ts = 1002 + i;
      const blocks = [autonomousResumeBlock(ts), textBlock(ts)];
      applyStep(
        store,
        {
          upserts: [
            assistantMessage(`a-auto-${i}`, turnId, ts, blocks, {
              turnProfile: false,
              startedAt: ts,
            }),
          ],
          removes: [],
          events: [turnEvent("turn.completed", ts, turnId, null)],
          activeTurnId: null,
        },
        { mayDecline: false },
        `autonomous turn ${i}`,
      );
    }

    applyStep(
      store,
      {
        upserts: [
          assistantMessage("a-open-late", openTurnId, 2100, [textBlock(2100)], {
            turnProfile: false,
            startedAt: 1001,
          }),
        ],
        removes: [],
        events: [],
        activeTurnId: openTurnId,
      },
      { mayDecline: false },
      "open turn gains late record",
    );

    const rewritten = userMessage("u1", 1000, anchor("hopped-late"));
    applyStep(
      store,
      {
        upserts: [rewritten],
        removes: [],
        events: [],
        activeTurnId: openTurnId,
      },
      { mayDecline: false },
      "old user edited after long autonomous run",
    );
  });
});

// ---------------------------------------------------------------------------
// f. Batches: one change carrying several upserts/removes/events.
// ---------------------------------------------------------------------------

describe("f. batches: one change carries several touches at once", () => {
  it("upserts three messages, removes one, and appends two events in a single change", () => {
    const store = new RowFoldStore("chat-batch");
    const seedMsgs = [
      userMessage("u1", 1000, null),
      assistantMessage("a1", "t1", 1001, [textBlock(1001)], {
        turnProfile: false,
        startedAt: 1001,
      }),
      userMessage("u2", 1002, null),
    ];
    applyStep(
      store,
      { upserts: seedMsgs, removes: [], events: [], activeTurnId: null },
      { mayDecline: false },
      "seed",
    );

    const batch: RowFoldChangeInput = {
      upserts: [
        userMessage("u3", 1003, null),
        assistantMessage("a2", "t2", 1004, [textBlock(1004)], {
          turnProfile: false,
          startedAt: 1004,
        }),
      ],
      removes: ["u2"],
      events: [
        turnEvent("turn.started", 1003, "t2", null),
        turnEvent("turn.completed", 1005, "t2", null),
      ],
      activeTurnId: null,
    };
    applyStep(store, batch, { mayDecline: false }, "batched change");
  });
});

// ---------------------------------------------------------------------------
// i. Mixed builds: a fold state the other build wrote.
//
// `__tests__/support/v1-4-1-row-projection.ts` is a byte-for-byte copy of the
// v1.4.1-pinned `row-projection.ts`, from OSS commit `bbb637ca1`, path
// `protocol/src/persistence/chat-transcript/row-projection.ts`, sha256
// `2f8677e0eeeaa4220934dbbf6edee7c58aeadf73df612456e853bbb45b4acf43`, git blob
// `6a8dc786`. It exports the OLD, uncapped `foldTranscriptRows` /
// `foldTranscriptRowsInMemory` under the CURRENT `row-projection-fold-state.ts`
// types (that module's shape did not change), so a `RowFoldStore` can fold one
// chat across a build boundary: a state the live build wrote, continued by the
// old reader, and the reverse.
// ---------------------------------------------------------------------------

const V1_4_1_PINNED_SOURCE_SHA256 =
  "2f8677e0eeeaa4220934dbbf6edee7c58aeadf73df612456e853bbb45b4acf43";

const V1_4_1_ROW_FOLD_BUILD: RowFoldBuild = {
  name: "v1.4.1",
  fold: v141FoldTranscriptRows,
  foldInMemory: v141FoldTranscriptRowsInMemory,
};

interface MixedScenarioStep {
  readonly change: RowFoldChangeInput;
  readonly label: string;
}

/**
 * ONE deterministic chat, fixed ids/turnIds/timestamps throughout (only block
 * ids come from `freshId`, via the block builders): one user record and a
 * span of 12 attempts (2 recorded), 10 autonomous turns, 3 more attempts, a
 * second user record, a 1->2 span transition across the region boundary, a
 * third user record with a two-attempt span whose second attempt is later
 * removed, and a late record that widens the walk.
 */
function mixedScenarioSteps(): readonly MixedScenarioStep[] {
  const steps: MixedScenarioStep[] = [];
  let ts = 1000;
  const upsert = (message: Message, label: string): void => {
    steps.push({
      change: {
        upserts: [message],
        removes: [],
        events: [],
        activeTurnId: null,
      },
      label,
    });
  };
  const remove = (messageId: string, label: string): void => {
    steps.push({
      change: {
        upserts: [],
        removes: [messageId],
        events: [],
        activeTurnId: null,
      },
      label,
    });
  };
  const autonomousTurn = (id: string, turnId: string, label: string): void => {
    ts += 1;
    upsert(
      assistantMessage(
        id,
        turnId,
        ts,
        [autonomousResumeBlock(ts), textBlock(ts)],
        { turnProfile: false, startedAt: ts },
      ),
      label,
    );
  };

  // 1. U1.
  ts += 1;
  upsert(userMessage("mx-u1", ts, anchor("p1")), "U1");

  // 2. A1..A12, turnProfile true on A5 and A10 only.
  for (let i = 1; i <= 12; i += 1) {
    ts += 1;
    upsert(
      attemptMessage(
        `mx-a${String(i)}`,
        `mx-t-a${String(i)}`,
        ts,
        i === 5 || i === 10,
      ),
      `A${String(i)}`,
    );
  }

  // 3. 10 autonomous turns.
  for (let i = 1; i <= 10; i += 1) {
    autonomousTurn(
      `mx-auto${String(i)}`,
      `mx-t-auto${String(i)}`,
      `autonomous ${String(i)}`,
    );
  }

  // 4. A13..A15.
  for (let i = 13; i <= 15; i += 1) {
    ts += 1;
    upsert(
      attemptMessage(`mx-a${String(i)}`, `mx-t-a${String(i)}`, ts, false),
      `A${String(i)}`,
    );
  }

  // 5. U2.
  ts += 1;
  upsert(userMessage("mx-u2", ts, anchor("p2")), "U2");

  // 6. B1 alone, 10 autonomous turns, B2, B3: the 1->2 transition.
  ts += 1;
  upsert(
    attemptMessage("mx-b1", "mx-t-b1", ts, false),
    "B1: the span's sole attempt",
  );
  for (let i = 1; i <= 10; i += 1) {
    autonomousTurn(
      `mx-bauto${String(i)}`,
      `mx-t-bauto${String(i)}`,
      `B-autonomous ${String(i)}`,
    );
  }
  ts += 1;
  upsert(
    attemptMessage("mx-b2", "mx-t-b2", ts, false),
    "B2: the span now marks (B1, B2)",
  );
  ts += 1;
  upsert(attemptMessage("mx-b3", "mx-t-b3", ts, false), "B3");

  // 7. U3, a span of exactly two (C1, C2), 10 autonomous turns, remove C2, C3.
  ts += 1;
  upsert(userMessage("mx-u3", ts, anchor("p3")), "U3");
  ts += 1;
  upsert(attemptMessage("mx-c1", "mx-t-c1", ts, false), "C1");
  ts += 1;
  upsert(
    attemptMessage("mx-c2", "mx-t-c2", ts, false),
    "C2: the span now marks (C1, C2)",
  );
  for (let i = 1; i <= 10; i += 1) {
    autonomousTurn(
      `mx-cauto${String(i)}`,
      `mx-t-cauto${String(i)}`,
      `C-autonomous ${String(i)}`,
    );
  }
  remove("mx-c2", "remove C2: C1's span drops to one attempt");
  ts += 1;
  upsert(attemptMessage("mx-c3", "mx-t-c3", ts, false), "C3");

  // 8. A late record of A2's turn (same turnKey, new messageId): widens. D1, D2.
  ts += 1;
  upsert(
    attemptMessage("mx-a2-late", "mx-t-a2", ts, false),
    "a late record of A2's turn",
  );
  ts += 1;
  upsert(attemptMessage("mx-d1", "mx-t-d1", ts, false), "D1");
  ts += 1;
  upsert(attemptMessage("mx-d2", "mx-t-d2", ts, false), "D2");

  return steps;
}

// One copy of the scenario for the whole sweep, because its block ids come from
// `freshId`: every cut then reaches the same chat at the same step.
const MIXED_STEPS = mixedScenarioSteps();

/** Every cut point of the scenario: steps 1..cut in one build, the rest in the other. */
const MIXED_CUT_POINTS: readonly number[] = Array.from(
  { length: MIXED_STEPS.length - 1 },
  (_, index) => index + 1,
);

/**
 * The fresh projections, once per chat state. They are pure functions of the
 * chat and not of which build folded it, and the sweep reaches the same few
 * dozen states from over a hundred cuts. Every store's own rows, skeleton and
 * order keys are still read and compared at every step.
 */
const mixedFreshProjections = new Map<string, FreshProjections>();

function assertMixedRowParity(store: RowFoldStore, label: string): void {
  const input = store.projectionInput();
  const key = JSON.stringify(input);
  let projections = mixedFreshProjections.get(key);
  if (projections === undefined) {
    projections = freshProjections(input);
    mixedFreshProjections.set(key, projections);
  }
  assertRowParityWith(store, label, projections);
}

/**
 * The steps before a cut, in one build. They are unchecked because their parity
 * is what "(a) and (b) every step in one build" prove with the same inputs; what
 * each cut adds is the steps after the hand-over.
 */
function applyPrefixUnchecked(
  store: RowFoldStore,
  build: RowFoldBuild,
  steps: readonly MixedScenarioStep[],
  cut: number,
): void {
  for (const step of steps.slice(0, cut)) {
    const result = store.applyWith(build, step.change);
    expect(result.continued, `prefix: ${step.label}`).toBe(true);
  }
}

function applyStepRange(
  store: RowFoldStore,
  build: RowFoldBuild,
  steps: readonly MixedScenarioStep[],
  from: number,
  through: number,
  context: string,
): void {
  for (let index = from; index < through; index += 1) {
    const step = steps[index];
    if (step === undefined)
      throw new Error("mixed scenario: step index out of range");
    const label = `${context}: ${step.label} (step ${String(index + 1)}, build ${build.name})`;
    const result = store.applyWith(build, step.change);
    expect(result.continued, label).toBe(true);
    assertMixedRowParity(store, label);
  }
}

/**
 * Builds one chat solely with `build`, the region's `spanKeysBefore.length`
 * snapshotted after every step - the witness data for the capped-vs-uncapped
 * comparison in (a).
 */
function spanKeysBeforeLengths(
  build: RowFoldBuild,
  steps: readonly MixedScenarioStep[],
): readonly number[] {
  const store = new RowFoldStore(`chat-mixed-probe-${build.name}`);
  const lengths: number[] = [];
  for (const step of steps) {
    const result = store.applyWith(build, step.change);
    expect(result.continued, `probe (${build.name}): ${step.label}`).toBe(true);
    const state = JSON.parse(store.stateJson()) as TranscriptFoldState;
    lengths.push(state.region.spanKeysBefore.length);
  }
  return lengths;
}

describe("i. mixed builds: a fold state the other build wrote", () => {
  it("the pinned v1.4.1 copy's bytes match the recorded sha256", () => {
    const path = new URL("./support/v1-4-1-row-projection.ts", import.meta.url);
    const bytes = readFileSync(path);
    const digest = createHash("sha256").update(bytes).digest("hex");
    expect(digest).toBe(V1_4_1_PINNED_SOURCE_SHA256);
  });

  // One test per cut point: each checks every later step against the oracle,
  // and the whole sweep is more than vitest's 5 s timeout on a CI runner.
  it("the cut points hand the v1.4.1 reader a capped list", () => {
    const steps = MIXED_STEPS;
    const currentLengths = spanKeysBeforeLengths(CURRENT_ROW_FOLD_BUILD, steps);
    const v141Lengths = spanKeysBeforeLengths(V1_4_1_ROW_FOLD_BUILD, steps);
    const capped = currentLengths.flatMap((length, index) => {
      const uncapped = v141Lengths[index];
      return length === 2 && uncapped !== undefined && uncapped > 2
        ? [index + 1]
        : [];
    });
    expect(
      capped.length,
      `spanKeysBefore lengths per step: this build ${JSON.stringify(currentLengths)}, v1.4.1 ${JSON.stringify(v141Lengths)}`,
    ).toBeGreaterThan(0);
  });

  it.each([
    ["this build", CURRENT_ROW_FOLD_BUILD],
    ["the v1.4.1 build", V1_4_1_ROW_FOLD_BUILD],
  ] as const)("(a) and (b) every step in one build: %s", (_name, build) => {
    const store = new RowFoldStore("chat-mixed-cut");
    applyStepRange(
      store,
      build,
      MIXED_STEPS,
      0,
      MIXED_STEPS.length,
      "one build",
    );
  });

  it.each(MIXED_CUT_POINTS)(
    "(a) cut %i: a state this build wrote, continued by the v1.4.1 reader",
    (cut) => {
      const steps = MIXED_STEPS;
      const store = new RowFoldStore("chat-mixed-cut");
      applyPrefixUnchecked(store, CURRENT_ROW_FOLD_BUILD, steps, cut);
      applyStepRange(
        store,
        V1_4_1_ROW_FOLD_BUILD,
        steps,
        cut,
        steps.length,
        `cut=${String(cut)}`,
      );
    },
  );

  it.each(MIXED_CUT_POINTS)(
    "(b) cut %i: a state the v1.4.1 build wrote, continued by this build",
    (cut) => {
      const steps = MIXED_STEPS;
      const store = new RowFoldStore("chat-mixed-cut");
      applyPrefixUnchecked(store, V1_4_1_ROW_FOLD_BUILD, steps, cut);
      applyStepRange(
        store,
        CURRENT_ROW_FOLD_BUILD,
        steps,
        cut,
        steps.length,
        `cut=${String(cut)}`,
      );
    },
  );

  it("(c) new, old, new over one chat", () => {
    const steps = MIXED_STEPS;
    const alternating = new RowFoldStore("chat-mixed-c-alternating");
    const newOnly = new RowFoldStore("chat-mixed-c-new-only");
    const oldOnly = new RowFoldStore("chat-mixed-c-old-only");

    steps.forEach((step, index) => {
      const stepNumber = index + 1;
      const label = `${step.label} (step ${String(stepNumber)})`;
      const alternatingBuild =
        stepNumber % 2 === 1 ? CURRENT_ROW_FOLD_BUILD : V1_4_1_ROW_FOLD_BUILD;

      const altResult = alternating.applyWith(alternatingBuild, step.change);
      expect(altResult.continued, `alternating: ${label}`).toBe(true);
      assertRowParity(alternating, `alternating: ${label}`);

      const newResult = newOnly.applyWith(CURRENT_ROW_FOLD_BUILD, step.change);
      expect(newResult.continued, `new-only: ${label}`).toBe(true);

      const oldResult = oldOnly.applyWith(V1_4_1_ROW_FOLD_BUILD, step.change);
      expect(oldResult.continued, `old-only: ${label}`).toBe(true);

      expect(alternating.rowsSorted(), `rows vs new-only: ${label}`).toEqual(
        newOnly.rowsSorted(),
      );
      expect(alternating.rowsSorted(), `rows vs old-only: ${label}`).toEqual(
        oldOnly.rowsSorted(),
      );
      expect(
        alternating.skeletonSorted(),
        `skeleton vs new-only: ${label}`,
      ).toEqual(newOnly.skeletonSorted());
      expect(
        alternating.skeletonSorted(),
        `skeleton vs old-only: ${label}`,
      ).toEqual(oldOnly.skeletonSorted());
    });
  });
});

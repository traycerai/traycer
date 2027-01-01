import type {
  ChatSessionState,
  LiveAssistantMessage,
} from "@/stores/chats/chat-session-store";
import {
  estimatedStringBytesFromWidth,
  retainedValueSize,
  type RetainedValueSize,
  v8StringWidth,
} from "./retained-value-size";

import type { OpenContentBlock } from "@traycer/protocol/host/agent/gui/open-harness-wire";

type TextBlock = Extract<OpenContentBlock, { readonly type: "text" }>;

export const CHAT_PRIVATE_STRING_SET_NAMES = [
  "openingWires",
  "watchedMessageDeliveryIds",
  "handledMessageDeliveryIds",
  "deliveredNoticeClientActionIds",
  "deliveredRetainedNoticeClientActionIds",
  "deliveredRestoreCompletionKeys",
] as const;

type PrivateStringSetName = (typeof CHAT_PRIVATE_STRING_SET_NAMES)[number];

class AccountedStringSet extends Set<string> {
  constructor(
    private readonly recordMutation: (
      value: string,
      delta: 1 | -1,
      nextSize: number,
    ) => void,
    private readonly onChange: () => void,
  ) {
    super();
  }

  override add(value: string): this {
    if (this.has(value)) return this;
    super.add(value);
    this.recordMutation(value, 1, this.size);
    this.onChange();
    return this;
  }

  override delete(value: string): boolean {
    if (!super.delete(value)) return false;
    this.recordMutation(value, -1, this.size);
    this.onChange();
    return true;
  }

  override clear(): void {
    for (const value of Array.from(this)) this.delete(value);
  }
}

interface MeasuredBlock {
  readonly size: RetainedValueSize;
  readonly text: {
    readonly rawBytes: number;
    readonly width: 1 | 2;
  } | null;
}

const appendedTextBlocks = new WeakMap<
  object,
  { readonly previous: TextBlock; readonly delta: string }
>();

/**
 * The protocol accumulator's `text.delta` branch has already appended this
 * exact delta. Give the store subscriber that proof before it measures the
 * next live block; checking a long prefix here would repeat the hot-path scan.
 */
export function noteLiveTextAppend(
  previousBlocks: readonly OpenContentBlock[],
  nextBlocks: readonly OpenContentBlock[],
  blockId: string,
  delta: string,
): void {
  const previous = previousBlocks.find((block) => block.blockId === blockId);
  const next = nextBlocks.find((block) => block.blockId === blockId);
  if (previous?.type !== "text" || next?.type !== "text" || previous === next) {
    return;
  }
  appendedTextBlocks.set(next, { previous, delta });
}

function crossesSurrogateBoundary(previous: string, delta: string): boolean {
  if (previous.length === 0 || delta.length === 0) return false;
  const last = previous.charCodeAt(previous.length - 1);
  const first = delta.charCodeAt(0);
  return last >= 0xd800 && last <= 0xdbff && first >= 0xdc00 && first <= 0xdfff;
}

type ChatSessionDataKey = {
  [Key in keyof ChatSessionState]-?: ChatSessionState[Key] extends (
    ...args: never[]
  ) => unknown
    ? never
    : Key;
}[keyof ChatSessionState];

/**
 * Exhaustive census of the store's retained data fields. `true` is charged by
 * this account. Each string says why the field is not charged here. The key
 * union comes from ChatSessionState, so adding a data field without deciding
 * its ownership fails type-check instead of silently opening a budget hole.
 * Actions are functions and carry no per-instance data beyond the calibrated
 * fixed store cost.
 */
export const CHAT_STATE_FIELD_ACCOUNTING = {
  epicId: "identity string included in the calibrated fixed store charge",
  chatId: "identity string included in the calibrated fixed store charge",
  connectionStatus: "small scalar included in the fixed store charge",
  fatalClose: true,
  poolCopyRefusal: true,
  poolStreamHandshake: true,
  snapshotLoaded: "boolean included in the fixed store charge",
  transcriptReadsSettled: "boolean included in the fixed store charge",
  poolSnapshotSubscriptionId: "short key included in the fixed store charge",
  poolChatIdentityMismatch: "boolean included in the fixed store charge",
  preSnapshotRetries: true,
  preSnapshotReloadStartedAt: "timestamp included in the fixed store charge",
  transcriptBaselineEpoch: "counter included in the fixed store charge",
  connectionEpoch: "counter included in the fixed store charge",
  pendingResume: "one request callback included in the fixed store charge",
  transcriptHydrationSequence: "counter included in the fixed store charge",
  transcriptRowContext:
    "derived span context; span contextBytes and per-record transcript overhead cover it",
  chat: true,
  access: true,
  messages:
    "records alias transcriptWindow on the windowed line; legacy transcript charge covers them",
  events:
    "records alias transcriptWindow on the windowed line; legacy transcript charge covers them",
  queue: "charged by chatWholeSetSliceBytes",
  drainingQueueItems: "charged with queue through queueWithDrainingPrompts",
  sendWouldQueue: "optional boolean included in the fixed store charge",
  pendingTurn: true,
  heldStop: true,
  pendingTurnEvidence: true,
  unplacedSendIds: true,
  sendHostFrameRevision: "scalar included in the fixed store charge",
  lastSendSnapshotRevision: "scalar included in the fixed store charge",
  queueBaselineEpoch: "scalar included in the fixed store charge",
  cancelledQueueItemIds: true,
  setupFacts: true,
  approvalTimes: true,
  resolvedApprovalIds: true,
  turnObservedAt: "timestamp included in the fixed store charge",
  queueTurnContinuity: "boolean included in the fixed store charge",
  messageDelivery: true,
  restoringWithdrawnMessageId: "short key included in the fixed store charge",
  restoringWithdrawnOrigin: true,
  unacknowledgedDeliveryRestore: true,
  runStatus: "small scalar included in the fixed store charge",
  activeTurn: true,
  turnLifecycleRevision: "counter included in the fixed store charge",
  steerProtocolSupported: "boolean included in the fixed store charge",
  draftBlobBridgeSupported: "boolean included in the fixed store charge",
  interviewDeliveryRetryProtocolSupported:
    "boolean included in the fixed store charge",
  autoPermissionModeProtocolSupported:
    "small scalar included in the fixed store charge",
  ultracodeProtocolSupported: "boolean included in the fixed store charge",
  deferredTriggerProtocolSupported:
    "boolean included in the fixed store charge",
  requestsProtocolSupported: "boolean included in the fixed store charge",
  queuedWorktreeIntentProtocolSupported:
    "small scalar included in the fixed store charge",
  editCommentsProtocolSupported:
    "small scalar included in the fixed store charge",
  queuePauseReasonProtocolSupported:
    "small scalar included in the fixed store charge",
  managedCommandsOpenOnly: "small scalar included in the fixed store charge",
  historyFactProtocolSupported:
    "small scalar included in the fixed store charge",
  spokenSendProtocolSupported:
    "small scalar included in the fixed store charge",
  turnInProgress: "boolean included in the fixed store charge",
  pendingApprovals: "charged by chatWholeSetSliceBytes",
  pendingFileEditApprovals: "charged by chatWholeSetSliceBytes",
  pendingInterviews: "charged by chatWholeSetSliceBytes",
  pendingRequests: "charged by chatWholeSetSliceBytes",
  settledRequests: true,
  accumulatedFileChanges: true,
  transcriptWindow: "charged by the transcript window budget",
  transcriptDerived: true,
  openingTranscript: true,
  openingTaskChats: true,
  openingTakenBack: "word included in the fixed store charge",
  accumulatedFileChangeCount: "counter included in the fixed store charge",
  coldRewrittenMessageIds: true,
  heldJumpOrdinals: "ordinals included in the session state charge",
  findReadOrdinal: "ordinal included in the fixed store charge",
  heldReadOrdinals:
    "one ordinal per surface showing a held row, included in the fixed store charge",
  readerHeldOrdinals:
    "active reader anchor ordinals, included in the fixed store charge",
  accumulatedFileChangeSummaries: true,
  accumulatedSummaryGenerationSeated:
    "boolean included in the fixed store charge",
  accumulatedSummaryAssemblyStarted:
    "boolean included in the fixed store charge; private array is charged separately",
  backgroundItems: "charged by chatWholeSetSliceBytes",
  pendingFallback: true,
  pendingReturn: true,
  lastFailedAttempt: true,
  lastFallbackOutcome: true,
  managedCommands: "charged by chatWholeSetSliceBytes",
  heldUpdates: true,
  portForwards: true,
  personWrite: true,
  chatRole: true,
  accessVerdict: true,
  publication: true,
  accessVerdictEpoch:
    "epoch number or null, included in the fixed store charge",
  subscriberMayAct: "boolean or null included in the fixed store charge",
  history: true,
  historyIsDue: "boolean included in the fixed store charge",
  retryingHistoryFromRevision:
    "small scalar included in the fixed store charge",
  codexGoal: true,
  pendingBackgroundStops: true,
  pendingBackgroundStopAll: true,
  pendingBackgroundSessionStop: true,
  fallbackChoiceLease: true,
  confirmedManualFallbackAction: true,
  unattendedFallbackOutcome: true,
  restore: true,
  settledRestoreCompletions: true,
  pendingActions: true,
  acceptedActions: true,
  lastAcceptedStopId: "short key included in the fixed store charge",
  pendingUserMessages: true,
  drainingUserMessages: true,
  errorNotices: true,
  evictedSendRefusal: true,
  deliveredNoticeActionIds: true,
  deliveredLastCopyActionIds: true,
  lastCopyPrompts: true,
  openedSubagentCardBlockIds: true,
  pendingCancelRestorations: true,
  failedSendRestoration: true,
  queueEditRecords: true,
  steerRestartRefusals: true,
  unconfirmedSendActionIds: true,
  refusedInterruptRequestIds: true,
  hashOnlyRecoveries: true,
  currentComposerSettings: true,
  liveAssistantMessage: true,
  liveTurnUsage: true,
  liveProviderUsage: true,
  worktreeBinding: true,
  missingWorktreePaths: true,
  opencodeLineHeld: true,
  retirementHold: true,
  thinkingTokens: true,
} as const satisfies Readonly<Record<ChatSessionDataKey, true | string>>;

const OWNED_STATE_KEYS = (
  Object.keys(CHAT_STATE_FIELD_ACCOUNTING) as ChatSessionDataKey[]
).filter((key) => CHAT_STATE_FIELD_ACCOUNTING[key] === true);

export interface ChatOwnedStateAccount {
  update(state: ChatSessionState): boolean;
  /** Mutations of private delivery and toast ledgers settle without a store write. */
  createPrivateStringSet(
    name: PrivateStringSetName,
    onChange: () => void,
  ): Set<string>;
  /** Count the unpublished summary generation alongside the last published set. */
  updateSummaryAssembly(
    assembly: ChatSessionState["accumulatedFileChangeSummaries"] | null,
    published: ChatSessionState["accumulatedFileChangeSummaries"],
  ): boolean;
  /** Window-owned image witness tables can outlive the transcript rows they saw. */
  updateImageWitnessSize(size: RetainedValueSize): boolean;
  /** Transport assembly and decode peak, released before window ownership. */
  updateTurnTransferSize(size: RetainedValueSize): boolean;
  /** Range records kept for later asks that the window does not hold. */
  updateRangeRecordCacheSize(size: RetainedValueSize): boolean;
  /** Unconfirmed cold-write repair maps kept until settlement, pruning or cap exhaustion. */
  updateUnconfirmedColdWriteSize(size: RetainedValueSize): boolean;
  size(): RetainedValueSize;
}

export function createChatOwnedStateAccount(): ChatOwnedStateAccount {
  const values = new Map<keyof ChatSessionState, unknown>();
  const sizes = new Map<keyof ChatSessionState, RetainedValueSize>();
  let rawBytes = 0;
  let estimatedHeapBytes = 0;
  let privateSetRawBytes = 0;
  let privateSetEstimatedHeapBytes = 0;
  const privateSetCounts = new Map<PrivateStringSetName, number>();
  const blockSizes = new WeakMap<object, MeasuredBlock>();
  let imageResolutions: LiveAssistantMessage["imageResolutions"] | null = null;
  let imageResolutionSize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };
  const summaryRowSizes = new WeakMap<object, RetainedValueSize>();
  let summaryAssembly:
    | ChatSessionState["accumulatedFileChangeSummaries"]
    | null = null;
  let publishedSummaries:
    | ChatSessionState["accumulatedFileChangeSummaries"]
    | null = null;
  let summaryAssemblySize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };
  let imageWitnessSize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };
  let turnTransferSize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };
  let rangeRecordCacheSize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };
  let unconfirmedColdWriteSize: RetainedValueSize = {
    rawBytes: 0,
    estimatedHeapBytes: 0,
  };

  const measureBlock = (block: OpenContentBlock): MeasuredBlock => {
    const cached = blockSizes.get(block);
    if (cached !== undefined) {
      appendedTextBlocks.delete(block);
      return cached;
    }
    if (block.type !== "text") {
      const measured = { size: retainedValueSize(block), text: null };
      blockSizes.set(block, measured);
      return measured;
    }

    const header = retainedValueSize({ ...block, text: "" });
    const append = appendedTextBlocks.get(block);
    // The link is useful only while this block is being measured. Keeping it
    // makes the current block root every prior full-text version through the
    // WeakMap's values, growing actual retained heap quadratically on a long
    // streamed response even though the charged size is linear.
    appendedTextBlocks.delete(block);
    const previous =
      append === undefined ? undefined : blockSizes.get(append.previous);
    let measured: MeasuredBlock;
    if (
      append !== undefined &&
      previous?.text !== null &&
      previous?.text !== undefined &&
      block.text.length === append.previous.text.length + append.delta.length &&
      block.text.endsWith(append.delta) &&
      !crossesSurrogateBoundary(append.previous.text, append.delta)
    ) {
      const width =
        previous.text.width === 2 || v8StringWidth(append.delta) === 2 ? 2 : 1;
      const textRawBytes =
        previous.text.rawBytes + retainedValueSize(append.delta).rawBytes - 2;
      measured = {
        size: {
          rawBytes: header.rawBytes + textRawBytes - 2,
          estimatedHeapBytes:
            header.estimatedHeapBytes +
            estimatedStringBytesFromWidth(block.text.length, width) -
            estimatedStringBytesFromWidth(0, 1),
        },
        text: { rawBytes: textRawBytes, width },
      };
    } else {
      const size = retainedValueSize(block);
      measured = {
        size,
        text: {
          rawBytes: size.rawBytes - header.rawBytes + 2,
          width: v8StringWidth(block.text),
        },
      };
    }
    blockSizes.set(block, measured);
    return measured;
  };

  const measureLiveAssistant = (
    live: LiveAssistantMessage,
  ): RetainedValueSize => {
    const header = retainedValueSize({
      turnId: live.turnId,
      sender: live.sender,
      startedAt: live.startedAt,
      blocksVersion: live.blocksVersion,
      imageResolutionOwnerMessageId: live.imageResolutionOwnerMessageId,
      imageResolutionsVersion: live.imageResolutionsVersion,
      timestamp: live.timestamp,
      reasoningEffort: live.reasoningEffort,
      serviceTier: live.serviceTier,
    });
    if (imageResolutions !== live.imageResolutions) {
      imageResolutions = live.imageResolutions;
      imageResolutionSize = retainedValueSize(imageResolutions);
    }
    let rawBytes = header.rawBytes + imageResolutionSize.rawBytes + 2;
    let estimatedHeapBytes =
      header.estimatedHeapBytes +
      imageResolutionSize.estimatedHeapBytes +
      32 +
      live.blocks.length * 8;
    const countedBlocks = new Set<object>();
    for (const block of live.blocks) {
      if (countedBlocks.has(block)) continue;
      countedBlocks.add(block);
      const { size } = measureBlock(block);
      rawBytes += size.rawBytes;
      estimatedHeapBytes += size.estimatedHeapBytes;
    }
    return { rawBytes, estimatedHeapBytes };
  };

  return {
    updateImageWitnessSize(size): boolean {
      if (
        imageWitnessSize.rawBytes === size.rawBytes &&
        imageWitnessSize.estimatedHeapBytes === size.estimatedHeapBytes
      ) {
        return false;
      }
      imageWitnessSize = size;
      return true;
    },
    updateTurnTransferSize(size): boolean {
      if (
        turnTransferSize.rawBytes === size.rawBytes &&
        turnTransferSize.estimatedHeapBytes === size.estimatedHeapBytes
      )
        return false;
      turnTransferSize = size;
      return true;
    },
    updateRangeRecordCacheSize(size): boolean {
      if (
        rangeRecordCacheSize.rawBytes === size.rawBytes &&
        rangeRecordCacheSize.estimatedHeapBytes === size.estimatedHeapBytes
      ) {
        return false;
      }
      rangeRecordCacheSize = size;
      return true;
    },
    updateUnconfirmedColdWriteSize(size): boolean {
      if (
        unconfirmedColdWriteSize.rawBytes === size.rawBytes &&
        unconfirmedColdWriteSize.estimatedHeapBytes === size.estimatedHeapBytes
      ) {
        return false;
      }
      unconfirmedColdWriteSize = size;
      return true;
    },
    createPrivateStringSet(name, onChange): Set<string> {
      if (privateSetCounts.has(name)) {
        throw new Error(`private string set already registered: ${name}`);
      }
      privateSetCounts.set(name, 0);
      return new AccountedStringSet((value, delta, nextSize) => {
        const previousSize = nextSize - delta;
        const stringSize = retainedValueSize(value);
        const crossesEmptyBoundary =
          (delta === 1 && previousSize === 0) ||
          (delta === -1 && nextSize === 0);
        const rawDelta = stringSize.rawBytes + (crossesEmptyBoundary ? 2 : 1);
        const heapDelta =
          stringSize.estimatedHeapBytes +
          24 +
          (delta === 1 && previousSize === 0 ? 48 : 0) +
          (delta === -1 && nextSize === 0 ? 48 : 0);
        privateSetRawBytes += delta * rawDelta;
        privateSetEstimatedHeapBytes += delta * heapDelta;
        privateSetCounts.set(name, nextSize);
      }, onChange);
    },
    updateSummaryAssembly(assembly, published): boolean {
      if (assembly === null) {
        if (summaryAssembly === null) return false;
        summaryAssembly = null;
        publishedSummaries = null;
        summaryAssemblySize = { rawBytes: 0, estimatedHeapBytes: 0 };
        return true;
      }
      if (summaryAssembly === assembly && publishedSummaries === published) {
        return false;
      }
      summaryAssembly = assembly;
      publishedSummaries = published;
      // Both arrays remain reachable during a replacement. Charge the new
      // array, but not row objects that are already held by the published one.
      // Cached row sizes mean appending a chunk never re-encodes its prefix.
      const publishedRows = new Set(published);
      const seenRows = new Set<object>();
      let assemblyRawBytes = 2 + Math.max(0, assembly.length - 1);
      let assemblyHeapBytes = 32 + assembly.length * 8;
      for (const row of assembly) {
        let rowSize = summaryRowSizes.get(row);
        if (rowSize === undefined) {
          rowSize = retainedValueSize(row);
          summaryRowSizes.set(row, rowSize);
        }
        assemblyRawBytes += rowSize.rawBytes;
        if (seenRows.has(row)) continue;
        seenRows.add(row);
        if (!publishedRows.has(row)) {
          assemblyHeapBytes += rowSize.estimatedHeapBytes;
        }
      }
      summaryAssemblySize = {
        rawBytes: assemblyRawBytes,
        estimatedHeapBytes: assemblyHeapBytes,
      };
      return true;
    },
    update(state): boolean {
      let changed = false;
      for (const key of OWNED_STATE_KEYS) {
        const value = state[key];
        if (values.has(key) && Object.is(values.get(key), value)) continue;
        values.set(key, value);
        const previous = sizes.get(key);
        if (previous !== undefined) {
          rawBytes -= previous.rawBytes;
          estimatedHeapBytes -= previous.estimatedHeapBytes;
        }
        let next: RetainedValueSize = {
          rawBytes: 0,
          estimatedHeapBytes: 0,
        };
        if (
          key === "liveAssistantMessage" &&
          state.liveAssistantMessage !== null
        ) {
          next = measureLiveAssistant(state.liveAssistantMessage);
        } else if (typeof value === "object" && value !== null) {
          next = retainedValueSize(value);
        }
        sizes.set(key, next);
        rawBytes += next.rawBytes;
        estimatedHeapBytes += next.estimatedHeapBytes;
        changed = true;
      }
      return changed;
    },
    size: () => ({
      rawBytes:
        rawBytes +
        summaryAssemblySize.rawBytes +
        privateSetRawBytes +
        imageWitnessSize.rawBytes +
        turnTransferSize.rawBytes +
        rangeRecordCacheSize.rawBytes +
        unconfirmedColdWriteSize.rawBytes,
      estimatedHeapBytes:
        estimatedHeapBytes +
        summaryAssemblySize.estimatedHeapBytes +
        privateSetEstimatedHeapBytes +
        imageWitnessSize.estimatedHeapBytes +
        turnTransferSize.estimatedHeapBytes +
        rangeRecordCacheSize.estimatedHeapBytes +
        unconfirmedColdWriteSize.estimatedHeapBytes,
    }),
  };
}

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import type { WorktreeBinding } from "@traycer/protocol/host/worktree-schemas";
import { createImageResolutionUpdatedFrame } from "@traycer/protocol/host/agent/gui/subscribe";
import type { OpenMessage } from "@traycer/protocol/host/agent/gui/open-harness-wire";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";
import { BUDGET_PLANE_IDS } from "@traycer-clients/shared/replica-runtime";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { createChatSessionStore } from "@/stores/chats/chat-session-store";
import type {
  ChatSessionState,
  ChatSessionStoreHandle,
  LiveAssistantMessage,
} from "@/stores/chats/chat-session-store";
import { retainedValueSize } from "../retained-value-size";
import {
  getProcessMemoryRuntime,
  resetProcessMemoryRuntimeForTests,
} from "@/stores/replica-memory/process-memory-accountant";
import {
  CHAT_PRIVATE_STRING_SET_NAMES,
  CHAT_STATE_FIELD_ACCOUNTING,
  createChatOwnedStateAccount,
  noteLiveTextAppend,
} from "../chat-owned-state-account";

const EPIC_ID = "epic-chat-owned-state-account";
const CHAT_ID = "chat-owned-state-account";

// Every direct Map/Set allocation in chat-session-store.ts needs an ownership
// decision. This source census makes a future private collection fail a test
// until its accounting or exclusion is explained. The five durable ID ledgers
// use createPrivateStringSet instead and are tested by their charge behavior.
const PRIVATE_COLLECTION_DECISIONS = {
  liveChatSessionStores: "references live stores already charged per handle",
  handoffCaptureRoots:
    "temporary post-disposal custody until async draft handoff settles",
  surfaceVisibility: "one scalar per mounted surface in the fixed store charge",
  attendingSurfaces:
    "one id per mounted surface attending the chat; removed when it unmounts",
  composerRestoreTargets:
    "one resolver callback per mounted composer of the chat; removed when it unmounts",
  pendingResumedHandBacks:
    "resumed draft hand-backs awaiting composer or projection settlement; deleted as each settles",
  stagingRevisionByRestoredAction:
    "scalar sidecar bounded by outstanding restore actions",
  spokenWhileAway:
    "words said on a call while the chat was away, which the unsent store holds too; cleared by the next snapshot",
  passiveFollowDemands: "one retry ledger per reader until release or reset",
  passiveRetryTimers: "one timer handle per outstanding passive read",
  pictureTimers:
    "one timer per saved activity picture until replacement or expiry. On chat disposal clearPictureTimers cancels every timeout and clears the map",
  observedTurnWriteMarks:
    "one sequence number per turn written since the oldest outstanding read",
  observedInterviewSettlements:
    "one observation per message and block until body confirmation and older reads retire, cleared on epoch change",
  fencedInterviewProgress:
    "one progress map per fenced ordinal until its fence clears or row changes",
  progress:
    "interview evidence assembled for an outstanding read, a fenced row or a single body reconciliation",
  keepRequests:
    "temporary request IDs while a single snapshot preserves reads of unchanged rows",
  overlappingTurns: "temporary deduplication of turns overlapping a range",
  coveredTurns: "temporary coverage check for a single range",
  missing:
    "reply block IDs for one Focused handoff, released after comparing the records",
  seated:
    "block IDs of one stored turn while removing overlap with the live copy",
  sources: "temporary index of interview progress sources",
  positional: "temporary ordinal set for partial index rewrite detection",
  records: "temporary message IDs for the served body",
  joinedIds:
    "temporary IDs of joined messages rewritten since a single range request",
  byTurn: "temporary grouping of interview progress by turn",
  requestTurns: "temporary turn IDs for request reconciliation",
  recordTurns: "temporary message to turn lookup for fence reconciliation",
  writtenTurns: "temporary turn IDs for stale body detection",
  interviewFenceRows: "temporary ordinal set for merging interview fences",
  facts: "temporary interview evidence grouped for the incoming body",
  turnByMessageId: "temporary message to turn lookup for interview evidence",
  unconfirmedInterviewRows:
    "temporary ordinal set for snapshot proof withholding",
  openingReads:
    "opening range IDs retired on answer, adoption, the next opening or store release",
  hydrationRequestMarks: "at most eight outstanding range requests",
  noticesSuppressedAfterDispatch: "short timeout per in-flight refusal notice",
  stickySweptByAction:
    "bounded by in-flight actions; values reference recovery evidence",
  steersAwaitingAck:
    "one settings tuple and tile id per dispatched steer; retired by its ack, a refused dispatch, the reconnect sweep and disposal",
  taskIds: "temporary stop-all frame construction",
  next: "temporary copy of charged state collections",
  deliveredNoticeActionIds:
    "temporary copy of the charged delivery notice ledger",
  settledActionIds: "temporary snapshot reconciliation result",
  expired: "temporary IDs of chat draft restorations removed by reconciliation",
  hiddenQueueItemIds: "temporary queue projection",
  retargeted: "temporary failed-worktree display projection",
  byAction: "temporary draft handoff dedupe map",
  running: "temporary background-work projection",
  pending: "temporary interview projection",
  ADDRESS_OPEN_REFUSAL_CODES: "shared immutable set of two refusal codes",
  EMPTY_COLD_REWRITTEN_IDS: "shared immutable empty singleton",
  EMPTY_UNCONFIRMED_SEND_ACTION_IDS: "shared immutable empty singleton",
  NO_SWEPT_ACTION_IDS: "shared immutable empty singleton",
  unconfirmedSendTimers:
    "one timer handle per send dispatched in the last 30 seconds",
  opened: "temporary copy of a charged state collection",
  seen: "ephemeral local Set in appendDistinctOrdinals while deduplicating hydration-protected ordinals for one call; released on return",
  chargedRoundsByTurn:
    "temporary Map deduplicating per-request cold catch-up charges; at mint retained on HydrationRequestMark (steady-state cap of eight open ranges after eviction), and on range response released on return",
  incomingAssistantTurnIds:
    "ephemeral local Set indexing incoming assistant turn IDs during drainBufferedDeltasBeforeSeat; released on return",
  incomingMessageIds:
    "ephemeral local Set indexing incoming assistant message IDs during drainBufferedDeltasBeforeSeat; released on return",
  steers:
    "temporary Set returned by steerRowIdsForTurnInSpan and consumed during one span pass of knownFreshRowOrdinalsForTurn; released on return",
  unconfirmedColdMessages:
    "charged incrementally to ownedStateAccount via updateUnconfirmedColdWriteSize (keys, scalar metadata and pendingOrdinals); retired on post-write settlement, rebased hydrated-tail pruning or cap exhaustion (once no charged repair is in flight), and cleared on downgrade or disposal",
  unconfirmedColdTurns:
    "charged incrementally to ownedStateAccount via updateUnconfirmedColdWriteSize (keys, scalar metadata and pendingOrdinals); retired on post-write settlement, hydrated-tail pruning or cap exhaustion (once no charged repair is in flight), and cleared on downgrade or disposal",
  releasedDeliveryRestoreHoldIds:
    "at most one opening message ID per withdrawn delivery whose visible save-failure action took over; cleared on disposal",
} as const;

const IMAGE_WITNESS_COLLECTION_DECISIONS = {
  heldEvidence: 1, // Weak keys cannot hold a message after its transcript copy dies.
  resetFloors: 1, // Charged incrementally, including keys whose rows left the window.
  truncated: 1, // Bounded at 512 and charged incrementally.
  stamps: 3, // Per-copy metadata follows the transcript's retained image rows.
} as const;

function bindingWithLargePath(path: string): WorktreeBinding {
  return {
    entries: [
      {
        workspacePath: path,
        mode: "worktree",
        repoIdentifier: { owner: "acme", repo: "accounting-test" },
        worktreePath: `${path}/worktree`,
        branch: "feature/accounting-test",
        isPrimary: true,
        isImported: false,
        setupState: "succeeded",
        setupTerminalSessionId: null,
        setupExitCode: 0,
        setupFailedAt: null,
        createdAt: 1,
        ownedSubmodules: [],
      },
    ],
  };
}

function openStore() {
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-owned-state-test",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: null,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: () => ({
      sendAction: () => undefined,
      sameTurnSteeringProtocolSupported: () => true,
      draftBlobBridgeSupported: () => true,
      requestTranscriptRange: () => undefined,
      requestResnapshot: () => undefined,
      heldRecordsLine: () => null,
      close: () => undefined,
    }),
  });
}

function chatWindowUsage(): {
  readonly settledBytes: number;
  readonly holders: number;
} {
  const plane = getProcessMemoryRuntime()
    .accountant.snapshot()
    .planes.find((item) => item.planeId === BUDGET_PLANE_IDS.chatWindows);
  if (plane === undefined) {
    throw new Error("chat-windows plane was not registered");
  }
  return { settledBytes: plane.settledBytes, holders: plane.holderCount };
}

function openStoreWithCallbacks(): {
  readonly handle: ChatSessionStoreHandle;
  readonly callbacks: ChatStreamCallbacks;
} {
  const callbackBox: { current: ChatStreamCallbacks | null } = {
    current: null,
  };
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-owned-state-test",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: null,
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      callbackBox.current = nextCallbacks;
      return {
        sendAction: () => undefined,
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  if (callbackBox.current === null) throw new Error("missing stream callbacks");
  return { handle, callbacks: callbackBox.current };
}

function coldWritesSnapshot(input: {
  readonly epoch: number;
  readonly indexRevision: number | null;
  readonly rowCount: number;
  readonly tailFromOrdinal: number;
  readonly tailMessages: readonly OpenMessage[];
}): Parameters<ChatStreamCallbacks["onWindowedSnapshot"]>[0] {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    snapshot: {
      chat: {
        id: CHAT_ID,
        parentId: null,
        userId: "owner-1",
        hostId: "host-owned-state-test",
        title: "Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: null,
        archivedAt: null,
        activeSessionChain: null,
        claudePendingWakes: [],
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: "owner-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 0,
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
      transcriptEpoch: input.epoch,
      rowCount: input.rowCount,
      indexRevision: input.indexRevision,
      tail: {
        fromOrdinal: input.tailFromOrdinal,
        messages: [...input.tailMessages],
        events: [],
      },
      derived: {
        latestAssistantUsage: null,
        pinnedTodo: null,
        pinnedTaskTodoItems: [],
        latestForkableAssistantMessageId: null,
        restorableSetupInterruption: null,
        interviewAnswerability: [],
        latestAssistantAuthFailureTurnKey: null,
        setupCardWindows: [],
      },
    },
  };
}

beforeEach(() => {
  resetProcessMemoryRuntimeForTests();
});

afterEach(() => {
  resetProcessMemoryRuntimeForTests();
});

describe("chat owned-state memory accounting", () => {
  it("classifies every collection allocated by the retained image witness sidecar", () => {
    const path = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../chats/image-witness-store.ts",
    );
    const tree = ts.createSourceFile(
      path,
      readFileSync(path, "utf8"),
      ts.ScriptTarget.Latest,
      true,
    );
    const allocations = new Map<string, number>();
    const visit = (node: ts.Node): void => {
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        ["Map", "Set", "WeakMap", "WeakSet"].includes(node.expression.text)
      ) {
        const parent = node.parent;
        let owner: string | null = null;
        if (ts.isVariableDeclaration(parent) && ts.isIdentifier(parent.name)) {
          owner = parent.name.text;
        } else if (
          ts.isPropertyAssignment(parent) &&
          ts.isIdentifier(parent.name)
        ) {
          owner = parent.name.text;
        }
        expect(owner).not.toBeNull();
        if (owner !== null) {
          allocations.set(owner, (allocations.get(owner) ?? 0) + 1);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
    expect(Object.fromEntries(allocations)).toEqual(
      IMAGE_WITNESS_COLLECTION_DECISIONS,
    );
  });

  it("has an explicit decision for each private Map or Set in the chat store", () => {
    const path = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../chats/chat-session-store.ts",
    );
    const source = readFileSync(path, "utf8");
    const tree = ts.createSourceFile(
      path,
      source,
      ts.ScriptTarget.Latest,
      true,
    );
    const namedCollections = new Set<string>();
    const accountedPrivateSets = new Set<string>();
    const visit = (node: ts.Node): void => {
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.initializer !== undefined &&
        ts.isNewExpression(node.initializer) &&
        ts.isIdentifier(node.initializer.expression) &&
        (node.initializer.expression.text === "Map" ||
          node.initializer.expression.text === "Set")
      ) {
        namedCollections.add(node.name.text);
      }
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "createPrivateStringSet" &&
        node.arguments.length > 0 &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        accountedPrivateSets.add(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    };
    visit(tree);
    expect(Array.from(namedCollections).sort()).toEqual(
      Object.keys(PRIVATE_COLLECTION_DECISIONS).sort(),
    );
    expect(Array.from(accountedPrivateSets).sort()).toEqual(
      [...CHAT_PRIVATE_STRING_SET_NAMES].sort(),
    );
  });

  it("classifies every data field the real store publishes", () => {
    const handle = openStore();
    try {
      const dataKeys = Object.entries(handle.store.getState())
        .filter(([, value]) => typeof value !== "function")
        .map(([key]) => key)
        .sort();
      expect(Object.keys(CHAT_STATE_FIELD_ACCOUNTING).sort()).toEqual(dataKeys);
      for (const classification of Object.values(CHAT_STATE_FIELD_ACCOUNTING)) {
        expect(classification === true || classification.length > 0).toBe(true);
      }
    } finally {
      handle.dispose();
    }
  });

  it("charges private string ledgers incrementally and releases deleted entries", () => {
    const account = createChatOwnedStateAccount();
    const changed = vi.fn();
    const ledger = account.createPrivateStringSet(
      "watchedMessageDeliveryIds",
      changed,
    );
    const before = account.size();
    ledger.add("first-message");
    const first = account.size();
    expect(first.estimatedHeapBytes).toBeGreaterThan(before.estimatedHeapBytes);
    ledger.add("first-message");
    expect(account.size()).toEqual(first);
    expect(changed).toHaveBeenCalledTimes(1);

    ledger.add("second-message");
    expect(account.size().estimatedHeapBytes).toBeGreaterThan(
      first.estimatedHeapBytes,
    );
    ledger.delete("first-message");
    ledger.delete("second-message");
    expect(account.size()).toEqual(before);
  });

  it("settles handle-owned toast and restore ledgers without a store write", () => {
    const handle = openStore();
    try {
      const baseline = chatWindowUsage().settledBytes;
      handle.deliveredNotices.retainedClientActionIds.add("last-copy-action");
      const afterNotice = chatWindowUsage().settledBytes;
      expect(afterNotice).toBeGreaterThan(baseline);

      handle.deliveredRestoreCompletionKeys.add("restore-completion");
      expect(chatWindowUsage().settledBytes).toBeGreaterThan(afterNotice);
      handle.deliveredRestoreCompletionKeys.delete("restore-completion");
      expect(chatWindowUsage().settledBytes).toBe(afterNotice);
    } finally {
      handle.dispose();
    }
  });

  it("charges unconfirmed cold writes incrementally and releases them when pruned", () => {
    const account = createChatOwnedStateAccount();
    const emptySize = account.size();
    expect(
      account.updateUnconfirmedColdWriteSize({
        rawBytes: 64,
        estimatedHeapBytes: 128,
      }),
    ).toBe(true);
    expect(account.size()).toEqual({
      rawBytes: emptySize.rawBytes + 64,
      estimatedHeapBytes: emptySize.estimatedHeapBytes + 128,
    });
    expect(
      account.updateUnconfirmedColdWriteSize({
        rawBytes: 0,
        estimatedHeapBytes: 0,
      }),
    ).toBe(true);
    expect(account.size()).toEqual(emptySize);

    const { handle, callbacks } = openStoreWithCallbacks();
    const userRow: OpenMessage = {
      role: "user",
      messageId: "u-0",
      sender: { type: "user", userId: "owner-1" },
      message: {
        kind: "user",
        content: {
          type: "doc",
          content: [
            { type: "paragraph", content: [{ type: "text", text: "hi" }] },
          ],
        },
        browserAnnotations: [],
      },
      timestamp: 1,
      sessionAnchor: null,
    };
    const imageResolution = {
      source: "chart.png",
      canonicalSource: "chart.png",
      state: "resolved" as const,
      attachmentHash: "cold-image-hash",
      mediaType: "image/png" as const,
      width: null,
      height: null,
    };
    try {
      callbacks.onWindowedSnapshot(
        coldWritesSnapshot({
          epoch: 1,
          indexRevision: 1,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userRow],
        }),
      );
      const hydratedBaseline = chatWindowUsage().settledBytes;

      callbacks.onWindowedSnapshot(
        coldWritesSnapshot({
          epoch: 2,
          indexRevision: null,
          rowCount: 11,
          tailFromOrdinal: 11,
          tailMessages: [],
        }),
      );
      const omittedBaseline = chatWindowUsage().settledBytes;
      for (let index = 0; index < 10; index += 1) {
        callbacks.onBlockDelta({
          kind: "blockDelta",
          hasBinaryPayload: false,
          epicId: EPIC_ID,
          chatId: CHAT_ID,
          event: {
            type: "turn.completed",
            blockId: `turn-absent-${index}`,
            timestamp: 12 + index,
            turnId: `t-absent-${index}`,
          },
        });
      }
      callbacks.onWindowedSnapshot(
        coldWritesSnapshot({
          epoch: 2,
          indexRevision: null,
          rowCount: 11,
          tailFromOrdinal: 11,
          tailMessages: [],
        }),
      );
      const afterColdTurns = chatWindowUsage().settledBytes;
      expect(afterColdTurns).toBeGreaterThan(omittedBaseline);

      for (let index = 0; index < 10; index += 1) {
        callbacks.onBlockDelta(
          createImageResolutionUpdatedFrame({
            epicId: EPIC_ID,
            chatId: CHAT_ID,
            event: {
              type: "image_resolution.updated",
              blockId: `assistant-absent-${index}`,
              messageId: `assistant-absent-${index}`,
              timestamp: 100 + index,
              turnId: `t-absent-${index}`,
              entry: imageResolution,
            },
          }),
        );
      }
      callbacks.onWindowedSnapshot(
        coldWritesSnapshot({
          epoch: 2,
          indexRevision: null,
          rowCount: 11,
          tailFromOrdinal: 11,
          tailMessages: [],
        }),
      );
      callbacks.onWindowedSnapshot(
        coldWritesSnapshot({
          epoch: 2,
          indexRevision: null,
          rowCount: 11,
          tailFromOrdinal: 11,
          tailMessages: [],
        }),
      );
      const afterColdMessages = chatWindowUsage().settledBytes;
      expect(afterColdMessages).toBeGreaterThan(afterColdTurns);

      callbacks.onWindowedSnapshot(
        coldWritesSnapshot({
          epoch: 3,
          indexRevision: 1,
          rowCount: 1,
          tailFromOrdinal: 0,
          tailMessages: [userRow],
        }),
      );
      expect(chatWindowUsage().settledBytes).toBe(hydratedBaseline);
    } finally {
      handle.dispose();
    }
  });

  it("counts an unpublished summary generation without encoding its unchanged prefix", () => {
    const handle = openStore();
    const account = createChatOwnedStateAccount();
    const initial = handle.store.getState();
    const summary = (
      filePath: string,
    ): ChatSessionState["accumulatedFileChangeSummaries"][number] => ({
      filePath,
      operation: "edit",
      diffSource: "snapshot",
      reason: "snapshot",
      undoable: true,
      hasContents: true,
      digest: `digest-${filePath}`,
      counts: { additions: 1, deletions: 0 },
    });
    const first = summary(`first-${"x".repeat(100_000)}`);
    const second = summary("second.ts");
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      account.update(initial);
      const baseline = account.size();
      expect(account.updateSummaryAssembly([first], [])).toBe(true);
      const firstSize = account.size();
      expect(firstSize.estimatedHeapBytes).toBeGreaterThan(
        baseline.estimatedHeapBytes,
      );

      encode.mockClear();
      expect(account.updateSummaryAssembly([first, second], [])).toBe(true);
      expect(account.size().estimatedHeapBytes).toBeGreaterThan(
        firstSize.estimatedHeapBytes,
      );
      expect(
        encode.mock.calls.some(
          ([value]) =>
            typeof value === "string" && value.includes(first.filePath),
        ),
      ).toBe(false);

      expect(account.updateSummaryAssembly(null, [])).toBe(true);
      expect(account.size()).toEqual(baseline);
      account.update({ ...initial, accumulatedFileChangeSummaries: [first] });
      const publishedSize = account.size();
      account.updateSummaryAssembly([first, second], [first]);
      expect(
        account.size().estimatedHeapBytes - publishedSize.estimatedHeapBytes,
      ).toBe(32 + 2 * 8 + retainedValueSize(second).estimatedHeapBytes);
    } finally {
      encode.mockRestore();
      handle.dispose();
    }
  });

  it("measures changed non-transcript state and skips identical references", () => {
    const handle = openStore();
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      const account = createChatOwnedStateAccount();
      const initial = handle.store.getState();
      expect(account.update(initial)).toBe(true);

      const next = {
        ...initial,
        worktreeBinding: bindingWithLargePath(`/work/${"segment/".repeat(40)}`),
      };
      expect(account.update(next)).toBe(true);
      expect(account.size().rawBytes).toBeGreaterThan(0);
      expect(account.size().estimatedHeapBytes).toBeGreaterThan(0);

      encode.mockClear();
      expect(account.update(next)).toBe(false);
      expect(encode).not.toHaveBeenCalled();
    } finally {
      encode.mockRestore();
      handle.dispose();
    }
  });

  it("charges a paths-only missing-worktree update", () => {
    const handle = openStore();
    const account = createChatOwnedStateAccount();
    try {
      const initial = handle.store.getState();
      expect(account.update(initial)).toBe(true);
      const baseline = account.size();
      const paths = ["/workspace/missing-repo", "/workspace/another-repo"];

      expect(account.update({ ...initial, missingWorktreePaths: paths })).toBe(
        true,
      );
      const expectedPathDelta = retainedValueSize(paths);
      const previousPathSize = retainedValueSize(initial.missingWorktreePaths);
      expect(account.size()).toEqual({
        rawBytes:
          baseline.rawBytes +
          expectedPathDelta.rawBytes -
          previousPathSize.rawBytes,
        estimatedHeapBytes:
          baseline.estimatedHeapBytes +
          expectedPathDelta.estimatedHeapBytes -
          previousPathSize.estimatedHeapBytes,
      });
    } finally {
      handle.dispose();
    }
  });

  it("reuses the measured block while live assistant metadata streams", () => {
    const handle = openStore();
    const account = createChatOwnedStateAccount();
    const initial = handle.store.getState();
    const block = {
      type: "text",
      blockId: "large-live-block",
      status: "streaming",
      timestamp: 1,
      text: "x".repeat(1024 * 1024),
      providerNotice: null,
    } as const;
    const live: LiveAssistantMessage = {
      turnId: "turn-live-cache",
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [block],
      startedAt: 1,
      blocksVersion: 1,
      imageResolutions: [],
      imageResolutionsVersion: 0,
      timestamp: 1,
      reasoningEffort: null,
      serviceTier: null,
    };
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      account.update({ ...initial, liveAssistantMessage: live });
      encode.mockClear();
      for (let update = 2; update < 32; update += 1) {
        account.update({
          ...initial,
          liveAssistantMessage: { ...live, blocksVersion: update },
        });
      }
      const largePayloadEncodes = encode.mock.calls.filter(
        ([value]) => typeof value === "string" && value.length >= 1024 * 1024,
      );
      expect(largePayloadEncodes).toHaveLength(0);
    } finally {
      encode.mockRestore();
      handle.dispose();
    }
  });

  it("accounts growing text deltas without re-encoding the accumulated live text", () => {
    const handle = openStore();
    const account = createChatOwnedStateAccount();
    const initial = handle.store.getState();
    const startingText = "x".repeat(1024 * 1024);
    const block = {
      type: "text",
      blockId: "growing-live-text",
      status: "streaming",
      timestamp: 1,
      text: startingText,
      providerNotice: null,
    } as const;
    const live: LiveAssistantMessage = {
      turnId: "turn-live-deltas",
      sender: {
        type: "agent",
        harnessId: "codex",
        agentId: "codex",
        displayName: "Codex",
        reply: { expectsReply: false },
        inReplyTo: null,
      },
      blocks: [block],
      startedAt: 1,
      blocksVersion: 1,
      imageResolutions: [],
      imageResolutionsVersion: 0,
      timestamp: 1,
      reasoningEffort: null,
      serviceTier: null,
    };
    account.update({ ...initial, liveAssistantMessage: live });
    const initialSize = account.size().estimatedHeapBytes;
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      let text = startingText;
      let previousBlocks: readonly (typeof block)[] = [block];
      let finalLive = live;
      for (let version = 2; version <= 31; version += 1) {
        text += "x";
        const nextBlocks = [{ ...block, text }];
        noteLiveTextAppend(previousBlocks, nextBlocks, block.blockId, "x");
        finalLive = {
          ...live,
          blocksVersion: version,
          blocks: nextBlocks,
        };
        account.update({
          ...initial,
          liveAssistantMessage: finalLive,
        });
        previousBlocks = nextBlocks;
      }
      expect(account.size().estimatedHeapBytes).toBeGreaterThan(initialSize);
      const encodedCharacters = encode.mock.calls.reduce(
        (total, [value]) =>
          total + (typeof value === "string" ? value.length : 0),
        0,
      );
      expect(encodedCharacters).toBeLessThan(20_000);

      encode.mockClear();
      const fullMeasure = createChatOwnedStateAccount();
      fullMeasure.update({ ...initial, liveAssistantMessage: finalLive });
      expect(account.size()).toEqual(fullMeasure.size());
    } finally {
      encode.mockRestore();
      handle.dispose();
    }
  });

  it("adds non-transcript state to the chat holder and releases it on disposal", () => {
    const handle = openStore();
    const runtime = getProcessMemoryRuntime();
    const baselineUsage = chatWindowUsage();
    const baselineRaw = runtime.chatWindows.rawOwnedStateBytes();
    const baselineEstimated =
      runtime.chatWindows.estimatedOwnedStateHeapBytes();
    try {
      handle.store.setState({
        worktreeBinding: bindingWithLargePath(
          `/work/${"retained-path/".repeat(80)}`,
        ),
      });

      const retainedUsage = chatWindowUsage();
      expect(runtime.chatWindows.rawOwnedStateBytes()).toBeGreaterThan(
        baselineRaw,
      );
      expect(
        runtime.chatWindows.estimatedOwnedStateHeapBytes(),
      ).toBeGreaterThan(baselineEstimated);
      expect(retainedUsage.settledBytes).toBeGreaterThan(
        baselineUsage.settledBytes,
      );
    } finally {
      handle.dispose();
    }

    expect(runtime.chatWindows.rawOwnedStateBytes()).toBe(0);
    expect(runtime.chatWindows.estimatedOwnedStateHeapBytes()).toBe(0);
    expect(chatWindowUsage().settledBytes).toBeLessThan(
      baselineUsage.settledBytes,
    );
    expect(chatWindowUsage().holders).toBe(0);
  });
});

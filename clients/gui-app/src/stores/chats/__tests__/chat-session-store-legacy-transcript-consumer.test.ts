import { describe, expect, it } from "vitest";
import type { SchemaVersion } from "@traycer/protocol/framework/versioned-stream-rpc";
import type { HostStreamRpcRegistry } from "@traycer/protocol/host/registry";
import {
  ChatStreamClient,
  type ChatStreamCallbacks,
} from "@traycer-clients/shared/host-transport/chat-stream-client";
import type {
  IStreamClient,
  StreamParamsProvider,
} from "@traycer-clients/shared/host-transport/i-stream-client";
import type { ParamsOf } from "@traycer-clients/shared/host-transport/ws-stream-client";
import type {
  IStreamSession,
  ServerFrameHandler,
  StatusChangeHandler,
  StreamCloseReason,
  StreamFrameEnvelope,
} from "@traycer-clients/shared/host-transport/i-stream-session";
import {
  BUDGET_PLANE_IDS,
  type PlaneUsage,
} from "@traycer-clients/shared/replica-runtime";
import {
  createChatSessionStore,
  type ChatSessionState,
  type ChatSessionStoreHandle,
} from "@/stores/chats/chat-session-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import {
  getProcessMemoryRuntime,
  type ProcessMemoryRuntime,
} from "@/stores/replica-memory/process-memory-accountant";
import { CHAT_WINDOWS_SOFT_LIMIT_BYTES } from "@/stores/replica-memory/budget-limits";
import {
  CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES,
  CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES,
  chatHolderId,
  chatWholeSetSliceBytes,
  legacyTranscriptResidencyBytes,
  type ChatWholeSetSlices,
} from "@/stores/replica-memory/chat-window-budget";
import { createChatOwnedStateAccount } from "@/stores/replica-memory/chat-owned-state-account";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";

/**
 * Drives `chat.subscribe@1.8` -> `1.0-1.7` downgrade through a real
 * `ChatStreamClient` and `createLegacyChatTranscriptAdapter()` over raw wire
 * envelopes rather than calling `callbacks.onSnapshot(...)` directly.
 *
 * `capturedLegacySnapshotEnvelope()` is a verbatim `1.7` wire frame captured
 * from `traycer-host/src/domain/chat/__tests__/chat-windowed-emit.test.ts`
 * ("fans a broadcast out as a FULL snapshot", `legacySnapshots.at(-1)`),
 * frozen here because OSS cannot import `@traycer/host`. The `1.8` priming
 * snapshot has no host capture and is a plain schema-shaped fixture.
 */

// ─── A fake wire session that lets a REAL ChatStreamClient parse real bytes ─

class FakeChatWireSession implements IStreamSession {
  private serverFrameHandler: ServerFrameHandler | null = null;
  private statusChangeHandler: StatusChangeHandler | null = null;
  negotiatedVersion: SchemaVersion | null = null;

  sendClientFrame(
    _envelope: StreamFrameEnvelope,
    _binaryPayload: Uint8Array | null,
  ): void {
    return;
  }

  onServerFrame(handler: ServerFrameHandler): void {
    this.serverFrameHandler = handler;
  }

  onStatusChange(handler: StatusChangeHandler): void {
    this.statusChangeHandler = handler;
  }

  hasSentOpenRequest(): boolean {
    return false;
  }
  requestReconnect(): void {
    // No-op: this harness drives reconnection by mutating
    // `negotiatedVersion` directly, mirroring a real renegotiated session.
  }

  getNegotiatedSchemaVersion(): SchemaVersion | null {
    return this.negotiatedVersion;
  }

  close(): void {
    this.statusChangeHandler?.("closed", { kind: "caller" }, null, null);
  }

  fireServerFrame(envelope: StreamFrameEnvelope): void {
    if (this.serverFrameHandler === null) {
      throw new Error("Expected ChatStreamClient to have installed a handler");
    }
    this.serverFrameHandler(envelope, null);
  }

  emitStatus(
    status: "connecting" | "open" | "reconnecting" | "closed",
    reason: StreamCloseReason | null,
  ): void {
    this.statusChangeHandler?.(status, reason, null, null);
  }
}

class FakeChatStreamRpcClient implements IStreamClient<HostStreamRpcRegistry> {
  constructor(private readonly session: FakeChatWireSession) {}

  subscribe<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
    _params: ParamsOf<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return this.session;
  }

  // The path `ChatStreamClient` opens through: it re-reads its
  // skeleton-resume claim on every wire subscribe.
  subscribeWithParamsProvider<
    Method extends keyof HostStreamRpcRegistry & string,
  >(
    _method: Method,
    _paramsProvider: StreamParamsProvider<HostStreamRpcRegistry, Method>,
  ): IStreamSession {
    return this.session;
  }

  getMethodSchemaVersion<Method extends keyof HostStreamRpcRegistry & string>(
    _method: Method,
  ): SchemaVersion | null {
    return this.session.getNegotiatedSchemaVersion();
  }
}

const EPIC_ID = "epic-windowed-emit";
const CHAT_ID = "chat-windowed-emit";

const WINDOWED_VERSION: SchemaVersion = { major: 1, minor: 8 };
const LEGACY_VERSION: SchemaVersion = { major: 1, minor: 7 };

interface ConsumerHarness {
  readonly handle: ChatSessionStoreHandle;
  readonly session: FakeChatWireSession;
}

function createConsumerHarness(): ConsumerHarness {
  const session = new FakeChatWireSession();
  session.negotiatedVersion = WINDOWED_VERSION;
  const client = new FakeChatStreamRpcClient(session);
  const captured: { chatStreamClient: ChatStreamClient | null } = {
    chatStreamClient: null,
  };

  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-1",
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    userId: "owner-1",
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (
      epicId: string,
      chatId: string,
      callbacks: ChatStreamCallbacks,
    ) => {
      const streamClient = new ChatStreamClient({
        wsStreamClient: client,
        epicId,
        chatId,
        expected: null,
        expectationChecked: false,
        onExpectationChecked: () => undefined,
        callbacks,
      });
      captured.chatStreamClient = streamClient;
      return {
        sendAction: (frame) => streamClient.sendAction(frame),
        sameTurnSteeringProtocolSupported: () =>
          streamClient.sameTurnSteeringProtocolSupported(),
        draftBlobBridgeSupported: () => streamClient.draftBlobBridgeSupported(),
        requestTranscriptRange: (request) =>
          streamClient.requestTranscriptRange(request),
        requestResnapshot: () => streamClient.requestResnapshot(),
        heldRecordsLine: () => null,
        interviewSettlementActionsProtocolSupported: () =>
          streamClient.interviewSettlementActionsProtocolSupported(),
        close: () => streamClient.close(),
      };
    },
  });

  if (captured.chatStreamClient === null) {
    throw new Error("Expected the store to construct a ChatStreamClient");
  }
  return { handle, session };
}

/** Synthetic 1.8 snapshot with a populated tail to prime windowed state. */
function windowedSnapshotEnvelope(): StreamFrameEnvelope {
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
        hostId: "host-1",
        title: "Windowed emit",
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
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChangeCount: 1,
      managedCommands: [],
      heldUpdates: [],
      transcriptEpoch: 1,
      rowCount: 40,
      indexRevision: 1,
      tail: {
        fromOrdinal: 20,
        messages: [
          {
            role: "user",
            messageId: "tail-message",
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "tail" }],
                  },
                ],
              },
              browserAnnotations: [],
            },
            timestamp: 20,
            sessionAnchor: null,
          },
        ],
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

/** Non-default windowed aux state that the legacy transition must clear. */
function accumulatedChangesEnvelope(): StreamFrameEnvelope {
  return {
    kind: "accumulatedChanges",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    chunk: {
      epoch: 1,
      fromIndex: 0,
      generation: 1,
      summaries: [
        {
          filePath: "src/primed.ts",
          operation: "edit",
          diffSource: "snapshot",
          reason: "snapshot",
          undoable: true,
          hasContents: true,
          digest: "captured-transition-primer",
          counts: { additions: 1, deletions: 0 },
        },
      ],
      isFinal: true,
    },
  };
}

function capturedLegacySnapshotEnvelope(): StreamFrameEnvelope {
  return {
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "epic-windowed-emit",
    chatId: "chat-windowed-emit",
    snapshot: {
      chat: {
        parentId: null,
        id: "chat-windowed-emit",
        userId: "owner-1",
        hostId: "host-1",
        title: "Windowed emit",
        createdAt: 1000,
        updatedAt: 1787993069475,
        isTitleEditedByUser: false,
        settings: {
          ultracode: false,
          harnessId: "claude",
          model: "test-model",
          permissionMode: "full_access",
          reasoningEffort: null,
          serviceTier: null,
          agentMode: "epic",
          profileId: null,
        },
        activeSessionChain: {
          harnessId: "claude",
          sessionId: "session-1",
          sessionWorkspaceSnapshot: {
            workspaceKind: "session-snapshot",
            primaryWorkspace: "/tmp/project",
            secondaryWorkspaces: ["/tmp/traycer-home"],
          },
          coveredUntilMessageId: null,
          profileId: null,
        },
        claudePendingWakes: [],
        messages: [
          {
            role: "user",
            messageId: "message-1",
            sender: { type: "user", userId: "owner-1" },
            message: {
              kind: "user",
              content: {
                type: "doc",
                content: [
                  {
                    type: "paragraph",
                    content: [{ type: "text", text: "hello" }],
                  },
                ],
              },
              browserAnnotations: [],
            },
            timestamp: 1787993069465,
            sessionAnchor: null,
          },
          {
            imageResolutions: [],
            role: "assistant",
            messageId: "995fb49c-8f9d-4252-b1fd-5258a3d2fe10",
            sender: {
              type: "agent",
              harnessId: "claude",
              agentId: "test-model",
              displayName: "test-model",
              reply: { expectsReply: false },
              inReplyTo: null,
            },
            blocks: [
              {
                type: "text",
                blockId: "block-1",
                status: "completed",
                timestamp: 2003,
                text: "ok",
                providerNotice: null,
              },
            ],
            startedAt: 1787993069468,
            blocksVersion: 2,
            timestamp: 1787993069475,
            turnId: "turn-1",
            usage: null,
            reasoningEffort: null,
            serviceTier: null,
          },
        ],
        events: [
          {
            eventId: "f321df26-d6b2-47d4-b85c-2678f1c44b70",
            type: "send.accepted",
            timestamp: 1787993069466,
            clientActionId: "send-1",
            actor: { type: "user", userId: "owner-1" },
            message: "Message accepted.",
            turnId: null,
            messageId: "message-1",
            queueItemId: null,
            approvalId: null,
            blockId: null,
            severity: "info",
            metadata: null,
          },
          {
            eventId: "7c22ee6e-1e5f-4bab-bbb3-9e5bfc9e9db1",
            type: "turn.started",
            timestamp: 1787993069472,
            clientActionId: null,
            actor: null,
            message: "Turn started.",
            turnId: "turn-1",
            messageId: "message-1",
            queueItemId: null,
            approvalId: null,
            blockId: null,
            severity: "info",
            metadata: null,
          },
          {
            eventId: "403534a2-a463-409e-be35-1f15f76e565e",
            type: "turn.completed",
            timestamp: 1787993069474,
            clientActionId: null,
            actor: null,
            message: "Turn completed.",
            turnId: "turn-1",
            messageId: "message-1",
            queueItemId: null,
            approvalId: null,
            blockId: null,
            severity: "info",
            metadata: null,
          },
        ],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: "owner-1", canAct: true },
      queue: { status: "idle", items: [] },
      runStatus: "idle",
      activeTurn: null,
      pendingApprovals: [],
      pendingInterviews: [],
      worktreeBinding: {
        entries: [
          {
            workspacePath: "/tmp/project",
            mode: "local",
            repoIdentifier: null,
            worktreePath: null,
            branch: null,
            isPrimary: true,
            isImported: false,
            setupState: "not_required",
            setupTerminalSessionId: null,
            setupExitCode: null,
            setupFailedAt: null,
            createdAt: 1,
            ownedSubmodules: [],
          },
        ],
      },
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      backgroundItems: [],
      managedCommands: [],
      heldUpdates: [],
      turnInProgress: false,
    },
  };
}

/**
 * A turn SETTLING, carrying a background-item set the snapshot did not have.
 *
 * `runStatus: "idle"` with `activeTurn: null` is the shape
 * `turnSettledFromStatus` reads as "the turn is over" on a host that omits
 * `turnInProgress`, which is the moment the completed turn's real size first
 * exists - streaming growth is under-read on purpose while deltas buffer.
 */
function turnSettledWithBackgroundItemsEnvelope(): StreamFrameEnvelope {
  return {
    kind: "turnStateChanged",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    runStatus: "idle",
    activeTurn: null,
    backgroundItems: [
      {
        taskId: "task-settled-1",
        kind: "command",
        title:
          "a background command whose title is long enough to move the charge",
        blockId: "tool-settled-1",
        parentTaskId: null,
        scheduledFor: null,
        individualStopUnavailable: null,
      },
      {
        taskId: "task-settled-2",
        kind: "command",
        title:
          "a second one, so the delta is not a single-item rounding artefact",
        blockId: "tool-settled-2",
        parentTaskId: null,
        scheduledFor: null,
        individualStopUnavailable: null,
      },
    ],
  };
}

/** A stale `range` answer for the coordinate space the downgrade abandoned. */
function strandedRangeEnvelope(): StreamFrameEnvelope {
  return {
    kind: "range",
    hasBinaryPayload: false,
    epicId: EPIC_ID,
    chatId: CHAT_ID,
    range: {
      requestId: "straggler",
      epoch: 1,
      fromOrdinal: 10,
      rowIds: ["row-10", "row-11"],
      messages: [],
      events: [],
      rowContext: {},
      reachedStart: false,
      reachedEnd: false,
    },
  };
}

describe("chat-session-store - real windowed -> legacy transcript downgrade", () => {
  it("atomically replaces windowed state with the captured legacy transcript, in one notification", () => {
    const harness = createConsumerHarness();
    try {
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(windowedSnapshotEnvelope());
      harness.session.fireServerFrame(accumulatedChangesEnvelope());
      harness.handle.store.getState().holdJumpTranscriptOrdinal(10);

      const primed = harness.handle.store.getState();
      expect(primed.transcriptWindow.rowCount).toBe(40);
      expect(primed.transcriptDerived).not.toBeNull();
      expect(primed.accumulatedFileChangeCount).toBe(1);
      expect(primed.accumulatedFileChangeSummaries).toHaveLength(1);
      expect(primed.accumulatedSummaryGenerationSeated).toBe(true);
      expect(primed.heldJumpOrdinals).toEqual([10]);
      expect(primed.messages.map((message) => message.messageId)).toEqual([
        "tail-message",
      ]);

      // Subscribe after status changes so notifications count only the swap.
      harness.session.emitStatus("reconnecting", null);
      harness.session.negotiatedVersion = LEGACY_VERSION;
      harness.session.emitStatus("open", null);
      let notifications = 0;
      const unsubscribe = harness.handle.store.subscribe(() => {
        notifications += 1;
      });
      harness.session.fireServerFrame(capturedLegacySnapshotEnvelope());
      unsubscribe();

      // Window clear and legacy transcript publish in a single set().
      expect(notifications).toBe(1);

      const afterDowngrade = harness.handle.store.getState();
      expect(afterDowngrade.transcriptWindow.rowCount).toBe(0);
      expect(afterDowngrade.transcriptDerived).toBeNull();
      expect(afterDowngrade.accumulatedFileChangeCount).toBe(0);
      expect(afterDowngrade.heldJumpOrdinals).toEqual([10]);
      expect(afterDowngrade.accumulatedFileChangeSummaries).toEqual([]);
      expect(afterDowngrade.accumulatedSummaryGenerationSeated).toBe(false);
      expect(
        afterDowngrade.messages.map((message) => message.messageId),
      ).toEqual(["message-1", "995fb49c-8f9d-4252-b1fd-5258a3d2fe10"]);
      expect(JSON.stringify(afterDowngrade.messages)).toContain("hello");
      expect(JSON.stringify(afterDowngrade.messages)).toContain("ok");
      expect(afterDowngrade.events.map((event) => event.type)).toEqual([
        "send.accepted",
        "turn.started",
        "turn.completed",
      ]);
    } finally {
      harness.handle.dispose();
    }
  });

  it("resets Find demand while an owned jump hold remains on the same windowed -> legacy downgrade", () => {
    const harness = createConsumerHarness();
    try {
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(windowedSnapshotEnvelope());
      harness.session.fireServerFrame(accumulatedChangesEnvelope());
      harness.handle.store.getState().holdJumpTranscriptOrdinal(10);
      harness.handle.store.getState().requestFindReadOrdinal(15);

      const primed = harness.handle.store.getState();
      expect(primed.heldJumpOrdinals).toEqual([10]);
      expect(primed.findReadOrdinal).toBe(15);

      harness.session.emitStatus("reconnecting", null);
      harness.session.negotiatedVersion = LEGACY_VERSION;
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(capturedLegacySnapshotEnvelope());

      const afterDowngrade = harness.handle.store.getState();
      expect(afterDowngrade.heldJumpOrdinals).toEqual([10]);
      expect(afterDowngrade.findReadOrdinal).toBeNull();
    } finally {
      harness.handle.dispose();
    }
  });

  it("a windowed frame that reaches the consumer after the downgrade remains inert", () => {
    const harness = createConsumerHarness();
    try {
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(windowedSnapshotEnvelope());
      harness.session.emitStatus("reconnecting", null);
      harness.session.negotiatedVersion = LEGACY_VERSION;
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(capturedLegacySnapshotEnvelope());

      const beforeStraggler = harness.handle.store.getState();
      let notifications = 0;
      const unsubscribe = harness.handle.store.subscribe(() => {
        notifications += 1;
      });

      // Force the 1.8 parser to deliver the range frame so this tests the
      // store's abandoned-line latch rather than legacy schema rejection.
      // The retired-stream generation guard is independent of this test.
      harness.session.negotiatedVersion = WINDOWED_VERSION;
      harness.session.fireServerFrame(strandedRangeEnvelope());
      unsubscribe();

      const afterStraggler = harness.handle.store.getState();
      expect(notifications).toBe(0);
      expect(afterStraggler).toBe(beforeStraggler);
    } finally {
      harness.handle.dispose();
    }
  });
});

// ─── The process-wide chat-windows holder, driven by the same real frames ─

function wholeSetSlicesOf(state: ChatSessionState): ChatWholeSetSlices {
  return {
    queue: state.queue,
    pendingApprovals: state.pendingApprovals,
    pendingFileEditApprovals: state.pendingFileEditApprovals,
    pendingInterviews: state.pendingInterviews,
    pendingRequests: state.pendingRequests,
    backgroundItems: state.backgroundItems,
    managedCommands: state.managedCommands,
  };
}

/**
 * The independently-recomputed legacy charge: raw transcript and whole-set
 * bytes, calibrated fixed/per-record heap overhead, and estimated owned-state
 * heap bytes. This stays outside the production module's private charge
 * function so the tests verify its assembled result.
 */
function expectedLegacyChargeBytes(state: ChatSessionState): number {
  const ownedStateAccount = createChatOwnedStateAccount();
  ownedStateAccount.update(state);
  const retainedRecords = state.messages.length + state.events.length;
  return (
    legacyTranscriptResidencyBytes(state.messages, state.events) +
    chatWholeSetSliceBytes(wholeSetSlicesOf(state)) +
    CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES +
    retainedRecords * CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES +
    ownedStateAccount.size().estimatedHeapBytes
  );
}

function chatWindowsUsage(memory: ProcessMemoryRuntime): PlaneUsage {
  const usage = memory.accountant
    .snapshot()
    .planes.find((plane) => plane.planeId === BUDGET_PLANE_IDS.chatWindows);
  if (usage === undefined) {
    throw new Error("Expected the chat-windows plane to be registered");
  }
  return usage;
}

describe("chat-session-store - real legacy snapshots settle the process-wide chat-windows holder", () => {
  it("a steady (non-downgrade) legacy snapshot settles to legacy residency + the six whole-set slices, with exactly one holder", () => {
    const memory = getProcessMemoryRuntime();
    const harness = createConsumerHarness();
    try {
      // Start directly on 1.7 to exercise the non-downgrade budget branch.
      harness.session.negotiatedVersion = LEGACY_VERSION;
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(capturedLegacySnapshotEnvelope());

      const state = harness.handle.store.getState();
      const expectedBytes = expectedLegacyChargeBytes(state);
      // Non-vacuous: the captured transcript's two messages + three events
      // alone make this fail on a `0` remeasurement.
      expect(expectedBytes).toBeGreaterThan(0);

      const usage = chatWindowsUsage(memory);
      expect(usage.settledBytes).toBe(expectedBytes);
      expect(usage.holderCount).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("the windowed -> legacy downgrade settles to the legacy amount, proven distinct from the prior windowed amount", () => {
    const memory = getProcessMemoryRuntime();
    const harness = createConsumerHarness();
    try {
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(windowedSnapshotEnvelope());

      const windowedSettledBytes = chatWindowsUsage(memory).settledBytes;
      expect(windowedSettledBytes).toBeGreaterThan(0);

      harness.session.emitStatus("reconnecting", null);
      harness.session.negotiatedVersion = LEGACY_VERSION;
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(capturedLegacySnapshotEnvelope());

      const state = harness.handle.store.getState();
      const expectedLegacyBytes = expectedLegacyChargeBytes(state);

      const usage = chatWindowsUsage(memory);
      // Prove the legacy and windowed charges differ so a missing downgrade
      // settle cannot pass by coincidence.
      expect(usage.settledBytes).not.toBe(windowedSettledBytes);
      expect(usage.settledBytes).toBe(expectedLegacyBytes);
      expect(usage.holderCount).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  });

  it("a real legacy snapshot that pushes chat-windows over budget settles the sole-copy amount, requests eviction, reclaims nothing, and latches over-protected", () => {
    const memory = getProcessMemoryRuntime();
    // Settle an unattached primer at the soft limit; eviction sweeps only
    // attached sessions so it cannot reclaim this primer.
    const primerHolderId = "primer:chat-windows-pressure-path";
    memory.accountant.settle(
      BUDGET_PLANE_IDS.chatWindows,
      primerHolderId,
      CHAT_WINDOWS_SOFT_LIMIT_BYTES,
    );
    // Cumulative telemetry (evictionsRequested/bytesReclaimed) is process-wide
    // and never reset between tests, so every assertion on it below reads a
    // DELTA off this pre-snapshot baseline rather than an absolute value.
    const baseline = chatWindowsUsage(memory);
    const harness = createConsumerHarness();
    try {
      harness.session.negotiatedVersion = LEGACY_VERSION;
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(capturedLegacySnapshotEnvelope());

      const state = harness.handle.store.getState();
      const expectedLegacyBytes = expectedLegacyChargeBytes(state);
      expect(expectedLegacyBytes).toBeGreaterThan(0);

      const usage = chatWindowsUsage(memory);
      expect(usage.settledBytes - CHAT_WINDOWS_SOFT_LIMIT_BYTES).toBe(
        expectedLegacyBytes,
      );
      // Owned-state slices settle as the real snapshot is applied, so the
      // accountant can reconcile more than once before the final snapshot
      // settlement. Assert the invariant (an over-budget plane requested
      // eviction) without pinning this internal number of intermediate passes.
      expect(usage.evictionsRequested).toBeGreaterThan(
        baseline.evictionsRequested,
      );
      expect(usage.bytesReclaimed - baseline.bytesReclaimed).toBe(0);
      // Check pressure before direct chatWindows.evict(), whose side-effect
      // re-settle clears the accountant's protectedLatch.
      expect(memory.accountant.pressure(BUDGET_PLANE_IDS.chatWindows)).toBe(
        "over-protected",
      );

      // Probe eviction last; legacy evict ignores overBytes because a whole
      // transcript cannot be partially evicted.
      const transcriptBytes = legacyTranscriptResidencyBytes(
        state.messages,
        state.events,
      );
      const ownedStateAccount = createChatOwnedStateAccount();
      ownedStateAccount.update(state);
      const ownedStateHeapBytes = ownedStateAccount.size().estimatedHeapBytes;
      const expectedSoleCopyBytes =
        transcriptBytes +
        (state.messages.length + state.events.length) *
          CHAT_TRANSCRIPT_RECORD_HEAP_OVERHEAD_BYTES;
      const expectedRequiredBytes =
        chatWholeSetSliceBytes(wholeSetSlicesOf(state)) +
        CHAT_STORE_FIXED_HEAP_ESTIMATE_BYTES +
        ownedStateHeapBytes;
      // Zero this holder's ledger first so evict() must re-settle the full
      // legacy charge rather than inheriting the snapshot's figure.
      memory.accountant.settle(
        BUDGET_PLANE_IDS.chatWindows,
        chatHolderId("host-1", EPIC_ID, CHAT_ID),
        0,
      );
      const outcome = memory.chatWindows.evict(1);
      expect(outcome.reclaimedBytes).toBe(0);
      expect(outcome.protectedBytesByKind).toEqual([
        { kind: "sole-copy", bytes: expectedSoleCopyBytes },
        { kind: "required", bytes: expectedRequiredBytes },
      ]);
      expect(
        chatWindowsUsage(memory).settledBytes - CHAT_WINDOWS_SOFT_LIMIT_BYTES,
      ).toBe(expectedLegacyBytes);
    } finally {
      harness.handle.dispose();
      memory.accountant.release(BUDGET_PLANE_IDS.chatWindows, primerHolderId);
    }
  });

  it("a turnStateChanged frame re-settles the holder - the growth a completed turn is the first proof of", () => {
    // Streaming deltas leave an in-flight turn under-counted, and
    // evictWindowAfterInPlaceGrowth skips the accountant on the legacy line,
    // so turnStateChanged on completion must re-settle the grown transcript.
    const memory = getProcessMemoryRuntime();
    const harness = createConsumerHarness();
    try {
      harness.session.negotiatedVersion = LEGACY_VERSION;
      harness.session.emitStatus("open", null);
      harness.session.fireServerFrame(capturedLegacySnapshotEnvelope());

      const settledBeforeTurn = chatWindowsUsage(memory).settledBytes;
      expect(settledBeforeTurn).toBeGreaterThan(0);

      harness.session.fireServerFrame(turnSettledWithBackgroundItemsEnvelope());

      const state = harness.handle.store.getState();
      const expectedBytes = expectedLegacyChargeBytes(state);
      expect(expectedBytes).toBeGreaterThan(settledBeforeTurn);

      expect(chatWindowsUsage(memory).settledBytes).toBe(expectedBytes);
      expect(chatWindowsUsage(memory).holderCount).toBe(1);
    } finally {
      harness.handle.dispose();
    }
  });
});

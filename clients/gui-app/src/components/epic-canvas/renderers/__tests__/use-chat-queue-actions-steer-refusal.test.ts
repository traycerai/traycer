/**
 * `use-chat-queue-actions.ts`'s steer refusal routing: a queued steer the host
 * refused until the person confirms ending the turn is asked about in the tile
 * that sent it while that tile lives. Closing it releases the question for one
 * surviving or newly opened tile. Two panes on one chat share one store, and
 * an unfocused pane renders no dialog, so a live owner's question stays there.
 */
import { act, renderHook, type RenderHookResult } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  ChatActiveTurn,
  ChatQueueSteerRestartReason,
  ChatQueuedPromptItem,
  ChatRunSettings,
  ChatSubscribeClientFrame,
} from "@traycer/protocol/host/agent/gui/subscribe";
import type { ChatStreamCallbacks } from "@traycer-clients/shared/host-transport/chat-stream-client";

import {
  useChatQueueActions,
  type ChatQueueActionsResult,
  type ChatQueueActionsInput,
} from "@/components/epic-canvas/renderers/use-chat-queue-actions";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import {
  createChatSessionStore,
  type ChatSessionStoreHandle,
  type SteerRestartRefusal,
} from "@/stores/chats/chat-session-store";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { IMMEDIATE_STREAM_FLUSH_COORDINATOR } from "@/stores/chats/stream-flush-coordinator";
import { CHAT_STORE_TEST_ENVIRONMENT } from "@/stores/chats/test-support/chat-store-test-environment";
import { sendable } from "@/lib/composer/__tests__/supply-files-fixtures";

const NODE_ID = "chat-queue-1";
const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "codex",
  model: "gpt-5-codex",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "epic",
  profileId: null,
};

function createHandle(): ChatSessionStoreHandle {
  return createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-a",
    epicId: "epic-1",
    chatId: NODE_ID,
    userId: "user-1",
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

function fakeChatActions(overrides: Partial<ChatActions>): ChatActions {
  return {
    sendMessage: () => null,
    deleteMessageSuffix: () => null,
    editUserMessage: () => null,
    revertFileChanges: () => null,
    stopTurn: () => null,
    stopBackgroundItem: () => null,
    stopAllBackgroundItems: () => null,
    stopBackgroundSession: () => null,
    pauseQueue: () => null,
    resumeQueue: () => null,
    queueEdit: () => null,
    queueSettingsUpdate: () => null,
    submitQueueEdit: () => null,
    checkSendDelivery: () => undefined,
    restampQueuedItemSettings: () => undefined,
    updateActivePermissionMode: () => null,
    updateActiveProfile: () => null,
    queueCancel: () => "action-1",
    queueReorder: () => null,
    queueSteerNow: () => null,
    queueAbortSteer: () => null,
    approvalDecision: () => null,
    fileEditApprovalDecision: () => null,
    restoreCheckpoint: () => null,
    interviewAnswer: () => null,
    interviewSkip: () => null,
    interviewDeliveryRetry: () => null,
    ackFailedSendRestoration: () => undefined,
    ackAcceptedAction: () => undefined,
    takeSetupFailedRestoration: () => null,
    messageDeliveryRestored: () => null,
    ...overrides,
  };
}

function refusalFrom(
  initiatorId: string,
  clientActionId: string,
): SteerRestartRefusal {
  return {
    clientActionId,
    queueItemId: "queue-1",
    newSettings: SETTINGS,
    reasons: ["images"],
    initiatorId,
    turnId: null,
    editSettings: null,
  };
}

function tileInput(
  handle: ChatSessionStoreHandle,
  tileInstanceId: string,
  queueSteerNow: ChatActions["queueSteerNow"],
): ChatQueueActionsInput {
  return {
    chatActions: fakeChatActions({ queueSteerNow }),
    handle,
    nodeId: NODE_ID,
    tileInstanceId,
    replaceDraftContent: () => undefined,
    clearDraftContent: () => undefined,
    currentComposerSettings: SETTINGS,
    nextStepSettings: SETTINGS,
    currentEpicId: "epic-1",
    editingQueueItemId: null,
    activeEditingQueueItemId: null,
    dispatchUi: () => undefined,
    setEpicRunSettings: () => undefined,
    settingsWrites: {
      persist: () => undefined,
      changeAccount: () => Promise.resolve(true),
      accountChangeRefusal: () => null,
    },
    viewerUserId: null,
    onEditedRowLeftQueue: () => undefined,
    personWriteRefusal: () => null,
    sendWaitsRefusal: () => null,
  };
}

describe("steer restart refusal routing", () => {
  it("asks in the tile that sent the steer, not in an earlier pane on the same chat", () => {
    const handle = createHandle();
    const queueSteerNow = vi.fn<ChatActions["queueSteerNow"]>(() => "steer-2");
    const tileA = renderHook(() =>
      useChatQueueActions(tileInput(handle, "tile-a", queueSteerNow)),
    );
    const tileB = renderHook(() =>
      useChatQueueActions(tileInput(handle, "tile-b", queueSteerNow)),
    );

    act(() => {
      handle.store.setState({
        steerRestartRefusals: [refusalFrom("tile-b", "steer-1")],
      });
    });

    expect(tileA.result.current.steerRestart.open).toBe(false);
    expect(tileB.result.current.steerRestart.open).toBe(true);
    expect(tileB.result.current.steerRestart.reasons).toEqual(["images"]);

    act(() => {
      tileB.result.current.steerRestart.onRestart();
    });

    expect(queueSteerNow).toHaveBeenCalledWith("queue-1", SETTINGS, true, {
      initiatorId: "tile-b",
      editSettings: null,
    });
    expect(handle.store.getState().steerRestartRefusals).toEqual([]);
    expect(tileB.result.current.steerRestart.open).toBe(false);
    expect(tileA.result.current.steerRestart.open).toBe(false);
  });

  it("asks for a refusal that arrived before the sending tile rendered again", () => {
    const handle = createHandle();
    handle.store.setState({
      steerRestartRefusals: [refusalFrom("tile-b", "steer-1")],
    });

    const tileB = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-b",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );

    expect(tileB.result.current.steerRestart.open).toBe(true);

    act(() => {
      tileB.result.current.steerRestart.onOpenChange(false);
    });

    // Cancel leaves the prompt queued and the question answered.
    expect(handle.store.getState().steerRestartRefusals).toEqual([]);
    expect(tileB.result.current.steerRestart.open).toBe(false);
  });

  it("keeps another tile's question open when one tile answers its own", () => {
    const handle = createHandle();
    const tileA = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-a",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );
    const tileB = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-b",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );

    act(() => {
      handle.store.setState({
        steerRestartRefusals: [
          refusalFrom("tile-a", "steer-1"),
          refusalFrom("tile-b", "steer-2"),
        ],
      });
    });
    expect(tileA.result.current.steerRestart.open).toBe(true);
    expect(tileB.result.current.steerRestart.open).toBe(true);

    act(() => {
      tileB.result.current.steerRestart.onOpenChange(false);
    });

    expect(tileB.result.current.steerRestart.open).toBe(false);
    expect(tileA.result.current.steerRestart.open).toBe(true);
    expect(handle.store.getState().steerRestartRefusals).toEqual([
      refusalFrom("tile-a", "steer-1"),
    ]);
  });
});

const OTHER_SETTINGS: ChatRunSettings = { ...SETTINGS, model: "gpt-5-mini" };

function textDoc(text: string): JsonContent {
  return {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text }] }],
  };
}

function runningTurn(turnId: string): ChatActiveTurn {
  return {
    agentMode: "regular",
    sameTurnSteeringSupported: false,
    turnId,
    status: "running",
    harnessId: "codex",
    model: "gpt-5-codex",
    profileId: null,
    userMessageId: `message-${turnId}`,
    startedAt: 3,
    updatedAt: 3,
    reasoningEffort: null,
    serviceTier: null,
  };
}

function queuedRow(): ChatQueuedPromptItem {
  return {
    kind: "prompt",
    queueItemId: "queue-1",
    messageId: "queued-message-1",
    message: {
      kind: "user",
      content: textDoc("original"),
      browserAnnotations: [],
    },
    sender: { type: "user", userId: "user-1" },
    settings: SETTINGS,
    accountContext: { type: "PERSONAL" },
    sentFromHostId: null,
    delivery: "next_turn",
    status: "pending",
    targetTurnId: null,
    steerRequest: null,
    fallbackReason: null,
    createdAt: 1,
    updatedAt: 1,
  };
}

/** A store whose stream this test drives, open on a running turn with one queued row. */
function openRunningChat(): OpenRunningChat {
  return openRunningChatOn(false);
}

interface OpenRunningChat {
  readonly handle: ChatSessionStoreHandle;
  readonly callbacks: ChatStreamCallbacks;
  readonly sent: ChatSubscribeClientFrame[];
}

/** Same chat, on a session that does or does not negotiate restart confirmation. */
function openRunningChatOn(
  restartConfirmationSupported: boolean,
): OpenRunningChat {
  const sent: ChatSubscribeClientFrame[] = [];
  const stream: { callbacks: ChatStreamCallbacks | null } = { callbacks: null };
  const handle = createChatSessionStore({
    environment: CHAT_STORE_TEST_ENVIRONMENT,
    hostId: "host-a",
    epicId: "epic-1",
    chatId: NODE_ID,
    userId: "user-1",
    onAuthError: null,
    onProviderAuthError: null,
    wakeTransport: null,
    streamFlushCoordinator: IMMEDIATE_STREAM_FLUSH_COORDINATOR,
    streamClientFactory: (_epicId, _chatId, nextCallbacks) => {
      stream.callbacks = nextCallbacks;
      return {
        sendAction: (frame) => {
          sent.push(frame);
        },
        sameTurnSteeringProtocolSupported: () => true,
        draftBlobBridgeSupported: () => true,
        queuedSteerRestartConfirmationSupported: () =>
          restartConfirmationSupported,
        requestTranscriptRange: () => undefined,
        requestResnapshot: () => undefined,
        heldRecordsLine: () => null,
        close: () => undefined,
      };
    },
  });
  const callbacks = stream.callbacks;
  if (callbacks === null) throw new Error("Expected stream callbacks");
  openRunningStream(callbacks);
  return { handle, callbacks, sent };
}

/** Open the stream and seat the running turn with its one queued row. */
function openRunningStream(callbacks: ChatStreamCallbacks): void {
  callbacks.onConnectionStatus("open", null, null, null);
  callbacks.onSnapshot({
    kind: "snapshot",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: NODE_ID,
    snapshot: {
      chat: {
        id: NODE_ID,
        parentId: null,
        userId: "user-1",
        hostId: "host-a",
        title: "Host Chat",
        createdAt: 1,
        updatedAt: 1,
        isTitleEditedByUser: false,
        settings: SETTINGS,
        activeSessionChain: null,
        claudePendingWakes: [],
        messages: [],
        events: [],
        archivedAt: null,
        pinnedUserProviderHandle: null,
      },
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      queue: { status: "idle", items: [queuedRow()] },
      runStatus: "running",
      activeTurn: runningTurn("turn-1"),
      pendingApprovals: [],
      pendingInterviews: [],
      pendingRequests: [],
      worktreeBinding: null,
      missingWorktreePaths: [],
      pendingFileEditApprovals: [],
      accumulatedFileChanges: [],
      managedCommands: [],
      heldUpdates: [],
      portForwards: [],
    },
  });
}

function ack(
  callbacks: ChatStreamCallbacks,
  input: {
    readonly clientActionId: string;
    readonly action: "queueEdit" | "queueSteerNow";
    readonly refusedUnconfirmed: boolean;
    readonly steerRestartReasons?: ReadonlyArray<ChatQueueSteerRestartReason>;
  },
): void {
  callbacks.onActionAck({
    kind: "actionAck",
    hasBinaryPayload: false,
    epicId: "epic-1",
    chatId: NODE_ID,
    clientActionId: input.clientActionId,
    action: input.action,
    status: input.refusedUnconfirmed ? "rejected" : "accepted",
    reason: input.refusedUnconfirmed
      ? "Steering this message now would end the current turn."
      : null,
    code: input.refusedUnconfirmed ? "QUEUE_STEER_RESTART_UNCONFIRMED" : null,
    backgroundStopTaskIds: [],
    token: null,
    ...(input.refusedUnconfirmed
      ? { steerRestartReasons: [...(input.steerRestartReasons ?? ["harness"])] }
      : {}),
  });
}

describe("answering a held steer refusal", () => {
  it("does not confirm ending a turn that started after the refusal", () => {
    const { handle, callbacks } = openRunningChat();
    const steerId = handle.store
      .getState()
      .queueSteerNow("queue-1", SETTINGS, false, {
        initiatorId: "tile-a",
        editSettings: null,
      });
    if (steerId === null) throw new Error("Expected the steer to dispatch");
    ack(callbacks, {
      clientActionId: steerId,
      action: "queueSteerNow",
      refusedUnconfirmed: true,
    });
    const queueSteerNow = vi.fn<ChatActions["queueSteerNow"]>(() => "steer-2");
    const tile = renderHook(() =>
      useChatQueueActions(tileInput(handle, "tile-a", queueSteerNow)),
    );
    expect(tile.result.current.steerRestart.open).toBe(true);

    // The refused turn ends while the dialog is open and the next queued
    // prompt starts a turn of its own.
    act(() => {
      callbacks.onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: NODE_ID,
        runStatus: "running",
        activeTurn: runningTurn("turn-2"),
      });
    });
    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    // Sent again unconfirmed: the host asks about the turn now running.
    expect(queueSteerNow.mock.calls.map((call) => call[2])).toEqual([false]);
  });

  it("keeps the restart question while the chat's agent is being installed, and says why", () => {
    const handle = createHandle();
    const install: { refusal: string | null } = { refusal: null };
    const queueSteerNow = vi.fn<ChatActions["queueSteerNow"]>(() => "steer-2");
    const tile = renderHook(() =>
      useChatQueueActions({
        ...tileInput(handle, "tile-a", queueSteerNow),
        sendWaitsRefusal: () => install.refusal,
      }),
    );
    act(() => {
      handle.store.setState({
        steerRestartRefusals: [refusalFrom("tile-a", "steer-1")],
      });
    });
    expect(tile.result.current.steerRestart.open).toBe(true);
    install.refusal = "Preparing Codex… 40%";
    const toastsBefore = toast.getToasts().length;

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    expect(queueSteerNow).not.toHaveBeenCalled();
    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(toast.getToasts().slice(toastsBefore)).toEqual([
      expect.objectContaining({ title: "Preparing Codex… 40%" }),
    ]);

    install.refusal = null;
    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    expect(queueSteerNow).toHaveBeenCalledTimes(1);
    expect(tile.result.current.steerRestart.open).toBe(false);
  });

  it("saves a queue edit's settings when the person declines its steer", () => {
    const { handle, callbacks } = openRunningChat();
    const editId = handle.store.getState().submitQueueEdit({
      queueItemId: "queue-1",
      editSessionId: "edit-session-1",
      content: sendable(textDoc("edited")),
      restore: { content: textDoc("edited"), browserAnnotations: [] },
      settings: OTHER_SETTINGS,
      intent: "steer",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-a",
    });
    if (editId === null) throw new Error("Expected the edit to dispatch");
    const steerId =
      handle.store.getState().queueEditRecords[editId]?.followUpActionId;
    if (steerId === undefined) throw new Error("Expected the edit's steer");
    ack(callbacks, {
      clientActionId: editId,
      action: "queueEdit",
      refusedUnconfirmed: false,
    });
    ack(callbacks, {
      clientActionId: steerId,
      action: "queueSteerNow",
      refusedUnconfirmed: true,
    });
    const queueSettingsUpdate = vi.fn<ChatActions["queueSettingsUpdate"]>(
      () => "settings-1",
    );
    const tile = renderHook(() =>
      useChatQueueActions({
        ...tileInput(
          handle,
          "tile-a",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
        chatActions: fakeChatActions({ queueSettingsUpdate }),
      }),
    );
    expect(tile.result.current.steerRestart.open).toBe(true);

    act(() => {
      tile.result.current.steerRestart.onOpenChange(false);
    });

    // The text was saved; the settings rode only on the declined steer.
    expect(queueSettingsUpdate).toHaveBeenCalledWith("queue-1", OTHER_SETTINGS);
  });

  it("lets a surviving pane decline a closed initiator's refused queue edit steer", async () => {
    const { handle, callbacks, sent } = openRunningChat();
    const tileA = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-a",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );
    const tileB = renderHook(() =>
      useChatQueueActions({
        ...tileInput(
          handle,
          "tile-b",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
        chatActions: fakeChatActions({
          queueSettingsUpdate: (queueItemId, settings) =>
            handle.store.getState().queueSettingsUpdate(queueItemId, settings),
        }),
      }),
    );
    const editId = handle.store.getState().submitQueueEdit({
      queueItemId: "queue-1",
      editSessionId: "edit-session-1",
      content: sendable(textDoc("edited")),
      restore: { content: textDoc("edited"), browserAnnotations: [] },
      settings: OTHER_SETTINGS,
      intent: "steer",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-a",
    });
    if (editId === null) throw new Error("Expected the edit to dispatch");
    const steerId =
      handle.store.getState().queueEditRecords[editId]?.followUpActionId;
    if (steerId === undefined) throw new Error("Expected the edit's steer");

    await act(async () => {
      tileA.unmount();
      await Promise.resolve();
    });

    act(() => {
      ack(callbacks, {
        clientActionId: editId,
        action: "queueEdit",
        refusedUnconfirmed: false,
      });
      ack(callbacks, {
        clientActionId: steerId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
      });
    });

    expect(tileB.result.current.steerRestart.open).toBe(true);

    act(() => {
      tileB.result.current.steerRestart.onOpenChange(false);
    });

    expect(sent).toContainEqual(
      expect.objectContaining({
        kind: "queueSettingsUpdate",
        queueItemId: "queue-1",
        settings: OTHER_SETTINGS,
      }),
    );
  });

  it("transfers a refusal that arrived while its initiator was live to a surviving pane", async () => {
    const { handle, callbacks, sent } = openRunningChat();
    const tileA = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-a",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );
    const tileB = renderHook(() =>
      useChatQueueActions({
        ...tileInput(
          handle,
          "tile-b",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
        chatActions: fakeChatActions({
          queueSettingsUpdate: (queueItemId, settings) =>
            handle.store.getState().queueSettingsUpdate(queueItemId, settings),
        }),
      }),
    );
    const editId = handle.store.getState().submitQueueEdit({
      queueItemId: "queue-1",
      editSessionId: "edit-session-1",
      content: sendable(textDoc("edited")),
      restore: { content: textDoc("edited"), browserAnnotations: [] },
      settings: OTHER_SETTINGS,
      intent: "steer",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-a",
    });
    if (editId === null) throw new Error("Expected the edit to dispatch");
    const steerId =
      handle.store.getState().queueEditRecords[editId]?.followUpActionId;
    if (steerId === undefined) throw new Error("Expected the edit's steer");

    act(() => {
      ack(callbacks, {
        clientActionId: editId,
        action: "queueEdit",
        refusedUnconfirmed: false,
      });
      ack(callbacks, {
        clientActionId: steerId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
      });
    });
    expect(tileA.result.current.steerRestart.open).toBe(true);
    expect(tileB.result.current.steerRestart.open).toBe(false);

    await act(async () => {
      tileA.unmount();
      await Promise.resolve();
    });

    expect(tileB.result.current.steerRestart.open).toBe(true);
    act(() => {
      tileB.result.current.steerRestart.onOpenChange(false);
    });
    expect(sent).toContainEqual(
      expect.objectContaining({
        kind: "queueSettingsUpdate",
        queueItemId: "queue-1",
        settings: OTHER_SETTINGS,
      }),
    );
  });

  it("lets a later pane decline an initiator's refusal after it closes without survivors", async () => {
    const { handle, callbacks, sent } = openRunningChat();
    const tileA = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-a",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );
    const editId = handle.store.getState().submitQueueEdit({
      queueItemId: "queue-1",
      editSessionId: "edit-session-1",
      content: sendable(textDoc("edited")),
      restore: { content: textDoc("edited"), browserAnnotations: [] },
      settings: OTHER_SETTINGS,
      intent: "steer",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-a",
    });
    if (editId === null) throw new Error("Expected the edit to dispatch");
    const steerId =
      handle.store.getState().queueEditRecords[editId]?.followUpActionId;
    if (steerId === undefined) throw new Error("Expected the edit's steer");

    await act(async () => {
      tileA.unmount();
      await Promise.resolve();
    });
    act(() => {
      ack(callbacks, {
        clientActionId: editId,
        action: "queueEdit",
        refusedUnconfirmed: false,
      });
      ack(callbacks, {
        clientActionId: steerId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
      });
    });
    const tileB = renderHook(() =>
      useChatQueueActions({
        ...tileInput(
          handle,
          "tile-b",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
        chatActions: fakeChatActions({
          queueSettingsUpdate: (queueItemId, settings) =>
            handle.store.getState().queueSettingsUpdate(queueItemId, settings),
        }),
      }),
    );

    expect(tileB.result.current.steerRestart.open).toBe(true);
    act(() => {
      tileB.result.current.steerRestart.onOpenChange(false);
    });
    expect(sent).toContainEqual(
      expect.objectContaining({
        kind: "queueSettingsUpdate",
        queueItemId: "queue-1",
        settings: OTHER_SETTINGS,
      }),
    );
  });

  it("lets only one surviving pane answer a closed initiator's refusal", async () => {
    const { handle, callbacks, sent } = openRunningChat();
    const tileA = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-a",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );
    const survivingTile = (tileInstanceId: string) =>
      renderHook(() =>
        useChatQueueActions({
          ...tileInput(
            handle,
            tileInstanceId,
            vi.fn<ChatActions["queueSteerNow"]>(() => null),
          ),
          chatActions: fakeChatActions({
            queueSettingsUpdate: (queueItemId, settings) =>
              handle.store
                .getState()
                .queueSettingsUpdate(queueItemId, settings),
          }),
        }),
      );
    const tileB = survivingTile("tile-b");
    const tileC = survivingTile("tile-c");
    const editId = handle.store.getState().submitQueueEdit({
      queueItemId: "queue-1",
      editSessionId: "edit-session-1",
      content: sendable(textDoc("edited")),
      restore: { content: textDoc("edited"), browserAnnotations: [] },
      settings: OTHER_SETTINGS,
      intent: "steer",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-a",
    });
    if (editId === null) throw new Error("Expected the edit to dispatch");
    const steerId =
      handle.store.getState().queueEditRecords[editId]?.followUpActionId;
    if (steerId === undefined) throw new Error("Expected the edit's steer");

    act(() => {
      ack(callbacks, {
        clientActionId: editId,
        action: "queueEdit",
        refusedUnconfirmed: false,
      });
      ack(callbacks, {
        clientActionId: steerId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
      });
    });
    expect(tileA.result.current.steerRestart.open).toBe(true);
    expect(tileB.result.current.steerRestart.open).toBe(false);
    expect(tileC.result.current.steerRestart.open).toBe(false);

    await act(async () => {
      tileA.unmount();
      await Promise.resolve();
    });

    const openSurvivors = [tileB, tileC].filter(
      (tile) => tile.result.current.steerRestart.open,
    );
    expect(openSurvivors).toHaveLength(1);
    act(() => {
      openSurvivors[0]?.result.current.steerRestart.onOpenChange(false);
    });
    expect(
      sent.filter((frame) => frame.kind === "queueSettingsUpdate"),
    ).toHaveLength(1);
  });

  it("keeps a live initiator's refusal through StrictMode effect replay", async () => {
    const { handle, callbacks } = openRunningChat();
    const tileB = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-b",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );
    const steerId = handle.store
      .getState()
      .queueSteerNow("queue-1", SETTINGS, false, {
        initiatorId: "tile-a",
        editSettings: null,
      });
    if (steerId === null) throw new Error("Expected the steer to dispatch");
    act(() => {
      ack(callbacks, {
        clientActionId: steerId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
      });
    });

    const tileA = renderHook(
      () =>
        useChatQueueActions(
          tileInput(
            handle,
            "tile-a",
            vi.fn<ChatActions["queueSteerNow"]>(() => null),
          ),
        ),
      { reactStrictMode: true },
    );
    await act(async () => {
      await Promise.resolve();
    });

    expect(tileA.result.current.steerRestart.open).toBe(true);
    expect(tileB.result.current.steerRestart.open).toBe(false);
  });

  it("keeps a declined queue edit's settings until the stream can carry their save", () => {
    const { handle, callbacks, sent } = openRunningChat();
    const editId = handle.store.getState().submitQueueEdit({
      queueItemId: "queue-1",
      editSessionId: "edit-session-1",
      content: sendable(textDoc("edited")),
      restore: { content: textDoc("edited"), browserAnnotations: [] },
      settings: OTHER_SETTINGS,
      intent: "steer",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-a",
    });
    if (editId === null) throw new Error("Expected the edit to dispatch");
    const steerId =
      handle.store.getState().queueEditRecords[editId]?.followUpActionId;
    if (steerId === undefined) throw new Error("Expected the edit's steer");
    ack(callbacks, {
      clientActionId: editId,
      action: "queueEdit",
      refusedUnconfirmed: false,
    });
    ack(callbacks, {
      clientActionId: steerId,
      action: "queueSteerNow",
      refusedUnconfirmed: true,
    });
    const tile = renderHook(() =>
      useChatQueueActions({
        ...tileInput(
          handle,
          "tile-a",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
        chatActions: fakeChatActions({
          queueSettingsUpdate: (queueItemId, settings) =>
            handle.store.getState().queueSettingsUpdate(queueItemId, settings),
        }),
      }),
    );
    const settingsFrames = () =>
      sent.filter((frame) => frame.kind === "queueSettingsUpdate");

    act(() => {
      callbacks.onConnectionStatus("reconnecting", null, null, null);
    });
    act(() => {
      tile.result.current.steerRestart.onOpenChange(false);
    });

    // Nothing could be sent, so the question, and the settings it holds, stay.
    expect(settingsFrames()).toEqual([]);
    expect(handle.store.getState().steerRestartRefusals).toHaveLength(1);
    expect(tile.result.current.steerRestart.open).toBe(true);

    act(() => {
      openRunningStream(callbacks);
    });
    act(() => {
      tile.result.current.steerRestart.onOpenChange(false);
    });

    expect(settingsFrames()).toMatchObject([
      { queueItemId: "queue-1", settings: OTHER_SETTINGS },
    ]);
    expect(handle.store.getState().steerRestartRefusals).toEqual([]);
  });

  /** A queue edit asking for other settings, text saved, steer refused, dialog open. */
  function openDialogOverRefusedEditSteer() {
    const { handle, callbacks, sent } = openRunningChat();
    const editId = handle.store.getState().submitQueueEdit({
      queueItemId: "queue-1",
      editSessionId: "edit-session-1",
      content: sendable(textDoc("edited")),
      restore: { content: textDoc("edited"), browserAnnotations: [] },
      settings: OTHER_SETTINGS,
      intent: "steer",
      steerRestartConfirmed: false,
      steerInitiatorId: "tile-a",
    });
    if (editId === null) throw new Error("Expected the edit to dispatch");
    const steerId =
      handle.store.getState().queueEditRecords[editId]?.followUpActionId;
    if (steerId === undefined) throw new Error("Expected the edit's steer");
    ack(callbacks, {
      clientActionId: editId,
      action: "queueEdit",
      refusedUnconfirmed: false,
    });
    ack(callbacks, {
      clientActionId: steerId,
      action: "queueSteerNow",
      refusedUnconfirmed: true,
    });
    const tile = renderHook(() =>
      useChatQueueActions({
        ...tileInput(handle, "tile-a", () => null),
        chatActions: fakeChatActions({
          queueSettingsUpdate: (queueItemId, settings) =>
            handle.store.getState().queueSettingsUpdate(queueItemId, settings),
          queueSteerNow: (queueItemId, settings, confirmed, origin) =>
            handle.store
              .getState()
              .queueSteerNow(queueItemId, settings, confirmed, origin),
        }),
      }),
    );
    expect(tile.result.current.steerRestart.open).toBe(true);
    return { handle, sent, tile, editId };
  }

  it("follows the settings save the Cancel sent, not the declined steer", () => {
    const { handle, sent, tile, editId } = openDialogOverRefusedEditSteer();

    act(() => {
      tile.result.current.steerRestart.onOpenChange(false);
    });

    const saveFrame = sent.at(-1);
    if (saveFrame?.kind !== "queueSettingsUpdate") {
      throw new Error("Expected the Cancel to send queueSettingsUpdate");
    }
    expect(handle.store.getState().queueEditRecords[editId]).toMatchObject({
      followUpActionId: saveFrame.clientActionId,
      intent: "save",
      followUp: "pending",
    });
  });

  it("follows the confirmed steer the Restart sent, not the declined one", () => {
    const { handle, sent, tile, editId } = openDialogOverRefusedEditSteer();

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    const steerFrame = sent.at(-1);
    if (steerFrame?.kind !== "queueSteerNow") {
      throw new Error("Expected the Restart to send queueSteerNow");
    }
    expect(handle.store.getState().queueEditRecords[editId]).toMatchObject({
      followUpActionId: steerFrame.clientActionId,
      intent: "steer",
      followUp: "pending",
    });
  });
});

describe("steering a queued prompt from the row", () => {
  // A running turn on another model than the composer's next-step settings.
  function steerFromRow(chat: OpenRunningChat): {
    readonly row: RenderHookResult<ChatQueueActionsResult, unknown>;
    readonly steerFrames: () => Extract<
      ChatSubscribeClientFrame,
      { kind: "queueSteerNow" }
    >[];
  } {
    const row = renderHook(() =>
      useChatQueueActions({
        ...tileInput(
          chat.handle,
          "tile-a",
          (queueItemId, newSettings, restartConfirmed, origin) =>
            chat.handle.store
              .getState()
              .queueSteerNow(
                queueItemId,
                newSettings,
                restartConfirmed,
                origin,
              ),
        ),
        nextStepSettings: OTHER_SETTINGS,
      }),
    );
    const item = chat.handle.store.getState().queue.items[0];
    if (item.kind !== "prompt") {
      throw new Error("Expected the queued prompt");
    }
    act(() => {
      row.result.current.steerQueuedItemNow(item);
    });
    return {
      row,
      steerFrames: () =>
        chat.sent.flatMap((frame) =>
          frame.kind === "queueSteerNow" ? [frame] : [],
        ),
    };
  }

  it("sends no steer while the chat's agent is being installed, and says why", () => {
    const chat = openRunningChatOn(true);
    const install: { refusal: string | null } = {
      refusal: "Preparing Codex… 40%",
    };
    const queueSteerNow = vi.fn<ChatActions["queueSteerNow"]>(() => "steer-1");
    const row = renderHook(() =>
      useChatQueueActions({
        ...tileInput(chat.handle, "tile-a", queueSteerNow),
        sendWaitsRefusal: () => install.refusal,
      }),
    );
    const item = chat.handle.store.getState().queue.items[0];
    if (item.kind !== "prompt") {
      throw new Error("Expected the queued prompt");
    }
    const toastsBefore = toast.getToasts().length;

    act(() => {
      row.result.current.steerQueuedItemNow(item);
    });

    expect(queueSteerNow).not.toHaveBeenCalled();
    expect(toast.getToasts().slice(toastsBefore)).toEqual([
      expect.objectContaining({ title: "Preparing Codex… 40%" }),
    ]);

    install.refusal = null;
    act(() => {
      row.result.current.steerQueuedItemNow(item);
    });

    expect(queueSteerNow).toHaveBeenCalledTimes(1);
  });

  it("sends a model change unconfirmed on a host that asks for restarts, then asks only if the host refuses", () => {
    const chat = openRunningChatOn(true);
    const { row, steerFrames } = steerFromRow(chat);

    expect(steerFrames()).toEqual([
      expect.objectContaining({
        newSettings: OTHER_SETTINGS,
        restartConfirmed: false,
      }),
    ]);
    expect(row.result.current.steerRestart.open).toBe(false);

    const [frame] = steerFrames();
    act(() => {
      ack(chat.callbacks, {
        clientActionId: frame.clientActionId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
        steerRestartReasons: ["images"],
      });
    });

    expect(row.result.current.steerRestart.open).toBe(true);
    expect(row.result.current.steerRestart.reasons).toEqual(["images"]);
  });

  it("does not ask when the host accepts the steer as a next-turn fallback", () => {
    const chat = openRunningChatOn(true);
    const { row, steerFrames } = steerFromRow(chat);
    const [frame] = steerFrames();

    act(() => {
      ack(chat.callbacks, {
        clientActionId: frame.clientActionId,
        action: "queueSteerNow",
        refusedUnconfirmed: false,
      });
    });

    expect(row.result.current.steerRestart.open).toBe(false);
    expect(chat.handle.store.getState().steerRestartRefusals).toEqual([]);
  });

  describe("with asking before ending the turn turned off", () => {
    afterEach(() => {
      useSettingsStore.setState({ askBeforeEndingTurn: true });
    });

    function refuseSendNow(turnRunningAtRefusal: string) {
      useSettingsStore.setState({ askBeforeEndingTurn: false });
      const chat = openRunningChatOn(true);
      const { row, steerFrames } = steerFromRow(chat);
      const [frame] = steerFrames();
      act(() => {
        chat.handle.store.setState({
          activeTurn: runningTurn(turnRunningAtRefusal),
        });
        ack(chat.callbacks, {
          clientActionId: frame.clientActionId,
          action: "queueSteerNow",
          refusedUnconfirmed: true,
          steerRestartReasons: ["settings"],
        });
      });
      return { row, steerFrames };
    }

    it("confirms a refusal that names the turn the press was made against, without a dialog", () => {
      const { row, steerFrames } = refuseSendNow("turn-1");

      expect(steerFrames().map((frame) => frame.restartConfirmed)).toEqual([
        false,
        true,
      ]);
      expect(row.result.current.steerRestart.open).toBe(false);
    });

    it("still asks when the refusal names a different turn", () => {
      const { row, steerFrames } = refuseSendNow("turn-2");

      expect(steerFrames()).toHaveLength(1);
      expect(row.result.current.steerRestart.open).toBe(true);
    });
  });

  it("asks locally about a model change on a host that predates restart confirmation, sending nothing yet", () => {
    const chat = openRunningChatOn(false);
    const { row, steerFrames } = steerFromRow(chat);

    expect(row.result.current.steerRestart.open).toBe(true);
    expect(row.result.current.steerRestart.changed).toContain("model");
    expect(steerFrames()).toEqual([]);
  });
});

describe("a host's refusal that names other settings", () => {
  it("names the agent the turn would switch to when the refused message is on another harness", () => {
    const handle = createHandle();
    handle.store.setState({
      connectionStatus: "open",
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      activeTurn: {
        ...runningTurn("turn-1"),
        harnessId: "claude",
        model: "claude-sonnet-4-5",
      },
      runStatus: "running",
      queue: { status: "idle", items: [queuedRow()] },
      steerRestartRefusals: [
        {
          ...refusalFrom("tile-a", "steer-1"),
          reasons: ["settings"],
          newSettings: SETTINGS,
        },
      ],
    });

    const tile = renderHook(() =>
      useChatQueueActions(
        tileInput(
          handle,
          "tile-a",
          vi.fn<ChatActions["queueSteerNow"]>(() => null),
        ),
      ),
    );

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.changed).toEqual(["agent"]);
    expect(tile.result.current.steerRestart.agentSwitch).toEqual({
      from: "claude",
      to: "codex",
    });
  });
});

describe("explainWaitingSend", () => {
  function setupWaiting(input: {
    readonly activeTurn: ChatActiveTurn | null;
    readonly item: ChatQueuedPromptItem;
    readonly sendWaitsRefusal?: () => string | null;
  }) {
    const handle = createHandle();
    handle.store.setState({
      connectionStatus: "open",
      access: { role: "owner", ownerUserId: "user-1", canAct: true },
      activeTurn: input.activeTurn,
      runStatus: input.activeTurn === null ? "idle" : "running",
      queue: { status: "idle", items: [input.item] },
    });
    const queueSteerNow = vi.fn<ChatActions["queueSteerNow"]>(() => "steer-1");
    const tile = renderHook(() =>
      useChatQueueActions({
        ...tileInput(handle, "tile-a", queueSteerNow),
        sendWaitsRefusal: input.sendWaitsRefusal ?? (() => null),
      }),
    );
    return { handle, tile, queueSteerNow };
  }

  it("opens with settings reason for a pending item after a settings switch and confirms via queueSteerNow once", () => {
    const claudeTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      harnessId: "claude",
      model: "claude-sonnet-4-5",
      sameTurnSteeringSupported: true,
    };
    const { tile, queueSteerNow } = setupWaiting({
      activeTurn: claudeTurn,
      item: { ...queuedRow(), status: "pending", settings: SETTINGS },
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.reasons).toEqual(["settings"]);
    expect(tile.result.current.steerRestart.changed).toEqual(["agent"]);
    expect(tile.result.current.steerRestart.agentSwitch).toEqual({
      from: "claude",
      to: "codex",
    });
    expect(tile.result.current.steerRestart.waiting).toBeNull();

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    expect(queueSteerNow).toHaveBeenCalledTimes(1);
    expect(queueSteerNow).toHaveBeenCalledWith("queue-1", null, true, {
      initiatorId: "waiting-send:tile-a",
      editSettings: null,
    });
    expect(tile.result.current.steerRestart.open).toBe(false);
  });

  it("ends no turn for a waiting message while the chat's sandbox suspends, and says why", () => {
    const suspending = "Box is suspending. You can send again in a moment.";
    const { tile, queueSteerNow } = setupWaiting({
      activeTurn: {
        ...runningTurn("turn-1"),
        harnessId: "claude",
        model: "claude-sonnet-4-5",
        sameTurnSteeringSupported: true,
      },
      item: { ...queuedRow(), status: "pending", settings: SETTINGS },
      sendWaitsRefusal: () => suspending,
    });
    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    expect(tile.result.current.steerRestart.open).toBe(true);
    const toastsBefore = toast.getToasts().length;

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    expect(queueSteerNow).not.toHaveBeenCalled();
    expect(toast.getToasts().slice(toastsBefore)).toEqual([
      expect.objectContaining({ title: suspending }),
    ]);
  });

  it("opens with harness reason for a fallback item on a non-steering harness and Wait sends nothing", () => {
    const nonSteeringTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      sameTurnSteeringSupported: false,
    };
    const { tile, queueSteerNow } = setupWaiting({
      activeTurn: nonSteeringTurn,
      item: { ...queuedRow(), status: "fallback", settings: SETTINGS },
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.reasons).toEqual(["harness"]);
    expect(tile.result.current.steerRestart.changed).toEqual([]);
    expect(tile.result.current.steerRestart.waiting).toBeNull();

    act(() => {
      tile.result.current.steerRestart.onOpenChange(false);
    });

    expect(queueSteerNow).not.toHaveBeenCalled();
    expect(tile.result.current.steerRestart.open).toBe(false);
  });

  it("opens in send_now mode with heldReason for matching settings on a steering harness and sends unconfirmed", () => {
    const steeringTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      sameTurnSteeringSupported: true,
    };
    const { tile, queueSteerNow } = setupWaiting({
      activeTurn: steeringTurn,
      item: {
        ...queuedRow(),
        status: "fallback",
        fallbackReason: "The turn was busy.",
        settings: SETTINGS,
      },
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.reasons).toEqual([]);
    expect(tile.result.current.steerRestart.changed).toEqual([]);
    expect(tile.result.current.steerRestart.waiting).toEqual({
      kind: "send_now",
      heldReason: "The turn was busy.",
      mayEndTurn: true,
    });

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    expect(queueSteerNow).toHaveBeenCalledTimes(1);
    expect(queueSteerNow).toHaveBeenCalledWith("queue-1", null, false, {
      initiatorId: "waiting-send:tile-a",
      editSettings: null,
    });
    expect(tile.result.current.steerRestart.open).toBe(false);
  });

  it("opens in explain mode for a stopping turn and onRestart sends nothing", () => {
    const stoppingTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      status: "stopping",
      sameTurnSteeringSupported: false,
    };
    const { tile, queueSteerNow } = setupWaiting({
      activeTurn: stoppingTurn,
      item: {
        ...queuedRow(),
        status: "fallback",
        fallbackReason: "Waiting for stop.",
        settings: SETTINGS,
      },
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.waiting).toEqual({
      kind: "explain",
      heldReason: "Waiting for stop.",
    });

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    expect(queueSteerNow).not.toHaveBeenCalled();
    expect(tile.result.current.steerRestart.open).toBe(false);
  });

  it("closes and sends nothing when the active turn changes to another turn id", () => {
    const { handle, tile, queueSteerNow } = setupWaiting({
      activeTurn: runningTurn("turn-1"),
      item: { ...queuedRow(), status: "pending", settings: SETTINGS },
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    expect(tile.result.current.steerRestart.open).toBe(true);
    const staleConfirm = tile.result.current.steerRestart.onRestart;

    act(() => {
      handle.store.setState({ activeTurn: runningTurn("turn-2") });
    });

    expect(tile.result.current.steerRestart.open).toBe(false);

    act(() => {
      staleConfirm();
    });
    expect(queueSteerNow).not.toHaveBeenCalled();
  });

  it.each<{
    readonly name: string;
    readonly mutate: (handle: ChatSessionStoreHandle) => void;
  }>([
    {
      name: "item is removed from the queue",
      mutate: (handle) => {
        handle.store.setState({ queue: { status: "idle", items: [] } });
      },
    },
    {
      name: "item becomes paused",
      mutate: (handle) => {
        handle.store.setState({
          queue: {
            status: "idle",
            items: [{ ...queuedRow(), status: "paused" }],
          },
        });
      },
    },
    {
      name: "item is promoted to steer_requested",
      mutate: (handle) => {
        handle.store.setState({
          queue: {
            status: "idle",
            items: [
              {
                ...queuedRow(),
                delivery: "same_turn",
                status: "steer_requested",
              },
            ],
          },
        });
      },
    },
    {
      name: "item updatedAt changes",
      mutate: (handle) => {
        handle.store.setState({
          queue: {
            status: "idle",
            items: [{ ...queuedRow(), updatedAt: 2 }],
          },
        });
      },
    },
    {
      name: "running turn ends",
      mutate: (handle) => {
        handle.store.setState({ activeTurn: null, runStatus: "idle" });
      },
    },
  ])("closes and sends nothing when $name", ({ mutate }) => {
    const { handle, tile, queueSteerNow } = setupWaiting({
      activeTurn: runningTurn("turn-1"),
      item: { ...queuedRow(), status: "pending", settings: SETTINGS },
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    expect(tile.result.current.steerRestart.open).toBe(true);
    const staleConfirm = tile.result.current.steerRestart.onRestart;

    act(() => {
      mutate(handle);
    });

    expect(tile.result.current.steerRestart.open).toBe(false);

    act(() => {
      staleConfirm();
    });
    expect(queueSteerNow).not.toHaveBeenCalled();
  });

  it("refuses to confirm or open while a queueSteerNow for the item is in flight", () => {
    const { handle, sent } = openRunningChatOn(true);
    const queueSteerNow = vi.fn<ChatActions["queueSteerNow"]>(() => "steer-2");
    const tile = renderHook(() =>
      useChatQueueActions(tileInput(handle, "tile-a", queueSteerNow)),
    );

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    expect(tile.result.current.steerRestart.open).toBe(true);

    // Another source dispatches a queueSteerNow for the same item, leaving it in flight.
    act(() => {
      handle.store.getState().queueSteerNow("queue-1", null, false, {
        initiatorId: "tile-other",
        editSettings: null,
      });
    });
    expect(sent.filter((frame) => frame.kind === "queueSteerNow")).toHaveLength(
      1,
    );

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });
    expect(queueSteerNow).not.toHaveBeenCalled();
    expect(tile.result.current.steerRestart.open).toBe(false);

    // Calling explainWaitingSend while the frame is still in flight does not open.
    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    expect(tile.result.current.steerRestart.open).toBe(false);
  });

  it("sends exactly one frame when two panes open the same waiting item and both confirm", () => {
    const { handle, sent } = openRunningChatOn(true);
    const realSteer: ChatActions["queueSteerNow"] = (
      queueItemId,
      newSettings,
      restartConfirmed,
      options,
    ) =>
      handle.store
        .getState()
        .queueSteerNow(queueItemId, newSettings, restartConfirmed, options);
    const tileA = renderHook(() =>
      useChatQueueActions(tileInput(handle, "tile-a", realSteer)),
    );
    const tileB = renderHook(() =>
      useChatQueueActions(tileInput(handle, "tile-b", realSteer)),
    );

    act(() => {
      tileA.result.current.waitingSend.open("queue-1");
      tileB.result.current.waitingSend.open("queue-1");
    });
    expect(tileA.result.current.steerRestart.open).toBe(true);
    expect(tileB.result.current.steerRestart.open).toBe(true);

    act(() => {
      tileA.result.current.steerRestart.onRestart();
    });
    act(() => {
      tileB.result.current.steerRestart.onRestart();
    });

    expect(sent.filter((frame) => frame.kind === "queueSteerNow")).toHaveLength(
      1,
    );
  });

  it("stays closed when no turn is running or the queue item is unknown", () => {
    const idle = setupWaiting({
      activeTurn: null,
      item: { ...queuedRow(), status: "pending", settings: SETTINGS },
    });
    act(() => {
      idle.tile.result.current.waitingSend.open("queue-1");
    });
    expect(idle.tile.result.current.steerRestart.open).toBe(false);
    expect(idle.queueSteerNow).not.toHaveBeenCalled();

    const running = setupWaiting({
      activeTurn: runningTurn("turn-1"),
      item: { ...queuedRow(), status: "pending", settings: SETTINGS },
    });
    act(() => {
      running.tile.result.current.waitingSend.open("queue-missing");
    });
    expect(running.tile.result.current.steerRestart.open).toBe(false);
    expect(running.queueSteerNow).not.toHaveBeenCalled();
  });

  function setupSendNowChat(input: {
    readonly items: ReadonlyArray<ChatQueuedPromptItem>;
    readonly activeTurn: ChatActiveTurn;
  }) {
    const chat = openRunningChatOn(true);
    chat.handle.store.setState({
      activeTurn: input.activeTurn,
      queue: { status: "idle", items: [...input.items] },
    });
    const realSteer: ChatActions["queueSteerNow"] = (
      queueItemId,
      newSettings,
      restartConfirmed,
      options,
    ) =>
      chat.handle.store
        .getState()
        .queueSteerNow(queueItemId, newSettings, restartConfirmed, options);
    const tile = renderHook(() =>
      useChatQueueActions(tileInput(chat.handle, "tile-a", realSteer)),
    );
    const steerFrames = () =>
      chat.sent.flatMap((frame) =>
        frame.kind === "queueSteerNow" ? [frame] : [],
      );
    return { ...chat, tile, steerFrames };
  }

  it("keeps B's waiting dialog and identity intact when A's Send now refusal arrives late, sending zero confirmed frames for A", () => {
    const steeringTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      sameTurnSteeringSupported: true,
    };
    const itemA: ChatQueuedPromptItem = {
      ...queuedRow(),
      queueItemId: "queue-a",
      messageId: "queued-message-a",
      status: "fallback",
      settings: SETTINGS,
      updatedAt: 1,
    };
    const itemB: ChatQueuedPromptItem = {
      ...queuedRow(),
      queueItemId: "queue-b",
      messageId: "queued-message-b",
      status: "fallback",
      settings: SETTINGS,
      updatedAt: 1,
    };
    const { callbacks, tile, steerFrames } = setupSendNowChat({
      items: [itemA, itemB],
      activeTurn: steeringTurn,
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-a");
    });
    act(() => {
      tile.result.current.steerRestart.onRestart();
    });
    const [frameA] = steerFrames();
    expect(frameA).toEqual(
      expect.objectContaining({
        queueItemId: "queue-a",
        restartConfirmed: false,
      }),
    );

    act(() => {
      tile.result.current.waitingSend.open("queue-b");
    });
    const identityB = tile.result.current.steerRestart.identity;
    const waitingB = tile.result.current.steerRestart.waiting;
    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(waitingB?.kind).toBe("send_now");

    act(() => {
      ack(callbacks, {
        clientActionId: frameA.clientActionId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
        steerRestartReasons: ["images"],
      });
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.identity).toBe(identityB);
    expect(tile.result.current.steerRestart.waiting).toEqual(waitingB);
    expect(tile.result.current.steerRestart.reasons).toEqual([]);

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    expect(
      steerFrames().filter(
        (frame) => frame.queueItemId === "queue-a" && frame.restartConfirmed,
      ),
    ).toEqual([]);
    expect(
      steerFrames().filter((frame) => frame.queueItemId === "queue-b"),
    ).toEqual([
      expect.objectContaining({
        queueItemId: "queue-b",
        restartConfirmed: false,
      }),
    ]);
  });

  it("drops a stale Send now refusal after the item is edited and opens send_now again", () => {
    const steeringTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      sameTurnSteeringSupported: true,
    };
    const { handle, callbacks, tile, steerFrames } = setupSendNowChat({
      items: [
        {
          ...queuedRow(),
          status: "fallback",
          settings: SETTINGS,
          updatedAt: 1,
        },
      ],
      activeTurn: steeringTurn,
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    act(() => {
      tile.result.current.steerRestart.onRestart();
    });
    const [frame1] = steerFrames();

    act(() => {
      ack(callbacks, {
        clientActionId: frame1.clientActionId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
        steerRestartReasons: ["images"],
      });
    });

    act(() => {
      handle.store.setState({
        queue: {
          status: "idle",
          items: [
            {
              ...queuedRow(),
              message: {
                kind: "user",
                content: textDoc("edited"),
                browserAnnotations: [],
              },
              status: "fallback",
              settings: SETTINGS,
              updatedAt: 2,
            },
          ],
        },
      });
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.waiting?.kind).toBe("send_now");
    expect(tile.result.current.steerRestart.reasons).toEqual([]);
    expect(handle.store.getState().steerRestartRefusals).toEqual([]);
    expect(steerFrames().filter((frame) => frame.restartConfirmed)).toEqual([]);
  });

  it("drops a Send now refusal that arrived while no turn ran and opens send_now on the next turn", () => {
    const steeringTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      sameTurnSteeringSupported: true,
    };
    const { handle, callbacks, tile, steerFrames } = setupSendNowChat({
      items: [
        {
          ...queuedRow(),
          status: "fallback",
          settings: SETTINGS,
          updatedAt: 1,
        },
      ],
      activeTurn: steeringTurn,
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    act(() => {
      tile.result.current.steerRestart.onRestart();
    });
    const [frame1] = steerFrames();

    act(() => {
      callbacks.onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: NODE_ID,
        runStatus: "idle",
        activeTurn: null,
      });
      ack(callbacks, {
        clientActionId: frame1.clientActionId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
        steerRestartReasons: ["images"],
      });
      callbacks.onTurnStateChanged({
        kind: "turnStateChanged",
        hasBinaryPayload: false,
        epicId: "epic-1",
        chatId: NODE_ID,
        runStatus: "running",
        activeTurn: {
          ...runningTurn("turn-2"),
          sameTurnSteeringSupported: true,
        },
      });
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.waiting?.kind).toBe("send_now");
    expect(tile.result.current.steerRestart.reasons).toEqual([]);
    expect(handle.store.getState().steerRestartRefusals).toEqual([]);
    expect(steerFrames().filter((frame) => frame.restartConfirmed)).toEqual([]);
  });

  it("holds a Send now refusal quietly until explainWaitingSend opens the restart dialog, then confirms once and removes the refusal", () => {
    const steeringTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      sameTurnSteeringSupported: true,
    };
    const { handle, callbacks, tile, steerFrames } = setupSendNowChat({
      items: [
        {
          ...queuedRow(),
          status: "fallback",
          settings: SETTINGS,
          updatedAt: 1,
        },
      ],
      activeTurn: steeringTurn,
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    act(() => {
      tile.result.current.steerRestart.onRestart();
    });
    const [frame1] = steerFrames();

    act(() => {
      ack(callbacks, {
        clientActionId: frame1.clientActionId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
        steerRestartReasons: ["images"],
      });
    });

    expect(tile.result.current.steerRestart.open).toBe(false);
    expect(handle.store.getState().steerRestartRefusals).toHaveLength(1);

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.reasons).toEqual(["images"]);
    expect(tile.result.current.steerRestart.waiting).toBeNull();

    act(() => {
      tile.result.current.steerRestart.onRestart();
    });

    expect(steerFrames().filter((frame) => frame.restartConfirmed)).toEqual([
      expect.objectContaining({
        queueItemId: "queue-1",
        newSettings: null,
        restartConfirmed: true,
      }),
    ]);
    expect(tile.result.current.steerRestart.open).toBe(false);
    expect(handle.store.getState().steerRestartRefusals).toEqual([]);
  });

  it("keeps the held Send now refusal when Wait closes the restart dialog so a second tap opens it again", () => {
    const steeringTurn: ChatActiveTurn = {
      ...runningTurn("turn-1"),
      sameTurnSteeringSupported: true,
    };
    const { handle, callbacks, tile, steerFrames } = setupSendNowChat({
      items: [
        {
          ...queuedRow(),
          status: "fallback",
          settings: SETTINGS,
          updatedAt: 1,
        },
      ],
      activeTurn: steeringTurn,
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    act(() => {
      tile.result.current.steerRestart.onRestart();
    });
    const [frame1] = steerFrames();

    act(() => {
      ack(callbacks, {
        clientActionId: frame1.clientActionId,
        action: "queueSteerNow",
        refusedUnconfirmed: true,
        steerRestartReasons: ["images"],
      });
    });

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });
    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.reasons).toEqual(["images"]);
    expect(tile.result.current.steerRestart.waiting).toBeNull();

    act(() => {
      tile.result.current.steerRestart.onOpenChange(false);
    });

    expect(tile.result.current.steerRestart.open).toBe(false);
    expect(steerFrames().filter((frame) => frame.restartConfirmed)).toEqual([]);
    expect(handle.store.getState().steerRestartRefusals).toHaveLength(1);

    act(() => {
      tile.result.current.waitingSend.open("queue-1");
    });

    expect(tile.result.current.steerRestart.open).toBe(true);
    expect(tile.result.current.steerRestart.reasons).toEqual(["images"]);
    expect(tile.result.current.steerRestart.waiting).toBeNull();
  });

  describe("waitingSend offers", () => {
    it("offers send_now when steering is supported and settings match, and end_turn when settings differ or steering is unsupported", () => {
      const steeringTurn: ChatActiveTurn = {
        ...runningTurn("turn-1"),
        sameTurnSteeringSupported: true,
      };
      const { handle, tile } = setupWaiting({
        activeTurn: steeringTurn,
        item: { ...queuedRow(), status: "pending", settings: SETTINGS },
      });

      expect(tile.result.current.waitingSend.offers.get("queue-1")).toEqual({
        queueItemId: "queue-1",
        action: "send_now",
        pending: false,
      });

      act(() => {
        handle.store.setState({
          activeTurn: {
            ...steeringTurn,
            harnessId: "claude",
            model: "claude-sonnet-4-5",
          },
        });
      });

      expect(tile.result.current.waitingSend.offers.get("queue-1")).toEqual({
        queueItemId: "queue-1",
        action: "end_turn",
        pending: false,
      });

      act(() => {
        handle.store.setState({
          activeTurn: {
            ...steeringTurn,
            sameTurnSteeringSupported: false,
          },
        });
      });

      expect(tile.result.current.waitingSend.offers.get("queue-1")).toEqual({
        queueItemId: "queue-1",
        action: "end_turn",
        pending: false,
      });
    });

    it("switches the offer to end_turn after a current host refusal of this tile's Send now", () => {
      const steeringTurn: ChatActiveTurn = {
        ...runningTurn("turn-1"),
        sameTurnSteeringSupported: true,
      };
      const { callbacks, tile, steerFrames } = setupSendNowChat({
        items: [
          {
            ...queuedRow(),
            status: "fallback",
            settings: SETTINGS,
            updatedAt: 1,
          },
        ],
        activeTurn: steeringTurn,
      });

      expect(tile.result.current.waitingSend.offers.get("queue-1")).toEqual({
        queueItemId: "queue-1",
        action: "send_now",
        pending: false,
      });

      act(() => {
        tile.result.current.waitingSend.open("queue-1");
      });
      act(() => {
        tile.result.current.steerRestart.onRestart();
      });
      const [frame] = steerFrames();

      act(() => {
        ack(callbacks, {
          clientActionId: frame.clientActionId,
          action: "queueSteerNow",
          refusedUnconfirmed: true,
          steerRestartReasons: ["images"],
        });
      });

      expect(tile.result.current.waitingSend.offers.get("queue-1")).toEqual({
        queueItemId: "queue-1",
        action: "end_turn",
        pending: false,
      });
    });

    it("marks the offer pending while a queueSteerNow frame is in flight and clears pending once the host answers", () => {
      const steeringTurn: ChatActiveTurn = {
        ...runningTurn("turn-1"),
        sameTurnSteeringSupported: true,
      };
      const { callbacks, tile, steerFrames } = setupSendNowChat({
        items: [
          {
            ...queuedRow(),
            status: "pending",
            settings: SETTINGS,
            updatedAt: 1,
          },
        ],
        activeTurn: steeringTurn,
      });

      act(() => {
        tile.result.current.waitingSend.open("queue-1");
      });
      act(() => {
        tile.result.current.steerRestart.onRestart();
      });
      const [frame] = steerFrames();

      expect(tile.result.current.waitingSend.offers.get("queue-1")).toEqual({
        queueItemId: "queue-1",
        action: "send_now",
        pending: true,
      });

      act(() => {
        ack(callbacks, {
          clientActionId: frame.clientActionId,
          action: "queueSteerNow",
          refusedUnconfirmed: false,
        });
      });

      expect(tile.result.current.waitingSend.offers.get("queue-1")).toEqual({
        queueItemId: "queue-1",
        action: "send_now",
        pending: false,
      });
    });

    it("omits the offer when read-only, disconnected, or the turn is stopping", () => {
      const steeringTurn: ChatActiveTurn = {
        ...runningTurn("turn-1"),
        sameTurnSteeringSupported: true,
      };
      const { handle, tile } = setupWaiting({
        activeTurn: steeringTurn,
        item: { ...queuedRow(), status: "pending", settings: SETTINGS },
      });

      expect(tile.result.current.waitingSend.offers.has("queue-1")).toBe(true);

      act(() => {
        handle.store.setState({
          access: { role: "viewer", ownerUserId: "user-1", canAct: false },
        });
      });
      expect(tile.result.current.waitingSend.offers.has("queue-1")).toBe(false);

      act(() => {
        handle.store.setState({
          access: { role: "owner", ownerUserId: "user-1", canAct: true },
          connectionStatus: "reconnecting",
        });
      });
      expect(tile.result.current.waitingSend.offers.has("queue-1")).toBe(false);

      act(() => {
        handle.store.setState({
          connectionStatus: "open",
          activeTurn: { ...steeringTurn, status: "stopping" },
        });
      });
      expect(tile.result.current.waitingSend.offers.has("queue-1")).toBe(false);
    });

    it("offers nothing for a message already set to end the turn at its next step gap, and a tap sends nothing", () => {
      const { tile, queueSteerNow } = setupWaiting({
        activeTurn: runningTurn("turn-1"),
        item: {
          ...queuedRow(),
          status: "steer_requested",
          targetTurnId: "turn-1",
          steerRequest: {
            mode: "interrupt_restart",
            targetTurnId: "turn-1",
            requestedAt: 2,
          },
          settings: OTHER_SETTINGS,
        },
      });

      expect(tile.result.current.waitingSend.offers.has("queue-1")).toBe(false);

      act(() => {
        tile.result.current.waitingSend.open("queue-1");
      });

      expect(tile.result.current.steerRestart.open).toBe(false);
      expect(queueSteerNow).not.toHaveBeenCalled();
    });

    it("keeps the same waitingSend object across an unrelated streamed-token store update", () => {
      const steeringTurn: ChatActiveTurn = {
        ...runningTurn("turn-1"),
        sameTurnSteeringSupported: true,
      };
      const { handle, tile } = setupWaiting({
        activeTurn: steeringTurn,
        item: { ...queuedRow(), status: "pending", settings: SETTINGS },
      });

      const before = tile.result.current.waitingSend;

      act(() => {
        handle.store.setState({
          liveAssistantMessage: {
            turnId: "turn-1",
            startedAt: 100,
            blocksVersion: 1,
            imageResolutions: [],
            imageResolutionsVersion: 0,
            timestamp: 101,
            blocks: [
              {
                type: "text",
                blockId: "text-1",
                status: "streaming",
                timestamp: 101,
                text: "streaming token",
                providerNotice: null,
              },
            ],
            sender: {
              type: "agent",
              harnessId: "codex",
              agentId: "codex-agent",
              displayName: "Codex",
              reply: { expectsReply: false },
              inReplyTo: null,
            },
            reasoningEffort: null,
            serviceTier: null,
          },
        });
      });

      expect(tile.result.current.waitingSend).toBe(before);
    });
  });
});

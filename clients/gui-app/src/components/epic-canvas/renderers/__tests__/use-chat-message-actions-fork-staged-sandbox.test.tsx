import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { useChatMessageActions } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatMessageActionsInput } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatForkDialogTarget } from "@/components/chat/chat-fork-dialog";
import type { ChatActions } from "@/hooks/chats/use-chat-actions";
import { openChatClone } from "@/lib/chats/chat-clone-registry";
import { makeMessageAt } from "@/components/chat/__tests__/chat-message-fixtures";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));

// A mounted hook keeps its chat's clone flow registered: unmount every one.
afterEach(cleanup);

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "claude-sonnet",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

// Every member present and typed: a partial stub behind a cast would hide a
// newly called action from the compiler and fail only at runtime.
function chatActionsStub(): ChatActions {
  return {
    sendMessage: vi.fn(),
    deleteMessageSuffix: vi.fn(),
    editUserMessage: vi.fn(),
    revertFileChanges: vi.fn(),
    stopTurn: vi.fn(),
    stopBackgroundItem: vi.fn(),
    stopAllBackgroundItems: vi.fn(),
    stopBackgroundSession: vi.fn(),
    pauseQueue: vi.fn(),
    resumeQueue: vi.fn(),
    queueEdit: vi.fn(),
    queueSettingsUpdate: vi.fn(),
    submitQueueEdit: vi.fn(),
    checkSendDelivery: vi.fn(),
    restampQueuedItemSettings: vi.fn(),
    updateActivePermissionMode: vi.fn(),
    updateActiveProfile: vi.fn(),
    queueCancel: vi.fn(),
    queueReorder: vi.fn(),
    queueSteerNow: vi.fn(),
    queueAbortSteer: vi.fn(),
    approvalDecision: vi.fn(),
    fileEditApprovalDecision: vi.fn(),
    restoreCheckpoint: vi.fn(),
    interviewAnswer: vi.fn(),
    interviewSkip: vi.fn(),
    interviewDeliveryRetry: vi.fn(),
    ackFailedSendRestoration: vi.fn(),
    ackAcceptedAction: vi.fn(),
    takeSetupFailedRestoration: vi.fn(),
    messageDeliveryRestored: vi.fn(),
  };
}

function inputFor(
  setForkTarget: (target: ChatForkDialogTarget | null) => void,
): ChatMessageActionsInput {
  return {
    dispatchUi: vi.fn(),
    activeInlineEdit: null,
    canModifyMessages: true,
    sendWaits: false,
    sendWaitsRefusal: () => null,
    canAct: true,
    messageDelivery: null,
    setupCardShown: false,
    workingRowShown: false,
    interviewDeliveryRetryProtocolSupported: true,
    currentComposerSettings: SETTINGS,
    editSettings: SETTINGS,
    slashCatalog: null,
    mentionRoots: [],
    fallbackToGlobalMentionRoots: false,
    isActive: true,
    currentEpicId: "epic-1",
    node: { id: "chat-1", instanceId: "instance-1", name: "Chat" },
    chatTitle: null,
    forkParent: { kind: "known", parentId: null },
    messages: [],
    events: [],
    transcriptWindow: null,
    profile: { userId: "user-1", userName: "Tester", email: "t@example.com" },
    chatActions: chatActionsStub(),
    pendingActions: {},
    acceptedActions: {},
    confirmingDeleteMessageId: null,
    setForkTarget,
    worktreeBinding: null,
    revertOnEditOpen: false,
    revertOnEditRevertArtifacts: true,
    messageInput: true,
    queuedCount: 0,
    supplyFiles: supplyWithNoComputer,
    getDraftBlobBridgeSupported: () => true,
    getEditCommentsSupported: () => false,
  };
}

describe("an assistant message's fork action", () => {
  it("opens a plain fork at a completed message using its persisted id", () => {
    const setForkTarget =
      vi.fn<(target: ChatForkDialogTarget | null) => void>();
    const { result } = renderHook(() =>
      useChatMessageActions(inputFor(setForkTarget)),
    );
    const actions = result.current.messageActionsFor({
      ...makeMessageAt(1, "assistant", 1),
      completedAt: 2,
      persistentMessageId: "persisted-message-1",
    });
    if (actions?.type !== "assistant" || actions.fork === null) {
      throw new Error("expected a fork action");
    }
    const { fork } = actions;

    act(() => {
      fork.onFork();
    });

    expect(setForkTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceChatId: "chat-1",
        assistantMessageId: "persisted-message-1",
        initialHostId: null,
        onlyHostIds: null,
        stagedSandbox: null,
        carriesComposerDraft: false,
      }),
    );
  });

  it("offers no fork while the turn runs, though its question is answered", () => {
    const { result } = renderHook(() =>
      useChatMessageActions(inputFor(vi.fn())),
    );

    const actions = result.current.messageActionsFor({
      ...makeMessageAt(1, "assistant", 1),
      persistentMessageId: "message-1",
      runState: "running",
      segments: [
        {
          id: "interview-1",
          kind: "interview",
          status: "completed",
          toolName: null,
          questions: [],
          answers: [],
          draftAnswers: [],
          outcome: "answered",
          settlement: null,
          error: null,
          delivery: null,
          forkedWithoutAnswer: false,
        },
      ],
    });

    expect(actions).toMatchObject({ type: "assistant", fork: null });
  });
});

describe("the chat's clone flow, opened from beside its tile", () => {
  it("does not offer a fork until the thread’s bot is known", () => {
    renderHook(() =>
      useChatMessageActions({
        ...inputFor(vi.fn()),
        forkParent: { kind: "awaiting-bot" },
      }),
    );
    expect(openChatClone("chat-1")).toBe(false);
  });

  it("carries the draft from the whole-chat Clone button", () => {
    const setForkTarget =
      vi.fn<(target: ChatForkDialogTarget | null) => void>();
    const { result } = renderHook(() =>
      useChatMessageActions(inputFor(setForkTarget)),
    );
    act(() => {
      result.current.cloneChat();
    });
    expect(setForkTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceChatId: "chat-1",
        assistantMessageId: null,
        carriesComposerDraft: true,
      }),
    );
  });

  it("opens the fork dialog on the whole chat, carrying the draft, while the tile is mounted", () => {
    const setForkTarget =
      vi.fn<(target: ChatForkDialogTarget | null) => void>();
    const { unmount } = renderHook(() =>
      useChatMessageActions(inputFor(setForkTarget)),
    );

    act(() => {
      expect(openChatClone("chat-1")).toBe(true);
    });

    expect(setForkTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceChatId: "chat-1",
        assistantMessageId: null,
        initialHostId: null,
        onlyHostIds: null,
        stagedSandbox: null,
        carriesComposerDraft: true,
      }),
    );
    unmount();
    expect(openChatClone("chat-1")).toBe(false);
  });

  const CLONE_SOURCE = {
    epicId: "epic-1",
    chatId: "chat-1",
    sourceHostId: "host-1",
    sourceTileInstanceId: "instance-1",
  };

  it("forks in the originating pane and withdraws the action when it closes", () => {
    const firstPane = vi.fn();
    const secondPane = vi.fn();
    const first = renderHook(() => useChatMessageActions(inputFor(firstPane)));
    const second = inputFor(secondPane);
    renderHook(() =>
      useChatMessageActions({
        ...second,
        node: { ...second.node, instanceId: "instance-2" },
      }),
    );
    expect(openChatClone(CLONE_SOURCE)).toBe(true);
    expect(firstPane).toHaveBeenCalledTimes(1);
    first.unmount();
    expect(openChatClone(CLONE_SOURCE)).toBe(false);
    expect(secondPane).not.toHaveBeenCalled();
  });

  it("opens a published copy’s fork for the owner, not its serving computer", () => {
    const open = vi.fn();
    renderHook(() =>
      useChatMessageActions({ ...inputFor(open), ownerHostId: "owner" }),
    );
    expect(openChatClone(CLONE_SOURCE)).toBe(false);
    expect(openChatClone({ ...CLONE_SOURCE, sourceHostId: "owner" })).toBe(
      true,
    );
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("rejects the same tile id on a different source host", () => {
    const open = vi.fn();
    renderHook(() => useChatMessageActions(inputFor(open)));
    const other = { ...CLONE_SOURCE, sourceHostId: "host-2" };
    expect(openChatClone(other)).toBe(false);
    expect(open).not.toHaveBeenCalled();
  });
});

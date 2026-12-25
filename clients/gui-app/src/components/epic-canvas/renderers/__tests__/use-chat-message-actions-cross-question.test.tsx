import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FORK_ON_SOURCE_HOST,
  useChatMessageActions,
} from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatMessageActionsInput } from "@/components/epic-canvas/renderers/use-chat-message-actions";
import type { ChatForkDialogTarget } from "@/components/chat/chat-fork-dialog";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import { fakeChatActions } from "./use-chat-message-actions-fixtures";
import { supplyWithNoComputer } from "@/lib/composer/__tests__/supply-files-fixtures";

const cross = vi.hoisted(() => ({
  run: vi.fn<
    (input: { readonly worktreeIntent: WorktreeIntent | null }) => boolean
  >(),
}));
vi.mock("@/lib/chats/cross-question-thread", () => ({
  crossQuestionInThread: cross.run,
}));
vi.mock("@/components/epic-canvas/hooks/use-tab-host-id", () => ({
  useTabHostId: () => "host-1",
}));
vi.mock("@/hooks/host/use-tab-host-client", () => ({
  useTabHostClient: () => null,
}));
afterEach(cleanup);
beforeEach(() => cross.run.mockClear());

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
    chatActions: fakeChatActions(vi.fn()),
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
  };
}
describe("cross question fork action", () => {
  it("handles the cross question when the thread route succeeds", () => {
    cross.run.mockReturnValue(true);
    const set = vi.fn();
    const { result } = renderHook(() => useChatMessageActions(inputFor(set)));
    act(() =>
      result.current.forkAtAssistantMessage(
        "m1",
        "cross-question",
        "b1",
        FORK_ON_SOURCE_HOST,
      ),
    );
    expect(cross.run).toHaveBeenCalledWith({
      taskId: "epic-1",
      chatId: "chat-1",
      hostId: "host-1",
      assistantMessageId: "m1",
      interviewBlockId: "b1",
      messages: [],
      worktreeIntent: null,
    });
    expect(set).not.toHaveBeenCalled();
  });
  it("hands the thread route the chat's visible workspace", () => {
    cross.run.mockReturnValue(true);
    const { result } = renderHook(() =>
      useChatMessageActions({
        ...inputFor(vi.fn()),
        worktreeBinding: {
          entries: [
            {
              workspacePath: "/repo",
              mode: "local",
              repoIdentifier: null,
              worktreePath: null,
              branch: "development",
              isPrimary: true,
              isImported: false,
              setupState: "not_required",
              setupTerminalSessionId: null,
              setupExitCode: null,
              setupFailedAt: null,
              createdAt: 0,
              ownedSubmodules: [],
            },
          ],
        },
      }),
    );
    act(() =>
      result.current.forkAtAssistantMessage(
        "m1",
        "cross-question",
        "b1",
        FORK_ON_SOURCE_HOST,
      ),
    );
    const intent = cross.run.mock.calls[0][0].worktreeIntent;
    expect(intent?.entries.map((entry) => entry.workspacePath)).toEqual([
      "/repo",
    ]);
  });
  it("hands the thread route a no-folder workspace for a chat that runs with no folder", () => {
    cross.run.mockReturnValue(true);
    const { result } = renderHook(() =>
      useChatMessageActions({
        ...inputFor(vi.fn()),
        worktreeBinding: { entries: [], workspaceMode: "folderless" },
      }),
    );
    act(() =>
      result.current.forkAtAssistantMessage(
        "m1",
        "cross-question",
        "b1",
        FORK_ON_SOURCE_HOST,
      ),
    );
    expect(cross.run.mock.calls[0][0].worktreeIntent).toEqual({ entries: [] });
  });
  it("opens the cross question fork dialog when thread routing declines", () => {
    cross.run.mockReturnValue(false);
    const set = vi.fn();
    const { result } = renderHook(() => useChatMessageActions(inputFor(set)));
    act(() =>
      result.current.forkAtAssistantMessage(
        "m1",
        "cross-question",
        "b1",
        FORK_ON_SOURCE_HOST,
      ),
    );
    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({ forkMode: "cross-question" }),
    );
  });
  it.each(["plain", "ab-worktree"] as const)(
    "does not route %s through Cross Question",
    (mode) => {
      const set = vi.fn();
      const { result } = renderHook(() => useChatMessageActions(inputFor(set)));
      act(() =>
        result.current.forkAtAssistantMessage(
          "m1",
          mode,
          "b1",
          FORK_ON_SOURCE_HOST,
        ),
      );
      expect(cross.run).not.toHaveBeenCalled();
    },
  );
  it("does not route a missing block id", () => {
    const set = vi.fn();
    const { result } = renderHook(() => useChatMessageActions(inputFor(set)));
    act(() =>
      result.current.forkAtAssistantMessage(
        "m1",
        "cross-question",
        null,
        FORK_ON_SOURCE_HOST,
      ),
    );
    expect(cross.run).not.toHaveBeenCalled();
  });
});

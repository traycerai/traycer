import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import {
  HostRequestAbortedError,
  HostRpcError,
} from "@traycer-clients/shared/host-transport/host-messenger";
import { HOST_OWNER_CHANGED_MESSAGE } from "@/lib/host/host-owner";
import {
  installHostDirectoryRows,
  resetHostDirectoryRows,
  sandboxHostEntry,
} from "@/lib/sandboxes/__tests__/sandbox-host-directory-fixture";
import type { ChatRunSettings } from "@traycer/protocol/host/agent/gui/subscribe";
import type { JsonContent } from "@traycer/protocol/common/registry";
import {
  createChatRequestSchemaV15,
  createChatRequestSchemaV16,
  type CreateChatResponseV12,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { WorktreeIntent } from "@traycer/protocol/host/worktree-schemas";

import {
  sideChatPlacementForTile,
  startSideChat,
  type StartSideChatArgs,
} from "@/lib/commands/actions/start-side-chat";
import type { CreateChatCommand } from "@/lib/commands/actions/new-chat";
import { messageFiles, NO_FILES } from "@/lib/composer/message-files";
import { testWritePress } from "@/lib/composer/__tests__/file-attachment-fixtures";
import {
  deviceFile,
  docOfDeviceFiles,
  fileComputer,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import type { CreateChatMutationInput } from "@/hooks/epic/use-epic-chat-mutations";
import { Analytics, AnalyticsEvent } from "@/lib/analytics";
import { setMobileApp } from "@/lib/mobile-app";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  installDesktopUndeliveredSends,
  resetUndeliveredSendsForTests,
} from "@/lib/persist/undelivered-sends-port";
import {
  selectInitialChatHandoff,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import { useModelStandInStore } from "@/stores/composer/model-stand-in-store";

// The directory's LOCAL host id - the machine typing, deliberately distinct
// from `HOST_ID` (the target host the fork is created on) below, so a reader
// quietly replaced by the target host fails alongside one replaced by a
// constant. `startSideChat` reads this through `readLocalHostIdSnapshot()`
// at call time, so the module has to be mocked rather than left real.
const hostRuntimeMocks = vi.hoisted(() => ({
  getLocalHostId: vi.fn<() => string | null>(() => "host-local-typing"),
}));

vi.mock("@/lib/host/runtime", () => ({
  getHostBindingSnapshot: () => ({
    directory: { getLocalHostId: hostRuntimeMocks.getLocalHostId },
  }),
}));

const shown = vi.hoisted(() => ({ lines: [] as string[] }));
vi.mock("@/lib/reportable-error-toast", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/reportable-error-toast")>()),
  reportableWarningToast: (line: string) => void shown.lines.push(line),
}));

const EPIC_ID = "epic-side-chat";
const TAB_ID = "tab-side-chat";
const HOST_ID = "host-1";
const USER_ID = "user-1";
const SOURCE_CHAT_ID = "source-chat-1";

const SETTINGS: ChatRunSettings = {
  ultracode: false,
  harnessId: "claude",
  model: "sonnet-4.5",
  permissionMode: "supervised",
  reasoningEffort: null,
  serviceTier: null,
  agentMode: "regular",
  profileId: null,
};

const QUESTION_CONTENT: JsonContent = {
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "why is it slow?" }] },
  ],
};

const EMPTY_CONTENT: JsonContent = {
  type: "doc",
  content: [{ type: "paragraph" }],
};

const WORKTREE_INTENT: WorktreeIntent = {
  entries: [
    {
      kind: "local",
      workspacePath: "/repo",
      repoIdentifier: { owner: "traycerai", repo: "repo" },
      isPrimary: true,
    },
  ],
};

interface CreateChatCall {
  readonly request: CreateChatMutationInput;
  readonly onSuccess: (result: CreateChatResponseV12) => void;
  readonly onError: (error: HostRpcError) => void;
}

function createChatRecorder(): {
  readonly calls: CreateChatCall[];
  readonly createChat: CreateChatCommand;
} {
  const calls: CreateChatCall[] = [];
  return {
    calls,
    createChat: (request, callbacks) => {
      calls.push({
        request,
        onSuccess: callbacks.onSuccess,
        onError: callbacks.onError,
      });
    },
  };
}

function resetCanvasStore(): void {
  useEpicCanvasStore.setState({
    tabsById: {},
    openTabOrder: [],
    activeTabId: null,
    mostRecentTabIdByEpicId: {},
    artifactTreeByEpicId: {},
    selfDeletedArtifactIds: new Set<string>(),
    preAckRootCreatesByEpic: {},
    pendingRootCreatesByEpic: {},
  });
}

function baseArgs(overrides: Partial<StartSideChatArgs>): StartSideChatArgs {
  const recorder = createChatRecorder();
  return {
    epicId: EPIC_ID,
    tabId: TAB_ID,
    hostId: HOST_ID,
    hostOwner: null,
    userId: USER_ID,
    sourceChatId: SOURCE_CHAT_ID,
    sourceChatTitle: "",
    sourceOwnerUserId: null,
    command: "side",
    content: QUESTION_CONTENT,
    files: NO_FILES,
    settings: SETTINGS,
    historyOverride: undefined,
    accountContext: { type: "PERSONAL" },
    worktreeIntent: null,
    placement: null,
    createChat: recorder.createChat,
    onHistoryUnavailable: vi.fn(),
    thread: null,
    ...overrides,
  };
}

function checkpointUnavailableError(): HostRpcError {
  return new HostRpcError({
    code: "E_FORK_CHECKPOINT_UNAVAILABLE",
    message: "Cannot fork chat because it has no assistant checkpoint yet.",
    requestId: "req-side-chat-1",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

function unrelatedError(): HostRpcError {
  return new HostRpcError({
    code: "RPC_ERROR",
    message: "host unreachable",
    requestId: "req-side-chat-2",
    method: "epic.createChat",
    fatalDetails: null,
  });
}

const scope = { hostId: HOST_ID, userId: USER_ID, epicId: EPIC_ID };

function threadOf(botChatId: string): StartSideChatArgs["thread"] {
  return { botChatId, open: vi.fn(), openCreated: vi.fn() };
}

describe("startSideChat", () => {
  beforeEach(() => {
    useModelStandInStore.setState({ byChatId: {} });
    resetCanvasStore();
    useInitialChatHandoffStore.getState().resetForTests();
    setMobileApp(false);
    hostRuntimeMocks.getLocalHostId.mockReset();
    hostRuntimeMocks.getLocalHostId.mockReturnValue("host-local-typing");
  });

  afterEach(() => {
    resetCanvasStore();
    useInitialChatHandoffStore.getState().resetForTests();
    resetUndeliveredSendsForTests();
    setMobileApp(false);
    vi.restoreAllMocks();
  });

  describe("a non-empty question", () => {
    it.each([null, threadOf("bot-1")])(
      "keeps the computer's owner with the waiting question and its create",
      (thread) => {
        const recorder = createChatRecorder();
        const hostOwner = { kind: "user", id: USER_ID } as const;
        startSideChat(
          baseArgs({ createChat: recorder.createChat, hostOwner, thread }),
        );
        const { request } = recorder.calls[0];
        expect(request.hostOwner).toEqual(hostOwner);
        expect(
          selectInitialChatHandoff(useInitialChatHandoffStore.getState(), scope)
            ?.hostOwner,
        ).toEqual(hostOwner);
      },
    );

    it("notes no model for a side chat the host refused", () => {
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          historyOverride: { ...SETTINGS, model: "opus-4.5" },
        }),
      );
      recorder.calls[0].onError(unrelatedError());
      expect(useModelStandInStore.getState().byChatId).toEqual({});
    });

    it("notes the model that stands in for the person's own", () => {
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          historyOverride: { ...SETTINGS, model: "opus-4.5" },
        }),
      );
      const { chatId } = recorder.calls[0].request;
      expect(useModelStandInStore.getState().byChatId).toEqual({});

      recorder.calls[0].onSuccess({ chatId });
      expect(useModelStandInStore.getState().byChatId[chatId]).toMatchObject({
        chosenModel: "opus-4.5",
        usedModel: "sonnet-4.5",
      });
    });

    it("registers a pending handoff and sends a forkSource: latest create request", () => {
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          worktreeIntent: WORKTREE_INTENT,
          placement: {
            kind: "beside",
            paneId: "pane-1",
            category: "side-chat",
          },
        }),
      );

      expect(recorder.calls).toHaveLength(1);
      const { request } = recorder.calls[0];
      expect(request.parentId).toBe(SOURCE_CHAT_ID);
      expect(request.forkSource).toEqual({
        boundary: "latest",
        sourceChatId: SOURCE_CHAT_ID,
        sourceOwnerUserId: null,
      });
      expect(request.title.startsWith("Side - ")).toBe(true);
      expect(request.initialMessage?.sender).toEqual({
        type: "user",
        userId: USER_ID,
      });
      expect(request.worktreeIntent).toBe(WORKTREE_INTENT);
      expect(request.workspaceMode).toBe("inherit");

      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(handoff?.status).toBe("pending");
      expect(handoff?.placement).toEqual({
        kind: "beside",
        paneId: "pane-1",
        category: "side-chat",
      });
      expect(handoff?.messageId).toBe(request.initialMessage?.messageId);
      expect(handoff?.clientActionId).toBe(
        request.initialMessage?.clientActionId,
      );
    });

    it("sends the file the step settled with the first message", async () => {
      const file = await deviceFile("a.csv");
      const content = docOfDeviceFiles([file]);
      const computer = fileComputer({
        hostId: HOST_ID,
        files: [file],
        held: [file],
      });
      const outcome = await computer.supply(
        content,
        testWritePress().press,
        null,
      );
      if (outcome.kind !== "supplied") throw new Error("not supplied");
      const recorder = createChatRecorder();

      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          content,
          files: outcome.files,
        }),
      );

      const sent = recorder.calls[0].request.initialMessage?.content;
      expect(
        messageFiles(sent ?? EMPTY_CONTENT).map(({ hash }) => hash),
      ).toEqual([file.hash]);
    });

    it("does not create a side chat for a file the step did not settle", async () => {
      const file = await deviceFile("a.csv");
      const recorder = createChatRecorder();

      expect(
        startSideChat(
          baseArgs({
            createChat: recorder.createChat,
            content: docOfDeviceFiles([file]),
          }),
        ),
      ).toBeNull();
      expect(recorder.calls).toEqual([]);
    });

    it("does not create a side chat when main cannot save its first message", () => {
      const recorder = createChatRecorder();
      installDesktopUndeliveredSends({
        call: () => ({ kind: "unavailable", reason: "index unread" }),
        onChange: () => ({ dispose: () => undefined }),
      });

      expect(
        startSideChat(baseArgs({ createChat: recorder.createChat })),
      ).toBeNull();
      expect(recorder.calls).toEqual([]);
      expect(
        selectInitialChatHandoff(useInitialChatHandoffStore.getState(), scope),
      ).toBeNull();
    });

    // `sentFromHostId` names the machine the user is TYPING on (the local
    // host), never `hostId` (`HOST_ID`, the source tab's bound host the fork
    // is created on). The suite's default local id ("host-local-typing")
    // already diverges from that target.
    it("stamps the initial message's sentFromHostId with the local host id, not the target host", () => {
      const recorder = createChatRecorder();
      startSideChat(baseArgs({ createChat: recorder.createChat }));

      const { request } = recorder.calls[0];
      expect(request.hostId).toBe(HOST_ID);
      expect(request.initialMessage?.sentFromHostId).toBe("host-local-typing");
    });

    it("sends a null sentFromHostId when the directory has no local host", () => {
      hostRuntimeMocks.getLocalHostId.mockReturnValue(null);
      const recorder = createChatRecorder();
      startSideChat(baseArgs({ createChat: recorder.createChat }));

      const { request } = recorder.calls[0];
      expect(request.initialMessage?.sentFromHostId ?? null).toBeNull();
    });

    it("uses folderless workspaceMode for a null worktreeIntent", () => {
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({ createChat: recorder.createChat, worktreeIntent: null }),
      );

      expect(recorder.calls[0].request.workspaceMode).toBe("folderless");
      expect(recorder.calls[0].request.worktreeIntent).toBeNull();
    });

    it("marks the handoff sending once the host confirms the initial turn started", () => {
      const recorder = createChatRecorder();
      startSideChat(baseArgs({ createChat: recorder.createChat }));

      recorder.calls[0].onSuccess({
        chatId: "forked-chat",
        initialTurnStarted: true,
      });

      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(handoff?.status).toBe("sending");
    });

    it("invalidates the handoff when the caller cancels before the create answers", () => {
      const recorder = createChatRecorder();
      const started = startSideChat(
        baseArgs({ createChat: recorder.createChat }),
      );

      // The tile unmounted while the create was still in flight. Without this
      // the handoff outlives it and a late answer still opens + sends.
      started?.cancel();
      recorder.calls[0].onSuccess({ chatId: "forked-chat" });

      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(handoff?.status).toBe("failed");
    });

    it("leaves the handoff non-sending when initialTurnStarted is absent", () => {
      const recorder = createChatRecorder();
      startSideChat(baseArgs({ createChat: recorder.createChat }));

      recorder.calls[0].onSuccess({ chatId: "forked-chat" });

      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(handoff?.status).toBe("pending");
    });

    it("retries settings-only exactly once after a checkpoint-unavailable refusal", () => {
      const onHistoryUnavailable = vi.fn();
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({ createChat: recorder.createChat, onHistoryUnavailable }),
      );

      expect(recorder.calls).toHaveLength(1);
      recorder.calls[0].onError(checkpointUnavailableError());

      expect(onHistoryUnavailable).toHaveBeenCalledTimes(1);
      expect(onHistoryUnavailable).toHaveBeenCalledWith("no-checkpoint");
      expect(recorder.calls).toHaveLength(2);
      expect(recorder.calls[1].request.forkSource).toBeNull();
      expect(recorder.calls[1].request.chatId).toBe(
        recorder.calls[0].request.chatId,
      );

      recorder.calls[1].onError(unrelatedError());
      expect(recorder.calls).toHaveLength(2);
      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(handoff?.status).toBe("failed");
    });

    it("does not retry a non-recoverable failure on the first attempt", () => {
      const onHistoryUnavailable = vi.fn();
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({ createChat: recorder.createChat, onHistoryUnavailable }),
      );

      recorder.calls[0].onError(unrelatedError());

      expect(onHistoryUnavailable).not.toHaveBeenCalled();
      expect(recorder.calls).toHaveLength(1);
      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(handoff?.status).toBe("failed");
    });

    it("tracks ChatForked with include_history true on the fork success, false after the settings-only retry", () => {
      const track = vi.spyOn(Analytics.getInstance(), "track");
      const onHistoryUnavailable = vi.fn();
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({ createChat: recorder.createChat, onHistoryUnavailable }),
      );

      recorder.calls[0].onSuccess({
        chatId: "forked-chat",
        initialTurnStarted: true,
      });
      expect(track).toHaveBeenCalledWith(
        AnalyticsEvent.ChatForked,
        expect.objectContaining({ include_history: true }),
      );
      track.mockClear();

      const recorder2 = createChatRecorder();
      startSideChat(
        baseArgs({ createChat: recorder2.createChat, onHistoryUnavailable }),
      );
      recorder2.calls[0].onError(checkpointUnavailableError());
      recorder2.calls[1].onSuccess({
        chatId: "forked-chat-2",
        initialTurnStarted: true,
      });

      expect(track).toHaveBeenCalledWith(
        AnalyticsEvent.ChatForked,
        expect.objectContaining({ include_history: false }),
      );
    });
  });

  describe("in a bot's chat (thread set)", () => {
    const BOT_CHAT_ID = "bot-chat-1";

    it("forks the bot into a thread: thread and forkSource, parent the bot, prefixed title, the source's workspace", () => {
      const recorder = createChatRecorder();
      const open = vi.fn();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          sourceChatId: BOT_CHAT_ID,
          sourceOwnerUserId: "owner-1",
          worktreeIntent: WORKTREE_INTENT,
          placement: {
            kind: "beside",
            paneId: "pane-1",
            category: "side-chat",
          },
          thread: { botChatId: BOT_CHAT_ID, open, openCreated: vi.fn() },
        }),
      );

      expect(recorder.calls).toHaveLength(1);
      const { request } = recorder.calls[0];
      expect(request).toEqual({
        epicId: EPIC_ID,
        hostId: HOST_ID,
        hostOwner: null,
        parentId: BOT_CHAT_ID,
        title: "Side - why is it slow?",
        chatId: request.chatId,
        settings: SETTINGS,
        workspaceMode: "inherit",
        worktreeIntent: WORKTREE_INTENT,
        initialMessage: {
          messageId: request.initialMessage?.messageId,
          clientActionId: request.initialMessage?.clientActionId,
          content: QUESTION_CONTENT,
          sender: { type: "user", userId: USER_ID },
          settings: SETTINGS,
          accountContext: { type: "PERSONAL" },
          sentFromHostId: "host-local-typing",
        },
        forkSource: {
          boundary: "latest",
          sourceChatId: BOT_CHAT_ID,
          sourceOwnerUserId: "owner-1",
        },
        thread: {
          botChatId: BOT_CHAT_ID,
          anchorMessageId: null,
          anchorAt: null,
        },
      });

      // The ids are minted per call; each is a uuid.
      for (const id of [
        request.chatId,
        request.initialMessage?.messageId,
        request.initialMessage?.clientActionId,
      ]) {
        expect(id).toMatch(/^[0-9a-f-]{36}$/);
      }

      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(handoff?.worktreeIntent).toBe(WORKTREE_INTENT);
      expect(handoff?.placement).toBeNull();
    });

    it("sends no workspace when the source has none, so the host gives the thread its bot's", () => {
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          worktreeIntent: null,
          thread: threadOf(BOT_CHAT_ID),
        }),
      );

      const { request } = recorder.calls[0];
      expect(request.worktreeIntent ?? null).toBeNull();
      expect(request.workspaceMode).toBeUndefined();
    });

    it("in a thread's chat names that thread as the fork source and the bot as the thread's bot", () => {
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          sourceChatId: "sibling-thread-1",
          thread: threadOf(BOT_CHAT_ID),
        }),
      );

      const { request } = recorder.calls[0];
      expect(request.parentId).toBe(BOT_CHAT_ID);
      expect(request.thread?.botChatId).toBe(BOT_CHAT_ID);
      expect(request.forkSource).toMatchObject({
        boundary: "latest",
        sourceChatId: "sibling-thread-1",
      });
    });

    it("builds a request only a host that reads threads keeps: its thread is stripped at 1.5", () => {
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          thread: threadOf(BOT_CHAT_ID),
        }),
      );
      const { request } = recorder.calls[0];

      expect(createChatRequestSchemaV16.parse(request).thread).toEqual({
        botChatId: BOT_CHAT_ID,
        anchorMessageId: null,
        anchorAt: null,
      });
      expect("thread" in createChatRequestSchemaV15.parse(request)).toBe(false);
    });

    it("opens the thread's tab before the create answers", () => {
      const recorder = createChatRecorder();
      const open = vi.fn();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          thread: { botChatId: BOT_CHAT_ID, open, openCreated: vi.fn() },
        }),
      );

      expect(open).toHaveBeenCalledTimes(1);
      expect(open).toHaveBeenCalledWith(
        recorder.calls[0].request.chatId,
        "Side - why is it slow?",
      );
    });

    it("uses the BTW - prefix for /btw in a bot's chat", () => {
      const recorder = createChatRecorder();
      const open = vi.fn();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          command: "btw",
          thread: { botChatId: BOT_CHAT_ID, open, openCreated: vi.fn() },
        }),
      );

      expect(recorder.calls[0].request.title).toBe("BTW - why is it slow?");
      expect(open).toHaveBeenCalledExactlyOnceWith(
        recorder.calls[0].request.chatId,
        "BTW - why is it slow?",
      );
    });

    it("retries a recoverable fork refusal once without forkSource, still as a thread", () => {
      const onHistoryUnavailable = vi.fn();
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          onHistoryUnavailable,
          worktreeIntent: WORKTREE_INTENT,
          thread: threadOf(BOT_CHAT_ID),
        }),
      );

      recorder.calls[0].onError(checkpointUnavailableError());

      expect(onHistoryUnavailable).toHaveBeenCalledWith("no-checkpoint");
      expect(recorder.calls).toHaveLength(2);
      const retry = recorder.calls[1].request;
      expect(retry.forkSource).toBeNull();
      expect(retry.thread).toEqual({
        botChatId: BOT_CHAT_ID,
        anchorMessageId: null,
        anchorAt: null,
      });
      expect(retry.chatId).toBe(recorder.calls[0].request.chatId);
    });

    it("tracks ChatForked for a forked thread, without history after the retry", () => {
      const track = vi.spyOn(Analytics.getInstance(), "track");
      const first = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: first.createChat,
          thread: threadOf(BOT_CHAT_ID),
        }),
      );
      first.calls[0].onSuccess({ chatId: "t", initialTurnStarted: true });
      expect(track).toHaveBeenCalledWith(
        AnalyticsEvent.ChatForked,
        expect.objectContaining({ include_history: true }),
      );
      track.mockClear();

      const second = createChatRecorder();
      startSideChat(
        baseArgs({
          createChat: second.createChat,
          thread: threadOf(BOT_CHAT_ID),
        }),
      );
      second.calls[0].onError(checkpointUnavailableError());
      second.calls[1].onSuccess({ chatId: "t2", initialTurnStarted: true });
      expect(track).toHaveBeenCalledWith(
        AnalyticsEvent.ChatForked,
        expect.objectContaining({ include_history: false }),
      );
    });

    it("a bare /btw forks too, and opens the made thread where threads open, not as a placed tab", () => {
      const recorder = createChatRecorder();
      const open = vi.fn();
      const openCreated = vi.fn();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          content: EMPTY_CONTENT,
          placement: {
            kind: "beside",
            paneId: "pane-1",
            category: "side-chat",
          },
          thread: { botChatId: BOT_CHAT_ID, open, openCreated },
        }),
      );

      const { request } = recorder.calls[0];
      expect(request.initialMessage).toBeNull();
      expect(request.thread?.botChatId).toBe(BOT_CHAT_ID);
      expect(request.forkSource).toMatchObject({ boundary: "latest" });
      expect(open).not.toHaveBeenCalled();

      recorder.calls[0].onSuccess({ chatId: "made-thread" });

      expect(openCreated).toHaveBeenCalledExactlyOnceWith("made-thread", "");
      expect(open).not.toHaveBeenCalled();
    });

    it("a bare /btw on a titled source carries the prefixed source title to create and openCreated", () => {
      const recorder = createChatRecorder();
      const openCreated = vi.fn();
      startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          command: "btw",
          content: EMPTY_CONTENT,
          sourceChatTitle: "Auth refactor",
          thread: { botChatId: BOT_CHAT_ID, open: vi.fn(), openCreated },
        }),
      );

      expect(recorder.calls[0].request.title).toBe("BTW - Auth refactor");
      recorder.calls[0].onSuccess({ chatId: "made-thread" });
      expect(openCreated).toHaveBeenCalledExactlyOnceWith(
        "made-thread",
        "BTW - Auth refactor",
      );
    });
  });

  describe("created", () => {
    it("is true once the host accepts the create", async () => {
      const recorder = createChatRecorder();
      const started = startSideChat(
        baseArgs({ createChat: recorder.createChat }),
      );

      recorder.calls[0].onSuccess({ chatId: "forked-chat" });

      await expect(started?.created).resolves.toBe(true);
    });

    it("is false when the host refuses the create", async () => {
      const recorder = createChatRecorder();
      const started = startSideChat(
        baseArgs({ createChat: recorder.createChat }),
      );

      recorder.calls[0].onSuccess({
        chatId: "forked-chat",
        refusal: {
          kind: "missing-attachment-bytes",
          message: "The host could not find the image bytes.",
          remedy: "Retry the upload.",
        },
      });

      await expect(started?.created).resolves.toBe(false);
    });

    it("is false when the create fails with an error that is not recoverable", async () => {
      const recorder = createChatRecorder();
      const started = startSideChat(
        baseArgs({ createChat: recorder.createChat }),
      );

      recorder.calls[0].onError(unrelatedError());

      await expect(started?.created).resolves.toBe(false);
    });

    it.each([
      { left: "never left", mayHaveDispatched: false },
      { left: "may have left", mayHaveDispatched: true },
    ])(
      "is false for a new owner, and a create that $left",
      async ({ mayHaveDispatched }) => {
        shown.lines.length = 0;
        onTestFinished(resetHostDirectoryRows);
        installHostDirectoryRows([
          sandboxHostEntry(HOST_ID, { id: "team-1", name: "Team" }),
        ]);
        const recorder = createChatRecorder();
        const started = startSideChat(
          baseArgs({
            createChat: recorder.createChat,
            hostOwner: { kind: "user", id: USER_ID },
          }),
        );
        recorder.calls[0].onError(
          new HostRequestAbortedError({
            method: "epic.createChat",
            message: "Withdrawn before dispatch",
            requestId: "held-back",
            mayHaveDispatched,
          }),
        );

        await expect(started?.created).resolves.toBe(false);
        expect(shown.lines).toEqual(
          mayHaveDispatched ? [] : [HOST_OWNER_CHANGED_MESSAGE],
        );
      },
    );

    it("is true when the fork's recoverable refusal is followed by a success without history", async () => {
      const recorder = createChatRecorder();
      const started = startSideChat(
        baseArgs({ createChat: recorder.createChat }),
      );

      recorder.calls[0].onError(checkpointUnavailableError());
      recorder.calls[1].onSuccess({ chatId: "forked-chat" });

      await expect(started?.created).resolves.toBe(true);
    });

    it("is false when the retry without history fails too", async () => {
      const recorder = createChatRecorder();
      const started = startSideChat(
        baseArgs({ createChat: recorder.createChat }),
      );

      recorder.calls[0].onError(checkpointUnavailableError());
      recorder.calls[1].onError(unrelatedError());

      await expect(started?.created).resolves.toBe(false);
    });

    it("is false when the side chat is cancelled first", async () => {
      const recorder = createChatRecorder();
      const started = startSideChat(
        baseArgs({ createChat: recorder.createChat }),
      );

      started?.cancel();

      await expect(started?.created).resolves.toBe(false);
    });

    it("is true for a thread the host accepts", async () => {
      const recorder = createChatRecorder();
      const started = startSideChat(
        baseArgs({
          createChat: recorder.createChat,
          thread: threadOf("bot-chat-1"),
        }),
      );

      recorder.calls[0].onSuccess({ chatId: "t", initialTurnStarted: true });

      await expect(started?.created).resolves.toBe(true);
    });
  });

  describe("a bare /btw (empty content)", () => {
    it("sends initialMessage: null and registers no handoff", () => {
      const recorder = createChatRecorder();
      startSideChat(
        baseArgs({ createChat: recorder.createChat, content: EMPTY_CONTENT }),
      );

      expect(recorder.calls).toHaveLength(1);
      expect(recorder.calls[0].request.initialMessage).toBeNull();
      const handoff = selectInitialChatHandoff(
        useInitialChatHandoffStore.getState(),
        scope,
      );
      expect(handoff).toBeNull();
    });
  });
});

describe("sideChatPlacementForTile", () => {
  beforeEach(() => {
    resetCanvasStore();
    setMobileApp(false);
  });

  afterEach(() => {
    resetCanvasStore();
    setMobileApp(false);
  });

  it("names the pane holding the source chat's tile as a beside placement", () => {
    useEpicCanvasStore
      .getState()
      .seedEpic(EPIC_ID, { tabId: TAB_ID, name: "Epic" }, []);
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, {
      id: SOURCE_CHAT_ID,
      instanceId: "inst-source-chat",
      type: "chat",
      name: "Source chat",
      hostId: HOST_ID,
    });
    const paneId =
      useEpicCanvasStore.getState().canvasByTabId[TAB_ID]?.activePaneId ?? null;
    expect(paneId).not.toBeNull();

    const placement = sideChatPlacementForTile(TAB_ID, SOURCE_CHAT_ID);
    expect(placement).toEqual({
      kind: "beside",
      paneId,
      category: "side-chat",
    });
  });

  it("falls back to null (configured placement) for an unknown tab", () => {
    expect(sideChatPlacementForTile("unknown-tab", SOURCE_CHAT_ID)).toBeNull();
  });

  it("falls back to null (configured placement) when the chat is not on the canvas", () => {
    useEpicCanvasStore
      .getState()
      .seedEpic(EPIC_ID, { tabId: TAB_ID, name: "Epic" }, []);

    expect(sideChatPlacementForTile(TAB_ID, SOURCE_CHAT_ID)).toBeNull();
  });

  it("falls back to null (configured placement) on the mobile app regardless of canvas state", () => {
    useEpicCanvasStore
      .getState()
      .seedEpic(EPIC_ID, { tabId: TAB_ID, name: "Epic" }, []);
    useEpicCanvasStore.getState().openTileInTab(TAB_ID, {
      id: SOURCE_CHAT_ID,
      instanceId: "inst-source-chat",
      type: "chat",
      name: "Source chat",
      hostId: HOST_ID,
    });
    setMobileApp(true);

    expect(sideChatPlacementForTile(TAB_ID, SOURCE_CHAT_ID)).toBeNull();
  });
});

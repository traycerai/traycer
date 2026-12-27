import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { HostClient } from "@traycer-clients/shared/host-client/host-client";
import { mockLocalHostEntry } from "@traycer-clients/shared/host-client/mock/mock-host-directory";
import { MockHostMessenger } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import type {
  HostRequestAuthority,
  HostRequestOptions,
  RequestOfMethod,
  ResponseOfMethod,
} from "@traycer-clients/shared/host-transport/host-messenger";
import type { ChatRecordSummaryV116 } from "@traycer/protocol/host/epic/chat-records";
import type { EpicMigrationLesson } from "@traycer/protocol/host/epic/migration-lesson";
import type { StreamFrameEnvelope } from "@traycer/protocol/host-transport/stream-session";
import { createRequestContextFixture } from "@traycer-clients/shared/test-fixtures/request-context";
import { hostRpcRegistry, type HostRpcRegistry } from "@/lib/host";
import { createHostQueryInvalidator } from "@/lib/host/query-invalidator";
import { hostQueryKeys } from "@/lib/query-keys";
import {
  EpicSessionContext,
  EpicSessionHostClientContext,
  handleHostIds,
} from "@/lib/registries/epic-session-registry";
import { EpicMigrationModal } from "@/components/epic-canvas/dialogs/epic-migration-modal";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  invalidateEpicChatRecords,
  useEpicSyncChatRecords,
} from "@/hooks/chats/use-epic-chat-records";
import { useDictationInTask } from "@/lib/epics/writing-in-task";
import { EpicConversionLossDialog } from "@/components/epic-canvas/dialogs/epic-conversion-loss-dialog";
import { useAuthStore } from "@/stores/auth/auth-store";
import { useWhatsNewStore } from "@/stores/onboarding/whats-new-store";
import {
  lessonSnapshot,
  makeRig,
  makeRigOfTask,
  openRigWithoutRecords,
  parsed,
} from "@/stores/epics/open-epic/test-support/migration-lesson-stream-rig";

const HOST_ID = mockLocalHostEntry.hostId;
const EPOCH_ONE = "lesson-epoch-1";
const EPOCH_TWO = "lesson-epoch-2";
const FIRST_MIGRATED_AT = 42;
const DUE_COPY = "What changed in this task";
const LOST_DOCUMENT = {
  name: "Lost document",
  kind: "document",
  why: "lost",
} as const;
const REAL_SET_TIMEOUT = globalThis.setTimeout;
const REAL_CLEAR_TIMEOUT = globalThis.clearTimeout;

type ListResponse = ResponseOfMethod<HostRpcRegistry, "epic.listChatRecords">;
type CloseResponse = ResponseOfMethod<
  HostRpcRegistry,
  "epic.closeMigrationLesson"
>;

interface TaskProps {
  readonly revision: number;
  readonly dialogOpen: boolean;
  readonly tourOpen: boolean;
  readonly dictationEpicId: string | null;
  readonly dictationPending: boolean;
}

interface WindowTaskOptions {
  readonly ignoreCloseAbort: boolean;
  readonly epicId: string | undefined;
  readonly rigWithoutRecords?: boolean;
  readonly listAnswer: () => Promise<ListResponse>;
  readonly closeAnswer: () => Promise<CloseResponse>;
}

class LateAnswerMessenger extends MockHostMessenger<HostRpcRegistry> {
  override request<Method extends keyof HostRpcRegistry & string>(
    method: Method,
    params: RequestOfMethod<HostRpcRegistry, Method>,
    options: HostRequestOptions,
  ): Promise<ResponseOfMethod<HostRpcRegistry, Method>> {
    const authority: HostRequestAuthority = {
      ...options.authority,
      abortSignal: new AbortController().signal,
    };
    return super.request(method, params, { ...options, authority });
  }
}

function dueLesson(
  migratedAt: number,
  hideForOtherTasks: "off" | "unset",
): EpicMigrationLesson {
  return { state: "due", migratedAt, hideForOtherTasks };
}

const unknownWords = vi.hoisted(() => ({
  openThere: "Open this task there to update it." as string | null,
}));

vi.mock("@/components/task-bots/task-panel/use-not-updated-words", () => ({
  useNotUpdatedWords: () => ({
    line: "Not updated yet",
    notice: "",
    openThere: unknownWords.openThere,
  }),
}));

beforeEach(() => {
  useWhatsNewStore.getState().close();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useWhatsNewStore.getState().close();
  unknownWords.openThere = "Open this task there to update it.";
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

function unknownChat(
  chatId: string,
  originHostId: string,
  createdAt: number,
): ChatRecordSummaryV116 {
  return {
    chatId,
    ownerUserId: "lesson-viewer",
    originHostId,
    title: chatId,
    isTitleEditedByUser: false,
    parentChatId: null,
    parentKind: "none",
    createdAt,
    updatedAt: createdAt + 1,
    archived: false,
    archivedAt: null,
    runSettingsSummary: null,
    revision: 1,
    visibility: "private",
    origin: "own",
    docResident: false,
    evicted: false,
    publicId: null,
    pendingMove: false,
    ownerEpoch: 0,
  };
}

function listOf(chats: readonly ChatRecordSummaryV116[]): ListResponse {
  return {
    kind: "snapshot",
    publicationRedirectRevision: null,
    listStamp: null,
    chats: [...chats],
  };
}

function saved(): CloseResponse {
  return { outcome: "saved" };
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason: Error) => void;
} {
  let resolvePromise: (value: T) => void = () => {
    throw new Error("deferred promise was not initialized");
  };
  let rejectPromise: (reason: Error) => void = () => {
    throw new Error("deferred promise was not initialized");
  };
  const promise = new Promise<T>((resolve, reject) => {
    resolvePromise = resolve;
    rejectPromise = reject;
  });
  return { promise, resolve: resolvePromise, reject: rejectPromise };
}

async function openTask(options: WindowTaskOptions) {
  useAuthStore.setState({
    status: "signed-in",
    profile: {
      userId: "lesson-viewer",
      userName: "lesson-viewer",
      email: "lesson-viewer@example.test",
    },
    contextMetadata: { userId: "lesson-viewer", username: "lesson-viewer" },
  });
  let opened;
  if (options.rigWithoutRecords === true) {
    opened = await openRigWithoutRecords(6);
  } else if (options.epicId === undefined) {
    opened = await makeRig(6);
  } else {
    opened = await makeRigOfTask(6, options.epicId);
  }
  const { rig, transport } = opened;
  const epicId = rig.handle.epicId;
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryDelay: 0 },
      mutations: { retry: false },
    },
  });
  const calls = { list: 0 };
  let sendClicks = 0;
  const requestIds = { next: 0 };
  let listAnswer = options.listAnswer;
  let closeAnswer = options.closeAnswer;
  const messengerOptions = {
    registry: hostRpcRegistry,
    requestId: () => {
      requestIds.next += 1;
      return `lesson-request-${String(requestIds.next)}`;
    },
    handlers: {
      "epic.listChatRecords": () => {
        calls.list += 1;
        return listAnswer();
      },
      "epic.closeMigrationLesson": () => closeAnswer(),
    },
  };
  const messenger = options.ignoreCloseAbort
    ? new LateAnswerMessenger(messengerOptions)
    : new MockHostMessenger<HostRpcRegistry>(messengerOptions);
  const spine = new HostClient<HostRpcRegistry>({
    registry: hostRpcRegistry,
    invalidator: createHostQueryInvalidator(queryClient),
    findHostById: (hostId) => (hostId === HOST_ID ? mockLocalHostEntry : null),
    messenger,
  });
  spine.setRequestContext(
    createRequestContextFixture({
      origin: "renderer",
      bearerToken: "lesson-token",
    }),
  );
  const client = spine.createRequester(mockLocalHostEntry);
  handleHostIds.set(rig.handle, HOST_ID);
  useAuthStore.setState({
    contextMetadata: { userId: "lesson-viewer", username: "lesson-viewer" },
  });

  function Task(props: TaskProps): ReactNode {
    const whatsNewPhase = useWhatsNewStore((state) => state.phase);
    const tourIsShown = props.tourOpen && whatsNewPhase === "over-app";
    useEpicSyncChatRecords(epicId);
    useDictationInTask(props.dictationEpicId, props.dictationPending);
    return (
      <>
        <button type="button" data-testid="outside-app-control">
          Outside control
        </button>
        <div
          data-testid="epic-pane"
          className="relative"
          data-revision={props.revision}
        >
          <div data-testid="epic-shell" data-epic-shell-root="true" />
          <EpicMigrationModal tabId="lesson-tab" />
          <EpicConversionLossDialog epicId={epicId} />
          <textarea data-testid="beside-window-textarea" />
          <button
            type="button"
            data-testid="hosted-chat-control"
            data-hosted-tile-instance-id="tile-1"
            data-hosted-canvas-pane-id="pane-1"
            data-hosted-view-tab-id="lesson-tab"
            data-hosted-view-tab-kind="epic"
          >
            Open chat input
          </button>
          <button
            type="button"
            data-testid="send-button"
            onClick={() => {
              sendClicks += 1;
            }}
          >
            Send
          </button>
          <Dialog open={props.dialogOpen}>
            <DialogContent>
              <DialogTitle>Another task window</DialogTitle>
            </DialogContent>
          </Dialog>
          <Dialog
            open={tourIsShown}
            onOpenChange={(open) => {
              if (!open) useWhatsNewStore.getState().close();
            }}
          >
            <DialogContent>
              <DialogTitle>What's new</DialogTitle>
              <p>Tour content</p>
            </DialogContent>
          </Dialog>
        </div>
      </>
    );
  }

  function Wrapper(props: { readonly children: ReactNode }): ReactNode {
    return createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        EpicSessionContext.Provider,
        { value: rig.handle },
        createElement(
          EpicSessionHostClientContext.Provider,
          { value: client },
          props.children,
        ),
      ),
    );
  }

  let taskProps: TaskProps = {
    revision: 0,
    dialogOpen: false,
    tourOpen: false,
    dictationEpicId: null,
    dictationPending: false,
  };
  let view = render(createElement(Task, taskProps), { wrapper: Wrapper });
  const renderAgain = (changes: Partial<TaskProps>): void => {
    taskProps = { ...taskProps, ...changes, revision: taskProps.revision + 1 };
    view.rerender(createElement(Task, taskProps));
  };
  const comeBack = (): void => {
    view.unmount();
    view = render(createElement(Task, taskProps), { wrapper: Wrapper });
  };
  const say = async (lesson: unknown, epoch: string): Promise<void> => {
    await act(async () => {
      transport.send(lessonSnapshot(lesson, epoch, null));
      await rig.handle.flush();
    });
  };
  const drop = async (): Promise<void> => {
    await act(async () => {
      transport.drop();
      await rig.handle.flush();
    });
  };
  const reconnect = async (lesson: unknown, epoch: string): Promise<void> => {
    await act(async () => {
      transport.reconnect(6, lessonSnapshot(lesson, epoch, null));
      await rig.handle.flush();
    });
  };
  const sendFrame = async (frame: StreamFrameEnvelope): Promise<void> => {
    await act(async () => {
      transport.send(frame);
      await rig.handle.flush();
    });
  };
  const changeAccess = async (
    permissionRole: "owner" | "editor" | null,
    securityEpoch: number,
    epoch: string,
  ): Promise<void> => {
    await sendFrame(
      parsed({
        kind: "permissionChanged",
        authorityEpoch: epoch,
        securityEpoch,
        permissionRole,
      }),
    );
  };
  const refreshList = async (): Promise<void> => {
    const before = calls.list;
    const stateBefore = rig.handle.store.getState();
    const answerBefore = stateBefore.chatRecordListAnswerSequence.getState();
    const failedBefore = stateBefore.chatRecordListFailed;
    invalidateEpicChatRecords(queryClient, HOST_ID);
    await waitFor(() => expect(calls.list).toBeGreaterThan(before));
    await waitFor(() => {
      const state = rig.handle.store.getState();
      expect(
        state.chatRecordListAnswerSequence.getState() > answerBefore ||
          (!failedBefore && state.chatRecordListFailed),
      ).toBe(true);
    });
    await waitFor(() => {
      const state = rig.handle.store.getState();
      expect(
        state.chatRecordListFailed ||
          (state.chatRecordListAuthoritative &&
            state.chatRecordListCycle === state.statusCycle),
      ).toBe(true);
    });
  };
  const waitForCurrentWholeList = async (): Promise<void> => {
    await waitFor(() => {
      const state = rig.handle.store.getState();
      expect(state.chatRecordListAuthoritative).toBe(true);
      expect(state.chatRecordListFailed).toBe(false);
      expect(state.chatRecordListCycle).toBe(state.statusCycle);
    });
  };
  return {
    epicId,
    rig,
    transport,
    messenger,
    queryClient,
    closeCalls: () =>
      messenger.calls.filter(
        ({ method }) => method === "epic.closeMigrationLesson",
      ),
    sendClicks: () => sendClicks,
    listCalls: () => calls.list,
    setListAnswer: (answer: () => Promise<ListResponse>) => {
      listAnswer = answer;
    },
    setCloseAnswer: (answer: () => Promise<CloseResponse>) => {
      closeAnswer = answer;
    },
    waitForWholeList: async () => {
      await waitForCurrentWholeList();
    },
    refreshList,
    say,
    drop,
    reconnect,
    sendFrame,
    changeAccess,
    renderAgain,
    leave: () => view.unmount(),
    comeBack,
    windowNode: () => screen.queryByTestId("epic-migration-modal"),
  };
}

function defaultTask(): WindowTaskOptions {
  return {
    ignoreCloseAbort: false,
    epicId: undefined,
    listAnswer: () => Promise.resolve(listOf([])),
    closeAnswer: () => Promise.resolve(saved()),
  };
}

function taskWithChats(
  chats: readonly ChatRecordSummaryV116[],
): WindowTaskOptions {
  return {
    ignoreCloseAbort: false,
    epicId: undefined,
    listAnswer: () => Promise.resolve(listOf(chats)),
    closeAnswer: () => Promise.resolve(saved()),
  };
}

function closeRefused(): Promise<CloseResponse> {
  return Promise.resolve({ outcome: "refused", reason: "not-saved" });
}

async function dueTask(migratedAt: number, hideForOtherTasks: "off" | "unset") {
  const task = await openTask(defaultTask());
  await task.waitForWholeList();
  await task.say(dueLesson(migratedAt, hideForOtherTasks), EPOCH_ONE);
  await waitFor(() => expect(task.windowNode()).not.toBeNull());
  return task;
}

function boxState(): string | null {
  return screen
    .getByRole("checkbox", {
      name: "Don't show for other migrated tasks",
    })
    .getAttribute("data-state");
}

function runShortTimersForReal(): void {
  const fakeSetTimeout = globalThis.setTimeout;
  const fakeClearTimeout = globalThis.clearTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay) =>
    delay === undefined || delay <= 1_000
      ? REAL_SET_TIMEOUT(callback, delay ?? 0)
      : fakeSetTimeout(callback, delay),
  );
  vi.spyOn(globalThis, "clearTimeout").mockImplementation((id) => {
    REAL_CLEAR_TIMEOUT(id);
    fakeClearTimeout(id);
  });
}

async function advanceClock(milliseconds: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(milliseconds);
  });
}

async function refreshListWithFakeClock(task: {
  readonly queryClient: QueryClient;
  readonly listCalls: () => number;
}): Promise<void> {
  const beforeCalls = task.listCalls();
  await task.queryClient.refetchQueries({
    queryKey: hostQueryKeys.methodScope(HOST_ID, "epic.listChatRecords"),
  });
  expect(task.listCalls()).toBeGreaterThan(beforeCalls);
}

async function sayWithLostDocument(
  task: { readonly sendFrame: (frame: StreamFrameEnvelope) => Promise<void> },
  lesson: unknown,
): Promise<void> {
  await task.sendFrame({
    ...lessonSnapshot(lesson, EPOCH_ONE, null),
    conversionLoss: { items: [LOST_DOCUMENT], more: 0 },
  });
}

describe("the migration lesson window", () => {
  it("waits for a first-launch window and another dialog, then opens after both close", async () => {
    useWhatsNewStore.setState({ phase: "launch" });
    const task = await openTask(defaultTask());
    task.renderAgain({ dialogOpen: true });
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT - 1, "unset"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);

    act(() => useWhatsNewStore.getState().close());
    task.renderAgain({ dialogOpen: true });
    expect(task.windowNode()).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Another task window" }),
    ).not.toBeNull();
    task.renderAgain({ dialogOpen: false });
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it.each(["launch", "over-app", "undecided"] as const)(
    "waits while the What's new phase is %s, then opens after it closes",
    async (phase) => {
      useWhatsNewStore.setState({ phase });
      const task = await openTask(defaultTask());
      await task.waitForWholeList();
      await task.say(dueLesson(FIRST_MIGRATED_AT - 2, "off"), EPOCH_ONE);
      expect(task.windowNode()).toBeNull();
      expect(task.closeCalls()).toHaveLength(0);

      act(() => useWhatsNewStore.getState().close());
      await waitFor(() => expect(task.windowNode()).not.toBeNull());
    },
  );

  it("keeps its place under the What's new dialog and closes it first", async () => {
    const bot = {
      ...unknownChat("tour bot", HOST_ID, 1),
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const task = await openTask({
      ...taskWithChats([bot]),
      epicId: "migration-lesson-under-whats-new",
    });
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 49, "unset"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const lesson = task.windowNode();
    if (lesson === null) throw new Error("migration lesson did not open");

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Don't show for other migrated tasks",
      }),
    );
    const nowRows = within(screen.getByRole("group", { name: "Now" }));
    const botRow = nowRows.getByRole("button", { name: /tour bot/ });
    fireEvent.click(botRow);
    expect(boxState()).toBe("unchecked");
    expect(botRow.getAttribute("aria-pressed")).toBe("true");

    act(() => useWhatsNewStore.setState({ phase: "over-app" }));
    task.renderAgain({ tourOpen: true });
    const originalLesson = task.windowNode();
    await waitFor(() =>
      expect(screen.getByRole("dialog", { name: "What's new" })).not.toBeNull(),
    );
    expect(originalLesson).toBe(lesson);
    expect(task.windowNode()).toBe(lesson);
    expect(
      within(lesson)
        .getByRole("checkbox", {
          name: "Don't show for other migrated tasks",
          hidden: true,
        })
        .getAttribute("data-state"),
    ).toBe("unchecked");
    expect(
      within(within(lesson).getByRole("group", { name: "Now", hidden: true }))
        .getByRole("button", { name: /tour bot/, hidden: true })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(task.closeCalls()).toHaveLength(0);

    fireEvent.keyDown(screen.getByRole("dialog", { name: "What's new" }), {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "What's new" })).toBeNull(),
    );
    expect(useWhatsNewStore.getState().phase).toBe("closed");
    expect(task.windowNode()).toBe(lesson);
    expect(task.closeCalls()).toHaveLength(0);

    fireEvent.keyDown(lesson, { key: "Escape", code: "Escape" });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
  });

  it("does not open when the current status has no lesson word", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    await task.say(undefined, EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("keeps the wait progress up without opening for a pending word", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "running",
          phase: "upload",
          chunksDone: 2,
          chunksTotal: 5,
        },
      });
    });
    await task.say({ state: "pending" }, EPOCH_ONE);
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    expect(screen.queryByRole("heading", { name: DUE_COPY })).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("does not open before the list; opens once its real answer is applied", async () => {
    const answer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => answer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    await task.say(dueLesson(FIRST_MIGRATED_AT, "unset"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    answer.resolve(listOf([]));
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it("waits for a whole list after a live row supersedes the held answer", async () => {
    const firstAnswer = deferred<ListResponse>();
    const secondAnswer = deferred<ListResponse>();
    const liveChat = unknownChat("live-chat", HOST_ID, 1000);
    const staleChat = { ...liveChat, title: "stale title", revision: 1 };
    const currentChat = { ...liveChat, title: "live title", revision: 2 };
    let reads = 0;
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => {
        reads += 1;
        return reads === 1 ? firstAnswer.promise : secondAnswer.promise;
      },
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    await task.say(dueLesson(FIRST_MIGRATED_AT + 28, "off"), EPOCH_ONE);

    const { docResident: _docResident, ...streamChat } = currentChat;
    act(() => {
      task.rig.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: task.epicId,
          record: { ...streamChat, ownerEpoch: "unstated" },
        },
      ]);
    });
    firstAnswer.resolve(listOf([staleChat]));
    await waitFor(() => {
      expect(task.rig.handle.store.getState().chatSnapshotIncompleteSeq).toBe(
        1,
      );
    });
    await waitFor(() => expect(reads).toBe(2));
    expect(task.windowNode()).toBeNull();
    expect(task.rig.handle.store.getState().chatRecordListCycle).toBeNull();
    expect(
      task.rig.handle.store.getState().chats.byId["live-chat"]?.title,
    ).toBe("live title");

    secondAnswer.resolve(listOf([currentChat]));
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.getByText("live title")).not.toBeNull();
    expect(screen.queryByText("stale title")).toBeNull();
  });

  it("keeps the last whole rows until a read under the new epoch answers", async () => {
    const staleAnswer = deferred<ListResponse>();
    const currentAnswer = deferred<ListResponse>();
    const originalChat: ChatRecordSummaryV116 = {
      ...unknownChat("shown-chat", HOST_ID, 1),
      title: "original",
      chatKind: "bot",
      oldHistory: { version: 1, state: "unfolded" },
    };
    const staleChat = { ...originalChat, title: "stale", revision: 2 };
    const currentChat = { ...originalChat, title: "new", revision: 3 };
    let reads = 0;
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve(listOf([originalChat]));
        return reads === 2 ? staleAnswer.promise : currentAnswer.promise;
      },
    });
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 29, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const originalWindow = task.windowNode();
    expect(screen.getAllByText("original")).toHaveLength(2);

    invalidateEpicChatRecords(task.queryClient, HOST_ID);
    await waitFor(() => expect(reads).toBe(2));
    await task.say({ state: "pending" }, EPOCH_TWO);

    staleAnswer.resolve(listOf([staleChat]));
    await waitFor(() => {
      const state = task.rig.handle.store.getState();
      expect(state.chats.byId["shown-chat"]?.title).toBe("stale");
      expect(state.chatRecordListCycle).not.toBe(state.statusCycle);
    });
    expect(task.windowNode()).toBe(originalWindow);
    expect(screen.getAllByText("original")).toHaveLength(2);
    expect(screen.queryByText("stale")).toBeNull();
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();

    const beforeCurrentAnswer = task.rig.handle.store
      .getState()
      .chatRecordListAnswerSequence.getState();
    const currentRead = task.refreshList();
    await waitFor(() => expect(reads).toBe(3));
    currentAnswer.resolve(listOf([currentChat]));
    await currentRead;
    await waitFor(() =>
      expect(
        task.rig.handle.store
          .getState()
          .chatRecordListAnswerSequence.getState(),
      ).toBeGreaterThan(beforeCurrentAnswer),
    );
    expect(task.windowNode()).toBe(originalWindow);
    expect(screen.getAllByText("new")).toHaveLength(2);
    expect(screen.queryByText("original")).toBeNull();
    expect(screen.getByText("1 chat")).not.toBeNull();
    expect(screen.getByText("1 bot")).not.toBeNull();
  });

  it("does not open a held lesson after the task is replaced", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    const field = screen.getByTestId("beside-window-textarea");
    act(() => {
      field.focus();
      fireEvent.input(field, { target: { value: "message" } });
    });
    await task.say(dueLesson(FIRST_MIGRATED_AT + 30, "off"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();

    act(() => task.rig.handle.store.setState({ poolTaskStatus: "replace" }));
    act(() => screen.getByTestId("outside-app-control").focus());
    expect(task.windowNode()).toBeNull();
  });

  it("aborts a pending save when the task is replaced", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 31, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    const saveRequest = task.closeCalls().at(0);
    if (saveRequest === undefined)
      throw new Error("save request did not start");

    act(() => task.rig.handle.store.setState({ poolTaskStatus: "replace" }));
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(saveRequest.authority.abortSignal.aborted).toBe(true);
  });

  it.each(["mouse", "finger"] as const)(
    "holds the lesson through the %s press that sends the text",
    async (press) => {
      const task = await openTask(defaultTask());
      await task.waitForWholeList();
      const field = screen.getByTestId("beside-window-textarea");
      act(() => {
        field.focus();
        fireEvent.input(field, { target: { value: "message" } });
      });
      await task.say(dueLesson(FIRST_MIGRATED_AT + 32, "off"), EPOCH_ONE);
      expect(task.windowNode()).toBeNull();

      const send = screen.getByTestId("send-button");
      fireEvent.pointerDown(send);
      if (press === "finger") fireEvent.pointerUp(send);
      fireEvent.mouseDown(send);
      act(() => send.focus());
      expect(task.windowNode()).toBeNull();
      if (press === "mouse") fireEvent.pointerUp(send);
      fireEvent.mouseUp(send);
      fireEvent.click(send);
      expect(task.sendClicks()).toBe(1);
      await waitFor(() => expect(task.windowNode()).not.toBeNull());
    },
  );

  it("shows lost items after a due lesson has been saved", async () => {
    const listAnswer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => listAnswer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    await task.sendFrame({
      ...lessonSnapshot(
        dueLesson(FIRST_MIGRATED_AT + 33, "off"),
        EPOCH_ONE,
        null,
      ),
      conversionLoss: {
        items: [{ name: "Lost document", kind: "document", why: "lost" }],
        more: 0,
      },
    });
    expect(task.windowNode()).toBeNull();
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();

    listAnswer.resolve(listOf([]));
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    task.setCloseAnswer(() => Promise.resolve(saved()));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    expect(screen.getByText("Lost document")).not.toBeNull();
  });

  it("shows lost items at once when there is no lesson", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    await task.sendFrame({
      ...lessonSnapshot(undefined, EPOCH_ONE, null),
      conversionLoss: {
        items: [{ name: "Lost document", kind: "document", why: "lost" }],
        more: 0,
      },
    });
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
  });

  it("shows lost items when the current lesson word is none", async () => {
    const listAnswer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => listAnswer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    await task.sendFrame({
      ...lessonSnapshot(
        dueLesson(FIRST_MIGRATED_AT + 34, "off"),
        EPOCH_ONE,
        null,
      ),
      conversionLoss: {
        items: [{ name: "Lost document", kind: "document", why: "lost" }],
        more: 0,
      },
    });
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    await task.sendFrame({
      ...lessonSnapshot(undefined, EPOCH_ONE, null),
      conversionLoss: {
        items: [{ name: "Lost document", kind: "document", why: "lost" }],
        more: 0,
      },
    });
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    listAnswer.resolve(listOf([]));
  });

  it("keeps the lesson open when Learn more is pressed", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 35, "off");
    const originalWindow = task.windowNode();
    fireEvent.click(screen.getByRole("link", { name: "Learn more" }));
    expect(task.windowNode()).toBe(originalWindow);
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("sends off after a refused save when the box is turned off", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 36, "unset");
    const toastError = vi.spyOn(toast, "error");
    const refused = deferred<CloseResponse>();
    task.setCloseAnswer(() => refused.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    refused.resolve({ outcome: "refused", reason: "not-saved" });
    await waitFor(() =>
      expect(screen.getByText("Couldn't save. Try again.")).not.toBeNull(),
    );
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Don't show for other migrated tasks",
      }),
    );
    expect(boxState()).toBe("unchecked");

    task.setCloseAnswer(() => Promise.resolve(saved()));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(2));
    expect(task.closeCalls()[1]?.params).toMatchObject({
      hideForOtherTasks: "off",
    });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(toastError).not.toHaveBeenCalled();
  });

  it.each(["rejected", "refused"] as const)(
    "says once when Escape cannot save that the lesson was seen (%s)",
    async (outcome) => {
      const migratedAt = FIRST_MIGRATED_AT + (outcome === "rejected" ? 64 : 65);
      const task = await dueTask(migratedAt, "off");
      const toastError = vi.spyOn(toast, "error");
      task.setCloseAnswer(() =>
        outcome === "rejected"
          ? Promise.reject(new Error("plain host failure"))
          : Promise.resolve({ outcome: "refused", reason: "not-saved" }),
      );

      const lesson = task.windowNode();
      if (lesson === null) throw new Error("migration lesson did not open");
      fireEvent.keyDown(lesson, { key: "Escape", code: "Escape" });
      expect(task.windowNode()).toBeNull();
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
      expect(toastError).toHaveBeenCalledWith(
        `Couldn't save that you've seen "What changed in this task". It will show once more.`,
      );
    },
  );

  it("aborts a pending save when the task is deleted", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 37, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    const saveRequest = task.closeCalls()[0];

    act(() =>
      task.rig.handle.store.setState({
        epicDeleted: {
          deletedByDisplayName: null,
          deletedByTraycerUserId: null,
        },
      }),
    );
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(saveRequest.authority.abortSignal.aborted).toBe(true);
  });

  it("shows each task's own lesson and box when it is in front", async () => {
    const first = await openTask({
      ...defaultTask(),
      epicId: "migration-lesson-first-task",
    });
    await first.waitForWholeList();
    await first.say(dueLesson(FIRST_MIGRATED_AT + 38, "unset"), EPOCH_ONE);
    await waitFor(() => expect(first.windowNode()).not.toBeNull());
    expect(boxState()).toBe("checked");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Don't show for other migrated tasks",
      }),
    );
    expect(boxState()).toBe("unchecked");
    first.leave();

    const second = await openTask({
      ...defaultTask(),
      epicId: "migration-lesson-second-task",
    });
    await second.waitForWholeList();
    await second.say(dueLesson(FIRST_MIGRATED_AT + 39, "off"), EPOCH_ONE);
    await waitFor(() => expect(second.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Don't show for other migrated tasks",
      }),
    );
    expect(boxState()).toBe("checked");
    second.leave();

    first.comeBack();
    await waitFor(() => expect(first.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
    expect(first.closeCalls()).toHaveLength(0);
    expect(second.closeCalls()).toHaveLength(0);
  });

  it("leaves a teammate's shared chat out of the lesson", async () => {
    const own = unknownChat("my chat", HOST_ID, 999);
    const shared = {
      ...unknownChat("teammate shared chat", HOST_ID, 1000),
      ownerUserId: "teammate",
      origin: "foreign" as const,
      visibility: "task" as const,
    };
    const task = await openTask(taskWithChats([own, shared]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 40, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());

    expect(screen.queryByText("teammate shared chat")).toBeNull();
    expect(screen.getByText("my chat")).not.toBeNull();
  });

  it("shows archived counts when every old chat is archived", async () => {
    const archived = {
      ...unknownChat("archived bot", HOST_ID, 1),
      chatKind: "bot" as const,
      archived: true,
      archivedAt: 20,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const task = await openTask(taskWithChats([archived]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 41, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());

    expect(screen.queryByText("archived bot")).toBeNull();
    expect(screen.getAllByText("1 archived")).toHaveLength(2);
  });

  it("shows live chat renames and removes while the lesson stays open", async () => {
    const renamed = unknownChat("rename me", HOST_ID, 1);
    const removed = unknownChat("remove me", HOST_ID, 2);
    const task = await openTask(taskWithChats([renamed, removed]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 42, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const originalWindow = task.windowNode();

    const {
      docResident: _docResident,
      ownerEpoch: _ownerEpoch,
      ...renamedRecord
    } = {
      ...renamed,
      title: "renamed chat",
      revision: 2,
    };
    act(() => {
      task.rig.handle.store.getState().applyChatRecordDeltas([
        {
          kind: "upsert",
          epicId: task.epicId,
          record: { ...renamedRecord, ownerEpoch: 0 },
        },
        {
          kind: "remove",
          epicId: task.epicId,
          chatId: "remove me",
          ownerUserId: "lesson-viewer",
          originHostId: HOST_ID,
          ownerEpoch: 0,
          reason: "deleted",
        },
      ]);
    });

    await waitFor(() =>
      expect(screen.getAllByText("renamed chat")).toHaveLength(2),
    );
    expect(screen.queryByText("rename me")).toBeNull();
    expect(screen.queryByText("remove me")).toBeNull();
    expect(task.windowNode()).toBe(originalWindow);
  });

  it("shows lost items at 30 seconds after three failed list reads", async () => {
    const task = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-failed-reads",
      listAnswer: () => Promise.reject(new Error("list unavailable")),
    });
    await waitFor(() =>
      expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await sayWithLostDocument(task, dueLesson(FIRST_MIGRATED_AT + 43, "off"));

    await advanceClock(10_000);
    await refreshListWithFakeClock({
      queryClient: task.queryClient,
      listCalls: task.listCalls,
    });
    expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true);
    await advanceClock(10_000);
    await refreshListWithFakeClock({
      queryClient: task.queryClient,
      listCalls: task.listCalls,
    });
    expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true);
    await advanceClock(9_900);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    await advanceClock(100);
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    expect(screen.getByText("Lost document")).not.toBeNull();

    task.setListAnswer(() => Promise.resolve(listOf([])));
    await task.refreshList();
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    fireEvent.click(screen.getByTestId("epic-conversion-loss-close"));
    expect(task.windowNode()).not.toBeNull();
  });

  it("shows lost items at 30 seconds while the lesson stays pending", async () => {
    const task = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-pending",
    });
    await task.waitForWholeList();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await sayWithLostDocument(task, { state: "pending" });

    await advanceClock(29_900);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    await advanceClock(100);
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    await sayWithLostDocument(task, dueLesson(FIRST_MIGRATED_AT + 44, "off"));
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();

    fireEvent.click(screen.getByTestId("epic-conversion-loss-close"));
    expect(task.windowNode()).not.toBeNull();
  });

  it("keeps the 30 second loss wait running while another task is open", async () => {
    const neverList = deferred<ListResponse>();
    const first = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-first-task",
      listAnswer: () => neverList.promise,
    });
    await waitFor(() => expect(first.listCalls()).toBe(1));
    const other = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-other-task",
    });
    await other.waitForWholeList();
    other.leave();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await sayWithLostDocument(first, dueLesson(FIRST_MIGRATED_AT + 45, "off"));
    await advanceClock(10_000);
    first.leave();

    other.comeBack();
    await advanceClock(10_000);
    other.leave();
    first.comeBack();
    await advanceClock(10_000);
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
    expect(screen.getByText("Lost document")).not.toBeNull();
  });

  it("keeps lost items behind a lesson whose list arrives before 30 seconds", async () => {
    const listAnswer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-due-first",
      listAnswer: () => listAnswer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await sayWithLostDocument(task, dueLesson(FIRST_MIGRATED_AT + 46, "off"));
    await advanceClock(25_000);
    listAnswer.resolve(listOf([]));
    await act(async () => {
      await Promise.resolve();
      await task.rig.handle.flush();
    });
    await task.waitForWholeList();
    expect(task.windowNode()).not.toBeNull();

    await advanceClock(15_000);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
    fireEvent.keyDown(task.windowNode() as HTMLElement, {
      key: "Escape",
      code: "Escape",
    });
    expect(task.windowNode()).toBeNull();
    expect(screen.getByTestId("epic-conversion-loss-dialog")).not.toBeNull();
  });

  it("starts the 30 second loss wait when migration becomes idle", async () => {
    const listAnswer = deferred<ListResponse>();
    const task = await openTask({
      ...defaultTask(),
      epicId: "migration-loss-idle-after-migration",
      listAnswer: () => listAnswer.promise,
    });
    await waitFor(() => expect(task.listCalls()).toBe(1));
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "running",
          phase: "prepare",
          chunksDone: 0,
          chunksTotal: 1,
        },
      });
    });
    await task.say({ state: "expected" }, EPOCH_ONE);
    await sayWithLostDocument(task, { state: "expected" });
    await advanceClock(40_000);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();

    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "idle",
          phase: null,
          chunksDone: 0,
          chunksTotal: 0,
        },
      });
    });
    await sayWithLostDocument(task, dueLesson(FIRST_MIGRATED_AT + 47, "off"));
    await advanceClock(5_000);
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();

    const currentRead = task.refreshList();
    listAnswer.resolve(listOf([]));
    await currentRead;
    expect(task.windowNode()).not.toBeNull();
    expect(screen.queryByTestId("epic-conversion-loss-dialog")).toBeNull();
  });

  it("polls again after a new epoch makes the old list stale", async () => {
    const nextList = deferred<ListResponse>();
    let reads = 0;
    const task = await openTask({
      ...defaultTask(),
      listAnswer: () => {
        reads += 1;
        if (reads === 1) return Promise.resolve(listOf([]));
        if (reads === 2) return nextList.promise;
        return Promise.resolve(listOf([]));
      },
    });
    await task.waitForWholeList();
    await task.say({ state: "pending" }, EPOCH_ONE);
    await task.drop();
    await task.reconnect(dueLesson(FIRST_MIGRATED_AT + 1, "unset"), EPOCH_TWO);
    expect(task.windowNode()).toBeNull();
    await waitFor(() => expect(reads).toBe(2));
    expect(task.windowNode()).toBeNull();
    nextList.resolve(listOf([]));
    await task.refreshList();
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it("does not open when the current list request failed", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    task.setListAnswer(() => Promise.reject(new Error("list failed")));
    await task.refreshList();
    await waitFor(() => {
      expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true);
    });
    await task.say(dueLesson(FIRST_MIGRATED_AT + 2, "unset"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
  });

  it("shows the remote unknown-role sentence only for an offline, current other computer", async () => {
    const chats = [
      unknownChat("remote unknown", "remote-host", 1000),
      unknownChat("local unknown", HOST_ID, 1001),
    ];
    const task = await openTask(taskWithChats(chats));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 2, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const sentence = screen.getByText("Open this task there to update it.");
    expect(sentence.closest("button")?.textContent).toContain(
      "remote unknownNot updated yetOpen this task there to update it.",
    );
    expect(
      screen.getAllByText("Open this task there to update it."),
    ).toHaveLength(1);

    unknownWords.openThere = null;
    task.renderAgain({});
    expect(screen.queryByText("Open this task there to update it.")).toBeNull();
    expect(screen.getByText("Not updated yet")).not.toBeNull();
  });

  it("opens after pending for an own chat without a role", async () => {
    const unknown = unknownChat("unchecked chat", HOST_ID, 2);
    const bot = {
      ...unknownChat("known bot", HOST_ID, 1),
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const task = await openTask({
      ...taskWithChats([unknown, bot]),
      epicId: "migration-lesson-own-unknown-chat",
    });
    await task.waitForWholeList();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    vi.setSystemTime(0);
    await task.say({ state: "pending" }, EPOCH_ONE);
    await advanceClock(1_100);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(0);

    await task.say(dueLesson(FIRST_MIGRATED_AT + 48, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.getByText("Not ready yet")).not.toBeNull();
    const nowHeading = screen.getByText("Now");
    expect(
      nowHeading.parentElement?.textContent.endsWith("1 not updated yet"),
    ).toBe(true);
  });

  it("keeps the same window and its box through a short disconnect", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 3, "unset");
    const original = task.windowNode();
    const checkbox = screen.getByRole("checkbox", {
      name: "Don't show for other migrated tasks",
    });
    fireEvent.click(checkbox);
    expect(boxState()).toBe("unchecked");
    await task.drop();
    expect(task.windowNode()).toBe(original);
    await task.reconnect({ state: "pending" }, EPOCH_TWO);
    expect(task.windowNode()).toBe(original);
    await task.reconnect(dueLesson(FIRST_MIGRATED_AT + 3, "unset"), EPOCH_TWO);
    expect(task.windowNode()).toBe(original);
    expect(boxState()).toBe("unchecked");
  });

  it("keeps the window and its box while the app rebuilds the connection", async () => {
    const migratedAt = FIRST_MIGRATED_AT + 31;
    const task = await dueTask(migratedAt, "unset");
    const original = task.windowNode();
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Don't show for other migrated tasks",
      }),
    );
    expect(boxState()).toBe("unchecked");

    await act(async () => {
      task.rig.handle.requestFreshSnapshot();
      await task.rig.handle.flush();
    });
    expect(task.rig.handle.store.getState().lesson).toBeNull();
    expect(task.rig.handle.store.getState().hasCurrentStatusSnapshot).toBe(
      false,
    );
    expect(task.windowNode()).toBe(original);
    expect(boxState()).toBe("unchecked");

    await act(async () => {
      task.rig.openStateLaneSocket();
      task.transport.open();
      await task.rig.handle.flush();
    });
    await act(async () => {
      task.transport.send(
        lessonSnapshot(dueLesson(migratedAt, "unset"), EPOCH_ONE, null),
      );
      task.rig.deliverStateSnapshot(EPOCH_ONE, "cold", 1);
      await task.rig.handle.flush();
    });
    expect(task.windowNode()).toBe(original);
    expect(boxState()).toBe("unchecked");
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("drops counts until the task reloads its chat records", async () => {
    const bot = {
      ...unknownChat("shown-chat", HOST_ID, 1),
      title: "original",
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const task = await openTask(taskWithChats([bot]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 42, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const original = task.windowNode();
    expect(screen.getAllByText("original")).toHaveLength(2);
    expect(screen.getByText("1 chat")).not.toBeNull();
    expect(screen.getByText("1 bot")).not.toBeNull();

    await act(async () => {
      task.rig.handle.requestFreshSnapshot();
      await task.rig.handle.flush();
    });
    expect(task.windowNode()).toBe(original);
    expect(screen.getAllByText("original")).toHaveLength(2);
    expect(screen.queryByText("1 chat")).toBeNull();
    expect(screen.queryByText("1 bot")).toBeNull();
    expect(task.listCalls()).toBe(1);

    await act(async () => {
      task.rig.openStateLaneSocket();
      task.transport.open();
      await task.rig.handle.flush();
    });
    await act(async () => {
      task.transport.send(
        lessonSnapshot(
          dueLesson(FIRST_MIGRATED_AT + 42, "off"),
          EPOCH_ONE,
          null,
        ),
      );
      task.rig.deliverStateSnapshot(EPOCH_ONE, "cold", 1);
      await task.rig.handle.flush();
    });
    await waitFor(() => expect(task.listCalls()).toBe(2));
    await task.waitForWholeList();
    expect(task.windowNode()).toBe(original);
    expect(screen.getByText("1 chat")).not.toBeNull();
    expect(screen.getByText("1 bot")).not.toBeNull();
  });

  it("opens on the list read after the connection came back, though records of a new epoch came first", async () => {
    const first = {
      ...unknownChat("shown-chat", HOST_ID, 1),
      title: "first",
      chatKind: "bot" as const,
      oldHistory: { version: 1 as const, state: "unfolded" as const },
    };
    const second = { ...first, title: "second", revision: 2 };
    const task = await openTask({
      ...taskWithChats([first]),
      rigWithoutRecords: true,
    });
    await task.say(undefined, EPOCH_ONE);
    await task.waitForWholeList();
    expect(task.listCalls()).toBe(1);
    await task.drop();

    await act(async () => {
      task.rig.openStateLaneSocket();
      task.rig.deliverStateSnapshot(EPOCH_TWO, "cold", 2);
      await task.rig.handle.flush();
    });
    task.setListAnswer(() => Promise.resolve(listOf([second])));
    await act(async () => {
      task.transport.reopen();
      await task.rig.handle.flush();
    });
    await waitFor(() => expect(task.listCalls()).toBe(2));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 43, "off"), EPOCH_TWO);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.getAllByText("second")).toHaveLength(2);
    expect(screen.queryByText("first")).toBeNull();
    expect(task.listCalls()).toBe(2);
  });

  it("opens after `pending` was interrupted and a new connection says `due`", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    await task.say({ state: "pending" }, EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    await task.drop();
    await task.reconnect(dueLesson(FIRST_MIGRATED_AT + 4, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.listCalls()).toBe(2));
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
  });

  it("opens after the host restarts and finishes a migration", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    task.setListAnswer(() => Promise.reject(new Error("host restarted")));
    await task.drop();
    await task.refreshList();
    await waitFor(() => {
      expect(task.rig.handle.store.getState().chatRecordListFailed).toBe(true);
    });

    await task.sendFrame(
      parsed({
        kind: "migrationStarted",
        authorityEpoch: EPOCH_ONE,
      }),
    );
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();

    task.setListAnswer(() => Promise.resolve(listOf([])));
    await task.reconnect({ state: "pending" }, EPOCH_TWO);
    await task.waitForWholeList();
    expect(task.windowNode()).toBeNull();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 24, "off"), EPOCH_TWO);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(screen.getByTestId("epic-migration-layer")).not.toBeNull();
  });

  it("closes on a current no-lesson word without sending a close request", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 5, "off");
    await task.say(undefined, EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(task.closeCalls()).toHaveLength(0);
  });

  it("starts a new visit with an empty box and no lit row for another migratedAt", async () => {
    const chat = unknownChat("new chat", HOST_ID, 1000);
    const task = await openTask(taskWithChats([chat]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 6, "unset"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    fireEvent.click(
      screen.getByRole("checkbox", {
        name: "Don't show for other migrated tasks",
      }),
    );
    const chatRow = screen.getByRole("button", { name: /new chat/ });
    fireEvent.click(chatRow);
    expect(chatRow.getAttribute("aria-pressed")).toBe("true");

    await task.say(dueLesson(FIRST_MIGRATED_AT + 7, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
    expect(
      screen
        .getByRole("button", { name: /new chat/ })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("sets its tick once and keeps it when a later due word changes the saved tick", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 8, "unset");
    expect(boxState()).toBe("checked");
    await task.say(dueLesson(FIRST_MIGRATED_AT + 8, "off"), EPOCH_ONE);
    expect(boxState()).toBe("checked");
  });

  it.each([
    ["refused", () => closeRefused()],
    ["thrown error", () => Promise.reject(new Error("close failed"))],
  ])(
    "keeps the window with Close after a %s, and Close sends nothing more",
    async (_kind, answer) => {
      const migratedAt = FIRST_MIGRATED_AT + (_kind === "refused" ? 9 : 22);
      const task = await dueTask(migratedAt, "unset");
      task.setCloseAnswer(answer);
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() =>
        expect(screen.getByText("Couldn't save. Try again.")).not.toBeNull(),
      );
      const beforeClose = task.closeCalls().length;
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(task.closeCalls()).toHaveLength(beforeClose);
      expect(task.windowNode()).toBeNull();
    },
  );

  it("ignores the late first answer while the second save is still pending", async () => {
    const task = await openTask({
      ...defaultTask(),
      ignoreCloseAbort: true,
    });
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 10, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const lateFirst = deferred<CloseResponse>();
    const second = deferred<CloseResponse>();
    const firstRequestStarted = deferred<void>();
    const secondRequestStarted = deferred<void>();
    const firstAnswerReturned = deferred<void>();
    const secondAnswerReturned = deferred<void>();
    let press = 0;
    task.setCloseAnswer(() => {
      press += 1;
      if (press === 1) {
        firstRequestStarted.resolve(undefined);
        return lateFirst.promise.then((answer) => {
          firstAnswerReturned.resolve(undefined);
          return answer;
        });
      }
      secondRequestStarted.resolve(undefined);
      return second.promise.then((answer) => {
        secondAnswerReturned.resolve(undefined);
        return answer;
      });
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    runShortTimersForReal();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await firstRequestStarted.promise;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText("Couldn't save. Try again.")).not.toBeNull();
    const retryButton = screen.getByRole<HTMLButtonElement>("button", {
      name: "Continue",
    });
    expect(retryButton.disabled).toBe(false);
    fireEvent.click(retryButton);
    lateFirst.resolve(saved());
    await act(async () => firstAnswerReturned.promise);
    await secondRequestStarted.promise;
    expect(task.closeCalls()).toHaveLength(2);
    expect(task.windowNode()).not.toBeNull();
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: "Continue" })
        .disabled,
    ).toBe(true);
    second.resolve(saved());
    await act(async () => secondAnswerReturned.promise);
    expect(task.windowNode()).toBeNull();
    expect(task.closeCalls()).toHaveLength(2);
  });

  it("disables Continue while one request is on its way", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 11, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    const button = screen.getByRole("button", { name: "Continue" });
    fireEvent.click(button);
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button);
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    answer.resolve(saved());
    await waitFor(() => expect(task.windowNode()).toBeNull());
  });

  it("always writes the current box value with Continue", async () => {
    const cases = [
      { tick: "unset", expected: "on", migratedAt: FIRST_MIGRATED_AT + 25 },
      { tick: "off", expected: "off", migratedAt: FIRST_MIGRATED_AT + 26 },
    ] as const;
    for (const { tick, expected, migratedAt } of cases) {
      const task = await dueTask(migratedAt, tick);
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
      expect(task.closeCalls()[0]?.params).toEqual({
        epicId: task.epicId,
        migratedAt,
        hideForOtherTasks: expected,
      });
      await waitFor(() => expect(task.windowNode()).toBeNull());
      task.leave();
    }
  });

  it("disables the box during save and enables it again after refusal", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 27, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    const checkbox = screen.getByRole("checkbox", {
      name: "Don't show for other migrated tasks",
    });
    expect((checkbox as HTMLButtonElement).disabled).toBe(true);
    answer.resolve({ outcome: "refused", reason: "not-saved" });
    await waitFor(() =>
      expect(screen.getByText("Couldn't save. Try again.")).not.toBeNull(),
    );
    expect((checkbox as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(checkbox);
    expect(boxState()).toBe("checked");
  });

  it("Escape closes immediately without starting another request during a save", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 28, "off");
    const answer = deferred<CloseResponse>();
    task.setCloseAnswer(() => answer.promise);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await waitFor(() => expect(task.closeCalls()).toHaveLength(1));
    fireEvent.keyDown(task.windowNode() as HTMLElement, {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(task.closeCalls()).toHaveLength(1);
    answer.resolve(saved());
  });

  it("does not close on Escape outside the task or a click beside the lesson", async () => {
    const task = await dueTask(FIRST_MIGRATED_AT + 29, "off");
    const outside = screen.getByTestId("outside-app-control");
    act(() => outside.focus());
    fireEvent.keyDown(outside, { key: "Escape", code: "Escape" });
    fireEvent.click(screen.getByTestId("beside-window-textarea"));
    expect(task.windowNode()).not.toBeNull();
    expect(task.closeCalls()).toHaveLength(0);
  });

  it.each([
    { tick: "unset", state: "checked", migratedAt: FIRST_MIGRATED_AT + 12 },
    { tick: "off", state: "unchecked", migratedAt: FIRST_MIGRATED_AT + 13 },
  ] as const)("Escape saves seen with the $tick box", async (row) => {
    const { tick, state, migratedAt } = row;
    const task = await dueTask(migratedAt, tick);
    expect(boxState()).toBe(state);
    fireEvent.keyDown(task.windowNode() as HTMLElement, {
      key: "Escape",
      code: "Escape",
    });
    await waitFor(() => expect(task.windowNode()).toBeNull());
    expect(task.closeCalls()).toHaveLength(1);
    expect(task.closeCalls()[0]?.params).toEqual({
      epicId: task.epicId,
      migratedAt,
    });
  });

  it("keeps its tick and lit row when the task leaves the front and comes back", async () => {
    const chat = unknownChat("remembered chat", HOST_ID, 1000);
    const task = await openTask(taskWithChats([chat]));
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 14, "unset"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    const checkbox = screen.getByRole("checkbox", {
      name: "Don't show for other migrated tasks",
    });
    fireEvent.click(checkbox);
    const chatRow = screen.getByRole("button", { name: /remembered chat/ });
    fireEvent.click(chatRow);
    expect(chatRow.getAttribute("aria-pressed")).toBe("true");
    task.leave();
    task.comeBack();
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    expect(boxState()).toBe("unchecked");
    expect(
      screen
        .getByRole("button", { name: /remembered chat/ })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("announces that a pressed remote chat is not updated yet", async () => {
    const task = await openTask(
      taskWithChats([unknownChat("remote unknown", "remote-host", 1000)]),
    );
    await task.waitForWholeList();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 30, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: /remote unknown/ }));
    expect(screen.getByRole("status").textContent).toBe(
      "remote unknown is not updated yet.",
    );
  });

  it("stays open when the role changes, and closes on lost access without saving", async () => {
    const open = await dueTask(FIRST_MIGRATED_AT + 15, "off");
    const original = open.windowNode();
    await open.changeAccess("owner", 2, EPOCH_ONE);
    await open.changeAccess("editor", 3, EPOCH_ONE);
    expect(open.windowNode()).toBe(original);
    expect(open.closeCalls()).toHaveLength(0);
    await open.changeAccess(null, 4, EPOCH_ONE);
    await waitFor(() => expect(open.windowNode()).toBeNull());
    expect(open.closeCalls()).toHaveLength(0);
    open.leave();
  });

  it("discards a due word held by typing when access is lost", async () => {
    const held = await openTask(defaultTask());
    await held.waitForWholeList();
    const field = screen.getByTestId("beside-window-textarea");
    act(() => {
      field.focus();
      fireEvent.input(field, { target: { value: "message" } });
    });
    await held.say(dueLesson(FIRST_MIGRATED_AT + 16, "off"), EPOCH_ONE);
    expect(held.windowNode()).toBeNull();
    await held.changeAccess(null, 2, EPOCH_ONE);
    expect(held.rig.handle.store.getState().accessLost).toBe(true);
    expect(held.rig.handle.store.getState().lesson).toBeNull();
    await held.sendFrame({
      ...lessonSnapshot(undefined, EPOCH_ONE, null),
      securityEpoch: 3,
    });
    expect(held.rig.handle.store.getState().accessLost).toBe(true);
    await act(async () => {
      held.rig.openStateLaneSocket();
      held.rig.deliverStateSnapshot(EPOCH_ONE, "cold", 2);
      await held.rig.handle.flush();
    });
    expect(held.rig.handle.store.getState().accessLost).toBe(false);
    act(() => screen.getByTestId("outside-app-control").focus());
    expect(held.windowNode()).toBeNull();
    await held.sendFrame({
      ...lessonSnapshot(
        dueLesson(FIRST_MIGRATED_AT + 16, "off"),
        EPOCH_ONE,
        null,
      ),
      securityEpoch: 3,
    });
    expect(held.windowNode()).toBeNull();
    await held.refreshList();
    expect(held.rig.handle.store.getState().accessLost).toBe(false);
    expect(held.rig.handle.store.getState().lesson).toEqual(
      dueLesson(FIRST_MIGRATED_AT + 16, "off"),
    );
    await held.waitForWholeList();
    await waitFor(() => expect(held.windowNode()).not.toBeNull());
  });

  it.each(["input", "paste", "composition"] as const)(
    "%s keeps the lesson away until the person leaves the text field",
    async (kind) => {
      const task = await openTask(defaultTask());
      await task.waitForWholeList();
      const field = screen.getByTestId("beside-window-textarea");
      act(() => field.focus());
      if (kind === "input") {
        fireEvent.input(field, { target: { value: "typed" } });
      } else if (kind === "paste") {
        fireEvent.paste(field);
      } else {
        fireEvent.compositionStart(field);
      }
      await task.say(dueLesson(FIRST_MIGRATED_AT + 17, "off"), EPOCH_ONE);
      if (kind === "composition") {
        fireEvent.compositionEnd(field);
      }
      expect(task.windowNode()).toBeNull();
      act(() => screen.getByTestId("outside-app-control").focus());
      await waitFor(() => expect(task.windowNode()).not.toBeNull());
    },
  );

  it("does not treat focus alone as typing", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    act(() => screen.getByTestId("beside-window-textarea").focus());
    await task.say(dueLesson(FIRST_MIGRATED_AT + 18, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());
  });

  it("leaves focus in a hosted chat during the wait, then returns it to the lesson", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "running",
          phase: "prepare",
          chunksDone: 0,
          chunksTotal: 1,
        },
      });
    });
    const hostedChatControl = screen.getByTestId("hosted-chat-control");
    act(() => hostedChatControl.focus());
    expect(document.activeElement).toBe(hostedChatControl);

    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "idle",
          phase: null,
          chunksDone: 0,
          chunksTotal: 0,
        },
      });
    });
    await task.say(dueLesson(FIRST_MIGRATED_AT + 23, "off"), EPOCH_ONE);
    await waitFor(() => expect(task.windowNode()).not.toBeNull());

    act(() => hostedChatControl.focus());
    expect(document.activeElement).toBe(task.windowNode());

    const outside = screen.getByTestId("outside-app-control");
    act(() => outside.focus());
    expect(document.activeElement).toBe(outside);
  });

  it("holds for dictation of this task, but not a dictation of another task", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    task.renderAgain({
      dictationEpicId: task.rig.handle.epicId,
      dictationPending: true,
    });
    await task.say(dueLesson(FIRST_MIGRATED_AT + 19, "off"), EPOCH_ONE);
    expect(task.windowNode()).toBeNull();
    task.renderAgain({ dictationPending: false });
    await waitFor(() => expect(task.windowNode()).not.toBeNull());

    task.leave();
    const otherTask = await openTask(defaultTask());
    await otherTask.waitForWholeList();
    otherTask.renderAgain({
      dictationEpicId: "another-task",
      dictationPending: true,
    });
    await otherTask.say(dueLesson(FIRST_MIGRATED_AT + 21, "off"), EPOCH_ONE);
    await waitFor(() => expect(otherTask.windowNode()).not.toBeNull());
  });

  it("shows the wait window during migration, then opens the lesson for its due word", async () => {
    const task = await openTask(defaultTask());
    await task.waitForWholeList();
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "running",
          phase: "prepare",
          chunksDone: 0,
          chunksTotal: 1,
        },
      });
    });
    expect(
      screen.getByRole("heading", { name: "Migrating your task" }),
    ).not.toBeNull();
    await task.say(dueLesson(FIRST_MIGRATED_AT + 20, "off"), EPOCH_ONE);
    expect(screen.queryByRole("heading", { name: DUE_COPY })).toBeNull();
    act(() => {
      task.rig.handle.store.setState({
        migration: {
          status: "idle",
          phase: null,
          chunksDone: 0,
          chunksTotal: 0,
        },
      });
    });
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: DUE_COPY })).not.toBeNull(),
    );
  });
});

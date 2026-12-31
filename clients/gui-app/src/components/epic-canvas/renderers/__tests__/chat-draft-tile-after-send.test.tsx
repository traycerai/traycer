import {
  bodySeam,
  claudeCatalog,
  CLAUDE_SETTINGS,
  BOT,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  locks,
  mountDraftTile,
  mountDraftTileRig,
  startDraftTileCase,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { File as NodeFile } from "node:buffer";
import { act, fireEvent, screen, within } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  onTestFinished,
} from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import type {
  CreateChatRequestV18,
  CreateChatResponseV18,
} from "@traycer/protocol/host/epic/unary-schemas";
import type { HostRpcRegistry } from "@traycer/protocol/host/index";
import type { MockHandlerMap } from "@traycer-clients/shared/host-client/mock/mock-host-messenger";
import { untilClockless } from "@/__tests__/until-clockless";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import { forgetSentText } from "@/lib/bots-in-tasks/sent-draft-box";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setHostAgentActivityHealthForTests,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
  retainUnsentOpening,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import {
  closeSentDraft,
  useInitialChatHandoffStore,
} from "@/stores/epics/initial-chat-handoff-store";
import {
  changeChatDraft,
  editChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";
import {
  deviceFile,
  docOfDeviceFiles,
  type DeviceFile,
} from "@/lib/composer/__tests__/file-computer-fixtures";
import { messageFiles } from "@/lib/composer/message-files";
import { queryClient } from "@/lib/query-client";
import { authQueryKeys } from "@/lib/query-keys";

// These cases exercise the handoff, including workspace resolution, but
// never interact with the folder picker before Send.
vi.mock(
  "@/components/home/host-workspace-selector/host-workspace-selector",
  () => ({ ActiveHostWorkspaceControls: () => null }),
);

const toasts = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/lib/reportable-error-toast", () => ({
  reportableErrorToast: toasts.error,
}));

/** `epic.createChat` calls, each answered by the test. */
function heldCreates(): {
  readonly requests: CreateChatRequestV18[];
  readonly answers: ReadonlyArray<PromiseWithResolvers<CreateChatResponseV18>>;
  readonly handlers: MockHandlerMap<HostRpcRegistry>;
} {
  const requests: CreateChatRequestV18[] = [];
  const answers = [
    Promise.withResolvers<CreateChatResponseV18>(),
    Promise.withResolvers<CreateChatResponseV18>(),
  ];
  return {
    requests,
    answers,
    handlers: {
      "epic.createChat": (request) => {
        requests.push(request);
        return answers[requests.length - 1].promise;
      },
    },
  };
}

/** A draft holding "sent words", with Send pressed and the create unanswered. */
async function sendWords() {
  const creates = heldCreates();
  const rig = await mountDraftTile(
    (created) => editChatDraft(created, { content: doc("sent words") }),
    [],
    creates.handlers,
  );
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await untilClockless(() => creates.requests.length === 1);
  return { ...rig, creates };
}

function storeRefusal(chatId: string): CreateChatResponseV18 {
  return {
    chatId,
    refusal: {
      kind: "local-store-unavailable",
      message: "The store is closed.",
      remedy: "Reopen it.",
    },
  };
}

function type(content: JsonContent): void {
  act(() => {
    bodySeam.latestProps?.onDocumentChange(content, { from: 1, to: 1 });
  });
}

function blocks(...texts: ReadonlyArray<string>): JsonContent {
  return {
    type: "doc",
    content: texts.flatMap((text) => doc(text).content ?? []),
  };
}

/** What each mounted copy's box holds. */
function boxes(): ReadonlyArray<string | null> {
  return screen.getAllByTestId("draft-box").map((box) => box.textContent);
}

/** The sent chat's row reaching the task, which lets its tab become the chat. */
function chatArrives(chatId: string): void {
  const handle = __getOpenEpicRegistryForTests().peek(EPIC);
  if (handle === null) throw new Error("the task is not warm");
  act(() => {
    handle.store.setState((state) => ({
      chats: {
        allIds: [...state.chats.allIds, chatId],
        byId: {
          ...state.chats.byId,
          [chatId]: chatProjection(chatId, {
            hostId: HOST,
            userId: USER,
            ownedByViewer: true,
            chatKind: "thread",
            threadOf: BOT,
            parentId: BOT,
            title: "Sent",
          }),
        },
      },
    }));
  });
}

function tilesOf(tabId: string) {
  return Object.values(
    useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId ?? {},
  );
}

function composerContent(chatId: string): JsonContent {
  return readComposerDraftSnapshot({ epicId: EPIC, chatId }).content;
}

async function answerCreated(
  answer: PromiseWithResolvers<CreateChatResponseV18>,
  chatId: string,
): Promise<void> {
  await act(async () => {
    answer.resolve({ chatId, resolution: "created" });
    await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
  });
}

async function answerRefused(
  answer: PromiseWithResolvers<CreateChatResponseV18>,
  chatId: string,
): Promise<void> {
  await act(async () => {
    answer.resolve(storeRefusal(chatId));
    await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
  });
}

async function adoptAfterRemoval(
  draft: MountedTileRig["draft"],
  tabId: string,
): Promise<void> {
  chatArrives(draft.chatId);
  await act(async () => {
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.issue?.code === "unsent" ||
        tilesOf(tabId)[0]?.type === "chat",
    );
  });
}

async function draftRemoved(draftId: string): Promise<void> {
  await act(async () => {
    await untilClockless(
      () => useChatDrafts.getState().get(draftId) === undefined,
    );
  });
}

/** Lets the 150 ms save of the box run. */
async function saveDebounce(): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(150);
  });
}

function closeTab(tabId: string): void {
  const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
  const pane = collectPanes(canvas?.root ?? null)[0];
  act(() => {
    useEpicCanvasStore
      .getState()
      .closeCanvasTab(tabId, pane.id, pane.tabInstanceIds[0]);
  });
}

/** Waits for a closed draft to have handed `text` to its chat's box. */
async function handedToChat(
  draft: MountedTileRig["draft"],
  text: JsonContent,
): Promise<void> {
  await act(async () => {
    await untilClockless(() => {
      const row = useChatDrafts.getState().get(draft.id);
      return row?.destination === draft.chatId && (row.later ?? null) === null;
    });
  });
  expect(composerContent(draft.chatId)).toEqual(text);
  const kept = await readChatDraft(USER, draft.id);
  expect(kept?.destination).toBe(draft.chatId);
  expect(kept?.later ?? null).toBeNull();
}

/** The host reports these chats of the task as running a turn. */
function reportTurns(chatIds: ReadonlyArray<string>): void {
  const working = new Set(chatIds);
  act(() => {
    __setHostAgentActivityHealthForTests(HOST, {
      byEpic: new Map([[EPIC, { working, turn: working }]]),
    });
  });
}

/** Makes the thread draft a fork of its bot's chat. */
async function makeFork(created: MountedTileRig["draft"]): Promise<void> {
  await changeChatDraft(created, (current) => ({
    ...current,
    fork: {
      forkSource: {
        boundary: "assistantMessage",
        sourceChatId: BOT,
        assistantMessageId: "a-1",
        interviewBlockId: null,
        carriedInterviews: "settled",
        sourceOwnerUserId: null,
      },
      worktreeIntent: null,
    },
  }));
}

/** Holds the draft's lock, as another window sending it does. */
function holdDraftLock(draftId: string): () => void {
  const held = Promise.withResolvers<void>();
  void navigator.locks.request(draftId, () => held.promise);
  return () => {
    held.resolve();
  };
}

/** A draft another window is sending, with text typed after its Send. */
async function mountSentElsewhere() {
  const other: { release: () => void } = { release: () => undefined };
  const rig = await mountDraftTile(
    async (created) => {
      await editChatDraft(created, {
        content: doc("sent words"),
        later: doc("typed after"),
      });
      other.release = holdDraftLock(created.id);
    },
    [],
    {},
  );
  return { ...rig, releaseOther: () => other.release() };
}

/** A page reload forgets the send this window had under way, and its locks. */
function reloadPage(rig: MountedTileRig): void {
  locks?.release([rig.draft.id]);
  forgetSentText(rig.draft.id);
  act(() => {
    closeSentDraft(rig.draft.id);
  });
  rig.reload();
}

/** Writes the draft without this window's store and box hearing of it. */
async function inAnotherWindow(
  draftId: string,
  write: (row: MountedTileRig["draft"]) => Promise<unknown>,
): Promise<void> {
  const seen = useChatDrafts.getState();
  const row = seen.get(draftId);
  if (row === undefined) throw new Error("expected the draft");
  await act(async () => {
    await write(row);
    useChatDrafts.setState(seen, true);
  });
}

async function editInAnotherWindow(
  draftId: string,
  content: JsonContent,
): Promise<void> {
  await inAnotherWindow(draftId, (row) => editChatDraft(row, { content }));
}

function signInAnotherAccount(): void {
  useAuthStore.setState({
    profile: {
      userId: "another-account",
      userName: "Other",
      email: "other@test.dev",
    },
  });
}

/** Runs `then` as the next `method` request of a draft transaction is made. */
function atNextRequest(method: "get" | "delete", then: () => void) {
  const spy = vi
    .spyOn(IDBObjectStore.prototype, method)
    .mockImplementationOnce(function (this: IDBObjectStore, key) {
      spy.mockRestore();
      then();
      return this[method](key);
    });
  return spy;
}

/** A sent message the create refused, then edited in another window. */
async function refusedThenEditedElsewhere() {
  const rig = await sendWords();
  await answerRefused(rig.creates.answers[0], rig.draft.chatId);
  await editInAnotherWindow(
    rig.draft.id,
    blocks("sent words", "from elsewhere"),
  );
  expect(boxes()).toEqual([JSON.stringify(doc("sent words"))]);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await untilClockless(() => rig.creates.requests.length === 2);
  expect(rig.creates.requests[1].initialMessage).toEqual(
    rig.creates.requests[0].initialMessage,
  );
  return rig;
}

const phone = vi.hoisted(() => ({ active: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (original) => ({
  ...(await original<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => phone.active,
}));

beforeEach(() => {
  startDraftTileCase();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  phone.active = false;
  endDraftTileCase();
  useAgentActivityStore.getState().resetHost(HOST);
  useInitialChatHandoffStore.getState().resetForTests();
});

describe("ChatDraftTile after Send", () => {
  async function pressSend(answer: "bot" | "thread" | "refused" | "appended") {
    const { useComposerRunSettingsStore } =
      await import("@/stores/composer/composer-run-settings-store");
    const { OpeningIntentStreams } =
      await import("@/providers/opening-intent-streams");
    const registry = await import("@/lib/registries/chat-session-registry");
    const { createLegacyChatStream } =
      await import("@/stores/chats/__tests__/chat-session-test-support");
    const chat = createLegacyChatStream();
    const sessions = registry.getChatSessionRegistry();
    bodySeam.realBody = true;
    const creates = heldCreates();
    const { draft } = await mountDraftTileRig({
      windowServices: <OpeningIntentStreams navigate={vi.fn()} />,
      thread:
        answer === "bot"
          ? null
          : {
              botChatId: BOT,
              anchorMessageId: answer === "appended" ? "prior" : null,
              anchorAt: null,
            },
      remoteHosts: [],
      rows:
        answer === "bot"
          ? []
          : [
              chatProjection(BOT, {
                hostId: HOST,
                userId: USER,
                ownedByViewer: true,
                chatKind: "bot",
                title: "Builder",
              }),
            ],
      handlers: {
        ...claudeCatalog(["claude-sonnet"], []),
        ...creates.handlers,
      },
      prepareDraft: async (created) => {
        await editChatDraft(created, { content: doc("sent words") });
        useComposerRunSettingsStore
          .getState()
          .setGlobalRunSettings(HOST, CLAUDE_SETTINGS, 1);
      },
    });
    await untilClockless(
      () =>
        bodySeam.latestProps?.canSubmit === true &&
        !!bodySeam.latestProps.toolbarStore.getState().selection.modelSlug,
    );
    const target = answer === "appended" ? "existing-thread" : draft.chatId;
    registry.__setChatStreamClientFactoryForTests(
      (epic, id, callbacks, host) => {
        expect([epic, id, host]).toEqual([EPIC, target, HOST]);
        return chat.streamClientFactory(epic, id, callbacks);
      },
    );
    onTestFinished(() => {
      registry.__setChatStreamClientFactoryForTests(null);
      sessions.forceRelease(EPIC, target, HOST);
    });
    const send = screen.getByRole("button", { name: "Send" });
    expect(send.hasAttribute("disabled")).toBe(false);
    if (phone.active)
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    fireEvent.pointerDown(send);
    fireEvent.click(send, { detail: 1 });
    return { draft, creates, chat };
  }

  it.each(["THREAD_WORKSPACE_PENDING", "uncertain"] as const)(
    "keeps Stop on Retry only if the first create could have reached the thread (%s)",
    async (code) => {
      const { HostRpcError } =
        await import("@traycer-clients/shared/host-transport/host-messenger");
      const { draft, creates } = await pressSend("thread");
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      await untilClockless(() => creates.requests.length === 1);
      await act(async () => {
        creates.answers[0].reject(
          code === "uncertain"
            ? new Error("Reply lost")
            : new HostRpcError({
                code,
                message: "Folders pending",
                requestId: "wait-for-workspace",
                method: "epic.createChat",
                fatalDetails: null,
              }),
        );
        await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      });
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      await untilClockless(() => creates.requests.length === 2);
      expect(creates.requests[1].initialMessage).toEqual(
        creates.requests[0].initialMessage,
      );
      await answerCreated(creates.answers[1], draft.chatId);
      const held = useInitialChatHandoffStore.getState().openingStops;
      expect(held.map(({ stop }) => stop.target.messageId)).toEqual(
        code === "uncertain" ? [draft.messageId] : [],
      );
    },
  );

  it("carries the phone double tap hold from a New thread Retry and keeps confirmation across takeover", async () => {
    phone.active = true;
    const { draft, creates } = await pressSend("thread");
    const button = () => screen.getByRole("button", { name: "Stop" });
    expect(button().hasAttribute("disabled")).toBe(true);
    await untilClockless(() => creates.requests.length === 1);
    await answerRefused(creates.answers[0], draft.chatId);
    act(() => {
      vi.advanceTimersByTime(400);
    });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 2);
    act(() => {
      vi.advanceTimersByTime(499);
    });
    expect(button().hasAttribute("disabled")).toBe(true);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(button().hasAttribute("disabled")).toBe(false);

    fireEvent.click(button());
    const dialog = screen.getByRole("dialog");
    await answerCreated(creates.answers[1], draft.chatId);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(useInitialChatHandoffStore.getState().openingStops).toMatchObject([
      { stop: { confirming: true, reserved: false } },
    ]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(0);
  });

  it.each(["bot", "thread", "refused", "appended"] as const)(
    "holds the first Stop in a sent draft until the %s answer",
    async (answer) => {
      const { draft, creates, chat } = await pressSend(answer);
      act(() => {
        vi.advanceTimersByTime(266);
      });
      const button = screen.getByRole("button", { name: "Stop" });
      expect(button.closest("[inert]")).toBeNull();
      fireEvent.pointerDown(button);
      fireEvent.click(button, { detail: 1 });
      expect(screen.getByRole("button", { name: "Stopping" })).toBe(button);
      await untilClockless(() => creates.requests.length === 1);
      const stops = () => useInitialChatHandoffStore.getState().openingStops;
      const initial = creates.requests[0].initialMessage;
      expect(stops()).toMatchObject([
        {
          stop: {
            reserved: true,
            target: {
              messageId: draft.messageId,
              clientActionId: draft.clientActionId,
            },
          },
        },
      ]);
      expect(initial?.messageId).toBe(draft.messageId);
      if (answer === "refused") {
        await answerRefused(creates.answers[0], draft.chatId);
        expect(stops()).toEqual([]);
        expect(screen.getByRole("textbox").textContent).toContain("sent words");
        return;
      }
      const chatId = answer === "appended" ? "existing-thread" : draft.chatId;
      await act(async () => {
        creates.answers[0].resolve({
          chatId,
          resolution: answer === "appended" ? "appended" : "created",
        });
        await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      });
      const stop = stops().at(0)?.stop;
      if (!stop) throw new Error("Expected the opening Stop");
      expect(stop.reserved).toBe(false);
      expect(stop.target.chatId).toBe(chatId);
      const { emitLegacySnapshot, emitOpeningTurn } =
        await import("@/stores/chats/__tests__/chat-session-test-support");
      const address = {
        userId: USER,
        epicId: EPIC,
        chatId,
        hostId: HOST,
        snapshotHostId: HOST,
      };
      act(() => {
        const callbacks = chat.callbacks();

        emitLegacySnapshot(callbacks, address, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        });
        expect(chat.sent).toEqual([]);
        emitOpeningTurn(callbacks, address, draft.messageId, "draft-turn");
        expect(chat.sent).toMatchObject([
          { kind: "stop", chatId, turnId: "draft-turn" },
        ]);
      });
    },
  );

  it("draws the message as sent at the press and gives text typed after it to the new chat's box", async () => {
    const creates = heldCreates();
    const { draft, tabId } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      creates.handlers,
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(screen.getByText("sent words")).toBeDefined();
    expect(bodySeam.latestProps?.canSubmit).toBe(false);
    expect(bodySeam.latestProps?.turnStarting).toBe(true);

    await untilClockless(() => creates.requests.length === 1);
    expect(creates.requests[0].initialMessage?.content).toEqual(
      doc("sent words"),
    );

    type(doc("typed after"));
    await saveDebounce();
    await untilClockless(
      () => (useChatDrafts.getState().get(draft.id)?.later ?? null) !== null,
    );
    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      content: doc("sent words"),
      later: doc("typed after"),
    });

    await answerCreated(creates.answers[0], draft.chatId);
    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat-draft", id: draft.id }),
    ]);
    expect(screen.getByText("sent words")).toBeDefined();

    chatArrives(draft.chatId);
    await draftRemoved(draft.id);

    await untilClockless(() => tilesOf(tabId)[0]?.type === "chat");
    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat", id: draft.chatId }),
    ]);
    expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
    expect(await readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it.each([
    ["text typed", doc("final later text")],
    ["the box cleared", { type: "doc", content: [{ type: "paragraph" }] }],
  ])(
    "gives the new chat's box %s just before the draft is removed",
    async (_name, last) => {
      const { draft, creates } = await sendWords();
      type(doc("first later text"));
      await answerCreated(creates.answers[0], draft.chatId);

      atNextRequest("get", () => {
        bodySeam.latestProps?.onDocumentChange(last, { from: 1, to: 1 });
      });
      chatArrives(draft.chatId);
      await draftRemoved(draft.id);

      expect(composerContent(draft.chatId)).toEqual(last);
    },
  );

  it("puts a refused message back above the text typed since, and Retry sends the original again", async () => {
    const { draft, tabId, creates } = await sendWords();
    type(doc("typed after"));

    await answerRefused(creates.answers[0], draft.chatId);
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(
      blocks("sent words", "typed after"),
    );
    expect(bodySeam.latestProps?.turnStarting).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 2);
    expect(creates.requests[1].chatId).toBe(creates.requests[0].chatId);
    expect(creates.requests[1].initialMessage).toEqual(
      creates.requests[0].initialMessage,
    );

    chatArrives(draft.chatId);
    await answerCreated(creates.answers[1], draft.chatId);
    await draftRemoved(draft.id);
    await untilClockless(() => tilesOf(tabId)[0]?.type === "chat");
    expect(composerContent(draft.chatId)).toEqual(blocks("typed after"));
  });

  it("writes the restored text at once when the refusal itself could not be saved", async () => {
    const { draft, creates } = await sendWords();
    type(doc("typed after"));

    const putSpy = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(() => {
        throw new Error("idb put failed");
      });
    try {
      await answerRefused(creates.answers[0], draft.chatId);
      // No timer is advanced: the write does not wait for the debounce.
      await untilClockless(
        () =>
          useChatDrafts.getState().get(draft.id)?.content.content?.length === 2,
      );
    } finally {
      putSpy.mockRestore();
    }

    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      content: blocks("sent words", "typed after"),
      later: null,
    });
  });

  it("brings the saved later text back under the message after a reload mid-send, and Retry sends the original", async () => {
    const rig = await sendWords();
    const { draft, creates } = rig;
    type(doc("typed after"));
    await saveDebounce();
    await untilClockless(
      () => (useChatDrafts.getState().get(draft.id)?.later ?? null) !== null,
    );

    reloadPage(rig);
    await untilClockless(
      () => screen.queryByRole("button", { name: "Retry" }) !== null,
    );
    const restored = blocks("sent words", "typed after");
    expect(boxes()).toEqual([JSON.stringify(restored)]);
    await untilClockless(
      () => useChatDrafts.getState().get(draft.id)?.later === null,
    );
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(restored);

    // A reload drops the request with its page. Here it still holds the host's
    // one create lane, so it is ended as a lost connection ends it.
    await act(async () => {
      creates.answers[0].reject(new Error("the page went"));
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id)?.issue?.code !== undefined,
      );
    });

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 2);
    expect(creates.requests[1].chatId).toBe(creates.requests[0].chatId);
    expect(creates.requests[1].initialMessage).toEqual(
      creates.requests[0].initialMessage,
    );

    chatArrives(draft.chatId);
    await answerCreated(creates.answers[1], draft.chatId);
    await draftRemoved(draft.id);
    expect(composerContent(draft.chatId)).toEqual(blocks("typed after"));
  });

  it("hands the saved later text to the chat whose row arrives after a reload", async () => {
    const rig = await sendWords();
    const { draft, tabId, creates } = rig;
    type(doc("typed after"));
    await saveDebounce();
    await answerCreated(creates.answers[0], draft.chatId);

    reloadPage(rig);
    await untilClockless(
      () => screen.queryByText("Opening conversation\u2026") !== null,
    );
    chatArrives(draft.chatId);
    await draftRemoved(draft.id);

    await untilClockless(() => tilesOf(tabId)[0]?.type === "chat");
    expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
    expect(await readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it("hands over the later text of a draft whose tab was closed before the create was answered, and keeps the way to its chat", async () => {
    const { draft, tabId, creates } = await sendWords();
    type(doc("typed after"));

    closeTab(tabId);
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    await answerCreated(creates.answers[0], draft.chatId);
    await handedToChat(draft, doc("typed after"));
    expect(tilesOf(tabId)).toEqual([]);

    act(() => {
      useEpicCanvasStore.getState().openTileInTab(tabId, {
        type: "chat-draft",
        id: draft.id,
        instanceId: `instance-${draft.id}`,
        hostId: HOST,
        name: "New thread",
      });
    });
    chatArrives(draft.chatId);
    await draftRemoved(draft.id);
    await untilClockless(() => tilesOf(tabId)[0]?.type === "chat");
    expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
  });

  it.each([
    ["was saved already", true],
    ["is still waiting to be saved", false],
  ])(
    "hands over later text that %s when the tab closes before the chat's row arrives",
    async (_name, saved) => {
      const { draft, tabId, creates } = await sendWords();
      await answerCreated(creates.answers[0], draft.chatId);
      type(doc("typed after"));
      if (saved) {
        await saveDebounce();
        await untilClockless(
          () =>
            (useChatDrafts.getState().get(draft.id)?.later ?? null) !== null,
        );
      }

      closeTab(tabId);

      await handedToChat(draft, doc("typed after"));
    },
  );

  it("sends the message of a tab closed before the send is claimed, keeping the draft for it", async () => {
    const creates = heldCreates();
    const { draft, tabId } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      creates.handlers,
    );

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    closeTab(tabId);
    expect(creates.requests).toHaveLength(0);

    await untilClockless(() => creates.requests.length === 1);
    expect(creates.requests[0].initialMessage?.content).toEqual(
      doc("sent words"),
    );
    expect((await readChatDraft(USER, draft.id))?.submission).not.toBeNull();
    await answerCreated(creates.answers[0], draft.chatId);
  });

  it("leaves a thread setting picked after Send out of the draft, so the message is not left unsent", async () => {
    const { draft, creates } = await sendWords();
    const before = await readChatDraft(USER, draft.id);

    act(() => {
      bodySeam.latestProps?.toolbarStore
        .getState()
        .onExplicitPick?.({ permissionMode: "full_access" });
    });

    expect(await readChatDraft(USER, draft.id)).toEqual(before);
    chatArrives(draft.chatId);
    await answerCreated(creates.answers[0], draft.chatId);
    await draftRemoved(draft.id);
    expect(composerContent(draft.chatId)).toEqual({
      type: "doc",
      content: [{ type: "paragraph" }],
    });
  });

  it("says a draft held by another send is being sent, and leaves it as it was", async () => {
    const creates = heldCreates();
    const { draft } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      creates.handlers,
    );
    const before = await readChatDraft(USER, draft.id);
    const release = holdDraftLock(draft.id);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    type(doc("typed after"));

    await act(async () => {
      await untilClockless(
        () => screen.queryByText("This draft is already being sent.") !== null,
      );
    });
    expect(boxes()).toEqual([
      JSON.stringify(blocks("sent words", "typed after")),
    ]);
    expect(creates.requests).toHaveLength(0);
    expect(await readChatDraft(USER, draft.id)).toEqual(before);
    release();
  });

  it("folds another window's later text under the message only once that window lets go of the draft", async () => {
    const { draft, releaseOther } = await mountSentElsewhere();
    await expect(navigator.locks.query()).resolves.toMatchObject({
      pending: [{ name: draft.id }],
    });
    expect(await readChatDraft(USER, draft.id)).toEqual(draft);

    await act(async () => {
      releaseOther();
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id)?.later === null,
      );
    });

    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      content: blocks("sent words", "typed after"),
      later: null,
    });
  });

  it("does not fold the later text of a draft that has its destination by then", async () => {
    const { draft, releaseOther } = await mountSentElsewhere();

    await act(async () => {
      await changeChatDraft(draft, (current) => ({
        ...current,
        destination: current.chatId,
      }));
      releaseOther();
      await untilClockless(() => locks?.heldNames().length === 0);
    });

    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      content: doc("sent words"),
      later: doc("typed after"),
    });
  });

  it.each([["succeeds"], ["is refused"]])(
    "takes later text once when another window already put it in the draft and the create %s",
    async (outcome) => {
      const { draft, creates } = await sendWords();
      type(doc("typed after"));
      await saveDebounce();
      await untilClockless(
        () => (useChatDrafts.getState().get(draft.id)?.later ?? null) !== null,
      );
      const row = useChatDrafts.getState().get(draft.id);
      if (row === undefined) throw new Error("expected the draft");
      await act(async () => {
        await editChatDraft(row, {
          content: blocks("sent words", "typed after"),
          later: null,
        });
      });

      if (outcome === "succeeds") {
        chatArrives(draft.chatId);
        await answerCreated(creates.answers[0], draft.chatId);
        await draftRemoved(draft.id);
        expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
      } else {
        await answerRefused(creates.answers[0], draft.chatId);
        const restored = blocks("sent words", "typed after");
        expect((await readChatDraft(USER, draft.id))?.content).toEqual(
          restored,
        );
        expect(boxes()).toEqual([JSON.stringify(restored)]);
      }
    },
  );

  it("gives the chat the whole text once when its create is refused as a mismatch with that chat", async () => {
    const { draft, tabId, creates } = await sendWords();
    type(doc("typed after"));
    chatArrives(draft.chatId);

    await act(async () => {
      creates.answers[0].resolve({
        chatId: draft.chatId,
        refusal: {
          kind: "mismatch",
          message: "That chat has another message.",
          remedy: "Send it again.",
          destination: { epicId: EPIC, chatId: draft.chatId },
        },
      });
      await untilClockless(() => locks?.heldNames().length === 0);
    });
    await draftRemoved(draft.id);
    await untilClockless(() => tilesOf(tabId)[0]?.type === "chat");

    expect(composerContent(draft.chatId)).toEqual(
      blocks("sent words", "typed after"),
    );
  });

  it("keeps another window's edit, and this window's later text, when the create succeeds", async () => {
    const { draft, tabId, creates } = await sendWords();
    const row = useChatDrafts.getState().get(draft.id);
    if (row === undefined) throw new Error("expected the draft");
    await act(async () => {
      await editChatDraft(row, {
        content: blocks("sent words", "from elsewhere"),
      });
    });
    type(doc("typed after"));

    chatArrives(draft.chatId);
    await answerCreated(creates.answers[0], draft.chatId);
    await draftRemoved(draft.id);

    expect(composerContent(draft.chatId)).toEqual(
      blocks("from elsewhere", "typed after"),
    );
    expect(tilesOf(tabId)[0]?.type).toBe("chat");
  });

  it.each([
    ["with text typed since", "typed after"],
    ["with nothing typed since", null],
  ])(
    "keeps another window's edit in a refused message put back %s",
    async (_name, later) => {
      const { draft, creates } = await sendWords();
      const row = useChatDrafts.getState().get(draft.id);
      if (row === undefined) throw new Error("expected the draft");
      await act(async () => {
        await editChatDraft(row, {
          content: blocks("sent words", "from elsewhere"),
        });
      });
      if (later !== null) type(doc(later));

      await answerRefused(creates.answers[0], draft.chatId);

      const restored =
        later === null
          ? blocks("sent words", "from elsewhere")
          : blocks("sent words", "from elsewhere", later);
      expect((await readChatDraft(USER, draft.id))?.content).toEqual(restored);
      expect(boxes()).toEqual([JSON.stringify(restored)]);
    },
  );

  it("keeps what was typed just before Retry, ahead of its save", async () => {
    const { draft, creates } = await sendWords();
    type(doc("typed after"));
    await answerRefused(creates.answers[0], draft.chatId);

    type(blocks("sent words", "typed after", "typed before Retry"));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 2);
    expect(creates.requests[1].initialMessage).toEqual(
      creates.requests[0].initialMessage,
    );

    chatArrives(draft.chatId);
    await answerCreated(creates.answers[1], draft.chatId);
    await draftRemoved(draft.id);
    expect(composerContent(draft.chatId)).toEqual(
      blocks("typed after", "typed before Retry"),
    );
  });

  it("shows a refused message again in both copies of the draft in one window", async () => {
    const creates = heldCreates();
    const { draft, mountCopy } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      creates.handlers,
    );
    mountCopy();
    const written = JSON.stringify(doc("sent words"));
    expect(boxes()).toEqual([written, written]);

    fireEvent.click(screen.getAllByRole("button", { name: "Send" })[0]);
    await untilClockless(() => creates.requests.length === 1);
    expect(boxes()).not.toContain(written);

    await answerRefused(creates.answers[0], draft.chatId);
    expect(boxes()).toEqual([written, written]);
  });

  it("locks the toolbar's settings from Send on, a refused send included", async () => {
    const creates = heldCreates();
    const { draft } = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("sent words") }),
      [],
      creates.handlers,
    );
    expect(bodySeam.latestProps?.settingsLocked).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(bodySeam.latestProps?.settingsLocked).toBe(true);

    await untilClockless(() => creates.requests.length === 1);
    await answerRefused(creates.answers[0], draft.chatId);
    expect(screen.getByRole("button", { name: "Retry" })).toBeDefined();
    expect(bodySeam.latestProps?.settingsLocked).toBe(true);
  });

  it("keeps text added before Retry for the chat's box through a reload after the answer", async () => {
    const rig = await sendWords();
    const { draft, creates } = rig;
    await answerRefused(creates.answers[0], draft.chatId);
    const added = blocks("sent words", "added");
    type(added);
    await saveDebounce();
    await untilClockless(
      () =>
        useChatDrafts.getState().get(draft.id)?.content.content?.length === 2,
    );

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 2);
    await answerCreated(creates.answers[1], draft.chatId);

    reloadPage(rig);
    await untilClockless(
      () => screen.queryByText("Opening conversation\u2026") !== null,
    );
    chatArrives(draft.chatId);
    await draftRemoved(draft.id);

    expect(composerContent(draft.chatId)).toEqual(doc("added"));
  });

  it.each([
    ["before its create is answered", true],
    ["after it, before the chat's row arrives", false],
  ])(
    "stops drawing a fork's message as sent when its tab closes %s",
    async (_name, closesFirst) => {
      const creates = heldCreates();
      const { draft, tabId } = await mountDraftTile(
        async (created) => {
          await makeFork(created);
          await editChatDraft(created, { content: doc("sent words") });
        },
        [],
        creates.handlers,
      );
      const drawnAsSent = () =>
        useInitialChatHandoffStore.getState().sentDrafts.has(draft.id);
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await untilClockless(() => creates.requests.length === 1);
      if (closesFirst) closeTab(tabId);
      expect(drawnAsSent()).toBe(true);

      await answerCreated(creates.answers[0], draft.chatId);
      if (!closesFirst) {
        expect(drawnAsSent()).toBe(true);
        closeTab(tabId);
      }

      await untilClockless(() => !drawnAsSent());
    },
  );

  it("keeps another chat's message delivered with the tab closed, until its turn ends", async () => {
    const { draft, tabId, creates } = await sendWords();
    closeTab(tabId);

    await answerCreated(creates.answers[0], draft.chatId);

    const sent = () =>
      useInitialChatHandoffStore.getState().sentDrafts.get(draft.id);
    expect(sent()?.status).toBe("sending");
    reportTurns([draft.chatId]);
    expect(sent()?.status).toBe("sending");
    reportTurns([]);
    expect(sent()).toBeUndefined();
  });

  it("keeps another window's edit of a refused message when Retry sends the original", async () => {
    const { draft, creates } = await refusedThenEditedElsewhere();

    chatArrives(draft.chatId);
    await answerCreated(creates.answers[1], draft.chatId);
    await draftRemoved(draft.id);

    expect(composerContent(draft.chatId)).toEqual(doc("from elsewhere"));
  });

  it("keeps another window's edit below the message, once, when Retry is refused too", async () => {
    const { draft, creates } = await refusedThenEditedElsewhere();

    await answerRefused(creates.answers[1], draft.chatId);

    const restored = blocks("sent words", "from elsewhere");
    expect(boxes()).toEqual([JSON.stringify(restored)]);
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(restored);
  });

  it("saves another window's edit above the later text the chat's box cannot take, without the sent message", async () => {
    const { draft, creates } = await sendWords();
    type(doc("typed after"));
    useComposerDraftStore
      .getState()
      .replaceDraft(
        { epicId: EPIC, chatId: draft.chatId },
        doc("in the box"),
        null,
      );
    await answerCreated(creates.answers[0], draft.chatId);
    await editInAnotherWindow(draft.id, blocks("sent words", "from elsewhere"));

    chatArrives(draft.chatId);
    await act(async () => {
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id)?.later === null,
      );
    });

    expect((await readChatDraft(USER, draft.id))?.content).toEqual(
      blocks("from elsewhere", "typed after"),
    );
    expect(composerContent(draft.chatId)).toEqual(doc("in the box"));
  });

  it("keeps the draft and its later text when another account signs in before the draft is removed", async () => {
    const { draft, creates } = await sendWords();
    await answerCreated(creates.answers[0], draft.chatId);

    const removal = atNextRequest("get", () => {
      bodySeam.latestProps?.onDocumentChange(doc("typed during removal"), {
        from: 1,
        to: 1,
      });
      signInAnotherAccount();
    });
    chatArrives(draft.chatId);
    await act(async () => {
      await untilClockless(
        () => useAuthStore.getState().profile?.userId !== USER,
      );
    });
    removal.mockRestore();
    await saveDebounce();

    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      destination: draft.chatId,
      content: doc("sent words"),
      later: doc("typed during removal"),
    });
    expect(
      JSON.stringify(useComposerDraftStore.getState().drafts),
    ).not.toContain("typed during removal");
  });

  it("shows its chat from the step that removes the draft on, leaving no box to type in", async () => {
    const { draft, tabId, creates } = await sendWords();
    await answerCreated(creates.answers[0], draft.chatId);

    let atRemoval: ReadonlyArray<string | undefined> = [];
    atNextRequest("delete", () => {
      atRemoval = tilesOf(tabId).map((tile) => tile?.type);
    });
    chatArrives(draft.chatId);
    await draftRemoved(draft.id);

    expect(atRemoval).toEqual(["chat"]);
  });

  it.each(["before", "after"] as const)(
    "keeps later text unsent when another window removed the draft and the occupied chat arrives %s autosave",
    async (arrival) => {
      const { draft, tabId, creates } = await sendWords();
      await answerCreated(creates.answers[0], draft.chatId);
      await inAnotherWindow(draft.id, (row) =>
        changeChatDraft(row, () => null),
      );
      useComposerDraftStore
        .getState()
        .replaceDraft(
          { epicId: EPIC, chatId: draft.chatId },
          doc("in the box"),
          null,
        );

      type(doc("typed after"));
      if (arrival === "after") {
        const before = useChatDrafts.getState().get(draft.id);
        await saveDebounce();
        await act(async () => {
          await untilClockless(
            () => useChatDrafts.getState().get(draft.id) !== before,
          );
        });
        expect(boxes()).toEqual([JSON.stringify(doc("typed after"))]);
      }
      await adoptAfterRemoval(draft, tabId);

      expect(await readChatDraft(USER, draft.id)).toMatchObject({
        content: doc("typed after"),
        later: null,
        issue: { code: "unsent" },
      });
      expect(tilesOf(tabId)).toEqual([
        expect.objectContaining({ type: "chat-draft", id: draft.id }),
      ]);
      expect(composerContent(draft.chatId)).toEqual(doc("in the box"));
    },
  );

  it.each(["before", "after"] as const)(
    "does not duplicate a follow-up taken by another window when the chat arrives %s autosave",
    async (arrival) => {
      const { draft, tabId, creates } = await sendWords();
      type(doc("follow-up"));
      await answerCreated(creates.answers[0], draft.chatId);
      await inAnotherWindow(draft.id, (row) =>
        changeChatDraft(row, (saved) => {
          if (
            !saved.later ||
            !retainUnsentOpening(
              { epicId: EPIC, chatId: saved.chatId },
              saved.later,
              [],
            )
          )
            throw new Error("expected the other window to take the follow-up");
          return null;
        }),
      );

      if (arrival === "after") await saveDebounce();
      await adoptAfterRemoval(draft, tabId);

      expect(await readChatDraft(USER, draft.id)).toBeUndefined();
      expect(tilesOf(tabId)[0]?.type).toBe("chat");
      expect(composerContent(draft.chatId)).toEqual(doc("follow-up"));
    },
  );

  it("becomes its chat, with the later text, when another window removed the draft first", async () => {
    const { draft, tabId, creates } = await sendWords();
    await answerCreated(creates.answers[0], draft.chatId);
    await inAnotherWindow(draft.id, (row) => changeChatDraft(row, () => null));
    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat-draft", id: draft.id }),
    ]);

    type(doc("typed after"));
    chatArrives(draft.chatId);
    await draftRemoved(draft.id);

    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat", id: draft.chatId }),
    ]);
    expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
  });
});

describe("ChatDraftTile: a draft's files", () => {
  beforeEach(() => {
    toasts.error.mockClear();
    vi.stubGlobal("File", NodeFile);
  });

  afterEach(() => {
    queryClient.removeQueries({ queryKey: authQueryKeys.hostOwnershipAll() });
  });

  /** A computer that lacks `file` until it is put to it. */
  function fileComputerHandlers(file: DeviceFile): {
    readonly askedChatIds: Array<string | null>;
    readonly handlers: MockHandlerMap<HostRpcRegistry>;
  } {
    const askedChatIds: Array<string | null> = [];
    let stored = false;
    return {
      askedChatIds,
      handlers: {
        "drafts.findFiles": (params) => {
          askedChatIds.push(params.chatId);
          return { missing: stored ? [] : [file.hash], unread: [] };
        },
        "drafts.readFile": () => ({ ok: false, reason: "missing" }),
        "drafts.putBlob": () => {
          stored = true;
          return { ok: true };
        },
      },
    };
  }

  /** A draft whose box names `file`, keeping its bytes where `keeps` says so. */
  async function sendDraftWithFile(file: DeviceFile, keeps: boolean) {
    const creates = heldCreates();
    const computer = fileComputerHandlers(file);
    const rig = await mountDraftTile(
      async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          files: keeps
            ? [
                {
                  hash: file.hash,
                  fileName: file.fileName,
                  mediaType: "text/plain",
                  file: new File([file.bytes], file.fileName, {
                    type: "text/plain",
                  }),
                },
              ]
            : [],
          content: docOfDeviceFiles([file]),
        }));
      },
      [],
      { ...creates.handlers, ...computer.handlers },
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    return { ...rig, creates, computer };
  }

  it("uploads what the computer lacks before the create, and a Retry asks with the chat's id", async () => {
    const file = await deviceFile("a.csv");
    const { draft, messenger, creates, computer } = await sendDraftWithFile(
      file,
      true,
    );
    await untilClockless(() => creates.requests.length === 1);

    expect(
      messenger.calls
        .map((call) => call.method)
        .filter(
          (method) =>
            method === "drafts.putBlob" || method === "epic.createChat",
        ),
    ).toEqual(["drafts.putBlob", "epic.createChat"]);
    const content = creates.requests[0].initialMessage?.content;
    expect(messageFiles(content ?? doc("")).map(({ hash }) => hash)).toEqual([
      file.hash,
    ]);
    expect(computer.askedChatIds).toEqual([null, null]);

    await answerRefused(creates.answers[0], draft.chatId);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 2);

    expect(computer.askedChatIds).toEqual([null, null, draft.chatId]);
    await answerCreated(creates.answers[1], draft.chatId);
  });

  it("leaves the draft unfrozen when a team's computer cannot be given a file", async () => {
    queryClient.setQueryData(authQueryKeys.hostOwnership(null, USER, HOST), {
      owner: { kind: "team", id: "team-1" },
    });
    const file = await deviceFile("a.csv");
    const { draft, creates } = await sendDraftWithFile(file, false);

    await untilClockless(() => toasts.error.mock.calls.length === 1);

    expect(toasts.error.mock.calls[0][0]).toBe("a.csv isn't available.");
    expect(creates.requests).toEqual([]);
    expect((await readChatDraft(USER, draft.id))?.submission).toBeNull();
  });
});

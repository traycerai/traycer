import {
  bodySeam,
  BOT,
  claudeCatalog,
  doc,
  endDraftTileCase,
  EPIC,
  HOST,
  locks,
  mountDraftTile,
  startDraftTileCase,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { File as NodeFile } from "node:buffer";
import { Children, isValidElement, type ReactNode } from "react";
import { act, fireEvent, screen } from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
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
import { setWebApp } from "@/lib/mobile-app";
import * as canvasStorage from "@/stores/epics/canvas/canvas-browser-storage";
import { endHandOverTurn } from "@/lib/bots-in-tasks/hand-over-turn";
import { finishClosedDraft } from "@/lib/bots-in-tasks/finish-closed-draft";
import * as draftStore from "@/stores/task-bots/chat-draft-store";
import { nextFakeWebLocksClient } from "@/lib/persist/test-support/fake-web-locks";
import { forgetSentText } from "@/lib/bots-in-tasks/sent-draft-box";
import { __getOpenEpicRegistryForTests } from "@/lib/registries/epic-session-registry";
import {
  __setHostAgentActivityHealthForTests,
  useAgentActivityStore,
} from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  readComposerDraftSnapshot,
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
import { makeAnnotation } from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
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

/** No send holds its draft; a tab keeps its turn to hand over for longer. */
function sendLocksFree(): boolean {
  return (locks?.heldNames() ?? []).every((name) =>
    name.startsWith("traycer-chat-draft-hand-over:"),
  );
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
    await untilClockless(() => sendLocksFree());
  });
}

async function answerRefused(
  answer: PromiseWithResolvers<CreateChatResponseV18>,
  chatId: string,
): Promise<void> {
  await act(async () => {
    answer.resolve(storeRefusal(chatId));
    await untilClockless(() => sendLocksFree());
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

/** The draft store opens its database once a file, from the first case's factory. */
let draftsDatabase: IDBFactory | null = null;

beforeEach(() => {
  startDraftTileCase();
  draftsDatabase ??= globalThis.indexedDB;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  endDraftTileCase();
  useAgentActivityStore.getState().resetHost(HOST);
  useInitialChatHandoffStore.getState().resetForTests();
});

describe("ChatDraftTile after Send", () => {
  it.each([
    ["no other tab shows the box", false],
    ["another tab shows it", true],
  ])(
    "gives the chat's box the later text once on the website when %s",
    async (_name, elsewhere) => {
      setWebApp(true);
      onTestFinished(() => setWebApp(false));
      vi.spyOn(canvasStorage, "tileOpenInOtherWindowRows").mockResolvedValue(
        elsewhere,
      );
      const { draft, tabId, creates } = await sendWords();
      type(doc("typed after"));
      await saveDebounce();
      await answerCreated(creates.answers[0], draft.chatId);

      chatArrives(draft.chatId);
      if (elsewhere) {
        await untilClockless(() => tilesOf(tabId)[0]?.type === "chat");
        // The text goes once the chat's box is saved with it.
        await act(async () => {
          await untilClockless(
            () =>
              (useChatDrafts.getState().get(draft.id)?.later ?? null) === null,
          );
        });
        // Kept for the other tab's box to find its chat by.
        expect(await readChatDraft(USER, draft.id)).toMatchObject({
          destination: draft.chatId,
          later: null,
        });
      } else {
        await draftRemoved(draft.id);
        expect(await readChatDraft(USER, draft.id)).toBeUndefined();
      }

      expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
    },
  );

  /** On the website, the chat has arrived and its box's save is held. */
  async function handingOver(closedFirst: boolean) {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    vi.spyOn(canvasStorage, "tileOpenInOtherWindowRows").mockResolvedValue(
      true,
    );
    const rig = await sendWords();
    type(doc("typed after"));
    await saveDebounce();
    await answerCreated(rig.creates.answers[0], rig.draft.chatId);
    if (closedFirst) closeTab(rig.tabId);
    if (locks === null) throw new Error("no locks");
    const release = locks.holdGrants();
    chatArrives(rig.draft.chatId);
    await act(async () => {
      await untilClockless(
        () =>
          JSON.stringify(composerContent(rig.draft.chatId)) ===
          JSON.stringify(doc("typed after")),
      );
    });
    const stored = async () => {
      const row = await readChatDraft(USER, rig.draft.id);
      if (row === undefined) throw new Error("the record is gone");
      return row;
    };
    return { ...rig, release, stored };
  }

  it.each([
    ["its tab became the chat", false],
    ["its tab was closed first", true],
  ])(
    "still owes the later text after a sign-out drops the box's save, when %s",
    async (_name, closedFirst) => {
      const { draft, release, stored } = await handingOver(closedFirst);
      const signedIn = useAuthStore.getState();

      await act(async () => {
        useAuthStore.getState().setSignedOut();
        release();
        await vi.advanceTimersByTimeAsync(0);
      });
      // What the sign-out takes off this browser.
      useComposerDraftStore.setState({ drafts: {} });
      useAuthStore.setState(signedIn, true);
      expect(await stored()).toMatchObject({ later: doc("typed after") });

      // Signed in again: the next look at the box hands it over.
      forgetSentText(draft.id);
      const row = await stored();
      await act(async () => {
        await finishClosedDraft(row);
      });
      expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
    },
  );

  it.each([
    ["the text it handed over", doc("typed after"), null],
    ["text saved since", doc("typed elsewhere"), doc("typed elsewhere")],
  ])(
    "lets go only once the box is saved, of a record that then has %s",
    async (_name, saved, left) => {
      const { draft, release, stored } = await handingOver(false);
      expect(await stored()).toMatchObject({ later: doc("typed after") });
      await changeChatDraft(draft, (current) => ({
        ...current,
        later: saved,
      }));

      await act(async () => {
        release();
        await untilClockless(() => sendLocksFree());
        await vi.advanceTimersByTimeAsync(0);
      });

      await act(async () => {
        await untilClockless(
          () =>
            JSON.stringify(
              useChatDrafts.getState().get(draft.id)?.later ?? null,
            ) === JSON.stringify(left),
        );
      });
    },
  );

  it("settles a text the chat's box already holds, with no unsent edit", async () => {
    const { draft, release, stored } = await handingOver(false);
    // The page ended before the record let go.
    await act(async () => {
      release();
      await untilClockless(() => sendLocksFree());
    });
    await changeChatDraft(draft, (current) => ({
      ...current,
      later: doc("typed after"),
    }));
    forgetSentText(draft.id);
    const row = await stored();

    await act(async () => {
      await finishClosedDraft(row);
    });

    expect(await stored()).toMatchObject({
      later: null,
      issue: null,
      content: doc("sent words"),
    });
    expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
  });

  it.each([
    ["nothing is owed", null],
    ["text is still owed and no tab has the turn", doc("still owed")],
  ])(
    "removes the record once a tab that did not send shows the chat and %s",
    async (_name, later) => {
      setWebApp(true);
      onTestFinished(() => setWebApp(false));
      vi.spyOn(canvasStorage, "tileOpenInOtherWindowRows").mockResolvedValue(
        false,
      );
      const { draft, tabId, creates } = await sendWords();
      await answerCreated(creates.answers[0], draft.chatId);
      await changeChatDraft(draft, (current) => ({ ...current, later }));
      // This tab stands for one that did not press Send, the sender gone.
      forgetSentText(draft.id);
      endHandOverTurn(draft.id);

      chatArrives(draft.chatId);
      await draftRemoved(draft.id);

      expect(tilesOf(tabId)).toEqual([
        expect.objectContaining({ type: "chat", id: draft.chatId }),
      ]);
      if (later !== null) expect(composerContent(draft.chatId)).toEqual(later);
    },
  );

  /** A second browser tab: the stores loaded again, and it hears nothing. */
  async function otherTab() {
    const mine = useAuthStore.getState();
    nextFakeWebLocksClient();
    vi.resetModules();
    if (draftsDatabase === null) throw new Error("no database");
    globalThis.indexedDB = draftsDatabase;
    const [mobile, auth, composer, finish, start] = await Promise.all([
      import("@/lib/mobile-app"),
      import("@/stores/auth/auth-store"),
      import("@/stores/composer/composer-draft-store"),
      import("@/lib/bots-in-tasks/finish-closed-draft"),
      import("@/lib/bots-in-tasks/start-thread"),
    ]);
    const drafts = await import("@/stores/task-bots/chat-draft-store");
    mobile.setWebApp(true);
    auth.useAuthStore.setState({
      status: mine.status,
      profile: mine.profile,
      contextMetadata: mine.contextMetadata,
    });
    return {
      drafts,
      finish,
      start,
      box: async (chatId: string): Promise<JsonContent> => {
        await composer.useComposerDraftStore.persist.rehydrate();
        return composer.readComposerDraftSnapshot({ epicId: EPIC, chatId })
          .content;
      },
    };
  }

  /** On the website, "Secon" is saved and typing goes on after the answer. */
  async function typingAfterSend() {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    vi.spyOn(canvasStorage, "tileOpenInOtherWindowRows").mockResolvedValue(
      false,
    );
    const rig = await sendWords();
    type(doc("Secon"));
    await saveDebounce();
    await untilClockless(
      () =>
        (useChatDrafts.getState().get(rig.draft.id)?.later ?? null) !== null,
    );
    const b = await otherTab();
    await answerCreated(rig.creates.answers[0], rig.draft.chatId);
    const read = await b.drafts.readChatDraft(USER, rig.draft.id);
    if (read === undefined) throw new Error("the record is gone");
    expect(read.later).toEqual(doc("Secon"));
    return { ...rig, b, read };
  }

  it.each(["the other tab", "the sending tab"])(
    "leaves the hand-over to the sending tab when %s turns into the chat first",
    async (first) => {
      const { draft, b, read } = await typingAfterSend();
      let other: Promise<boolean> | null = null;
      if (first === "the other tab") other = b.finish.finishSentDraft(read);
      type(doc("Second part"));
      await saveDebounce();

      chatArrives(draft.chatId);
      await draftRemoved(draft.id);
      await act(async () => {
        await (other ?? b.finish.finishSentDraft(read));
      });

      expect(composerContent(draft.chatId)).toEqual(doc("Second part"));
      expect(await b.box(draft.chatId)).toEqual(doc("Second part"));
      expect(await readChatDraft(USER, draft.id)).toBeUndefined();
      // Signing out and in brings nothing of it back.
      await draftStore.releaseChatDrafts(USER, null);
      await b.start.reopenReleasedDrafts(USER, EPIC);
      expect(await b.box(draft.chatId)).toEqual(doc("Second part"));
      expect(await readChatDraft(USER, draft.id)).toBeUndefined();
    },
  );

  it("hands over the saved text once when the sending tab is gone first", async () => {
    const { draft, b, read } = await typingAfterSend();
    const other = b.finish.finishSentDraft(read);

    // The browser lets go of what a closed or crashed tab held.
    await act(async () => {
      locks?.release([`traycer-chat-draft-hand-over:${draft.id}`]);
      await other;
    });

    expect(await b.box(draft.chatId)).toEqual(doc("Secon"));
    expect(await readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it("hands over the saved text once at the next sign-in when no tab was left", async () => {
    const { draft, b } = await typingAfterSend();
    locks?.release([`traycer-chat-draft-hand-over:${draft.id}`]);
    await draftStore.releaseChatDrafts(USER, null);

    await act(async () => {
      await b.start.reopenReleasedDrafts(USER, EPIC);
      await b.start.reopenReleasedDrafts(USER, EPIC);
    });

    expect(await b.box(draft.chatId)).toEqual(doc("Secon"));
    expect(await readChatDraft(USER, draft.id)).toBeUndefined();
  });

  it.each([
    ["emptied after use", doc(""), doc("the edit")],
    ["holding other text", doc("other text"), blocks("other text", "the edit")],
  ])(
    "moves an unsent edit into a chat's box %s",
    async (_name, held, expected) => {
      setWebApp(true);
      onTestFinished(() => setWebApp(false));
      vi.spyOn(canvasStorage, "tileOpenInOtherWindowRows").mockResolvedValue(
        false,
      );
      const chat = "winner-thread";
      const box = { epicId: EPIC, chatId: chat };
      const { draft } = await mountDraftTile(
        async (created) => {
          // Used before, so it has a draft id whatever it holds now.
          const composer = useComposerDraftStore.getState();
          composer.setSnapshot(box, doc("earlier"), null);
          composer.setSnapshot(box, held, null);
          await changeChatDraft(created, (current) => ({
            ...current,
            destination: chat,
            content: doc("the edit"),
            issue: {
              code: "unsent",
              message: "Message sent. Your later edit is unsent.",
              retryable: false,
            },
          }));
        },
        [
          chatProjection(chat, {
            hostId: HOST,
            userId: USER,
            ownedByViewer: true,
            chatKind: "thread",
            threadOf: BOT,
            parentId: BOT,
            title: "Sent",
          }),
        ],
        {},
      );

      await draftRemoved(draft.id);

      expect(composerContent(chat)).toEqual(expected);
      expect(await readChatDraft(USER, draft.id)).toBeUndefined();
    },
  );

  it("keeps an unsent edit until the chat's box is saved with it", async () => {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    vi.spyOn(canvasStorage, "tileOpenInOtherWindowRows").mockResolvedValue(
      false,
    );
    const chat = "winner-thread";
    const saves: { release: () => void } = { release: () => undefined };
    const { draft } = await mountDraftTile(
      async (created) => {
        await changeChatDraft(created, (current) => ({
          ...current,
          destination: chat,
          content: doc("the edit"),
          issue: {
            code: "unsent",
            message: "Message sent. Your later edit is unsent.",
            retryable: false,
          },
        }));
        if (locks === null) throw new Error("no locks");
        saves.release = locks.holdGrants();
      },
      [
        chatProjection(chat, {
          hostId: HOST,
          userId: USER,
          ownedByViewer: true,
          chatKind: "thread",
          threadOf: BOT,
          parentId: BOT,
          title: "Sent",
        }),
      ],
      {},
    );
    await act(async () => {
      await untilClockless(
        () =>
          JSON.stringify(composerContent(chat)) ===
          JSON.stringify(doc("the edit")),
      );
      // The transaction that moved it has ended once a later one has.
      await changeChatDraft(draft, (current) => current);
    });

    // A page that opens now, with this one gone, has only what was saved.
    const b = await otherTab();
    expect(await b.box(chat)).not.toEqual(doc("the edit"));
    expect(await b.drafts.readChatDraft(USER, draft.id)).toMatchObject({
      content: doc("the edit"),
      issue: { code: "unsent" },
    });

    act(() => {
      saves.release();
    });
    await draftRemoved(draft.id);
    expect(await b.box(chat)).toEqual(doc("the edit"));
  });

  /** On the website, a box holding "review only" that another tab shows too. */
  async function sharedBox() {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    const creates = heldCreates();
    const rig = await mountDraftTile(
      (created) => editChatDraft(created, { content: doc("review only") }),
      [],
      {
        ...creates.handlers,
        ...claudeCatalog(["claude-sonnet"], []),
        "drafts.findFiles": () => ({ missing: [], unread: [] }),
      },
    );
    act(() => {
      bodySeam.latestProps?.onEditorReady?.();
    });
    return { ...rig, creates };
  }

  it("keeps the edit visible when another tab sends just before the box saves", async () => {
    const { draft, tabId } = await sharedBox();
    const sender = await otherTab();
    chatArrives(draft.chatId);
    type(doc("review only after approval"));
    await act(async () => {
      await sender.drafts.changeChatDraft(draft, (current) => ({
        ...current,
        destination: current.chatId,
      }));
      await untilClockless(
        () =>
          useChatDrafts.getState().get(draft.id)?.destination === draft.chatId,
      );
    });
    await act(async () => {
      await changeChatDraft(draft, (current) => current);
    });
    expect(tilesOf(tabId)).toEqual([
      expect.objectContaining({ type: "chat-draft", id: draft.id }),
    ]);
    expect(screen.getByText("Retry moving edit")).toBeDefined();
    expect(
      (await sender.drafts.readChatDraft(USER, draft.id))?.content,
    ).toEqual(doc("review only after approval"));
  });

  /** Types a letter every 30 ms, and answers each text there was. */
  async function typeWithoutPause(letters: number): Promise<readonly string[]> {
    const texts: string[] = [];
    for (let length = 1; length <= letters; length += 1) {
      texts.push(JSON.stringify(doc("a".repeat(length))));
      type(doc("a".repeat(length)));
      await act(() => vi.advanceTimersByTimeAsync(30));
    }
    return texts;
  }

  it.each([
    { web: true, saves: true },
    { web: false, saves: false },
  ])(
    "saves while the person types without a pause (website: $web)",
    async ({ web, saves }) => {
      setWebApp(web);
      onTestFinished(() => setWebApp(false));
      const { draft } = await mountDraftTile(() => Promise.resolve(), [], {});
      const before = await readChatDraft(USER, draft.id);

      const texts = await typeWithoutPause(12);
      await act(() => vi.advanceTimersByTimeAsync(0));
      const saved = await readChatDraft(USER, draft.id);

      // 360 ms of typing: all but the last 150 ms and one save.
      if (saves)
        expect(texts.indexOf(JSON.stringify(saved?.content))).toBeGreaterThan(
          3,
        );
      else expect(saved).toEqual(before);
    },
  );

  it.each([{ sent: false }, { sent: true }])(
    "saves what was typed last when the page is asked to leave (sent before: $sent)",
    async ({ sent }) => {
      setWebApp(true);
      onTestFinished(() => setWebApp(false));
      const { draft } = sent
        ? await sendWords()
        : await mountDraftTile(() => Promise.resolve(), [], {});
      const listening = vi.spyOn(window, "removeEventListener");
      type(doc("typed last"));

      act(() => {
        window.dispatchEvent(new Event("beforeunload"));
      });
      const text = () => {
        const saved = useChatDrafts.getState().get(draft.id);
        return JSON.stringify(sent ? saved?.later : saved?.content);
      };
      await act(() =>
        untilClockless(() => text() === JSON.stringify(doc("typed last"))),
      );

      // Nothing waits any more, so the page can be kept for Back.
      expect(listening.mock.calls.map(([name]) => name)).toContain(
        "beforeunload",
      );
    },
  );

  it("shows what another browser tab saved in the same box, and types on top of it", async () => {
    const { draft } = await sharedBox();

    await act(async () => {
      await editChatDraft(draft, { content: doc("publish") });
    });
    expect(boxes()).toEqual([JSON.stringify(doc("publish"))]);

    type(doc("publish now"));
    await saveDebounce();
    await untilClockless(
      () => useChatDrafts.getState().get(draft.id)?.revision === 3,
    );
    expect(await draftStore.readReleasedChatDrafts(USER, EPIC)).toEqual([]);
  });

  /** The task's saved unsent drafts, by id. */
  async function savedTexts(ids: ReadonlyArray<string>) {
    const texts = new Map<string, JsonContent>();
    for (const id of ids) {
      const saved = await readChatDraft(USER, id);
      if (saved !== undefined) texts.set(id, saved.content);
    }
    return texts;
  }

  it("goes on in one draft of its own when another browser tab types in the same box in turn", async () => {
    const { draft, tabId, mountCopy } = await sharedBox();
    const b = await otherTab();
    const ids = new Set([draft.id]);
    onTestFinished(
      useChatDrafts.subscribe((drafts) => {
        for (const id of drafts.keys()) ids.add(id);
      }),
    );

    let last = { mine: "review only", theirs: "review only" };
    for (const step of ["1", "2", "3"]) {
      const next = { mine: `${last.mine} a${step}`, theirs: `other b${step}` };
      type(doc(next.mine));
      await act(async () => {
        await b.drafts.editChatDraft(draft, {
          content: doc(next.theirs),
          seen: doc(last.theirs),
        });
      });
      await saveDebounce();
      const isMine = (row: { readonly content: JsonContent }) =>
        JSON.stringify(row.content) === JSON.stringify(doc(next.mine));
      await untilClockless(() =>
        [...useChatDrafts.getState().values()].some(isMine),
      );
      if (step === "1") {
        await untilClockless(() => tilesOf(tabId)[0]?.id !== draft.id);
        mountCopy();
      }
      last = next;
    }

    const texts = await savedTexts([...ids]);
    expect(texts.size).toBe(2);
    expect(texts.get(draft.id)).toEqual(doc(last.theirs));
    const [shown] = tilesOf(tabId);
    expect(shown?.id).not.toBe(draft.id);
    expect(texts.get(shown?.id ?? "")).toEqual(doc(last.mine));
    expect(boxes()).toEqual([JSON.stringify(doc(last.mine))]);
  });

  it("leaves alone what another browser tab saves while a refused send ends", async () => {
    const { draft, creates } = await sharedBox();
    const b = await otherTab();
    // Its database is open, so its save waits only for this tab's read.
    await b.drafts.readChatDraft(USER, draft.id);
    await editInAnotherWindow(draft.id, doc("publish"));
    // It is saved right behind this tab's read, and before its box comes back.
    atNextRequest("get", () => {
      void b.drafts.editChatDraft(draft, {
        content: doc("publish after approval"),
      });
    });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () =>
        boxes()[0] === JSON.stringify(doc("publish after approval")) &&
        sendLocksFree(),
    );

    expect(creates.requests).toHaveLength(0);
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(
      doc("publish after approval"),
    );
  });

  /** {@link sharedBox} drawn with the message box's own editor. */
  async function sharedEditor() {
    bodySeam.realEditor = true;
    onTestFinished(() => {
      bodySeam.realEditor = false;
    });
    const rig = await sharedBox();
    const editor = screen.getByRole("textbox");
    expect(editor.textContent).toBe("review only");
    return { ...rig, editor, b: await otherTab() };
  }

  it("shows another browser tab's text in the editor", async () => {
    const { draft, editor, b } = await sharedEditor();

    await b.drafts.editChatDraft(draft, { content: doc("publish") });
    await untilClockless(() => editor.textContent === "publish");

    expect(editor.isConnected).toBe(true);
  });

  it("keeps a file that is still being read when another browser tab saves the box", async () => {
    const { draft, tabId, mountCopy, creates, b } = await sharedEditor();
    const reading = Promise.withResolvers<ArrayBuffer>();
    const file = new File(["plan"], "plan.txt", { type: "text/plain" });
    vi.spyOn(file, "arrayBuffer").mockReturnValue(reading.promise);

    act(() => bodySeam.latestProps?.paste.attachFiles([file]));
    await act(async () => {
      await b.drafts.editChatDraft(draft, { content: doc("publish") });
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id)?.revision === 2,
      );
    });
    expect(screen.getByRole("textbox").textContent).toBe("review only");

    reading.resolve(new TextEncoder().encode("plan").buffer);
    await untilClockless(() =>
      boxes().some((box) => box?.includes("plan.txt") === true),
    );
    await saveDebounce();
    await untilClockless(() => tilesOf(tabId)[0]?.id !== draft.id);
    mountCopy();

    const mine = await readChatDraft(USER, tilesOf(tabId)[0]?.id ?? "");
    expect(JSON.stringify(mine?.content)).toContain("plan.txt");
    expect(mine?.files.map(({ fileName }) => fileName)).toEqual(["plan.txt"]);
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(
      doc("publish"),
    );

    await untilClockless(() => bodySeam.latestProps?.canSubmit === true);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(() => creates.requests.length === 1);
    expect(JSON.stringify(creates.requests[0].initialMessage)).toContain(
      "plan.txt",
    );
  });

  it("keeps typed text unsaved when the browser takes back the save of its own draft, and saves it on Try again", async () => {
    const { draft, tabId } = await sharedBox();
    await editInAnotherWindow(draft.id, doc("publish"));
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementationOnce(function (this: IDBObjectStore, value, key) {
        put.mockRestore();
        const request = this.put(value, key);
        request.addEventListener("success", () => this.transaction.abort());
        return request;
      });
    type(doc("review only, and"));
    await saveDebounce();
    await untilClockless(
      () => screen.queryByRole("button", { name: "Try again" }) !== null,
    );
    expect(tilesOf(tabId)[0]?.id).toBe(draft.id);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await untilClockless(() => tilesOf(tabId)[0]?.id !== draft.id);

    const mine = await readChatDraft(USER, tilesOf(tabId)[0]?.id ?? "");
    expect(mine?.content).toEqual(doc("review only, and"));
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(
      doc("publish"),
    );
  });

  /** What the folder picker under the box does with a change in it. */
  function editFolders(workspace: LandingDraftWorkspaceSnapshot): void {
    const row = bodySeam.latestProps?.workspaceControls;
    const controls = isValidElement<{ readonly children: ReactNode }>(row)
      ? Children.toArray(row.props.children)[0]
      : null;
    if (
      !isValidElement<{
        readonly onSeededWorkspaceEdit: (
          next: LandingDraftWorkspaceSnapshot,
        ) => void;
      }>(controls)
    )
      throw new Error("the box has no folder picker");
    controls.props.onSeededWorkspaceEdit(workspace);
  }

  it("puts a removed capture, a pick and folders in the draft it goes on in while a file is still read", async () => {
    const { draft, tabId, b } = await sharedEditor();
    const capture = makeAnnotation("capture-1", "look here");
    await act(async () => {
      await changeChatDraft(draft, (current) => ({
        ...current,
        browserAnnotations: [capture],
      }));
    });
    const workspace: LandingDraftWorkspaceSnapshot = {
      folders: ["/repo/added"],
      folderInfoByPath: {
        "/repo/added": {
          hostId: HOST,
          path: "/repo/added",
          name: "added",
          repoIdentifier: null,
        },
      },
      primaryPath: "/repo/added",
    };
    const reading = Promise.withResolvers<ArrayBuffer>();
    const file = new File(["plan"], "plan.txt", { type: "text/plain" });
    vi.spyOn(file, "arrayBuffer").mockReturnValue(reading.promise);
    act(() => bodySeam.latestProps?.paste.attachFiles([file]));
    type(doc("review only, and"));
    await b.drafts.editChatDraft(draft, { content: doc("publish") });

    // The save of the text is under way as the rest is changed.
    act(() => {
      vi.advanceTimersByTime(150);
      bodySeam.latestProps?.toolbarStore
        .getState()
        .onExplicitPick?.({ permissionMode: "full_access" });
      editFolders(workspace);
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove annotation" }));
    await untilClockless(
      () =>
        screen.queryByRole("button", { name: "Remove annotation" }) === null,
    );
    expect(tilesOf(tabId)[0]?.id).toBe(draft.id);

    reading.resolve(new TextEncoder().encode("plan").buffer);
    await untilClockless(() => boxes()[0]?.includes("plan.txt") === true);
    await saveDebounce();
    await untilClockless(() => tilesOf(tabId)[0]?.id !== draft.id);

    const mine = await readChatDraft(USER, tilesOf(tabId)[0]?.id ?? "");
    expect(JSON.stringify(mine?.content)).toContain("plan.txt");
    expect(mine).toMatchObject({
      browserAnnotations: [],
      workspace,
      overrides: { permissionMode: "full_access" },
    });
    expect(await readChatDraft(USER, draft.id)).toMatchObject({
      content: doc("publish"),
      browserAnnotations: [capture],
      workspace: null,
      overrides: {},
    });
  });

  it("puts nothing back over another browser tab's text when its own read of the draft failed", async () => {
    const { draft, creates } = await sharedBox();
    const b = await otherTab();
    await b.drafts.readChatDraft(USER, draft.id);
    const read = vi
      .spyOn(IDBObjectStore.prototype, "get")
      .mockImplementationOnce(() => {
        read.mockRestore();
        void b.drafts.editChatDraft(draft, { content: doc("publish") });
        throw new DOMException("gone", "UnknownError");
      });

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(
      () => boxes()[0] === JSON.stringify(doc("publish")) && sendLocksFree(),
    );

    expect(creates.requests).toHaveLength(0);
    expect((await readChatDraft(USER, draft.id))?.content).toEqual(
      doc("publish"),
    );
  });

  it("says a box is gone once another browser tab clears the saved drafts", async () => {
    await sharedBox();
    const b = await otherTab();

    await b.drafts.clearChatDrafts();

    await untilClockless(
      () => screen.queryByText(/no longer saved on this device/) !== null,
    );
    expect(screen.queryByText("Opening draft…")).toBeNull();
  });

  it("waits with another browser tab's text until a word being composed is written", async () => {
    const { draft, editor, b } = await sharedEditor();
    fireEvent.compositionStart(editor);

    await act(async () => {
      await b.drafts.editChatDraft(draft, { content: doc("publish") });
      await untilClockless(
        () => useChatDrafts.getState().get(draft.id)?.revision === 2,
      );
    });
    expect(editor.textContent).toBe("review only");

    fireEvent.compositionEnd(editor);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(editor.textContent).toBe("publish");
  });

  it("sends no text another browser tab saved that the box did not show at the press", async () => {
    const { draft, creates } = await sharedBox();
    await editInAnotherWindow(draft.id, doc("publish"));
    expect(boxes()).toEqual([JSON.stringify(doc("review only"))]);

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await act(async () => {
      await untilClockless(
        () => sendLocksFree() || creates.requests.length > 0,
      );
    });

    expect(creates.requests).toHaveLength(0);
    expect(boxes()).toEqual([JSON.stringify(doc("publish"))]);
    expect(screen.getByRole("alert").textContent).toContain(
      "This draft changed. Check it, then send.",
    );

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await untilClockless(() => creates.requests.length === 1);
    expect(creates.requests[0].initialMessage?.content).toEqual(doc("publish"));
  });

  it("ends its turn on a refused send, and keeps it while a closed tab's send is away", async () => {
    setWebApp(true);
    onTestFinished(() => setWebApp(false));
    const { draft, tabId, creates } = await sendWords();
    const turn = `traycer-chat-draft-hand-over:${draft.id}`;
    expect(locks?.heldNames()).toContain(turn);
    await answerRefused(creates.answers[0], draft.chatId);
    await untilClockless(() => !(locks?.heldNames() ?? []).includes(turn));

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 2);
    closeTab(tabId);

    expect(locks?.heldNames()).toContain(turn);
  });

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
      await untilClockless(() => sendLocksFree());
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
      await untilClockless(() => sendLocksFree());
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

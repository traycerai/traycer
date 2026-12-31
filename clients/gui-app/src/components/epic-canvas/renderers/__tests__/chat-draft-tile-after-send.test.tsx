import { typeInto } from "@/components/chat/composer/__tests__/composer-editor-dom-support";
import { useFollowedChatSessionHandle } from "@/lib/registries/chat-session-registry";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  heldCreates,
  answerRefused,
  sendWords,
  type,
  blocks,
  boxes,
  chatArrives,
  tilesOf,
  composerContent,
  answerCreated,
  draftRemoved,
  saveDebounce,
  reloadPage,
  inAnotherWindow,
  editInAnotherWindow,
} from "./chat-draft-tile-after-send-support";
import {
  bodySeam,
  locks,
  claudeCatalog,
  CLAUDE_SETTINGS,
  mountDraftTileRig,
  BOT,
  doc,
  EPIC,
  HOST,
  mountDraftTile,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen, within } from "@testing-library/react";
import { afterEach, onTestFinished, describe, expect, it, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { untilClockless } from "@/__tests__/until-clockless";
import { __setHostAgentActivityHealthForTests } from "@/stores/agent-activity-store";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  retainUnsentOpening,
  useComposerDraftStore,
} from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { useInitialChatHandoffStore } from "@/stores/epics/initial-chat-handoff-store";
import {
  changeChatDraft,
  editChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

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

const phone = vi.hoisted(() => ({ active: false }));
vi.mock("@/hooks/ui/use-mobile-viewport", async (original) => ({
  ...(await original<typeof import("@/hooks/ui/use-mobile-viewport")>()),
  useIsMobileViewport: () => phone.active,
}));

afterEach(() => {
  phone.active = false;
});

function FollowRetry({ chatId }: { readonly chatId: string }) {
  useFollowedChatSessionHandle(EPIC, chatId, HOST);
  return null;
}

function RetryDestination() {
  const destination = useChatDrafts(
    (rows) =>
      Array.from(rows.values()).find((draft) => draft.destination)?.destination,
  );
  return destination ? <FollowRetry chatId={destination} /> : null;
}

describe("ChatDraftTile after Send", () => {
  async function pressSend(
    answer: "retry" | "bot" | "thread" | "refused" | "appended",
  ) {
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
    const { draft, tabId } = await mountDraftTileRig({
      windowServices: (
        <>
          <OpeningIntentStreams navigate={vi.fn()} />
          {answer === "retry" && <RetryDestination />}
        </>
      ),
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
    async function startRetryTurn() {
      const { emitLegacySnapshot, emitOpeningTurn } =
        await import("@/stores/chats/__tests__/chat-session-test-support");
      const address = {
        userId: USER,
        epicId: EPIC,
        chatId: draft.chatId,
        hostId: HOST,
        snapshotHostId: HOST,
      };
      act(() => {
        const callbacks = chat.callbacks();
        emitLegacySnapshot(callbacks, address, {
          pendingFallback: undefined,
          pendingReturn: undefined,
        });
        emitOpeningTurn(callbacks, address, draft.messageId, "retry-turn");
      });
    }

    return { draft, creates, chat, tabId, startRetryTurn };
  }

  it("drops Stop when binding the draft queue failed before the first RPC", async () => {
    const { draft, creates, chat, startRetryTurn } = await pressSend("retry");
    const read = localStorage.getItem.bind(localStorage);
    let blocked = false;
    const unavailable = vi
      .spyOn(Storage.prototype, "getItem")
      .mockImplementation(function (key) {
        if (
          key.includes(":records:") &&
          key.endsWith(encodeURIComponent(draft.id))
        ) {
          blocked = true;
          throw new Error("Unable to read draft queue");
        }
        return read(key);
      });
    try {
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      await untilClockless(() => blocked || creates.requests.length > 0);
      expect(blocked).toBe(true);
      await act(async () => {
        await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
      });
    } finally {
      unavailable.mockRestore();
    }
    expect(creates.requests).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await untilClockless(() => creates.requests.length === 1);
    await answerCreated(creates.answers[0], draft.chatId);
    await startRetryTurn();
    expect(chat.sent).toEqual([]);
  });

  it.each([
    { press: "first", lost: false, twice: false },
    { press: "first", lost: true, twice: false },
    { press: "during save", lost: false, twice: false },
    { press: "second", lost: false, twice: true },
    { press: "first", lost: true, twice: true },
  ] as const)(
    "keeps only a possibly issued Stop through repeated folder refusals (%s)",
    async ({ press, lost, twice }) => {
      const { HostRpcError } =
        await import("@traycer-clients/shared/host-transport/host-messenger");
      const { draft, creates, chat, startRetryTurn } = await pressSend("retry");
      const stop = () =>
        fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      const reject = async (index: number, unanswered: boolean) => {
        await act(async () => {
          creates.answers[index].reject(
            unanswered
              ? new Error("Reply lost")
              : new HostRpcError({
                  code: "THREAD_WORKSPACE_PENDING",
                  message: "Folders pending",
                  requestId: "wait-for-workspace",
                  method: "epic.createChat",
                  fatalDetails: null,
                }),
          );
          await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
        });
      };
      const retry = async (count: number) => {
        fireEvent.click(screen.getByRole("button", { name: "Retry" }));
        await untilClockless(() => creates.requests.length === count);
      };
      await untilClockless(() => creates.requests.length === 1);
      let pressed = false;
      const save =
        press === "during save"
          ? atNextRequest("get", () => {
              pressed = stop();
            })
          : null;
      if (press === "first") stop();
      try {
        await reject(0, lost);
        if (save) expect(pressed).toBe(true);
      } finally {
        save?.mockRestore();
      }
      if (twice) {
        await retry(2);
        if (press === "second") stop();
        await reject(1, false);
      }
      const attempt = creates.requests.length;
      await retry(attempt + 1);
      expect(creates.requests[attempt].initialMessage).toEqual(
        creates.requests[0].initialMessage,
      );
      await answerCreated(creates.answers[attempt], draft.chatId);
      expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(
        lost ? 1 : 0,
      );
      await startRetryTurn();
      expect(chat.sent).toMatchObject(
        lost ? [{ kind: "stop", turnId: "retry-turn" }] : [],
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

  it.each(["bot", "thread"] as const)(
    "queues Enter after Stop behind the first %s turn",
    async (kind) => {
      const { draft, creates, chat, startRetryTurn } = await pressSend(kind);
      await untilClockless(() => creates.requests.length === 1);
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      const editor = screen.getByRole("textbox");
      typeInto(editor, "next words{Enter}");
      await untilClockless(() => editor.textContent === "");
      const queued = screen.getByTestId("chat-dock-chip-queue");
      expect(queued.getAttribute("aria-label")).toBe(
        "Message queue. 1 message.",
      );
      expect(chat.sent).toEqual([]);
      await answerCreated(creates.answers[0], draft.chatId);
      await startRetryTurn();
      expect(chat.sent).toMatchObject([{ kind: "stop", turnId: "retry-turn" }]);
    },
  );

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

  it.each(["before", "after"] as const)(
    "gives the chat the whole text once when its row arrives %s the mismatch refusal",
    async (arrival) => {
      const { draft, tabId, creates } = await pressSend("thread");
      fireEvent.click(screen.getByRole("button", { name: "Stop" }));
      await untilClockless(() => creates.requests.length === 1);
      type(doc("typed after"));
      if (arrival === "before") chatArrives(draft.chatId);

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
      if (arrival === "after") {
        const editor = screen.getByRole("textbox");
        expect(editor.textContent).toContain("sent words");
        expect(editor.textContent).toContain("typed after");
        expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(
          0,
        );
        chatArrives(draft.chatId);
      }
      await draftRemoved(draft.id);
      await untilClockless(() => tilesOf(tabId)[0]?.type === "chat");

      expect(useInitialChatHandoffStore.getState().openingStops).toHaveLength(
        0,
      );
      expect(composerContent(draft.chatId)).toEqual(
        blocks("sent words", "typed after"),
      );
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

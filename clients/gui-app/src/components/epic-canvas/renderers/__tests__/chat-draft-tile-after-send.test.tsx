import {
  bodySeam,
  BOT,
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
import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
import { readComposerDraftSnapshot } from "@/stores/composer/composer-draft-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { collectPanes } from "@/stores/epics/canvas/tile-tree";
import { closeSentDraft } from "@/stores/epics/initial-chat-handoff-store";
import {
  editChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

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

/** A page reload forgets the send this window had under way. */
function reloadPage(rig: MountedTileRig): void {
  forgetSentText(rig.draft.id);
  act(() => {
    closeSentDraft(rig.draft.id);
  });
  rig.reload();
}

beforeEach(() => {
  startDraftTileCase();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(endDraftTileCase);

describe("ChatDraftTile after Send", () => {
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

  it("carries text typed while the draft's removal is being saved into the new chat's box", async () => {
    const { draft, creates } = await sendWords();
    type(doc("first later text"));

    let typedDuringRemoval = false;
    const unsubscribe = useChatDrafts.subscribe((state) => {
      if (typedDuringRemoval || state.get(draft.id) !== undefined) return;
      typedDuringRemoval = true;
      expect(composerContent(draft.chatId)).toEqual(doc("first later text"));
      bodySeam.latestProps?.onDocumentChange(doc("final later text"), {
        from: 1,
        to: 1,
      });
    });
    try {
      chatArrives(draft.chatId);
      await answerCreated(creates.answers[0], draft.chatId);
      await draftRemoved(draft.id);
    } finally {
      unsubscribe();
    }

    expect(typedDuringRemoval).toBe(true);
    await untilClockless(
      () =>
        JSON.stringify(composerContent(draft.chatId)) ===
        JSON.stringify(doc("final later text")),
    );
  });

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
      await untilClockless(() => (locks?.heldNames().length ?? 0) === 0);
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

  it("finishes a draft whose tab was closed before the create was answered", async () => {
    const { draft, tabId, creates } = await sendWords();
    type(doc("typed after"));

    const canvas = useEpicCanvasStore.getState().canvasByTabId[tabId];
    const pane = collectPanes(canvas?.root ?? null)[0];
    act(() => {
      useEpicCanvasStore
        .getState()
        .closeCanvasTab(tabId, pane.id, pane.tabInstanceIds[0]);
    });
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();

    await answerCreated(creates.answers[0], draft.chatId);
    await draftRemoved(draft.id);

    expect(composerContent(draft.chatId)).toEqual(doc("typed after"));
    expect(await readChatDraft(USER, draft.id)).toBeUndefined();
    expect(tilesOf(tabId)).toEqual([]);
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
});

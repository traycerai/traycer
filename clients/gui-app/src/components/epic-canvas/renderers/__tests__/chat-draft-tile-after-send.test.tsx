import { setWebApp } from "@/lib/mobile-app";
import * as canvasStorage from "@/stores/epics/canvas/canvas-browser-storage";
import { endHandOverTurn } from "@/lib/bots-in-tasks/hand-over-turn";
import { finishClosedDraft } from "@/lib/bots-in-tasks/finish-closed-draft";
import { forgetSentText } from "@/lib/bots-in-tasks/sent-draft-box";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  heldCreates,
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
  atNextRequest,
  sendLocksFree,
  answerRefused,
} from "./chat-draft-tile-after-send-support";
import {
  bodySeam,
  locks,
  BOT,
  doc,
  EPIC,
  HOST,
  mountDraftTile,
  USER,
  type MountedTileRig,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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
  clearChatDrafts,
  editChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

beforeEach(async () => {
  await clearChatDrafts();
});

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

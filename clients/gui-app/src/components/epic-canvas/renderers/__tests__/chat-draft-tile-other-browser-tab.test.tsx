import { Children, isValidElement, type ReactNode } from "react";
import { setWebApp } from "@/lib/mobile-app";
import * as canvasStorage from "@/stores/epics/canvas/canvas-browser-storage";
import * as draftStore from "@/stores/task-bots/chat-draft-store";
import { nextFakeWebLocksClient } from "@/lib/persist/test-support/fake-web-locks";
import { makeAnnotation } from "@/lib/persist/__tests__/per-account-task-drafts-phone.fixture";
import type { LandingDraftWorkspaceSnapshot } from "@/stores/home/landing-draft-store";
import { chatProjection } from "@/components/layout/tabs/side-strip/__tests__/warm-epic-fixture";
import {
  heldCreates,
  sendWords,
  type,
  boxes,
  chatArrives,
  tilesOf,
  composerContent,
  answerCreated,
  draftRemoved,
  saveDebounce,
  editInAnotherWindow,
  atNextRequest,
  sendLocksFree,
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
  claudeCatalog,
} from "@/components/epic-canvas/renderers/__tests__/chat-draft-tile-test-support";
import { act, fireEvent, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { untilClockless } from "@/__tests__/until-clockless";
import { useAuthStore } from "@/stores/auth/auth-store";
import {
  changeChatDraft,
  editChatDraft,
  readChatDraft,
  useChatDrafts,
} from "@/stores/task-bots/chat-draft-store";

/** The draft store opens its database once a file, from the first case's factory. */
let draftsDatabase: IDBFactory | null = null;

beforeEach(async () => {
  draftsDatabase ??= globalThis.indexedDB;
  await draftStore.clearChatDrafts();
});

describe("ChatDraftTile after Send", () => {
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
      await draftStore.releaseChatDrafts(USER);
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
    await draftStore.releaseChatDrafts(USER);

    await act(async () => {
      await b.start.reopenReleasedDrafts(USER, EPIC);
      await b.start.reopenReleasedDrafts(USER, EPIC);
    });

    expect(await b.box(draft.chatId)).toEqual(doc("Secon"));
    expect(await readChatDraft(USER, draft.id)).toBeUndefined();
  });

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
});

// Comments on elements whose file cannot take or never got an id, and comments
// beside element edits, on the same live boards as `element-id-comments`.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { CreateCommentThreadResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { onScreen } from "@/components/sandbox/__tests__/served-page-test-support";
import {
  answerSaved,
  EPIC_ID,
  lostAnswer,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { queryClient } from "@/lib/query-client";
import {
  composerEditorAt,
  createDeferred,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { SELECT_AGAIN } from "@/lib/comments/pending-comment-text";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "../canvas-selection-store";
import {
  BOARD,
  BOARD_HTML,
  openLiveBoards,
  openTwoSurfaces,
  sha256,
  type LiveBoards,
  commentAndSave,
  elementAnchor,
  framesOf,
  holdAnswers,
  installLiveCommentHooks,
  pinNames,
  sentId,
} from "./live-board-test-support";
import { titleOf } from "./live-board-title";

// Sending a box to a chat needs the app's host runtime, and is not saving it.
vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));
vi.mock("@/lib/links/open-link", () => ({ useOpenLink: () => vi.fn() }));
vi.mock("@/lib/sandbox/artifact-serving", async (importOriginal) => {
  const { spiedArtifactServing } =
    await import("@/components/sandbox/__tests__/served-page-test-support");
  return spiedArtifactServing(await importOriginal());
});

let session: CommentSession;
installLiveCommentHooks((opened) => {
  session = opened;
});

interface Deferred<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

const MISNESTED = "<p><b><b><b><b>one</p>two";

describe("an element whose file cannot take an id", () => {
  it("shows the computer's reason in the box when the text is there at the press", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: MISNESTED });

    await boards.press(BOARD, 1, "Needs attention");

    await boards.until(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "The computer refused: unsafe-context.",
      ),
    );
    expect(screen.getByRole("dialog").textContent).toContain("Needs attention");
    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
    expect(session.sends).toHaveLength(0);
  });

  it.each([
    { refusal: "unsafe-context", html: MISNESTED, index: 1 },
    {
      refusal: "already-has-tid, its script having taken the id off the page",
      html: '<main><p data-tid="own">One</p><p>Two</p></main>',
      index: 0,
    },
  ])(
    "fails without asking for a new pick when the text arrives after the box closed: $refusal",
    async ({ html, index }) => {
      const boards = await openLiveBoards(session, { [BOARD]: html });
      boards.page(BOARD).elements[index].tid = null;
      const read = createDeferred<void>();
      boards.files.beforeRead = () => read.promise;
      await boards.comment(BOARD, index, "Needs attention");

      read.resolve();
      await boards.until(() =>
        expect(pinNames()).toEqual([
          "Open comment 1. The comment could not be saved. Try again.",
        ]),
      );
      expect(boards.page(BOARD).elements[index].tid).toBeNull();
      expect(session.sends).toHaveLength(0);

      fireEvent.click(screen.getByRole("button", { name: "Edit" }));
      await boards.until(() =>
        expect(screen.getByRole("dialog")).toBeDefined(),
      );
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.elementLost,
      ).toBeUndefined();
    },
  );
});

describe("an id the file never got", () => {
  const offsetOfTwo = (text: string): number => text.indexOf("<p>Two");

  /**
   * A comment on the second element sent with Comments off, as its own toolbar
   * does: the element stays picked.
   */
  async function commentOnPickedSecond(
    boards: LiveBoards,
    text: string,
  ): Promise<void> {
    boards.pointAt(BOARD, 1);
    await boards.until(() => expect(screen.getByRole("dialog")).toBeDefined());
    boards.setCanvasView({
      play: false,
      playedBoard: null,
      commenting: false,
      order: [BOARD],
      drawn: { pages: [""], boards: [BOARD] },
      notePages: new Map(),
      placedBoards: new Map(),
    });
    typeIntoEditor(composerEditorAt(0), text);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Comment/,
      }),
    );
    await boards.until(() =>
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID],
      ).toBeUndefined(),
    );
  }

  /** The selection as it is while the page has the comment's id. */
  function stampedSelection(): CanvasSelection {
    const { selection } = useCanvasSelectionStore.getState();
    if (selection?.element.tid === null || selection === null)
      throw new Error("the selection has no id");
    return selection;
  }

  const tidsOnPage = (boards: LiveBoards) =>
    boards.page(BOARD).elements.map(({ tid }) => tid);

  /** `text` is the file the edit is made on. */
  async function expectEditByPosition(
    boards: LiveBoards,
    text: string,
    edited: Promise<unknown>,
  ): Promise<void> {
    await boards.until(() => expect(session.edits).toHaveLength(1));
    expect(session.edits[0]).toMatchObject({
      locator: {
        kind: "position",
        startTagOffset: offsetOfTwo(text),
        tagName: "p",
      },
      fallbackTid: null,
      servedSha256: sha256(text),
    });
    await edited;
  }

  const editOf = (boards: LiveBoards, selection: CanvasSelection) =>
    boards.edit(selection, { kind: "insert-tid-only" });

  it.each(["after", "before"] as const)(
    "is not used by an edit made %s the failed read",
    async (when) => {
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      const read = createDeferred<void>();
      boards.files.beforeRead = () => read.promise;
      await commentOnPickedSecond(boards, "Needs attention");
      const stamped = stampedSelection();
      const waiting = when === "before" ? editOf(boards, stamped) : null;
      await boards.settle();
      expect(session.edits).toEqual([]);

      read.reject(new Error("offline"));
      await boards.until(() =>
        expect(pinNames()).toEqual([
          "Open comment 1. The page could not be read. Try again.",
        ]),
      );
      if (when === "after") {
        expect(tidsOnPage(boards)).toEqual([null, null]);
        expect(
          useCanvasSelectionStore.getState().selection?.element.tid,
        ).toBeNull();
        // A pick the page answered before it lost the id can arrive now.
        useCanvasSelectionStore.getState().select(stamped);
      }

      await expectEditByPosition(
        boards,
        BOARD_HTML,
        waiting ?? editOf(boards, stamped),
      );
    },
  );

  it("is written by a comment whose box was open when the first one failed", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const read = createDeferred<void>();
    boards.files.beforeRead = () => read.promise;
    const draft = () => useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
    await boards.comment(BOARD, 1, "first words");
    boards.pointAt(BOARD, 1);
    await boards.until(() => expect(draft()).toBeDefined());

    boards.files.beforeRead = () => Promise.resolve();
    read.reject(new Error("offline"));
    await boards.until(() =>
      expect(boards.page(BOARD).elements[1].tid).toBeNull(),
    );
    typeIntoEditor(composerEditorAt(0), "second words");
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Comment/,
      }),
    );
    await boards.until(() => expect(session.sends).toHaveLength(1));

    const anchor = elementAnchor(session.sends[0]);
    expect(anchor.insert).toBeDefined();
    expect(boards.files.text(BOARD)).toBe(
      `<main><p>One</p><p data-tid="${anchor.elementId}">Two</p></main>`,
    );
  });

  it.each(["Discard", "Edit"])(
    "is taken back by %s on a comment queued behind another",
    async (button) => {
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      const { held } = holdAnswers(session, boards);
      await boards.comment(BOARD, 0, "first words");
      await commentOnPickedSecond(boards, "second words");
      const stamped = stampedSelection();
      // Still saving after 30 s, and never sent: it can be edited.
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      const card = () => screen.getAllByRole("article")[1];
      await boards.until(() =>
        expect(
          within(card()).getByRole("button", { name: button }),
        ).toBeDefined(),
      );

      fireEvent.click(within(card()).getByRole("button", { name: button }));

      await boards.settle();
      expect(tidsOnPage(boards)[1]).toBeNull();
      expect(
        useCanvasSelectionStore.getState().selection?.element.tid,
      ).toBeNull();
      held[0]();
      await boards.settle();
      expect(session.sends).toHaveLength(1);
      const afterFirst = boards.files.text(BOARD);
      await expectEditByPosition(boards, afterFirst, editOf(boards, stamped));
    },
  );
});

describe("a comment on an element whose id was just adopted", () => {
  it("is one card and one pin before its answer, after it, and once listed", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const { held } = holdAnswers(session, boards);
    const count = () =>
      `${document.querySelectorAll('[data-slot="comment-thread-card"]').length} card, ${pinNames().length} pin`;
    await boards.comment(BOARD, 1, "Needs attention");
    await boards.until(() => expect(count()).toBe("1 card, 1 pin"));
    const pending = usePendingCommentStore.getState().byEpicId[EPIC_ID];
    const [{ thread }] = Object.values(pending ?? {});
    const shown: string[] = [];
    const observer = new MutationObserver(() => shown.push(count()));
    observer.observe(document.body, { childList: true, subtree: true });
    onTestFinished(() => observer.disconnect());

    /** Time passes with the page answering, as a measurement expects. */
    const pass = async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 100) {
        await act(() => vi.advanceTimersByTimeAsync(100));
        await boards.settle();
      }
    };

    await boards.until(() => expect(held).toHaveLength(1));
    held[0]();
    await pass(500);
    session.list = () => ({ threads: [thread] });
    await pass(10_500);

    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
    expect(new Set([...shown, count()])).toEqual(new Set(["1 card, 1 pin"]));
  });
});

describe("two tiles of one canvas", () => {
  it("saves a comment from the tile whose page is behind the file", async () => {
    const [first, second] = await openTwoSurfaces(session, {
      [BOARD]: BOARD_HTML,
    });
    await first.comment(BOARD, 0, "first words");
    await first.until(() => expect(session.sends).toHaveLength(1));
    await first.settle();
    const between = first.files.text(BOARD);

    await second.comment(BOARD, 1, "second words");
    await second.until(() => expect(session.sends).toHaveLength(2));
    await second.settle();

    const [one, two] = session.sends.map(elementAnchor);
    expect(two.insert).toMatchObject({
      servedSha256: sha256(between),
      startTagOffset: between.indexOf("<p>Two"),
    });
    expect(second.files.text(BOARD)).toBe(
      `<main><p data-tid="${one.elementId}">One</p><p data-tid="${two.elementId}">Two</p></main>`,
    );
  });
});

describe("a press that waits on an element edit", () => {
  const changedByEdit = "<main><p>One</p><p>Edited</p></main>";

  /** Sends an edit the computer answers when told, then presses Comment. */
  async function pressDuringEdit() {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const answer = createDeferred<EpicEditArtboardResponse>();
    session.editAnswer = () => answer.promise;
    const edited = boards
      .edit(boards.selectionOf(BOARD, 0), { kind: "insert-tid-only" })
      .catch(() => null);
    await boards.until(() => expect(session.edits).toHaveLength(1));
    await boards.press(BOARD, 1, "Needs attention");
    const draft = () => useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
    expect(draft()?.submitting).toBe(true);
    return { boards, answer, edited, draft };
  }

  it.each([
    {
      how: "accepted-pending",
      end: (answer: Deferred<EpicEditArtboardResponse>) =>
        answer.resolve({ ok: false, reason: "accepted-pending", detail: "" }),
    },
    {
      how: "outcome-unknown",
      end: (answer: Deferred<EpicEditArtboardResponse>) =>
        answer.resolve({ ok: false, reason: "outcome-unknown", detail: "" }),
    },
    {
      how: "a lost answer",
      end: (answer: Deferred<EpicEditArtboardResponse>) =>
        answer.reject(lostAnswer()),
    },
  ])(
    "asks for a new pick once the edited page is on screen, after $how",
    async ({ end }) => {
      const { boards, answer, edited, draft } = await pressDuringEdit();

      end(answer);
      await edited;
      await boards.settle();
      expect(draft()?.submitting).toBe(true);
      expect(screen.queryByRole("alert")).toBeNull();

      boards.files.write(BOARD, changedByEdit);
      await boards.show(BOARD);
      await boards.serveReplacement(BOARD);

      await boards.until(() =>
        expect(screen.getByRole("alert").textContent).toBe(SELECT_AGAIN),
      );
      expect(usePendingCommentStore.getState().byEpicId).toEqual({});
    },
  );

  it("goes ahead on the same page after a plain refusal", async () => {
    const { boards, answer, edited, draft } = await pressDuringEdit();

    answer.resolve({ ok: false, reason: "stale", detail: "" });
    await edited;

    await boards.until(() => expect(draft()).toBeUndefined());
    await boards.until(() => expect(session.sends).toHaveLength(1));
    expect(framesOf(BOARD)).toHaveLength(1);
  });

  it("goes ahead at once when a Retry succeeds without writing the board", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    session.answer = () => ({ threadId: "other", commentId: "other" });
    await boards.comment(BOARD, 0, "first words");
    await boards.until(() =>
      expect(screen.getByRole("button", { name: "Retry" })).toBeDefined(),
    );
    await boards.until(() => expect(framesOf(BOARD)).toHaveLength(2));
    await boards.serveReplacement(BOARD);
    const held = createDeferred<CreateCommentThreadResponse>();
    session.answer = () => held.promise;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await boards.until(() => expect(session.sends).toHaveLength(2));
    await boards.press(BOARD, 1, "second words");
    const draft = () => useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
    expect(draft()?.submitting).toBe(true);

    held.resolve(answerSaved(session.sends[1].request));

    // No timer is advanced: nothing here waits for a new page.
    await boards.until(() => expect(draft()).toBeUndefined());
  });
});

describe("the send that asks whether a saved comment was deleted", () => {
  it.each(["list already on screen", "list shown later"])(
    "repeats the first send's insert, with a %s",
    async (list) => {
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      await boards.comment(BOARD, 1, "Needs attention");
      await boards.until(() => expect(session.sends).toHaveLength(1));
      await boards.settle();
      if (list === "list shown later") session.list = () => ({ threads: [] });

      await act(() => vi.advanceTimersByTimeAsync(10_000));
      await boards.until(() => expect(session.sends).toHaveLength(2));

      const [first, again] = session.sends;
      expect(elementAnchor(again).insert).toBeDefined();
      expect(again.request).toEqual(first.request);
    },
  );
});

describe("a comment and an element edit on one board", () => {
  it("sends the edit after the comment, on the element at its new offset", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const { held } = holdAnswers(session, boards);
    const second = boards.selectionOf(BOARD, 1);
    await boards.comment(BOARD, 0, "Needs attention");
    await boards.until(() => expect(session.sends).toHaveLength(1));

    const edited = boards.edit(second, {
      kind: "set-attribute",
      name: "class",
      value: "edited",
    });
    await boards.settle();
    expect(session.edits).toEqual([]);
    held[0]();
    await boards.until(() => expect(session.edits).toHaveLength(1));
    await edited;

    const { elementId } = elementAnchor(session.sends[0]);
    expect(boards.files.text(BOARD)).toBe(
      `<main><p data-tid="${elementId}">One</p><p class="edited">Two</p></main>`,
    );
  });
});

/** Each pending comment in the order pressed: its state, or why it failed. */

describe("an element edit on an element a comment gave its id", () => {
  const change = {
    kind: "set-attribute",
    name: "class",
    value: "edited",
  } as const;

  it("goes by that id once the comment is saved", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await commentAndSave(session, boards, 1, "one");

    await boards.edit(boards.selectionOf(BOARD, 1), change);

    expect(session.edits.map(({ locator }) => locator)).toEqual([
      { kind: "tid", tid: sentId(session, 0) },
    ]);
  });

  /** The computer writes the comment, and the app cannot confirm that it did. */
  async function saveUnconfirmed(): Promise<LiveBoards> {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const page = onScreen(titleOf(BOARD));
    session.answer = (request) => {
      boards.files.save(request);
      return { threadId: "other", commentId: "other" };
    };
    await boards.comment(BOARD, 1, "one");
    await boards.until(() => expect(framesOf(BOARD)).not.toEqual([page]));
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
    return boards;
  }

  it("goes by place until an edit's answer names the id, then by the id", async () => {
    const boards = await saveUnconfirmed();
    const selection = boards.selectionOf(BOARD, 1);

    await boards.edit(selection, change);
    await boards.edit(selection, change);

    expect(session.edits.map(({ locator }) => locator.kind)).toEqual([
      "position",
      "tid",
    ]);
    expect(boards.files.text(BOARD)).toContain(
      `<p data-tid="${sentId(session, 0)}" class="edited">Two</p>`,
    );
  });

  it("goes by the id once another comment found it in the file", async () => {
    const boards = await saveUnconfirmed();
    session.answer = () => new Promise(() => undefined);
    await boards.comment(BOARD, 1, "two");

    await boards.edit(boards.selectionOf(BOARD, 1), change);

    expect(session.edits.map(({ locator }) => locator)).toEqual([
      { kind: "tid", tid: sentId(session, 0) },
    ]);
  });
});

describe("a refused first save", () => {
  it("loads the board again and fails the save behind it, which Edit reopens for a new pick", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const page = onScreen(titleOf(BOARD));
    const { refusals } = holdAnswers(session, boards);
    await boards.comment(BOARD, 0, "first words");
    await boards.comment(BOARD, 1, "second words");
    await boards.until(() => expect(refusals).toHaveLength(1));

    refusals[0]("FORBIDDEN");
    await boards.until(() => expect(framesOf(BOARD)).not.toEqual([page]));

    const card = screen.getAllByRole("article")[1];
    expect(within(card).getByText(SELECT_AGAIN)).toBeDefined();
    expect(session.sends).toHaveLength(1);

    within(card).getByRole("button", { name: "Edit" }).click();
    await boards.until(() => expect(screen.getByRole("dialog")).toBeDefined());

    expect(screen.getByRole("dialog").textContent).toContain("second words");
    expect(
      useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.elementLost,
    ).toBe("save");
  });
});

describe("a comment after the board's reader changed", () => {
  /** Loads the board again through a new fenced reader, from the same file. */
  async function readThroughNewReader(boards: LiveBoards): Promise<void> {
    boards.files.readThroughNewFencedReader();
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
  }

  /**
   * A first comment, made under a fenced reader, inserts an id and keeps the
   * file's text with it. The board is then shown again, through a new fenced
   * reader or through the same one. Every read of its text from here is held
   * until the returned `resolve`, and none of the documents read so far is
   * left cached, so the next comment's text is either the kept one or read.
   */
  async function afterFirstComment(
    boards: LiveBoards,
    newReader: boolean,
  ): Promise<Deferred<void>> {
    await readThroughNewReader(boards);
    await boards.comment(BOARD, 1, "first");
    await boards.until(() => expect(session.sends).toHaveLength(1));
    await boards.show(BOARD);
    if (newReader) await readThroughNewReader(boards);
    const read = createDeferred<void>();
    boards.files.beforeRead = () => read.promise;
    queryClient.removeQueries({ queryKey: ["canvas.source"] });
    return read;
  }

  it("reads the board through the new reader before it saves, not the text the first comment kept under the old one", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const read = await afterFirstComment(boards, true);

    await boards.comment(BOARD, 0, "second");
    await boards.settle();
    expect(session.sends).toHaveLength(1);

    read.resolve();
    await boards.until(() => expect(session.sends).toHaveLength(2));
  });

  it("saves from the text the first comment kept while the board is read through the same reader", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await afterFirstComment(boards, false);

    await boards.comment(BOARD, 0, "second");

    await boards.until(() => expect(session.sends).toHaveLength(2));
  });
});

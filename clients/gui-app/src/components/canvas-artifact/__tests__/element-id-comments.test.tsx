// A comment on an element without an id, from the press to the board's file:
// the real selection provider, board frames, comment box, pins and sender, with
// only the pages and the computer faked.
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { toast } from "sonner";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { CreateCommentThreadResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  iframesIn,
  installServedPageHooks,
  onScreen,
} from "@/components/sandbox/__tests__/served-page-test-support";
import {
  answerError,
  answerLost,
  answerSaved,
  ARTIFACT_ID,
  closeCommentSession,
  EPIC_ID,
  HOST_ID,
  lostAnswer,
  openCommentSession,
  recordCommentVersion,
  type CommentSession,
  type SentCreate,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { clearCommentEditorRegistryForTests } from "@/lib/comments/comment-editor-registry";
import { queryClient } from "@/lib/query-client";
import { Toaster } from "@/components/ui/sonner";
import { retryPendingComment } from "@/lib/comments/pending-comment-sender";
import {
  composerEditorAt,
  createDeferred,
  typeIntoEditor,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { editInBoardOrder } from "@/lib/comments/board-file-order";
import { SELECT_AGAIN } from "@/lib/comments/pending-comment-text";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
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

// Every text the app parses, in the order it parses them.
const parser = vi.hoisted(() => ({ texts: new Array<string>() }));
vi.mock(
  "../../../../../../packages/html-source/src/source-tree",
  async (importOriginal) => {
    const real =
      await importOriginal<
        typeof import("../../../../../../packages/html-source/src/source-tree")
      >();
    return {
      ...real,
      readHtml: (text: string, keptAttribute: string) => {
        parser.texts.push(text);
        return real.readHtml(text, keptAttribute);
      },
      // Its own call of `readHtml` stays inside the module.
      parseHtmlSource: (text: string) => {
        parser.texts.push(text);
        return real.parseHtmlSource(text);
      },
    };
  },
);

installServedPageHooks();

let session: CommentSession;

beforeEach(() => {
  parser.texts = [];
  session = openCommentSession();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useAnchorPositionsStore.setState({ mapByKey: {} });
  useCommentThreadsStore.setState({ activeByEpicId: {} });
  useCanvasSelectionStore.getState().clear();
});

afterEach(() => {
  cleanup();
  closeCommentSession();
  clearCommentEditorRegistryForTests();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useCanvasSelectionStore.getState().clear();
  vi.restoreAllMocks();
});

function elementAnchor(sent: SentCreate) {
  const { anchor } = sent.request;
  if (anchor?.kind !== "element") throw new Error("not an element comment");
  return anchor;
}

interface Deferred<T> {
  readonly resolve: (value: T) => void;
  readonly reject: (error: Error) => void;
}

/** The computer holds each answer until the test lets it go. */
function holdAnswers(boards: LiveBoards) {
  const held: Array<() => void> = [];
  const refusals: Array<(code: "FORBIDDEN") => void> = [];
  session.answer = (request) => {
    const answer = createDeferred<CreateCommentThreadResponse>();
    held.push(() => answer.resolve(boards.files.save(request)));
    refusals.push((code) => {
      try {
        void answerError(code)(request);
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        answer.reject(error);
      }
    });
    return answer.promise;
  };
  return { held, refusals };
}

const pinNames = (): (string | null)[] =>
  Array.from(document.querySelectorAll("[data-comment-pin]"), (pin) =>
    pin.getAttribute("aria-label"),
  ).sort();

/** The frames a board has: the page on screen, and any loading to replace it. */
function framesOf(path: string): HTMLIFrameElement[] {
  const board = document.querySelector(`[data-board="${path}"]`);
  if (board === null) throw new Error(`no board ${path}`);
  return iframesIn(board);
}

describe("a comment on an element without an id", () => {
  it("is one create that carries the insert, and the file gets the id on that element", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await boards.comment(BOARD, 1, "Needs attention");
    await boards.until(() => expect(session.sends).toHaveLength(1));

    const anchor = elementAnchor(session.sends[0]);
    expect(session.sends[0].request.ids).toBeDefined();
    expect(anchor.insert?.boardPath).toBe(anchor.artboard);
    expect(boards.files.text(BOARD)).toBe(
      `<main><p>One</p><p data-tid="${anchor.elementId}">Two</p></main>`,
    );
    expect(session.edits).toEqual([]);
  });

  it("shows its pin while the board's text is still being read, and is sent once it has arrived", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const read = createDeferred<void>();
    boards.files.beforeRead = () => read.promise;

    await boards.comment(BOARD, 1, "Needs attention");
    await boards.until(() =>
      expect(pinNames()).toEqual(["Open comment 1. Saving"]),
    );
    expect(session.sends).toHaveLength(0);

    read.resolve();
    await boards.until(() => expect(session.sends).toHaveLength(1));
  });

  it("is saved the older way when the page's script has copied the element", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    boards.page(BOARD).clone(1);

    await boards.comment(BOARD, 1, "Needs attention");
    await boards.until(() => expect(session.sends).toHaveLength(1));

    expect(session.edits.map(({ edit }) => edit.kind)).toEqual([
      "insert-tid-only",
    ]);
    const anchor = elementAnchor(session.sends[0]);
    expect(session.sends[0].request.ids).toBeUndefined();
    expect(anchor.insert).toBeUndefined();
    expect(boards.files.text(BOARD)).toBe(
      `<main><p>One</p><p data-tid="${anchor.elementId}">Two</p></main>`,
    );
  });

  it("keeps the box and its text when the page is replaced during the press, and sends nothing", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    boards.page(BOARD).silent.add("traycer/canvas/stamp-tid");
    await boards.press(BOARD, 1, "Needs attention");

    boards.files.write(BOARD, "<main><p>One</p><p>Changed</p></main>");
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);

    await boards.until(() =>
      expect(screen.getByRole("alert").textContent).toBe(SELECT_AGAIN),
    );
    expect(screen.getByRole("dialog").textContent).toContain("Needs attention");
    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
    expect(session.edits).toEqual([]);
    expect(session.sends).toHaveLength(0);
  });

  it("says the page could not be read, and sends nothing", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    boards.files.beforeRead = () => Promise.reject(new Error("offline"));

    await boards.comment(BOARD, 1, "Needs attention");

    await boards.until(() =>
      expect(pinNames()).toEqual([
        "Open comment 1. The page could not be read. Try again.",
      ]),
    );
    expect(session.sends).toHaveLength(0);
  });

  it("goes to a computer below 1.4 the older way, with no ids and no insert", async () => {
    recordCommentVersion(3);
    session.handshakeMinor = 3;
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });

    await boards.press(BOARD, 1, "Needs attention");

    // The older way asks the computer to write the id first, as its own edit.
    await boards.until(() => expect(session.sends).toHaveLength(1));
    expect(session.edits).toHaveLength(1);
    expect(session.sends[0].request.ids).toBeUndefined();
    const anchor = elementAnchor(session.sends[0]);
    expect(anchor.insert).toBeUndefined();
    expect(boards.files.text(BOARD)).toBe(
      `<main><p>One</p><p data-tid="${anchor.elementId}">Two</p></main>`,
    );
  });
});

describe("the mounted page", () => {
  it.each(["before", "after"] as const)(
    "stays when the new head arrives %s the answer",
    async (headArrives) => {
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      const page = onScreen(titleOf(BOARD));
      const { held } = holdAnswers(boards);
      await boards.comment(BOARD, 1, "Needs attention");
      await boards.until(() => expect(held).toHaveLength(1));

      if (headArrives === "before") {
        // The computer has written the file, and its answer is still out.
        boards.files.save(session.sends[0].request);
        await boards.show(BOARD);
      } else {
        held[0]();
        await boards.settle();
        await boards.show(BOARD);
      }
      expect(boards.files.text(BOARD)).not.toBe(BOARD_HTML);

      expect(framesOf(BOARD)).toEqual([page]);
    },
  );

  it("is loaded again when the answer names another file than the one predicted", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    session.answer = (request) => ({
      ...boards.files.save(request),
      board: { sha256After: "f".repeat(64) },
    });

    await boards.comment(BOARD, 1, "Needs attention");

    await boards.until(() => expect(framesOf(BOARD)).toHaveLength(2));
  });

  it("is loaded again when it loses the move of its markers", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    boards.page(BOARD).refused.add("traycer/canvas/shift-markers");
    holdAnswers(boards);

    await boards.comment(BOARD, 0, "Needs attention");

    await boards.until(() => expect(framesOf(BOARD)).toHaveLength(2));
  });

  it.each(["before", "after"] as const)(
    "is loaded again for someone else's change %s a save",
    async (change) => {
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      const page = onScreen(titleOf(BOARD));
      if (change === "after") {
        await boards.comment(BOARD, 1, "Needs attention");
        await boards.until(() =>
          expect(boards.files.text(BOARD)).not.toBe(BOARD_HTML),
        );
        await boards.show(BOARD);
        expect(framesOf(BOARD)).toEqual([page]);
      }

      boards.files.write(BOARD, "<main><p>Changed</p></main>");
      await boards.show(BOARD);

      expect(framesOf(BOARD)).toHaveLength(2);
    },
  );
});

describe("two comments in quick succession on one board", () => {
  it.each([
    ["after", 0, 1],
    ["before", 1, 0],
  ] as const)(
    "show both pins at once and are saved in turn, the second element %s the first",
    async (_, first, second) => {
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      const { held } = holdAnswers(boards);
      // Neither id is worked out until the text is here, so both elements are
      // picked at the offsets the file has before either id.
      const read = createDeferred<void>();
      boards.files.beforeRead = () => read.promise;

      await boards.comment(BOARD, first, "first words");
      await boards.comment(BOARD, second, "second words");
      await boards.until(() =>
        expect(pinNames()).toEqual([
          "Open comment 1. Saving",
          "Open comment 2. Saving",
        ]),
      );
      expect(session.sends).toHaveLength(0);

      read.resolve();
      await boards.until(() => expect(session.sends).toHaveLength(1));
      held[0]();
      await boards.until(() => expect(session.sends).toHaveLength(2));
      held[1]();
      await boards.settle();

      const ids = ["", ""];
      ids[first] = elementAnchor(session.sends[0]).elementId;
      ids[second] = elementAnchor(session.sends[1]).elementId;
      expect(boards.files.text(BOARD)).toBe(
        `<main><p data-tid="${ids[0]}">One</p><p data-tid="${ids[1]}">Two</p></main>`,
      );
    },
  );
});

describe("a second comment on the same element", () => {
  it("is sent after the first, under the same id and with no insert", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const { held } = holdAnswers(boards);

    await boards.comment(BOARD, 1, "first words");
    await boards.comment(BOARD, 1, "second words");
    await boards.until(() => expect(pinNames()).toHaveLength(2));
    expect(session.sends).toHaveLength(1);

    held[0]();
    await boards.until(() => expect(session.sends).toHaveLength(2));

    const [first, second] = session.sends.map(elementAnchor);
    expect(second.elementId).toBe(first.elementId);
    expect(second.insert).toBeUndefined();
  });
});

describe("a Retry of an unconfirmed comment", () => {
  it("sends the same insert and ids under a new write key", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    // Saved under other ids: the app cannot tell whether it has the comment.
    session.answer = () => ({ threadId: "other", commentId: "other" });
    await boards.comment(BOARD, 1, "Needs attention");
    const retry = await vi.waitFor(() =>
      screen.getByRole("button", { name: "Retry" }),
    );

    fireEvent.click(retry);
    await boards.until(() => expect(session.sends).toHaveLength(2));

    const [sent, again] = session.sends;
    expect(elementAnchor(again).insert).toBeDefined();
    expect(again.request).toEqual(sent.request);
    expect(again.key).not.toBe(sent.key);
  });
});

describe("a press while an element edit is on its way", () => {
  it("keeps the box open and busy until the edited page is on screen, then asks for a new pick", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const edit = createDeferred<void>();
    const edited = editInBoardOrder(
      { artifactId: ARTIFACT_ID, boardPath: BOARD },
      () => edit.promise,
      () => true,
    );
    const draft = () => useAnchoredDraftStore.getState().byEpicId[EPIC_ID];

    await boards.press(BOARD, 1, "Needs attention");
    edit.resolve();
    await edited;
    boards.files.write(BOARD, "<main><p>One</p><p>Edited</p></main>");
    await boards.show(BOARD);
    expect(draft()?.submitting).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();

    await boards.serveReplacement(BOARD);

    await boards.until(() =>
      expect(screen.getByRole("alert").textContent).toBe(SELECT_AGAIN),
    );
    expect(draft()?.submitting).toBe(false);
    expect(screen.getByRole("dialog").textContent).toContain("Needs attention");
    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
  });
});

describe("a lost save the board later refuses", () => {
  it("gives the text back for a new pick, which is saved as a new comment", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const draft = () => useAnchoredDraftStore.getState().byEpicId[EPIC_ID];
    session.answer = answerLost;
    await boards.comment(BOARD, 0, "Needs attention");
    await boards.until(() => expect(session.sends).toHaveLength(1));
    await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
    await boards.until(() =>
      expect(pinNames()).toEqual([
        "Open comment 1. This comment could not be confirmed.",
      ]),
    );

    // Someone else's change moves every element.
    const changed = "<main><h1>Title</h1><p>One</p><p>Two</p></main>";
    boards.files.write(BOARD, changed);
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
    session.answer = boards.files.save;
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    await boards.until(() =>
      expect(
        within(screen.getByRole("article")).getByText(SELECT_AGAIN),
      ).toBeDefined(),
    );
    const refused = session.sends[session.sends.length - 1];
    expect(boards.files.text(BOARD)).toBe(changed);
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.getByRole("button", { name: "Discard" })).toBeDefined();

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    await boards.until(() =>
      expect(screen.getByRole("dialog").textContent).toContain(
        "Needs attention",
      ),
    );
    const reopened = draft()?.draftId;
    boards.pointAt(BOARD, 2);
    await boards.until(() => expect(draft()?.draftId).not.toBe(reopened));
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: /^Comment/,
      }),
    );
    await boards.until(() =>
      expect(boards.files.text(BOARD)).not.toBe(changed),
    );
    await boards.settle();

    const sent = session.sends[session.sends.length - 1];
    expect(sent.request.ids?.threadId).not.toBe(refused.request.ids?.threadId);
    expect(sent.request.ids?.commentId).not.toBe(
      refused.request.ids?.commentId,
    );
    expect(sent.request.content).toEqual(refused.request.content);
    expect(boards.files.text(BOARD)).toBe(
      `<main><h1>Title</h1><p>One</p><p data-tid="${elementAnchor(sent).elementId}">Two</p></main>`,
    );
    expect(screen.getAllByRole("article")).toHaveLength(1);
  });
});

/** `<p><b>…` markup whose first `<b>` cannot take an attribute. */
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
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.selectAgain,
      ).toBe(false);
    },
  );
});

describe("an id the file never got", () => {
  const offsetOfTwo = (text: string): number => text.indexOf("<p>Two");

  /** The canvas's selection on the second element, as a pick leaves it. */
  function selectSecond(boards: LiveBoards): void {
    useCanvasSelectionStore.getState().select(boards.selectionOf(BOARD, 1));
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
      selectSecond(boards);
      await boards.comment(BOARD, 1, "Needs attention");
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
      const { held } = holdAnswers(boards);
      await boards.comment(BOARD, 0, "first words");
      selectSecond(boards);
      await boards.comment(BOARD, 1, "second words");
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
    const { held } = holdAnswers(boards);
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
    const { held } = holdAnswers(boards);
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
const pendingStates = (): string[] =>
  Object.values(usePendingCommentStore.getState().byEpicId[EPIC_ID] ?? {}).map(
    ({ status }) => (status.state === "failed" ? status.reason : status.state),
  );

/** `BOARD_HTML` with these ids on its two elements. */
function boardWith(one: string | null, two: string | null): string {
  const tag = (id: string | null) =>
    id === null ? "<p>" : `<p data-tid="${id}">`;
  return `<main>${tag(one)}One</p>${tag(two)}Two</p></main>`;
}

const sentId = (index: number): string =>
  elementAnchor(session.sends[index]).elementId;

/** Comments, and waits for the computer's answer to be taken. */
async function commentAndSave(
  boards: LiveBoards,
  index: number,
  text: string,
): Promise<void> {
  const sends = session.sends.length;
  await boards.comment(BOARD, index, text);
  await boards.until(() => expect(session.sends).toHaveLength(sends + 1));
  await boards.settle();
}

/** The computer writes this file, and the tile's page is replaced with it. */
async function replaceFile(boards: LiveBoards, text: string): Promise<void> {
  boards.files.write(BOARD, text);
  await boards.show(BOARD);
  await boards.serveReplacement(BOARD);
}

describe("a board whose file was put back", () => {
  it.each(["both versions shown", "only the last shown"])(
    "takes comments on the elements that had ids, with %s",
    async (shown) => {
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      await commentAndSave(boards, 0, "one");
      if (shown === "both versions shown") await boards.show(BOARD);
      await commentAndSave(boards, 1, "two");
      await boards.show(BOARD);
      await replaceFile(boards, BOARD_HTML);

      await commentAndSave(boards, 0, "three");
      await commentAndSave(boards, 1, "four");

      expect(boards.files.text(BOARD)).toBe(boardWith(sentId(2), sentId(3)));
      expect(pendingStates()).toEqual(["saved", "saved", "saved", "saved"]);
    },
  );

  it("takes comments after something else wrote it over an id no page was served", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await commentAndSave(boards, 0, "one");
    await replaceFile(boards, "<main><p>One</p><p>Other</p></main>");
    await replaceFile(boards, BOARD_HTML);

    await commentAndSave(boards, 0, "two");
    expect(boards.files.text(BOARD)).toBe(boardWith(sentId(1), null));
    await commentAndSave(boards, 1, "three");

    expect(boards.files.text(BOARD)).toBe(boardWith(sentId(1), sentId(2)));
    expect(pendingStates()).toEqual(["saved", "saved", "saved"]);
  });

  it("asks for a new pick once when nothing showed it, and saves that pick", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const page = onScreen(titleOf(BOARD));
    await commentAndSave(boards, 0, "one");
    boards.files.write(BOARD, BOARD_HTML);

    await boards.comment(BOARD, 1, "two");
    await boards.until(() => expect(framesOf(BOARD)).not.toEqual([page]));
    expect(pendingStates()).toEqual(["saved", "E_COMMENT_BOARD_STALE"]);
    expect(
      within(screen.getAllByRole("article")[1]).getByText(SELECT_AGAIN),
    ).toBeDefined();
    await boards.serveReplacement(BOARD);
    await commentAndSave(boards, 1, "again");

    expect(boards.files.text(BOARD)).toBe(boardWith(null, sentId(2)));
    expect(pendingStates()).toEqual([
      "saved",
      "E_COMMENT_BOARD_STALE",
      "saved",
    ]);
  });
});

describe("two tiles commenting on one board", () => {
  const open = () => openTwoSurfaces(session, { [BOARD]: BOARD_HTML });

  it.each(["the new file", "the answer"])(
    "saves both pressed in quick succession when %s arrives first",
    async (arrives) => {
      const [first, second] = await open();
      const { held } = holdAnswers(first);
      await first.comment(BOARD, 0, "one");
      await first.until(() => expect(held).toHaveLength(1));
      await second.comment(BOARD, 1, "two");
      if (arrives === "the new file") {
        // The computer has written the file, and its answer is still out.
        first.files.save(session.sends[0].request);
        await first.show(BOARD);
      }

      held[0]();
      await second.until(() => expect(held).toHaveLength(2));
      held[1]();
      await second.settle();

      expect(first.files.text(BOARD)).toBe(boardWith(sentId(0), sentId(1)));
      expect(pendingStates()).toEqual(["saved", "saved"]);
    },
  );

  it("saves from the second tile's old page after the first was served the new file", async () => {
    const [first, second] = await open();
    await commentAndSave(first, 0, "one");
    await first.show(BOARD);

    await commentAndSave(second, 1, "two");

    expect(first.files.text(BOARD)).toBe(boardWith(sentId(0), sentId(1)));
    expect(pendingStates()).toEqual(["saved", "saved"]);
  });

  /** The second tile comments on the element the first one's id is on. */
  async function commentOnTheSameElement(putBack: boolean) {
    const [first, second] = await open();
    await commentAndSave(first, 0, "one");
    if (putBack) first.files.write(BOARD, BOARD_HTML);

    await second.comment(BOARD, 0, "two");

    await second.until(() =>
      expect(pendingStates()).toEqual(["saved", "page-changed"]),
    );
    expect(
      within(screen.getAllByRole("article")[1]).getByText(SELECT_AGAIN),
    ).toBeDefined();
    expect(session.sends).toHaveLength(1);
    return second;
  }

  it("asks for a new pick of the same element, and saves it on the page on screen when the file was put back", async () => {
    const second = await commentOnTheSameElement(true);

    await commentAndSave(second, 0, "again");

    expect(second.files.text(BOARD)).toBe(boardWith(sentId(1), null));
    expect(pendingStates()).toEqual(["saved", "page-changed", "saved"]);
  });

  it("asks for a new pick of the same element, and sends it under the first id once the new file is on screen", async () => {
    const second = await commentOnTheSameElement(false);
    await second.show(BOARD);
    await second.serveReplacement(BOARD);

    await commentAndSave(second, 0, "again");

    expect(sentId(1)).toBe(sentId(0));
    expect(elementAnchor(session.sends[1]).insert).toBeUndefined();
    expect(second.files.text(BOARD)).toBe(boardWith(sentId(0), null));
    expect(pendingStates()).toEqual(["saved", "page-changed", "saved"]);
  });
});

describe("an element edit on an element a comment gave its id", () => {
  const change = {
    kind: "set-attribute",
    name: "class",
    value: "edited",
  } as const;

  it("goes by that id once the comment is saved", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await commentAndSave(boards, 1, "one");

    await boards.edit(boards.selectionOf(BOARD, 1), change);

    expect(session.edits.map(({ locator }) => locator)).toEqual([
      { kind: "tid", tid: sentId(0) },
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
      `<p data-tid="${sentId(0)}" class="edited">Two</p>`,
    );
  });

  it("goes by the id once another comment found it in the file", async () => {
    const boards = await saveUnconfirmed();
    session.answer = () => new Promise(() => undefined);
    await boards.comment(BOARD, 1, "two");

    await boards.edit(boards.selectionOf(BOARD, 1), change);

    expect(session.edits.map(({ locator }) => locator)).toEqual([
      { kind: "tid", tid: sentId(0) },
    ]);
  });
});

describe("a refused first save", () => {
  it("loads the board again and fails the save behind it, which Edit reopens for a new pick", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const page = onScreen(titleOf(BOARD));
    const { refusals } = holdAnswers(boards);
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
      useAnchoredDraftStore.getState().byEpicId[EPIC_ID]?.selectAgain,
    ).toBe(true);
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

describe("parsing a board that has comments", () => {
  const FOUR =
    "<main><p>One</p><p>Two</p><p>Three</p><p>Four</p></main>" as const;
  const OTHER = "boards/other.html";
  const OTHER_HTML = "<main><p>Elsewhere</p></main>";

  const pinCount = (): number => pinNames().length;

  /** The computer parses too, on its own side: those parses are not counted. */
  function countOnlyTheApp(boards: LiveBoards): void {
    session.answer = (request) => {
      const parsed = parser.texts.length;
      const answer = boards.files.save(request);
      parser.texts.length = parsed;
      return answer;
    };
  }

  /** Comments, then lets the file with the new id become the board's head. */
  async function commentAndSave(
    boards: LiveBoards,
    path: string,
    index: number,
  ): Promise<string> {
    const before = boards.files.text(path);
    await boards.comment(path, index, `comment ${index}`);
    await boards.until(() => expect(boards.files.text(path)).not.toBe(before));
    await boards.settle();
    await boards.show(path);
    return boards.files.text(path);
  }

  it("parses each version once, however many comments are saved", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: FOUR });
    countOnlyTheApp(boards);
    const versions: string[] = [FOUR];

    for (const index of [0, 1, 2, 3])
      versions.push(await commentAndSave(boards, BOARD, index));

    await boards.until(() => expect(pinCount()).toBe(4));
    expect(parser.texts).toEqual(versions);
  });

  it("parses no version again for the pins of saved comments", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: FOUR });
    countOnlyTheApp(boards);
    const versions: string[] = [FOUR];
    for (const index of [0, 1])
      versions.push(await commentAndSave(boards, BOARD, index));
    await boards.until(() => expect(pinCount()).toBe(2));
    const pending = usePendingCommentStore.getState().byEpicId[EPIC_ID];
    const threads = Object.values(pending ?? {}).map(({ thread }) => thread);
    expect(threads).toHaveLength(2);

    session.list = () => ({ threads });
    // Time passes with the page answering, as a measurement expects.
    for (let passed = 0; passed < 11_000; passed += 100) {
      await act(() => vi.advanceTimersByTimeAsync(100));
      await boards.settle();
    }

    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
    expect(pinCount()).toBe(2);
    expect(parser.texts).toEqual(versions);
  });

  it("does not parse the first board again for a comment on a second", async () => {
    const boards = await openLiveBoards(session, {
      [BOARD]: FOUR,
      [OTHER]: OTHER_HTML,
    });
    countOnlyTheApp(boards);
    const first = [FOUR, await commentAndSave(boards, BOARD, 0)];
    first.push(await commentAndSave(boards, BOARD, 1));
    expect(parser.texts).toEqual(first);

    const second = await commentAndSave(boards, OTHER, 0);

    await boards.until(() => expect(pinCount()).toBe(3));
    expect(parser.texts).toEqual([...first, OTHER_HTML, second]);
  });

  it("parses each version once for two comments sent at once", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: FOUR });
    countOnlyTheApp(boards);
    const versions: string[] = [FOUR];
    const save = session.answer;
    const held: Array<() => void> = [];
    session.answer = (request) => {
      const answer = createDeferred<CreateCommentThreadResponse>();
      held.push(() => {
        void Promise.resolve(save(request)).then((saved) => {
          versions.push(boards.files.text(BOARD));
          answer.resolve(saved);
        });
      });
      return answer.promise;
    };
    // Neither id is worked out until the text is here.
    const read = createDeferred<void>();
    boards.files.beforeRead = () => read.promise;

    await boards.comment(BOARD, 0, "first words");
    await boards.comment(BOARD, 1, "second words");
    read.resolve();
    await boards.until(() => expect(session.sends).toHaveLength(1));
    held[0]();
    await boards.until(() => expect(session.sends).toHaveLength(2));
    held[1]();
    await boards.settle();

    expect(versions).toHaveLength(3);
    expect(parser.texts).toEqual(versions);
  });

  it("parses only the new text, once, after someone else's edit", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: FOUR });
    countOnlyTheApp(boards);
    for (const index of [0, 1, 2, 3])
      await commentAndSave(boards, BOARD, index);
    await boards.until(() => expect(pinCount()).toBe(4));
    parser.texts = [];

    const edited = boards.files
      .text(BOARD)
      .replace("<main>", "<main><h1>Title</h1>");
    boards.files.write(BOARD, edited);
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);

    await boards.until(() => expect(parser.texts).toContain(edited));
    await boards.settle();
    expect(parser.texts).toEqual([edited]);
  });
});

describe("a failed comment with no pin and no card in the panel", () => {
  const VIEW_TAB = "tab-1";
  const UNCONFIRMED = "This comment could not be confirmed.";
  const BOARD_EDITED = "<main><p>One</p><p>Changed</p></main>";
  const WIDTH = window.innerWidth;

  /** Past the second a comment may be out of sight, and a toast's own tick. */
  const RAISED_MS = 1_100;
  /** The same after a change that only the next measurement finds. */
  const QUIET_MS = 2_000;

  beforeEach(() => {
    // A toast leaves on a frame: run frames on the fake clock, at a screen's
    // pace, since each one the clock runs costs a real turn.
    vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
      window.setTimeout(() => frame(performance.now()), 16),
    );
    vi.stubGlobal("cancelAnimationFrame", (id: number) =>
      window.clearTimeout(id),
    );
    useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
    render(<Toaster />);
  });

  afterEach(() => {
    window.innerWidth = WIDTH;
    vi.unstubAllGlobals();
    toast.dismiss();
    useLeftPanelStore.setState(useLeftPanelStore.getInitialState(), true);
    useEpicCanvasStore.setState(useEpicCanvasStore.getInitialState(), true);
  });

  /** The toasts a person sees: one on its way out no longer counts. */
  const toasts = (): HTMLElement[] =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-sonner-toast][data-removed="false"]',
      ),
    );

  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  function onlyToast(): HTMLElement {
    expect(toasts()).toHaveLength(1);
    return toasts()[0];
  }

  const pressShowComment = () =>
    fireEvent.click(
      within(onlyToast()).getByRole("button", { name: "Show comment" }),
    );

  function threadId(): string {
    const ids = Object.keys(
      usePendingCommentStore.getState().byEpicId[EPIC_ID] ?? {},
    );
    expect(ids).toHaveLength(1);
    return ids[0];
  }

  /** The canvas no longer has the comment's board, so no pin can mark it. */
  const dropBoard = (boards: LiveBoards) =>
    boards.setCanvasView({
      play: false,
      playedBoard: null,
      commenting: true,
      order: [],
    });

  const restoreBoard = (boards: LiveBoards) =>
    boards.setCanvasView({
      play: false,
      playedBoard: null,
      commenting: true,
      order: [BOARD],
    });

  /** A comment whose save could not be confirmed, with its pin on screen. */
  async function commentUnconfirmed(boards: LiveBoards): Promise<void> {
    session.answer = (request) => ({
      threadId: request.ids?.threadId ?? "",
      commentId: "another-comment",
    });
    await boards.comment(BOARD, 1, "Needs attention");
    await boards.until(() =>
      expect(pinNames()).toContain(`Open comment 1. ${UNCONFIRMED}`),
    );
  }

  /** One such comment with no pin, and the toast that says so. */
  async function raiseToast(): Promise<LiveBoards> {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await commentUnconfirmed(boards);
    dropBoard(boards);
    await wait(RAISED_MS);
    expect(onlyToast().textContent).toContain(UNCONFIRMED);
    return boards;
  }

  async function reload(boards: LiveBoards, html: string): Promise<void> {
    boards.files.write(BOARD, html);
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
  }

  it("has its toast only once the page without its element is on screen, and keeps that one", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    boards.files.write(BOARD, BOARD_EDITED);
    await boards.comment(BOARD, 1, "Needs attention");
    const refused = [`Open comment 1. ${SELECT_AGAIN}`];
    await boards.until(() => expect(pinNames()).toEqual(refused));

    // Well past the second, the page answering the app's pings so it stays up.
    for (let second = 0; second < 5; second += 1) {
      await wait(1_000);
      await boards.settle();
    }
    expect(pinNames()).toEqual(refused);
    expect(toasts()).toEqual([]);

    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
    await boards.until(() => expect(pinNames()).toEqual([]));
    await wait(RAISED_MS);
    const raised = onlyToast();
    expect(raised.textContent).toContain(SELECT_AGAIN);
    expect(
      within(raised).getByRole("button", { name: "Show comment" }),
    ).toBeDefined();

    await reload(boards, "<main><p>One</p><p>Changed again</p></main>");
    await wait(QUIET_MS);
    expect(onlyToast()).toBe(raised);
  });

  it("has no toast while its board's page is still loading, nor once the page has its pin", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    session.answer = (request) => {
      // Written, so a page loaded from the file has the element's id.
      boards.files.save(request);
      return {
        threadId: request.ids?.threadId ?? "",
        commentId: "another-comment",
      };
    };
    await boards.comment(BOARD, 1, "Needs attention");
    const pinned = [`Open comment 1. ${UNCONFIRMED}`];
    await boards.until(() => expect(pinNames()).toEqual(pinned));
    await boards.show(BOARD);

    boards.close();
    await boards.reopen();
    // Past a measurement's own time limit and the second, inside the page's.
    await wait(7_000);
    expect(pinNames()).toEqual([]);
    expect(toasts()).toEqual([]);

    await boards.serve(BOARD);
    await boards.until(() => expect(pinNames()).toEqual(pinned));
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);
  });

  it("opens the comments panel on it from Show comment, and keeps the toast until the card is there", async () => {
    const boards = await raiseToast();
    useLeftPanelStore.getState().setActivePanelId(VIEW_TAB, "artifacts");
    useLeftPanelStore.getState().setMainCollapsed(VIEW_TAB, true);
    const raised = onlyToast();

    pressShowComment();
    await wait(QUIET_MS);

    expect(useCommentThreadsStore.getState().activeByEpicId[EPIC_ID]).toBe(
      threadId(),
    );
    const panels = useLeftPanelStore.getState();
    expect(panels.getActivePanelId(VIEW_TAB)).toBe("comments");
    expect(panels.mainCollapsedByTabId[VIEW_TAB]).toBe(false);
    expect(onlyToast()).toBe(raised);

    boards.listInPanel(VIEW_TAB);
    await wait(RAISED_MS);
    expect(toasts()).toEqual([]);
  });

  it.each([
    { layout: "desktop", width: 1280, unseen: 1 },
    { layout: "phone", width: 390, unseen: 0 },
  ])(
    "counts a card in a collapsed sidebar as unseen on the $layout layout only: $unseen toasts",
    async ({ width, unseen }) => {
      window.innerWidth = width;
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      boards.listInPanel(VIEW_TAB);
      await commentUnconfirmed(boards);
      dropBoard(boards);
      await wait(QUIET_MS);
      expect(toasts()).toEqual([]);

      act(() => {
        useLeftPanelStore.getState().setMainCollapsed(VIEW_TAB, true);
      });
      await wait(QUIET_MS);

      expect(toasts()).toHaveLength(unseen);
    },
  );

  it("stays closed once the reader closes it, until the comment fails again", async () => {
    const boards = await raiseToast();

    fireEvent.click(
      within(onlyToast()).getByRole("button", { name: "Close toast" }),
    );
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    restoreBoard(boards);
    await wait(QUIET_MS);
    await reload(boards, BOARD_EDITED);
    dropBoard(boards);
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    act(() => {
      retryPendingComment(threadId());
    });
    await boards.until(() => expect(session.sends).toHaveLength(2));
    await wait(RAISED_MS);
    expect(onlyToast().textContent).toContain(UNCONFIRMED);
  });

  it.each([
    {
      why: "the board is played outside comment mode",
      view: { play: true, playedBoard: BOARD, commenting: false },
      order: [BOARD],
    },
    {
      why: "the canvas no longer has the board",
      view: { play: false, playedBoard: null, commenting: true },
      order: [],
    },
  ])("has its toast while $why", async ({ view, order }) => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await commentUnconfirmed(boards);
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    boards.setCanvasView({ ...view, order });
    await wait(RAISED_MS);

    expect(onlyToast().textContent).toContain(UNCONFIRMED);
  });

  it("has no toast while the canvas's pane is not visible", async () => {
    const boards = await raiseToast();

    boards.setPaneVisible(false);
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    boards.setPaneVisible(true);
    await wait(RAISED_MS);
    expect(toasts()).toHaveLength(1);
  });

  it("makes the canvas the active tile on Show comment", async () => {
    useEpicCanvasStore.setState({
      tabsById: {
        [VIEW_TAB]: { tabId: VIEW_TAB, epicId: EPIC_ID, name: "Task" },
      },
      canvasByTabId: {
        [VIEW_TAB]: {
          root: {
            kind: "pane",
            id: "pane-1",
            tabInstanceIds: ["tile-1", "tile-other"],
            activeTabId: "tile-other",
            previewTabId: null,
            activationHistory: [],
          },
          activePaneId: "pane-1",
          tilesByInstanceId: {
            "tile-1": {
              id: ARTIFACT_ID,
              instanceId: "tile-1",
              type: "canvas",
              name: "Canvas",
              hostId: HOST_ID,
            },
            "tile-other": {
              id: "spec-1",
              instanceId: "tile-other",
              type: "spec",
              name: "Spec",
              hostId: HOST_ID,
            },
          },
          sizesByGroupId: {},
        },
      },
    });
    await raiseToast();

    pressShowComment();
    await wait(0);

    expect(
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB]?.root,
    ).toMatchObject({ activeTabId: "tile-1" });
  });

  it.each(["hidden", "closed"] as const)(
    "has one toast for two tiles of the canvas, and still one when the tile that raised it is %s",
    async (gone) => {
      const [first, second] = await openTwoSurfaces(session, {
        [BOARD]: BOARD_HTML,
      });
      await commentUnconfirmed(first);
      dropBoard(first);
      await wait(0);
      dropBoard(second);
      await wait(QUIET_MS);
      const raised = onlyToast();

      if (gone === "hidden") first.setPaneVisible(false);
      else first.close();
      await wait(QUIET_MS);

      // Another toast than the first tile's: that one left with its tile.
      expect(onlyToast()).not.toBe(raised);
    },
  );

  it("has no toast while one of two tiles of the canvas still has the pin", async () => {
    const [first, second] = await openTwoSurfaces(session, {
      [BOARD]: BOARD_HTML,
    });
    await commentUnconfirmed(first);

    dropBoard(first);
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    dropBoard(second);
    await wait(RAISED_MS);
    expect(toasts()).toHaveLength(1);
  });

  it("has its toast back when the panel closes with the comment still failed", async () => {
    const boards = await raiseToast();
    boards.listInPanel(VIEW_TAB);
    await wait(RAISED_MS);
    expect(toasts()).toEqual([]);

    boards.listInPanel(null);
    await wait(RAISED_MS);

    expect(onlyToast().textContent).toContain(UNCONFIRMED);
  });

  const filterTab = (name: "Open" | "Resolved") =>
    screen.getByRole("tab", { name });

  const pickFilter = (name: "Open" | "Resolved") => {
    fireEvent.mouseDown(filterTab(name));
  };

  const filterOn = (name: "Open" | "Resolved") =>
    filterTab(name).getAttribute("aria-selected") === "true";

  /** The failed comment's card in the panel, found by what only it offers. */
  const card = () => {
    const panel = document.querySelector<HTMLElement>(
      '[data-slot="comment-sidebar"]',
    );
    if (panel === null) throw new Error("no comments panel");
    return within(panel).queryByRole("button", { name: "Discard" });
  };

  it("switches Resolved to Open for Show comment, once, so its card is there", async () => {
    const boards = await raiseToast();
    boards.listInPanel(VIEW_TAB);
    pickFilter("Resolved");
    await wait(RAISED_MS);
    expect(card()).toBeNull();

    pressShowComment();
    await wait(RAISED_MS);
    expect(filterOn("Open")).toBe(true);
    expect(card()).not.toBeNull();
    expect(toasts()).toEqual([]);

    pickFilter("Resolved");
    act(() => {
      retryPendingComment(threadId());
    });
    await boards.until(() => expect(session.sends).toHaveLength(2));
    await wait(RAISED_MS);
    expect(filterOn("Resolved")).toBe(true);
    expect(card()).toBeNull();
  });

  it("switches Resolved to Open at each click on the comment's pin", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    boards.listInPanel(VIEW_TAB);
    await commentUnconfirmed(boards);
    const pin = () =>
      screen.getByRole("button", { name: `Open comment 1. ${UNCONFIRMED}` });

    for (const click of ["first", "second"]) {
      pickFilter("Resolved");
      await wait(QUIET_MS);
      expect(filterOn("Resolved"), click).toBe(true);
      expect(card(), click).toBeNull();

      fireEvent.click(pin());
      await boards.settle();
      expect(filterOn("Open"), click).toBe(true);
      expect(card(), click).not.toBeNull();
    }
  });
});

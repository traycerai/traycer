// A comment on an element without an id, from the press to the board's file:
// the real selection provider, board frames, comment box, pins and sender, with
// only the pages and the computer faked.
import {
  act,
  cleanup,
  fireEvent,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateCommentThreadResponse } from "@traycer/protocol/host/epic/unary-schemas";
import {
  iframesIn,
  installServedPageHooks,
  onScreen,
} from "@/components/sandbox/__tests__/served-page-test-support";
import {
  answerError,
  answerLost,
  ARTIFACT_ID,
  closeCommentSession,
  EPIC_ID,
  openCommentSession,
  recordCommentVersion,
  type CommentSession,
  type SentCreate,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { clearCommentEditorRegistryForTests } from "@/lib/comments/comment-editor-registry";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { editInBoardOrder } from "@/lib/comments/board-file-order";
import { SELECT_AGAIN } from "@/lib/comments/pending-comment-text";
import { useAnchorPositionsStore } from "@/stores/comments/anchor-positions-store";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import {
  BOARD,
  BOARD_HTML,
  openLiveBoards,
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

installServedPageHooks();

let session: CommentSession;

beforeEach(() => {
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

  it("keeps the box and its text when the page refuses the id, and sends nothing", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    boards.page(BOARD).refused.add("traycer/canvas/stamp-tid");

    await boards.press(BOARD, 1, "Needs attention");

    await boards.until(() =>
      expect(screen.getByRole("alert").textContent).toBe(SELECT_AGAIN),
    );
    expect(screen.getByRole("dialog").textContent).toContain("Needs attention");
    expect(usePendingCommentStore.getState().byEpicId).toEqual({});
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
    await boards.until(() => expect(session.edits).toHaveLength(1));
    expect(session.sends).toHaveLength(0);
    expect(boards.page(BOARD).elements.map(({ tid }) => tid)).toEqual([
      null,
      null,
    ]);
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
    boards.pointAt(BOARD, 1);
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

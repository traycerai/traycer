// A comment on an element without an id, from the press to the board's file:
// the real selection provider, board frames, comment box, pins and sender, with
// only the pages and the computer faked.
import { act, fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { onScreen } from "@/components/sandbox/__tests__/served-page-test-support";
import {
  answerLost,
  ARTIFACT_ID,
  EPIC_ID,
  recordCommentVersion,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import {
  createDeferred,
  STILL_BEING_SENT_QUESTION,
} from "@/components/comments/__tests__/comment-submit-test-support";
import { closeTaskTile } from "@/lib/bots-in-tasks/open-task-pane";
import { editInBoardOrder } from "@/lib/comments/board-file-order";
import { SELECT_AGAIN } from "@/lib/comments/pending-comment-text";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import {
  BOARD,
  BOARD_HTML,
  openLiveBoards,
  elementAnchor,
  framesOf,
  holdAnswers,
  installLiveCommentHooks,
  pinNames,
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

// Below 1.4 the box stays open and sees the comment through: the computer writes
// the element's id first, then takes the comment.
describe("closing the tile while its comment is still being saved", () => {
  /** A task's tab holding the tile the box is in, as `openLiveBoards` names it. */
  function openTabHoldingTheBox() {
    const before = useEpicCanvasStore.getState();
    onTestFinished(() => {
      useEpicCanvasStore.setState(before, true);
    });
    const tabId = before.openEpicTab(EPIC_ID, "Task");
    useEpicCanvasStore.getState().openTileInTab(tabId, {
      id: ARTIFACT_ID,
      instanceId: "tile-1",
      type: "canvas",
      name: "Canvas",
      hostId: "host-A",
    });
    return {
      close: () => closeTaskTile(EPIC_ID, tabId, "tile-1"),
      isOpen: () =>
        useEpicCanvasStore.getState().canvasByTabId[tabId]?.tilesByInstanceId[
          "tile-1"
        ] !== undefined,
    };
  }

  /** Comment pressed, and the write of the element's id not answered yet. */
  async function commentWithTheIdWriteOut(minor: number) {
    recordCommentVersion(minor);
    session.handshakeMinor = minor;
    const tile = openTabHoldingTheBox();
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const write = createDeferred<void>();
    // Edits of a board queue behind each other, the next case's too.
    onTestFinished(() => write.resolve());
    const writeTheId = session.editAnswer;
    session.editAnswer = async (request) => {
      await write.promise;
      return writeTheId(request);
    };
    await boards.press(BOARD, 1, "Needs attention");
    await boards.until(() => expect(session.edits).toHaveLength(1));
    return { boards, tile, write };
  }

  it("asks, and on Cancel keeps the tile, so the comment is saved and the box closes", async () => {
    const { boards, tile, write } = await commentWithTheIdWriteOut(3);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);

    act(tile.close);

    expect(confirm).toHaveBeenCalledExactlyOnceWith(STILL_BEING_SENT_QUESTION);
    expect(tile.isOpen()).toBe(true);
    write.resolve();
    await boards.until(() =>
      expect(
        useAnchoredDraftStore.getState().byEpicId[EPIC_ID],
      ).toBeUndefined(),
    );
    expect(session.sends).toHaveLength(1);
    expect(boards.files.text(BOARD)).toBe(
      `<main><p>One</p><p data-tid="${elementAnchor(session.sends[0]).elementId}">Two</p></main>`,
    );

    act(tile.close);

    expect(confirm).toHaveBeenCalledOnce();
    expect(tile.isOpen()).toBe(false);
  });

  it("closes the tile on OK", async () => {
    const { tile } = await commentWithTheIdWriteOut(2);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);

    act(tile.close);

    expect(confirm).toHaveBeenCalledExactlyOnceWith(STILL_BEING_SENT_QUESTION);
    expect(tile.isOpen()).toBe(false);
  });
});

describe("the mounted page", () => {
  it.each(["before", "after"] as const)(
    "stays when the new head arrives %s the answer",
    async (headArrives) => {
      const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
      const page = onScreen(titleOf(BOARD));
      const { held } = holdAnswers(session, boards);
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
    holdAnswers(session, boards);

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
      const { held } = holdAnswers(session, boards);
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
    const { held } = holdAnswers(session, boards);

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

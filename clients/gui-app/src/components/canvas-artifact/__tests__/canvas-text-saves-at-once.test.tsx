// A retyped text from the double-click to the board's file and back to its page:
// the real selection provider, board frames, text field and edit hook, with only
// the pages and the computer faked.
import { cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import type { CreateCommentThreadResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import {
  iframesIn,
  installServedPageHooks,
  onScreen,
  waitingFrameIn,
} from "@/components/sandbox/__tests__/served-page-test-support";
import { clearCommentIds } from "@/lib/comments/board-file-order";
import { clearCommentEditorRegistryForTests } from "@/lib/comments/comment-editor-registry";
import {
  ARTIFACT_ID,
  closeCommentSession,
  EPIC_ID,
  HOST_ID,
  openCommentSession,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { canvasSelectionAnnotationRecord } from "../canvas-annotation-send";
import {
  useCanvasSelectionStore,
  type CanvasSelection,
} from "../canvas-selection-store";
import {
  BOARD,
  BOARD_HTML,
  openLiveBoards,
  sha256,
  type LiveBoards,
} from "./live-board-test-support";
import { titleOf } from "./live-board-title";

vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));
// Send to needs the app's host runtime; its record is built directly here.
vi.mock("../canvas-annotation-action", () => ({
  CanvasAnnotationAction: () => null,
  CanvasSelectionAction: () => null,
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
  useCanvasSelectionStore.getState().clear();
});

afterEach(() => {
  cleanup();
  closeCommentSession();
  // Every test's board has the same name, and starts from the same file.
  clearCommentIds();
  clearCommentEditorRegistryForTests();
  useAnchoredDraftStore.setState({ byEpicId: {} });
  useCanvasSelectionStore.getState().clear();
  vi.restoreAllMocks();
});

/** `BOARD_HTML` with an id on its first element. */
const BOARD_WITH_ID = '<main><p data-tid="first">One</p><p>Two</p></main>';

async function openBoard(html: string): Promise<LiveBoards> {
  const boards = await openLiveBoards(session, { [BOARD]: html });
  boards.setCommenting(false);
  return boards;
}

/** The field whose text is `value`, once the board's text has been read. */
async function fieldOf(
  boards: LiveBoards,
  value: string,
): Promise<HTMLElement> {
  await boards.until(() =>
    expect(screen.getByDisplayValue(value)).toBeDefined(),
  );
  return screen.getByDisplayValue(value);
}

/** Double-clicks an element, types `after` over `before` and presses Enter. */
async function retype(
  boards: LiveBoards,
  index: number,
  before: string,
  after: string,
): Promise<void> {
  boards.page(BOARD).doubleClick(index);
  const field = await fieldOf(boards, before);
  fireEvent.change(field, { target: { value: after } });
  fireEvent.keyDown(field, { code: "Enter" });
}

const fields = () =>
  screen.queryAllByRole("textbox", { name: "Edit element text" });

/** A retype the computer has answered, which closes its field. */
async function retypeSaved(
  boards: LiveBoards,
  index: number,
  before: string,
  after: string,
): Promise<void> {
  await retype(boards, index, before, after);
  await boards.until(() => expect(fields()).toEqual([]));
}

/** The computer saves and answers each edit only when the test lets it. */
function holdEdits(boards: LiveBoards): Array<() => Promise<void>> {
  const held: Array<() => Promise<void>> = [];
  session.editAnswer = (request) => {
    const answer = createDeferred<EpicEditArtboardResponse>();
    held.push(async () => answer.resolve(await boards.files.edit(request)));
    return answer.promise;
  };
  return held;
}

function boardElement(): Element {
  const board = document.querySelector(`[data-board="${BOARD}"]`);
  if (board === null) throw new Error("no board");
  return board;
}

/** The computer reports the board as `text`. */
async function report(boards: LiveBoards, text: string): Promise<void> {
  boards.files.write(BOARD, text);
  await boards.show(BOARD);
}

const pageTexts = (boards: LiveBoards): string[] =>
  boards.page(BOARD).elements.map(({ text }) => text);

const sentToPage = (boards: LiveBoards, method: string) =>
  boards
    .page(BOARD)
    .served.requests.filter((request) => request.method === method);

describe("a retyped text", () => {
  it("is put on the page by one message, closes its field on the answer and keeps the page", async () => {
    const boards = await openBoard(BOARD_HTML);
    const frame = onScreen(titleOf(BOARD));

    await retypeSaved(boards, 0, "One", "Uno more");

    const saved = boards.files.text(BOARD);
    const idAttribute = / data-tid="([^"]+)"/.exec(saved);
    if (idAttribute === null) throw new Error("the computer wrote no id");
    expect(sentToPage(boards, "traycer/canvas/set-text")).toMatchObject([
      {
        params: {
          marker: BOARD_HTML.indexOf("<p>"),
          tid: idAttribute[1],
          index: 0,
          before: "One",
          after: "Uno more",
          // Last place first, each a place in the file before the edit.
          shifts: [
            {
              at: BOARD_HTML.indexOf("One"),
              delta: "Uno more".length - "One".length,
            },
            {
              at: BOARD_HTML.indexOf("<p>") + "<p".length,
              delta: idAttribute[0].length,
            },
          ],
        },
      },
    ]);
    expect(pageTexts(boards)).toEqual(["Uno more", "Two"]);

    await boards.show(BOARD);

    expect(iframesIn(boardElement())).toEqual([frame]);
  });

  it("moves a second text, sent before the first is answered, to the first one's version", async () => {
    const boards = await openBoard(BOARD_HTML);
    const held = holdEdits(boards);

    await retype(boards, 0, "One", "Uno more");
    await retype(boards, 1, "Two", "Dos");
    await boards.until(() => expect(held).toHaveLength(1));
    await held[0]();
    await boards.until(() => expect(held).toHaveLength(2));
    const first = boards.files.text(BOARD);
    await held[1]();
    await boards.until(() => expect(fields()).toEqual([]));

    expect(session.edits[1]).toMatchObject({
      servedSha256: sha256(first),
      locator: { kind: "position", startTagOffset: first.indexOf("<p>Two") },
    });
    expect(boards.files.text(BOARD)).toMatch(
      /^<main><p data-tid="[^"]+">Uno more<\/p><p data-tid="[^"]+">Dos<\/p><\/main>$/,
    );
    expect(pageTexts(boards)).toEqual(["Uno more", "Dos"]);
  });

  it("can be typed back and followed by another, and each version keeps the page", async () => {
    const boards = await openBoard(BOARD_WITH_ID);
    const frame = onScreen(titleOf(BOARD));
    await retypeSaved(boards, 0, "One", "Uno");
    const changed = boards.files.text(BOARD);
    await retypeSaved(boards, 0, "Uno", "One");
    expect(boards.files.text(BOARD)).toBe(BOARD_WITH_ID);

    await retypeSaved(boards, 1, "Two", "Dos");

    const last = boards.files.text(BOARD);
    expect(last).toMatch(/>One<\/p><p data-tid="[^"]+">Dos<\/p>/);
    expect(pageTexts(boards)).toEqual(["One", "Dos"]);
    for (const version of [changed, BOARD_WITH_ID, last]) {
      await report(boards, version);
      expect(iframesIn(boardElement())).toEqual([frame]);
    }
  });

  it("leaves a field just opened on another element open, with the keyboard", async () => {
    const boards = await openBoard(BOARD_HTML);
    const held = holdEdits(boards);
    await retype(boards, 0, "One", "Uno more");
    await boards.until(() => expect(held).toHaveLength(1));
    boards.page(BOARD).doubleClick(1);
    const second = await fieldOf(boards, "Two");

    await held[0]();
    await boards.until(() => expect(fields()).toEqual([second]));
    expect(document.activeElement).toBe(second);

    await boards.show(BOARD);

    expect(fields()).toEqual([second]);
    expect(document.activeElement).toBe(second);
  });

  it("can be followed by a retype of another element before its version is reported", async () => {
    const boards = await openBoard(BOARD_HTML);
    await retypeSaved(boards, 0, "One", "Uno more");

    boards.page(BOARD).doubleClick(1);

    await fieldOf(boards, "Two");
  });

  it("lets a comment and another text follow it without the board loading again", async () => {
    const boards = await openBoard(BOARD_HTML);
    const frame = onScreen(titleOf(BOARD));
    const heldEdits = holdEdits(boards);
    const heldComments: Array<() => void> = [];
    session.answer = (request) => {
      const answer = createDeferred<CreateCommentThreadResponse>();
      heldComments.push(() => answer.resolve(boards.files.save(request)));
      return answer.promise;
    };
    await retype(boards, 0, "One", "Uno more");
    await boards.until(() => expect(heldEdits).toHaveLength(1));

    boards.setCommenting(true);
    await boards.press(BOARD, 1, "Needs attention");
    await heldEdits[0]();
    const afterText = boards.files.text(BOARD);
    await boards.until(() => expect(heldComments).toHaveLength(1));

    expect(session.sends[0].request.anchor).toMatchObject({
      insert: {
        servedSha256: sha256(afterText),
        startTagOffset: afterText.indexOf("<p>Two"),
      },
    });
    expect(boards.page(BOARD).elements[1].tid).not.toBeNull();

    boards.setCommenting(false);
    await retype(boards, 0, "Uno more", "Eins");
    await boards.settle();
    expect(heldEdits).toHaveLength(1);
    heldComments[0]();
    await boards.until(() => expect(heldEdits).toHaveLength(2));

    expect(session.edits[1].servedSha256).toBe(
      sha256(boards.files.text(BOARD)),
    );
    expect(iframesIn(boardElement())).toEqual([frame]);
  });

  it("is what Send to attaches before its version is reported", async () => {
    const boards = await openBoard(BOARD_HTML);
    await retypeSaved(boards, 0, "One", "Uno more");
    const selected = () => {
      const { selection } = useCanvasSelectionStore.getState();
      if (selection === null) throw new Error("nothing is selected");
      return selection;
    };
    await boards.until(() =>
      expect(selected().element.textPreview).toBe("Uno more"),
    );

    const record = canvasSelectionAnnotationRecord(
      {
        epicId: EPIC_ID,
        artifactId: ARTIFACT_ID,
        artifactTitle: "Canvas",
        artifactType: "canvas",
        hostId: HOST_ID,
        viewTabId: "tab-1",
      },
      selected(),
      { source: undefined, authority: null },
      "",
    );

    const saved = boards.files.text(BOARD);
    expect(record.elements).toMatchObject([
      {
        textPreview: "Uno more",
        sourceRange: {
          start: saved.indexOf("<p"),
          end: saved.indexOf("</p>") + "</p>".length,
        },
      },
    ]);
  });
});

describe("a page waiting to replace one that shows a retyped text", () => {
  it.each([
    ["longer", "Uno more"],
    ["as long as the old one", "Uno"],
  ])(
    "does not take the screen while it is an agent's version without the text, %s",
    async (_length, text) => {
      const boards = await openBoard(BOARD_WITH_ID);
      const frame = onScreen(titleOf(BOARD));
      const agents = BOARD_WITH_ID.replace("Two", "Agent");
      // The agent's change is in the file and not reported yet.
      boards.files.write(BOARD, agents);

      await retype(boards, 0, "One", text);
      await boards.until(() =>
        expect(boards.files.text(BOARD)).toContain(text),
      );
      const both = boards.files.text(BOARD);
      await boards.settle();
      expect(fields()).toHaveLength(1);

      await report(boards, agents);
      await boards.serveReplacement(BOARD);

      expect(onScreen(titleOf(BOARD))).toBe(frame);
      expect(fields()).toHaveLength(1);

      await report(boards, both);
      const next = waitingFrameIn(boardElement());
      await boards.serveReplacement(BOARD);

      await boards.until(() => expect(onScreen(titleOf(BOARD))).toBe(next));
      expect(fields()).toEqual([]);
    },
  );

  it("does not take the screen while it is the version from before the text", async () => {
    const boards = await openBoard(BOARD_HTML);
    const frame = onScreen(titleOf(BOARD));
    await retypeSaved(boards, 0, "One", "Uno more");
    const saved = boards.files.text(BOARD);

    boards.files.changeStylesheet();
    await report(boards, BOARD_HTML);
    await boards.serveReplacement(BOARD);

    expect(onScreen(titleOf(BOARD))).toBe(frame);

    await report(boards, saved);
    const next = waitingFrameIn(boardElement());
    await boards.serveReplacement(BOARD);

    await boards.until(() => expect(onScreen(titleOf(BOARD))).toBe(next));
  });

  it("is made again for the text's version when Play ended before that was reported", async () => {
    const boards = await openBoard(BOARD_HTML);
    await retypeSaved(boards, 0, "One", "Uno more");
    await boards.play(BOARD, "#two");
    await boards.play(BOARD, null);
    const fromBefore = waitingFrameIn(boardElement());

    await boards.show(BOARD);

    const fromSaved = waitingFrameIn(boardElement());
    expect(fromSaved).not.toBe(fromBefore);
    await boards.serveReplacement(BOARD);
    await boards.until(() => expect(onScreen(titleOf(BOARD))).toBe(fromSaved));
  });

  it("takes the screen for a version somebody restores after the text was reported", async () => {
    const boards = await openBoard(BOARD_HTML);
    await retypeSaved(boards, 0, "One", "Uno more");
    await boards.show(BOARD);

    await report(boards, BOARD_HTML);
    const restored = waitingFrameIn(boardElement());
    await boards.serveReplacement(BOARD);

    await boards.until(() => expect(onScreen(titleOf(BOARD))).toBe(restored));
  });

  it("takes the screen when the file had the text already and the edit changed nothing", async () => {
    const boards = await openBoard(BOARD_WITH_ID);
    const agents = BOARD_WITH_ID.replace("One", "Uno");
    boards.files.write(BOARD, agents);
    session.editAnswer = () => ({
      ok: true,
      tid: "first",
      sha256After: sha256(agents),
      splices: [],
    });
    await retype(boards, 0, "One", "Uno");
    await boards.until(() => expect(session.edits).toHaveLength(1));
    await boards.settle();

    await report(boards, agents);
    const next = waitingFrameIn(boardElement());
    await boards.serveReplacement(BOARD);

    await boards.until(() => expect(onScreen(titleOf(BOARD))).toBe(next));
  });

  it("is left alone by an answer that comes after it took the screen", async () => {
    const boards = await openBoard(BOARD_WITH_ID);
    const answer = createDeferred<void>();
    session.editAnswer = async (request) => {
      const saved = await boards.files.edit(request);
      await answer.promise;
      return saved;
    };
    await retype(boards, 0, "One", "Uno");
    await boards.until(() => expect(boards.files.text(BOARD)).toContain("Uno"));
    await boards.show(BOARD);
    const next = waitingFrameIn(boardElement());
    await boards.serveReplacement(BOARD);
    await boards.until(() => expect(onScreen(titleOf(BOARD))).toBe(next));

    answer.resolve();
    await boards.until(() => expect(fields()).toEqual([]));
    expect(sentToPage(boards, "traycer/canvas/set-text")).toEqual([]);

    await report(boards, BOARD_WITH_ID);
    const restored = waitingFrameIn(boardElement());
    await boards.serveReplacement(BOARD);

    await boards.until(() => expect(onScreen(titleOf(BOARD))).toBe(restored));
  });
});

describe("what Send to attaches for a retyped text after the board's reader changed", () => {
  const scope = {
    epicId: EPIC_ID,
    artifactId: ARTIFACT_ID,
    artifactTitle: "Canvas",
    artifactType: "canvas",
    hostId: HOST_ID,
    viewTabId: "tab-1",
  } as const;

  /**
   * A retype under a new fenced reader, which the page takes in at once. The
   * selection it leaves is returned: a page that replaces this one clears it.
   */
  async function retypedUnderFencedReader(
    boards: LiveBoards,
  ): Promise<CanvasSelection> {
    boards.files.readThroughNewFencedReader();
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);
    await retypeSaved(boards, 0, "One", "Uno more");
    await boards.show(BOARD);
    const { selection } = useCanvasSelectionStore.getState();
    if (selection === null) throw new Error("nothing is selected");
    return selection;
  }

  /** The record Send to builds with no text read, under the board's reader now. */
  function recordWithoutRead(boards: LiveBoards, selection: CanvasSelection) {
    return canvasSelectionAnnotationRecord(
      scope,
      selection,
      { source: undefined, authority: boards.files.authorityOf(BOARD) },
      "",
    );
  }

  it("uses the text kept while the board is read through the same reader", async () => {
    const boards = await openBoard(BOARD_HTML);
    const selection = await retypedUnderFencedReader(boards);

    const saved = boards.files.text(BOARD);
    expect(recordWithoutRead(boards, selection).elements).toMatchObject([
      { sourceRange: { start: saved.indexOf("<p") } },
    ]);
  });

  it("does not use the text kept under a fenced reader once the board is read through an unfenced one", async () => {
    const boards = await openBoard(BOARD_HTML);
    const selection = await retypedUnderFencedReader(boards);

    boards.files.readThroughUnfencedReader();
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);

    expect(() => recordWithoutRead(boards, selection)).toThrow(
      "The artboard source is still loading. Try again.",
    );
  });

  it("does not use the text kept under one fenced reader once the board is read through another", async () => {
    const boards = await openBoard(BOARD_HTML);
    const selection = await retypedUnderFencedReader(boards);

    boards.files.readThroughNewFencedReader();
    await boards.show(BOARD);
    await boards.serveReplacement(BOARD);

    expect(() => recordWithoutRead(boards, selection)).toThrow(
      "The artboard source is still loading. Try again.",
    );
  });
});

// Undo and redo of a retyped text, from the canvas's history to the board's file
// and back to its page: the real store, selection provider, board frames, text
// field and edit hook, with only the pages and the computer faked.
import { act, cleanup } from "@testing-library/react";
import { toast } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  installServedPageHooks,
  onScreen,
  waitingFrameIn,
} from "@/components/sandbox/__tests__/served-page-test-support";
import { clearCommentIds } from "@/lib/comments/board-file-order";
import { clearCommentEditorRegistryForTests } from "@/lib/comments/comment-editor-registry";
import {
  closeCommentSession,
  openCommentSession,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { useAnchoredDraftStore } from "@/stores/comments/anchored-draft-store";
import { useCanvasSelectionStore } from "../canvas-selection-store";
import type { RecordsCanvasLayoutStore } from "../records-canvas-layout-store";
import {
  FakePeer,
  layout,
  NOTE_AND_BOARD,
  openOn,
} from "./canvas-peer-test-support";
import {
  BOARD,
  BOARD_HTML,
  openLiveBoardsWithHistory,
  type LiveBoards,
} from "./live-board-test-support";
import {
  BOARD_WITH_ID,
  boardElement,
  boardFrames,
  fields,
  holdEdits,
  pageTexts,
  retype,
  retypeSaved,
} from "./live-board-retype";
import { titleOf } from "./live-board-title";

vi.mock("@/components/comments/anchored-draft-send-to-chat", () => ({
  AnchoredDraftSendToChatSlot: () => null,
}));
// Send to needs the app's host runtime.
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

interface Canvas {
  readonly boards: LiveBoards;
  readonly store: RecordsCanvasLayoutStore;
}

async function openCanvas(html: string): Promise<Canvas> {
  const peer = new FakePeer(1, "computer");
  const store = openOn(peer, NOTE_AND_BOARD);
  // A text is a step to undo only while its board is on the canvas.
  peer.last.snapshot(
    layout({}, { [BOARD]: { x: 0, y: 0, w: 100, h: 100, pos: "V" } }),
    11,
    0,
  );
  const boards = await openLiveBoardsWithHistory(
    session,
    { [BOARD]: html },
    store,
  );
  boards.setCommenting(false);
  return { boards, store };
}

/** The texts of the board's two paragraphs in the computer's file. */
const fileTexts = (boards: LiveBoards): string[] =>
  Array.from(
    boards.files.text(BOARD).matchAll(/<p[^>]*>([^<]*)<\/p>/g),
    (match) => match[1],
  );

async function expectTexts(
  boards: LiveBoards,
  texts: readonly string[],
): Promise<void> {
  await boards.until(() => {
    expect(fileTexts(boards)).toEqual(texts);
    expect(pageTexts(boards)).toEqual(texts);
  });
}

const spyOnNotice = () => vi.spyOn(toast, "info").mockReturnValue("toast");

describe("undo of a retyped text", () => {
  it("puts the old text back on the same page, and redo the new one", async () => {
    const { boards, store } = await openCanvas(BOARD_HTML);
    const frame = onScreen(titleOf(BOARD));
    await retypeSaved(boards, 0, "One", "Uno");

    act(() => store.undo());
    await expectTexts(boards, ["One", "Two"]);
    await boards.show(BOARD);
    expect(boardFrames()).toEqual([frame]);

    act(() => store.redo());
    await expectTexts(boards, ["Uno", "Two"]);
    await boards.show(BOARD);
    expect(boardFrames()).toEqual([frame]);
  });

  it("pressed before the retype is answered puts the old text back after it", async () => {
    const { boards, store } = await openCanvas(BOARD_HTML);
    const held = holdEdits(session, boards);
    await retype(boards, 0, "One", "Uno");
    await boards.until(() => expect(held).toHaveLength(1));

    act(() => store.undo());
    await held[0]();
    await boards.until(() => expect(held).toHaveLength(2));
    await held[1]();

    await expectTexts(boards, ["One", "Two"]);
    expect(fields()).toEqual([]);
  });

  it("leaves a text somebody else changed since, and drops the step", async () => {
    const notice = spyOnNotice();
    const { boards, store } = await openCanvas(BOARD_WITH_ID);
    await retypeSaved(boards, 0, "One", "Uno");
    const agents = boards.files.text(BOARD).replace("Uno", "Agent");
    boards.files.write(BOARD, agents);

    act(() => store.undo());

    await boards.until(() =>
      expect(notice).toHaveBeenCalledWith(
        "This text has changed since, so it was left as it is.",
      ),
    );
    expect(boards.files.text(BOARD)).toBe(agents);
    expect(pageTexts(boards)).toEqual(["Uno", "Two"]);
    expect(store.getSnapshot()).toMatchObject({
      canUndo: false,
      canRedo: false,
    });
  });

  it("says so when somebody else has written the old text already", async () => {
    const notice = spyOnNotice();
    const { boards, store } = await openCanvas(BOARD_WITH_ID);
    await retypeSaved(boards, 0, "One", "Uno");
    boards.files.write(BOARD, boards.files.text(BOARD).replace("Uno", "One"));

    act(() => store.undo());

    await boards.until(() =>
      expect(notice).toHaveBeenCalledWith(
        "This text has changed since, so it was left as it is.",
      ),
    );
    expect(store.getSnapshot()).toMatchObject({
      canUndo: false,
      canRedo: false,
    });
  });

  it("undoes a retype that was saved without an answer", async () => {
    const { boards, store } = await openCanvas(BOARD_WITH_ID);
    session.editAnswer = async (request) => {
      session.editAnswer = boards.files.edit;
      await boards.files.edit(request);
      return {
        ok: false,
        reason: "accepted-pending",
        detail: "Saved, and the page is late.",
      };
    };
    await retype(boards, 0, "One", "Uno");
    await boards.until(() => expect(fileTexts(boards)).toEqual(["Uno", "Two"]));
    await boards.settle();

    act(() => store.undo());

    await boards.until(() => expect(fileTexts(boards)).toEqual(["One", "Two"]));
  });

  it("keeps what somebody else changed elsewhere on the board", async () => {
    const { boards, store } = await openCanvas(BOARD_WITH_ID);
    await retypeSaved(boards, 0, "One", "Uno");
    boards.files.write(BOARD, boards.files.text(BOARD).replace("Two", "Agent"));

    act(() => store.undo());

    await boards.until(() =>
      expect(fileTexts(boards)).toEqual(["One", "Agent"]),
    );
    // The page lacks the other change, so it takes both by loading again.
    await boards.show(BOARD);
    const next = waitingFrameIn(boardElement());
    await boards.serveReplacement(BOARD);
    await boards.until(() => expect(onScreen(titleOf(BOARD))).toBe(next));
    expect(pageTexts(boards)).toEqual(["One", "Agent"]);
  });

  it("has no step for a retype the computer refuses", async () => {
    const { boards, store } = await openCanvas(BOARD_WITH_ID);
    session.editAnswer = () => ({
      ok: false,
      reason: "write-failed",
      detail: "The computer refused.",
    });

    await retype(boards, 0, "One", "Uno");
    await boards.until(() => expect(session.edits).toHaveLength(1));
    await boards.settle();

    expect(store.getSnapshot().canUndo).toBe(false);
  });

  it.each(["stale", "unavailable"])(
    "can be pressed again after the computer answered %s",
    async (reason) => {
      const notice = spyOnNotice();
      const { boards, store } = await openCanvas(BOARD_HTML);
      await retypeSaved(boards, 0, "One", "Uno");
      session.editAnswer = () => ({
        ok: false,
        reason,
        detail: "The artboard changed.",
      });

      act(() => store.undo());

      await boards.until(() =>
        expect(notice).toHaveBeenCalledWith(
          "The change could not be saved. Try again.",
        ),
      );
      await expectTexts(boards, ["Uno", "Two"]);

      session.editAnswer = boards.files.edit;
      act(() => store.undo());

      await expectTexts(boards, ["One", "Two"]);
    },
  );

  it("says an emptied text cannot be put back, and changes nothing", async () => {
    const notice = spyOnNotice();
    const { boards, store } = await openCanvas(BOARD_WITH_ID);
    await retypeSaved(boards, 0, "One", "");
    const emptied = boards.files.text(BOARD);

    act(() => store.undo());

    await boards.until(() =>
      expect(notice).toHaveBeenCalledWith("This text could not be put back."),
    );
    expect(boards.files.text(BOARD)).toBe(emptied);
    expect(pageTexts(boards)).toEqual(["", "Two"]);
    expect(store.getSnapshot().canUndo).toBe(false);
  });
});

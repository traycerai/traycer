// A comment that failed and has neither a pin nor a card on screen: the real
// selection provider, board frames, pins, sender and toaster, with only the
// pages and the computer faked.
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import {
  answerError,
  ARTIFACT_ID,
  EPIC_ID,
  HOST_ID,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { Toaster } from "@/components/ui/sonner";
import { retryPendingComment } from "@/lib/comments/pending-comment-sender";
import { SELECT_AGAIN } from "@/lib/comments/pending-comment-text";
import { useCommentThreadsStore } from "@/stores/comments/comment-threads-store";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { useLeftPanelStore } from "@/stores/epics/left-panel-store";
import {
  BOARD,
  BOARD_HTML,
  installLiveCommentHooks,
  openLiveBoards,
  openTwoSurfaces,
  pinNames,
  type LiveBoards,
} from "./live-board-test-support";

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

describe("a failed comment with no pin and no card in the panel", () => {
  const VIEW_TAB = "tab-1";
  const UNCONFIRMED = "This comment could not be confirmed.";
  const BOARD_EDITED = "<main><p>One</p><p>Changed</p></main>";
  const WIDTH = window.innerWidth;

  /** Past the second a comment may be out of sight, and a toast's own tick. */
  const RAISED_MS = 1_100;
  /** Still inside that second. */
  const TOO_SOON_MS = 900;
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
      drawn: { pages: [""], boards: [] },
      notePages: new Map(),
      placedBoards: new Map(),
    });

  const restoreBoard = (boards: LiveBoards) =>
    boards.setCanvasView({
      play: false,
      playedBoard: null,
      commenting: true,
      order: [BOARD],
      drawn: { pages: [""], boards: [BOARD] },
      notePages: new Map(),
      placedBoards: new Map(),
    });

  /** Time passing with the pages answering, so they stay up and are measured. */
  async function answering(boards: LiveBoards, ms: number): Promise<void> {
    for (let passed = 0; passed < ms; passed += 500) {
      await wait(500);
      await boards.settle();
    }
  }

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
      drawn: [BOARD],
    },
    {
      why: "the canvas no longer has the board",
      view: { play: false, playedBoard: null, commenting: true },
      order: [],
      drawn: [],
    },
    {
      why: "the layout names a board the canvas does not draw",
      view: { play: false, playedBoard: null, commenting: true },
      order: [BOARD],
      drawn: [],
    },
  ])("has its toast while $why", async ({ view, order, drawn }) => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await commentUnconfirmed(boards);
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    boards.setCanvasView({
      ...view,
      order,
      drawn: { pages: [""], boards: drawn },
      notePages: new Map(),
      placedBoards: new Map(),
    });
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

  it("has no toast while another tab covers the canvas, and has it back after", async () => {
    const boards = await raiseToast();

    boards.setTabFront(false, "visibility-hidden");
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    boards.setTabFront(true, "visibility-hidden");
    await wait(RAISED_MS);
    expect(toasts()).toHaveLength(1);
  });

  it("has no toast for a canvas-point comment while its page is drawn, and one once the page is gone", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const drawPages = (pages: readonly string[]) =>
      boards.setCanvasView({
        play: false,
        playedBoard: null,
        commenting: true,
        order: [BOARD],
        drawn: { pages, boards: [BOARD] },
        notePages: new Map(),
        placedBoards: new Map(),
      });
    drawPages(["flow"]);
    session.answer = (request) => ({
      threadId: request.ids?.threadId ?? "",
      commentId: "another-comment",
    });
    await boards.commentOnSpot("flow", "Needs attention", null);
    await boards.until(() =>
      expect(
        Object.values(
          usePendingCommentStore.getState().byEpicId[EPIC_ID] ?? {},
        ).map(({ status }) => status.state),
      ).toEqual(["failed"]),
    );
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    drawPages(["details"]);
    await wait(RAISED_MS);

    expect(onlyToast().textContent).toContain(UNCONFIRMED);
  });

  it("has no toast for a comment on a drawn item wherever the item is, and one only while it is deleted", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    /** A canvas with these pages, and the item on one of them or deleted. */
    const draw = (pages: readonly string[], itemPage: string | null) =>
      boards.setCanvasView({
        play: false,
        playedBoard: null,
        commenting: true,
        order: [BOARD],
        drawn: { pages, boards: [BOARD] },
        notePages: new Map(itemPage === null ? [] : [["box", itemPage]]),
        placedBoards: new Map(),
      });
    draw(["flow", "details"], "flow");
    session.answer = (request) => ({
      threadId: request.ids?.threadId ?? "",
      commentId: "another-comment",
    });
    await boards.commentOnSpot("flow", "Needs attention", {
      noteId: "box",
      quote: "rectangle",
    });
    await boards.until(() =>
      expect(
        Object.values(
          usePendingCommentStore.getState().byEpicId[EPIC_ID] ?? {},
        ).map(({ status }) => status.state),
      ).toEqual(["failed"]),
    );
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    // Deleted, with the page the comment was made on still there.
    draw(["flow", "details"], null);
    await wait(RAISED_MS);
    expect(onlyToast().textContent).toContain(UNCONFIRMED);

    // Undoing the delete puts the item back.
    draw(["flow", "details"], "flow");
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);

    // Moved to another page, and the one the comment was made on removed.
    draw(["details"], "details");
    await wait(QUIET_MS);
    expect(toasts()).toEqual([]);
  });

  it("has no toast for a comment with a pin while another tab covers the canvas, nor once it is back", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await commentUnconfirmed(boards);

    boards.setTabFront(false, "display-none");
    await answering(boards, QUIET_MS);
    expect(toasts()).toEqual([]);

    boards.setTabFront(true, "display-none");
    await answering(boards, QUIET_MS);
    expect(pinNames()).toEqual([`Open comment 1. ${UNCONFIRMED}`]);
    expect(toasts()).toEqual([]);
  });

  it("has its toast for a tile with no pin while a covered tile of the canvas still has one", async () => {
    const [first, second] = await openTwoSurfaces(session, {
      [BOARD]: BOARD_HTML,
    });
    await commentUnconfirmed(first);
    first.setTabFront(false, "visibility-hidden");

    dropBoard(second);
    await answering(first, QUIET_MS);

    expect(toasts()).toHaveLength(1);
  });

  it("says to connect a computer for a comment its board's computer could not take", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    session.answer = answerError("E_COMMENT_BOARD_UNAVAILABLE");
    await boards.comment(BOARD, 1, "Needs attention");

    dropBoard(boards);
    await wait(RAISED_MS);

    expect(onlyToast().textContent).toContain(
      "Connect a computer to save this comment.",
    );
  });

  it("has its toast while its board's page fails to mount, until Retry brings the pin back", async () => {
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
    boards.refuseMounts(true);
    await boards.reopen();
    await wait(RAISED_MS);
    expect(onlyToast().textContent).toContain(UNCONFIRMED);

    boards.refuseMounts(false);
    // The page's own Retry, not the failed comment's.
    const page = document.querySelector<HTMLElement>(`[data-board="${BOARD}"]`);
    if (page === null) throw new Error("no board");
    fireEvent.click(within(page).getByRole("button", { name: "Retry" }));
    await boards.settle();
    // A replacement can itself be retired before a board can carry the pin.
    for (const status of ["loading", "disposed", "loading"] as const) {
      boards.reportStatus(BOARD, status);
      await wait(RAISED_MS);
      expect(onlyToast().textContent).toContain(UNCONFIRMED);
    }
    await boards.serve(BOARD);
    await boards.until(() => expect(pinNames()).toEqual(pinned));
    await wait(RAISED_MS);
    expect(toasts()).toEqual([]);
  });

  it("makes the canvas the active tile on Show comment", async () => {
    useEpicCanvasStore.setState({
      tabsById: {
        [VIEW_TAB]: { tabId: VIEW_TAB, epicId: EPIC_ID, name: "Task" },
      },
      canvasByTabId: {
        [VIEW_TAB]: {
          // Split: the canvas is in front in its pane, and on screen, while
          // the task's active tile is the other pane's.
          root: {
            kind: "group",
            id: "group-1",
            direction: "horizontal",
            children: [
              {
                kind: "pane",
                id: "pane-1",
                tabInstanceIds: ["tile-1"],
                activeTabId: "tile-1",
                previewTabId: null,
                activationHistory: [],
              },
              {
                kind: "pane",
                id: "pane-2",
                tabInstanceIds: ["tile-other"],
                activeTabId: "tile-other",
                previewTabId: null,
                activationHistory: [],
              },
            ],
          },
          activePaneId: "pane-2",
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
      useEpicCanvasStore.getState().canvasByTabId[VIEW_TAB]?.activePaneId,
    ).toBe("pane-1");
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

  it("has no toast while the newer of two tiles has the pin and the older never had one", async () => {
    const [older, newer] = await openTwoSurfaces(session, {
      [BOARD]: BOARD_HTML,
    });
    // Before the comment fails: a tile that loses its pin later counts as the
    // newest from then on.
    dropBoard(older);
    await commentUnconfirmed(newer);
    await answering(newer, QUIET_MS);
    expect(pinNames()).toContain(`Open comment 1. ${UNCONFIRMED}`);
    expect(toasts()).toEqual([]);

    dropBoard(newer);
    await wait(RAISED_MS);
    expect(toasts()).toHaveLength(1);
  });

  it("has its toast back when the panel closes with the comment still failed", async () => {
    const boards = await raiseToast();
    boards.listInPanel(VIEW_TAB);
    await wait(RAISED_MS);
    expect(toasts()).toEqual([]);

    boards.listInPanel(null);
    await wait(TOO_SOON_MS);
    expect(toasts()).toEqual([]);

    await wait(RAISED_MS - TOO_SOON_MS);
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

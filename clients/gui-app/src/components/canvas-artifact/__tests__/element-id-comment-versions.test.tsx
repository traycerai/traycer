// Comments on a board across versions of its file, on the same live boards as
// `element-id-comments`.
import { act, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CreateCommentThreadResponse } from "@traycer/protocol/host/epic/unary-schemas";
import { onScreen } from "@/components/sandbox/__tests__/served-page-test-support";
import {
  EPIC_ID,
  type CommentSession,
} from "@/lib/comments/__tests__/pending-comment-test-support";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { SELECT_AGAIN } from "@/lib/comments/pending-comment-text";
import { usePendingCommentStore } from "@/stores/comments/pending-comment-store";
import {
  BOARD,
  BOARD_HTML,
  openLiveBoards,
  openTwoSurfaces,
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

// Count the comment index's parses. Serving the board also parses its
// document to stamp positions, independently of the comment index.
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
        if (keptAttribute === "data-tid") parser.texts.push(text);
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

let session: CommentSession;
installLiveCommentHooks((opened) => {
  session = opened;
});
beforeEach(() => {
  parser.texts = [];
});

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
      await commentAndSave(session, boards, 0, "one");
      if (shown === "both versions shown") await boards.show(BOARD);
      await commentAndSave(session, boards, 1, "two");
      await boards.show(BOARD);
      await replaceFile(boards, BOARD_HTML);

      await commentAndSave(session, boards, 0, "three");
      await commentAndSave(session, boards, 1, "four");

      expect(boards.files.text(BOARD)).toBe(
        boardWith(sentId(session, 2), sentId(session, 3)),
      );
      expect(pendingStates()).toEqual(["saved", "saved", "saved", "saved"]);
    },
  );

  it("takes comments after something else wrote it over an id no page was served", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    await commentAndSave(session, boards, 0, "one");
    await replaceFile(boards, "<main><p>One</p><p>Other</p></main>");
    await replaceFile(boards, BOARD_HTML);

    await commentAndSave(session, boards, 0, "two");
    expect(boards.files.text(BOARD)).toBe(boardWith(sentId(session, 1), null));
    await commentAndSave(session, boards, 1, "three");

    expect(boards.files.text(BOARD)).toBe(
      boardWith(sentId(session, 1), sentId(session, 2)),
    );
    expect(pendingStates()).toEqual(["saved", "saved", "saved"]);
  });

  it("asks for a new pick once when nothing showed it, and saves that pick", async () => {
    const boards = await openLiveBoards(session, { [BOARD]: BOARD_HTML });
    const page = onScreen(titleOf(BOARD));
    await commentAndSave(session, boards, 0, "one");
    boards.files.write(BOARD, BOARD_HTML);

    await boards.comment(BOARD, 1, "two");
    await boards.until(() => expect(framesOf(BOARD)).not.toEqual([page]));
    expect(pendingStates()).toEqual(["saved", "E_COMMENT_BOARD_STALE"]);
    expect(
      within(screen.getAllByRole("article")[1]).getByText(SELECT_AGAIN),
    ).toBeDefined();
    await boards.serveReplacement(BOARD);
    await commentAndSave(session, boards, 1, "again");

    expect(boards.files.text(BOARD)).toBe(boardWith(null, sentId(session, 2)));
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
      const { held } = holdAnswers(session, first);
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

      expect(first.files.text(BOARD)).toBe(
        boardWith(sentId(session, 0), sentId(session, 1)),
      );
      expect(pendingStates()).toEqual(["saved", "saved"]);
    },
  );

  it("saves from the second tile's old page after the first was served the new file", async () => {
    const [first, second] = await open();
    await commentAndSave(session, first, 0, "one");
    await first.show(BOARD);

    await commentAndSave(session, second, 1, "two");

    expect(first.files.text(BOARD)).toBe(
      boardWith(sentId(session, 0), sentId(session, 1)),
    );
    expect(pendingStates()).toEqual(["saved", "saved"]);
  });

  /** The second tile comments on the element the first one's id is on. */
  async function commentOnTheSameElement(putBack: boolean) {
    const [first, second] = await open();
    await commentAndSave(session, first, 0, "one");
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

    await commentAndSave(session, second, 0, "again");

    expect(second.files.text(BOARD)).toBe(boardWith(sentId(session, 1), null));
    expect(pendingStates()).toEqual(["saved", "page-changed", "saved"]);
  });

  it("asks for a new pick of the same element, and sends it under the first id once the new file is on screen", async () => {
    const second = await commentOnTheSameElement(false);
    await second.show(BOARD);
    await second.serveReplacement(BOARD);

    await commentAndSave(session, second, 0, "again");

    expect(sentId(session, 1)).toBe(sentId(session, 0));
    expect(elementAnchor(session.sends[1]).insert).toBeUndefined();
    expect(second.files.text(BOARD)).toBe(boardWith(sentId(session, 0), null));
    expect(pendingStates()).toEqual(["saved", "page-changed", "saved"]);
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

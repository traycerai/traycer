// The reader's retype of a text on a live board, for the suites that drive it.
import { fireEvent, screen } from "@testing-library/react";
import { expect } from "vitest";
import type { EpicEditArtboardResponse } from "@traycer/protocol/host/epic/artboard-edit";
import { createDeferred } from "@/components/comments/__tests__/comment-submit-test-support";
import { iframesIn } from "@/components/sandbox/__tests__/served-page-test-support";
import type { CommentSession } from "@/lib/comments/__tests__/pending-comment-test-support";
import { BOARD, type LiveBoards } from "./live-board-test-support";

/** `BOARD_HTML` with an id on its first element. */
export const BOARD_WITH_ID =
  '<main><p data-tid="first">One</p><p>Two</p></main>';

/** The field whose text is `value`, once the board's text has been read. */
export async function fieldOf(
  boards: LiveBoards,
  value: string,
): Promise<HTMLElement> {
  await boards.until(() =>
    expect(screen.getByDisplayValue(value)).toBeDefined(),
  );
  return screen.getByDisplayValue(value);
}

/** Double-clicks an element, types `after` over `before` and presses Enter. */
export async function retype(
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

export const fields = () =>
  screen.queryAllByRole("textbox", { name: "Edit element text" });

/** A retype the computer has answered, which closes its field. */
export async function retypeSaved(
  boards: LiveBoards,
  index: number,
  before: string,
  after: string,
): Promise<void> {
  await retype(boards, index, before, after);
  await boards.until(() => expect(fields()).toEqual([]));
}

/** The computer saves and answers each edit only when the test lets it. */
export function holdEdits(
  session: CommentSession,
  boards: LiveBoards,
): Array<() => Promise<void>> {
  const held: Array<() => Promise<void>> = [];
  session.editAnswer = (request) => {
    const answer = createDeferred<EpicEditArtboardResponse>();
    held.push(async () => answer.resolve(await boards.files.edit(request)));
    return answer.promise;
  };
  return held;
}

export function boardElement(): Element {
  const board = document.querySelector(`[data-board="${BOARD}"]`);
  if (board === null) throw new Error("no board");
  return board;
}

export const boardFrames = (): HTMLIFrameElement[] => iframesIn(boardElement());

export const pageTexts = (boards: LiveBoards): string[] =>
  boards.page(BOARD).elements.map(({ text }) => text);

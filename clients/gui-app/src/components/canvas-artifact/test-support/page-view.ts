import type { CanvasCommentView } from "../canvas-frame-registry";

/** What an html artifact says of its page, which lies on no canvas. */
export function pageView(extra: Partial<CanvasCommentView>): CanvasCommentView {
  return {
    tool: "select",
    play: false,
    playedBoard: null,
    commenting: false,
    setCommenting: () => undefined,
    outlinesSelection: true,
    order: [],
    drawn: { pages: [], boards: [] },
    sourceForBoard: () => null,
    revealBoard: () => true,
    notePages: new Map(),
    placedBoards: new Map(),
    placedOn: () => ({ notes: new Map(), boards: new Map() }),
    revealCanvasPin: () => true,
    page: null,
    clearNodeSelection: () => undefined,
    ...extra,
  };
}

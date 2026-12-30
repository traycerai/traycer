import { create } from "zustand";
import { followInsertedIds } from "@/lib/comments/board-file-order";
import type {
  CanvasElement,
  CanvasTextSelection,
} from "@/lib/sandbox/canvas-bridge";

export interface CanvasSelection {
  readonly artifactId: string;
  readonly boardPath: string;
  readonly page: string | null;
  /** Hash of the bytes that produced the marker, frozen when the frame answers. */
  readonly servedSha256: string;
  readonly element: CanvasElement;
  readonly textRange: CanvasTextSelection | null;
}

export function sameCanvasElement(a: CanvasElement, b: CanvasElement): boolean {
  if (a.tid !== null && b.tid !== null) return a.tid === b.tid;
  if (a.marker !== null || b.marker !== null) return a.marker === b.marker;
  return a.selector === b.selector;
}

export function isCanvasBoardRoot(element: CanvasElement | null): boolean {
  return (
    element === null || element.tagName === "html" || element.tagName === "body"
  );
}

interface CanvasSelectionState {
  readonly selection: CanvasSelection | null;
  readonly selectionOwner: symbol | null;
  readonly generation: number;
  /** How many elements a person has picked, each counted from the press on. */
  readonly picks: number;
  /**
   * How many of them began with a tap on a board, in any view. The page of an
   * html artifact takes its own presses and reports the pick, which is no tap.
   */
  readonly taps: number;
  readonly pendingPick: {
    readonly owner: symbol;
    readonly artifactId: string;
    readonly boardPath: string;
  } | null;
  /**
   * A window screenshot of the selection is being taken. The crop is cut from
   * the app window itself, so everything the overlay paints over the board
   * (outline, action bar) would end up in it; while this is set, the overlay
   * paints none of it.
   */
  readonly capturing: boolean;
  readonly setCapturing: (capturing: boolean) => void;
  readonly countTap: () => void;
  readonly beginPick: (
    owner: symbol,
    artifactId: string,
    boardPath: string,
  ) => number;
  readonly completePick: (
    owner: symbol,
    generation: number,
    selection: CanvasSelection | null,
  ) => void;
  readonly retire: (owner: symbol, boardPath: string | null) => void;
  readonly select: (selection: CanvasSelection) => void;
  /** Selects what the comment open in `owner`'s view is on, as no person's pick. */
  readonly selectCommented: (owner: symbol, selection: CanvasSelection) => void;
  /** Selects what a person picked without a press the page has to answer. */
  readonly pick: (selection: CanvasSelection) => void;
  /** The same pick, on a newer revision. Does nothing once it has changed. */
  readonly replace: (selection: CanvasSelection, next: CanvasSelection) => void;
  readonly clear: () => void;
  readonly setTextRange: (
    artifactId: string,
    boardPath: string,
    range: CanvasTextSelection | null,
  ) => void;
  readonly updateElement: (
    artifactId: string,
    boardPath: string,
    marker: number | null,
    element: CanvasElement,
  ) => void;
  readonly updateTid: (
    artifactId: string,
    boardPath: string,
    marker: number | null,
    tid: string,
  ) => void;
  /** Takes an id the file never got off the selected element. */
  readonly dropTid: (tid: string) => void;
}

/** Window-local selection, never written to the artifact or sent to an agent. */
export const useCanvasSelectionStore = create<CanvasSelectionState>(
  (set, get) => ({
    selection: null,
    selectionOwner: null,
    generation: 0,
    picks: 0,
    taps: 0,
    pendingPick: null,
    capturing: false,
    setCapturing: (capturing) => set({ capturing }),
    countTap: () => set({ taps: get().taps + 1 }),
    beginPick: (owner, artifactId, boardPath) => {
      const generation = get().generation + 1;
      set({
        generation,
        picks: get().picks + 1,
        pendingPick: { owner, artifactId, boardPath },
      });
      return generation;
    },
    completePick: (owner, generation, selection) =>
      set((state) => {
        if (
          state.generation !== generation ||
          state.pendingPick?.owner !== owner
        )
          return state;
        return {
          selection,
          selectionOwner: selection === null ? null : owner,
          pendingPick: null,
        };
      }),
    retire: (owner, boardPath) =>
      set((state) => {
        const retiresPick =
          state.pendingPick?.owner === owner &&
          (boardPath === null || state.pendingPick.boardPath === boardPath);
        const retiresSelection =
          state.selectionOwner === owner &&
          (boardPath === null || state.selection?.boardPath === boardPath);
        if (!retiresPick && !retiresSelection) return state;
        return {
          generation: retiresPick ? state.generation + 1 : state.generation,
          pendingPick: retiresPick ? null : state.pendingPick,
          selection: retiresSelection ? null : state.selection,
          selectionOwner: retiresSelection ? null : state.selectionOwner,
        };
      }),
    select: (selection) =>
      set((state) => ({
        selection,
        selectionOwner:
          state.selection?.artifactId === selection.artifactId &&
          state.selection.boardPath === selection.boardPath
            ? state.selectionOwner
            : null,
        generation: state.generation + 1,
        pendingPick: null,
      })),
    selectCommented: (selectionOwner, selection) =>
      set((state) => ({
        selection,
        selectionOwner,
        generation: state.generation + 1,
        pendingPick: null,
      })),
    pick: (selection) => {
      set({ picks: get().picks + 1 });
      get().select(selection);
    },
    replace: (selection, next) =>
      set((state) =>
        state.selection === selection ? { selection: next } : state,
      ),
    clear: () =>
      set((state) => ({
        selection: null,
        selectionOwner: null,
        pendingPick: null,
        generation: state.generation + 1,
      })),
    setTextRange: (artifactId, boardPath, range) =>
      set((state) => {
        const current = state.selection;
        if (
          current === null ||
          current.artifactId !== artifactId ||
          current.boardPath !== boardPath ||
          (range !== null && !sameCanvasElement(current.element, range.element))
        )
          return state;
        return {
          selection: {
            ...current,
            textRange:
              range === null || range.quote.length === 0 ? null : range,
          },
        };
      }),
    updateElement: (artifactId, boardPath, marker, element) =>
      set((state) => {
        const current = state.selection;
        if (
          current === null ||
          current.artifactId !== artifactId ||
          current.boardPath !== boardPath ||
          current.element.marker !== marker ||
          !sameCanvasElement(current.element, element)
        )
          return state;
        return { selection: { ...current, element } };
      }),
    updateTid: (artifactId, boardPath, marker, tid) =>
      set((state) => {
        const current = state.selection;
        if (
          current === null ||
          current.artifactId !== artifactId ||
          current.boardPath !== boardPath ||
          current.element.marker !== marker ||
          marker === null
        )
          return state;
        return {
          selection: { ...current, element: { ...current.element, tid } },
        };
      }),
    dropTid: (tid) =>
      set((state) => {
        const current = state.selection;
        if (current?.element.tid !== tid) return state;
        return {
          selection: { ...current, element: { ...current.element, tid: null } },
        };
      }),
  }),
);

/** Hears each element a person picks, and none the app selects by itself. */
export function subscribeToCanvasPicks(listener: () => void): () => void {
  return useCanvasSelectionStore.subscribe((state, previous) => {
    if (state.picks !== previous.picks) listener();
  });
}

/** Whether `target` is still what is selected, also where an id moved it. */
export function isSelectedOnCanvas(target: CanvasSelection): boolean {
  const { selection } = useCanvasSelectionStore.getState();
  if (
    selection?.artifactId !== target.artifactId ||
    selection.boardPath !== target.boardPath
  )
    return false;
  const moved = followInsertedIds(target, selection.servedSha256);
  return moved !== null && sameCanvasElement(selection.element, moved.element);
}

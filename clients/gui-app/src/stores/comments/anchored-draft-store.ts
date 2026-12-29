import type { CreateCommentThreadVariables } from "@/hooks/comments/use-comment-thread-mutations";
import type { JsonContent } from "@traycer/protocol/common/registry";
import { create } from "zustand";
import type { CanvasSelection } from "@/components/canvas-artifact/canvas-selection-store";
import type { CanvasBox } from "@/lib/sandbox/canvas-bridge";

export type AnchoredDraftAnchor =
  | { readonly kind: "artifact" }
  | {
      readonly kind: "canvas-point";
      readonly page: string;
      readonly x: number;
      readonly y: number;
      readonly label: string;
      /** The drawn item the comment is on, if any. */
      readonly noteId?: string;
    }
  | {
      readonly kind: "element";
      readonly artboard: string;
      readonly elementId: string | null;
      readonly label: string;
    }
  | {
      readonly kind: "text";
      readonly artboard: string;
      readonly elementId: string | null;
      readonly label: string;
      readonly startOffset: number;
      readonly endOffset: number;
    };

export interface AnchoredDraftOwner {
  readonly tileId: string;
  /** A chat tile can show the same artifact in several tool-call cards. */
  readonly commentCardId?: string;
}

export interface AnchoredCommentDraft extends AnchoredDraftOwner {
  readonly draftId: string;
  readonly artifactId: string;
  readonly artifactType: "html" | "canvas" | "file";
  readonly anchor: AnchoredDraftAnchor;
  readonly quotedText: string;
  /**
   * What was pressed, as the surface the comment is on measures it: in its
   * page's frame, on the canvas, or for a document in the window.
   */
  readonly rect: CanvasBox;
  /** Frozen source identity for the first-comment id insertion. */
  readonly selection: CanvasSelection | null;
  readonly retargeted: boolean;
  readonly generatedText?: boolean;
  readonly submitting?: boolean;
  /** Each wording sent whose answer never came, so that it may be saved. */
  readonly submissions?: readonly CreateCommentThreadVariables[];
  /** The id written into the page for this comment, not yet its anchor. */
  readonly insertedId?: string;
  /**
   * Set once its element can no longer be told on its own page, wherever the
   * reader is: the next one picked there takes the text. By whom: what its page
   * said that page can take back, and a save that was refused stands.
   */
  readonly elementLost?: "page" | "save";
  readonly content?: JsonContent;
}

export function ownsAnchoredDraft(
  draft: AnchoredCommentDraft | undefined,
  owner: AnchoredDraftOwner,
): draft is AnchoredCommentDraft {
  return (
    draft?.tileId === owner.tileId &&
    draft.commentCardId === owner.commentCardId
  );
}

interface AnchoredDraftState {
  readonly byEpicId: Readonly<Record<string, AnchoredCommentDraft | undefined>>;
  readonly setDraft: (epicId: string, draft: AnchoredCommentDraft) => void;
  readonly updateDraft: (
    epicId: string,
    draftId: string,
    patch: Partial<AnchoredCommentDraft>,
  ) => void;
  readonly clearDraft: (epicId: string, draftId: string) => void;
  readonly clearDrafts: () => void;
}
/** What the box showing a task's open draft does when asked from outside it. */
interface OpenDraftBox {
  readonly draftId: string;
  /** Closes the box, asking before it drops typed text. False if it stays. */
  readonly discard: () => boolean;
  /** Takes the keyboard, with the caret where it was. */
  readonly focus: () => void;
}
const openDraftBoxes = new Map<string, OpenDraftBox>();

/** Lets a box answer for the task's open draft. Returns the release. */
export function registerOpenDraftBox(
  epicId: string,
  box: OpenDraftBox,
): () => void {
  openDraftBoxes.set(epicId, box);
  return () => {
    if (openDraftBoxes.get(epicId) === box) openDraftBoxes.delete(epicId);
  };
}

/**
 * Gives the keyboard back to the open draft's box, for a press that leaves the
 * box open: a press on a canvas takes the keyboard to the canvas.
 */
export function focusOpenDraft(epicId: string): void {
  const current = useAnchoredDraftStore.getState().byEpicId[epicId];
  const box = openDraftBoxes.get(epicId);
  if (box !== undefined && box.draftId === current?.draftId) box.focus();
}

/**
 * What to ask before a draft ends, or `null` with nothing to lose. A draft with
 * a save whose answer never came never ends without the person being asked, not
 * even with its box empty. That guards a discard: a comment saved, or its words
 * sent to a bot, completes the draft. With their yes its keys go too, and a
 * comment typed afterwards is a new one.
 */
function questionBeforeEnd({
  submitting,
  submissions,
  content,
}: AnchoredCommentDraft): string | null {
  if (submitting === true)
    return "This comment is still being sent. Close anyway? It may be lost.";
  if (submissions !== undefined)
    return "This comment may not have been saved. Discard it anyway?";
  return content === undefined
    ? null
    : "Discard this comment draft? Unsaved text will be lost.";
}

/**
 * The tile that holds the task's draft, if that has something to lose. It lasts
 * as long as the tile is open, on screen or not, and goes with it.
 */
export function tileWithDraftToLose(epicId: string): string | null {
  const draft = useAnchoredDraftStore.getState().byEpicId[epicId];
  return draft === undefined || questionBeforeEnd(draft) === null
    ? null
    : draft.tileId;
}

/** Whether the task's draft may end: asks the person if it has something to lose. */
export function mayEndDraft(epicId: string): boolean {
  const draft = useAnchoredDraftStore.getState().byEpicId[epicId];
  const question = draft === undefined ? null : questionBeforeEnd(draft);
  return question === null || window.confirm(question);
}

/**
 * Whether an opener may go ahead in the task, which holds one draft.
 *
 * A draft that is posting holds the task until it settles, whoever asks: its
 * box's own discard refuses only while a request is in flight, not between the
 * steps of a submission. An opener that keeps the open draft (the same element
 * picked again) goes ahead. Any other goes first through the open draft's own
 * discard, which asks if it has something to lose. Neither a pick inside a page
 * nor a draft out of sight (a card lowered under it, a pane in the background)
 * meets the box's question on a press outside it, so without this the draft
 * would be replaced without a word. While its box is unmounted, the draft
 * record holds any typed text.
 */
export function yieldOpenDraft(
  epicId: string,
  keepsOpenDraft: boolean,
): boolean {
  const current = useAnchoredDraftStore.getState().byEpicId[epicId];
  if (current === undefined) return true;
  if (current.submitting === true) return false;
  if (keepsOpenDraft) return true;
  const box = openDraftBoxes.get(epicId);
  if (box?.draftId === current.draftId) return box.discard();
  return mayEndDraft(epicId);
}

const draftTurns = new Map<string, symbol>();

/**
 * Takes the task's turn to open a draft, for an opener that waits for its page
 * between the press and the box. The answer tells whether the turn still
 * holds: it ends as soon as anything else in the task, in whichever view, asks
 * for a draft or opens one, so a late answer never replaces a newer box.
 */
export function takeDraftTurn(epicId: string): () => boolean {
  const turn = Symbol("draft turn");
  draftTurns.set(epicId, turn);
  return () => draftTurns.get(epicId) === turn;
}

export const useAnchoredDraftStore = create<AnchoredDraftState>((set) => ({
  byEpicId: {},
  setDraft: (epicId, draft) => {
    takeDraftTurn(epicId);
    set((state) => ({ byEpicId: { ...state.byEpicId, [epicId]: draft } }));
  },
  updateDraft: (epicId, draftId, patch) =>
    set((state) => {
      const current = state.byEpicId[epicId];
      if (current?.draftId !== draftId) return state;
      return {
        byEpicId: {
          ...state.byEpicId,
          [epicId]: { ...current, ...patch, draftId },
        },
      };
    }),
  clearDrafts: () => {
    openDraftBoxes.clear();
    draftTurns.clear();
    set({ byEpicId: {} });
  },
  clearDraft: (epicId, draftId) =>
    set((state) => {
      if (state.byEpicId[epicId]?.draftId !== draftId) return state;
      const next = { ...state.byEpicId };
      delete next[epicId];
      return { byEpicId: next };
    }),
}));

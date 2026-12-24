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
  readonly rect: CanvasBox;
  /** Frozen source identity for the first-comment id insertion. */
  readonly selection: CanvasSelection | null;
  readonly retargeted: boolean;
  readonly generatedText?: boolean;
  readonly submitting?: boolean;
  readonly submission?: CreateCommentThreadVariables;
  /** The id written into the page for this comment, not yet its anchor. */
  readonly insertedId?: string;
  /** The page no longer has the element: the next one picked takes the text. */
  readonly selectAgain?: boolean;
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
const openDraftDiscards = new Map<
  string,
  { readonly draftId: string; readonly discard: () => boolean }
>();

/**
 * Lets the box showing a task's open draft answer for it when another view
 * starts a comment, with the box's own discard. Returns the release.
 */
export function registerOpenDraftDiscard(
  epicId: string,
  draftId: string,
  discard: () => boolean,
): () => void {
  const entry = { draftId, discard };
  openDraftDiscards.set(epicId, entry);
  return () => {
    if (openDraftDiscards.get(epicId) === entry)
      openDraftDiscards.delete(epicId);
  };
}

/**
 * Whether an opener may go ahead in the task, which holds one draft.
 *
 * A draft that is posting holds the task until it settles, whoever asks: its
 * box's own discard refuses only while a request is in flight, not between the
 * steps of a submission. An opener that keeps the open draft (the same element
 * picked again) goes ahead. Any other goes first through the open draft's own
 * discard, which asks before dropping typed text. Neither a pick inside a page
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
  const entry = openDraftDiscards.get(epicId);
  if (entry?.draftId === current.draftId) return entry.discard();
  return (
    current.content === undefined ||
    window.confirm("Discard this comment draft? Unsaved text will be lost.")
  );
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
    openDraftDiscards.clear();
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

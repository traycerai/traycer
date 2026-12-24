import { create } from "zustand";

/** A mounted canvas or page on screen, and whether a pending comment shows there. */
interface PendingCommentSurface {
  readonly threadId: string;
  readonly surfaceId: string;
  readonly shown: boolean;
}

interface PendingCommentSightState {
  /** One entry for each card mounted in a view tab's comments panel. */
  readonly cards: readonly string[];
  /** Oldest first. */
  readonly surfaces: readonly PendingCommentSurface[];
}

const usePendingCommentSightStore = create<PendingCommentSightState>(() => ({
  cards: [],
  surfaces: [],
}));

function cardKey(viewTabId: string, threadId: string): string {
  return JSON.stringify([viewTabId, threadId]);
}

/** Files a pending comment's card while a view tab's comments panel has it. */
export function listPendingComment(
  viewTabId: string,
  threadId: string,
): () => void {
  const key = cardKey(viewTabId, threadId);
  usePendingCommentSightStore.setState(({ cards }) => ({
    cards: [...cards, key],
  }));
  return () =>
    usePendingCommentSightStore.setState(({ cards }) => ({
      cards: cards.toSpliced(cards.indexOf(key), 1),
    }));
}

/**
 * Whether the view tab's comments panel has the pending comment's card. A
 * collapsed sidebar keeps its panel mounted, so there the card is in it unseen.
 */
export function usePendingCommentListed(
  viewTabId: string,
  threadId: string,
): boolean {
  return usePendingCommentSightStore(({ cards }) =>
    cards.includes(cardKey(viewTabId, threadId)),
  );
}

/** Files what a surface shows of a pending comment while it is on screen. */
export function filePendingCommentSurface(
  surface: PendingCommentSurface,
): () => void {
  usePendingCommentSightStore.setState(({ surfaces }) => ({
    surfaces: [...surfaces, surface],
  }));
  return () =>
    usePendingCommentSightStore.setState(({ surfaces }) => ({
      surfaces: surfaces.filter((candidate) => candidate !== surface),
    }));
}

/**
 * Whether the comment shows on none of the surfaces on screen, and this is the
 * one of them that says so.
 */
export function useSpeaksForHiddenComment(
  threadId: string,
  surfaceId: string,
): boolean {
  return usePendingCommentSightStore(({ surfaces }) => {
    const own = surfaces.filter((surface) => surface.threadId === threadId);
    return (
      own.at(0)?.surfaceId === surfaceId && own.every(({ shown }) => !shown)
    );
  });
}

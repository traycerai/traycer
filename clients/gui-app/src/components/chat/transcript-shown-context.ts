import { createContext } from "react";

/**
 * Told when a transcript's list mounts with rows and when it shows them,
 * where something else draws in the transcript's place until then; `null`
 * elsewhere. The list holds its rows unseen until it is shown: once it holds
 * them at the sizes they are drawn at, which it can reach a frame after its
 * own first layout. Readers follow `isShown` through `subscribe`, so the
 * list and what stands in for it swap in one commit.
 */
export interface TranscriptShownListener {
  readonly mounted: () => void;
  readonly shown: () => void;
  readonly isShown: () => boolean;
  readonly subscribe: (listener: () => void) => () => void;
}

export const TranscriptShownContext =
  createContext<TranscriptShownListener | null>(null);

import { createContext } from "react";

/**
 * Told when a transcript's list mounts with rows and when it first shows
 * them: the list holds its rows unpainted until its first layout. `null`
 * where nothing draws in the transcript's place until then.
 */
export interface TranscriptShownListener {
  readonly mounted: () => void;
  readonly shown: () => void;
}

export const TranscriptShownContext =
  createContext<TranscriptShownListener | null>(null);

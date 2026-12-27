import { createContext, useContext } from "react";
import type { ArtifactIndexSession } from "./artifact-index-session";

/**
 * The open task's index lane session, or `null` where the task is not read
 * through the index lane (its serving computer does not serve it, or no task
 * is open). A reader under `null` reads nothing from the sparse store.
 */
export const ArtifactIndexSessionContext =
  createContext<ArtifactIndexSession | null>(null);

export function useArtifactIndexSession(): ArtifactIndexSession | null {
  return useContext(ArtifactIndexSessionContext);
}

/** The tab's index lane awaits its first standing for its selected task. */
export const ArtifactIndexAcquiringContext = createContext(false);

/** For drawing already confirmed rows while the active session is withheld. */
export const ArtifactIndexDisplaySessionContext =
  createContext<ArtifactIndexSession | null>(null);

export function useArtifactIndexDisplaySession(): ArtifactIndexSession | null {
  const retained = useContext(ArtifactIndexDisplaySessionContext);
  return useArtifactIndexSession() ?? retained;
}

/**
 * What a non-desktop surface changes about the artifact tree, the artifact
 * tree's counterpart of `ChatTreeSurface`.
 *
 * `null` - what the desktop column provides by not providing anything - keeps
 * the tree as it always was: a tap opens the artifact and nothing else, and the
 * row's controls wait for hover.
 */
import { createContext, use } from "react";

export interface ArtifactTreeSurface {
  /**
   * Runs after a row's tap has opened its artifact: the phone's drawer closes
   * here, so the artifact takes the screen even when it was already in front.
   */
  readonly onRowActivated: () => void;
  /**
   * Rows are finger-sized and show the controls that otherwise wait for hover:
   * touch has no hover to reveal them with. The "…" alone is not drawn: a long
   * press on the row opens its menu.
   */
  readonly revealRowControls: boolean;
}

export const ArtifactTreeSurfaceContext =
  createContext<ArtifactTreeSurface | null>(null);

export function useArtifactTreeSurface(): ArtifactTreeSurface | null {
  return use(ArtifactTreeSurfaceContext);
}

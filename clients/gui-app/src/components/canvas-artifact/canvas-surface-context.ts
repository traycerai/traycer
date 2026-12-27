import { createContext, type ReactNode } from "react";
import type { CollabUser } from "@/editor-core/awareness/derive-collab-user";
import type {
  ArtifactOutsideReferenceResolver,
  ArtifactReadSpan,
} from "@/lib/sandbox/artifact-serving";
import type { CanvasFrameEvents } from "./canvas-frame";
import type { CanvasLayoutStorePort } from "./canvas-layout-store";
export interface CanvasArtifactFixture {
  readonly store: CanvasLayoutStorePort;
  readonly user: CollabUser;
  readonly treePath: string;
  readonly readSpan: ArtifactReadSpan;
  readonly resolveOutsideReference: ArtifactOutsideReferenceResolver;
}
export const FixtureContext = createContext<CanvasArtifactFixture | null>(null);
/** Dev proof and tests bind the same editor without acquiring a live task lease. */
export const CanvasArtifactFixtureProvider = FixtureContext.Provider;
/** The frame-message track can install board link, error and hit-test handlers. */
export const CanvasFrameEventsContext = createContext<CanvasFrameEvents | null>(
  null,
);
/**
 * The tile's Share button, for the canvas's own controls. Apart from the frame
 * events, whose every new value draws the boards again.
 */
export const CanvasShareButtonContext = createContext<ReactNode>(null);

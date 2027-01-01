import { create } from "zustand";
import type { ReadArtifactTitle } from "@/lib/notifications/artifact-title-reader";

/**
 * How artifact titles are read, for surfaces outside the host runtime: toasts
 * are drawn beside it and have no host client. `ArtifactTitleReaderBridge`
 * publishes it. `read` is null while no peer can answer.
 */
export const useArtifactTitleReaderStore = create<{
  readonly viewerUserId: string;
  readonly read: ReadArtifactTitle | null;
}>(() => ({ viewerUserId: "", read: null }));

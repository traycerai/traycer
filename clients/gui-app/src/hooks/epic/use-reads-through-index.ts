import { useState } from "react";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { artifactsAwaitIndex } from "@/lib/registries/artifact-index-seam";
import { useArtifactIndexDisplaySession } from "@/stores/epics/artifact-index/artifact-index-session-context";
import type { OpenEpicState } from "@/stores/epics/open-epic/store";

/**
 * Whether what is drawn of the open task's artifacts comes from its index.
 * While it is not known yet how the task is read, as when it moves between
 * Traycer cloud and a computer, a mounted reader stays on the way it last
 * knew. One that knew none waits for the index: the task's records hold no
 * artifacts then, and what is drawn from them would read as gone.
 */
export function useReadsThroughIndex(): boolean {
  const hasSession = useArtifactIndexDisplaySession() !== null;
  const awaitsIndex = useMaybeEpicStore(artifactsAwaitIndex, false);
  const modeUnknown = useMaybeEpicStore(recordModeUnknown, false);
  const [known, setKnown] = useState<boolean | null>(null);
  const indexed = hasSession || awaitsIndex;
  if (!hasSession && awaitsIndex && modeUnknown) return known ?? indexed;
  if (known !== indexed) setKnown(indexed);
  return indexed;
}

function recordModeUnknown(state: OpenEpicState): boolean {
  return (
    state.artifactRecordMode === null &&
    state.artifactRecordDisplayMode === null
  );
}

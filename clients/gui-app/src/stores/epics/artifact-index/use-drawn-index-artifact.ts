import { useMemo } from "react";
import type { EpicIndexArtifact } from "@traycer/protocol/host/epic/index-subscribe";
import { useMaybeEpicStore } from "@/hooks/use-epic-store";
import { drawnIndexArtifact, NO_INDEX_WRITES } from "./index-write-overlay";

/**
 * A pinned artifact with this device's renames, status changes and moves in
 * flight drawn over it, for a title, a status pill or a chip. Never for a
 * decision: those read the pin itself.
 */
export function useDrawnIndexArtifact(
  artifact: EpicIndexArtifact | null,
): EpicIndexArtifact | null {
  const writes = useMaybeEpicStore(
    (state) => state.indexWrites,
    NO_INDEX_WRITES,
  );
  return useMemo(
    () => (artifact === null ? null : drawnIndexArtifact(artifact, writes)),
    [artifact, writes],
  );
}

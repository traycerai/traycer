import { useCallback, useSyncExternalStore } from "react";
import type { ArtifactRef } from "@traycer/protocol/host/epic/artifact-titles";
import { useRegisteredArtifactIndexSession } from "@/hooks/epic/use-registered-artifact-index-session";
import { useActiveEpicHandle } from "@/lib/commands/sources/open/use-active-epic-projection";
import { wholeListArtifactAnswer } from "@/lib/registries/artifact-index-seam";
import { getEpicSessionController } from "@/lib/registries/epic-session-controller";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import { readIndexArtifactPresence } from "@/stores/epics/artifact-index/artifact-index-record-evidence";
import { readPressedArtifact } from "@/stores/epics/artifact-index/artifact-index-record-rows";
import type { ArtifactIndexSession } from "@/stores/epics/artifact-index/artifact-index-session";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

/**
 * The artifact's title as its task has it, where that task is open and holds
 * the artifact anyway: null once it is deleted or without a title, undefined
 * while the task says nothing. Asks for nothing itself.
 */
export function useOpenTaskArtifactTitle({
  epicId,
  artifactId,
}: ArtifactRef): string | null | undefined {
  const handle = useActiveEpicHandle(epicId);
  const index = useRegisteredArtifactIndexSession(epicId);
  const subscribe = useCallback(
    (onChange: () => void) => {
      const stops = [
        handle?.store.subscribe(onChange),
        index?.store.subscribe(onChange),
        index?.pages?.store.subscribe(onChange),
      ];
      return () => {
        for (const stop of stops) stop?.();
      };
    },
    [handle, index],
  );
  return useSyncExternalStore(subscribe, () =>
    titleIn(handle, index, artifactId),
  );
}

/** {@link useOpenTaskArtifactTitle} read once, outside a render. */
export function readOpenTaskArtifactTitle({
  epicId,
  artifactId,
}: ArtifactRef): string | null | undefined {
  return titleIn(
    getOpenEpicRegistry().peek(epicId),
    getEpicSessionController().readArtifactIndexSession(epicId),
    artifactId,
  );
}

function titleIn(
  handle: OpenEpicStoreHandle | null,
  index: ArtifactIndexSession | null,
  artifactId: string,
): string | null | undefined {
  if (handle === null) return undefined;
  if (index !== null) {
    if (readIndexArtifactPresence(index, artifactId) === "deleted") return null;
    const row = readPressedArtifact(index, artifactId);
    return row === null ? undefined : namedTitle(row.title);
  }
  const state = handle.store.getState();
  switch (wholeListArtifactAnswer(state, artifactId)) {
    case "live":
      return namedTitle(state.artifacts.byId[artifactId].title);
    case "deleted":
      return null;
    case "unanswered":
      return undefined;
  }
}

function namedTitle(title: string): string | null {
  return title.trim() === "" ? null : title;
}

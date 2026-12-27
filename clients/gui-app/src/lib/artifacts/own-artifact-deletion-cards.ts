import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { projectionHasCurrentArtifactMembership } from "@/lib/registries/artifact-index-seam";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

interface ArtifactDeletionCards {
  readonly acknowledge: () => void;
  readonly release: () => void;
}

const NO_CARDS: ArtifactDeletionCards = {
  acknowledge() {},
  release() {},
};

/**
 * Hide the deletion card only on open occurrences this request is deleting.
 * The route sweep and Back still make their own record decisions.
 */
export function beginArtifactDeletionCards(
  tabId: string,
  artifactIds: readonly string[],
  wholeList: OpenEpicStoreHandle | null,
): ArtifactDeletionCards {
  const store = useEpicCanvasStore;
  const canvas = store.getState().canvasByTabId[tabId];
  if (canvas === undefined) return NO_CARDS;
  const wanted = new Set(artifactIds);
  const targets = Object.values(canvas.tilesByInstanceId).flatMap((tile) =>
    tile !== undefined && isEpicArtifactKind(tile.type) && wanted.has(tile.id)
      ? [tile]
      : [],
  );
  if (targets.length === 0) return NO_CARDS;

  const marker = Symbol();
  const before = wholeList?.store.getState().artifacts;
  let acknowledged = false;
  store.setState((state) => {
    const marks = new Map(state.ownArtifactDeletionTabs);
    for (const tile of targets) marks.set(tile.instanceId, marker);
    return { ownArtifactDeletionTabs: marks };
  });

  function retire(where: (artifactId: string) => boolean): void {
    store.setState((state) => {
      const marks = new Map(state.ownArtifactDeletionTabs);
      for (const tile of targets) {
        if (marks.get(tile.instanceId) === marker && where(tile.id))
          marks.delete(tile.instanceId);
      }
      return marks.size === state.ownArtifactDeletionTabs.size
        ? state
        : { ownArtifactDeletionTabs: marks };
    });
  }

  function updateWholeList(): void {
    const state = wholeList?.store.getState();
    if (state === undefined) return;
    if (
      state.writeSessionEnded ||
      state.accessLost ||
      state.epicDeleted !== null
    ) {
      retire(() => true);
      return;
    }
    const { artifacts } = state;
    if (
      acknowledged &&
      artifacts !== before &&
      projectionHasCurrentArtifactMembership(state)
    )
      retire((artifactId) => Object.hasOwn(artifacts.byId, artifactId));
  }

  // The list can receive a restore while a draft has taken the task off screen.
  const stopList = wholeList?.store.subscribe(updateWholeList);
  const stopCanvas = store.subscribe((state) => {
    if (
      targets.some(
        (tile) => state.ownArtifactDeletionTabs.get(tile.instanceId) === marker,
      )
    )
      return;
    stopList?.();
    stopCanvas();
  });

  return {
    acknowledge() {
      acknowledged = true;
      updateWholeList();
    },
    release: () => retire(() => true),
  };
}

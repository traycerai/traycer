import { isEpicArtifactKind } from "@/lib/artifacts/node-display";
import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import type { OpenEpicStoreHandle } from "@/stores/epics/open-epic/store";

interface ArtifactDeletionCards {
  readonly ownsOpenTile: (instanceId: string) => boolean;
  readonly acknowledge: () => readonly string[];
  readonly release: () => void;
}

/**
 * Hide the deletion card only on open occurrences this request is deleting.
 * Acknowledge returns the IDs that can still be marked as the viewer's removal.
 * A pending whole-list delete follows its IDs even after their tabs close.
 */
export function beginArtifactDeletionCards(
  tabId: string,
  artifactIds: readonly string[],
  wholeList: OpenEpicStoreHandle | null,
): ArtifactDeletionCards {
  const store = useEpicCanvasStore;
  const canvas = store.getState().canvasByTabId[tabId];
  const wanted = new Set(artifactIds);
  const targets = Object.values(canvas?.tilesByInstanceId ?? {}).flatMap(
    (tile) =>
      tile !== undefined && isEpicArtifactKind(tile.type) && wanted.has(tile.id)
        ? [tile]
        : [],
  );
  if (targets.length === 0 && wholeList === null) {
    return {
      ownsOpenTile: () => false,
      acknowledge: () => artifactIds,
      release() {},
    };
  }

  const marker = Symbol();
  const before = wholeList?.store.getState().artifacts;
  let acknowledged = false;
  const pendingRemovals = new Map<string, "deleted" | "restored">();
  if (targets.length > 0) {
    store.setState((state) => {
      const marks = new Map(state.ownArtifactDeletionTabs);
      for (const tile of targets) {
        const owners = marks.get(tile.instanceId) ?? [];
        marks.set(tile.instanceId, new Set([...owners, marker]));
      }
      return { ownArtifactDeletionTabs: marks };
    });
  }

  function retire(where: (artifactId: string) => boolean): void {
    if (targets.length === 0) return;
    store.setState((state) => {
      const marks = new Map(state.ownArtifactDeletionTabs);
      let changed = false;
      for (const tile of targets) {
        const owners = marks.get(tile.instanceId);
        if (owners?.has(marker) !== true || !where(tile.id)) continue;
        changed = true;
        if (owners.size === 1) {
          marks.delete(tile.instanceId);
        } else {
          const remaining = new Set(owners);
          remaining.delete(marker);
          marks.set(tile.instanceId, remaining);
        }
      }
      return changed ? { ownArtifactDeletionTabs: marks } : state;
    });
  }

  function release(): void {
    stopList?.();
    stopCanvas?.();
    retire(() => true);
  }

  const stopList = wholeList?.store.subscribe((state, previous) => {
    if (
      state.writeSessionEnded ||
      state.accessLost ||
      state.epicDeleted !== null
    ) {
      release();
      return;
    }
    const { artifacts, deletedArtifacts } = state;
    if (acknowledged) {
      if (artifacts !== previous.artifacts)
        retire((id) => Object.hasOwn(artifacts.byId, id));
      return;
    }
    if (
      artifacts === previous.artifacts &&
      deletedArtifacts === previous.deletedArtifacts
    )
      return;
    for (const id of wanted) {
      const removal = pendingRemovals.get(id);
      if (removal === "restored") continue;
      if (Object.hasOwn(artifacts.byId, id)) {
        if (removal === "deleted") pendingRemovals.set(id, "restored");
      } else if (
        Object.hasOwn(deletedArtifacts.byId, id) &&
        deletedArtifacts.byId[id] !== previous.deletedArtifacts.byId[id]
      ) {
        pendingRemovals.set(id, "deleted");
      }
    }
  });

  function stopWhenCardsClose(): void {
    const marks = store.getState().ownArtifactDeletionTabs;
    if (targets.some((tile) => marks.get(tile.instanceId)?.has(marker))) return;
    stopCanvas?.();
    if (acknowledged) stopList?.();
  }

  const stopCanvas =
    targets.length === 0 ? undefined : store.subscribe(stopWhenCardsClose);

  return {
    // Closing a tile clears its mark, including a tile Back can reopen
    // under the same instance ID.
    ownsOpenTile: (instanceId) =>
      store.getState().ownArtifactDeletionTabs.get(instanceId)?.has(marker) ===
      true,
    acknowledge() {
      acknowledged = true;
      const artifacts = wholeList?.store.getState().artifacts;
      if (artifacts !== undefined && artifacts !== before)
        retire((id) => Object.hasOwn(artifacts.byId, id));
      stopWhenCardsClose();
      return [...wanted].filter((id) => pendingRemovals.get(id) !== "restored");
    },
    release,
  };
}

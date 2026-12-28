import { useEpicCanvasStore } from "@/stores/epics/canvas/store";
import { findOpenArtifactInTab } from "@/stores/epics/canvas/canvas-selectors";

/**
 * One artifact open in two tabs: the tab a delete is confirmed from (the
 * acting tab) and another tab that holds its own instance of the same
 * artifact. A checked delete closes only the acting tab's instance.
 */
export interface TwoTabArtifactTiles {
  readonly actingTabId: string;
  readonly otherTabId: string;
  /** Opens `artifactIds` in both tabs, one instance per tab. */
  readonly open: (artifactIds: readonly string[]) => void;
  readonly stateOf: (artifactId: string) => ArtifactTileState;
  /**
   * Leaves `artifactId` as a closed preview a back or forward step could
   * reopen, in a tab of this task and in a tab of another task. Returns the
   * two tab ids.
   */
  readonly seedClosedPreviews: (artifactId: string) => {
    readonly sameTaskTabId: string;
    readonly otherTaskTabId: string;
  };
  /** Whether `tabId` still keeps a closed preview of `artifactId` to reopen. */
  readonly keepsClosedPreview: (tabId: string, artifactId: string) => boolean;
}

export interface ArtifactTileState {
  readonly openInActingTab: boolean;
  readonly openInOtherTab: boolean;
  /** Whether the acting tab keeps its closed instance's payload to reopen. */
  readonly actingPayloadRetained: boolean;
  /**
   * Whether any window-wide mark says the artifact was deleted here. None may:
   * a mark would also quiet the other tab's own reaction to the deletion.
   */
  readonly globalDeleteMark: boolean;
}

/** What each tab shows before anything is deleted. */
export const TILES_UNTOUCHED: ArtifactTileState = {
  openInActingTab: true,
  openInOtherTab: true,
  actingPayloadRetained: false,
  globalDeleteMark: false,
};

/** Delete closes the acting tab and leaves its preview for Back to check. */
export const TILES_AFTER_CHECKED_DELETE: ArtifactTileState = {
  openInActingTab: false,
  openInOtherTab: true,
  actingPayloadRetained: true,
  globalDeleteMark: false,
};

export function twoTabArtifactTiles(
  epicId: string,
  actingTabId: string,
  otherTabId: string,
): TwoTabArtifactTiles {
  const instanceIn = (tabId: string, artifactId: string): string =>
    `${tabId}-${artifactId}`;
  return {
    actingTabId,
    otherTabId,
    open: (artifactIds) => {
      const store = useEpicCanvasStore.getState();
      for (const tabId of [actingTabId, otherTabId]) {
        if (store.tabsById[tabId] === undefined) {
          store.openEpicTabWithId(tabId, epicId, tabId);
        }
      }
      for (const id of artifactIds) {
        for (const tabId of [actingTabId, otherTabId]) {
          store.openTileInTab(tabId, {
            id,
            instanceId: instanceIn(tabId, id),
            type: "spec",
            name: id,
            hostId: "host-tiles",
          });
        }
      }
    },
    seedClosedPreviews: (artifactId) => {
      const store = useEpicCanvasStore.getState();
      const sameTaskTabId = `${actingTabId}-closed-same-task`;
      const otherTaskTabId = `${actingTabId}-closed-other-task`;
      store.openEpicTabWithId(sameTaskTabId, epicId, sameTaskTabId);
      store.openEpicTabWithId(
        otherTaskTabId,
        `${epicId}-elsewhere`,
        otherTaskTabId,
      );
      for (const tabId of [sameTaskTabId, otherTaskTabId]) {
        store.openTileInTab(tabId, {
          id: artifactId,
          instanceId: instanceIn(tabId, artifactId),
          type: "spec",
          name: artifactId,
          hostId: "host-tiles",
        });
        const placed = findOpenArtifactInTab(tabId, artifactId);
        if (placed === null) throw new Error("the tile did not open");
        store.closeCanvasTab(tabId, placed.paneId, placed.instanceId);
      }
      return { sameTaskTabId, otherTaskTabId };
    },
    keepsClosedPreview: (tabId, artifactId) =>
      useEpicCanvasStore.getState().closedTilePayloadsByTabId[tabId]?.[
        instanceIn(tabId, artifactId)
      ] !== undefined,
    stateOf: (artifactId) => ({
      openInActingTab: findOpenArtifactInTab(actingTabId, artifactId) !== null,
      openInOtherTab: findOpenArtifactInTab(otherTabId, artifactId) !== null,
      globalDeleteMark: hasGlobalDeleteMark(artifactId),
      actingPayloadRetained:
        useEpicCanvasStore.getState().closedTilePayloadsByTabId[actingTabId]?.[
          instanceIn(actingTabId, artifactId)
        ] !== undefined,
    }),
  };
}

function hasGlobalDeleteMark(artifactId: string): boolean {
  const marks: unknown = Reflect.get(
    useEpicCanvasStore.getState(),
    "selfDeletedArtifactIds",
  );
  return marks instanceof Set && marks.has(artifactId);
}

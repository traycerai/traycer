/**
 * The task panel fixture page's probe (`window.__taskPanelProbe`), declared
 * once for every spec that drives that page.
 */
export interface TileSnapshot {
  readonly viewTabId: string;
  readonly instanceId: string;
  readonly type: string;
  readonly id: string;
}

export interface TaskPanelProbe {
  readonly ready: true;
  readonly addThreadWorker: () => void;
  /** Switches the visible left-rail panel. */
  readonly showPanel: (panelId: string) => void;
  /** Reverses the left-rail panel order. */
  readonly reverseRail: () => void;
  /** Number of times the fixture drawer close callback ran. */
  readonly closeCount: () => number;
  /** Reopens the fixture drawer after a row closes it. */
  readonly reopenDrawer: () => void;
  /** Tiles held by canvases in any view tab, as `type:id`. */
  readonly openedTiles: () => ReadonlyArray<string>;
  /** Tile identities held by the task panel's target view tab. */
  readonly targetTiles: () => ReadonlyArray<TileSnapshot>;
  /** Tile identity active in the target view tab's active pane. */
  readonly activeTile: () => TileSnapshot | null;
  /** The fixture's task view-tab ID. */
  readonly viewTabId: () => string;
}

declare global {
  interface Window {
    __taskPanelProbe?: TaskPanelProbe;
  }
}

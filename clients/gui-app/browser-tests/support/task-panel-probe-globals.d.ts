/**
 * The task panel fixture page's probe (`window.__taskPanelProbe`), declared
 * once for every spec that drives that page.
 */
export interface TaskPanelProbe {
  readonly ready: true;
  readonly showPanel: (panelId: string) => void;
  readonly reverseRail: () => void;
  readonly closeCount: () => number;
  readonly reopenDrawer: () => void;
  /** The tiles the task's canvas holds, as `type:id`. */
  readonly openedTiles: () => ReadonlyArray<string>;
}

declare global {
  interface Window {
    __taskPanelProbe?: TaskPanelProbe;
  }
}

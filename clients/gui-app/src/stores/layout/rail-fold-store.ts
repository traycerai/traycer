import { create } from "zustand";

/**
 * The rails this window folds for room, while its panes would be too narrow
 * beside them (`fitDesktopPanes`). Never persisted and never shared with
 * another window: it is an answer about this window's width, not a choice, and
 * what the person chose stands underneath it untouched.
 *
 * `reopened` is the person's own answer: a rail they open, or give a width,
 * stays open until there has been room for it once more. It is kept where
 * nothing is folded too, so the next fit cannot close what was just opened.
 */
export interface PanelFold {
  /**
   * The least width the panel had open, or `null` while nothing folds it.
   * Folded, its icons no longer say how much room they need, and a panel that
   * looked narrower for it would open into too little.
   */
  readonly leastPx: number | null;
  readonly reopened: boolean;
}

export interface StripFold {
  /**
   * The tasks the strip was folded for, at their part of the width; none
   * while nothing folds it.
   */
  readonly heldBy: ReadonlyArray<{
    readonly tabId: string;
    readonly share: number;
  }>;
  readonly reopened: boolean;
}

interface RailFoldState {
  readonly strip: StripFold | null;
  readonly panels: Readonly<Record<string, PanelFold | undefined>>;
}

export const useRailFoldStore = create<RailFoldState>()(() => ({
  strip: null,
  panels: {},
}));

export function stripIsFolded(state: RailFoldState): boolean {
  return state.strip !== null && !state.strip.reopened;
}

export function panelIsFolded(state: RailFoldState, tabId: string): boolean {
  return state.panels[tabId]?.reopened === false;
}

/**
 * The person opened, widened or closed the task strip. Returns whether that
 * answered a fold, which leaves the choice they have saved as it is.
 */
export function steerStripFold(open: boolean): boolean {
  const heldBy = useRailFoldStore.getState().strip?.heldBy ?? [];
  const folds = heldBy.length > 0;
  useRailFoldStore.setState({
    strip: folds || open ? { heldBy, reopened: open } : null,
  });
  return folds;
}

/** {@link steerStripFold} for one task's panel. */
export function steerPanelFold(tabId: string, open: boolean): boolean {
  const { panels } = useRailFoldStore.getState();
  const leastPx = panels[tabId]?.leastPx ?? null;
  const folds = leastPx !== null;
  useRailFoldStore.setState({
    panels: {
      ...panels,
      [tabId]: folds || open ? { leastPx, reopened: open } : undefined,
    },
  });
  return folds;
}

/**
 * The sidebar's panels, as ids.
 *
 * Zero imports by design, for the same reason `lib/layout/region-id.ts` has
 * none: the layout model owns the rail's shape (`lib/layout/rail.ts`), the
 * panel store owns each panel's view state, and the sidebar components own the
 * panels themselves - so the vocabulary all three speak cannot sit inside any
 * one of them without making the other two depend on it.
 */

export const LEFT_PANEL_IDS = [
  "bots",
  "chats",
  "threads",
  "skills",
  "terminals",
  "browsers",
  "simulators",
  "artifacts",
  "git-diff",
  "pull-requests",
  "file-tree",
  "sharing",
  "comments",
] as const;

export type LeftPanelId = (typeof LEFT_PANEL_IDS)[number];

export function isLeftPanelId(value: unknown): value is LeftPanelId {
  return LEFT_PANEL_IDS.some((panelId) => panelId === value);
}

/**
 * The panels the rail draws: every one but the workers' tree, whose rows the
 * Bots panel draws under each bot. `chats` stays a panel id for the tree's
 * own view state (folds, search, selection), which the Bots panel reads.
 */
export type RailPanelId = Exclude<LeftPanelId, "chats">;

export function isRailPanelId(value: unknown): value is RailPanelId {
  return isLeftPanelId(value) && value !== "chats";
}

/**
 * Explicit show/hide the user chose. An absent entry means the panel follows
 * its own presence rule, which is what keeps the map sparse.
 */
export type PanelVisibilityOverrideById = Readonly<
  Partial<Record<RailPanelId, boolean>>
>;

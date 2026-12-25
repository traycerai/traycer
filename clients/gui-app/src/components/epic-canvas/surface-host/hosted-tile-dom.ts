/**
 * Dedicated physical DOM identity for hosted tile
 * surface records.
 *
 * Portal events follow the React tree, not the physical pane tree, so a
 * hosted record needs its own attributes rather than reusing
 * `[data-group-id]` - that attribute is the pane-geometry authority
 * (`lib/keybindings/tile-geometry.ts`), and duplicating it on a transformed
 * record would create a second, conflicting geometry source for spatial
 * keyboard navigation. Do not add `data-group-id` here.
 *
 * Wiring these attributes into the four broken lookup paths (chat keyboard
 * ownership, command-to-composer, route focus, deferred pane-activation
 * containment) is the "host-aware activation/focus resolution" the design
 * calls for - this module and `hosted-tile-resolver.ts`
 * are the infrastructure that wiring needs, not the wiring itself.
 */
import type { TabRef } from "@/stores/tabs/types";

export const HOSTED_TILE_INSTANCE_ID_ATTRIBUTE = "data-hosted-tile-instance-id";
export const HOSTED_TILE_PANE_ID_ATTRIBUTE = "data-hosted-canvas-pane-id";
export const HOSTED_TILE_VIEW_TAB_ID_ATTRIBUTE = "data-hosted-view-tab-id";
/**
 * The kind of the top-level tab the view tab id names. A canvas tile belongs
 * to an epic tab and a Start Page tile to its draft tab; the two id spaces are
 * not disjoint by construction, so the id alone does not name a tab.
 */
export const HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE = "data-hosted-view-tab-kind";

export type HostedTileViewTabKind = Extract<TabRef["kind"], "epic" | "draft">;

export const HOSTED_TILE_RECORD_SELECTOR = `[${HOSTED_TILE_INSTANCE_ID_ATTRIBUTE}]`;

/**
 * Whether `element` is in a hosted chat that is hidden, in either way a record
 * hides (`StableTileSurfaceHost`): one that rests leaves no trace in its
 * descendants' computed style. The record's own `aria-hidden` answers, not any
 * ancestor's, which a dialog sets on the whole app.
 */
export function inHiddenChatRecord(element: Element): boolean {
  return (
    element
      .closest(HOSTED_TILE_RECORD_SELECTOR)
      ?.getAttribute("aria-hidden") === "true"
  );
}

export interface HostedTileOwnership {
  readonly instanceId: string;
  readonly paneId: string;
  /**
   * The owning top-level tab's id; `HOSTED_TILE_VIEW_TAB_KIND_ATTRIBUTE` names
   * its kind.
   */
  readonly viewTabId: string;
}

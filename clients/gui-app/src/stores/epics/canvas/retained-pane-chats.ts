/**
 * Which chat tiles a pane keeps ALIVE, as opposed to merely which one it
 * currently shows.
 *
 * Remounting restores an estimated scroll position that visibly shifts as
 * LegendList measures. Keeping recent chats mounted lets ChatMessages
 * restore the anchor on an already measured list, as for top-level tabs.
 * chat-tile.tsx hides a retained chat whenever its tab is deselected.
 *
 * ## Why the pane's own `activationHistory`
 *
 * Two independent layers have to agree on this set or they drift into the
 * two-owners failure already cost us once:
 *
 * - `tile-surface-membership.ts` decides which hosted records EXIST. It runs
 *   outside React, from a raw `canvasByTabId` snapshot.
 * - `use-mounted-pane-tabs.ts` decides which pane tab layers - and therefore
 *   which `TileSurfaceSlot`s - render. It runs inside `TabGroupView`.
 *
 * A member whose slot stopped rendering keeps publishing nothing, so its
 * environment goes stale, its record keeps the sticky `canMountBody` latch,
 * and the hosted body stays mounted forever on a disconnected anchor -
 * invisible, unreachable, still holding a chat session lease. So the two
 * layers cannot each keep their own recency state; they must derive from one
 * shared input. `TilePane.activationHistory` already is that input -
 * MRU-ordered (`recordPaneActivation` unshifts the newly activated tab),
 * pruned to live tabs by `reconcileCanvasInvariants`, and persisted with the
 * canvas.
 *
 * ## Sharing this function is NOT by itself enough (F1)
 *
 * Skipping an ineligible chat before the cap shifts the window. One caller
 * might retain [b,c] while the other renders [a,b], leaving c with no slot.
 *
 * Hence the contract: the window is picked with `isRetainablePaneChat` ALONE,
 * a pure question about the tile kind that both callers answer identically.
 * Caller-specific eligibility is applied to the RESULT, after the cap, which
 * makes membership a genuine subset of what the pane renders. Do not
 * reintroduce a caller-supplied predicate here.
 *
 * The cap is deliberately PER PANE rather than canvas-global: per-pane
 * recency is the only recency the store actually has, and inventing a
 * cross-pane order would mean new persisted state whose sole purpose is a
 * memory bound. The retained total is therefore
 * `Σ over retained top-level surfaces of (panes × cap)`, where the top-level
 * `MAX_RETAINED_TOP_LEVEL_SURFACES` cap still dominates.
 */
import type { EpicCanvasTileRef, TilePane } from "@/stores/epics/canvas/types";
import { resolveActivePaneTab } from "@/stores/epics/canvas/tile-tree";

/** Filter by kind alone. Apply caller-specific eligibility after the cap. */
export function isRetainablePaneChat(tab: EpicCanvasTileRef): boolean {
  return tab.type === "chat";
}

/**
 * Two slots cover the active chat and the previous one for switches or
 * closes. When a different kind is active both slots go to chat history.
 */
export const RETAINED_PANE_CHAT_CAP = 2;

export interface RetainedPaneChatInstancesInput {
  readonly pane: TilePane;
  /** Resolve by instance id, returning undefined if absent from the canvas. */
  readonly tileFor: (instanceId: string) => EpicCanvasTileRef | undefined;
  readonly cap: number;
}

/**
 * The retained chat instance ids for one pane, most-recently-active first.
 *
 * The resolved active tab seeds the order rather than `activationHistory[0]`:
 * `resolveActivePaneTab` falls back to `tabInstanceIds[0]` for a pane whose
 * `activeTabId` never resolved, and that fallback tab can legitimately have
 * no activation record yet. Whatever the pane actually SHOWS must never be
 * evicted by its own retention policy.
 */
export function retainedPaneChatInstanceIds(
  input: RetainedPaneChatInstancesInput,
): ReadonlyArray<string> {
  const { pane, tileFor, cap } = input;
  const maxSize = Math.max(1, cap);
  const live = new Set(pane.tabInstanceIds);
  const retained: string[] = [];

  const consider = (instanceId: string | null): void => {
    if (instanceId === null) return;
    if (retained.length >= maxSize) return;
    if (!live.has(instanceId)) return;
    if (retained.includes(instanceId)) return;
    const tile = tileFor(instanceId);
    if (tile === undefined || !isRetainablePaneChat(tile)) return;
    retained.push(instanceId);
  };

  consider(resolveActivePaneTab(pane.activeTabId, pane.tabInstanceIds));
  for (const instanceId of pane.activationHistory) consider(instanceId);

  return retained;
}

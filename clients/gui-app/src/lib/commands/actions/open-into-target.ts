/**
 * Docs: see ./README.md
 *
 * Canonical opener action: place a tile ref into the palette's bound target
 * group via `openTile` with the bound pane as the intent's explicit placement
 * (decision C1). Both the "open" command source's leaves and any
 * future manual UI route through here per the palette → manual-UI parity rule.
 *
 * Routes through the nested-focus navigation boundary (see the
 * "Nested Focus Opener Boundary" decision) so the open both mutates the
 * canvas AND writes the `focusPaneId`/`focusTileInstanceId` route params -
 * `navigateNestedFocus` is threaded in from the caller's `CommandContext.router`
 * (the same seam `KeybindingRouter.navigateNestedFocus` uses for non-React
 * dispatch). When the tab has no resolvable epic (e.g. the tab record doesn't
 * exist yet) or no navigation seam is available, the canvas mutation still
 * runs - only the route write is skipped, matching every other
 * `prepareX...FocusTarget` caller's no-op-when-no-router-context contract.
 *
 * No-ops entirely when there is no bound target group or no active header
 * tab - the opener is only reachable in open-into-target mode, but guarding
 * keeps the delegate safe to call unconditionally from a leaf's `run`.
 */
import {
  commitWithoutNavigation,
  MANUAL_TILE_OPEN,
  openTileWithNavigation,
} from "@/lib/canvas/tile-open/open-tile";
import type { RequestedChatTile } from "@/lib/canvas/tile-open/intent";
import type { NavigateNestedFocus } from "@/lib/epic-nested-focus-navigation";
import type {
  EpicCanvasTileRef,
  TileRefButChat,
} from "@/stores/epics/canvas/types";

/** The tile to open: a `RequestedTile` whose `node` is `ref`. */
export type TargetGroupTile =
  | {
      readonly ref: TileRefButChat;
      readonly chatOwnerUserId?: undefined;
      readonly publishedChatId?: undefined;
    }
  | ({ readonly ref: EpicCanvasTileRef } & Omit<RequestedChatTile, "node">);

export type OpenTileIntoTargetGroupArgs = TargetGroupTile & {
  /** Active header (epic-view) tab that owns the canvas. */
  readonly tabId: string | null;
  /** Bound canvas tile group id (the opener target). */
  readonly groupId: string | null;
  /**
   * `false` mints a fresh, non-deduped instance - right when two views of the
   * same content are useful (a diff open twice). `true` for a SINGLETON tile
   * whose content `id` is derived from what it shows (the per-epic
   * communication graph): two tabs would share that id, so per-tile state
   * keyed on it - the comm graph's persisted viewport - would be written by
   * both.
   */
  readonly dedupe: boolean;
  /**
   * Nested-focus navigation seam from the caller's `CommandContext.router`.
   * `undefined` when the router adapter carries no navigation seam (e.g. a
   * bare test double) - the raw canvas mutation still runs.
   */
  readonly navigateNestedFocus: NavigateNestedFocus | undefined;
};

export function openTileIntoTargetGroup(
  args: OpenTileIntoTargetGroupArgs,
): void {
  if (args.tabId === null || args.groupId === null) return;
  openTileWithNavigation(
    {
      node: args.ref,
      chatOwnerUserId: args.chatOwnerUserId ?? null,
      publishedChatId: args.publishedChatId,
      target: { tabId: args.tabId },
      // The opener's own pane IS the placement.
      gesture: "explicit",
      modifiers: null,
      placement: { kind: "tab", paneId: args.groupId, index: null },
      dedupe: args.dedupe,
      source: "command_palette",
    },
    args.navigateNestedFocus ?? commitWithoutNavigation,
    // The palette only runs when the person ran it.
    { ...MANUAL_TILE_OPEN, provenance: "user" },
  );
}

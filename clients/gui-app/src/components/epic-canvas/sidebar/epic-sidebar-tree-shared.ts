/**
 * Shared tree utilities and constants for chat-tree and artifact-tree.
 * Extracted from the original monolithic epic-sidebar.tsx to eliminate duplication.
 */

import type { CSSProperties } from "react";
import type { TicketStatus } from "@traycer/protocol/common/registry";
import type { EpicNodeKind } from "@/lib/artifacts/node-display";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings/settings-store";
import { SIDEBAR_NODE_REVEAL_VISIBILITY_MS } from "@/stores/epics/sidebar-node-reveal-store";

export const INDENT_PX = 16;
export const BASE_PAD_LEFT = 8;

/** Same visual treatment and lifetime as a communication-graph transcript jump. */
export const SIDEBAR_REVEAL_HIGHLIGHT_CLASS =
  "data-[sidebar-reveal-highlighted=true]:bg-primary/15 data-[sidebar-reveal-highlighted=true]:ring-2 data-[sidebar-reveal-highlighted=true]:ring-inset data-[sidebar-reveal-highlighted=true]:ring-primary/80 motion-safe:data-[sidebar-reveal-highlighted=true]:animate-pulse";

export function flashSidebarElement(element: HTMLElement, nonce: number): void {
  const revealNonce = String(nonce);
  element.dataset.sidebarRevealHighlighted = "true";
  element.dataset.sidebarRevealNonce = revealNonce;
  window.setTimeout(() => {
    if (element.dataset.sidebarRevealNonce !== revealNonce) return;
    delete element.dataset.sidebarRevealHighlighted;
    delete element.dataset.sidebarRevealNonce;
  }, SIDEBAR_NODE_REVEAL_VISIBILITY_MS);
}

export function revealSidebarNode(
  region: HTMLElement,
  nodeId: string,
  nonce: number,
): boolean {
  const row = Array.from(
    region.querySelectorAll<HTMLElement>("[data-sidebar-node-id]"),
  ).find(
    (element) =>
      element.dataset.sidebarNodeId === nodeId &&
      element.closest("[inert], [data-departing]") === null,
  );
  if (row === undefined) return false;
  row.scrollIntoView({ block: "nearest", inline: "nearest" });
  flashSidebarElement(row, nonce);
  return true;
}

/**
 * Horizontal offset (from a row's own padding-left edge) to the center of its
 * chevron/icon column. Indent guide rails are drawn at the parent depth plus
 * this offset so each rail sits under the column it descends from.
 */
export const TREE_GUIDE_OFFSET_PX = 7;

/** How an indent-guide rail is drawn, wherever it is placed. */
export const TREE_GUIDE_CLASS =
  "pointer-events-none absolute w-px bg-border/70";

/** The rail's left offset, under the chevron column of the group's parent. */
export function treeGuideLeft(parentDepth: number): number {
  return parentDepth * INDENT_PX + BASE_PAD_LEFT + TREE_GUIDE_OFFSET_PX;
}

export const EMPTY_PENDING_LIST: ReadonlyArray<{ id: string; name: string }> =
  [];
export const EMPTY_PRE_ACK_LIST: ReadonlyArray<{
  tempId: string;
  name: string;
}> = [];

/**
 * Reveal-on-hover styling for a tree row's inline "+" add control. Hidden at
 * rest, shown when the `group/tree-item` row is hovered / focused or the menu
 * is open - mirroring the "⋯" more-menu trigger beside it.
 *
 * The `disabled:*` overrides are load-bearing: shadcn `Button`'s base
 * `disabled:opacity-50` is a `:disabled` pseudo-class (specificity 0,2,0) and
 * outweighs the plain `opacity-0` rest rule (0,1,0), which would otherwise pin
 * a *disabled* control visible at 50% even when the row is not hovered.
 * `disabled:opacity-0` restores hidden-at-rest (`cn` keeps it over
 * the base rule), and `disabled:group-hover/tree-item:opacity-50` keeps the
 * control dimmed once the row reveals it, signalling it is non-interactive.
 * An index hold or disconnect uses aria-disabled instead. Keep that button
 * hidden at rest too, with its usual dim hover and focus and visible open menu.
 *
 * While a child create is pending the control instead stays pinned visible (at
 * the base 50% dim) so its inline spinner reads as progress regardless of hover.
 * So does it on a surface that reveals row controls (touch has no hover).
 */
export function rowAddControlRevealClass(
  addChildIsPending: boolean,
  revealed: boolean,
): string {
  if (addChildIsPending || revealed) {
    return "transition-opacity disabled:opacity-50";
  }
  return "opacity-0 transition-opacity disabled:opacity-0 focus-visible:opacity-100 group-hover/tree-item:opacity-100 aria-expanded:opacity-100 disabled:group-hover/tree-item:opacity-50 aria-disabled:opacity-0 aria-disabled:group-hover/tree-item:opacity-50 aria-disabled:focus-visible:opacity-50 aria-disabled:aria-expanded:opacity-100";
}

const TICKET_STATUS_DOT_CLASSES: Record<TicketStatus, string> = {
  0: "bg-muted-foreground",
  1: "bg-warning",
  2: "bg-success",
  3: "bg-muted-foreground/40",
};

const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  0: "Todo",
  1: "In Progress",
  2: "Done",
  3: "Cancelled",
};

// Read by the stored number: a later release may hold one that is not here.
export const STATUS_DOT_CLASSES: Record<number, string> =
  TICKET_STATUS_DOT_CLASSES;
export const STATUS_LABELS: Record<number, string> = TICKET_STATUS_LABELS;

export function computeArtifactNodeStatusDot(
  artifactType: EpicNodeKind,
  statusValue: number | null,
): boolean {
  if (statusValue === null) return false;
  return artifactType === "ticket" || artifactType === "story";
}

export function computeArtifactNodeAddChildPending(args: {
  pendingChildName: string | null;
  pendingChildRealId: string | null;
  createArtifactPending: boolean;
}): boolean {
  return (
    args.pendingChildName !== null ||
    args.pendingChildRealId !== null ||
    args.createArtifactPending
  );
}

/**
 * Per-type icon color customization for a sidebar row's leading glyph, read
 * here rather than threaded from the tree root so the leading icon stays a
 * leaf concern. `ChatProgressIcon` already subscribes to exactly these two
 * settings internally for chat rows; every OTHER sidebar row glyph (terminal
 * agents, cloud rows, static node icons) mirrors it through this hook so one
 * row kind cannot drift muted while another picks up "color by type" in the
 * same column - a chat glyph's tint must depend on the user's icon-color
 * setting, never on which list the row arrived from.
 */
export function useNodeIconDisplay(artifactType: EpicNodeKind): {
  readonly className: string;
  readonly style: CSSProperties | undefined;
} {
  const colorMode = useSettingsStore((s) => s.artifactIconColorMode);
  const color = useSettingsStore((s) => s.artifactIconColors[artifactType]);
  return {
    className: cn(
      "size-3.5 shrink-0",
      // The tint travels as a custom property rather than as `color`, the same
      // way the six call sites that resolve this setting inline do (the
      // add-node dropdown, the node tab icon, the artifact child index, the
      // view menu, the colour picker, the file icons). Two idioms for one
      // concept is how a setting ends up half-applied; a literal colour in
      // `--swatch` also still fails `no-inline-styles`, where a literal in
      // `color` would not.
      colorMode === "byType" && "text-[var(--swatch)]",
      colorMode === "none" && "text-muted-foreground/70",
    ),
    style:
      colorMode === "byType"
        ? ({ "--swatch": color } as CSSProperties)
        : undefined,
  };
}

/**
 * Right padding a row reserves for its hover-revealed controls.
 *
 * `revealed` is for a surface whose controls never wait for hover (touch has no
 * hover to wait for): the row must then hold the pad at rest, because the add
 * control is already sitting in it. The "…" takes none there: it is not drawn,
 * and a long press on the row opens its menu. A `pointer-coarse:` variant would say the
 * same thing less reliably - it would have to out-order the `group-hover`
 * rules rather than replace them - so the branch is taken here, in the one
 * place the string is built.
 */
export function nodePadRightClass(
  canEdit: boolean,
  showAdd: boolean,
  revealed: boolean,
): string {
  if (!canEdit) return "pr-2";
  if (showAdd) {
    if (revealed) return "pr-9";
    return "pr-2 group-hover/tree-item:pr-14 group-focus-within/tree-item:pr-14 group-has-[[data-state=open]]/tree-item:pr-14";
  }
  if (revealed) return "pr-2";
  return "pr-2 group-hover/tree-item:pr-8 group-focus-within/tree-item:pr-8 group-has-[[data-state=open]]/tree-item:pr-8";
}

/**
 * A row control's size: 24px on both, with a hit area as tall as the row and
 * 36px wide where the row reveals its controls (touch), whose hit areas
 * must not meet where a row draws two.
 */
export function rowControlSize(revealed: boolean): "icon-xs-row" | "icon-xs" {
  return revealed ? "icon-xs-row" : "icon-xs";
}

/**
 * Where a row's second control (add child) sits: left of the "…", or at the
 * row's end on touch, where the "…" is not drawn. There it fills the room the
 * row's padding leaves it, 1px short of the row's edges: rows sit at fractional
 * positions at some font sizes, and it must not reach into the next one.
 */
export function rowSecondControlClass(revealed: boolean): string {
  return revealed
    ? "inset-y-px right-0 h-auto w-9"
    : "top-1/2 right-7 -translate-y-1/2";
}

/**
 * Dimming for an archived row included by the selected visibility mode or by
 * the narrow open/activity/unread exception in the default view.
 */
export const ARCHIVED_ROW_CLASS = "opacity-55";

/**
 * The row's own class list, lifted out of the chat tree's row button so its five
 * state modifiers stop counting against that component's complexity ceiling.
 * Pure and unchanged - same operands, same order.
 *
 * `min-h-7` is a FLOOR, not a height: the row is a horizontal flex - chevron,
 * leading icon, then the text column - and `items-center` centers the short
 * children against whatever height the column takes. Kept as a floor rather
 * than a fixed height so a row whose title wraps, or which regains a second
 * line, grows instead of clipping.
 */
export function chatRowClassName(state: {
  readonly isDragging: boolean;
  readonly showRowControls: boolean;
  readonly reserveArchiveSlot: boolean;
  readonly selectionMode: boolean;
  readonly isArchived: boolean;
  readonly isActive: boolean;
  readonly revealRowControls: boolean;
}): string {
  return cn(
    "flex min-h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md py-1 text-left text-ui-sm font-normal transition-colors",
    "focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2",
    state.isDragging && "cursor-grabbing opacity-60",
    nodePadRightClass(
      state.showRowControls,
      state.reserveArchiveSlot,
      state.revealRowControls,
    ),
    state.selectionMode && "cursor-pointer",
    state.isArchived && ARCHIVED_ROW_CLASS,
    state.isActive
      ? "bg-accent text-accent-foreground"
      : "text-foreground/75 hover:bg-accent/70 hover:text-accent-foreground",
    SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
  );
}

/**
 * An artifact row's class list, shared by the tree's row button and the
 * sample workspace's sidebar so the two draw one row.
 */
export function artifactRowClassName(state: {
  readonly heightClass: string;
  readonly isDragging: boolean;
  readonly padRightClass: string;
  readonly selectionMode: boolean;
  readonly isActive: boolean;
}): string {
  return cn(
    "flex min-w-0 flex-1 items-center gap-1.5 rounded-md text-left text-ui-sm font-normal transition-colors",
    "focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-2",
    state.heightClass,
    state.isDragging && "cursor-grabbing opacity-60",
    state.padRightClass,
    state.selectionMode && "cursor-pointer",
    state.isActive
      ? "bg-accent text-accent-foreground"
      : "text-foreground/75 hover:bg-accent/70 hover:text-accent-foreground",
    SIDEBAR_REVEAL_HIGHLIGHT_CLASS,
  );
}

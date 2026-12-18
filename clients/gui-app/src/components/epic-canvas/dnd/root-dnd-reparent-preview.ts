import {
  boundSidebarRow,
  sidebarDragBinding,
  sidebarDragHolds,
  type SidebarDragBinding,
} from "./sidebar-index-drag";
import {
  readSidebarIndexDrop,
  type SidebarIndexDrop,
} from "./sidebar-index-reparent";
/**
 * Sidebar-reparent preview + spring-load for a `sidebar-node` drag. Split out
 * of `root-dnd-provider.tsx` so the provider stays a thin lifecycle dispatcher
 * (mirroring `root-dnd-collision.ts` / `root-dnd-commits.ts`): everything that
 * resolves, validates, highlights, or clears the row/panel reparent preview -
 * and the auto-expand spring-load timer - lives here. The provider owns the
 * gesture-scoped refs and feeds them in.
 */
import type { RefObject } from "react";
import type { TreeSlice } from "@/stores/epics/open-epic/types";
import {
  PANEL_NODE_FAMILY,
  SIDEBAR_NODE_DND_TYPE,
  readEpicCanvasDropTargetData,
  type EpicCanvasDragSourceData,
  type EpicCanvasDropTargetData,
} from "@/components/epic-canvas/dnd/dnd";
import { useEpicDndStore } from "@/components/epic-canvas/dnd/dnd-store";
import type { ResolvedEpicCanvasDrop } from "@/components/epic-canvas/dnd/root-dnd-commits";
import { getOpenEpicRegistry } from "@/lib/registries/epic-session-registry";
import {
  canReparentProjected,
  resolveProjectedReparentNode,
} from "@/lib/reparent-projection-rules";
import { useEpicSidebarExpansionStore } from "@/stores/epics/epic-sidebar-expansion-store";
import type { RootCreatePanelId } from "@/stores/epics/left-panel-store";

export type SidebarReparentTarget = Extract<
  EpicCanvasDropTargetData,
  {
    readonly kind:
      | "sidebar-reparent-row"
      | "sidebar-reparent-panel"
      | "sidebar-reparent-folder";
  }
>;

export function readSidebarReparentTarget(
  value: unknown,
): SidebarReparentTarget | null {
  const target = readEpicCanvasDropTargetData(value);
  if (target === null) return null;
  if (
    target.kind === "sidebar-reparent-row" ||
    target.kind === "sidebar-reparent-panel" ||
    target.kind === "sidebar-reparent-folder"
  ) {
    return target;
  }
  return null;
}

/** The reparent drop the commit reads at drag end (Decision C/D). */
export interface LastReparentDrop {
  readonly epicId: string;
  readonly sourceNodeId: string;
  /** The new parent (a row's nodeId) or null to un-nest to root. */
  readonly newParentId: string | null;
  readonly panelId: RootCreatePanelId;
  /** Scopes the post-commit expand of `newParentId` (see commit). */
  readonly viewTabId: string;
  /** What the drag was bound to when it began (`sidebarDragBinding`). */
  readonly binding: SidebarDragBinding;
}

export interface SpringLoadEntry {
  readonly nodeId: string;
  readonly timer: number;
}

/**
 * The provider's gesture-scoped reparent refs, bundled so the preview helpers
 * take one object instead of three positional ref params. `lastResolved` is the
 * canvas drop ref (cleared when a reparent wins); `lastReparent` is the reparent
 * commit ref; `springLoad` tracks the pending auto-expand timer.
 */
export interface ReparentRefs {
  readonly lastResolved: RefObject<ResolvedEpicCanvasDrop | null>;
  readonly lastReparent: RefObject<LastReparentDrop | null>;
  readonly springLoad: RefObject<SpringLoadEntry | null>;
}

/** ~450ms hover on a collapsible parent auto-expands it mid-drag. */
const SPRING_LOAD_DELAY_MS = 450;

export function clearSpringLoad(
  springLoadRef: RefObject<SpringLoadEntry | null>,
): void {
  if (springLoadRef.current !== null) {
    window.clearTimeout(springLoadRef.current.timer);
    springLoadRef.current = null;
  }
}

/** A hovered row or folder to expand, and the drag hovering it. */
interface SpringLoadTarget {
  readonly key: string;
  readonly panelId: RootCreatePanelId;
  readonly viewTabId: string;
  /**
   * Whether the drag still holds when the timer fires: a drag bound to the
   * index can lose its tab's session or row while it hovers.
   */
  readonly dragHolds: () => boolean;
}

/**
 * Spring-load: while a row that holds others stays hovered, arm a timer that
 * expands it so the dragger can reach nested children mid-drag, if the drag
 * still holds then. `expand` is idempotent, so an already-expanded row is a
 * harmless no-op. Re-arms only when the hovered key changes; cleared on
 * target change / drag end / cancel.
 */
function armSpringLoad(
  target: SpringLoadTarget,
  springLoadRef: RefObject<SpringLoadEntry | null>,
): void {
  if (springLoadRef.current?.nodeId === target.key) return;
  clearSpringLoad(springLoadRef);
  const timer = window.setTimeout(() => {
    springLoadRef.current = null;
    if (!target.dragHolds()) return;
    useEpicSidebarExpansionStore
      .getState()
      .expand(target.viewTabId, target.panelId, target.key);
  }, SPRING_LOAD_DELAY_MS);
  springLoadRef.current = { nodeId: target.key, timer };
}

/**
 * A VALID reparent row of a task read from its projection spring-loads only
 * when it has children there.
 */
function armSpringLoadForRow(
  target: Extract<
    EpicCanvasDropTargetData,
    { readonly kind: "sidebar-reparent-row" }
  >,
  springLoadRef: RefObject<SpringLoadEntry | null>,
  dragHolds: () => boolean,
): void {
  if (springLoadRef.current?.nodeId === target.nodeId) return;
  const handle = getOpenEpicRegistry().peek(target.epicId);
  const childrenByParent =
    handle === null ? null : handle.store.getState().tree.childrenByParent;
  if (
    childrenByParent === null ||
    !Object.hasOwn(childrenByParent, target.nodeId) ||
    childrenByParent[target.nodeId].length === 0
  ) {
    clearSpringLoad(springLoadRef);
    return;
  }
  armSpringLoad(
    {
      key: target.nodeId,
      panelId: target.panelId,
      viewTabId: target.viewTabId,
      dragHolds,
    },
    springLoadRef,
  );
}

/** Clears the row/panel highlight and the drop the commit would read. */
function clearSidebarReparentDrop(refs: ReparentRefs): void {
  useEpicDndStore.getState().sidebarReparentPreviewChanged({
    targetNodeId: null,
    targetViewTabId: null,
    rootPanelId: null,
    rootViewTabId: null,
  });
  refs.lastReparent.current = null;
}

export function clearSidebarReparentPreview(refs: ReparentRefs): void {
  clearSidebarReparentDrop(refs);
  clearSpringLoad(refs.springLoad);
}

/**
 * Whether the dragged node may reparent onto this target, given the live tree.
 * Only an artifact moves: a chat is never nested under another, nor moved
 * to the top level, by a drag. Row targets then defer to
 * `canReparentProjected`; panel (root) drops additionally require the node's
 * family to match the panel so a cross-panel empty-space hover reads as
 * no-drop.
 */
function isSidebarReparentValid(
  tree: TreeSlice,
  sourceNodeId: string,
  target: SidebarReparentTarget,
  newParentId: string | null,
): boolean {
  const family = resolveProjectedReparentNode(tree, sourceNodeId)?.family;
  if (family !== "artifact") return false;
  if (
    target.kind === "sidebar-reparent-panel" &&
    family !== PANEL_NODE_FAMILY[target.panelId]
  ) {
    return false;
  }
  return canReparentProjected(tree, sourceNodeId, newParentId).ok;
}

/**
 * Reparent preview for a `sidebar-node` over a sidebar-reparent target.
 * Pre-flights validity (`readSidebarReparentDrop`), and on success lights the
 * row/panel highlight while CLEARING every canvas-side preview channel (and
 * vice-versa) so the two never co-render. Records / clears the commit ref the
 * drag-end handler reads.
 */
export function updateSidebarReparentPreview(
  source: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof SIDEBAR_NODE_DND_TYPE }
  >,
  target: SidebarReparentTarget,
  refs: ReparentRefs,
): void {
  const dndStore = useEpicDndStore.getState();
  // A sidebar target always wins over any canvas/header preview channel.
  dndStore.headerStripDropIndexChanged(null);
  dndStore.dropPreviewChanged(null);
  refs.lastResolved.current = null;

  if (
    source.epicId !== target.epicId ||
    source.viewTabId !== target.viewTabId
  ) {
    clearSidebarReparentPreview(refs);
    return;
  }
  // An artifact row's drag that no longer holds advertises nothing, not
  // even a folder opening: no release would take it.
  const dragHolds = (): boolean => source.chatRow || sidebarDragHolds(source);
  if (!dragHolds()) {
    clearSidebarReparentPreview(refs);
    return;
  }
  // A folder row holds no drop of its own and covers the panel behind it, so
  // nothing is recorded to commit; it only opens to let the drag reach in.
  if (target.kind === "sidebar-reparent-folder") {
    // Every move over the same folder lands here; the hover timer runs on.
    clearSidebarReparentDrop(refs);
    armSpringLoad(
      {
        key: target.folderKey,
        panelId: target.panelId,
        viewTabId: target.viewTabId,
        dragHolds,
      },
      refs.springLoad,
    );
    return;
  }
  const newParentId =
    target.kind === "sidebar-reparent-row" ? target.nodeId : null;
  const binding = sidebarDragBinding(source);
  const drop = readSidebarReparentDrop(source, target, newParentId, binding);
  if (drop === null) {
    clearSidebarReparentPreview(refs);
    return;
  }

  dndStore.sidebarReparentPreviewChanged({
    targetNodeId: target.kind === "sidebar-reparent-row" ? target.nodeId : null,
    targetViewTabId:
      target.kind === "sidebar-reparent-row" ? target.viewTabId : null,
    rootPanelId:
      target.kind === "sidebar-reparent-panel" ? target.panelId : null,
    rootViewTabId:
      target.kind === "sidebar-reparent-panel" ? target.viewTabId : null,
  });
  refs.lastReparent.current = {
    epicId: source.epicId,
    sourceNodeId: source.nodeId,
    newParentId,
    panelId: target.panelId,
    viewTabId: target.viewTabId,
    binding,
  };
  springLoadReparentTarget(target, drop, refs.springLoad, dragHolds);
}

/**
 * A valid drop, read from what the drag was bound to when it began
 * (`binding`): for the index, its bound row (`boundSidebarRow`) and the
 * tab's sidebar drawing the bound session; for the projection,
 * `"projected"` where the projected tree allows it. `null` when it is not
 * valid. A drag bound to the index never reads the projection here, which
 * holds no artifact rows.
 */
function readSidebarReparentDrop(
  source: Extract<
    EpicCanvasDragSourceData,
    { readonly kind: typeof SIDEBAR_NODE_DND_TYPE }
  >,
  target: SidebarReparentTarget,
  newParentId: string | null,
  binding: SidebarDragBinding,
): SidebarIndexDrop | "projected" | null {
  if (binding.kind === "refused") return null;
  if (binding.kind === "index") {
    if (boundSidebarRow(binding, source) === null) return null;
    const indexed = readSidebarIndexDrop({
      session: binding.session,
      tabId: source.viewTabId,
      panelId: target.panelId,
      sourceId: source.nodeId,
      nextParent: newParentId,
    });
    return indexed.valid ? indexed : null;
  }
  const tree = getOpenEpicRegistry().peek(source.epicId)?.store.getState().tree;
  return tree !== undefined &&
    isSidebarReparentValid(tree, source.nodeId, target, newParentId)
    ? "projected"
    : null;
}

function springLoadReparentTarget(
  target: SidebarReparentTarget,
  drop: SidebarIndexDrop | "projected",
  springLoad: RefObject<SpringLoadEntry | null>,
  dragHolds: () => boolean,
): void {
  if (target.kind === "sidebar-reparent-row") {
    if (drop === "projected") {
      armSpringLoadForRow(target, springLoad, dragHolds);
    } else if (drop.targetHasChildren) {
      armSpringLoad(
        {
          key: target.nodeId,
          panelId: target.panelId,
          viewTabId: target.viewTabId,
          dragHolds,
        },
        springLoad,
      );
    } else {
      clearSpringLoad(springLoad);
    }
  } else {
    clearSpringLoad(springLoad);
  }
}

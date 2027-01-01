import {
  LAYOUT_CLUSTER_ATTRIBUTE,
  LAYOUT_MEMBER_ATTRIBUTE,
} from "@/components/layout-editor/canvas/canvas-attributes";
import {
  armLayoutDrag,
  type LayoutDragTarget,
} from "@/components/layout-editor/canvas/drag-engine";
import { writeArrangement } from "@/lib/layout/arrangement-gestures";
import {
  canvasOrderGroupOf,
  moveCanvasOrderMember,
  type CanvasOrderGroupId,
} from "@/lib/layout/layout-arrangement";
import { getLayoutSnapshot } from "@/stores/layout/layout-store";

/**
 * Dragging the real thing (L-24): the canvas half of the reorder.
 *
 * The user picks up the element they are looking at, its siblings reflow
 * around it live, and the arrangement is written once when they let go. What
 * this module owns is the translation between the two vocabularies - an
 * element and its siblings on one side, an order group and its ids on the
 * other - so `drag-engine.ts` never learns what a region is and
 * `layout-arrangement.ts` never learns what an element is.
 */

/**
 * Keep marker strings in canvas-attributes.ts so app surfaces need no
 * editor dependencies. Re-export them here for editor callers.
 */
export { LAYOUT_CLUSTER_ATTRIBUTE, LAYOUT_MEMBER_ATTRIBUTE };

/**
 * Arm a drag on the draggable member under a press.
 *
 * The group comes off the element rather than from the member's id, because
 * the two kinds of member answer that question differently: a region's group
 * is `canvasOrderGroupForRegion`, stamped by `useLayoutRegion`, and a rail
 * divider's is stamped by the rail that draws it. By the time a press lands,
 * both are the same attribute.
 */
export function armCanvasDrag(input: {
  readonly event: PointerEvent;
  readonly node: HTMLElement;
}): void {
  const { event, node } = input;
  const group = canvasOrderGroupOf(
    node.getAttribute("data-layout-group") ?? "",
  );
  if (group === null) return;
  const resolve = (): LayoutDragTarget | null => resolveGroup(node, group);
  armLayoutDrag({
    event,
    resolve,
    onDrop: (fromIndex, toIndex) => {
      const items = resolve()?.items ?? [];
      const from = items.at(fromIndex);
      const to = items.at(toIndex);
      if (from === undefined || to === undefined) return;
      writeArrangement(
        moveCanvasOrderMember({
          arrangement: getLayoutSnapshot().arrangement,
          group,
          fromId: memberId(from),
          toId: memberId(to),
          // The engine counts up the drawn order, so a member that ended at a
          // LATER slot than it started from was dropped past the member now
          // standing there.
          placeAfter: toIndex > fromIndex,
        }),
      );
    },
  });
}

/**
 * The siblings a press can reorder against, and the box they are laid out in.
 *
 * Use the pressed member’s data-layout-cluster for siblings and clamping.
 * A display: contents wrapper has no box, and a group may span the dock
 * and compact strip. Measuring across the transcript would distort the
 * axis, bounds and order. Reorder only group members inside this cluster
 * and drop by id. A single member cannot reorder.
 *
 * Normalization prevents a change of cluster, so allow only quarter travel
 * past the edge and spring back.
 */
function resolveGroup(
  node: HTMLElement,
  group: CanvasOrderGroupId,
): LayoutDragTarget | null {
  const scope = node.closest<HTMLElement>(`[${LAYOUT_CLUSTER_ATTRIBUTE}]`);
  if (scope === null) return null;
  const items = [
    ...scope.querySelectorAll<HTMLElement>(`[data-layout-group="${group}"]`),
  ];
  const index = items.indexOf(node);
  if (index < 0) return null;
  return { items, index, clamp: scope };
}

/**
 * A member's id off the element: its own where it has one, otherwise the
 * region's. Only ever used to SELECT from the stored order, never to build
 * one, so an id this build does not know selects nothing rather than narrowing
 * something away.
 */
function memberId(node: HTMLElement): string {
  return (
    node.getAttribute(LAYOUT_MEMBER_ATTRIBUTE) ??
    node.getAttribute("data-layout-region") ??
    ""
  );
}

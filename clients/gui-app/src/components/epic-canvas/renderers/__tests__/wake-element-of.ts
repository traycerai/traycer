import {
  Children,
  isValidElement,
  type ReactElement,
  type ReactNode,
} from "react";
import type { SandboxVerbGesture } from "@traycer/protocol/host/sandbox-control";
import { renderTile } from "@/components/epic-canvas/renderers/tile-render";
import type { EpicCanvasTileRef } from "@/stores/epics/canvas/types";

interface WakeProps {
  readonly gesture: SandboxVerbGesture | null;
  readonly hostId: string;
}

/** The element a tile mounts to wake its host when the tile is opened. */
export function wakeElementOf(
  node: EpicCanvasTileRef,
): ReactElement<WakeProps> {
  const wake = mountedWakeOf(node);
  if (wake === null) {
    throw new Error("no wake element under the tile's host provider");
  }
  return wake;
}

/** The same element, or `null` for a tile whose opening wakes nothing. */
export function mountedWakeOf(
  node: EpicCanvasTileRef,
): ReactElement<WakeProps> | null {
  const tree: ReactNode = renderTile({
    node,
    viewTabId: "tab-1",
    tileId: "tile-1",
    epicId: "epic-1",
    isActive: true,
  });
  // `renderTile` resolves the tile's host before building its bindings; these
  // nodes are not task records, so the stamp is that host.
  if (
    !isValidElement<{ children: (hostId: string) => ReactNode }>(tree) ||
    typeof tree.props.children !== "function"
  ) {
    throw new Error("renderTile did not resolve the tile's host");
  }
  const bound = tree.props.children(node.hostId);
  if (!isValidElement<{ children: ReactNode }>(bound)) {
    throw new Error("renderTile did not return an element");
  }
  for (const child of Children.toArray(bound.props.children)) {
    if (isValidElement<WakeProps>(child) && "gesture" in child.props) {
      return child;
    }
  }
  return null;
}

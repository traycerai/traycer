import { create } from "zustand";

/**
 * The canvas tiles whose video file floats in a picture-in-picture window.
 * A pane keeps such a tile's body mounted, as it keeps a terminal's: a body
 * that unmounts takes its player with it while the browser keeps the
 * detached video playing in the floating window, and once that window closes
 * nothing is left to stop it. A page or board video needs none of this: its
 * frame's document goes with the body.
 *
 * Tiles are named by instance id, unique across canvases. Transient and never
 * persisted.
 */
interface FloatingVideoTilesState {
  readonly instanceIds: ReadonlySet<string>;
}

export const useFloatingVideoTilesStore = create<FloatingVideoTilesState>(
  () => ({ instanceIds: new Set() }),
);

export function setTileVideoFloating(
  instanceId: string,
  floating: boolean,
): void {
  const { instanceIds } = useFloatingVideoTilesStore.getState();
  if (instanceIds.has(instanceId) === floating) return;
  const next = new Set(instanceIds);
  if (floating) next.add(instanceId);
  else next.delete(instanceId);
  useFloatingVideoTilesStore.setState({ instanceIds: next });
}

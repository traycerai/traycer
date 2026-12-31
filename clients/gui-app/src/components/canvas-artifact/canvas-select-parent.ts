import {
  isBoardOnShow,
  type CanvasFrameRegistry,
} from "./canvas-frame-registry";
import {
  isCanvasBoardRoot,
  useCanvasSelectionStore,
  type CanvasSelection,
} from "./canvas-selection-store";
import { canvasSelectionIsCurrent } from "./use-canvas-edit-action";
import { frameLocator } from "./canvas-element-locator";

/**
 * Hit tests pick the deepest element. Select its nearest literal ancestor
 * to reach the container. A stale selection or changed bridge returns false.
 */
export async function selectCanvasParentElement(
  selection: CanvasSelection,
  registry: CanvasFrameRegistry,
): Promise<boolean> {
  const bridge = registry.get(selection.boardPath).bridge;
  if (bridge === null) return false;
  const generation = useCanvasSelectionStore.getState().generation;
  try {
    const element = await bridge.literalAncestor(
      frameLocator(selection.element) ?? {
        selector: selection.element.selector,
      },
    );
    if (
      registry.get(selection.boardPath).bridge !== bridge ||
      useCanvasSelectionStore.getState().generation !== generation ||
      !canvasSelectionIsCurrent(selection) ||
      !isBoardOnShow(registry, selection.boardPath)
    )
      return false;
    if (element === null || isCanvasBoardRoot(element))
      useCanvasSelectionStore.getState().clear();
    else
      useCanvasSelectionStore.getState().pick({
        ...selection,
        element,
        textRange: null,
      });
    return true;
  } catch {
    return false;
  }
}

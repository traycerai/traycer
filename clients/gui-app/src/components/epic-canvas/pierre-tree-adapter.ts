/**
 * Pierre handles activation inside its shadow DOM without a row callback.
 * For double-clicks, follow the composed path to the nearest row. Keep
 * the attribute dependency here and covered by pierre-tree-adapter.test.ts.
 */
export const PIERRE_ITEM_PATH_ATTR = "data-item-path";

export interface PierreActivationEvent {
  readonly nativeEvent: { composedPath(): ReadonlyArray<EventTarget> };
}

export function extractPierreItemPathFromEvent(
  event: PierreActivationEvent,
): string | null {
  return (
    findPierreItemElement(event)?.getAttribute(PIERRE_ITEM_PATH_ATTR) ?? null
  );
}

/**
 * Returns the nearest row element carrying `data-item-path` on the event's
 * composed path, or `null` for a non-row press. The drag bridge sets this as
 * the dnd-kit draggable's `element` so the drag overlay anchors to the grabbed
 * row (matching per-row draggables) instead of the whole-tree wrapper.
 */
export function extractPierreItemElementFromEvent(
  event: PierreActivationEvent,
): HTMLElement | null {
  return findPierreItemElement(event);
}

function findPierreItemElement(
  event: PierreActivationEvent,
): HTMLElement | null {
  for (const target of event.nativeEvent.composedPath()) {
    if (!(target instanceof HTMLElement)) continue;
    const path = target.getAttribute(PIERRE_ITEM_PATH_ATTR);
    if (path !== null && path.length > 0) return target;
  }
  return null;
}

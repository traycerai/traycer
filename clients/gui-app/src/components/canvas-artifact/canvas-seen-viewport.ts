import type { Viewport } from "@xyflow/react";

/**
 * The viewport the reader sees. Through a zoom gesture it changes on every
 * frame, while React Flow, and the canvas around it, renders only once the
 * gesture ends. What has to follow it on every frame, the dots behind the
 * canvas and the zoom readout, subscribes here instead.
 */
export interface CanvasSeenViewport {
  readonly subscribe: (onChange: () => void) => () => void;
  readonly current: () => Viewport;
}

export function createCanvasSeenViewport(
  viewport: Viewport,
): CanvasSeenViewport & { readonly show: (viewport: Viewport) => void } {
  let seen = viewport;
  const listeners = new Set<() => void>();
  return {
    subscribe: (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    current: () => seen,
    show: (next) => {
      if (next.x === seen.x && next.y === seen.y && next.zoom === seen.zoom)
        return;
      seen = next;
      for (const listener of listeners) listener();
    },
  };
}

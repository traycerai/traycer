/**
 * Counted holds on hosted tile records, and the embedded pages that hold one.
 *
 * `SandboxFrame` is drawn far from the canvas too, as in Markdown. This module
 * therefore reads no store and follows none.
 */
import {
  HOSTED_TILE_INSTANCE_ID_ATTRIBUTE,
  HOSTED_TILE_RECORD_SELECTOR,
} from "@/components/epic-canvas/surface-host/hosted-tile-dom";

/** Counted holds on a record, with the record's own listeners. */
export interface TileSurfaceHolds {
  /** Counts one more until the returned release runs (idempotent). */
  readonly hold: (instanceId: string) => () => void;
  readonly isHeld: (instanceId: string) => boolean;
  readonly subscribe: (instanceId: string, listener: () => void) => () => void;
  readonly clear: () => void;
}

export function createTileSurfaceHolds(): TileSurfaceHolds {
  const counts = new Map<string, number>();
  const listenersOf = new Map<string, Set<() => void>>();
  const add = (instanceId: string, change: 1 | -1): void => {
    const count = (counts.get(instanceId) ?? 0) + change;
    if (count > 0) counts.set(instanceId, count);
    else counts.delete(instanceId);
    for (const listener of listenersOf.get(instanceId) ?? []) listener();
  };
  return {
    hold: (instanceId) => {
      add(instanceId, 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        add(instanceId, -1);
      };
    },
    isHeld: (instanceId) => counts.has(instanceId),
    subscribe: (instanceId, listener) => {
      const listeners = listenersOf.get(instanceId) ?? new Set();
      listenersOf.set(instanceId, listeners);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && listenersOf.get(instanceId) === listeners) {
          listenersOf.delete(instanceId);
        }
      };
    },
    clear: () => {
      counts.clear();
      listenersOf.clear();
    },
  };
}

const liveFrames = createTileSurfaceHolds();

/**
 * Counts `frame`, an embedded page, for the record it stands in until the
 * returned release runs. A record that holds one does not rest while hidden
 * (`StableTileSurfaceHost`): at rest the browser tells the page that it is out
 * of view, and a hidden chat's app, artifact page or video plays on. A frame
 * outside every record counts for none.
 */
export function holdTileSurfaceLiveFrame(frame: Element): () => void {
  const instanceId = frame
    .closest(HOSTED_TILE_RECORD_SELECTOR)
    ?.getAttribute(HOSTED_TILE_INSTANCE_ID_ATTRIBUTE);
  if (instanceId === null || instanceId === undefined) return () => undefined;
  return liveFrames.hold(instanceId);
}

export function hasTileSurfaceLiveFrame(instanceId: string): boolean {
  return liveFrames.isHeld(instanceId);
}

export function subscribeTileSurfaceLiveFrames(
  instanceId: string,
  listener: () => void,
): () => void {
  return liveFrames.subscribe(instanceId, listener);
}

export function resetTileSurfaceLiveFramesForTesting(): void {
  liveFrames.clear();
}

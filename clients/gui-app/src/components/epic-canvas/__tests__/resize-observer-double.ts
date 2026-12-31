import { vi } from "vitest";

/** A `ResizeObserver` the test drives: it records what each observer watches and runs a callback only for an element that observer watches. */
export interface ResizeObserverDouble {
  /** Every element any live observer watches, in the order observed. */
  observed(): readonly Element[];
  /** Calls the callback of every live observer that watches `element`, with an entry for it alone. */
  fire(element: Element): void;
  restore(): void;
}

/** The rectangle an element at `top`, `height` tall, reports; width and left are 0. */
export function rectAt(top: number, height: number): DOMRect {
  return {
    x: 0,
    y: top,
    width: 0,
    height,
    top,
    right: 0,
    bottom: top + height,
    left: 0,
    toJSON: () => ({}),
  };
}

function entryFor(target: Element): ResizeObserverEntry {
  const size: ResizeObserverSize = { inlineSize: 0, blockSize: 0 };
  return {
    target,
    contentRect: rectAt(0, 0),
    borderBoxSize: [size],
    contentBoxSize: [size],
    devicePixelContentBoxSize: [size],
  };
}

export function installResizeObserverDouble(): ResizeObserverDouble {
  const live = new Set<DoubleObserver>();
  class DoubleObserver implements ResizeObserver {
    readonly watched: Element[] = [];
    constructor(readonly callback: ResizeObserverCallback) {
      live.add(this);
    }
    observe(element: Element): void {
      this.watched.push(element);
    }
    unobserve(element: Element): void {
      const index = this.watched.indexOf(element);
      if (index >= 0) this.watched.splice(index, 1);
    }
    disconnect(): void {
      live.delete(this);
    }
  }
  vi.stubGlobal("ResizeObserver", DoubleObserver);
  return {
    observed: () => [...live].flatMap((observer) => observer.watched),
    fire: (element) => {
      for (const observer of live) {
        if (!observer.watched.includes(element)) continue;
        observer.callback([entryFor(element)], observer);
      }
    },
    restore: () => {
      vi.unstubAllGlobals();
    },
  };
}

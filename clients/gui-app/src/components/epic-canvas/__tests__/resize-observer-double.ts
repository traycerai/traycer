import { vi } from "vitest";

/** A `ResizeObserver` the test drives: it records what each observer watches and runs a callback only for an element that observer watches. */
export interface ResizeObserverDouble {
  /** Every element any live observer watches, in the order observed. */
  observed(): readonly Element[];
  /** Calls the callback of every live observer that watches `element`, with an entry for it alone. */
  fire(element: Element): void;
  restore(): void;
}

export function installResizeObserverDouble(): ResizeObserverDouble {
  interface Live {
    readonly callback: ResizeObserverCallback;
    readonly watched: Element[];
  }
  const live = new Set<Live>();
  class DoubleObserver {
    private readonly self: Live;
    constructor(callback: ResizeObserverCallback) {
      this.self = { callback, watched: [] };
      live.add(this.self);
    }
    observe(element: Element): void {
      this.self.watched.push(element);
    }
    unobserve(element: Element): void {
      const index = this.self.watched.indexOf(element);
      if (index >= 0) this.self.watched.splice(index, 1);
    }
    disconnect(): void {
      live.delete(this.self);
    }
  }
  vi.stubGlobal("ResizeObserver", DoubleObserver);
  return {
    observed: () => [...live].flatMap((observer) => observer.watched),
    fire: (element) => {
      for (const observer of live) {
        if (!observer.watched.includes(element)) continue;
        const entry: Pick<ResizeObserverEntry, "target"> = { target: element };
        observer.callback([entry as ResizeObserverEntry], observer as never);
      }
    },
    restore: () => {
      vi.unstubAllGlobals();
    },
  };
}

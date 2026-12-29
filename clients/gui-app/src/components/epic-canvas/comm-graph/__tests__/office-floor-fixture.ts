/** The canvas runtime jsdom lacks for the office floor, and its saved view. */
import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { CommGraphTileViewState } from "@/stores/epics/canvas/types";

export const OFFICE_VIEW: CommGraphTileViewState = {
  x: 0,
  y: 0,
  zoom: 1.8,
  mode: "office",
  officeView: "floor",
  officeAutoView: null,
  officeAutoGeneration: null,
  officeCameraView: "floor",
  officeCamera: null,
};

type ObserverEntryLike = { readonly isIntersecting: boolean };
type ObserverCallback = (entries: ReadonlyArray<ObserverEntryLike>) => void;
let activeObserverCallbacks: Array<ObserverCallback> = [];

export class ControllableIntersectionObserver {
  private readonly callback: ObserverCallback;
  constructor(callback: ObserverCallback) {
    this.callback = callback;
    activeObserverCallbacks.push(callback);
  }
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {
    activeObserverCallbacks = activeObserverCallbacks.filter(
      (registered) => registered !== this.callback,
    );
  }
  takeRecords(): ReadonlyArray<ObserverEntryLike> {
    return [];
  }
}

export function setIntersecting(value: boolean): void {
  act(() => {
    for (const callback of activeObserverCallbacks) {
      callback([{ isIntersecting: value }]);
    }
  });
}

function noop2dContext(): unknown {
  const backing: Record<string, unknown> = {};
  return new Proxy(backing, {
    get(_target, prop) {
      if (typeof prop === "symbol") return undefined;
      if (prop === "measureText") {
        return (text: string) => ({ width: text.length * 6 });
      }
      if (prop === "createImageData") {
        return (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height,
        });
      }
      if (prop === "canvas") return document.createElement("canvas");
      if (prop in backing) return backing[prop];
      return () => undefined;
    },
    set(_target, prop, value) {
      if (typeof prop === "string") backing[prop] = value;
      return true;
    },
  });
}

function stubGetContext(factory: () => unknown): () => void {
  const original = Object.getOwnPropertyDescriptor(
    HTMLCanvasElement.prototype,
    "getContext",
  );
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: factory,
  });
  return () => {
    if (original === undefined) {
      Reflect.deleteProperty(HTMLCanvasElement.prototype, "getContext");
      return;
    }
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", original);
  };
}

export function installCanvasRuntime(): {
  step: () => void;
  restore: () => void;
} {
  const context = noop2dContext();
  const restoreGetContext = stubGetContext(() => context);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 1040, 700),
  );
  let nextId = 0;
  const callbacks = new Map<number, FrameRequestCallback>();
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextId += 1;
    callbacks.set(nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => callbacks.delete(id));
  let now = performance.now();
  return {
    step: () => {
      act(() => {
        now += 100;
        const pending = [...callbacks.values()];
        callbacks.clear();
        for (const callback of pending) callback(now);
      });
    },
    restore: restoreGetContext,
  };
}

/** Every observer the floor made, gone: for a suite's `beforeEach`. */
export function resetIntersectionObservers(): void {
  activeObserverCallbacks = [];
}

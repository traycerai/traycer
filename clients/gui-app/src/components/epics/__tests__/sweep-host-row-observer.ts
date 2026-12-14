import { act } from "@testing-library/react";
import { vi } from "vitest";

export type IntersectSweepRow = (
  row: HTMLElement,
  isIntersecting: boolean,
  intersectionRatio: number,
) => void;

/** Deliver only to a currently observed element inside this option. */
export function installSweepRowObserver(): IntersectSweepRow {
  const observers = new Set<SweepRowObserver>();
  class SweepRowObserver implements IntersectionObserver {
    readonly root = null;
    readonly rootMargin = "0px";
    readonly scrollMargin = "0px";
    readonly thresholds: readonly number[];
    readonly targets = new Map<
      Element,
      { isIntersecting: boolean; thresholdIndex: number } | null
    >();

    constructor(
      readonly callback: IntersectionObserverCallback,
      options: IntersectionObserverInit | undefined,
    ) {
      const threshold = options?.threshold ?? 0;
      this.thresholds = typeof threshold === "number" ? [threshold] : threshold;
      observers.add(this);
    }
    observe(target: Element): void {
      if (!this.targets.has(target)) this.targets.set(target, null);
    }
    unobserve(target: Element): void {
      this.targets.delete(target);
    }
    disconnect(): void {
      this.targets.clear();
    }
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }
  vi.stubGlobal("IntersectionObserver", SweepRowObserver);
  return (row, isIntersecting, intersectionRatio) => {
    for (const observer of observers) {
      const target = [...observer.targets.keys()].find((node) =>
        row.contains(node),
      );
      if (!target) continue;
      const previous = observer.targets.get(target);
      const thresholdIndex = observer.thresholds.findIndex(
        (value) => value > intersectionRatio,
      );
      if (
        previous?.isIntersecting === isIntersecting &&
        previous.thresholdIndex === thresholdIndex
      )
        return;
      observer.targets.set(target, { isIntersecting, thresholdIndex });
      const rect = target.getBoundingClientRect();
      const entry: IntersectionObserverEntry = {
        target,
        isIntersecting,
        intersectionRatio,
        boundingClientRect: rect,
        intersectionRect: rect,
        rootBounds: null,
        time: 0,
      };
      act(() => observer.callback([entry], observer));
      return;
    }
    throw new Error(`No observed element in ${row.textContent}`);
  };
}

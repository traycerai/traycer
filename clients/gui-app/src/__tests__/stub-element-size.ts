const propertyRestores: Array<() => void> = [];

/**
 * Overrides a read-only layout size getter on a real DOM element for jsdom
 * tests. Call `restoreElementSizeProps()` in `afterEach`.
 */
export function stubElementSizeProp(
  element: HTMLElement,
  prop: "clientWidth" | "offsetWidth" | "scrollWidth",
  value: number,
): void {
  const previous = Object.getOwnPropertyDescriptor(element, prop);
  Object.defineProperty(element, prop, {
    configurable: true,
    get: () => value,
  });
  propertyRestores.push(() => {
    if (previous === undefined) {
      Reflect.deleteProperty(element, prop);
    } else {
      Object.defineProperty(element, prop, previous);
    }
  });
}

/**
 * Overrides `getBoundingClientRect` on a real DOM element so
 * `DeliverableResizeObserver.deliver()` sees a size change between deliveries.
 * Restored by `restoreElementSizeProps()`.
 */
export function stubElementRectWidth(
  element: HTMLElement,
  width: number,
): void {
  const previous = Object.getOwnPropertyDescriptor(
    element,
    "getBoundingClientRect",
  );
  Object.defineProperty(element, "getBoundingClientRect", {
    configurable: true,
    value: (): DOMRect => ({
      x: 0,
      y: 0,
      width,
      height: 0,
      top: 0,
      left: 0,
      right: width,
      bottom: 0,
      toJSON: () => ({}),
    }),
  });
  propertyRestores.push(() => {
    if (previous === undefined) {
      Reflect.deleteProperty(element, "getBoundingClientRect");
    } else {
      Object.defineProperty(element, "getBoundingClientRect", previous);
    }
  });
}

/** Restores every element size override recorded by `stubElementSizeProp`. */
export function restoreElementSizeProps(): void {
  while (propertyRestores.length > 0) {
    const restore = propertyRestores.pop();
    restore?.();
  }
}

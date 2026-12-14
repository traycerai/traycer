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

/** Restores every element size override recorded by `stubElementSizeProp`. */
export function restoreElementSizeProps(): void {
  while (propertyRestores.length > 0) {
    const restore = propertyRestores.pop();
    restore?.();
  }
}

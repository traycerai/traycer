/**
 * jsdom lays nothing out, so the Hosts list's virtual scroll draws no rows.
 * This gives its scroll pane a 640px height and every other element 36px,
 * enough for the list's rows to draw. It returns the undo.
 */
export function installListLayout(): () => void {
  const previousRect = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "getBoundingClientRect",
  );
  const previousOffset = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "offsetHeight",
  );
  const previousClient = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "clientHeight",
  );
  Object.defineProperty(Element.prototype, "getBoundingClientRect", {
    configurable: true,
    value(this: Element): DOMRect {
      return new DOMRect(0, 0, 280, paneHeight(this));
    },
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return paneHeight(this);
    },
  });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", {
    configurable: true,
    get(this: HTMLElement): number {
      return paneHeight(this);
    },
  });
  return () => {
    restoreProperty(Element.prototype, "getBoundingClientRect", previousRect);
    restoreProperty(HTMLElement.prototype, "offsetHeight", previousOffset);
    restoreProperty(HTMLElement.prototype, "clientHeight", previousClient);
  };
}

function paneHeight(element: Element): number {
  return element.getAttribute("data-testid") === "hosts-virtual-scroll"
    ? 640
    : 36;
}

function restoreProperty(
  target: object,
  key: "getBoundingClientRect" | "offsetHeight" | "clientHeight",
  previous: PropertyDescriptor | undefined,
): void {
  if (previous === undefined) {
    Reflect.deleteProperty(target, key);
    return;
  }
  Object.defineProperty(target, key, previous);
}

/** The closest ancestor of `element` that scrolls up and down, or `null`. */
export function nearestScrollContainer(
  element: HTMLElement,
): HTMLElement | null {
  let parent = element.parentElement;
  while (parent !== null) {
    const overflowY = window.getComputedStyle(parent).overflowY;
    if (
      overflowY === "auto" ||
      overflowY === "scroll" ||
      overflowY === "overlay"
    ) {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

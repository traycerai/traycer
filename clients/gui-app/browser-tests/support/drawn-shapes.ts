import type { Locator } from "@playwright/test";

// Shapes that show beyond the box of their drawing, one with
// `overflow: visible`, in a list scrolled until that box is out of it and some
// of the shape is not.

export const SHAPES_BEYOND_THEIR_DRAWING = [
  {
    shape: "that lies below its drawing's box",
    rect: '<rect x="20" y="85" width="100" height="20" fill="teal"/>',
    scrolledBy: 80,
  },
  {
    shape: "of which only the stroke shows",
    rect: '<rect x="20" y="56" width="100" height="12" fill="teal" stroke="teal" stroke-width="32"/>',
    scrolledBy: 75,
  },
] as const;

/**
 * Puts a list holding a drawing with `rect` where `element` is, the rectangle
 * under the element's `data-tid`, and scrolls the list. The room above keeps
 * the list's edge clear of its page's.
 */
export async function drawInstead(
  element: Locator,
  { rect, scrolledBy }: (typeof SHAPES_BEYOND_THEIR_DRAWING)[number],
): Promise<void> {
  await element.evaluate(
    (replaced, [markup, top]) => {
      const list = document.createElement("div");
      list.style.cssText = "height:40px;overflow:auto;margin-top:60px";
      list.innerHTML = `<svg width="200" height="70" style="display:block;overflow:visible">${markup}</svg><div style="height:300px"></div>`;
      list
        .querySelector("rect")
        ?.setAttribute("data-tid", replaced.getAttribute("data-tid") ?? "");
      replaced.replaceWith(list);
      list.scrollTop = top;
    },
    [rect, scrolledBy] as const,
  );
}

/** Has the drawing that holds `shape` end at its own box, or show past it. */
export async function clipDrawing(
  shape: Locator,
  overflow: "hidden" | "visible",
): Promise<void> {
  await shape.evaluate((rect, value) => {
    const drawing = rect.closest("svg");
    if (drawing !== null) drawing.style.overflow = value;
  }, overflow);
}

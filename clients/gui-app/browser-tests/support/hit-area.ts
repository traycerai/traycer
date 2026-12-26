import type { Locator } from "@playwright/test";

export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** The element's drawn box: what its own size makes it. */
export function boxRect(target: Locator): Promise<Rect> {
  return target.evaluate((node) => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return { x, y, width, height };
  });
}

/**
 * What a finger can press to reach the element: its box joined with its
 * `::before` and `::after` boxes where they are absolutely positioned hit
 * areas. A pseudo's rectangle is read from its computed offsets, size,
 * `transform` and `translate` (Tailwind's `translate-*` utilities set the
 * latter), relative to the element's padding box, its containing block.
 */
export function hitAreaOf(target: Locator): Promise<Rect> {
  return target.evaluate((node) => {
    const box = node.getBoundingClientRect();
    const own = getComputedStyle(node);
    const borderLeft = parseFloat(own.borderLeftWidth);
    const borderTop = parseFloat(own.borderTopWidth);
    let left = box.left;
    let top = box.top;
    let right = box.right;
    let bottom = box.bottom;
    for (const pseudo of ["::before", "::after"]) {
      const style = getComputedStyle(node, pseudo);
      if (style.position !== "absolute") continue;
      if (style.content === "none" || style.content === "normal") continue;
      const matrix = new DOMMatrix(
        style.transform === "none" ? undefined : style.transform,
      );
      // A computed `translate` keeps its percentages, which are of the box.
      const [moveX = "0px", moveY = "0px"] =
        style.translate === "none" ? [] : style.translate.split(" ");
      const shift = (move: string, size: string): number =>
        move.endsWith("%")
          ? (parseFloat(move) / 100) * parseFloat(size)
          : parseFloat(move);
      const x =
        box.left +
        borderLeft +
        parseFloat(style.left) +
        matrix.m41 +
        shift(moveX, style.width);
      const y =
        box.top +
        borderTop +
        parseFloat(style.top) +
        matrix.m42 +
        shift(moveY, style.height);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + parseFloat(style.width));
      bottom = Math.max(bottom, y + parseFloat(style.height));
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  });
}

export function overlaps(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

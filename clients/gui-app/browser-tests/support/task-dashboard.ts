import { expect, type Locator } from "@playwright/test";

import { boxOf, type Box } from "./fixtures.ts";

/** Measures of the task dashboard's colours and of the boxes it lays out. */

/**
 * The contrast of each element's text with what is painted behind it, both
 * read through a canvas, which resolves any colour syntax and alpha.
 */
export function contrasts(
  elements: Locator,
): Promise<ReadonlyArray<{ text: string; ratio: number }>> {
  return elements.evaluateAll((nodes) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (context === null) throw new Error("no 2d context");
    const paint = (colour: string): void => {
      context.fillStyle = colour;
      context.fillRect(0, 0, 1, 1);
    };
    const luminance = (): number => {
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map(
        (value) => {
          const c = value / 255;
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
        },
      );
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    return nodes.map((node) => {
      const chain: Element[] = [];
      for (let at: Element | null = node; at !== null; at = at.parentElement)
        chain.unshift(at);
      paint("white");
      for (const each of chain) paint(getComputedStyle(each).backgroundColor);
      const behind = luminance();
      const style = getComputedStyle(node);
      paint(node instanceof SVGElement ? style.fill : style.color);
      const [light, dark] = [luminance(), behind].sort((a, b) => b - a);
      return {
        text: node.textContent,
        ratio: (light + 0.05) / (dark + 0.05),
      };
    });
  });
}

export function overlap(a: Box, b: Box): boolean {
  return (
    a.x < b.x + b.width - 0.5 &&
    b.x < a.x + a.width - 0.5 &&
    a.y < b.y + b.height - 0.5 &&
    b.y < a.y + a.height - 0.5
  );
}

/** One row of tabs and controls, all inside `surface`, none over another. */
export async function expectOneRow(
  surface: Locator,
  controls: readonly Locator[],
): Promise<void> {
  const outer = await boxOf(surface);
  const boxes: Box[] = [];
  for (const control of controls) boxes.push(await boxOf(control));
  const middle = boxes[0].y + boxes[0].height / 2;
  for (const [index, box] of boxes.entries()) {
    expect(Math.abs(box.y + box.height / 2 - middle)).toBeLessThan(3);
    expect(box.x).toBeGreaterThanOrEqual(outer.x);
    expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width + 0.5);
    for (const other of boxes.slice(index + 1))
      expect(overlap(box, other)).toBe(false);
  }
}

export function sidewaysOverflow(surface: Locator): Promise<number> {
  return surface.evaluate((root) =>
    Math.max(
      0,
      document.documentElement.scrollWidth - window.innerWidth,
      ...[root, ...root.querySelectorAll('[role="tabpanel"]')].map(
        (node) => node.scrollWidth - node.clientWidth,
      ),
    ),
  );
}

import type { Locator } from "@playwright/test";

import { boxRect, hitAreaOf, overlaps, type Rect } from "./hit-area.ts";

export interface MeasuredControl {
  readonly label: string;
  readonly box: Rect;
  readonly hit: Rect;
  /** What a press 1px inside each edge of the hit area reaches instead of this control. */
  readonly missed: ReadonlyArray<string>;
}

export interface MeasuredRow {
  readonly id: string;
  readonly box: Rect;
  /** Where the title's text starts. */
  readonly titleLeft: number;
  readonly controls: ReadonlyArray<MeasuredControl>;
}

export interface TreeRowTarget {
  readonly id: string;
  /** The row's own box: the button or the holder that spans the row. */
  readonly row: Locator;
  /** The row's holder, whose other buttons are its controls. */
  readonly holder: Locator;
  readonly title: Locator;
}

async function missedEdges(
  control: Locator,
  hit: Rect,
): Promise<ReadonlyArray<string>> {
  return control.evaluate(
    (node, area) => {
      const points: ReadonlyArray<readonly [string, number, number]> = [
        ["left", area.x + 1, area.y + area.height / 2],
        ["right", area.x + area.width - 1, area.y + area.height / 2],
        ["top", area.x + area.width / 2, area.y + 1],
        ["bottom", area.x + area.width / 2, area.y + area.height - 1],
      ];
      return points.flatMap(([edge, x, y]) => {
        const found = document.elementFromPoint(x, y);
        if (found !== null && (found === node || node.contains(found))) {
          return [];
        }
        const id = found?.closest("[data-testid]")?.getAttribute("data-testid");
        return [`${edge}: ${found?.tagName ?? "nothing"} ${id ?? ""}`];
      });
    },
    { x: hit.x, y: hit.y, width: hit.width, height: hit.height },
  );
}

/** Every number the old and new trees are compared on, for one row. */
export async function measureRow(target: TreeRowTarget): Promise<MeasuredRow> {
  const buttons = target.holder.getByRole("button");
  const count = await buttons.count();
  const controls: MeasuredControl[] = [];
  for (let index = 0; index < count; index += 1) {
    const button = buttons.nth(index);
    const isRow = await button.evaluate(
      (node, rowId) => node.getAttribute("data-testid") === rowId,
      await target.row.getAttribute("data-testid"),
    );
    if (isRow) continue;
    const hit = await hitAreaOf(button);
    controls.push({
      label:
        (await button.getAttribute("aria-label")) ??
        (await button.getAttribute("data-testid")) ??
        "",
      box: await boxRect(button),
      hit,
      missed: await missedEdges(button, hit),
    });
  }
  return {
    id: target.id,
    box: await boxRect(target.holder),
    titleLeft: (await boxRect(target.title)).x,
    controls,
  };
}

/** True when any two rects of the list overlap. */
export function anyOverlap(rects: ReadonlyArray<Rect>): boolean {
  return rects.some((a, index) =>
    rects.slice(index + 1).some((b) => overlaps(a, b)),
  );
}

import { expect, test, type Locator } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// Browser regression: the label of a select option keeps its row layout.
//
// Radix's `Select.ItemText` destructures `className` and `style` out of its
// props and never renders them, so the label's `flex items-center gap-2` has
// to come from a selector on `SelectItem` that reaches its last child span.
// An icon or badge beside the text sits on one row, centred, 8px apart.
//
// Drives `src/__tests__/browser/select-item-layout.html`.

test.use({ viewport: { width: 600, height: 500 }, actionTimeout: 10_000 });

interface LabelLayout {
  readonly display: string;
  readonly alignItems: string;
  readonly columnGap: string;
  readonly first: Box;
  readonly second: Box;
}

interface Box {
  readonly left: number;
  readonly right: number;
  readonly centreY: number;
}

function labelLayout(item: Locator): Promise<LabelLayout> {
  return item.evaluate((element): LabelLayout => {
    const label = element.querySelector(":scope > span:last-child");
    if (label === null) throw new Error("select item has no label span");
    const style = getComputedStyle(label);
    const boxes = Array.from(label.childNodes).map((node): Box => {
      let rect: DOMRect;
      if (node instanceof Element) {
        rect = node.getBoundingClientRect();
      } else {
        const range = document.createRange();
        range.selectNodeContents(node);
        rect = range.getBoundingClientRect();
      }
      return {
        left: rect.left,
        right: rect.right,
        centreY: rect.top + rect.height / 2,
      };
    });
    if (boxes.length !== 2) throw new Error("label span needs two children");
    return {
      display: style.display,
      alignItems: style.alignItems,
      columnGap: style.columnGap,
      first: boxes[0],
      second: boxes[1],
    };
  });
}

for (const testId of ["icon-first", "badge-last"]) {
  test(`the ${testId} option's label is a centred row with an 8px gap`, async ({
    page,
  }) => {
    await page.goto(fixture("select-item-layout"));
    const item = page.getByTestId(testId);
    await expect(item).toBeVisible();

    const layout = await labelLayout(item);
    expect(layout.display).toBe("flex");
    expect(layout.alignItems).toBe("center");
    expect(layout.columnGap).toBe("8px");
    expect(
      Math.abs(layout.first.centreY - layout.second.centreY),
    ).toBeLessThanOrEqual(1);
    expect(layout.second.left - layout.first.right).toBeCloseTo(8, 0);
  });
}

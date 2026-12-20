import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

interface HorizontalBox {
  readonly left: number;
  readonly right: number;
}

interface ThreadGeometry {
  readonly mark: HorizontalBox;
  readonly content: HorizontalBox;
  readonly elbow: HorizontalBox;
  readonly rails: ReadonlyArray<HorizontalBox>;
}

interface TreeGeometry {
  readonly billing: ThreadGeometry;
  readonly rollback: ThreadGeometry;
  readonly signoff: ThreadGeometry;
  readonly flags: ThreadGeometry;
}

async function treeGeometry(page: Page): Promise<TreeGeometry> {
  return page.evaluate(() => {
    function rowFor(id: string): HTMLElement {
      const row = document.querySelector<HTMLElement>(
        `[data-testid="task-panel-thread-row"][data-sidebar-node-id="${id}"]`,
      );
      if (row === null) throw new Error(`no thread row ${id}`);
      return row;
    }

    function outerWithClass(row: HTMLElement, className: string): HTMLElement {
      for (
        let element = row.parentElement;
        element !== null;
        element = element.parentElement
      ) {
        if (element.classList.contains(className)) return element;
      }
      throw new Error(`no ancestor with ${className}`);
    }

    function horizontalBox(element: Element): HorizontalBox {
      const rect = element.getBoundingClientRect();
      return { left: rect.left, right: rect.right };
    }

    function measure(id: string): ThreadGeometry {
      const row = rowFor(id);
      const mark = row.querySelector<SVGElement>("[data-testid='thread-mark']");
      if (mark === null) throw new Error(`no thread mark in ${id}`);
      const place = outerWithClass(row, "ms-5.5");
      const elbow = outerWithClass(row, "before:-start-3");
      return {
        mark: horizontalBox(mark),
        content: horizontalBox(row),
        elbow: horizontalBox(elbow),
        rails: Array.from(
          place.querySelectorAll('span[aria-hidden][class*="border-s"]'),
          horizontalBox,
        ),
      };
    }

    return {
      billing: measure("thread-billing"),
      rollback: measure("thread-rollback"),
      signoff: measure("thread-signoff"),
      flags: measure("thread-flags"),
    };
  });
}

function lineAt(rail: HorizontalBox, direction: "ltr" | "rtl"): number {
  return direction === "ltr" ? rail.left : rail.right;
}

test("thread nesting and continuation rails follow inline direction", async ({
  page,
}) => {
  await page.goto(
    `${fixture("task-panel-bot-row")}?nested=tree&col=384&theme=dark`,
  );
  await page.waitForFunction("window.__botRowProbe?.ready === true");
  await expect(
    page.getByText("Invoice email wording", { exact: true }),
  ).toBeVisible();
  await nextFrames(page, 3);

  for (const direction of ["ltr", "rtl"] as const) {
    await page.evaluate((value) => {
      document.documentElement.dir = value;
    }, direction);
    await nextFrames(page, 3);
    const tree = await treeGeometry(page);
    const deeperRows = [
      { parent: tree.billing, child: tree.rollback },
      { parent: tree.rollback, child: tree.signoff },
      { parent: tree.billing, child: tree.flags },
    ];

    for (const { parent, child } of deeperRows) {
      if (direction === "ltr") {
        expect(child.mark.left).toBeGreaterThan(parent.mark.left);
      } else {
        expect(child.mark.right).toBeLessThan(parent.mark.right);
      }
    }

    const railRows = [
      { row: tree.rollback, ancestors: [tree.billing] },
      { row: tree.signoff, ancestors: [tree.billing, tree.rollback] },
      { row: tree.flags, ancestors: [tree.billing] },
    ];
    for (const { row, ancestors } of railRows) {
      expect(row.rails).toHaveLength(ancestors.length);
      for (const [level, ancestor] of ancestors.entries()) {
        const rail = row.rails[level];
        const expected =
          direction === "ltr"
            ? ancestor.elbow.left - 12
            : ancestor.elbow.right + 12;
        expect(
          Math.abs(lineAt(rail, direction) - expected),
        ).toBeLessThanOrEqual(0.5);

        if (direction === "ltr") {
          expect(lineAt(rail, direction)).toBeLessThan(row.content.left);
        } else {
          expect(lineAt(rail, direction)).toBeGreaterThan(row.content.right);
        }
      }
    }
  }
});

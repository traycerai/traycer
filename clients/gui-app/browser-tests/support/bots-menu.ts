import { expect, type Page } from "@playwright/test";

type InputMethod = "click" | "tap";

async function expectRows(
  page: Page,
  names: ReadonlyArray<string>,
): Promise<void> {
  const menu = page.getByRole("menu");
  await expect(menu).toBeVisible();
  await menu.evaluate(async (element) => {
    await Promise.all(
      element
        .getAnimations()
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
  await expect(menu).toBeInViewport({ ratio: 1 });

  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    await expect(items.nth(index)).toHaveAccessibleName(name);
  }
  const heightsAndLines = await items.evaluateAll((elements) =>
    elements.map((element) => {
      const textTops = new Set<number>();
      const range = document.createRange();
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const text = walker.currentNode.textContent?.trim();
        if (text === undefined || text.length === 0) continue;
        range.selectNodeContents(walker.currentNode);
        for (const rect of range.getClientRects()) {
          if (rect.width > 0 && rect.height > 0) {
            textTops.add(Math.round(rect.top * 10) / 10);
          }
        }
      }
      return {
        height: element.getBoundingClientRect().height,
        textLines: textTops.size,
      };
    }),
  );
  const office = heightsAndLines[names.indexOf("Office")];
  for (const row of heightsAndLines) {
    expect(row.height).toBe(office.height);
    expect(row.textLines).toBe(1);
  }
}

export async function expectBotsMenuLayout(
  page: Page,
  method: InputMethod,
): Promise<void> {
  const botsMore = page.getByTestId("task-panel-bots-more");
  await botsMore[method]();
  await expectRows(page, ["Workers in 3D", "Office"]);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  const filter = page.getByTestId("task-panel-bots-filter");
  await filter[method]();
  const showWorkers = page.getByRole("menuitemcheckbox", {
    name: "Show workers",
  });
  await expect(showWorkers).toHaveAttribute("aria-checked", "false");
  await showWorkers[method]();
  await expect(showWorkers).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);

  await botsMore[method]();
  await expectRows(page, ["Workers in 3D", "Office", "Collapse all"]);
}

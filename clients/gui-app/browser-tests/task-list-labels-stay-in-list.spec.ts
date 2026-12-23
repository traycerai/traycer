import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __taskListWheelCount?: number;
  }
}

/** The rows of the long section, which scroll under its fixed heading. */
function taskList(page: Page): Locator {
  return page
    .locator("[data-task-list-section]", {
      has: page.getByRole("button", { name: "acme, 59", exact: true }),
    })
    .locator("[data-task-list-section-body]");
}

async function openPopulatedStrip(page: Page): Promise<void> {
  await page.goto(
    `${fixture("app-column-top")}?placement=left&account=1&history=1&wco=mac&host=1&listing=1&group=environment`,
  );
  await page.waitForFunction(() => window.__appColumnTopProbe !== undefined);
  await page.locator("main").waitFor();
  await page.evaluate(() => {
    window.__appColumnTopProbe?.openTabsAcrossSections(60, 59);
  });
  // Each heading carries a screen-reader-only label, which is what the list
  // must hold inside itself. An environment holding no task draws none.
  await expect(page.locator("[data-task-list-section]")).toHaveCount(2);
  await expect(
    page.getByRole("button", { name: "acme, 59", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Personal, 1", exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-task-list-row]")).toHaveCount(60);
  await expect
    .poll(() =>
      taskList(page).evaluate((el) => el.scrollHeight > el.clientHeight),
    )
    .toBe(true);
}

async function expectContainedAbsoluteLabels(
  container: Locator,
): Promise<void> {
  const result = await container.evaluate((scroller) => {
    const outside: string[] = [];
    for (const element of scroller.querySelectorAll<HTMLElement>("*")) {
      if (getComputedStyle(element).position !== "absolute") continue;
      const parent = element.offsetParent;
      if (
        parent !== scroller &&
        (parent === null || !scroller.contains(parent))
      ) {
        outside.push(element.className);
      }
    }
    return outside;
  });
  expect(result).toEqual([]);
}

async function expectDocumentLocked(page: Page): Promise<void> {
  const metrics = await page.evaluate(() => {
    const scrollingElement = document.scrollingElement;
    if (scrollingElement === null) throw new Error("missing scrolling element");
    const column = document.querySelector<HTMLElement>("[data-layout-column]");
    if (column === null) throw new Error("missing app column");
    return {
      documentHeight: scrollingElement.scrollHeight,
      innerHeight: window.innerHeight,
      scrollY: window.scrollY,
      columnTop: column.getBoundingClientRect().top,
    };
  });
  expect(metrics.documentHeight).toBe(metrics.innerHeight);
  expect(metrics.scrollY).toBe(0);
  expect(metrics.columnTop).toBe(0);
}

for (const height of [840, 834]) {
  test(`expanded task labels stay in the overflowing list at 1400x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height });
    await openPopulatedStrip(page);
    await expectDocumentLocked(page);
    // The headings' labels stay in the list, and the rows' in their section.
    await expectContainedAbsoluteLabels(
      page.getByRole("tablist", { name: "Open tabs" }),
    );
    await expectContainedAbsoluteLabels(taskList(page));
  });
}

test("a wheel over the empty surface leaves the document and app column at zero", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1400, height: 834 });
  await openPopulatedStrip(page);
  await page.evaluate(() => {
    window.__taskListWheelCount = 0;
    document
      .querySelector("[data-fixture-surface]")
      ?.addEventListener("wheel", () => {
        window.__taskListWheelCount = (window.__taskListWheelCount ?? 0) + 1;
      });
  });
  const surface = page.locator("[data-fixture-surface]");
  const box = await surface.boundingBox();
  if (box === null) throw new Error("missing main surface geometry");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  await expect
    .poll(() => page.evaluate(() => window.__taskListWheelCount ?? 0))
    .toBeGreaterThan(0);
  await expect
    .poll(async () => {
      const metrics = await page.evaluate(() => {
        const scrollingElement = document.scrollingElement;
        const column = document.querySelector<HTMLElement>(
          "[data-layout-column]",
        );
        if (scrollingElement === null || column === null)
          throw new Error("missing layout geometry");
        return {
          documentRange: scrollingElement.scrollHeight - window.innerHeight,
          scrollY: window.scrollY,
          columnTop: column.getBoundingClientRect().top,
        };
      });
      return metrics;
    })
    .toEqual({ documentRange: 0, scrollY: 0, columnTop: 0 });
});

test("a wheel over the task list scrolls the list itself", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 834 });
  await openPopulatedStrip(page);
  const list = taskList(page);
  const box = await list.boundingBox();
  if (box === null) throw new Error("missing task list geometry");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 400);
  await expect
    .poll(() => list.evaluate((el) => el.scrollTop))
    .toBeGreaterThan(0);
});

test("the collapsed strip has no document scroll range", async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 840 });
  await openPopulatedStrip(page);
  await page.evaluate(
    'import("/src/stores/layout/side-tab-strip-store.ts").then((m) => { m.useSideTabStripStore.setState({ collapsed: true }); })',
  );
  await expect(page.getByTestId("side-tab-strip")).toHaveAttribute(
    "data-collapsed",
    "true",
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const scrollingElement = document.scrollingElement;
        if (scrollingElement === null)
          throw new Error("missing scrolling element");
        return scrollingElement.scrollHeight - window.innerHeight;
      }),
    )
    .toBe(0);
});

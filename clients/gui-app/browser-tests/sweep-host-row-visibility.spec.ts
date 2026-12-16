import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures";

test("Sweep counts start and stop when a row crosses the scroll edge", async ({
  page,
}) => {
  await page.goto(fixture("sweep-host-row-visibility"));
  const row = page.locator("#row");
  const viewport = page.locator("#viewport");
  await expect(row).toHaveAttribute("data-visible", "false");
  const edge = await row.evaluate(
    (node) =>
      new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolve({
            intersecting: entry.isIntersecting,
            ratio: entry.intersectionRatio,
          });
        });
        observer.observe(node);
      }),
  );
  expect(edge).toEqual({ intersecting: true, ratio: 0 });

  await viewport.evaluate((node) => {
    node.scrollTop = 1;
  });
  await expect(row).toHaveAttribute("data-visible", "true");
  await viewport.evaluate((node) => {
    node.scrollTop = 0;
  });
  await expect(row).toHaveAttribute("data-visible", "false");
});

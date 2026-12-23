import { expect, test, type Locator, type Page } from "@playwright/test";

const FIXTURE = "/src/__tests__/browser/model-routing-page.html";

async function open(
  page: Page,
  size: { readonly width: number; readonly height: number },
  search: string,
): Promise<Locator> {
  await page.setViewportSize(size);
  await page.goto(`${FIXTURE}${search}`);
  const pane = page.getByTestId("settings-pane");
  await expect(pane).toBeVisible({ timeout: 90_000 });
  return pane;
}

for (const height of [560, 860]) {
  for (const search of ["", "?tiers=40"]) {
    test(`keeps every control on screen at ${String(height)}px${search}`, async ({
      page,
    }) => {
      const pane = await open(page, { width: 960, height }, search);
      await expect(
        page.getByRole("button", { name: "New tier" }),
      ).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole("combobox", {
          name: "Tier for a model that isn’t in any tier",
        }),
      ).toBeInViewport({ ratio: 1 });
      const overflow = await pane.evaluate(
        (element) => element.scrollHeight - element.clientHeight,
      );
      expect(overflow).toBe(0);
    });
  }
}

test("scrolls a long tier to its last control", async ({ page }) => {
  await open(page, { width: 960, height: 560 }, "?tiers=40");
  await page.getByRole("button", { name: /^tier-1\b/ }).click();
  const addModel = page.getByRole("button", { name: "Add model" });
  await expect(addModel).not.toBeInViewport();

  await page.mouse.move(600, 380);
  await page.mouse.wheel(0, 5_000);

  await expect(addModel).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "Change" })).toBeInViewport({
    ratio: 1,
  });
  await expect(page.getByRole("textbox", { name: "Tier name" })).toBeInViewport(
    { ratio: 1 },
  );
});

test("centres its loading mark in the pane", async ({ page }) => {
  const pane = await open(page, { width: 960, height: 860 }, "?loading");
  const mark = page.getByText("Loading model routing…");
  const [outer, inner] = await Promise.all([
    pane.boundingBox(),
    mark.boundingBox(),
  ]);
  if (outer === null || inner === null) throw new Error("nothing painted");
  expect(inner.x + inner.width / 2).toBeCloseTo(outer.x + outer.width / 2, 0);
  expect(Math.abs(inner.y - (outer.y + outer.height / 2))).toBeLessThan(40);
});

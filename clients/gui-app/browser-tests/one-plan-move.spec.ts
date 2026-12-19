import { expect, test } from "@playwright/test";
import { boxOf, fixture } from "./support/fixtures.ts";

test("long move reviews scroll between fixed controls within the safe viewport", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(fixture("one-plan-move"));
  const dialog = page.getByRole("dialog", { name: "Move Studio to Personal" });
  const body = dialog.getByTestId("one-plan-move-review-body");
  const title = dialog.getByRole("heading", {
    name: "Move Studio to Personal",
  });
  const confirm = dialog.getByRole("button", { name: "Move to Personal" });
  const last = body.getByText("Tool 24", { exact: true });
  await expect(confirm).toBeVisible();
  const waitForLayout = async (): Promise<void> => {
    await dialog.evaluate(async (node) => {
      await document.fonts.ready;
      await Promise.all(
        node.getAnimations().map((animation) => animation.finished),
      );
    });
  };
  await waitForLayout();

  const bounds = await boxOf(dialog);
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.y).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(1280);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(720);
  const top = await boxOf(title);
  const bottom = await boxOf(confirm);
  await expect(last).not.toBeInViewport();
  await body.hover();
  await page.mouse.wheel(0, 5000);
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await body.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
  expect(await boxOf(title)).toEqual(top);
  expect(await boxOf(confirm)).toEqual(bottom);
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(confirm).toBeInViewport({ ratio: 1 });

  await page.setViewportSize({ width: 640, height: 480 });
  for (const left of [60, 0]) {
    await page.evaluate((inset) => {
      const { style } = document.documentElement;
      style.setProperty("--safe-area-inset-left", String(inset) + "px");
      style.setProperty("--safe-area-inset-right", String(60 - inset) + "px");
    }, left);
    await waitForLayout();
    const landscape = await boxOf(dialog);
    expect(landscape.x).toBeGreaterThanOrEqual(left);
    expect(landscape.x + landscape.width).toBeLessThanOrEqual(580 + left);
    await expect(title).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
  }
});

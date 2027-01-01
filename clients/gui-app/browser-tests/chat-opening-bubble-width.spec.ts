import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames, pinFixtureDate } from "./support/fixtures";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

async function replyAt(page: Page, scope: string, width: number) {
  await page.goto(
    fixture("courier-bubble-line-room") +
      "?scope=" +
      scope +
      "&width=" +
      String(width),
  );
  await page.waitForFunction(() => window.__courierBubbleLineRoom?.ready);
  const sentence =
    "I'm in #support and get every message there. I'll answer what I can and bring billing to you.";
  const text = scope === "late" ? sentence : sentence.repeat(2);
  await page.evaluate(
    (value) => window.__courierBubbleLineRoom?.setRunningText(value),
    text,
  );
  const bubble = page
    .locator("[data-courier-bubble]")
    .filter({ hasText: text })
    .first();
  await expect(bubble).toBeInViewport();
  await nextFrames(page, 4);
  return bubble;
}

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 960 },
]) {
  const width = Math.min(840, viewport.width);
  test.describe(String(viewport.width), () => {
    test.use({ viewport });
    for (const mode of ["unlisted", "readonly", "none", "listed"]) {
      test("keeps the settled width for " + mode, async ({ page }) => {
        const bubble = await replyAt(page, mode, width);
        const box = await bubble.boundingBox();
        const desktop = mode === "listed" ? 715 : 763;
        expect(box?.width).toBe(viewport.width === 390 ? 348 : desktop);
      });
    }
    test("keeps Detailed rows at their normal width", async ({ page }) => {
      await page.goto(
        fixture("courier-old-chat-eye") + "?history=new&detailed",
      );
      const row = page
        .locator("[data-row-key]")
        .filter({ hasText: "Now add a tag to it" })
        .first();
      await expect(row).toBeVisible();
      const box = await row.boundingBox();
      expect(box?.width).toBe(viewport.width === 390 ? 380 : 750);
    });
    test("a late bot identity keeps the first screen in place", async ({
      page,
    }) => {
      const bubble = await replyAt(page, "late", width);

      const positions = () =>
        page
          .locator("[data-row-key]")
          .evaluateAll((rows) =>
            rows
              .map((row) => [
                row.getAttribute("data-row-key"),
                Math.round(row.getBoundingClientRect().top),
                Math.round(row.getBoundingClientRect().height),
              ])
              .filter(
                ([, y]) => typeof y === "number" && y > 0 && y < innerHeight,
              ),
          );
      const initial = await positions();
      const box = await bubble.boundingBox();
      await expect(bubble).not.toHaveAttribute("data-courier-bubble-box");
      await page.evaluate(() => window.__courierBubbleLineRoom?.bindScope());
      await expect(bubble).toHaveAttribute("data-courier-bubble-box", "");
      await nextFrames(page, 3);
      expect(await bubble.boundingBox()).toEqual(box);
      expect(await positions()).toEqual(initial);
    });
  });
}

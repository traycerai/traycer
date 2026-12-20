import { expect, test, type Locator } from "@playwright/test";
import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";
import type { DeferredView } from "./support/deferred-trigger-probe.d.ts";

const WIDTHS = [390, 768, 1280] as const;
const WAITING = "Waiting for someone who can approve.";
const FAILED = "Couldn't check this trigger. Reopen the chat to try again.";

async function expectInside(element: Locator, width: number): Promise<void> {
  const fit = await element.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return {
      left: box.left,
      right: box.right,
      scrollWidth: node.scrollWidth,
      clientWidth: node.clientWidth,
    };
  });
  expect(fit.left).toBeGreaterThanOrEqual(0);
  expect(fit.right).toBeLessThanOrEqual(width);
  expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth);
}

// The app's transcript column is narrowest on the split tablet (768px), so the
// sentence has to wrap there beside the one control an approver always has.
for (const view of [
  "focused",
  "detailed",
] as const satisfies readonly DeferredView[]) {
  test(`${view}: the waiting and failed-lookup sentences wrap inside the card and the dismiss press sends once`, async ({
    page,
  }) => {
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 844 });
      await page.goto(`${fixture("trigger-proposal-card")}?deferred`);
      await page.waitForFunction(
        () => window.__deferredTrigger?.ready === true,
      );
      await page.evaluate(async () => {
        await document.fonts.ready;
      });
      for (const [status, sentence] of [
        [null, WAITING],
        ["failed", FAILED],
      ] as const) {
        await page.evaluate(
          (scenario) => {
            window.__deferredTrigger?.show(scenario);
          },
          { view, status },
        );
        const card = page
          .getByTestId("deferred-column")
          .locator("[data-request-card], [role=group]");
        await expect(card.getByRole("status")).toHaveText(sentence);
        await nextFrames(page, 2);
        await expectInside(card, width);
        await expectInside(card.getByRole("status"), width);
        await expect(card.getByRole("button")).toHaveCount(1);

        const dismiss = card.getByRole("button", {
          name: view === "focused" ? "Dismiss" : "Not now",
          exact: true,
        });
        await expect(dismiss).toBeInViewport({ ratio: 0.99 });
        const point = await centreOf(dismiss);
        await page.mouse.click(point.x, point.y);
        await expect(dismiss).toBeDisabled();
        const sent = await page.evaluate(
          () => window.__deferredTrigger?.frames() ?? [],
        );
        expect(
          sent.filter((frame) => frame.kind === "dismissWaitingTrigger"),
        ).toHaveLength(1);
      }
    }
  });
}

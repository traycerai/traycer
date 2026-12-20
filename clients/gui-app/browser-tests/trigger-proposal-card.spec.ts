import { expect, test, type Locator } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

async function expectNoOverflow(card: Locator, width: number): Promise<void> {
  const bounds = await card.evaluate((element) => ({
    left: element.getBoundingClientRect().left,
    right: element.getBoundingClientRect().right,
    scrollWidth: element.scrollWidth,
    clientWidth: element.clientWidth,
  }));
  expect(bounds.left).toBeGreaterThanOrEqual(0);
  expect(bounds.right).toBeLessThanOrEqual(width);
  expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.clientWidth);
}

for (const width of [390, 768, 1280]) {
  test(`trigger proposal actions fit at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 720 });
    await page.goto(fixture("trigger-proposal-card"));
    const card = page.getByTestId("trigger-proposal");
    await expect(card).toBeVisible();
    await nextFrames(page, 2);

    await expect(card).toContainText("Issue created");
    await expect(card).toContainText("checkout-web");
    await expect(card).toContainText("Not connected");
    await expect(card.getByText("Level · fatal")).toBeVisible();
    await expect(card.getByRole("button", { name: "Not now" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Connect" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Allow" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Manage" })).toHaveCount(0);
    await expectNoOverflow(card, width);

    await card.getByRole("button", { name: "Connect" }).click();
    await expect(card.getByRole("button", { name: "Allow" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Not now" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Connect" })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Manage" })).toHaveCount(0);
    await expectNoOverflow(card, width);

    await card.getByRole("button", { name: "Allow" }).click();
    await expect(card).toContainText("Trigger added");
    await expect(card.getByRole("button", { name: "Manage" })).toBeVisible();
    await expect(card.getByRole("button", { name: "Not now" })).toHaveCount(0);
    await expectNoOverflow(card, width);
  });
}

test.describe("pending requests in narrow touch columns", () => {
  test.use({
    hasTouch: true,
    locale: "en-US",
  });

  test("every pending request header and the Detailed connector card fit", async ({
    page,
  }) => {
    await page.goto(`${fixture("trigger-proposal-card")}?pending-requests`);
    const requests = page.locator("[data-request-card]");
    await expect(requests).toHaveCount(5);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    for (const width of [390, 768]) {
      await page.setViewportSize({ width, height: 844 });
      await nextFrames(page, 2);
      await expect(requests.first()).toHaveJSProperty(
        "offsetWidth",
        width === 390 ? 204 : 111,
      );
      for (const card of await requests.all()) {
        await expectNoOverflow(card, width);
        const time = card.locator("time");
        await expect(time).toHaveText(/^12:01\sAM$/);
        const fits = await time.evaluate((element) => {
          const header = element.parentElement;
          if (!header) throw new Error("Missing request header");
          return (
            header.scrollWidth <= header.clientWidth &&
            element.getBoundingClientRect().right <=
              header.getBoundingClientRect().right + 0.5
          );
        });
        expect(fits, (await card.getAttribute("aria-label")) ?? "request").toBe(
          true,
        );
      }

      const connector = page.getByTestId("connector-proposal");
      const focused = requests.filter({ has: connector });
      const detailed = page.locator("main > [data-testid=connector-proposal]");
      for (const card of [focused, detailed]) {
        await expectNoOverflow(card, width);
        await expect(card).toContainText("Sentry");
        for (const name of ["Connect", "Dismiss"]) {
          const button = card.getByRole("button", { name, exact: true });
          await expect(button).toBeVisible();
          await button.scrollIntoViewIfNeeded();
          await expect(button).toBeInViewport({ ratio: 0.99 });
        }
      }
    }
  });
});

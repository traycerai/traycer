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
    await expect(card.getByText("Fatal", { exact: true })).toBeVisible();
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

test("the resume card fits at 390px and 1280px", async ({ page }) => {
  await page.goto(`${fixture("trigger-proposal-card")}?resume`);
  const card = page.getByTestId("trigger-proposal");
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await nextFrames(page, 2);
    await expect(card.getByText("Resume trigger")).toBeVisible();
    await expect(card.getByText("checkout-web · Issue created")).toBeVisible();
    await expect(card.getByText("Fatal", { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Not now" })).toBeInViewport({
      ratio: 0.99,
    });
    await expect(card.getByRole("button", { name: "Connect" })).toBeInViewport({
      ratio: 0.99,
    });
    await expectNoOverflow(card, width);
  }
});

test("a settled trigger's row shows its filter whole on a phone and a desktop", async ({
  page,
}) => {
  await page.goto(`${fixture("trigger-proposal-card")}?settled`);
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 720 });
    await nextFrames(page, 2);
    for (const { key, text } of [
      {
        key: "one-level",
        text: "Sentry · checkout-web · Issue created · Fatal",
      },
      {
        key: "all-projects",
        text: "Sentry · All projects · Issue created · All levels",
      },
      {
        key: "long",
        text: "Sentry · payments-and-checkout-service-production · Issue created · Fatal, Error, Warning",
      },
    ]) {
      const card = page.getByTestId(key).locator("[data-request-card]");
      const subject = card.getByText(text, { exact: true });
      await expect(subject).toBeVisible();
      await expectNoOverflow(subject, width);
      await expectNoOverflow(card, width);
    }
  }
});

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
        const question = (await card.getAttribute("aria-label")) === "Question";
        await expect(time).toHaveText(
          question ? /^Sep 18, 2025, 12:01\sAM$/ : /^12:01\sAM$/,
        );
        await expect(
          card.getByRole("button", { name: /question$/ }),
        ).toHaveCount(question ? 2 : 0);
        const fits = await time.evaluate((element) => {
          const header = element.parentElement;
          if (!header) throw new Error("Missing request header");
          const edge = header.getBoundingClientRect();
          // The header's visible parts, the pager's own controls among them.
          const parts = Array.from(
            header.querySelectorAll(":scope > span, button, [aria-live], time"),
          ).map((part) => part.getBoundingClientRect());
          return (
            header.scrollWidth <= header.clientWidth &&
            parts.every(
              (rect, index) =>
                rect.left >= edge.left - 0.5 &&
                rect.right <= edge.right + 0.5 &&
                parts
                  .slice(0, index)
                  .every(
                    (other) =>
                      rect.left >= other.right - 0.5 ||
                      rect.right <= other.left + 0.5 ||
                      rect.top >= other.bottom - 0.5 ||
                      rect.bottom <= other.top + 0.5,
                  ),
            )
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
        for (const name of ["Not now", "Connect"]) {
          const button = card.getByRole("button", { name, exact: true });
          await expect(button).toBeVisible();
          await button.scrollIntoViewIfNeeded();
          await expect(button).toBeInViewport({ ratio: 0.99 });
        }
      }
    }
  });
});

test.describe("trigger status copy in transcript columns", () => {
  test.use({ hasTouch: true, locale: "en-US" });

  const STATUS_CASES = [
    {
      key: "scope",
      text: "No longer available. Ask the bot to propose this trigger again.",
    },
    {
      key: "new",
      text: "Ask the bot to propose this trigger again.",
    },
    {
      key: "disconnected",
      text: "Sentry is disconnected. Reconnect it in Connectors.",
    },
  ] as const;

  test("trigger recovery messages wrap within the card in both views", async ({
    page,
  }) => {
    await page.goto(`${fixture("trigger-proposal-card")}?trigger-statuses`);
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    for (const width of [390, 768, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await nextFrames(page, 2);
      for (const view of ["focused", "detailed"] as const) {
        for (const { key, text } of STATUS_CASES) {
          const holder = page.getByTestId(`${view}-${key}`);
          const card = holder.locator("[data-request-card], [role=group]");
          await expectNoOverflow(card, width);
          const status = card.getByRole("status");
          await expect(status).toHaveText(text);
          await expect(status).toBeVisible();
          await expectNoOverflow(status, width);
          if (view === "focused" && key === "disconnected") {
            await expect(card.locator("[data-settled-toggle]")).toHaveAttribute(
              "aria-expanded",
              "false",
            );
          }
        }
      }
    }
  });
});

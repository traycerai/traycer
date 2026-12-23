import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __connectorFocus?: {
      readonly writes: () => readonly string[];
      readonly answer: () => void;
      readonly refuse: () => void;
      readonly disconnectElsewhere: (id: string) => Promise<void>;
    };
  }
}

const SERVICES = [
  {
    disconnects: "a whole service",
    id: "slack",
    name: "Slack",
    asks: false,
    offers: "Connect",
  },
  {
    disconnects: "a service's tools alone",
    id: "notion",
    name: "Notion",
    asks: false,
    offers: "Connect",
  },
  {
    disconnects: "a service with events alone",
    id: "discord",
    name: "Discord",
    asks: false,
    offers: "Connect",
  },
  {
    disconnects: "a whole service after asking",
    id: "pagerduty",
    name: "PagerDuty",
    asks: true,
    offers: "Connect",
  },
  {
    disconnects: "a removed server",
    id: "square",
    name: "Square",
    asks: true,
    offers: "Add",
  },
];

function buttonIn(page: Page, service: string, name: string): Locator {
  return page
    .getByRole("listitem")
    .filter({ hasText: service })
    .getByRole("button", { name, exact: true });
}

/** Presses from the keyboard, so focus is on the button when it is pressed. */
async function press(button: Locator): Promise<void> {
  await expect(button).toBeEnabled();
  await button.press("Enter");
}

async function sent(page: Page): Promise<void> {
  await page.waitForFunction(
    () => window.__connectorFocus?.writes().length === 1,
  );
}

async function disconnect(
  page: Page,
  service: (typeof SERVICES)[number],
): Promise<void> {
  await page.goto(fixture("connector-focus"));
  await press(buttonIn(page, service.name, "Disconnect"));
  if (service.asks)
    await press(
      page.getByRole("dialog").getByRole("button", { name: "Disconnect" }),
    );
  await sent(page);
}

async function answer(page: Page): Promise<void> {
  await page.evaluate(() => window.__connectorFocus?.answer());
}

test("Turn on hands focus to Disconnect", async ({ page }) => {
  await page.goto(fixture("connector-focus"));
  await press(buttonIn(page, "Sentry", "Turn on Sentry"));
  await sent(page);
  await answer(page);

  await expect(buttonIn(page, "Sentry", "Disconnect")).toBeFocused();
});

for (const service of SERVICES) {
  test(`disconnecting ${service.disconnects} hands focus to ${service.offers}`, async ({
    page,
  }) => {
    await disconnect(page, service);
    await answer(page);

    await expect(buttonIn(page, service.name, service.offers)).toBeFocused();
  });
}

for (const service of SERVICES.filter(({ id }) =>
  ["slack", "notion", "square"].includes(id),
)) {
  test(`a refused disconnect of ${service.disconnects} leaves focus alone when the service disconnects later`, async ({
    page,
  }) => {
    await disconnect(page, service);
    await page.evaluate(() => window.__connectorFocus?.refuse());
    await expect(buttonIn(page, service.name, "Disconnect")).toBeEnabled();
    await page.evaluate(
      (id) => window.__connectorFocus?.disconnectElsewhere(id),
      service.id,
    );
    await expect(buttonIn(page, service.name, service.offers)).toBeEnabled();
    await nextFrames(page, 2);

    await expect(
      buttonIn(page, service.name, service.offers),
    ).not.toBeFocused();
  });
}

for (const { service, action, then } of [
  { service: "Sentry", action: "Turn on Sentry", then: "Disconnect" },
  { service: "Slack", action: "Disconnect", then: "Connect" },
]) {
  test(`focus stays in the search box when the person moves there during ${action}`, async ({
    page,
  }) => {
    await page.goto(fixture("connector-focus"));
    await press(buttonIn(page, service, action));
    await sent(page);
    const search = page.getByRole("searchbox", { name: "Search connectors" });
    await search.click();
    await answer(page);
    await expect(buttonIn(page, service, then)).toBeEnabled();
    await nextFrames(page, 2);

    await expect(search).toBeFocused();
  });
}

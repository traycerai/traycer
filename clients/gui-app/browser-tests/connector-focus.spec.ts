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
    offers: "Connect",
  },
  {
    disconnects: "a service's tools alone",
    id: "notion",
    name: "Notion",
    offers: "Connect",
  },
  {
    disconnects: "a service with events alone",
    id: "discord",
    name: "Discord",
    offers: "Connect",
  },
  {
    disconnects: "a whole service with a pasted token",
    id: "pagerduty",
    name: "PagerDuty",
    offers: "Connect",
  },
  {
    disconnects: "a removed server",
    id: "square",
    name: "Square",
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
  await expect
    .poll(() => page.evaluate(() => window.__connectorFocus?.writes().length))
    .toBe(1);
}

async function turnOn(page: Page, service: string): Promise<void> {
  await page.goto(fixture("connector-focus"));
  await press(buttonIn(page, service, `Turn on ${service}`));
  await sent(page);
}

/** Disconnects a service and answers the question that opens first. */
async function disconnect(page: Page, service: string): Promise<void> {
  await page.goto(fixture("connector-focus"));
  await press(buttonIn(page, service, "Disconnect"));
  await press(
    page.getByRole("dialog").getByRole("button", { name: "Disconnect" }),
  );
  await sent(page);
}

async function answer(page: Page): Promise<void> {
  await page.evaluate(() => window.__connectorFocus?.answer());
}

test("Turn on hands focus to Disconnect", async ({ page }) => {
  await turnOn(page, "Sentry");
  await answer(page);

  await expect(buttonIn(page, "Sentry", "Disconnect")).toBeFocused();
});

for (const service of SERVICES) {
  test(`disconnecting ${service.disconnects} hands focus to ${service.offers}`, async ({
    page,
  }) => {
    await disconnect(page, service.name);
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
    await disconnect(page, service.name);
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

for (const { action, start, service, then } of [
  { action: "Turn on", start: turnOn, service: "Sentry", then: "Disconnect" },
  {
    action: "Disconnect",
    start: disconnect,
    service: "Slack",
    then: "Connect",
  },
]) {
  test(`focus stays in the search box when the person moves there during ${action}`, async ({
    page,
  }) => {
    await start(page, service);
    const search = page.getByRole("searchbox", { name: "Search connectors" });
    await search.click();
    await answer(page);
    await expect(buttonIn(page, service, then)).toBeEnabled();
    await nextFrames(page, 2);

    await expect(search).toBeFocused();
  });
}

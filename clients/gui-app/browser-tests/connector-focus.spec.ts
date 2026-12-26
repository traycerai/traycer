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
  { disconnects: "a whole service", id: "slack", name: "Slack" },
  { disconnects: "a service's tools alone", id: "notion", name: "Notion" },
  {
    disconnects: "a service with events alone",
    id: "discord",
    name: "Discord",
  },
  {
    disconnects: "a whole service with a pasted token",
    id: "pagerduty",
    name: "PagerDuty",
  },
  { disconnects: "a removed server", id: "square", name: "Square" },
];

/** A connector's tile or its row, whichever the page draws. */
function connector(page: Page, id: string): Locator {
  return page.locator(`li[data-connector="${id}"]`);
}

function buttonIn(page: Page, id: string, name: string): Locator {
  return connector(page, id).getByRole("button", { name, exact: true });
}

const tile = (page: Page, id: string, name: string): Locator =>
  connector(page, id).getByRole("button", {
    name: `Connect ${name}`,
    exact: true,
    includeHidden: true,
  });

const yoursTab = (page: Page, count: number): Locator =>
  page.getByRole("tab", { name: `Your connectors ${String(count)}` });

const more = (page: Page, id: string, name: string): Locator =>
  buttonIn(page, id, `More for ${name}`);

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

async function turnOn(page: Page, id: string, name: string): Promise<void> {
  await page.goto(fixture("connector-focus"));
  await press(buttonIn(page, id, `Turn on ${name}`));
  await sent(page);
}

/** Disconnects a service from its menu and answers the question that opens. */
async function disconnect(page: Page, id: string, name: string): Promise<void> {
  await page.goto(fixture("connector-focus"));
  await press(more(page, id, name));
  await press(page.getByRole("menuitem", { name: "Disconnect", exact: true }));
  await press(
    page.getByRole("dialog").getByRole("button", { name: "Disconnect" }),
  );
  await sent(page);
}

async function answer(page: Page): Promise<void> {
  await page.evaluate(() => window.__connectorFocus?.answer());
}

test("Turn on keeps focus on the row, on its menu", async ({ page }) => {
  await turnOn(page, "sentry", "Sentry");
  await answer(page);

  await expect(more(page, "sentry", "Sentry")).toBeFocused();
});

for (const service of SERVICES) {
  test(`disconnecting ${service.disconnects} hands focus to your connectors' tab`, async ({
    page,
  }) => {
    await disconnect(page, service.id, service.name);
    await answer(page);

    await expect(yoursTab(page, 5)).toBeFocused();
  });
}

for (const service of SERVICES.filter(({ id }) =>
  ["slack", "notion", "square"].includes(id),
)) {
  test(`a refused disconnect of ${service.disconnects} leaves no claim on focus when the service disconnects later`, async ({
    page,
  }) => {
    await disconnect(page, service.id, service.name);
    await page.evaluate(() => window.__connectorFocus?.refuse());
    await expect(more(page, service.id, service.name)).toBeFocused();
    // The person has moved on to another connector's menu.
    const elsewhere = more(page, "pagerduty", "PagerDuty");
    await elsewhere.focus();
    await page.evaluate(
      (id) => window.__connectorFocus?.disconnectElsewhere(id),
      service.id,
    );
    await expect(tile(page, service.id, service.name)).toBeEnabled();
    await nextFrames(page, 2);

    await expect(elsewhere).toBeFocused();
  });
}

const searchBox = (page: Page): Locator =>
  page.getByRole("searchbox", { name: "Search connectors" });

test("focus stays in the search box when the person moves there during Turn on", async ({
  page,
}) => {
  await turnOn(page, "sentry", "Sentry");
  await searchBox(page).click();
  await answer(page);
  await expect(more(page, "sentry", "Sentry")).toBeEnabled();
  await expect(buttonIn(page, "sentry", "Turn on Sentry")).toHaveCount(0);
  await nextFrames(page, 2);

  await expect(searchBox(page)).toBeFocused();
});

test("focus stays in the search box when the person moves there during Disconnect", async ({
  page,
}) => {
  await disconnect(page, "slack", "Slack");
  await searchBox(page).click();
  await answer(page);
  await expect(tile(page, "slack", "Slack")).toBeEnabled();
  await nextFrames(page, 2);

  await expect(searchBox(page)).toBeFocused();
});

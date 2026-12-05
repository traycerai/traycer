import { expect, test, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// A message the person sends into a bot's chat, drawn under the Courier skin
// (the bubble view), shows at once as on its way: the bubble and its
// "Sending…" mark, before the host has accepted it.

async function openCourier(page: Page): Promise<void> {
  await page.goto(`${fixture("chat-send-follow")}?courier`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => {
    window.__followDriver?.open("idle");
  });
}

test("a message sent into a bot's chat is drawn as sending before the host accepts it", async ({
  page,
}) => {
  await openCourier(page);
  await page.getByRole("textbox").click();
  await page.keyboard.type("a message on its way");
  await page.keyboard.press("Enter");
  await expect(page.getByText("a message on its way")).toBeVisible();
  await expect(page.getByText("Sending…")).toBeVisible();
});

// A message parked for a chat its host dropped the records of: built and
// handed on as the tile does, it is drawn as on its way while nothing is
// sent and the host has not been asked yet.
test("a message parked for a chat whose host dropped its records is drawn as sending", async ({
  page,
}) => {
  await openCourier(page);
  await page.evaluate(() => {
    window.__followDriver?.park("a message parked for its host");
  });
  await expect(page.getByText("a message parked for its host")).toBeVisible();
  await expect(page.getByText("Sending…")).toBeVisible();
});

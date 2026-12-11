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

// A message sent into a bot's chat while a turn runs is steered into it, and
// the host lists it as waiting: it stays the one sent message with its
// "Sending…" mark, and the queue panel lists no row for it.
test("a message sent while a turn runs stays a sending message and is not listed as a queued row", async ({
  page,
}) => {
  await page.goto(`${fixture("chat-send-follow")}?courier`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
  await page.getByRole("textbox").click();
  await page.keyboard.type("a message sent while it works");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => window.__followDriver?.lastMessageId() !== null,
  );
  const messageId = await page.evaluate(
    () => window.__followDriver?.lastMessageId() ?? null,
  );
  expect(messageId).not.toBeNull();
  await page.evaluate((id) => {
    if (id !== null) window.__followDriver?.host.queueAdded(id);
  }, messageId);

  await expect(page.getByText("a message sent while it works")).toHaveCount(1);
  await expect(page.getByText("Sending…")).toBeVisible();
  await expect(page.getByTestId("queued-message-row")).toHaveCount(0);
});

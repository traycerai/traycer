import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

// A message the person sends into a bot's chat, drawn under the Courier skin
// (the bubble view), shows at once as on its way: the bubble and its
// "Sending…" mark, before the host has accepted it. Once the host has a
// message the turn has not taken, it reads "Sent · waiting for" the bot.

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

// A message sent into a bot's chat while a turn runs is steered into it. Until
// the host lists it as waiting it reads "Sending…"; then it is the one sent
// message with "Sent · waiting for" the bot, and the queue panel lists no row
// for it.
test("a message sent while a turn runs reads sent and waiting for the bot once the host has it, and is not listed as a queued row", async ({
  page,
}) => {
  const messageId = await sendWhileRunning(page, "?courier", "while it works");

  await expect(page.getByText("while it works")).toHaveCount(1);
  await expect(page.getByText("Sending…")).toBeVisible();
  await queueOnHost(page, messageId);

  await expect(page.getByText("while it works")).toHaveCount(1);
  await expect(waitingLine(page, "Sent · waiting for the bot")).toBeVisible();
  await expect(page.getByText("Sending…")).toHaveCount(0);
  await expect(page.getByTestId("queued-message-row")).toHaveCount(0);
});

// The bot's name is the one the chat's scope gives; once the turn takes the
// message (its queue drops it, then the host stores it) the line is gone.
test("a waiting message names its bot, and loses the line when the turn takes it", async ({
  page,
}, testInfo) => {
  const messageId = await sendWhileRunning(
    page,
    "?courier&bot=Deploy%20bot",
    "take this next",
  );
  await queueOnHost(page, messageId);
  const line = waitingLine(page, "Sent · waiting for Deploy bot");
  await expect(line).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("waiting-desktop.png") });

  await deliverOnHost(page, messageId, "Sent · waiting for Deploy bot");
  await expect(page.getByText("take this next")).toHaveCount(1);
  await expect(page.getByText(/Sending/u)).toHaveCount(0);
});

// On a phone a long bot name must not wrap the line to a second one or push
// the bubble's actions off it: the name ends in an ellipsis.
test("at 390 px a long bot name keeps the waiting line to one line", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 800 });
  const name = "Quarterly infrastructure reliability and cost review assistant";
  const messageId = await sendWhileRunning(
    page,
    `?courier&bot=${encodeURIComponent(name)}`,
    "a phone message",
  );
  await queueOnHost(page, messageId);
  const line = waitingLine(page, `Sent · waiting for ${name}`);
  await expect(line).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("waiting-390.png") });

  const shape = await line.evaluate((node) => {
    const el = node as HTMLElement;
    return {
      lineHeight: parseFloat(getComputedStyle(el).lineHeight),
      height: el.getBoundingClientRect().height,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    };
  });
  expect(shape.height).toBeLessThanOrEqual(shape.lineHeight + 1);
  expect(shape.scrollWidth).toBeGreaterThan(shape.clientWidth);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await deliverOnHost(page, messageId, `Sent · waiting for ${name}`);
});

/** The line under a bubble, not the row's hidden announcement of it. */
function waitingLine(page: Page, text: string | RegExp): Locator {
  return page.getByTestId("courier-bubble-line").getByText(text);
}

/** Opens a bot's chat mid-turn and sends `text`; returns its message id. */
async function sendWhileRunning(
  page: Page,
  query: string,
  text: string,
): Promise<string> {
  await page.goto(`${fixture("chat-send-follow")}${query}`);
  await page.waitForFunction(() => window.__followDriver?.ready === true);
  await page.evaluate(() => {
    window.__followDriver?.open("running");
  });
  await page.getByRole("textbox").click();
  await page.keyboard.type(text);
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => window.__followDriver?.lastMessageId() !== null,
  );
  const messageId = await page.evaluate(
    () => window.__followDriver?.lastMessageId() ?? null,
  );
  expect(messageId).not.toBeNull();
  return messageId ?? "";
}

/** The host lists the message as waiting in its queue. */
async function queueOnHost(page: Page, messageId: string): Promise<void> {
  await page.evaluate((id) => {
    window.__followDriver?.host.queueAdded(id);
  }, messageId);
}

/** The host's queue lets go of the message, as a next turn takes it. */
async function dropFromHostQueue(page: Page): Promise<void> {
  await page.evaluate(() => {
    window.__followDriver?.host.queueRemoved();
  });
}

/** The host stores the message, after its queue let go. */
async function storeOnHost(page: Page, messageId: string): Promise<void> {
  await page.evaluate((id) => {
    window.__followDriver?.host.accept(id);
  }, messageId);
}

/**
 * The turn takes the message in the host's order: its queue lets go first and
 * the stored message follows. Between the two the bubble stays one row, still
 * waiting for the bot, and never goes back to "Sending".
 */
async function deliverOnHost(
  page: Page,
  messageId: string,
  waitingText: string,
): Promise<void> {
  await dropFromHostQueue(page);
  await expect(page.locator(`[data-message-id="${messageId}"]`)).toHaveCount(1);
  await expect(waitingLine(page, waitingText)).toBeVisible();
  await expect(page.getByText(/Sending/u)).toHaveCount(0);

  await storeOnHost(page, messageId);
  await expect(page.locator(`[data-message-id="${messageId}"]`)).toHaveCount(1);
  await expect(waitingLine(page, /waiting for/u)).toHaveCount(0);
}

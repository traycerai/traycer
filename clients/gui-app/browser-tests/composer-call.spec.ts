import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Call sits beside Send in a bot's message box, and while the call runs the
// box's toolbar row is the call bar. Whether they fit the box, at the phone's
// width and at desktop widths, and stay inside it when the bot's name is long,
// is real layout: jsdom lays nothing out.

test.use({ deviceScaleFactor: 1 });

const BOX = "[data-composer-shell]";
const LONG_NAME =
  "Release engineering bot for the platform infrastructure and billing teams";

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("no box");
  return box;
}

/** `inner` lies inside `outer`, to the pixel a border rounds to. */
function expectInside(inner: Box, outer: Box): void {
  expect(inner.x).toBeGreaterThanOrEqual(outer.x - 0.5);
  expect(inner.x + inner.width).toBeLessThanOrEqual(
    outer.x + outer.width + 0.5,
  );
  expect(inner.y).toBeGreaterThanOrEqual(outer.y - 0.5);
  expect(inner.y + inner.height).toBeLessThanOrEqual(
    outer.y + outer.height + 0.5,
  );
}

/** Each control is whole inside the box and is what a press at its middle hits. */
async function expectUsable(
  page: Page,
  controls: ReadonlyArray<Locator>,
): Promise<void> {
  const form = await boxOf(page.locator(BOX));
  for (const control of controls) {
    await expect(control).toBeVisible();
    const box = await boxOf(control);
    expectInside(box, form);
    const hit = await control.evaluate(
      (node, [x, y]) => node.contains(document.elementFromPoint(x, y)),
      [box.x + box.width / 2, box.y + box.height / 2],
    );
    expect(hit).toBe(true);
  }
}

async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const sideways = await page.evaluate(() => {
    const root = document.documentElement;
    return root.scrollWidth - root.clientWidth;
  });
  expect(sideways).toBe(0);
}

async function open(page: Page, width: number, query: string): Promise<void> {
  await page.setViewportSize({ width, height: 700 });
  await page.goto(
    `${fixture("courier-first-send")}?start=reopen&call=1${query}`,
  );
  await expect(page.locator("[data-composer-editor]")).toBeVisible();
}

function callButton(page: Page): Locator {
  return page.getByTestId("composer-call");
}

function send(page: Page): Locator {
  return page.getByRole("button", { name: "Send" });
}

test("Call is in a bot's conversation and not in a worker's chat", async ({
  page,
}) => {
  await open(page, 1400, "");
  await expect(
    page.getByRole("button", { name: "Call Release bot" }),
  ).toBeVisible();

  await open(page, 1400, "&chat=worker");
  await expect(send(page)).toBeVisible();
  await expect(callButton(page)).toHaveCount(0);
});

test("the call bar takes the toolbar row's place, and End gives the row back", async ({
  page,
}) => {
  await open(page, 1400, "");
  const toolbar = page.locator('[data-testid^="toolbar-item-"]');
  await expect(callButton(page)).toBeVisible();
  const idleItems = await toolbar.count();
  expect(idleItems).toBeGreaterThan(1);
  const idleSend = await boxOf(send(page));

  await callButton(page).click();

  const bar = page.getByTestId("composer-call-bar");
  await expect(bar).toBeVisible();
  await expect(toolbar).toHaveCount(1);
  await nextFrames(page, 2);
  const barBox = await boxOf(bar);
  const sendBox = await boxOf(send(page));
  // The row where the toolbar was: beside Send, on its line.
  expect(barBox.x + barBox.width).toBeLessThanOrEqual(sendBox.x + 0.5);
  expect(
    Math.abs(barBox.y + barBox.height / 2 - (sendBox.y + sendBox.height / 2)),
  ).toBeLessThanOrEqual(1);
  expect(sendBox.y).toBeCloseTo(idleSend.y, 0);

  await page.getByTestId("composer-call-end").click();

  await expect(bar).toHaveCount(0);
  await expect(callButton(page)).toBeVisible();
  await expect(toolbar).toHaveCount(idleItems);
});

for (const width of [390, 768, 1400]) {
  test(`at ${String(width)}px a long bot name leaves every call control inside the box and pressable`, async ({
    page,
  }) => {
    await open(page, width, `&botName=${encodeURIComponent(LONG_NAME)}`);
    // A draft, so Send takes the pointer.
    await page.locator("[data-composer-editor]").fill("Is CI green?");
    await expect(send(page)).toBeEnabled();
    await expectUsable(page, [callButton(page), send(page)]);
    await expectNoSidewaysScroll(page);

    await callButton(page).click();
    await expect(page.getByTestId("composer-call-bar")).toBeVisible();
    await nextFrames(page, 2);
    await expectUsable(page, [
      page.getByTestId("composer-call-mute"),
      page.getByTestId("composer-call-captions"),
      page.getByTestId("composer-call-end"),
      send(page),
    ]);
    await expectNoSidewaysScroll(page);

    await page.evaluate(() => window.__firstSendProbe?.dropCall());
    const line = page.getByTestId("voice-outcome-line");
    await expect(line).toContainText(LONG_NAME);
    await nextFrames(page, 2);
    await expectUsable(page, [
      page.getByTestId("voice-outcome-dismiss"),
      send(page),
    ]);
    expectInside(await boxOf(line), await boxOf(page.locator(BOX)));
    // Nothing of the line is cut off: it wraps instead.
    expect(
      await line.evaluate((node) => node.scrollWidth - node.clientWidth),
    ).toBeLessThanOrEqual(0);
    await expectNoSidewaysScroll(page);
  });
}

for (const width of [390, 1400]) {
  test(`at ${String(width)}px a caption too long for its row shows its last words`, async ({
    page,
  }) => {
    await open(page, width, "");
    await callButton(page).click();
    await page.getByTestId("composer-call-captions").click();
    const said = `${"the build is still running on the release branch ".repeat(8)}and it is green`;

    await page.evaluate(
      `import("/src/stores/voice/voice-session-store.ts").then((m) => { m.useVoiceSessionStore.getState().pushCaptionLine({ direction: "output", text: ${JSON.stringify(said)} }); })`,
    );

    const text = page.getByText(said, { exact: true });
    await expect(text).toBeVisible();
    await nextFrames(page, 2);
    // Where the words are painted, which a box squeezed to the row is not.
    const words = await text.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const { x, width: painted } = range.getBoundingClientRect();
      return { x, width: painted };
    });
    const row = await boxOf(page.getByRole("listitem").filter({ has: text }));
    // Longer than the row, so what is cut off is the start.
    expect(words.width).toBeGreaterThan(row.width);
    expect(words.x + words.width).toBeLessThanOrEqual(row.x + row.width + 0.5);
  });
}

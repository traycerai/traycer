import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { boxOf, fixture, nextFrames } from "./support/fixtures.ts";

// A worker's chat takes no person's message; its bar offers "Message <bot>".
// The button brings the worker's bot to the front of the task's bots pane and
// puts the worker's chip at the end of that bot's message box, keeping what
// was typed there; the caret beside it does the same in another bot. Nothing
// is sent.
//
// The fixture is the worker's own lower surface beside the bots pane's real
// tab strip and message box, over the task's real canvas and draft stores.
// Pictures: each test attaches its page at desktop and phone width, in the
// dark theme. WORKER_MESSAGE_BOT_SHOTS_DIR=<dir> also writes them into <dir>.

const DESKTOP = { width: 1000, height: 700 };
const PHONE = { width: 390, height: 844 };
const SHOTS_DIR = process.env.WORKER_MESSAGE_BOT_SHOTS_DIR;
const RELEASE_ID = "worker-bot-release";
const BUILD_ID = "worker-bot-build";
const WORKER_ID = "worker-bot-worker";

declare global {
  interface Window {
    __workerBot?: {
      readonly ready: boolean;
      readonly refuseReleaseHost: (refused: boolean) => void;
      readonly chips: (botId: string) => ReadonlyArray<string>;
      readonly draftText: (botId: string) => string;
      readonly front: () => string | null;
      readonly reset: (botId: string | null, retained: boolean) => void;
      readonly hold: (botId: string) => void;
      readonly release: (botId: string) => void;
      readonly caret: (botId: string) => { from: number; to: number } | null;
      readonly focusedBot: () => string | null;
    };
  }
}

async function loadFixture(
  page: Page,
  front: string | null,
  options: { readonly retained: boolean; readonly query: string },
): Promise<void> {
  await page.goto(`${fixture("worker-message-bot")}${options.query}`);
  await page.waitForFunction(() => window.__workerBot?.ready === true);
  await page.evaluate(
    ([botId, retained]) => {
      window.__workerBot?.reset(
        botId === null ? null : String(botId),
        retained === true,
      );
    },
    [front, options.retained],
  );
}

async function open(
  page: Page,
  front: string | null,
  options: { readonly retained: boolean; readonly query: string },
): Promise<void> {
  await loadFixture(page, front, options);
  await expect(page.getByTestId("message-bot-primary")).toBeVisible();
}

const PHONE_APP = "?mobile=1&single=1";

async function pictures(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  for (const [form, size] of [
    ["desktop", DESKTOP],
    ["phone", PHONE],
  ] as const) {
    await page.setViewportSize(size);
    await nextFrames(page, 2);
    const shot = await page.screenshot({ fullPage: true });
    await testInfo.attach(`${name}-${form}`, {
      body: shot,
      contentType: "image/png",
    });
    if (SHOTS_DIR !== undefined) {
      await mkdir(SHOTS_DIR, { recursive: true });
      await writeFile(path.join(SHOTS_DIR, `${name}-${form}.png`), shot);
    }
  }
  await page.setViewportSize(DESKTOP);
}

const front = (page: Page): Promise<string | null | undefined> =>
  page.evaluate(() => window.__workerBot?.front());
const chips = (
  page: Page,
  botId: string,
): Promise<ReadonlyArray<string> | undefined> =>
  page.evaluate((id) => window.__workerBot?.chips(id), botId);
const draftText = (page: Page, botId: string): Promise<string | undefined> =>
  page.evaluate((id) => window.__workerBot?.draftText(id), botId);

/** Where the content of `bar` ends at the right. */
async function innerRightOf(bar: Locator): Promise<number> {
  const box = await boxOf(bar);
  const inset = await bar.evaluate((element) => {
    const style = getComputedStyle(element);
    return (
      Number.parseFloat(style.borderRightWidth) +
      Number.parseFloat(style.paddingRight)
    );
  });
  return box.x + box.width - inset;
}

test.use({ viewport: DESKTOP, deviceScaleFactor: 1, colorScheme: "dark" });

test("Message <bot> brings the worker's bot forward with the worker's chip, once", async ({
  page,
}, testInfo) => {
  await open(page, BUILD_ID, { retained: false, query: "" });
  await expect(page.getByTestId("message-bot-primary")).toHaveText(
    "Message Release helper",
  );
  await page.getByTestId("message-bot-primary").click();

  await expect.poll(() => front(page)).toBe(RELEASE_ID);
  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  await expect(
    page.getByTestId("bots-pane").getByRole("textbox"),
  ).toContainText("Fix the login redirect");
  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  await pictures(page, testInfo, "message-bot");
});

test("the caret's menu does the same in another bot and leaves the first bot's box alone", async ({
  page,
}, testInfo) => {
  await open(page, RELEASE_ID, { retained: false, query: "" });
  await page.getByTestId("message-bot-more").click();
  const menu = page.getByTestId("message-bot-menu");
  await expect(menu).toBeVisible();
  await expect(menu.getByTestId("message-bot-menu-item")).toHaveCount(1);
  await pictures(page, testInfo, "message-bot-menu");
  await menu.getByRole("menuitem", { name: "Build runner" }).click();

  await expect.poll(() => front(page)).toBe(BUILD_ID);
  await expect.poll(() => chips(page, BUILD_ID)).toEqual([WORKER_ID]);
  expect(await chips(page, RELEASE_ID)).toEqual([]);
});

test("the keyboard reaches the caret, opens the menu and Escape gives focus back", async ({
  page,
}, testInfo) => {
  await open(page, RELEASE_ID, { retained: false, query: "" });
  const more = page.getByTestId("message-bot-more");
  await page.getByTestId("message-bot-primary").focus();
  await page.keyboard.press("Tab");
  await expect(more).toBeFocused();

  await page.keyboard.press("Enter");
  const menu = page.getByTestId("message-bot-menu");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(more).toBeFocused();
  await pictures(page, testInfo, "message-bot-keyboard");
});

test("what was typed in the bot stays, and the chip follows it after a space", async ({
  page,
}, testInfo) => {
  await open(page, RELEASE_ID, { retained: false, query: "" });
  const box = page.getByTestId("bots-pane").getByRole("textbox");
  await box.click();
  await page.keyboard.type("Please look at");
  await expect.poll(() => draftText(page, RELEASE_ID)).toBe("Please look at");

  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  await expect
    .poll(() => draftText(page, RELEASE_ID))
    .toMatch(/^Please look at @.+$/);
  expect(await draftText(page, RELEASE_ID)).toContain("Please look at @");
  await pictures(page, testInfo, "message-bot-draft");
});

test("the bot's message box has focus with the caret after the chip", async ({
  page,
}) => {
  await open(page, BUILD_ID, { retained: false, query: "" });
  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => front(page)).toBe(RELEASE_ID);
  await expect(
    page.getByTestId("bots-pane").getByRole("textbox"),
  ).toBeFocused();
  // The caret is after the chip: typing continues the line.
  await page.keyboard.type("now");
  await expect.poll(() => draftText(page, RELEASE_ID)).toMatch(/@.*\s+now$/);
});

test("a bot picked from the menu with the keyboard takes the focus, the chip and what is typed next", async ({
  page,
}) => {
  // Both bots' boxes stay mounted, the one behind hidden, as the app keeps a
  // pane's tabs: focus has to go to the right editor, not just to an editor.
  await open(page, RELEASE_ID, { retained: true, query: "" });
  const more = page.getByTestId("message-bot-more");
  await page.getByTestId("message-bot-primary").focus();
  await page.keyboard.press("Tab");
  await expect(more).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(page.getByTestId("message-bot-menu")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();

  await page.keyboard.press("ArrowDown");
  const item = page.getByRole("menuitem", { name: "Build runner" });
  await expect(item).toBeFocused();
  await page.keyboard.press("Enter");

  await expect.poll(() => front(page)).toBe(BUILD_ID);
  await expect
    .poll(() => page.evaluate(() => window.__workerBot?.focusedBot()))
    .toBe(BUILD_ID);
  await page.keyboard.type("now");
  await expect.poll(() => chips(page, BUILD_ID)).toEqual([WORKER_ID]);
  await expect.poll(() => draftText(page, BUILD_ID)).toMatch(/@.*\s+now$/);
  expect(await draftText(page, RELEASE_ID)).toBe("");
});

test("a message box opened cold on the phone app starts with its caret after the chip, focused", async ({
  page,
}) => {
  // The phone app does not focus a box that becomes the active one: the box
  // takes the chip, the caret and the focus when it mounts holding one.
  await open(page, BUILD_ID, { retained: false, query: "?mobile=1" });
  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => front(page)).toBe(RELEASE_ID);

  // A paragraph holds the chip and the space after it: the caret is at 3.
  await expect
    .poll(() =>
      page.evaluate((id) => window.__workerBot?.caret(id), RELEASE_ID),
    )
    .toEqual({ from: 3, to: 3 });
  await expect
    .poll(() => page.evaluate(() => window.__workerBot?.focusedBot()))
    .toBe(RELEASE_ID);
});

test("at 1280 px the bot opens beside the worker, which keeps its bar, and takes the chip", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page, null, { retained: false, query: "" });
  await page.getByTestId("message-bot-primary").click();

  await expect.poll(() => front(page)).toBe(RELEASE_ID);
  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  await expect(page.getByTestId("worker-tile")).toBeVisible();
  await expect(page.getByTestId("bots-pane")).toBeVisible();
  const worker = await page.getByTestId("worker-tile").boundingBox();
  const bots = await page.getByTestId("bots-pane").boundingBox();
  expect((worker?.x ?? 0) + (worker?.width ?? 0)).toBeLessThanOrEqual(
    (bots?.x ?? 0) + 1,
  );
});

// The phone's one-tile screen: the bot's tile replaces the worker's as it
// opens, so the worker's bar, and the button in it, is gone before the bot's
// message box exists. The chip still arrives.
test("at 390 px the worker's bar goes as the bot opens, and the chip still arrives in the bot's box", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await open(page, null, { retained: false, query: PHONE_APP });

  await page.getByTestId("message-bot-primary").click();

  await expect(page.getByTestId("message-bot-button")).toHaveCount(0);
  await expect.poll(() => front(page)).toBe(RELEASE_ID);
  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
});

// The box may not hold the focus on a phone's one-tile screen; the person taps it.
test("at 390 px the chip is in the bot's box once it is there, as the worker's bar goes", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await open(page, null, { retained: false, query: PHONE_APP });

  await page.getByTestId("message-bot-primary").click();

  await expect.poll(() => chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  await expect(
    page.locator(
      '[data-bot-composer="worker-bot-release"] [data-composer-editor]',
    ),
  ).toBeVisible();
});

test("at 390 px a bot picked from the menu gets the chip the same way", async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await open(page, null, { retained: false, query: PHONE_APP });

  await page.getByTestId("message-bot-more").click();
  await page.getByRole("menuitem", { name: "Build runner" }).click();

  await expect(page.getByTestId("message-bot-button")).toHaveCount(0);
  await expect.poll(() => front(page)).toBe(BUILD_ID);
  await expect.poll(() => chips(page, BUILD_ID)).toEqual([WORKER_ID]);
  expect(await chips(page, RELEASE_ID)).toEqual([]);
});

// A bot's message box that is not there yet when "Message <bot>" is pressed
// (its tab still mounting): the press asks for focus, and the ask must reach
// the box when it appears and no one else. On the phone app a box that
// becomes the active one takes no focus by itself, so only the ask can.
test("a box that appears late takes the focus and what is typed next", async ({
  page,
}) => {
  await open(page, BUILD_ID, { retained: true, query: "?mobile=1" });
  await page.evaluate((id) => window.__workerBot?.hold(id), RELEASE_ID);
  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => front(page)).toBe(RELEASE_ID);

  await page.evaluate((id) => window.__workerBot?.release(id), RELEASE_ID);
  await expect
    .poll(() => page.evaluate(() => window.__workerBot?.focusedBot()))
    .toBe(RELEASE_ID);
  await page.keyboard.type("now");
  await expect.poll(() => draftText(page, RELEASE_ID)).toMatch(/@.*\s+now$/);
});

test("typing in another input before a late box appears stays in that input", async ({
  page,
}) => {
  await open(page, BUILD_ID, { retained: true, query: "?mobile=1" });
  await page.evaluate((id) => window.__workerBot?.hold(id), RELEASE_ID);
  await page.getByTestId("message-bot-primary").click();
  await expect.poll(() => front(page)).toBe(RELEASE_ID);

  const other = page.getByTestId("other-input");
  await other.focus();
  await page.keyboard.type("other");
  await page.evaluate((id) => window.__workerBot?.release(id), RELEASE_ID);
  // The box is back and the person is still where they went.
  await expect(
    page.locator(
      '[data-bot-composer="worker-bot-release"] [data-composer-editor]',
    ),
  ).toBeVisible();
  await page.keyboard.type("later");

  await expect(other).toHaveValue("otherlater");
  await expect(other).toBeFocused();
  expect(await chips(page, RELEASE_ID)).toEqual([WORKER_ID]);
  expect(await draftText(page, RELEASE_ID)).not.toContain("later");
});

test("the worker's bar has the sentence on one row and its buttons on the next, Stop last", async ({
  page,
}, testInfo) => {
  await open(page, BUILD_ID, {
    retained: false,
    query: "?roles=1&running=1",
  });
  const bar = page
    .getByTestId("worker-tile")
    .locator("[data-mobile-shell-touch-scope]");
  await expect(bar.getByRole("button")).toHaveText([
    "Make thread…",
    "Make bot…",
    "Message Release helper",
    "",
    "",
  ]);
  await page.setViewportSize({ width: 1600, height: 700 });
  await nextFrames(page, 2);

  const sentence = await boxOf(
    bar.getByText("Workers take their work from their bot"),
  );
  const makeThread = await boxOf(
    bar.getByRole("button", { name: "Make thread…" }),
  );
  const makeBot = await boxOf(bar.getByRole("button", { name: "Make bot…" }));
  const message = await boxOf(bar.getByTestId("message-bot-button"));
  const stop = await boxOf(bar.getByRole("button", { name: "Stop" }));
  const centre = (box: { y: number; height: number }): number =>
    box.y + box.height / 2;

  expect(makeThread.y).toBeGreaterThanOrEqual(sentence.y + sentence.height);
  for (const box of [makeBot, message, stop])
    expect(centre(box)).toBeCloseTo(centre(makeThread), 0);
  expect(makeBot.x).toBeGreaterThan(makeThread.x + makeThread.width);
  // Free space parts what the worker can become from what it is told.
  expect(message.x - (makeBot.x + makeBot.width)).toBeGreaterThan(100);
  expect(stop.x).toBeGreaterThan(message.x + message.width);
  expect(await innerRightOf(bar)).toBeCloseTo(stop.x + stop.width, 0);
  // The message box's round Stop, taller than the buttons beside it.
  expect(stop.width).toBe(stop.height);
  expect(stop.height).toBeGreaterThan(makeThread.height);
  await pictures(page, testInfo, "worker-bar");
});

const NARROW_VIEWPORTS = [
  ["narrow desktop pane", DESKTOP],
  ["phone", PHONE],
] as const;

for (const [label, size] of [
  ["wide desktop pane", { width: 1600, height: 700 }],
  ...NARROW_VIEWPORTS,
] as const) {
  test(`in a ${label} the worker's bar is as tall at rest as at work`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const heightOf = async (query: string): Promise<number> => {
      await open(page, BUILD_ID, { retained: false, query });
      await nextFrames(page, 2);
      const bar = await boxOf(
        page
          .getByTestId("worker-tile")
          .locator("[data-mobile-shell-touch-scope]"),
      );
      return bar.height;
    };

    const atWork = await heightOf("?roles=1&running=1");
    expect(await heightOf("?roles=1")).toBeCloseTo(atWork, 1);
  });
}

for (const [label, size] of NARROW_VIEWPORTS) {
  test(`in a ${label} the worker's buttons stay under the sentence, Stop last`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await open(page, BUILD_ID, {
      retained: false,
      query: "?roles=1&running=1",
    });
    await nextFrames(page, 2);

    const bar = page
      .getByTestId("worker-tile")
      .locator("[data-mobile-shell-touch-scope]");
    const stop = bar.getByTestId("chat-stop-button");
    await expect(stop).toBeVisible();
    const [sentenceBox, makeBox, messageBox, stopBox] = await Promise.all([
      boxOf(bar.getByText("Workers take their work from their bot")),
      boxOf(bar.getByRole("button", { name: "Make thread…" })),
      boxOf(bar.getByTestId("message-bot-button")),
      boxOf(stop),
    ]);

    expect(makeBox.y).toBeGreaterThanOrEqual(
      sentenceBox.y + sentenceBox.height,
    );
    expect(messageBox.y + messageBox.height).toBeGreaterThan(makeBox.y);
    expect(stopBox.y + stopBox.height).toBeGreaterThan(messageBox.y);
    expect(stopBox.x).toBeGreaterThan(messageBox.x + messageBox.width);
    expect(await innerRightOf(bar)).toBeCloseTo(stopBox.x + stopBox.width, 0);
  });

  test(`in a ${label} a viewer's Clone button stays beside the sentence`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await loadFixture(page, BUILD_ID, { retained: false, query: "?viewer=1" });

    const bar = page
      .getByTestId("worker-tile")
      .locator("[data-mobile-shell-touch-scope]");
    const sentence = bar.getByText("Read-only viewer.");
    const clone = bar.getByRole("button", { name: "Clone" });
    await expect(clone).toBeVisible();
    await nextFrames(page, 2);

    const [sentenceBox, cloneBox] = await Promise.all([
      boxOf(sentence),
      boxOf(clone),
    ]);

    expect(cloneBox.y).toBeLessThan(sentenceBox.y + sentenceBox.height);
  });

  test(`in a ${label} Try again and Report issue stay beside the sentence for an unchecked chat`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await loadFixture(page, BUILD_ID, {
      retained: false,
      query: "?reason=unchecked",
    });

    const bar = page
      .getByTestId("worker-tile")
      .locator("[data-mobile-shell-touch-scope]");
    const sentence = bar.getByText(/We couldn't finish checking this/);
    const retry = bar.getByTestId("chat-migration-retry");
    const report = bar.getByRole("button", { name: "Report issue" });
    await expect(retry).toBeVisible();
    await expect(report).toBeVisible();
    await nextFrames(page, 2);

    const [sentenceBox, retryBox, reportBox] = await Promise.all([
      boxOf(sentence),
      boxOf(retry),
      boxOf(report),
    ]);

    expect(retryBox.y).toBeLessThan(sentenceBox.y + sentenceBox.height);
    expect(reportBox.y).toBeLessThan(sentenceBox.y + sentenceBox.height);
  });
}

test("Message Bot follows a refusal and recovery without a change to the chats", async ({
  page,
}) => {
  await open(page, BUILD_ID, { retained: false, query: "?remote=1" });
  const primary = page.getByTestId("message-bot-primary");
  await expect(primary).toHaveText("Message Release helper");
  await page.evaluate(() => window.__workerBot?.refuseReleaseHost(true));
  await expect(primary).toHaveText("Message Build runner");
  await expect(page.getByTestId("message-bot-more")).toHaveCount(0);
  await page.evaluate(() => window.__workerBot?.refuseReleaseHost(false));
  await expect(primary).toHaveText("Message Release helper");
  await expect(page.getByTestId("message-bot-more")).toBeVisible();
});

test("Make thread… asks before it makes the worker a thread, and gives focus back", async ({
  page,
}, testInfo) => {
  await open(page, RELEASE_ID, { retained: false, query: "?roles=1" });
  const makeThread = page.getByRole("button", { name: "Make thread…" });
  await makeThread.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    "This worker will become a thread under Release helper.",
  );
  await pictures(page, testInfo, "worker-make-thread");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(makeThread).toBeFocused();
});

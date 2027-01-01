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

for (const route of ["new bot", "new task"] as const) {
  for (const width of [1280, 390]) {
    test(`${route} leaves no space for hidden Call at ${String(width)}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const model = page.getByRole("button", { name: "Sonnet" });
      await page.addInitScript(() => {
        const observer = new MutationObserver(() => {
          if (document.querySelector('[data-testid="composer-call"]'))
            document.documentElement.dataset.callAppeared = "yes";
        });
        observer.observe(document, { subtree: true, childList: true });
      });
      await page.goto(
        route === "new bot"
          ? `${fixture("new-bot-first-send")}?call=1&hideCall=1`
          : `${fixture("courier-first-send")}?call=1&hideCall=1&handoff=1&surface=1&order=chat-first`,
      );
      await expect(model).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const first = await boxOf(model);
      const action = await boxOf(
        page.getByRole("button", {
          name: route === "new bot" ? "Send" : "Stop",
          exact: true,
        }),
      );
      // The normal gap includes Stop's touch clearance on phone. It cannot
      // fit even half a button, let alone a reserved Call slot.
      const gap = action.x - (first.x + first.width);
      expect(gap).toBeGreaterThanOrEqual(0);
      expect(gap).toBeLessThan(action.width / 2);
      if (route === "new bot") {
        await page
          .locator("[data-chat-composer] [contenteditable=true]")
          .fill("Check the login test");
        await send(page).click();
        await page.waitForFunction("window.__newBotProbe.createRequested()");
        await page.evaluate("window.__newBotProbe.listBot()");
        await page.evaluate("window.__newBotProbe.answerCreate()");
        await page.waitForFunction("window.__newBotProbe.streamConnected()");
        await page.evaluate("window.__newBotProbe.deliverFirstSnapshot()");
        await page.waitForFunction("window.__newBotProbe.openingRetired()");
      } else {
        await page.evaluate("window.__firstSendProbe.acknowledgeCreate()");
        await page.evaluate("window.__firstSendProbe.deliverEpicHandle()");
        await page.waitForFunction("window.__firstSendProbe.streamConnected()");
        await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
        await page.evaluate("window.__firstSendProbe.listBot()");
      }
      await nextFrames(page, 2);
      await expect(page.locator("html")).not.toHaveAttribute(
        "data-call-appeared",
        "yes",
      );
      expect(await boxOf(model)).toEqual(first);
    });

    test(`${route} holds Call and the usage ring from the first box at ${String(width)}px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 800 });
      const bot = route === "new bot";
      await page.goto(
        bot
          ? `${fixture("new-bot-first-send")}?call=1`
          : `${fixture("courier-first-send")}?call=1&handoff=1&surface=1&order=chat-first`,
      );
      await expect(page.locator("[data-chat-composer]")).toBeVisible();
      const call = callButton(page);
      const ring = page.getByTestId("context-usage-ring");
      await expect(ring).toBeVisible();
      await expect(call).toBeDisabled();
      const model = page.getByRole("button", { name: "Sonnet" });
      await expect(model).toBeVisible();
      const modelBox = await boxOf(model);
      const first = await boxOf(call);
      const initialButton = await call.elementHandle();
      const track = await boxOf(ring);
      await expect(page.getByTestId("context-usage-ring-arc")).toHaveCount(0);
      await expect(page.getByTestId("context-usage-chip")).toHaveCount(0);
      await page.mouse.click(
        first.x + first.width / 2,
        first.y + first.height / 2,
      );
      await expect(call).toBeDisabled();
      if (bot) {
        await page
          .locator("[data-chat-composer] [contenteditable=true]")
          .click();
        await page.keyboard.type("Check the login test");
        if (width === 390) await send(page).click();
        else await page.keyboard.press("Enter");
        await page.waitForFunction("window.__newBotProbe.createRequested()");
        await page.evaluate("window.__newBotProbe.listBot()");
        if (width === 1280)
          await expect(page.getByTestId("task-panel-bot-row")).toHaveClass(
            /(?:^|\s)bg-foreground\/6(?:\s|$)/,
          );
        expect(await boxOf(call)).toEqual(first);
        expect(await boxOf(ring)).toEqual(track);
        await page.evaluate("window.__newBotProbe.answerCreate()");
        await page.waitForFunction("window.__newBotProbe.streamConnected()");
      } else {
        await page.evaluate("window.__firstSendProbe.acknowledgeCreate()");
        await page.evaluate("window.__firstSendProbe.deliverEpicHandle()");
        await page.waitForFunction("window.__firstSendProbe.streamConnected()");
      }
      await nextFrames(page, 2);
      await expect(call).toBeDisabled();
      expect(await boxOf(model)).toEqual(modelBox);
      expect(await boxOf(call)).toEqual(first);
      expect(await boxOf(ring)).toEqual(track);
      const openingButton = await call.elementHandle();
      if (bot) {
        await page.evaluate("window.__newBotProbe.deliverFirstSnapshot()");
        if (width === 1280)
          await expect(page.getByTestId("task-panel-bot-row")).toHaveClass(
            /(?:^|\s)bg-foreground\/6(?:\s|$)/,
          );
      } else {
        await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
        await nextFrames(page, 2);
        await page.evaluate("window.__firstSendProbe.listBot()");
      }
      await expect(call).toBeEnabled();
      expect(
        await call.evaluate(
          (node, previous) => node === previous,
          bot ? openingButton : initialButton,
        ),
      ).toBe(true);
      if (!bot) await page.evaluate("window.__firstSendProbe.replyLines(1)");
      expect(await boxOf(model)).toEqual(modelBox);
      expect(await boxOf(call)).toEqual(first);
      expect(await boxOf(ring)).toEqual(track);
      if (bot) await page.evaluate("window.__newBotProbe.finish()");
      await expect(page.getByTestId("context-usage-ring-arc")).toHaveAttribute(
        "data-percent-left",
        "75",
      );
      expect(await boxOf(ring)).toEqual(track);
      await call.click();
      await expect(page.getByTestId("composer-call-end")).toBeVisible();
    });
  }
}

test("a phone releases Stop clearance when the first turn ends without voice", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(
    `${fixture("courier-first-send")}?handoff=1&surface=1&order=chat-first`,
  );
  await expect(page.locator("[data-chat-composer]")).toBeVisible();
  await page.evaluate("window.__firstSendProbe.acknowledgeCreate()");
  await page.evaluate("window.__firstSendProbe.deliverEpicHandle()");
  await page.waitForFunction("window.__firstSendProbe.streamConnected()");
  await page.evaluate("window.__firstSendProbe.deliverFirstSnapshot()");
  await page.evaluate("window.__firstSendProbe.listBot()");
  await expect(
    page.getByRole("button", { name: "Stop", exact: true }),
  ).toBeVisible();
  await page.evaluate("window.__firstSendProbe.replyLines(3)");
  await expect(send(page)).toBeVisible();
  await expect(callButton(page)).toHaveCount(0);
  const model = page.getByRole("button", { name: "Sonnet" });
  const idle = await boxOf(model);
  await page.goto(`${fixture("courier-first-send")}?start=reopen`);
  await expect(send(page)).toBeVisible();
  await expect(model).toBeVisible();
  expect((await boxOf(model)).x).toBeCloseTo(idle.x, 1);
});

for (const width of [1280, 390]) {
  test(`an unsent landing box shows Call beside Send at ${String(width)}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${fixture("landing-sandbox-setup-start")}?callPreview=1`);
    const box = page.locator(BOX);
    const call = box.getByTestId("composer-call");
    const sendButton = box.getByRole("button", { name: "Send" });
    await expect(call).toBeVisible();
    await expect(call).toBeEnabled();
    await expect(sendButton).toBeVisible();
    await expect(sendButton).toBeDisabled();
    await expectUsable(page, [call]);
    const callBox = await boxOf(call);
    const sendBox = await boxOf(sendButton);
    expect(callBox.x + callBox.width).toBeLessThanOrEqual(sendBox.x);
    await call.click();
    await expect(page.getByTestId("composer-call-end")).toBeVisible();
    await page.getByTestId("composer-call-end").click();
    await expect(call).toBeVisible();
    await expect(sendButton).toBeVisible();
    await expect(page.getByTestId("voice-outcome-line")).toHaveCount(0);

    await page.evaluate("window.__landingSandboxSetupStart.hideCall()");
    await expect(sendButton).toBeVisible();
    await expect(call).toHaveCount(0);
    const model = box.getByRole("button", { name: "GPT-6.1-Sol" });
    await expect(model).toBeVisible();
    const modelBox = await boxOf(model);
    const hiddenSend = await boxOf(sendButton);
    const gap = hiddenSend.x - (modelBox.x + modelBox.width);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(hiddenSend.width / 2);
    await expectNoSidewaysScroll(page);
  });
}

test("End works in the text-only opening box while a typed task create is held", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(
    `${fixture("landing-sandbox-setup-start")}?callPreview=1&heldCall=1`,
  );
  const landing = page.locator(BOX);
  await landing.locator("[data-composer-editor]").fill("Check the build");
  await landing.getByTestId("composer-call").click();
  await page.waitForFunction(
    "window.__landingSandboxSetupStart.snapshot().calls.some((call) => call.method === 'epic.create')",
  );
  const opening = page.locator("[data-opening-chat-composer]");
  const openingChatId = await opening.getAttribute(
    "data-opening-chat-composer",
  );
  expect(openingChatId).not.toBeNull();
  const end = opening.getByTestId("composer-call-end");
  await expect(end).toBeVisible();
  await end.click();
  await expect(opening.getByTestId("composer-call-bar")).toHaveCount(0);
  await expect(opening.getByTestId("composer-call")).toBeVisible();
  await page.evaluate("window.__landingSandboxSetupStart.releaseCreate()");
  await page.waitForFunction(
    "window.__landingSandboxSetupStart.snapshot().opened.length === 1",
  );
  const result: unknown = await page.evaluate(`(() => {
    const snapshot = window.__landingSandboxSetupStart.snapshot();
    const calls = snapshot.calls.filter((call) => call.method === "epic.create");
    const destination = snapshot.opened[0];
    const request = calls[0]?.params;
    return {
      count: calls.length,
      opened: destination != null,
      chatId: destination?.target.chatId,
      matchesRequest: destination != null &&
        destination.target.epicId === request?.epic?.id &&
        destination.target.chatId === request?.chat?.chatId &&
        destination.target.hostId === request?.chat?.hostId,
      content: request?.chat?.initialMessage?.content,
    };
  })()`);
  expect(result).toEqual({
    count: 1,
    opened: true,
    chatId: openingChatId,
    matchesRequest: true,
    content: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Check the build" }],
        },
      ],
    },
  });
});

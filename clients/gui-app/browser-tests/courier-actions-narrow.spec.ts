import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  boxOf,
  expectFixtureMessageButtonsPosition,
  fixture,
  nextFrames,
  pinFixtureDate,
} from "./support/fixtures.ts";
import { groupOf } from "./support/courier-bubble-line.ts";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

test.setTimeout(15_000);

async function open(
  page: Page,
  width: number,
  scene: "widths" | "action-edges",
): Promise<void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=${scene}&width=${String(width)}&font=16&messageButtons=beside`,
    { waitUntil: "commit" },
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expectFixtureMessageButtonsPosition(page, "beside");
  await page.evaluate(() => window.__courierBubbleLineRoom?.setEditable(true));
}

async function setPaneWidth(page: Page, width: number): Promise<void> {
  await page.locator("[data-testid='chat-tile']").evaluate((element, next) => {
    (element as HTMLElement).style.setProperty(
      "width",
      `${String(next)}px`,
      "important",
    );
  }, width);
  await nextFrames(page, 2);
}

function bubbleOf(group: Locator): Locator {
  return group.locator("[data-courier-bubble-box]");
}

async function openActions(page: Page, group: Locator): Promise<Locator> {
  const bubble = bubbleOf(group);
  await expect(bubble).toBeVisible();
  await bubble.scrollIntoViewIfNeeded();
  const bounds = await boxOf(bubble);
  await page.mouse.move(
    bounds.x + bounds.width / 2,
    bounds.y + bounds.height / 2,
  );
  await nextFrames(page, 2);
  const line = group.getByTestId("courier-bubble-line");
  await expect(line).toBeVisible();
  return line;
}

async function openSubmenu(
  page: Page,
  line: Locator,
  name: "React" | "Message details",
): Promise<Locator> {
  await line.getByRole("button", { name: "Message actions" }).click();
  const item = page.getByRole("menuitem", { name, exact: true });
  await item.focus();
  await page.keyboard.press("ArrowRight");
  if (name === "React") return page.getByRole("menu", { name: "React" });
  return page.getByTestId("courier-message-details");
}

async function expectInside(
  target: Locator,
  boundary: Locator | null,
): Promise<void> {
  const bounds = await boxOf(target);
  if (boundary === null) {
    expect(bounds.x).toBeGreaterThanOrEqual(-0.5);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(1440.5);
    return;
  }
  const pane = await boxOf(boundary);
  expect(bounds.x).toBeGreaterThanOrEqual(pane.x - 0.5);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(
    pane.x + pane.width + 0.5,
  );
}

async function setReadingWidth(
  page: Page,
  readingWidth: "comfortable" | "wide",
): Promise<void> {
  await page.evaluate(`(async () => {
    const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
    const { arrangement, setArrangement } = useLayoutStore.getState();
    setArrangement({ ...arrangement, readingWidth: ${JSON.stringify(readingWidth)} });
  })()`);
  await nextFrames(page, 2);
}

test("React and Message details stay inside a 700px pane", async ({ page }) => {
  await open(page, 700, "widths");
  const pane = page.getByTestId("chat-tile");
  const own = groupOf(page, "we will do the prod later");
  const line = await openActions(page, own);
  await expectInside(await openSubmenu(page, line, "Message details"), pane);

  await page.keyboard.press("Escape");
  const bot = groupOf(page, "block:w-short-bot");
  const reactLine = await openActions(page, bot);
  await expectInside(await openSubmenu(page, reactLine, "React"), pane);
});

test("Message details fits the window when a 506px pane cannot hold it", async ({
  page,
}) => {
  await open(page, 506, "widths");
  const narrow = groupOf(page, "we will do the prod later");
  const narrowLine = await openActions(page, narrow);
  const details = await openSubmenu(page, narrowLine, "Message details");
  const detailBox = await boxOf(details);
  const paneBox = await boxOf(page.getByTestId("chat-tile"));
  expect(
    detailBox.x < paneBox.x - 0.5 ||
      detailBox.x + detailBox.width > paneBox.x + paneBox.width + 0.5,
  ).toBe(true);
  await expectInside(details, null);
});

test("focus follows Reply when the actions change between buttons and dots", async ({
  page,
}) => {
  await open(page, 1400, "widths");
  const own = groupOf(page, "btw its better");
  const line = await openActions(page, own);
  const reply = line.getByRole("button", { name: "Reply", exact: true });
  await bubbleOf(own).focus();
  await page.keyboard.press("Tab");
  await expect(reply).toBeFocused();

  await setPaneWidth(page, 780);
  const dots = line.getByRole("button", { name: "Message actions" });
  await expect(dots).toBeFocused();

  await setPaneWidth(page, 1400);
  await expect(reply).toBeFocused();

  await setPaneWidth(page, 780);
  await dots.click();
  await expect(page.getByRole("menu")).toBeVisible();
  await setPaneWidth(page, 1400);
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(reply).toBeFocused();
});

test("comfortable, wide, and comfortable reading width switches the actions and restores message width", async ({
  page,
}) => {
  await open(page, 1200, "widths");
  await setReadingWidth(page, "comfortable");
  const own = groupOf(page, "btw its better");
  const bubble = bubbleOf(own);
  const comfortableLine = await openActions(page, own);
  const beforeBubble = await boxOf(bubble);
  await expect(
    comfortableLine.getByRole("button", { name: "Reply", exact: true }),
  ).toBeVisible();

  await setReadingWidth(page, "wide");
  const wideLine = await openActions(page, own);
  await expect(
    wideLine.getByRole("button", { name: "Message actions" }),
  ).toBeVisible();
  const wideBubble = await boxOf(bubble);
  expect(wideBubble.width).toBeGreaterThan(beforeBubble.width);

  await setReadingWidth(page, "comfortable");
  const after = await boxOf(bubble);
  expect(after.width).toBeCloseTo(beforeBubble.width, 0);
  expect(after.x + after.width).toBeCloseTo(
    beforeBubble.x + beforeBubble.width,
    0,
  );
  const finalLine = await openActions(page, own);
  await expect(
    finalLine.getByRole("button", { name: "Reply", exact: true }),
  ).toBeVisible();
});

test("right to left messages keep their dots in the free room to the right", async ({
  page,
}) => {
  await open(page, 780, "widths");
  await page.getByTestId("chat-tile").evaluate((element) => {
    (element as HTMLElement).dir = "rtl";
  });
  for (const text of ["block:w-short-bot", "we will do the prod later"]) {
    const group = groupOf(page, text);
    const line = await openActions(page, group);
    const [dots, bubble] = await Promise.all([
      boxOf(line.getByRole("button", { name: "Message actions" })),
      boxOf(bubbleOf(group)),
    ]);
    expect(dots.x).toBeGreaterThanOrEqual(bubble.x + bubble.width);
  }
});

test("reaction, thread, and Send now messages reserve the same right inset", async ({
  page,
}) => {
  await open(page, 1400, "action-edges");
  const transcript = page.locator("[data-chat-transcript]");
  const reactionGroup = groupOf(page, "Own message with a reaction");
  const threadGroup = groupOf(page, "Own message with a thread chip");
  const waitingGroup = groupOf(page, "Own message waiting to send now");
  const reactionRow = page.getByTestId("courier-bot-reactions");
  const threadChip = page.getByTestId("courier-thread-chip");
  const sendNow = waitingGroup.getByRole("button", {
    name: "Waiting. Send now",
  });
  await expect(reactionRow).toBeVisible();
  await expect(threadChip).toBeVisible();
  await expect(sendNow).toBeVisible();

  const attachments = [
    { group: reactionGroup, accessory: reactionRow },
    { group: threadGroup, accessory: threadChip },
    { group: waitingGroup, accessory: sendNow },
  ] as const;
  const wideEdges = await Promise.all(
    attachments.map(async ({ group, accessory }) => {
      const [bubble, item] = await Promise.all([
        boxOf(bubbleOf(group)),
        boxOf(accessory),
      ]);
      return item.x + item.width - bubble.x - bubble.width;
    }),
  );

  await setPaneWidth(page, 780);
  const inset = await transcript.evaluate((element) =>
    Number.parseFloat(
      getComputedStyle(element).getPropertyValue("--courier-dots-inset"),
    ),
  );
  expect(inset).toBeGreaterThan(0);

  for (const [index, { group, accessory }] of attachments.entries()) {
    const line = await openActions(page, group);
    await expect(
      line.getByRole("button", { name: "Message actions" }),
    ).toBeVisible();
    const [bubble, item] = await Promise.all([
      boxOf(bubbleOf(group)),
      boxOf(accessory),
    ]);
    expect(
      Math.abs(
        item.x +
          item.width -
          bubble.x -
          bubble.width -
          (wideEdges[index] ?? Number.NaN),
      ),
    ).toBeLessThanOrEqual(1);
  }
});

for (const width of [240, 250]) {
  test(`a short own message's date lies inside its bubble at ${String(width)}px and text size 20`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=side&width=${String(width)}&font=20&messageButtons=beside`,
      { waitUntil: "commit" },
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    await expectFixtureMessageButtonsPosition(page, "beside");
    await page.addStyleTag({ content: "html{font-size:20px!important}" });
    expect(
      await page.evaluate(
        () => getComputedStyle(document.documentElement).fontSize,
      ),
    ).toBe("20px");
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setOwnText("Hello"),
    );
    await nextFrames(page, 2);
    const bubble = page
      .locator("[data-courier-bubble-box]")
      .filter({ hasText: "Hello" });
    await expect(bubble).toHaveCount(1);
    const group = groupOf(page, "Hello");
    const dots = group.getByRole("button", { name: "Message actions" });
    await expect(dots).toBeVisible();
    const button = await boxOf(dots);
    const frame = await boxOf(bubble);
    expect(button.x).toBeGreaterThanOrEqual(frame.x + frame.width);
    const time = bubble.locator("time");
    await expect(time).toHaveText(/\d+ at \d/u);
    const geometry = await time.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const rects = [...range.getClientRects()];
      const bubble = element.closest<HTMLElement>("[data-courier-bubble-box]");
      const list = element.closest<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );
      if (bubble === null || list === null || rects.length === 0) {
        throw new Error("message timestamp geometry is missing");
      }
      const bubbleBox = bubble.getBoundingClientRect();
      const listBox = list.getBoundingClientRect();
      return rects.map((rect) => ({
        left: rect.left,
        right: rect.right,
        bubbleLeft: bubbleBox.left,
        bubbleRight: bubbleBox.right,
        listLeft: listBox.left,
        listRight: listBox.right,
      }));
    });
    for (const rect of geometry) {
      expect(rect.left).toBeGreaterThanOrEqual(rect.listLeft);
      expect(rect.right).toBeLessThanOrEqual(rect.listRight);
      expect(rect.left).toBeGreaterThanOrEqual(rect.bubbleLeft - 0.5);
      expect(rect.right).toBeLessThanOrEqual(rect.bubbleRight + 0.5);
    }
  });
}

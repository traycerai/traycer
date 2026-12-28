import { expect, test, type Locator, type Page } from "@playwright/test";
import { boxOf, centreOf, fixture } from "./support/fixtures";
import {
  readView,
  settle,
  transcriptMounted,
} from "./support/chat-scroll-oracle";

// Typing an answer on a phone: the transcript around the question gives way to
// the card, and comes back when the person sends or taps elsewhere. A wider
// window changes nothing.

const SCROLL = '[data-testid="chat-messages-scroll"]';
const CARD = `${SCROLL} [data-request-card]`;
const PILL = "[data-chat-scroll-pill]";
const EDITING = "[data-mobile-question-editing]";
const EDITOR = `${CARD} [data-composer-editor]`;
/** Frames without change that count as rest. */
const STILL_FRAMES = 12;

type Question = "text" | "choice" | "two";

/** A bot's chat at its end, with an open question card there. */
async function openQuestion(page: Page, question: Question): Promise<void> {
  await page.goto(
    `${fixture("chat-scroll-model")}?line=windowed&view=bots&question=${question}&questionSession=1&focusedIndex=1&turns=40&botSends=18&botSendLines=3`,
  );
  await transcriptMounted(page);
  await page.evaluate(() => {
    window.__chatScrollProbe.askQuestion("q1");
  });
  await expect(page.locator(CARD)).toBeVisible();
  await settle(page, STILL_FRAMES);
}

/** A message the bot sent before it asked, on screen above the card. */
function earlierMessage(page: Page): Locator {
  return page
    .locator(`${SCROLL} [data-row-key]`)
    .filter({ hasNot: page.locator("[data-request-card]") })
    .filter({ visible: true })
    .last();
}

/** A row's own key, so it can be asked for again once it is hidden. */
async function rowByKey(row: Locator): Promise<Locator> {
  const key = await row.getAttribute("data-row-key");
  if (key === null) throw new Error("row has no key");
  return row.page().locator(`${SCROLL} [data-row-key="${key}"]`);
}

/** A tap on the bare transcript above the card. */
async function tapOutside(page: Page): Promise<void> {
  const scroller = await boxOf(page.locator(SCROLL));
  const card = await boxOf(page.locator(CARD));
  const y = scroller.y + 24;
  expect(y, "room above the card").toBeLessThan(card.y - 8);
  await page.touchscreen.tap(scroller.x + scroller.width / 2, y);
}

async function sameNode(node: Locator): Promise<() => Promise<void>> {
  const handle = await node.elementHandle();
  return async () => {
    expect(
      await handle.evaluate(
        (held, selector) => held === document.querySelector(selector),
        EDITOR,
      ),
    ).toBe(true);
  };
}

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true });

  for (const question of ["text", "choice"] as const) {
    test(`typing a ${question} question's answer leaves only the card, and Send takes it`, async ({
      page,
    }) => {
      await openQuestion(page, question);
      const earlier = await rowByKey(earlierMessage(page));
      await expect(earlier).toBeVisible();

      if (question === "choice") {
        await page.getByRole("button", { name: "Other" }).tap();
      } else {
        await page.locator(`${CARD} [role="textbox"]`).tap();
      }
      const editor = page.locator(EDITOR);
      await expect(editor).toBeFocused();
      const unchanged = await sameNode(editor);
      await page.keyboard.type("Ships on Tuesday");

      await expect(page.locator(EDITING)).toHaveCount(1);
      await expect(earlier).not.toBeVisible();
      await expect(page.locator(PILL)).not.toBeVisible();
      await expect(editor).toHaveText("Ships on Tuesday");
      await expect(editor).toBeFocused();
      await unchanged();
      const send = page.getByRole("button", { name: "Send answer" });
      await expect(editor).toBeInViewport({ ratio: 1 });
      await expect(send).toBeInViewport({ ratio: 1 });

      if (question === "text") {
        const arrow = await centreOf(send);
        // A tap is steered to the nearest button, so it cannot prove the touch area.
        const hitLabel = await page.evaluate(
          ({ x, y }) =>
            document
              .elementFromPoint(x, y - 18)
              ?.closest("button")
              ?.getAttribute("aria-label"),
          arrow,
        );
        expect(hitLabel).toBe("Send answer");
      }
      await send.tap();

      await expect(page.locator(`${CARD}[data-settled]`)).toBeVisible();
      await expect(page.locator(EDITING)).toHaveCount(0);
      await expect(earlier).toBeVisible();
    });
  }

  test("a tap outside the card brings the transcript back and keeps the answer", async ({
    page,
  }) => {
    await openQuestion(page, "text");
    const earlier = await rowByKey(earlierMessage(page));
    await page.locator(`${CARD} [role="textbox"]`).tap();
    await page.keyboard.type("Half an answer");
    await expect(earlier).not.toBeVisible();
    await settle(page, STILL_FRAMES);

    await tapOutside(page);

    await expect(page.locator(EDITING)).toHaveCount(0);
    await expect(earlier).toBeVisible();
    await expect(page.locator(EDITOR)).not.toBeFocused();
    await expect(page.locator(EDITOR)).toHaveText("Half an answer");
  });

  test("the next page takes the focus, and the answer before it is kept", async ({
    page,
  }) => {
    await openQuestion(page, "two");
    await page.getByRole("textbox", { name: /release note/ }).tap();
    await page.keyboard.type("Ships on Tuesday");

    await page.getByRole("button", { name: "Next question" }).tap();

    const second = page.getByRole("textbox", { name: "Who signs it off?" });
    await expect(second).toBeFocused();
    await page.keyboard.type("Priya");
    await expect(second).toHaveText("Priya");
    await expect(page.locator(EDITING)).toHaveCount(1);

    await page.getByRole("button", { name: "Previous question" }).tap();

    await expect(
      page.getByRole("textbox", { name: /release note/ }),
    ).toHaveText("Ships on Tuesday");
  });

  test("a tall card scrolls above the keyboard and keeps the answer through a reply", async ({
    page,
  }) => {
    await openQuestion(page, "choice");
    await page.getByRole("button", { name: "Other" }).tap();
    const editor = page.locator(EDITOR);
    await expect(editor).toBeFocused();
    await page.keyboard.insertText("After lunch");
    // A layout viewport resized by the software keyboard.
    await page.setViewportSize({ width: 390, height: 248 });
    const send = page.getByRole("button", { name: "Send answer" });
    await expect(send).toBeInViewport({ ratio: 1 });
    await expect(editor).toBeInViewport({ ratio: 1 });
    await settle(page, STILL_FRAMES);
    const before = await boxOf(editor);
    await page.evaluate(() =>
      window.__chatScrollProbe.sendToPerson("New message"),
    );
    await settle(page, STILL_FRAMES);
    await expect(editor).toBeFocused();
    await expect(editor).toHaveText("After lunch");
    expect(Math.abs((await boxOf(editor)).y - before.y)).toBeLessThanOrEqual(1);
    const card = await boxOf(page.locator(CARD));
    expect(card.y).toBeLessThan(0);
    await page.mouse.move(card.x + 5, 40);
    await page.mouse.wheel(0, -Math.ceil(-card.y));
    await expect
      .poll(async () => (await boxOf(page.locator(CARD))).y)
      .toBeGreaterThanOrEqual(-1);
    await page.mouse.wheel(0, Math.ceil(-card.y));
    await expect(send).toBeInViewport({ ratio: 1 });
    await send.tap();
    await expect(page.locator(EDITING)).toHaveCount(0);
  });

  test("a status bar tap leaves the answer and stays at the first row", async ({
    page,
  }) => {
    await openQuestion(page, "text");
    await page.locator(`${CARD} [role="textbox"]`).tap();
    await expect(page.locator(EDITOR)).toBeFocused();
    await expect(page.locator(EDITING)).toHaveCount(1);
    const before = await settle(page, STILL_FRAMES);
    expect(before.scrollTop).toBeGreaterThan(before.clientHeight);

    await page.evaluate(() => window.__chatScrollProbe.tapStatusBar());

    await expect(page.locator(EDITING)).toHaveCount(0);
    await expect
      .poll(async () => (await readView(page)).scrollTop)
      .toBeLessThanOrEqual(1);
    const after = await settle(page, STILL_FRAMES);
    expect(after.mode).toBe("free-scrolling");
    expect(after.scrollTop).toBeLessThanOrEqual(1);
    await expect(earlierMessage(page)).toBeVisible();
  });

  test("paging away with a hardware keyboard reveals the chosen messages", async ({
    page,
  }) => {
    await openQuestion(page, "text");
    await page.locator(`${CARD} [role="textbox"]`).tap();
    await expect(page.locator(EDITOR)).toBeFocused();
    await expect(page.locator(EDITING)).toHaveCount(1);
    const before = await settle(page, STILL_FRAMES);
    await page.keyboard.press("PageUp");
    await expect(page.locator(EDITING)).toHaveCount(0);
    const after = await settle(page, STILL_FRAMES);
    expect(after.mode).toBe("free-scrolling");
    expect(after.scrollTop).toBeLessThan(
      before.scrollTop - before.clientHeight / 2,
    );
    await expect(earlierMessage(page)).toBeVisible();
  });

  test("a reader who had scrolled up gets the same place back after leaving the card", async ({
    page,
  }) => {
    await openQuestion(page, "text");
    const skip = page.getByRole("button", { name: "Skip" });
    const scroller = await boxOf(page.locator(SCROLL));
    const button = await boxOf(skip);
    const centre = await centreOf(page.locator(SCROLL));
    await page.mouse.move(centre.x, centre.y);
    // Far enough that half of Skip is below the view, with the field above it.
    await page.mouse.wheel(
      0,
      -Math.round(scroller.y + scroller.height - button.y - button.height / 2),
    );
    await expect(page.locator(SCROLL)).toHaveAttribute(
      "data-scroll-mode",
      "free-scrolling",
    );
    await settle(page, STILL_FRAMES);
    await expect(skip).not.toBeInViewport({ ratio: 1 });
    const before = await readView(page);
    const earlier = await rowByKey(earlierMessage(page));

    // Touch the unobscured left side. Locator.tap would scroll to centre the
    // field if the floating jump button covers its middle before focus.
    const field = await boxOf(page.locator(`${CARD} [role="textbox"]`));
    await page.touchscreen.tap(field.x + 10, field.y + field.height / 2);
    await expect(page.locator(EDITOR)).toBeFocused();
    await expect(skip).toBeInViewport({ ratio: 1 });
    await expect(earlier).not.toBeVisible();
    const editing = await settle(page, STILL_FRAMES);
    expect(editing.scrollTop).toBeGreaterThan(before.scrollTop);

    await tapOutside(page);

    await expect(earlier).toBeVisible();
    await expect
      .poll(async () =>
        Math.abs((await readView(page)).scrollTop - before.scrollTop),
      )
      .toBeLessThanOrEqual(1);
    expect((await settle(page, STILL_FRAMES)).mode).toBe("free-scrolling");
  });
});

test.describe("on a wide window", () => {
  test.use({ viewport: { width: 1000, height: 768 } });

  test("typing an answer leaves the transcript as it was", async ({ page }) => {
    await openQuestion(page, "text");
    const earlier = await rowByKey(earlierMessage(page));

    await page.locator(`${CARD} [role="textbox"]`).click();
    await page.keyboard.type("Ships on Tuesday");

    await expect(page.locator(EDITOR)).toBeFocused();
    await expect(page.locator(EDITOR)).toHaveText("Ships on Tuesday");
    await settle(page, STILL_FRAMES);
    await expect(page.locator(EDITING)).toHaveCount(0);
    await expect(earlier).toBeVisible();
  });
});

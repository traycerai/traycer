import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import {
  boxOf,
  groupOf,
  SCROLLER,
  tabUntilFocused,
} from "./support/courier-bubble-line.ts";

const LINE = '[data-testid="courier-bubble-line"]';
const SCROLL_PILL = "[data-chat-scroll-pill]";
const FIND_BAR = '[data-testid="tile-find-bar"]';

async function openRoom(page: Page, height: number): Promise<void> {
  await page.setViewportSize({ width: 1440, height });
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=widths&width=506&font=16`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await page.locator(SCROLLER).evaluate((element) => {
    element.scrollTop = 0;
  });
  await nextFrames(page, 2);
}

async function openEye(
  page: Page,
  height: number,
  listTop: number,
  find: boolean,
): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height });
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=new&find=1&uneven=120&w=760`,
  );
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await page.evaluate(
    (input) => {
      window.__eyeProbe?.setMinimapSide("left");
      if (input.find) window.__eyeProbe?.openFind();
      const scroller = document.querySelector<HTMLElement>(
        '[data-testid="chat-messages-scroll"]',
      );
      if (scroller === null) throw new Error("chat scroller is missing");
      scroller.scrollTop = input.listTop;
    },
    { listTop, find },
  );
  await nextFrames(page, 4);
  const question = page
    .locator("[data-row-key]")
    .filter({ hasText: "Question 0" });
  await expect(question).toBeVisible();
  return question;
}

async function hoverAndCheckCovered(
  page: Page,
  group: Locator,
  coveringControl: Locator,
): Promise<{ point: { x: number; y: number }; opacity: string }> {
  const bubble = group.locator("[data-courier-bubble-box]");
  const line = group.locator(LINE);
  const dots = group.getByRole("button", { name: "Message actions" });
  const bubbleBox = await boxOf(bubble);
  await page.mouse.move(
    bubbleBox.left + 60,
    (bubbleBox.top + bubbleBox.bottom) / 2,
  );
  await nextFrames(page, 2);
  const dotsBox = await boxOf(dots);
  const point = {
    x: dotsBox.left + (dotsBox.right - dotsBox.left) / 2,
    y: dotsBox.top + (dotsBox.bottom - dotsBox.top) / 2,
  };
  const onControl = await coveringControl.evaluate((element, target) => {
    const hit = document.elementFromPoint(target.x, target.y);
    return hit === element || (hit !== null && element.contains(hit));
  }, point);
  expect(onControl).toBe(true);
  const opacity = await line.evaluate(
    (element) => getComputedStyle(element).opacity,
  );
  return { point, opacity };
}

async function scrollAndOpenActions(page: Page, group: Locator): Promise<void> {
  const bubble = group.locator("[data-courier-bubble-box]");
  const dots = group.getByRole("button", { name: "Message actions" });
  const bubbleBox = await boxOf(bubble);
  await page.mouse.move(
    bubbleBox.left + 60,
    (bubbleBox.top + bubbleBox.bottom) / 2,
  );
  const before = await page
    .locator(SCROLLER)
    .evaluate((element) => element.scrollTop);
  await page.mouse.wheel(0, 40);
  await expect
    .poll(() => page.locator(SCROLLER).evaluate((element) => element.scrollTop))
    .toBeGreaterThan(before);
  const line = group.locator(LINE);
  await expect(line).toHaveCSS("opacity", "1");
  const dotsBox = await boxOf(dots);
  const point = {
    x: dotsBox.left + (dotsBox.right - dotsBox.left) / 2,
    y: dotsBox.top + (dotsBox.bottom - dotsBox.top) / 2,
  };
  const onDots = await dots.evaluate((button, target) => {
    const hit = document.elementFromPoint(target.x, target.y);
    return hit === button || (hit !== null && button.contains(hit));
  }, point);
  expect(onDots).toBe(true);
  await page.mouse.click(
    dotsBox.left + (dotsBox.right - dotsBox.left) / 2,
    dotsBox.top + (dotsBox.bottom - dotsBox.top) / 2,
  );
  await expect(page.getByRole("menu")).toBeVisible();
}

test.describe("message actions clear of overlays", () => {
  test("the newest-message arrow keeps its click, then message actions open after scrolling", async ({
    page,
  }) => {
    await openRoom(page, 305);
    const group = groupOf(page, "All green.");
    const arrow = page.locator(SCROLL_PILL);
    const { point, opacity } = await hoverAndCheckCovered(page, group, arrow);
    const scroller = page.locator(SCROLLER);
    await page.mouse.click(point.x, point.y);
    await expect
      .poll(() =>
        scroller.evaluate(
          (element) =>
            element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    expect(opacity).toBe("0");

    await openRoom(page, 305);
    await scrollAndOpenActions(page, groupOf(page, "All green."));
  });

  test("the round eye keeps its click, then message actions open after scrolling", async ({
    page,
  }) => {
    const group = await openEye(page, 600, 66, false);
    const eye = page
      .getByTestId("courier-floating-eye")
      .getByTestId("courier-detailed-view-toggle");
    const { point, opacity } = await hoverAndCheckCovered(page, group, eye);
    await page.mouse.click(point.x, point.y);
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    expect(opacity).toBe("0");

    const next = await openEye(page, 600, 66, false);
    await scrollAndOpenActions(page, next);
  });

  test("Find keeps its click, then message actions open after scrolling", async ({
    page,
  }) => {
    const group = await openEye(page, 720, 58, true);
    const find = page.locator(FIND_BAR);
    await expect(find).toBeVisible();
    const { point, opacity } = await hoverAndCheckCovered(page, group, find);
    await page.mouse.click(point.x, point.y);
    await expect(find).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect(opacity).toBe("0");

    const next = await openEye(page, 720, 58, true);
    await scrollAndOpenActions(page, next);
  });

  test("covered message actions remain keyboard reachable", async ({
    page,
  }) => {
    await openRoom(page, 305);
    const group = groupOf(page, "All green.");
    const bubble = group.locator("[data-courier-bubble-box]");
    const dots = group.getByRole("button", { name: "Message actions" });
    await expect(dots).toHaveAccessibleName("Message actions");
    await bubble.focus();
    await tabUntilFocused(page, "Message actions");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
  });

  test("a tall message's strip clears the eye with Find open and closed", async ({
    page,
  }) => {
    await openEye(page, 720, 0, true);
    const group = groupOf(page, "Part 0 of answer 0");
    const bubble = group.locator("[data-courier-bubble-box]");
    const line = group.locator(LINE);
    const scroller = page.locator(SCROLLER);
    const [bubbleBox, scrollerBox] = await Promise.all([
      boxOf(bubble),
      boxOf(scroller),
    ]);
    await scroller.evaluate(
      (element, by) => element.scrollBy({ top: by }),
      bubbleBox.top - scrollerBox.top + 100,
    );
    await expect
      .poll(() => boxOf(bubble).then((box) => box.top))
      .toBeLessThan(scrollerBox.top);
    expect(bubbleBox.bottom - bubbleBox.top).toBeGreaterThan(330);
    await page.mouse.move(bubbleBox.left + 60, scrollerBox.top + 100);
    await expect(line).toHaveCSS("opacity", "1");
    const lineBox = await boxOf(line);
    const eye = await boxOf(
      page
        .getByTestId("courier-floating-eye")
        .getByTestId("courier-detailed-view-toggle"),
    );
    expect(lineBox.top).toBeGreaterThanOrEqual(eye.bottom + 8);

    await page.evaluate(() => window.__eyeProbe?.closeFind());
    await nextFrames(page, 2);
    const movedBubble = await boxOf(bubble);
    await page.mouse.move(
      movedBubble.left + 60,
      (movedBubble.top + movedBubble.bottom) / 2,
    );
    await expect(line).toHaveCSS("opacity", "1");
    const closedLine = await boxOf(line);
    const closedEye = await boxOf(
      page
        .getByTestId("courier-floating-eye")
        .getByTestId("courier-detailed-view-toggle"),
    );
    expect(closedLine.top).toBeGreaterThanOrEqual(closedEye.bottom + 8);
  });

  test("Tab from the first chat row reaches its controls", async ({ page }) => {
    await openRoom(page, 700);
    const group = groupOf(
      page,
      "Local and staging; ask again before production",
    );
    const bubble = group.locator("[data-courier-bubble-box]");
    await bubble.focus();
    await tabUntilFocused(page, "Message actions");
    await expect(
      group.getByRole("button", { name: "Message actions" }),
    ).toBeFocused();
  });

  test("the previous message's reaction receives the click when the next row is hovered", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&width=506&font=16&react=1`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const reaction = page.getByTestId("courier-person-reaction");
    const next = groupOf(page, "block:capsule-short");
    await reaction.scrollIntoViewIfNeeded();
    await expect(reaction).toBeVisible();
    await next.locator("[data-courier-bubble-box]").hover();
    const box = await boxOf(reaction);
    const onReaction = await reaction.evaluate((button) => {
      const bounds = button.getBoundingClientRect();
      const hit = document.elementFromPoint(
        bounds.left + bounds.width / 2,
        bounds.top + bounds.height / 2,
      );
      return hit === button || (hit !== null && button.contains(hit));
    });
    expect(onReaction).toBe(true);
    await page.mouse.click(
      box.left + (box.right - box.left) / 2,
      box.top + (box.bottom - box.top) / 2,
    );
    await expect
      .poll(() =>
        page.evaluate(() => window.__courierBubbleLineRoom?.reactions().length),
      )
      .toBe(1);
    expect(
      await page.evaluate(() =>
        window.__courierBubbleLineRoom?.reactions().at(-1),
      ),
    ).toMatchObject({ onBlockId: "capsule-reacted", emoji: null });
  });

  test("every reaction in a narrow text-size-20 submenu is hit at its middle", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=widths&width=506&font=20&react=1`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const group = groupOf(page, "block:w-long-bot");
    const dots = group.getByRole("button", { name: "Message actions" });
    await dots.focus();
    await expect(dots).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "React" }).focus();
    await page.keyboard.press("ArrowRight");
    const reactionMenu = page.getByRole("menu", { name: "React" });
    await expect(reactionMenu).toBeVisible();
    const reactions = reactionMenu.getByTestId("courier-reaction-choice");
    const count = await reactions.count();
    expect(count).toBeGreaterThan(0);
    for (let index = 0; index < count; index += 1) {
      const reaction = reactions.nth(index);
      const box = await boxOf(reaction);
      const onReaction = await reaction.evaluate(
        (button, point) => {
          const hit = document.elementFromPoint(point.x, point.y);
          return hit === button || (hit !== null && button.contains(hit));
        },
        {
          x: box.left + (box.right - box.left) / 2,
          y: box.top + (box.bottom - box.top) / 2,
        },
      );
      expect(onReaction).toBe(true);
    }
  });

  test("Escape from a scrolled message's dots returns focus without moving the list", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=widths&width=506&font=16`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    const group = groupOf(page, "block:w-long-bot");
    const bubble = group.locator("[data-courier-bubble-box]");
    const scroller = page.locator(SCROLLER);
    const bubbleBox = await boxOf(bubble);
    const scrollBox = await boxOf(scroller);
    await scroller.evaluate(
      (element, by) => element.scrollBy({ top: by }),
      bubbleBox.top - scrollBox.top + 100,
    );
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(0);
    const movedBubbleBox = await boxOf(bubble);
    await page.mouse.move(
      movedBubbleBox.left + 60,
      (movedBubbleBox.top + movedBubbleBox.bottom) / 2,
    );
    const dots = group.getByRole("button", { name: "Message actions" });
    await dots.click();
    const top = await scroller.evaluate((element) => element.scrollTop);
    await page.keyboard.press("Escape");
    await expect(dots).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(bubble).toBeFocused();
    expect(await scroller.evaluate((element) => element.scrollTop)).toBe(top);
  });
});

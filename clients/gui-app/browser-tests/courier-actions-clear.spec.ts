import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  expectFixtureMessageButtonsPosition,
  fixture,
  isHitAtCentre,
  nextFrames,
  wheelsDelivered,
} from "./support/fixtures.ts";
import {
  boxOf,
  groupOf,
  SCROLLER,
  tabUntilFocused,
} from "./support/courier-bubble-line.ts";

const LINE = '[data-testid="courier-bubble-line"]';
const SCROLL_PILL = "[data-chat-scroll-pill]";
const FIND_BAR = '[data-testid="tile-find-bar"]';

/**
 * The room's messages are from June 2026. When the clock is in another year,
 * their dates also name the year, which widens every bubble.
 */
async function keepRoomDatesInClockYear(page: Page): Promise<void> {
  await page.clock.setFixedTime(new Date("2026-07-01T12:00:00Z"));
}

async function openRoom(page: Page, height: number): Promise<void> {
  await page.setViewportSize({ width: 1440, height });
  await keepRoomDatesInClockYear(page);
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=widths&width=506&font=16&messageButtons=beside`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expectFixtureMessageButtonsPosition(page, "beside");
  await page.locator(SCROLLER).evaluate((element) => {
    element.scrollTop = 0;
  });
  await nextFrames(page, 2);
}

async function resetList(page: Page, top: number): Promise<void> {
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await page.mouse.move(1, 1);
  await page.locator(SCROLLER).evaluate((element, scrollTop) => {
    element.scrollTop = scrollTop;
  }, top);
  await nextFrames(page, 2);
}

async function openEye(
  page: Page,
  options: {
    readonly height: number;
    readonly listTop: number;
    readonly find: boolean;
    readonly minimapSide: "left" | "right";
  },
): Promise<Locator> {
  await page.setViewportSize({ width: 1440, height: options.height });
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=new&find=1&uneven=120&w=760&messageButtons=beside`,
  );
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await expectFixtureMessageButtonsPosition(page, "beside");
  // The probe is there before the page has drawn the chat.
  await expect(
    page.locator(SCROLLER).locator("[data-row-key]").first(),
  ).toBeVisible();
  await page.evaluate((input) => {
    window.__eyeProbe?.setMinimapSide(input.minimapSide);
    if (input.find) window.__eyeProbe?.openFind();
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) throw new Error("chat scroller is missing");
    scroller.scrollTop = input.listTop;
  }, options);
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
  await expect(bubble).toHaveAttribute("data-courier-pointed", "");
  await expect(line).not.toHaveAttribute("data-courier-pointed");
  await nextFrames(page, 10);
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

async function scrollAndOpenActions(
  page: Page,
  group: Locator,
  delta: number,
): Promise<void> {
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
  await page.mouse.wheel(0, delta);
  const scroller = page.locator(SCROLLER);
  if (delta > 0) {
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(before);
  } else {
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBeLessThan(before);
  }
  const movedBubble = await boxOf(bubble);
  await page.mouse.move(
    movedBubble.left + 60,
    (movedBubble.top + movedBubble.bottom) / 2,
  );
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

async function blockNearListTop(scroller: Locator): Promise<string> {
  const blockId = await scroller.evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const targetTop = bounds.top + 150;
    const rows = Array.from(
      element.querySelectorAll<HTMLElement>("[data-row-key]"),
    )
      .filter((candidate) => {
        const rowBounds = candidate.getBoundingClientRect();
        return rowBounds.bottom > bounds.top && rowBounds.top < bounds.bottom;
      })
      .sort(
        (a, b) =>
          Math.abs(a.getBoundingClientRect().top - targetTop) -
          Math.abs(b.getBoundingClientRect().top - targetTop),
      );
    if (rows.length === 0)
      throw new Error("no visible message is near the list's top plus 150px");
    const row = rows[0];
    const block = row.querySelector<HTMLElement>("[data-block-id]");
    if (block === null)
      throw new Error("no message is near the list's top plus 150px");
    return block.dataset.blockId;
  });
  if (blockId === undefined) throw new Error("message has no block id");
  return blockId;
}

test.describe("message actions clear of overlays", () => {
  test("the newest-message arrow keeps its click, then message actions open after scrolling", async ({
    page,
  }) => {
    await openRoom(page, 305);
    const group = groupOf(page, "All green.");
    await scrollAndOpenActions(page, group, 40);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await resetList(page, 0);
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
  });

  test("the round eye keeps its click, then message actions open after scrolling", async ({
    page,
  }) => {
    const group = await openEye(page, {
      height: 600,
      listTop: 66,
      find: false,
      minimapSide: "left",
    });
    await scrollAndOpenActions(page, group, -40);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await resetList(page, 66);
    const eye = page
      .getByTestId("courier-floating-eye")
      .getByTestId("courier-detailed-view-toggle");
    const { point, opacity } = await hoverAndCheckCovered(page, group, eye);
    await page.mouse.click(point.x, point.y);
    await expect(eye).toHaveAttribute("aria-pressed", "true");
    expect(opacity).toBe("0");
  });

  test("Find keeps its click, then message actions open after scrolling", async ({
    page,
  }) => {
    const group = await openEye(page, {
      height: 720,
      listTop: 58,
      find: true,
      minimapSide: "right",
    });
    await scrollAndOpenActions(page, group, -40);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await resetList(page, 58);
    const find = page.locator(FIND_BAR);
    await expect(find).toBeVisible();
    const { point, opacity } = await hoverAndCheckCovered(page, group, find);
    await page.mouse.click(point.x, point.y);
    await expect(find).toBeVisible();
    await expect(page.getByRole("menu")).toHaveCount(0);
    expect(opacity).toBe("0");
  });

  test("the menu stays open for a 20px scroll while its message stays in view", async ({
    page,
  }) => {
    await openRoom(page, 700);
    const scroller = page.locator(SCROLLER);
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight - element.clientHeight - 200;
    });
    await expect
      .poll(() =>
        scroller.evaluate(
          (element) =>
            element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeGreaterThanOrEqual(199);
    const blockId = await blockNearListTop(scroller);
    const group = groupOf(page, `block:${blockId}`);
    const bubble = group.locator("[data-courier-bubble-box]");
    const bubbleBox = await boxOf(bubble);
    await page.mouse.move(
      bubbleBox.left + 30,
      (bubbleBox.top + bubbleBox.bottom) / 2,
    );
    const dots = group.locator("[data-courier-action-dots]");
    await dots.click();
    await expect(page.getByRole("menu")).toBeVisible();

    const before = await scroller.evaluate((element) => element.scrollTop);
    await scroller.evaluate((element) => {
      element.scrollTop += 20;
    });
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(before + 20);
    await nextFrames(page, 20);
    await expect(page.getByRole("menu")).toBeVisible();
    await expect(dots).toHaveAttribute("aria-expanded", "true");
  });

  test("the menu closes when its pane shrinks while the list stays at its end", async ({
    page,
  }) => {
    await openRoom(page, 700);
    const scroller = page.locator(SCROLLER);
    await scroller.evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await expect
      .poll(() =>
        scroller.evaluate(
          (element) =>
            element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
    const blockId = await blockNearListTop(scroller);
    const group = groupOf(page, `block:${blockId}`);
    const bubble = group.locator("[data-courier-bubble-box]");
    const bubbleBox = await boxOf(bubble);
    await page.mouse.move(
      bubbleBox.left + 30,
      (bubbleBox.top + bubbleBox.bottom) / 2,
    );
    const dots = group.locator("[data-courier-action-dots]");
    await dots.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 300 });
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => getComputedStyle(document.body).pointerEvents),
      )
      .not.toBe("none");
    await expect
      .poll(() =>
        scroller.evaluate(
          (element) =>
            element.scrollHeight - element.clientHeight - element.scrollTop,
        ),
      )
      .toBeLessThanOrEqual(1);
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
    await openEye(page, {
      height: 720,
      listTop: 0,
      find: true,
      minimapSide: "left",
    });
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
    const rem = await page.evaluate(() =>
      Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
    );
    expect(lineBox.top).toBeGreaterThanOrEqual(eye.bottom + 0.5 * rem - 1);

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
    expect(closedLine.top).toBeGreaterThanOrEqual(
      closedEye.bottom + 0.5 * rem - 1,
    );
  });

  test("a resting pointer rechecks a tall message's strip as it scrolls under a cover", async ({
    page,
  }) => {
    await openEye(page, {
      height: 720,
      listTop: 0,
      find: false,
      minimapSide: "left",
    });
    const group = groupOf(page, "Part 0 of answer 0");
    const bubble = group.locator("[data-courier-bubble-box]");
    const line = group.locator(LINE);
    const scroller = page.locator(SCROLLER);
    const [bubbleBox, lineBox] = await Promise.all([
      boxOf(bubble),
      boxOf(line),
    ]);
    expect(bubbleBox.bottom - bubbleBox.top).toBeGreaterThan(200);
    await page.evaluate(
      ({ left, top }) => {
        const cover = document.createElement("div");
        cover.dataset.testid = "fixed-action-cover";
        cover.style.cssText = `position:fixed;left:${String(left)}px;top:${String(top)}px;width:60px;height:60px;z-index:99999;background:transparent`;
        document.body.append(cover);
      },
      {
        left: lineBox.left + (lineBox.right - lineBox.left - 60) / 2,
        top: lineBox.top + (lineBox.bottom - lineBox.top - 60) / 2,
      },
    );
    const pointer = {
      x: bubbleBox.left + 30,
      y: bubbleBox.top + 100,
    };
    await page.mouse.move(pointer.x, pointer.y);
    await expect(bubble).toHaveAttribute("data-courier-pointed", "");
    await expect(line).not.toHaveAttribute("data-courier-pointed");
    await nextFrames(page, 10);
    await expect(line).toHaveCSS("opacity", "0");

    const start = await scroller.evaluate((element) => element.scrollTop);
    await scroller.evaluate((element) => {
      element.scrollTop += 80;
    });
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(start + 80);
    const pointerStillOnBubble = await bubble.evaluate((element, point) => {
      const hit = document.elementFromPoint(point.x, point.y);
      return hit === element || (hit !== null && element.contains(hit));
    }, pointer);
    expect(pointerStillOnBubble).toBe(true);
    await expect(line).toHaveAttribute("data-courier-pointed", "");
    await expect(line).toHaveCSS("opacity", "1");

    await scroller.evaluate((element) => {
      element.scrollTop -= 80;
    });
    await expect
      .poll(() => scroller.evaluate((element) => element.scrollTop))
      .toBe(start);
    await expect(line).not.toHaveAttribute("data-courier-pointed");
    await nextFrames(page, 10);
    await expect(line).toHaveCSS("opacity", "0");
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
    await keepRoomDatesInClockYear(page);
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=capsule&width=506&font=16&react=1&messageButtons=beside`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    await expectFixtureMessageButtonsPosition(page, "beside");
    const reaction = page.getByTestId("courier-person-reaction");
    const next = groupOf(page, "block:capsule-short");
    await reaction.scrollIntoViewIfNeeded();
    await expect(reaction).toBeVisible();
    await next.locator("[data-courier-bubble-box]").hover();
    await expect(next.locator(LINE)).toHaveCSS("opacity", "1");
    await expect(
      next.getByRole("button", { name: "Message actions" }),
    ).toBeVisible();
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
    await keepRoomDatesInClockYear(page);
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=widths&width=506&font=20&react=1&messageButtons=beside`,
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
    // A resize can turn follow off before the wheel moves the list. Only
    // accept rest at an offset we saw the transcript scroll up to.
    const scroller = page.locator(SCROLLER);
    await scroller.hover();
    await page.waitForFunction((selector) => {
      const node = document.querySelector<HTMLElement>(selector);
      if (!node || node.clientHeight === 0) return false;
      const start = node.scrollTop;
      if (start <= 0 || node.scrollHeight - node.clientHeight - start > 1)
        return false;

      let reported = start;
      node.addEventListener("scroll", () => {
        reported = node.scrollTop;
        node.removeAttribute("data-list-settled");
      });
      node.addEventListener("legend-list-scroller-settled", (event) => {
        if (
          event instanceof CustomEvent &&
          event.target === node &&
          event.detail === "scroll" &&
          reported < start &&
          node.scrollHeight - node.clientHeight - reported > 1 &&
          reported === node.scrollTop
        )
          node.setAttribute("data-list-settled", "");
      });
      return true;
    }, SCROLLER);
    const height = await scroller.evaluate((node) => node.clientHeight);
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -height }], 0);
    await expect(
      page.locator(`${SCROLLER}[data-list-settled]`),
    ).toHaveAttribute("data-scroll-mode", "free-scrolling");

    const group = groupOf(page, "block:w-long-bot");
    const dots = group.getByRole("button", { name: "Message actions" });
    await group.locator("[data-courier-bubble-box]").focus();
    await tabUntilFocused(page, "Message actions");
    await expect(dots).toBeFocused();
    await expect(dots).toBeInViewport({ ratio: 1 });
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "React" }).focus();
    await page.keyboard.press("ArrowRight");
    const reactionMenu = page.getByRole("menu", { name: "React" });
    await expect(reactionMenu).toBeVisible();
    const reactions = reactionMenu.getByTestId("courier-reaction-choice");
    const count = await reactions.count();
    expect(count).toBe(6);
    for (let index = 0; index < count; index += 1) {
      expect(await isHitAtCentre(reactions.nth(index))).toBe(true);
    }
  });

  test("Escape from a scrolled message's dots returns focus without moving the list", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 700 });
    await keepRoomDatesInClockYear(page);
    await page.goto(
      `${fixture("courier-bubble-line-room")}?scene=widths&width=506&font=16&messageButtons=beside`,
    );
    await page.waitForFunction(
      () => window.__courierBubbleLineRoom?.ready === true,
    );
    await expectFixtureMessageButtonsPosition(page, "beside");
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

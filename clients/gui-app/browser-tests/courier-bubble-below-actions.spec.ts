import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  isHitAtCentre,
  nextFrames,
  pinFixtureDate,
} from "./support/fixtures.ts";
import {
  boxOf,
  capsuleOf,
  contentUnder,
  expectActionsShown,
  groupOf,
  rowBoxes,
  SCROLLER,
  settledBubble,
  type Box,
} from "./support/courier-bubble-line.ts";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

test.use({ viewport: { width: 1440, height: 840 } });

async function open(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?messageButtons=below&font=16&${query}`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await nextFrames(page, 2);
}

function expectClear(pill: Box, obstacle: Box): void {
  expect(
    pill.right <= obstacle.left ||
      pill.left >= obstacle.right ||
      pill.top >= obstacle.bottom ||
      pill.bottom <= obstacle.top,
    JSON.stringify({ pill, obstacle }),
  ).toBe(true);
}

async function clickAt(
  target: Locator,
  point: { x: number; y: number },
): Promise<void> {
  const hit = await target.evaluateHandle((el) => {
    const result = { clicked: false };
    el.addEventListener(
      "click",
      () => {
        result.clicked = true;
      },
      { once: true, capture: true },
    );
    return result;
  });
  await target.page().mouse.click(point.x, point.y);
  expect(await hit.evaluate((result) => result.clicked)).toBe(true);
  await hit.dispose();
}

async function checkChip(group: Locator): Promise<Box> {
  const line = capsuleOf(group);
  const chip = group.getByTestId("courier-thread-chip");
  await expectActionsShown(line);
  const pill = await boxOf(line);
  expectClear(pill, await boxOf(chip));
  expect(await isHitAtCentre(chip)).toBe(true);
  expect(await isHitAtCentre(line.getByRole("button", { name: "Reply" }))).toBe(
    true,
  );
  return pill;
}

for (const width of [390, 260]) {
  test(`pointer and Tab keep actions clear of the thread chip at ${String(width)}px`, async ({
    page,
  }) => {
    await open(page, `scene=action-edges&width=${String(width)}`);
    const { group, bubble } = await settledBubble(
      page,
      "Own message with a thread chip",
    );
    const before = await rowBoxes(page);
    await bubble.hover();
    const pill = await checkChip(group);
    const box = await boxOf(bubble);
    if (width === 390) expect(box.bottom - pill.top).toBeCloseTo(12, 0);
    else expect(pill.bottom).toBeLessThan(box.bottom);
    expect(await rowBoxes(page)).toEqual(before);
    await page.mouse.move(2, 2);
    await page.evaluate(() =>
      window.__courierBubbleLineRoom?.setEditable(true),
    );
    await expect(
      capsuleOf(group).getByRole("button", { name: "Edit" }),
    ).toBeAttached();
    await bubble.focus();
    await page.keyboard.press("Tab");
    await expect(
      capsuleOf(group).getByRole("button", { name: "Reply" }),
    ).toBeFocused();
    await checkChip(group);
    await page.keyboard.press("Escape");
    await expect(bubble).toBeFocused();
    await bubble.hover();
    await checkChip(group);
    const chip = group.getByTestId("courier-thread-chip");
    await clickAt(chip, await centreOf(chip));
  });
}

test("the foot stays clear of the last text line and time", async ({
  page,
}) => {
  await open(page, "scene=action-edges&width=670");
  const group = groupOf(page, "Own message with a reaction");
  const bubble = group.locator("[data-courier-bubble-box]");
  await bubble.hover();
  const line = capsuleOf(group);
  await expectActionsShown(line);
  const pill = await boxOf(line);
  const box = await boxOf(bubble);
  expect(box.bottom - pill.top).toBeCloseTo(12, 0);
  const under = await contentUnder(group, pill);
  expect(under.textBoxes).toBeGreaterThan(0);
  expect(under.timeBoxes).toBeGreaterThan(0);
  expect(under.hits).toEqual([]);
});

test("the reaction picture stays clear of the actions in a narrow column", async ({
  page,
}) => {
  await open(page, "scene=action-edges&width=260");
  const group = groupOf(page, "Own message with a reaction");
  await group.locator("[data-courier-bubble-box]").hover();
  const line = capsuleOf(group);
  await expectActionsShown(line);
  const pill = await boxOf(line);
  const picture = group.locator("[data-courier-reaction-picture]").first();
  expectClear(pill, await boxOf(picture));
  await clickAt(picture, await centreOf(picture));
});

test("the extended Send now target stays clear in a narrow column", async ({
  page,
}) => {
  await open(page, "scene=action-edges&width=210");
  const waiting = groupOf(page, "Own message waiting to send now");
  const send = waiting.getByRole("button", { name: "Waiting. Send now" });
  await waiting.locator("[data-courier-bubble-box]").hover();
  await expectActionsShown(capsuleOf(waiting));
  const bar = await boxOf(send);
  expectClear(await boxOf(capsuleOf(waiting)), {
    ...bar,
    left: bar.left - 6,
    right: bar.right + 6,
    bottom: bar.bottom + 10,
  });
  await clickAt(send, { x: (bar.left + bar.right) / 2, y: bar.bottom + 6 });
});

test("a tall message keeps its buttons above the composer beside the arrow, then returns to its foot", async ({
  page,
}) => {
  await open(page, "scene=side&width=360&extra=1&react=1");
  const { group, bubble } = await settledBubble(page, "Tail:");
  const line = capsuleOf(group);
  const scroller = page.locator(SCROLLER);
  const list = await boxOf(scroller);
  const arrow = page.locator("[data-chat-scroll-pill]");
  const point = {
    x: (await boxOf(bubble)).left + 28,
    y: (list.top + list.bottom) / 2,
  };
  const scrollFootTo = async (bottom: number): Promise<void> => {
    const distance = (await boxOf(bubble)).bottom - bottom;
    await scroller.evaluate((el, delta) => {
      el.scrollTop += delta;
    }, distance);
    await expect
      .poll(async () => Math.abs((await boxOf(bubble)).bottom - bottom))
      .toBeLessThan(1);
    await nextFrames(page, 2);
  };
  const held = async (inset: number): Promise<void> => {
    await expectActionsShown(line);
    const pill = await boxOf(line);
    expect(pill.bottom).toBeCloseTo(list.bottom - inset, 0);
    expect(pill.top).toBeGreaterThanOrEqual((await boxOf(bubble)).top);
    expectClear(pill, await boxOf(arrow));
    expect(await isHitAtCentre(arrow)).toBe(true);
    expect(
      await isHitAtCentre(line.getByRole("button", { name: "Reply" })),
    ).toBe(true);
  };
  await scrollFootTo(list.bottom + 73);
  await page.mouse.move(point.x, point.y);
  await held(0);
  await scrollFootTo(list.bottom - 137);
  // Start at the preferred corner again. Keeping the clear corner from
  // the last scroll would miss a collision when the composer grows.
  await page.mouse.move(2, 2);
  await expect(line).not.toHaveAttribute("data-courier-pointed");
  await page.mouse.move(point.x, point.y);
  await expectActionsShown(line);
  const foot = await boxOf(line);
  const arrowBox = await boxOf(arrow);
  expect(foot.left).toBeLessThan(arrowBox.left);
  expect(foot.right).toBeGreaterThan(arrowBox.right);
  expect((await boxOf(bubble)).bottom - foot.top).toBeCloseTo(12, 0);
  expect((await contentUnder(group, foot)).hits).toEqual([]);
  // No fresh hover. Only the inset changes while the list and pointer stay put.
  await page.evaluate(() =>
    window.__courierBubbleLineRoom?.setComposerInset(180),
  );
  await expect(line).toHaveCSS("bottom", "180px");
  await nextFrames(page, 2);
  await held(180);
  await page.evaluate(() =>
    window.__courierBubbleLineRoom?.setComposerInset(0),
  );
  await expect.poll(() => boxOf(line)).toEqual(foot);
  expect((await contentUnder(group, await boxOf(line))).hits).toEqual([]);
  await expectActionsShown(line);
  // The inline time can extend one pixel below its wrapper. Hold the
  // capsule just inside that pixel without moving the pointer.
  const inset = list.bottom - foot.bottom + 0.75;
  await page.evaluate(
    (px) => window.__courierBubbleLineRoom?.setComposerInset(px),
    inset,
  );
  await expect(scroller).toHaveCSS(
    "--transcript-end-inset",
    String(inset) + "px",
  );
  await nextFrames(page, 2);
  await expectActionsShown(line);
  expectClear(await boxOf(line), await boxOf(bubble.locator("time")));
});

test("Show more keeps its click with actions on the lower edge", async ({
  page,
}) => {
  await open(page, "scene=side&width=670&mention=1");
  const { group, bubble } = await settledBubble(page, "Cap own");
  const more = group.getByRole("button", { name: "Show more" });
  await bubble.hover();
  const line = capsuleOf(group);
  await expectActionsShown(line);
  expectClear(await boxOf(line), await boxOf(more));
  const point = await centreOf(more);
  await page.mouse.click(point.x, point.y);
  await expect(group.getByRole("button", { name: "Show less" })).toBeVisible();
});

test("approaching from both rows leaves the next author's text and next steps clickable", async ({
  page,
}) => {
  await open(page, "scene=side&width=390&group=1&react=1");
  const { group, bubble } = await settledBubble(page, "Teammate one:");
  const name = page
    .locator("[data-row-key]")
    .filter({ has: group })
    .locator("[data-courier-author-name]");
  const target = await name.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  const previous = groupOf(page, "Cap own");
  const priorBox = await boxOf(previous.locator("[data-courier-bubble-box]"));
  const x = priorBox.right - 32;
  const y = priorBox.bottom - 26;
  await page.mouse.move(x, y);
  await expectActionsShown(capsuleOf(previous));
  await clickAt(name, target);
  await bubble.hover();
  await expectActionsShown(capsuleOf(group));
  await page.mouse.move(x, y);
  await clickAt(name, target);
  const reply = groupOf(page, "Reply to teammate:");
  await reply.locator("[data-courier-bubble-box]").hover();
  await expectActionsShown(capsuleOf(reply));
  // The fixture offers Copy on each step but cannot send a step.
  const step = reply.getByRole("button", {
    name: "Review the changelog",
    exact: true,
  });
  expectClear(await boxOf(capsuleOf(reply)), await boxOf(step));
  const point = await centreOf(step);
  await page.mouse.move(point.x, point.y);
  const copy = reply.getByRole("button", {
    name: "Copy next step: Review the changelog",
  });
  await expect(copy).toHaveCSS("opacity", "1");
  await clickAt(copy, await centreOf(copy));
});

test("a scrolled message leaves the turn marks clickable on either side of a narrow chat", async ({
  page,
}) => {
  await open(page, "scene=side&width=360&react=1");
  const { group, bubble } = await settledBubble(page, "Bot twelve line 1");
  const line = capsuleOf(group);
  const marks = page.getByTestId("chat-turn-minimap-hit-strip");
  const list = page.locator(SCROLLER);
  for (const side of ["right", "left"] as const) {
    await page.evaluate(`(async () => {
      const { useLayoutStore } = await import("/src/stores/layout/layout-store.ts");
      const { arrangement, setArrangement } = useLayoutStore.getState();
      setArrangement({...arrangement, minimapSide: ${JSON.stringify(side)}});
    })()`);
    await expect(page.getByTestId("chat-turn-minimap")).toHaveAttribute(
      "data-side",
      side,
    );
    const target = await centreOf(marks);
    const distance = (await boxOf(bubble)).bottom - target.y;
    await list.evaluate((el, delta) => {
      el.scrollTop += delta;
    }, distance);
    await nextFrames(page, 2);
    const box = await boxOf(bubble);
    await page.mouse.move(box.left + 34, box.bottom - 40);
    await expectActionsShown(line);
    const pill = await boxOf(line);
    expect(pill.top).toBeLessThan(target.y);
    expect(pill.bottom).toBeGreaterThan(target.y);
    expectClear(pill, await boxOf(marks));
    expect(await isHitAtCentre(marks)).toBe(true);
  }
});

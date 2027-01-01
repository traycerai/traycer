import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  centreOf,
  fixture,
  nextFrames,
  pinFixtureDate,
  wheelsDelivered,
} from "./support/fixtures.ts";
import {
  capsuleOf,
  expectActionsShown,
  groupOf,
} from "./support/courier-bubble-line.ts";

test.beforeEach(async ({ page }) => {
  await pinFixtureDate(page);
});

const SCROLLER = '[data-testid="chat-messages-scroll"]';
const BOT_TEXT = "Bot twelve line 1";
const PERSON_TEXT = "Cap own";

interface Subject {
  readonly group: Locator;
  readonly bubble: Locator;
  readonly line: Locator;
}

async function openRoom(page: Page, query: string): Promise<void> {
  await page.goto(
    `${fixture("courier-bubble-line-room")}?scene=side&width=670${query}`,
  );
  await page.waitForFunction(
    () => window.__courierBubbleLineRoom?.ready === true,
  );
  await expect(page.locator("[data-courier-bubble]").first()).toBeVisible();
  await nextFrames(page, 8);
}

async function subjectOf(page: Page, text: string): Promise<Subject> {
  const group = groupOf(page, text);
  const bubble = group
    .locator("[data-courier-bubble], [data-courier-bubble-box]")
    .first();
  await bubble.scrollIntoViewIfNeeded();
  await expect(bubble).toBeVisible();
  return { group, bubble, line: capsuleOf(group) };
}

async function placeBubble(
  subject: Subject,
  where: "top-above" | "last-lines" | "past",
): Promise<void> {
  const bubble = subject.bubble;
  const delta = await bubble.evaluate((element, position) => {
    const scroller = element.closest('[data-testid="chat-messages-scroll"]');
    if (!(scroller instanceof HTMLElement)) throw new Error("no transcript");
    const box = element.getBoundingClientRect();
    const list = scroller.getBoundingClientRect();
    if (position === "top-above") return box.top - list.top + 48;
    if (position === "last-lines") return box.bottom - list.bottom + 16;
    return box.bottom - list.top + 40;
  }, where);
  const scrollBox = await bubble.page().locator(SCROLLER).boundingBox();
  if (scrollBox === null) throw new Error("no transcript box");
  await bubble
    .page()
    .mouse.move(
      scrollBox.x + scrollBox.width / 2,
      scrollBox.y + scrollBox.height / 2,
    );
  await wheelsDelivered(bubble.page(), [{ deltaX: 0, deltaY: delta }], 0);
  let offsetLimit = -39;
  if (where === "top-above") offsetLimit = -7;
  if (where === "last-lines") offsetLimit = -15;
  await expect
    .poll(() =>
      bubble.evaluate((element, position) => {
        const scroller = element.closest(
          '[data-testid="chat-messages-scroll"]',
        );
        if (!(scroller instanceof HTMLElement))
          throw new Error("no transcript");
        const box = element.getBoundingClientRect();
        const list = scroller.getBoundingClientRect();
        if (position === "top-above") return box.top - list.top;
        if (position === "last-lines") return box.bottom - list.bottom;
        return box.bottom - list.top;
      }, where),
    )
    .toBeLessThan(offsetLimit);
  await nextFrames(bubble.page(), 4);
}

async function hoverBubble(subject: Subject): Promise<void> {
  await subject.bubble.hover({ position: { x: 28, y: 24 } });
  await expectActionsShown(subject.line);
  await nextFrames(subject.group.page(), 4);
}

async function pointAtVisibleBubble(subject: Subject): Promise<void> {
  const point = await subject.bubble.evaluate((element) => {
    const scroller = element.closest('[data-testid="chat-messages-scroll"]');
    if (!(scroller instanceof HTMLElement)) throw new Error("no transcript");
    const bubble = element.getBoundingClientRect();
    const list = scroller.getBoundingClientRect();
    const top = Math.max(bubble.top, list.top);
    const bottom = Math.min(bubble.bottom, list.bottom);
    return { x: bubble.left + 28, y: (top + bottom) / 2 };
  });
  await subject.group.page().mouse.move(point.x, point.y);
  await expectActionsShown(subject.line);
  await nextFrames(subject.group.page(), 4);
}

test.describe("sticky message actions", () => {
  test.use({ viewport: { width: 1280, height: 300 } });

  test("a tall bot capsule sticks to the list top and keeps its corner", async ({
    page,
  }) => {
    await openRoom(page, "");
    const subject = await subjectOf(page, BOT_TEXT);
    await hoverBubble(subject);
    const resting = await subject.line.boundingBox();
    if (resting === null) throw new Error("no resting capsule box");

    await placeBubble(subject, "top-above");
    await pointAtVisibleBubble(subject);
    const reading = await subject.line.evaluate((line) => {
      const scroller = line.closest('[data-testid="chat-messages-scroll"]');
      const bubble = line
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble], [data-courier-bubble-box]");
      const key = line.querySelector("button");
      if (
        !(scroller instanceof HTMLElement) ||
        bubble === null ||
        bubble === undefined ||
        key === null
      )
        throw new Error("missing capsule geometry");
      const l = line.getBoundingClientRect();
      const s = scroller.getBoundingClientRect();
      const b = bubble.getBoundingClientRect();
      const k = key.getBoundingClientRect();
      const hit = document.elementFromPoint(
        k.left + k.width / 2,
        k.top + k.height / 2,
      );
      return {
        lineTop: l.top,
        listTop: s.top,
        lineLeft: l.left,
        bubbleTop: b.top,
        hitKey: hit !== null && key.contains(hit),
        opacity: getComputedStyle(line).opacity,
      };
    });
    expect(reading.opacity).toBe("1");
    expect(
      Math.abs(reading.lineTop - reading.listTop),
      JSON.stringify(reading),
    ).toBeLessThanOrEqual(1);
    expect(reading.bubbleTop).toBeLessThan(reading.listTop);
    expect(Math.abs(reading.lineLeft - resting.x)).toBeLessThanOrEqual(1);
    expect(reading.hitKey).toBe(true);
  });

  test("the capsule stays inside its bubble at the last lines and leaves after the bubble", async ({
    page,
  }) => {
    await openRoom(page, "");
    const subject = await subjectOf(page, BOT_TEXT);
    await placeBubble(subject, "last-lines");
    await pointAtVisibleBubble(subject);
    const atEnd = await subject.line.evaluate((line) => {
      const bubble = line
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble], [data-courier-bubble-box]");
      if (bubble === null || bubble === undefined) throw new Error("no bubble");
      const l = line.getBoundingClientRect();
      const b = bubble.getBoundingClientRect();
      const s = line
        .closest("[data-courier-capsule-rail]")
        ?.getBoundingClientRect();
      return {
        lineBottom: l.bottom,
        bubbleBottom: b.bottom,
        railBottom: s?.bottom,
      };
    });
    expect(atEnd.lineBottom).toBeLessThanOrEqual(atEnd.bubbleBottom + 1);
    expect(atEnd.railBottom).toBeLessThanOrEqual(atEnd.bubbleBottom + 1);

    await placeBubble(subject, "past");
    const past = await subject.line.evaluate((line) => {
      const scroller = line.closest('[data-testid="chat-messages-scroll"]');
      const bubble = line
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble], [data-courier-bubble-box]");
      const rail = line.closest<HTMLElement>("[data-courier-capsule-rail]");
      if (
        !(scroller instanceof HTMLElement) ||
        bubble === null ||
        bubble === undefined ||
        rail === null
      )
        throw new Error("missing scroll geometry");
      const s = scroller.getBoundingClientRect();
      const b = bubble.getBoundingClientRect();
      const l = line.getBoundingClientRect();
      return {
        bubbleBottom: b.bottom,
        listTop: s.top,
        lineTop: l.top,
        railTop: rail.getBoundingClientRect().top,
        railBottom: rail.getBoundingClientRect().bottom,
        opacity: getComputedStyle(line).opacity,
      };
    });
    expect(past.bubbleBottom).toBeLessThan(past.listTop + 32);
    expect(past.lineTop).toBeGreaterThanOrEqual(past.railTop - 1);
    expect(past.lineTop).toBeLessThanOrEqual(past.railBottom + 1);
    await expect(subject.line).not.toBeInViewport();
  });

  test("at rest the capsule keeps its former top-edge placement", async ({
    page,
  }) => {
    await openRoom(page, "");
    const subject = await subjectOf(page, BOT_TEXT);
    await hoverBubble(subject);
    const edge = await subject.line.evaluate((line) => {
      const bubble = line
        .closest(".group\\/courier-bubble")
        ?.querySelector("[data-courier-bubble], [data-courier-bubble-box]");
      if (bubble === null || bubble === undefined) throw new Error("no bubble");
      return (
        line.getBoundingClientRect().bottom - bubble.getBoundingClientRect().top
      );
    });
    expect(Math.abs(edge - 13)).toBeLessThanOrEqual(1);
  });

  test("the clamped person's Show more remains the coordinate hit target and expands", async ({
    page,
  }) => {
    await openRoom(page, "&mention=1");
    const subject = await subjectOf(page, PERSON_TEXT);
    const showMore = subject.group.getByRole("button", { name: "Show more" });
    await expect(showMore).toBeVisible();
    await placeBubble(subject, "top-above");
    await pointAtVisibleBubble(subject);
    const point = await centreOf(showMore);
    const hit = await page.evaluate(({ x, y }) => {
      const target = document.elementFromPoint(x, y);
      if (target === null) return null;
      const button = target.closest("button");
      if (button === null) return null;
      return button.textContent.trim();
    }, point);
    expect(hit).toBe("Show more");
    await page.mouse.click(point.x, point.y);
    await expect(
      subject.group.getByRole("button", { name: "Show less" }),
    ).toBeVisible();
  });

  test("the expanded person's capsule stops before Show less", async ({
    page,
  }) => {
    await openRoom(page, "&mention=1");
    const subject = await subjectOf(page, PERSON_TEXT);
    await subject.group.getByRole("button", { name: "Show more" }).click();
    const showLess = subject.group.getByRole("button", { name: "Show less" });
    await expect(showLess).toBeVisible();
    await placeBubble(subject, "last-lines");
    await pointAtVisibleBubble(subject);
    const result = await subject.line.evaluate((line) => {
      const stop = line
        .closest(".group\\/courier-bubble")
        ?.querySelector<HTMLElement>("[data-courier-capsule-stop]");
      const showLess = line
        .closest(".group\\/courier-bubble")
        ?.querySelector<HTMLElement>("[data-courier-capsule-stop] button");
      if (
        stop === null ||
        stop === undefined ||
        showLess === null ||
        showLess === undefined
      )
        throw new Error("missing capsule stop control");
      const hitTarget = document.elementFromPoint(
        showLess.getBoundingClientRect().left +
          showLess.getBoundingClientRect().width / 2,
        showLess.getBoundingClientRect().top +
          showLess.getBoundingClientRect().height / 2,
      );
      if (hitTarget === null) throw new Error("Show less did not hit a target");
      const hitButton = hitTarget.closest("button");
      if (hitButton === null) throw new Error("Show less did not hit a button");
      return {
        capsuleBottom: line.getBoundingClientRect().bottom,
        stopTop: stop.getBoundingClientRect().top,
        button: {
          x:
            showLess.getBoundingClientRect().left +
            showLess.getBoundingClientRect().width / 2,
          y:
            showLess.getBoundingClientRect().top +
            showLess.getBoundingClientRect().height / 2,
        },
        hit: hitButton.textContent.trim(),
      };
    });
    expect(result.capsuleBottom).toBeLessThanOrEqual(result.stopTop - 3);
    expect(result.hit).toBe("Show less");
    await page.mouse.click(result.button.x, result.button.y);
    await expect(
      subject.group.getByRole("button", { name: "Show more" }),
    ).toBeVisible();
  });

  test("the capsule shell lets pointer hits pass through", async ({ page }) => {
    await openRoom(page, "");
    const subject = await subjectOf(page, BOT_TEXT);
    await hoverBubble(subject);
    const hit = await subject.line.evaluate((line) => {
      const box = line.getBoundingClientRect();
      const x = box.left + 2;
      const y = box.top + box.height / 2;
      const target = document.elementFromPoint(x, y);
      return {
        pointerEvents: getComputedStyle(line).pointerEvents,
        targetIsCapsule: target !== null && line.contains(target),
      };
    });
    expect(hit.pointerEvents).toBe("none");
    expect(hit.targetIsCapsule).toBe(false);
  });

  test("wheel scrolling advances exactly by each delta without changing row heights", async ({
    page,
  }) => {
    await openRoom(page, "");
    const subject = await subjectOf(page, BOT_TEXT);
    await placeBubble(subject, "top-above");
    await pointAtVisibleBubble(subject);
    const scroller = page.locator(SCROLLER);
    const before = await subject.line.evaluate((line) => {
      const node = line.closest('[data-testid="chat-messages-scroll"]');
      const row = line.closest<HTMLElement>("[data-row-key]");
      if (!(node instanceof HTMLElement)) throw new Error("no transcript");
      if (row === null) throw new Error("no bubble row");
      return {
        top: node.scrollTop,
        rowKey: row.dataset.rowKey,
        rowHeight: row.getBoundingClientRect().height,
        capsuleTop: line.getBoundingClientRect().top,
      };
    });
    const scrollBox = await scroller.boundingBox();
    if (scrollBox === null) throw new Error("no transcript box");
    await pointAtVisibleBubble(subject);
    const deltas = [18, 22, 20, 24];
    await wheelsDelivered(
      page,
      deltas.map((deltaY) => ({ deltaX: 0, deltaY })),
      1,
    );
    await nextFrames(page, 4);
    const after = await subject.line.evaluate((line) => {
      const node = line.closest('[data-testid="chat-messages-scroll"]');
      if (!(node instanceof HTMLElement)) throw new Error("no transcript");
      const row = Array.from(
        node.querySelectorAll<HTMLElement>("[data-row-key]"),
      ).find(
        (candidate) =>
          candidate.dataset.rowKey ===
          line.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey,
      );
      if (row === undefined)
        throw new Error("bubble row left the mounted list");
      return {
        top: node.scrollTop,
        rowKey: row.dataset.rowKey,
        rowHeight: row.getBoundingClientRect().height,
        capsuleTop: line.getBoundingClientRect().top,
      };
    });
    expect(after.top - before.top).toBe(
      deltas.reduce((sum, delta) => sum + delta, 0),
    );
    expect(after.rowKey).toBe(before.rowKey);
    expect(after.rowHeight).toBe(before.rowHeight);
    expect(Math.abs(after.capsuleTop - before.capsuleTop)).toBeLessThanOrEqual(
      1,
    );
  });

  test("keyboard focus reaches the actions and Escape returns to a mid-scrolled bubble", async ({
    page,
  }) => {
    await openRoom(page, "");
    const subject = await subjectOf(page, BOT_TEXT);
    await placeBubble(subject, "top-above");
    await subject.bubble.evaluate((element) =>
      element.focus({ preventScroll: true }),
    );
    await page.keyboard.press("Tab");
    const reply = subject.line.getByRole("button", { name: "Reply" });
    await expect(reply).toBeFocused();
    await expectActionsShown(subject.line);
    await page.keyboard.press("Escape");
    await expect(subject.bubble).toBeFocused();
    const geometry = await subject.bubble.evaluate((bubble) => {
      const scroller = bubble.closest('[data-testid="chat-messages-scroll"]');
      if (!(scroller instanceof HTMLElement)) throw new Error("no transcript");
      const b = bubble.getBoundingClientRect();
      const s = scroller.getBoundingClientRect();
      return {
        bubbleMiddle: (b.top + b.bottom) / 2,
        listTop: s.top,
        listBottom: s.bottom,
      };
    });
    expect(geometry.bubbleMiddle).toBeGreaterThan(geometry.listTop);
    expect(geometry.bubbleMiddle).toBeLessThan(geometry.listBottom);
  });
});

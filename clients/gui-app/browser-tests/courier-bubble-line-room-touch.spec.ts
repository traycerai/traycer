import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { SCROLLER, boxOf, rowBoxes } from "./support/courier-bubble-line.ts";
import {
  ALL_CASES,
  ANSWERED_CASE,
  APPROVAL_CASE,
  LINK_CASE,
  ROW_HEIGHTS,
  type Subject,
  nextOf,
  openFixture,
  restingRowHeights,
  subjectOf,
} from "./support/courier-bubble-line-room.ts";
import { nextFrames } from "./support/fixtures.ts";

async function openLine(page: Page, subject: Subject): Promise<void> {
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
  await subject.bubble.tap({ position: { x: 30, y: 10 } });
  await expect(focusOverlay(page)).toHaveCount(1);
  await expect(focusMenu(page)).toBeVisible();
  await nextFrames(page, 12);
}

/** The focus overlay a tap opens over the list, outside the rows. */
function focusOverlay(page: Page): Locator {
  return page.getByRole("dialog", { name: "Message actions" });
}

function focusMenu(page: Page): Locator {
  return page.getByTestId("courier-focus-menu");
}

/** A real touch at a point, which lands on whatever is there. */
async function touchAt(
  page: Page,
  x: number,
  y: number,
  testInfo: TestInfo,
): Promise<ReadonlyArray<string>> {
  await page.evaluate(() => {
    window.__events = [];
    for (const type of ["pointerdown", "mousedown", "mouseup", "click"]) {
      document.addEventListener(
        type,
        (event) => {
          const hit = event.target instanceof Element ? event.target : null;
          // A press on a button's own text counts for the button.
          const t = hit?.closest("button, a") ?? hit;
          window.__events?.push(
            `${type}:${t?.tagName ?? "?"}:${t?.getAttribute("aria-label") ?? t?.getAttribute("data-slot") ?? ""}`,
          );
        },
        true,
      );
    }
  });
  await page.touchscreen.tap(x, y);
  const events = await page.evaluate(() => window.__events ?? []);
  testInfo.annotations.push({
    type: "events",
    description: JSON.stringify(events),
  });
  await nextFrames(page, 4);
  return events;
}

/**
 * How many px tall the hit area of a button is: from its centre, points up and
 * down in 1px steps while `elementFromPoint` still finds the button.
 */
async function hitSpanOf(button: Locator): Promise<number> {
  return button.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const x = (rect.left + rect.right) / 2;
    const middle = (rect.top + rect.bottom) / 2;
    const reaches = (y: number): boolean =>
      el.contains(document.elementFromPoint(x, y));
    let up = 0;
    while (up < 80 && reaches(middle - up - 1)) up += 1;
    let down = 0;
    while (down < 80 && reaches(middle + down + 1)) down += 1;
    return up + down + 1;
  });
}

/** What `elementFromPoint` finds at a point sits inside `locator`. */
async function hitIsIn(
  locator: Locator,
  x: number,
  y: number,
): Promise<boolean> {
  return locator.evaluate(
    (el, point) => el.contains(document.elementFromPoint(point.x, point.y)),
    { x, y },
  );
}

test.describe("phone 390x844", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("every row keeps the height it has without the pill", async ({
    page,
  }) => {
    await openFixture(page);
    expect(await restingRowHeights(page)).toEqual(ROW_HEIGHTS.phone);
  });

  for (const bubbleCase of ALL_CASES.filter((c) => c.next !== null)) {
    test(`tap: ${bubbleCase.name}`, async ({ page }) => {
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      const rowsBefore = await rowBoxes(page);

      await openLine(page, subject);

      // Touch actions are in the focus overlay, not in the bubble's row.
      await expect(focusOverlay(page)).toHaveCount(1);
      await expect(
        subject.group.getByTestId("courier-bubble-line"),
      ).toHaveCount(0);
      expect(await rowBoxes(page)).toEqual(rowsBefore);
    });
  }

  test("closing the overlay restores taps on the decided approval under the message", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
    await openLine(page, subject);
    await page.keyboard.press("Escape");
    await expect(focusOverlay(page)).toHaveCount(0);
    await expect(subject.pill).toHaveCount(0);
    const box = await boxOf(trigger);
    const x = box.left + 30;
    expect(await hitIsIn(trigger, x, box.top + 2)).toBe(true);
    const events = await touchAt(page, x, box.top + 2, testInfo);

    expect(events).toEqual([
      "pointerdown:BUTTON:Approved 1 request",
      "mousedown:BUTTON:Approved 1 request",
      "mouseup:BUTTON:Approved 1 request",
      "click:BUTTON:Approved 1 request",
    ]);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(focusOverlay(page)).toHaveCount(0);
  });

  test("a dim tap over an answered card dismisses without opening it", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    const toggle = nextOf(subject).locator("button[aria-expanded]").first();
    await openLine(page, subject);
    const box = await boxOf(toggle);
    const menu = await boxOf(focusMenu(page));
    const x = Math.max(box.left + 30, menu.right + 8);
    const y = box.top + 2;
    expect(x).toBeLessThan(box.right);
    expect(await hitIsIn(page.getByTestId("courier-focus-dim"), x, y)).toBe(
      true,
    );
    const events = await touchAt(page, x, y, testInfo);

    expect(events.every((event) => !event.includes(":BUTTON:"))).toBe(true);
    await expect(focusOverlay(page)).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-expanded", "false");
  });
});

test.describe("phone 390x844, a message with a card right under it", () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });

  test("with the bubble's upper edge clipped, a tap opens the overlay, and closing it leaves the approval's top edge hittable", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
    const list = await boxOf(page.locator(SCROLLER));
    const bubble = await boxOf(subject.bubble);
    await page
      .locator(SCROLLER)
      .evaluate(
        (el, by) => el.scrollBy({ top: by }),
        bubble.top - (list.top - 16),
      );
    await nextFrames(page, 12);
    const now = await boxOf(subject.bubble);

    await page.touchscreen.tap(now.left + 24, list.top + 40);
    await expect(focusOverlay(page)).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(focusOverlay(page)).toHaveCount(0);

    const box = await boxOf(trigger);
    const x = box.left + 30;
    expect(await hitIsIn(trigger, x, box.top + 2)).toBe(true);
    const events = await touchAt(page, x, box.top + 2, testInfo);
    expect(events).toEqual([
      "pointerdown:BUTTON:Approved 1 request",
      "mousedown:BUTTON:Approved 1 request",
      "mouseup:BUTTON:Approved 1 request",
      "click:BUTTON:Approved 1 request",
    ]);
    await expect(focusOverlay(page)).toHaveCount(0);
  });
});

test.describe("tablet 820x1180, touch", () => {
  // Wide enough for the pill, but a finger drives it: Chrome reports a coarse
  // pointer only while it emulates a mobile device, so the actions open in the
  // focus overlay, as on a phone, and never the pill.
  test.use({
    viewport: { width: 820, height: 1180 },
    hasTouch: true,
    isMobile: true,
  });

  test("the touch overlay opens without drawing desktop message actions or moving the rows", async ({
    page,
  }) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    await expect(focusOverlay(page)).toHaveCount(0);
    const rowsBefore = await rowBoxes(page);

    await openLine(page, subject);

    await expect(focusMenu(page)).toHaveCSS("position", "absolute");
    await expect(subject.pill).toHaveCount(0);
    expect(await rowBoxes(page)).toEqual(rowsBefore);
  });

  test("a dim tap over an approval dismisses without opening it", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const approval = nextOf(subject).locator("button").first();
    await approval.evaluate((element) => {
      element.style.transform = "translateX(260px)";
    });
    await openLine(page, subject);
    const box = await boxOf(approval);
    const menu = await boxOf(focusMenu(page));
    const x = Math.max(box.left + 30, menu.right + 8);
    const y = box.top + 2;
    expect(x).toBeLessThan(box.right);
    expect(await hitIsIn(page.getByTestId("courier-focus-dim"), x, y)).toBe(
      true,
    );
    const events = await touchAt(page, x, y, testInfo);

    expect(events.every((event) => !event.includes(":BUTTON:"))).toBe(true);
    await expect(focusOverlay(page)).toHaveCount(0);
    await expect(approval).toHaveAttribute("aria-expanded", "false");
  });

  test("after closing the overlay, a tap on the decided approval opens the approval, not the overlay", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, APPROVAL_CASE);
    const trigger = nextOf(subject).getByRole("button").first();
    await openLine(page, subject);
    await page.keyboard.press("Escape");
    await expect(focusOverlay(page)).toHaveCount(0);

    const box = await boxOf(trigger);
    const x = box.left + 30;
    expect(await hitIsIn(trigger, x, box.top + 2)).toBe(true);
    const events = await touchAt(page, x, box.top + 2, testInfo);

    expect(events).toEqual([
      "pointerdown:BUTTON:Approved 1 request",
      "mousedown:BUTTON:Approved 1 request",
      "mouseup:BUTTON:Approved 1 request",
      "click:BUTTON:Approved 1 request",
    ]);
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await expect(focusOverlay(page)).toHaveCount(0);
  });

  test("after closing the overlay, a tap on the answered question's toggle opens the card, not the overlay", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, ANSWERED_CASE);
    const toggle = nextOf(subject).locator("button[aria-expanded]").first();
    await openLine(page, subject);
    await page.keyboard.press("Escape");
    await expect(focusOverlay(page)).toHaveCount(0);

    const box = await boxOf(toggle);
    const x = box.left + 30;
    expect(await hitIsIn(toggle, x, box.top + 2)).toBe(true);
    const events = await touchAt(page, x, box.top + 2, testInfo);

    expect(
      events.map((event) => event.split(":")[0] + ":" + event.split(":")[1]),
    ).toEqual([
      "pointerdown:BUTTON",
      "mousedown:BUTTON",
      "mouseup:BUTTON",
      "click:BUTTON",
    ]);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    await expect(focusOverlay(page)).toHaveCount(0);
  });

  test("a tap on a link in the bubble's last line reaches the link under an opened overlay", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const subject = await subjectOf(page, LINK_CASE);
    const link = subject.group
      .locator("a")
      .filter({ hasText: "the release notes" });
    await openLine(page, subject);
    await page.evaluate(() => {
      window.__linkTaps = [];
      document.addEventListener(
        "click",
        (event) => {
          // Staying on the page: the click is only recorded.
          event.preventDefault();
          const target = event.target instanceof Element ? event.target : null;
          window.__linkTaps?.push(
            target?.closest("a")?.textContent ??
              target?.closest("button")?.getAttribute("aria-label") ??
              "elsewhere",
          );
        },
        true,
      );
    });

    const box = await boxOf(link);
    const x = (box.left + box.right) / 2;
    expect(await hitIsIn(link, x, box.bottom - 2)).toBe(true);
    await touchAt(page, x, box.bottom - 2, testInfo);

    expect(await page.evaluate(() => window.__linkTaps)).toEqual([
      "the release notes",
    ]);
  });

  for (const [label, bubbleCase] of [
    ["answered question", ANSWERED_CASE],
    ["decided approval", APPROVAL_CASE],
  ] as const) {
    test(`opened, its menu rows keep 44px of height: ${label}`, async ({
      page,
    }) => {
      await openFixture(page);
      const subject = await subjectOf(page, bubbleCase);
      await openLine(page, subject);

      const menu = focusMenu(page);
      await expect(
        menu.getByRole("menuitem", { name: "Message details" }),
      ).toHaveCount(1);
      const items = menu.getByRole("menuitem");
      const count = await items.count();
      expect(count).toBeGreaterThan(0);
      for (let i = 0; i < count; i += 1) {
        expect(await hitSpanOf(items.nth(i))).toBeGreaterThanOrEqual(44);
      }
    });
  }
});

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import {
  SCROLLER,
  expectActionsShown,
  rowBoxes,
  tabUntilFocused,
} from "./support/courier-bubble-line.ts";
import {
  ALL_CASES,
  ANSWERED_CASE,
  type BubbleCase,
  FOOTER_CASE,
  GROUP_CASES,
  LAST_CASE,
  PERSON_CASE,
  ROW_HEIGHTS,
  RUNNING_CASE,
  RUNNING_ROW_INDEX,
  type Subject,
  bubbleBox,
  caseNamed,
  nextBubble,
  openFixture,
  openGroupFixture,
  openLineRoom,
  restingRowHeights,
  subjectOf,
} from "./support/courier-bubble-line-room.ts";
import { nextFrames } from "./support/fixtures.ts";

/** The drawn rows of one message by key, with their heights. */
async function heightsOfRowsOf(
  page: Page,
  messageId: string,
): Promise<Record<string, number>> {
  return page.evaluate((id) => {
    const heights: Record<string, number> = {};
    for (const row of document.querySelectorAll(
      `[data-message-id="${id}"][data-row-key]`,
    )) {
      heights[row.getAttribute("data-row-key") ?? ""] =
        row.getBoundingClientRect().height;
    }
    return heights;
  }, messageId);
}

interface PillReading {
  readonly pillHeight: number;
  readonly topOffset: number;
  readonly cornerInset: number;
  readonly sideGap: number;
  readonly firstLineOverlap: boolean;
  readonly authorElements: number;
  readonly authorIntersections: number;
  readonly footerMeasured: boolean;
  readonly footerOverlap: number;
}

/** Measures the pill against its bubble's first text line and nearby author/footer content. */
async function readPill(subject: Subject): Promise<PillReading> {
  return subject.group.evaluate((group) => {
    const pill = group.querySelector<HTMLElement>(
      '[data-testid="courier-bubble-line"]',
    );
    const pillGroup =
      pill?.closest<HTMLElement>("[data-courier-bubble-group]") ?? null;
    const bubble =
      pillGroup?.querySelector<HTMLElement>("[data-courier-bubble-box]") ??
      null;
    if (pill === null || pillGroup === null || bubble === null)
      throw new Error("no pill or bubble");
    const p = pill.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();
    const column = pillGroup.getBoundingClientRect();
    const startsAtLeft = b.left - column.left < column.right - b.right;
    // At a short bubble's corner the buttons extend outwards.
    const fitsInside = b.width >= p.width + 40;
    const textRects = (root: Element, requireFirstLine: boolean): DOMRect[] => {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const rects: DOMRect[] = [];
      let node = walker.nextNode();
      while (node !== null) {
        if (
          node.parentElement !== null &&
          node.parentElement.closest(".sr-only") === null
        ) {
          const range = document.createRange();
          range.selectNodeContents(node);
          rects.push(
            ...Array.from(range.getClientRects()).filter(
              (rect) => rect.width > 1 && rect.height > 1,
            ),
          );
        }
        node = walker.nextNode();
      }
      if (
        requireFirstLine &&
        root.textContent.trim().length > 0 &&
        rects.length === 0
      )
        throw new Error("text has no measurable first line");
      return rects;
    };
    const overlaps = (a: DOMRect, b: DOMRect): boolean =>
      a.right > b.left &&
      a.left < b.right &&
      a.bottom > b.top &&
      a.top < b.bottom;
    const text = bubble.querySelector("[data-courier-stamp-body]") ?? bubble;
    const rects = textRects(text, true);
    const firstTop = Math.min(...rects.map((rect) => rect.top));
    const firstLine = rects.filter((rect) => Math.abs(rect.top - firstTop) < 1);
    const firstLineOverlap = firstLine.some((rect) => overlaps(rect, p));
    const row = pillGroup.closest("[data-row-key]");
    const authors = Array.from(
      row?.querySelectorAll(
        '[data-testid^="bot-mascot-"], [data-testid="person-avatar"], [data-courier-author] span.truncate',
      ) ?? [],
    );
    const authorIntersections = authors.filter((element) => {
      return textRects(element, false).some(
        (rect) => rect.width > 0 && rect.height > 0 && overlaps(rect, p),
      );
    }).length;
    const footer = Array.from(pillGroup.children).find(
      (child) =>
        child !== bubble &&
        child !== pill &&
        child.textContent.includes("Ran on"),
    );
    const footerRects =
      footer === undefined ? [] : Array.from(footer.getClientRects());
    const footerMeasured = footerRects.some(
      (rect) => rect.width > 0 && rect.height > 0,
    );
    const footerOverlap = footerMeasured
      ? p.bottom - Math.min(...footerRects.map((rect) => rect.top))
      : Number.NaN;
    return {
      pillHeight: p.height,
      topOffset: p.top - b.top,
      cornerInset: startsAtLeft
        ? b.right - (fitsInside ? p.right : p.left)
        : (fitsInside ? p.left : p.right) - b.left,
      sideGap: p.left - b.right,
      firstLineOverlap,
      authorElements: authors.length,
      authorIntersections,
      footerMeasured,
      footerOverlap,
    };
  });
}

async function expectPill(
  position: "above" | "beside",
  subject: Subject,
  bubbleCase: BubbleCase,
  testInfo: TestInfo,
): Promise<PillReading> {
  const reading = await readPill(subject);
  testInfo.annotations.push({
    type: "pill",
    description: JSON.stringify(reading),
  });
  expect(reading.firstLineOverlap, JSON.stringify(reading)).toBe(false);
  expect(Math.abs(reading.pillHeight - 32)).toBeLessThanOrEqual(1);
  if (position === "above") {
    expect(Math.abs(reading.topOffset + 19)).toBeLessThanOrEqual(1);
    expect(Math.abs(reading.cornerInset - 20)).toBeLessThanOrEqual(1);
  } else {
    expect(Math.abs(reading.sideGap - 6)).toBeLessThanOrEqual(1);
  }
  if (bubbleCase.onItsWay) {
    // While held by the host, the corner shows the waiting bar in place of the time
    // (no "waiting for" text); the bar is drawn over the bubble.
    const stamp = subject.group.locator("[data-courier-bubble-stamp]");
    await expect(stamp.locator("time")).toHaveCount(0);
    await expect(stamp.getByTestId("courier-waiting-bar")).toBeVisible();
    await expect(stamp).not.toContainText("waiting for");
    await expect(
      subject.group.locator('[data-testid="courier-sending-bar"]'),
    ).toHaveCount(1);
  }
  if (bubbleCase.footer) {
    expect(reading.footerMeasured).toBe(true);
    expect(reading.footerOverlap).toBeLessThanOrEqual(0.5);
  }
  return reading;
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const shot = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: shot });
  await testInfo.attach(name, { path: shot, contentType: "image/png" });
}

async function setTheme(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate(
    (next) => window.__courierBubbleLineRoom?.setTheme(next),
    mode,
  );
  await expect(page.locator("html")).toHaveClass(
    mode === "dark" ? /\bdark\b/ : /\blight\b/,
  );
  await nextFrames(page, 4);
}

/** Keeps the bubble's actions away from the list's clipped top edge. */
async function keepActionsBelowListTop(subject: Subject): Promise<void> {
  await subject.bubble.evaluate((bubble) => {
    const scroller = document.querySelector<HTMLElement>(
      '[data-testid="chat-messages-scroll"]',
    );
    if (scroller === null) throw new Error("the transcript list is missing");
    const room =
      bubble.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    if (room < 24)
      scroller.scrollTop -= Math.min(scroller.scrollTop, 24 - room);
  });
  await nextFrames(subject.group.page(), 4);
}

/** Hovers the bubble's text area to show its actions. */
async function hoverBubble(subject: Subject): Promise<void> {
  await subject.bubble.hover({ position: { x: 30, y: 20 } });
}

async function checkHover(
  page: Page,
  testInfo: TestInfo,
  bubbleCase: BubbleCase,
  position: "above" | "beside",
): Promise<PillReading> {
  const subject = await subjectOf(page, bubbleCase);
  await expect(subject.pill).toHaveCSS("position", "sticky");
  await keepActionsBelowListTop(subject);
  const rowsBefore = await rowBoxes(page);
  await hoverBubble(subject);
  await expectActionsShown(subject.pill);
  await nextFrames(page, 4);
  const reading = await expectPill(position, subject, bubbleCase, testInfo);
  expect(await rowBoxes(page)).toEqual(rowsBefore);
  return reading;
}

test.describe("desktop 1000x900", () => {
  test.use({ viewport: { width: 1000, height: 900 } });

  test("every row keeps the height it has without the pill", async ({
    page,
  }) => {
    await openFixture(page);
    expect(await restingRowHeights(page)).toEqual(ROW_HEIGHTS.desktop);
  });

  test("bubbles of one sender stand 8px apart, and a change of sender 18px", async ({
    page,
  }) => {
    await openFixture(page);
    // Walk bottom-to-top so each `subjectOf` call matches its upward scan from
    // the list's end instead of leaving later rows below the mounted window.
    for (const [from, to, expected] of [
      ["Person wrapped:", "End:", 18],
      ["Person short:", "Line 0 of a long message", 8],
      ["Last bot:", "Person short:", 18],
      ["Pair first:", "Pair second:", 8],
    ] as const) {
      const subject = await subjectOf(page, caseNamed(from));
      const upper = await subject.bubble.boundingBox();
      const lower = await bubbleBox(page, to).boundingBox();
      if (upper === null || lower === null) {
        throw new Error(`${from} and ${to} are not both drawn`);
      }
      const gap = lower.y - (upper.y + upper.height);
      expect(
        Math.abs(gap - expected),
        `${from} stands ${gap}px above ${to}, not ${expected}px`,
      ).toBeLessThanOrEqual(0.5);
    }
  });

  for (const bubbleCase of ALL_CASES) {
    test(`hover: ${bubbleCase.name}`, async ({ page }, testInfo) => {
      await openFixture(page);
      await checkHover(page, testInfo, bubbleCase, "above");
      if (bubbleCase === FOOTER_CASE) {
        await picture(page, testInfo, "pill-review-footer");
      }
      if (bubbleCase === RUNNING_CASE) {
        await picture(page, testInfo, "pill-review-running");
      }
    });
  }

  for (const position of ["above", "beside"] as const) {
    test(`keyboard focus: the answered question's actions ${position} stay clear of the card`, async ({
      page,
    }, testInfo) => {
      if (position === "beside") {
        await page.setViewportSize({ width: 1280, height: 900 });
        await openLineRoom(page, "?messageButtons=beside");
      } else {
        await openFixture(page);
      }
      const subject = await subjectOf(page, ANSWERED_CASE);
      await keepActionsBelowListTop(subject);
      const rowsBefore = await rowBoxes(page);

      // From the bubble, which is not in the tab order itself, real Tab presses
      // reach its first action: Reply.
      await subject.bubble.focus();
      await tabUntilFocused(page, "Reply");
      await expectActionsShown(subject.pill);
      await nextFrames(page, 4);

      await expectPill(position, subject, ANSWERED_CASE, testInfo);
      expect(await rowBoxes(page)).toEqual(rowsBefore);
    });
  }

  for (const mode of ["light", "dark"] as const) {
    for (const [label, bubbleCase] of [
      ["answered", ANSWERED_CASE],
      ["person", PERSON_CASE],
    ] as const) {
      test(`${mode} theme: ${label} bubble`, async ({ page }, testInfo) => {
        await openFixture(page);
        await setTheme(page, mode);
        const subject = await subjectOf(page, bubbleCase);

        await keepActionsBelowListTop(subject);
        await hoverBubble(subject);
        await expectActionsShown(subject.pill);
        await nextFrames(page, 4);

        await expectPill("above", subject, bubbleCase, testInfo);
        await picture(page, testInfo, `pill-${label}-${mode}`);
      });
    }
  }

  test("a running turn that gains a send keeps every earlier row's height and their pills inside them", async ({
    page,
  }, testInfo) => {
    await openFixture(page);
    const runningId = `message-${String(RUNNING_ROW_INDEX)}`;
    await subjectOf(page, RUNNING_CASE);
    const heightsBefore = await heightsOfRowsOf(page, runningId);
    // One row per send so far.
    expect(Object.keys(heightsBefore)).toHaveLength(3);

    await page.evaluate(() => window.__courierBubbleLineRoom?.appendSend());
    await expect(bubbleBox(page, "block:running-four")).toBeVisible();
    await nextFrames(page, 10);

    const heightsAfter = await heightsOfRowsOf(page, runningId);
    expect(Object.keys(heightsAfter)).toHaveLength(4);
    for (const [key, height] of Object.entries(heightsBefore)) {
      expect(heightsAfter[key], key).toBe(height);
    }

    // Every part, the earlier ones and the new last, keeps its pill in its row.
    const afterCases: ReadonlyArray<BubbleCase> = [
      {
        ...RUNNING_CASE,
        text: "block:running-one",
        next: nextBubble("block:running-two"),
      },
      { ...RUNNING_CASE, next: nextBubble("block:running-three") },
      {
        ...caseNamed("block:running-three"),
        next: nextBubble("block:running-four"),
      },
      {
        ...caseNamed("block:running-three"),
        text: "block:running-four",
        next: nextBubble("Person waiting:"),
      },
    ];
    for (const bubbleCase of afterCases) {
      const part = await subjectOf(page, bubbleCase);
      await keepActionsBelowListTop(part);
      await hoverBubble(part);
      await expectActionsShown(part.pill);
      await nextFrames(page, 4);
      await expectPill("above", part, bubbleCase, testInfo);
      await page.mouse.move(1, 1);
    }
  });

  test("a list following its end stays at the end while the last bubble is hovered or focused", async ({
    page,
  }) => {
    await openFixture(page);
    const scroller = page.locator(SCROLLER);
    const atEnd = (): Promise<number> =>
      scroller.evaluate((el) =>
        Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop),
      );
    const subject = await subjectOf(page, LAST_CASE);
    expect(await atEnd()).toBeLessThanOrEqual(1);

    await hoverBubble(subject);
    await expectActionsShown(subject.pill);
    for (let frame = 0; frame < 5; frame += 1) {
      await nextFrames(page, 6);
      expect(await atEnd()).toBeLessThanOrEqual(1);
    }

    await page.mouse.move(1, 1);
    await subject.actions.getByRole("button").first().focus();
    for (let frame = 0; frame < 5; frame += 1) {
      await nextFrames(page, 6);
      expect(await atEnd()).toBeLessThanOrEqual(1);
    }
  });
});

test.describe("group chat, desktop 1000x900", () => {
  test.use({ viewport: { width: 1000, height: 900 } });

  test("every row keeps the height it has without the pill", async ({
    page,
  }) => {
    await openGroupFixture(page);
    expect(await restingRowHeights(page)).toEqual(ROW_HEIGHTS.group);
  });

  for (const bubbleCase of GROUP_CASES) {
    test(`hover: ${bubbleCase.name}`, async ({ page }, testInfo) => {
      await openGroupFixture(page);
      const reading = await checkHover(page, testInfo, bubbleCase, "above");
      expect(reading.authorElements).toBeGreaterThan(0);
      expect(reading.authorIntersections).toBe(0);
    });
  }
});

test.describe("Beside, desktop 1280x900", () => {
  test.use({ viewport: { width: 1280, height: 900 } });
  for (const bubbleCase of [
    caseNamed("Person short:"),
    caseNamed("Pair first:"),
    GROUP_CASES[0],
  ]) {
    test(`hover: ${bubbleCase.name}`, async ({ page }, testInfo) => {
      const group = GROUP_CASES.includes(bubbleCase);
      await openLineRoom(
        page,
        group ? "?messageButtons=beside&group=1" : "?messageButtons=beside",
      );
      const reading = await checkHover(page, testInfo, bubbleCase, "beside");
      if (group) {
        expect(reading.authorElements).toBeGreaterThan(0);
        expect(reading.authorIntersections).toBe(0);
      }
    });
  }
});

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

declare global {
  interface Window {
    /** Brings the next message of `?scene=reading` or `?scene=asked`. */
    __nextMessage?: () => void;
    /** Leaves the chat's tab, or with `null` comes back to it. */
    __hideChat?: (hidden: "kept" | "collapsed" | null) => void;
  }
}

const SHOTS_DIR = process.env.OUTSIDE_EVENT_SHOTS_DIR;
const WIDTHS = [390, 1152] as const;

async function saveShot(page: Page, name: string): Promise<void> {
  if (SHOTS_DIR === undefined) return;
  mkdirSync(SHOTS_DIR, { recursive: true });
  await page.screenshot({ path: join(SHOTS_DIR, name), fullPage: true });
}

async function open(page: Page, width: number, query: string): Promise<void> {
  await page.setViewportSize({ width, height: 844 });
  await page.goto(`${fixture("outside-event")}?${query}`);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
}

async function pageWidth(page: Page): Promise<number> {
  return page.evaluate(() => document.documentElement.scrollWidth);
}

for (const scene of ["incident", "worker"] as const) {
  for (const detailed of ["0", "1"] as const) {
    test(`${scene}, detailed=${detailed}: the event's card fits its column`, async ({
      page,
    }) => {
      for (const width of WIDTHS) {
        await open(page, width, `scene=${scene}&detailed=${detailed}`);
        const card = page.getByTestId("external-event");
        await expect(card).toBeVisible();
        await nextFrames(page, 2);

        const box = await card.evaluate((element) => {
          const column = element.closest("[data-user-message-display]");
          if (column === null) throw new Error("Missing message column");
          const bounds = element.getBoundingClientRect();
          return {
            left: bounds.left,
            columnLeft: column.getBoundingClientRect().left,
            width: bounds.width,
            overflow: element.scrollWidth - element.clientWidth,
          };
        });
        expect(Math.abs(box.left - box.columnLeft)).toBeLessThanOrEqual(0.5);
        expect(box.width).toBeLessThanOrEqual(640);
        expect(box.overflow).toBeLessThanOrEqual(0);
        expect(await pageWidth(page)).toBeLessThanOrEqual(width);

        const title = await card
          .getByText(/^TypeError/)
          .evaluate((element) => ({
            height: element.getBoundingClientRect().height,
            lineHeight: parseFloat(getComputedStyle(element).lineHeight),
            textOverflow: getComputedStyle(element).textOverflow,
            cut: element.scrollWidth > element.clientWidth,
          }));
        expect(title.height).toBeLessThan(title.lineHeight * 1.5);
        expect(title.textOverflow).toBe("ellipsis");
        if (width === 390) expect(title.cut).toBe(true);

        const link = card.getByRole("button", { name: "Open in Sentry" });
        const cardBox = await card.boundingBox();
        const linkBox = await link.boundingBox();
        if (cardBox === null || linkBox === null)
          throw new Error("Missing card or button box");
        expect(linkBox.x).toBeGreaterThanOrEqual(cardBox.x);
        expect(linkBox.y).toBeGreaterThanOrEqual(cardBox.y);
        expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(
          cardBox.x + cardBox.width,
        );
        expect(linkBox.y + linkBox.height).toBeLessThanOrEqual(
          cardBox.y + cardBox.height,
        );
        if (width === 390) expect(linkBox.height).toBeGreaterThanOrEqual(44);

        await saveShot(page, `${scene}-${detailed}-${String(width)}.png`);
      }
    });
  }
}

test("the line of several events is cut where it doesn't fit", async ({
  page,
}) => {
  await open(page, 200, "scene=missed&detailed=0");
  const words = await page
    .getByRole("button", { name: /^4 issues/ })
    .getByText(/^4 issues/)
    .evaluate((element) => ({
      textOverflow: getComputedStyle(element).textOverflow,
      cut: element.scrollWidth > element.clientWidth,
    }));
  expect(words).toEqual({ textOverflow: "ellipsis", cut: true });
});

test("several events stand as one line that opens on a press", async ({
  page,
}) => {
  for (const width of WIDTHS) {
    await open(page, width, "scene=missed&detailed=0");
    const line = page.getByRole("button", { name: /^4 issues/ });
    await expect(line).toHaveAttribute("aria-expanded", "false");
    await nextFrames(page, 2);

    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    await saveShot(page, `missed-closed-${String(width)}.png`);

    await line.click();
    await expect(line).toHaveAttribute("aria-expanded", "true");
    const links = page.getByRole("link");
    await expect(links).toHaveCount(4);
    await expect(page.locator("p").filter({ has: links })).toHaveCount(4);
    const last = page.getByText(/CHECKOUT-45/);
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 0.99 });
    await expect(
      page.getByRole("button", { name: /^Show (more|less)$/ }),
    ).toHaveCount(0);
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);
    await saveShot(page, `missed-open-${String(width)}.png`);
  }
});

for (const theme of ["dark", "light"] as const) {
  for (const { name, open: still, resolved, line, more } of [
    {
      name: "one is open",
      open: 1,
      resolved: 1,
      line: /^1 incident ·/,
      more: null,
    },
    {
      name: "more are open than the card names",
      open: 5,
      resolved: 2,
      line: /^2 incidents ·/,
      more: /^2 more incidents, /,
    },
    {
      name: "all are resolved",
      open: 0,
      resolved: 3,
      line: /^3 incidents ·/,
      more: null,
    },
  ] as const) {
    test(`missed incidents, ${name}: the open ones stand over one line of the rest, ${theme}`, async ({
      page,
    }) => {
      for (const width of WIDTHS) {
        await open(
          page,
          width,
          `scene=missed-incidents&open=${String(still)}&resolved=${String(resolved)}&theme=${theme}`,
        );
        const openCard = page.getByRole("group", {
          name: "PagerDuty incidents still open",
        });
        const resolvedCard = page.getByRole("group", {
          name: "Resolved PagerDuty incidents",
        });
        const rest = page.getByRole("button", { name: line });
        await expect(rest).toHaveAttribute("aria-expanded", "false");
        await expect(openCard).toHaveCount(still === 0 ? 0 : 1);
        await expect(openCard.getByText(/ · Still open · /)).toHaveCount(
          Math.min(still, 3),
        );
        await expect(openCard.getByText(/more incident/)).toHaveCount(
          more === null ? 0 : 1,
        );
        if (more !== null) await expect(openCard.getByText(more)).toBeVisible();
        await expect(resolvedCard).toHaveCount(0);
        await nextFrames(page, 2);
        const shot = `missed-${String(still)}-open-${theme}-${String(width)}`;
        await saveShot(page, `${shot}.png`);

        await rest.click();
        await expect(rest).toHaveAttribute("aria-expanded", "true");
        await expect(resolvedCard.getByText(/ · Resolved at /)).toHaveCount(
          resolved,
        );
        if (still > 0) {
          const card = await boxOf(openCard);
          expect(card.y + card.height).toBeLessThanOrEqual(await top(rest));
        }
        await expect(page.getByText(/could not reach you/)).toHaveCount(0);
        await nextFrames(page, 2);
        expect(await pageWidth(page)).toBeLessThanOrEqual(width);
        await saveShot(page, `${shot}-all.png`);
      }
    });
  }
}

test("the trigger's row stands in the card, and a press pauses it", async ({
  page,
}) => {
  const line = "All projects · Issue created · All levels";
  for (const width of WIDTHS) {
    await open(page, width, "scene=incident&detailed=0");
    const card = page.getByTestId("external-event");
    const pause = card.getByRole("button", { name: "Pause" });
    await expect(pause).toBeVisible();
    await expect(card.getByText(`Trigger · ${line}`)).toBeVisible();
    await nextFrames(page, 2);

    const cardBox = await card.boundingBox();
    const buttonBox = await pause.boundingBox();
    if (cardBox === null || buttonBox === null)
      throw new Error("Missing card or button box");
    expect(buttonBox.x).toBeGreaterThanOrEqual(cardBox.x);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(
      cardBox.x + cardBox.width,
    );
    expect(buttonBox.y + buttonBox.height).toBeLessThanOrEqual(
      cardBox.y + cardBox.height,
    );
    if (width === 390) expect(buttonBox.height).toBeGreaterThanOrEqual(44);
    expect(
      await card.evaluate(
        (element) => element.scrollWidth - element.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
    expect(await pageWidth(page)).toBeLessThanOrEqual(width);

    await pause.click();
    await expect(card.getByRole("button", { name: "Resume" })).toBeVisible();
    await expect(card.getByText(`Trigger paused · ${line}`)).toBeVisible();
    await saveShot(page, `paused-${String(width)}.png`);
  }
});

test("a worker's chat draws no trigger row on the card", async ({ page }) => {
  await open(page, 1152, "scene=worker&detailed=0");
  const card = page.getByTestId("external-event");
  await expect(card).toBeVisible();
  await nextFrames(page, 2);
  await expect(card.getByText(/^Trigger/)).toHaveCount(0);
  await expect(
    card.getByRole("button", { name: /^(Pause|Resume)$/ }),
  ).toHaveCount(0);
});

const BUSY_DAY_DIVIDERS = [
  "Sentry · API-118",
  "Sentry · CHECKOUT-42",
  "Sentry · PAYMENTS-9",
  "Sentry · API-121",
];
const BUSY_DAY_QUESTION = "Which of these is worst?";
const BUSY_DAY_REPLY = "CHECKOUT-42. 96 people couldn’t pay today.";

async function top(locator: Locator): Promise<number> {
  return (await boxOf(locator)).y;
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("Missing box");
  return box;
}

for (const theme of ["dark", "light"] as const) {
  test(`a day of issues folds, and one opens in place, ${theme}`, async ({
    page,
  }) => {
    for (const width of WIDTHS) {
      await open(page, width, `scene=busy-day&theme=${theme}`);
      const dividers = page.getByTestId("outside-fold");
      await expect(dividers).toHaveText(BUSY_DAY_DIVIDERS);
      await expect(page.getByTestId("external-event")).toHaveCount(0);
      const question = page.getByText(BUSY_DAY_QUESTION);
      const reply = page.getByText(BUSY_DAY_REPLY);
      await expect(question).toBeVisible();
      await expect(reply).toBeVisible();
      await nextFrames(page, 2);
      expect(await top(question)).toBeGreaterThan(await top(dividers.nth(3)));
      expect(await top(reply)).toBeGreaterThan(await top(question));
      expect(await pageWidth(page)).toBeLessThanOrEqual(width);
      await saveShot(page, `busy-day-${theme}-${String(width)}.png`);

      const toggles = dividers.getByRole("button");
      await toggles.nth(1).click();
      await expect(toggles.nth(1)).toHaveAttribute("aria-expanded", "true");
      for (const closed of [0, 2, 3]) {
        await expect(toggles.nth(closed)).toHaveAttribute(
          "aria-expanded",
          "false",
        );
      }
      const card = page.getByTestId("external-event");
      await expect(card).toHaveCount(1);
      const answer = page.getByText(/^Carts with a removed coupon/);
      await expect(answer).toBeVisible();
      await nextFrames(page, 2);
      const toggleBox = await boxOf(toggles.nth(1));
      const cardBox = await boxOf(card);
      const answerBox = await boxOf(answer);
      const nextTop = await top(dividers.nth(2));
      expect(
        cardBox.y - (toggleBox.y + toggleBox.height),
      ).toBeGreaterThanOrEqual(8);
      expect(answerBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
      expect(answerBox.y + answerBox.height).toBeLessThanOrEqual(nextTop);
      expect(await pageWidth(page)).toBeLessThanOrEqual(width);
      await saveShot(page, `busy-day-open-${theme}-${String(width)}.png`);

      await toggles.nth(1).click();
      await expect(toggles.nth(1)).toHaveAttribute("aria-expanded", "false");
      await expect(card).toHaveCount(0);
    }
  });
}

test("the Detailed view folds no issue", async ({ page }) => {
  for (const width of WIDTHS) {
    await open(page, width, "scene=busy-day&detailed=1");
    await expect(page.getByTestId("external-event")).toHaveCount(4);
    await expect(page.getByTestId("outside-fold")).toHaveCount(0);
  }
});

/** Wheels up from below it, as a reader does, until `line` is in the upper half of the view. */
async function scrollUpTo(page: Page, line: Locator): Promise<void> {
  const { width } = await boxOf(page.locator("body"));
  await page.mouse.move(width / 2, 400);
  for (let step = 0; step < 80; step += 1) {
    // The list draws only what is near the view.
    const tops = await line.evaluateAll((lines) =>
      lines.map((element) => element.getBoundingClientRect().top),
    );
    if (tops.some((y) => y >= 0 && y <= 420)) return;
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -240 }], 0);
    await nextFrames(page, 2);
  }
  throw new Error(`never reached ${line.toString()}`);
}

/** Every paragraph of a long answer in the view, with its place. */
async function paragraphsInView(page: Page): Promise<ReadonlyArray<string>> {
  return page.getByText(/, paragraph \d+\. /).evaluateAll((lines) =>
    lines
      .map((line) => ({
        text: line.textContent,
        box: line.getBoundingClientRect(),
      }))
      .filter(({ box }) => box.bottom > 0 && box.top < window.innerHeight)
      .map(
        ({ text, box }) =>
          `${text.slice(0, 26)} at ${String(Math.round(box.top))}`,
      ),
  );
}

async function nextMessage(page: Page): Promise<void> {
  await page.evaluate(() => window.__nextMessage?.());
  await nextFrames(page, 4);
}

async function hideChat(
  page: Page,
  hidden: "kept" | "collapsed" | null,
): Promise<void> {
  await page.evaluate((next) => window.__hideChat?.(next), hidden);
  await nextFrames(page, 4);
}

function toggle(page: Page, reference: string): Locator {
  return page
    .getByTestId("outside-fold")
    .getByRole("button", { name: `Sentry · ${reference}` });
}

const READ = "CHECKOUT-42";
const NEXT = "PAYMENTS-9";

async function expectFold(
  page: Page,
  reference: string,
  open: boolean,
): Promise<void> {
  await expect(toggle(page, reference)).toHaveAttribute(
    "aria-expanded",
    String(open),
  );
}

for (const width of WIDTHS) {
  test(`an answer being read keeps its place as other issues arrive, ${String(width)}`, async ({
    page,
  }) => {
    await open(page, width, "scene=reading");
    // Its card is above the view: only the answer is on the screen.
    await scrollUpTo(page, page.getByText(`${READ}, paragraph 9.`));
    const seen = await paragraphsInView(page);
    expect(seen.length).toBeGreaterThan(3);

    // An issue, its answer, one more issue, then the person's own message.
    for (let arrived = 0; arrived < 4; arrived += 1) {
      await nextMessage(page);
      expect(await paragraphsInView(page)).toEqual(seen);
    }
    await saveShot(page, `reading-${String(width)}.png`);

    await scrollUpTo(page, toggle(page, READ));
    await expectFold(page, READ, true);
    await toggle(page, READ).click();
    await expectFold(page, READ, false);
    await expect(page.getByText(`${READ}, paragraph 1.`)).toHaveCount(0);
  });

  test(`a card in view keeps its place and focus under its new line, ${String(width)}`, async ({
    page,
  }) => {
    await open(page, width, "scene=reading");
    const button = page.getByRole("button", { name: "Open in Sentry" }).first();
    await scrollUpTo(page, button);
    await button.focus();
    const before = await top(button);
    const seen = await paragraphsInView(page);

    await nextMessage(page);
    await expect(toggle(page, READ)).toBeVisible();
    await expect(button).toBeFocused();
    expect(Math.abs((await top(button)) - before)).toBeLessThanOrEqual(1);
    expect(await paragraphsInView(page)).toEqual(seen);
    await saveShot(page, `reading-card-${String(width)}.png`);
  });

  test(`an answer read to its end stays above the next issue, ${String(width)}`, async ({
    page,
  }) => {
    await open(page, width, "scene=reading");
    const last = page.getByText(`${READ}, paragraph 24.`);
    await expect(last).toBeInViewport();
    await nextFrames(page, 2);

    await nextMessage(page);
    await expect(page.getByTestId("external-event").last()).toBeInViewport({
      ratio: 1,
    });
    await expect(last).toBeInViewport();
    await saveShot(page, `reading-end-${String(width)}.png`);

    // At the chat's end, the person's own message folds what stayed open.
    await nextMessage(page);
    await nextMessage(page);
    await nextMessage(page);
    await expect(page.getByText(BUSY_DAY_QUESTION)).toBeInViewport();
    await scrollUpTo(page, toggle(page, READ));
    await expectFold(page, READ, false);
    await expectFold(page, NEXT, false);
  });

  test(`the person's own message folds what they read only at the chat's end, ${String(width)}`, async ({
    page,
  }) => {
    await open(page, width, "scene=asked");
    await expect(page.getByText(`${READ}, paragraph 24.`)).toBeInViewport();
    await nextFrames(page, 2);
    await nextMessage(page);
    await expect(page.getByText(BUSY_DAY_QUESTION)).toBeInViewport();
    await expectFold(page, READ, false);

    await open(page, width, "scene=asked");
    await scrollUpTo(page, page.getByText(`${READ}, paragraph 9.`));
    const seen = await paragraphsInView(page);
    expect(seen.length).toBeGreaterThan(3);
    await nextMessage(page);
    expect(await paragraphsInView(page)).toEqual(seen);
    await scrollUpTo(page, toggle(page, READ));
    await expectFold(page, READ, true);
  });

  for (const hidden of ["kept", "collapsed"] as const) {
    test(`an answer being read is there after the tab was left, ${hidden}, ${String(width)}`, async ({
      page,
    }) => {
      await open(page, width, "scene=reading");
      await scrollUpTo(page, page.getByText(`${READ}, paragraph 9.`));
      const seen = await paragraphsInView(page);
      expect(seen.length).toBeGreaterThan(3);

      // An issue comes while the tab is left, then its answer and one more.
      for (const arrivals of [1, 2]) {
        await hideChat(page, hidden);
        for (let arrived = 0; arrived < arrivals; arrived += 1) {
          await nextMessage(page);
        }
        await hideChat(page, null);
        expect(await paragraphsInView(page)).toEqual(seen);
      }
      await scrollUpTo(page, toggle(page, READ));
      await expectFold(page, READ, true);
    });

    test(`a card in view keeps its place after the tab was left, ${hidden}, ${String(width)}`, async ({
      page,
    }) => {
      await open(page, width, "scene=reading");
      const button = page
        .getByRole("button", { name: "Open in Sentry" })
        .first();
      await scrollUpTo(page, button);
      const before = await top(button);

      await hideChat(page, hidden);
      await nextMessage(page);
      await hideChat(page, null);
      await expect(toggle(page, READ)).toBeVisible();
      expect(Math.abs((await top(button)) - before)).toBeLessThanOrEqual(1);
    });

    for (const [reference, arrivals] of [
      [READ, 0],
      [NEXT, 2],
    ] as const) {
      // Its row is the one the chat puts back.
      test(`${reference}'s card at the view's top edge keeps its place after the tab was left, ${hidden}, ${String(width)}`, async ({
        page,
      }) => {
        await open(page, width, "scene=reading");
        for (let arrived = 0; arrived < arrivals; arrived += 1) {
          await nextMessage(page);
        }
        const card = page.getByTestId("external-event").last();
        await scrollUpTo(
          page,
          reference === READ ? card : page.getByText(`${READ}, paragraph 24.`),
        );
        await expect(card).toBeInViewport();
        const wheel = { deltaX: 0, deltaY: Math.round((await top(card)) - 5) };
        await wheelsDelivered(page, [wheel], 0);
        await nextFrames(page, 4);
        expect(Math.abs((await top(card)) - 5)).toBeLessThanOrEqual(1);
        const seen = await paragraphsInView(page);

        await hideChat(page, hidden);
        await nextMessage(page);
        await hideChat(page, null);
        expect(await paragraphsInView(page)).toEqual(seen);
        await expectFold(page, reference, true);
      });
    }

    test(`the card under an answer's end keeps its place after the tab was left, ${hidden}, ${String(width)}`, async ({
      page,
    }) => {
      await open(page, width, "scene=reading");
      await nextMessage(page);
      await nextMessage(page);
      await scrollUpTo(page, page.getByText(`${READ}, paragraph 24.`));
      const card = page.getByTestId("external-event").last();
      await expect(card).toBeInViewport({ ratio: 1 });
      const before = await top(card);

      await hideChat(page, hidden);
      await nextMessage(page);
      await hideChat(page, null);
      await expect(toggle(page, NEXT)).toBeVisible();
      expect(Math.abs((await top(card)) - before)).toBeLessThanOrEqual(1);
    });
  }

  test(`the card under an answer's end keeps its place as a third issue arrives, ${String(width)}`, async ({
    page,
  }) => {
    await open(page, width, "scene=reading");
    await nextMessage(page);
    await nextMessage(page);
    await scrollUpTo(page, page.getByText(`${READ}, paragraph 24.`));
    const card = page.getByTestId("external-event").last();
    await expect(card).toBeInViewport({ ratio: 1 });
    const before = await top(card);
    const seen = (await paragraphsInView(page)).filter((line) =>
      line.startsWith(NEXT),
    );

    await nextMessage(page);
    await expect(toggle(page, NEXT)).toBeVisible();
    expect(Math.abs((await top(card)) - before)).toBeLessThanOrEqual(1);
    // The line comes in between them, so only what stands under it can stay.
    expect(
      (await paragraphsInView(page)).filter((line) => line.startsWith(NEXT)),
    ).toEqual(seen);
    await saveShot(page, `reading-between-${String(width)}.png`);
  });

  test(`an issue left behind folds as another arrives, ${String(width)}`, async ({
    page,
  }) => {
    await open(page, width, "scene=reading");
    await nextMessage(page);
    await nextMessage(page);
    await scrollUpTo(page, page.getByText(`${NEXT}, paragraph 5.`));
    const seen = await paragraphsInView(page);

    await nextMessage(page);
    expect(await paragraphsInView(page)).toEqual(seen);

    await scrollUpTo(page, toggle(page, READ));
    await expectFold(page, READ, false);
    await expectFold(page, NEXT, true);
  });
}

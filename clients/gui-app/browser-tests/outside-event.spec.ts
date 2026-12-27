import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { fixture, nextFrames, wheelsDelivered } from "./support/fixtures.ts";

declare global {
  interface Window {
    /** Brings the next message of `?scene=reading` or `?scene=asked`. */
    __nextMessage?: () => void;
    __loadEarlierActivity?: () => void;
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

function activityLine(page: Page): Locator {
  return page.getByTestId("outside-fold").getByRole("button");
}

function previews(page: Page): Locator {
  return page.getByTestId("outside-activity-cards");
}

async function openLine(page: Page, name: string): Promise<void> {
  const line = activityLine(page);
  await expect(line).toHaveAccessibleName(name);
  await expect(line).toHaveAttribute("aria-expanded", "false");
  await expect(previews(page)).toHaveCount(0);
  await line.click();
  await expect(line).toHaveAttribute("aria-expanded", "true");
  await expect(previews(page)).toBeVisible();
}

async function openConversation(page: Page, title: RegExp): Promise<void> {
  const conversation = previews(page).getByRole("button", { name: title });
  await expect(conversation).toHaveAttribute("aria-expanded", "false");
  await conversation.click();
  await expect(conversation).toHaveAttribute("aria-expanded", "true");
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
        if (scene === "worker" || detailed === "0") {
          await openLine(page, "Sentry · 1 issue");
          await openConversation(page, /TypeError/);
        } else await expect(activityLine(page)).toHaveCount(0);
        const card = page.getByTestId("external-event");
        await expect(card).toBeVisible();
        await nextFrames(page, 2);
        await expect(card.getByText(/^Trigger/)).toHaveCount(0);
        await expect(
          card.getByRole("button", { name: /^(Pause|Resume)$/ }),
        ).toHaveCount(0);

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
  await openLine(page, "Sentry · 4 issues");
  await openConversation(page, /4 issues/);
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
    await expect(page.getByText(/^4 issues came in/)).toBeVisible();
    await openLine(page, "Sentry · 4 issues");
    await openConversation(page, /4 issues/);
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
        const count = String(still + resolved);
        await openLine(
          page,
          `PagerDuty · ${count} incidents · ${String(resolved)} resolved`,
        );
        await openConversation(page, /incidents/);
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
  test(`a day of issues shares a line before the person's question, ${theme}`, async ({
    page,
  }) => {
    for (const width of WIDTHS) {
      await open(page, width, `scene=busy-day&theme=${theme}`);
      const line = activityLine(page);
      const card = page.getByTestId("external-event");
      const question = page.getByText(BUSY_DAY_QUESTION);
      const reply = page.getByText(BUSY_DAY_REPLY);
      const answer = page.getByText(/^Carts with a removed coupon/);
      await expect(line).toHaveCount(1);
      await expect(card).toHaveCount(0);
      await expect(answer).toHaveCount(0);
      await expect(question).toBeVisible();
      await expect(reply).toBeVisible();
      expect(await top(question)).toBeGreaterThan(await top(line));
      expect(await top(reply)).toBeGreaterThan(await top(question));
      expect(await pageWidth(page)).toBeLessThanOrEqual(width);
      await saveShot(page, `busy-day-${theme}-${String(width)}.png`);

      await openLine(page, "Sentry · 4 issues");
      const choices = previews(page).locator("button[aria-expanded]");
      await expect(choices).toHaveText([
        /RangeError/,
        /CardError/,
        /TypeError/,
      ]);
      await expect(
        previews(page).getByRole("button", { name: "Show all 4" }),
      ).toBeVisible();
      await expect(answer).toHaveCount(0);
      await openConversation(page, /TypeError/);
      await expect(card).toHaveCount(1);
      await expect(card.getByText(/^TypeError/)).toBeVisible();
      await expect(answer).toBeVisible();
      await nextFrames(page, 2);
      const toggleBox = await boxOf(line);
      const previewBox = await boxOf(previews(page));
      const cardBox = await boxOf(card);
      const answerBox = await boxOf(answer);
      expect(previewBox.y).toBeGreaterThanOrEqual(
        toggleBox.y + toggleBox.height,
      );
      expect(cardBox.y).toBeGreaterThanOrEqual(
        previewBox.y + previewBox.height,
      );
      expect(answerBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height);
      expect(answerBox.y + answerBox.height).toBeLessThanOrEqual(
        await top(question),
      );
      expect(await pageWidth(page)).toBeLessThanOrEqual(width);
      await saveShot(page, `busy-day-open-${theme}-${String(width)}.png`);

      await line.click();
      await expect(line).toHaveAttribute("aria-expanded", "false");
      await expect(card).toHaveCount(0);
      await expect(answer).toHaveCount(0);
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

const READ = "CHECKOUT-42";
const NEXT = "PAYMENTS-9";

function expandedIssue(page: Page, title: RegExp): Locator {
  return page.getByTestId("external-event").filter({ hasText: title });
}

async function startReading(
  page: Page,
  width: number,
  scene: "reading" | "asked",
): Promise<void> {
  await open(page, width, `scene=${scene}`);
  await openLine(page, "Sentry · 1 issue");
  await openConversation(page, /TypeError/);
  const last = page.getByText(`${READ}, paragraph 24.`);
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
}

async function readMiddle(
  page: Page,
  issue: string,
): Promise<readonly string[]> {
  // On a wide screen the ninth paragraph can already be in view at the
  // end. Wheel away from the tail before measuring a free-scrolling reader.
  await scrollUpTo(page, page.getByText(`${issue}, paragraph 6.`));
  await expect(page.getByTestId("chat-messages-scroll")).toHaveAttribute(
    "data-scroll-mode",
    "free-scrolling",
  );
  const seen = await paragraphsInView(page);
  expect(seen.length).toBeGreaterThan(3);
  return seen;
}

async function readCard(page: Page, issue: string): Promise<Locator> {
  if (issue === NEXT) {
    await nextMessage(page);
    await nextMessage(page);
    await scrollUpTo(page, previews(page));
    await openConversation(page, /CardError/);
  }
  const card = expandedIssue(page, issue === READ ? /TypeError/ : /CardError/);
  await scrollUpTo(page, card);
  await expect(card).toBeInViewport();
  return card;
}

for (const width of WIDTHS) {
  test(`opening a line above an unmarked answer preserves the reading position, ${String(width)}`, async ({
    page,
  }) => {
    await open(page, width, "scene=visible-answer");
    const line = activityLine(page);
    await expect(page.getByText(`${READ}, paragraph 24.`)).toBeInViewport();
    await scrollUpTo(page, line);
    await line.focus();
    // Keep keyboard focus on the disclosure while wheeling into the answer.
    const paragraph = page.getByText(`${READ}, paragraph 1.`);
    await wheelsDelivered(
      page,
      [{ deltaX: 0, deltaY: Math.round(await top(paragraph)) + 40 }],
      0,
    );
    await nextFrames(page, 4);
    await expect(line).toBeFocused();
    expect(await top(paragraph)).toBeLessThan(0);
    const seen = await paragraphsInView(page);
    expect(seen.length).toBeGreaterThan(3);
    await page.keyboard.press("Enter");
    await expect(line).toHaveAttribute("aria-expanded", "true");
    await expect(previews(page)).toBeAttached();
    await nextFrames(page, 4);
    expect(await paragraphsInView(page)).toEqual(seen);
  });

  test(`an expanded note keeps its place across new issues and older history, ${String(width)}`, async ({
    page,
  }) => {
    await startReading(page, width, "reading");
    const seen = await readMiddle(page, READ);
    await page.evaluate(() => window.__loadEarlierActivity?.());
    await nextFrames(page, 4);
    expect(await paragraphsInView(page)).toEqual(seen);
    // An issue, its note, another issue, and a message from the person.
    for (let arrived = 0; arrived < 4; arrived += 1) {
      await nextMessage(page);
      expect(await paragraphsInView(page)).toEqual(seen);
    }
    await saveShot(page, `reading-${String(width)}.png`);
    await scrollUpTo(page, activityLine(page));
    await expect(activityLine(page)).toHaveAccessibleName("Sentry · 4 issues");
    await expect(activityLine(page)).toHaveAttribute("aria-expanded", "true");
    await expect(
      previews(page).getByRole("button", { name: /TypeError/ }),
    ).toHaveAttribute("aria-expanded", "true");
    await activityLine(page).click();
    await expect(activityLine(page)).toHaveAttribute("aria-expanded", "false");
    await expect(page.getByText(`${READ}, paragraph 1.`)).toHaveCount(0);
  });

  test(`a focused issue keeps its place as a new conversation joins the card, ${String(width)}`, async ({
    page,
  }) => {
    await startReading(page, width, "reading");
    const card = await readCard(page, READ);
    const button = card.getByRole("button", { name: "Open in Sentry" });
    await button.focus();
    const before = await top(button);
    const seen = await paragraphsInView(page);
    await nextMessage(page);
    await expect(button).toBeFocused();
    expect(Math.abs((await top(button)) - before)).toBeLessThanOrEqual(1);
    expect(await paragraphsInView(page)).toEqual(seen);
    await saveShot(page, `reading-card-${String(width)}.png`);
  });

  test(`the end follows a person's question without closing the chosen conversation, ${String(width)}`, async ({
    page,
  }) => {
    await startReading(page, width, "asked");
    await nextMessage(page);
    await expect(page.getByText(BUSY_DAY_QUESTION)).toBeInViewport();
    await expect(page.getByText(`${READ}, paragraph 24.`)).toBeInViewport();
    await scrollUpTo(page, activityLine(page));
    await expect(activityLine(page)).toHaveAttribute("aria-expanded", "true");
    await expect(
      previews(page).getByRole("button", { name: /TypeError/ }),
    ).toHaveAttribute("aria-expanded", "true");
  });

  test(`a second issue stays closed until chosen and keeps its note in place, ${String(width)}`, async ({
    page,
  }) => {
    await startReading(page, width, "reading");
    await nextMessage(page);
    await nextMessage(page);
    await scrollUpTo(page, previews(page));
    await expect(expandedIssue(page, /CardError/)).toHaveCount(0);
    await openConversation(page, /CardError/);
    await page.getByText(`${NEXT}, paragraph 24.`).scrollIntoViewIfNeeded();
    const seen = await readMiddle(page, NEXT);
    await nextMessage(page);
    expect(await paragraphsInView(page)).toEqual(seen);
    await scrollUpTo(page, previews(page));
    await expect(
      previews(page).getByRole("button", { name: /CardError/ }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      previews(page).getByRole("button", { name: /TypeError/ }),
    ).toHaveAttribute("aria-expanded", "true");
    await expect(
      previews(page).getByRole("button", { name: /RangeError/ }),
    ).toHaveAttribute("aria-expanded", "false");
  });

  for (const hidden of ["kept", "collapsed"] as const) {
    test(`an answer being read is there after the tab was left, ${hidden}, ${String(width)}`, async ({
      page,
    }) => {
      await startReading(page, width, "reading");
      const seen = await readMiddle(page, READ);
      for (const arrivals of [1, 2]) {
        await hideChat(page, hidden);
        for (let arrived = 0; arrived < arrivals; arrived += 1)
          await nextMessage(page);
        await hideChat(page, null);
        expect(await paragraphsInView(page)).toEqual(seen);
      }
      await scrollUpTo(page, activityLine(page));
      await expect(activityLine(page)).toHaveAccessibleName(
        "Sentry · 3 issues",
      );
      await expect(activityLine(page)).toHaveAttribute("aria-expanded", "true");
    });

    for (const issue of [READ, NEXT]) {
      test(`${issue}'s event at the view's top edge keeps its place after the tab was left, ${hidden}, ${String(width)}`, async ({
        page,
      }) => {
        await startReading(page, width, "reading");
        const card = await readCard(page, issue);
        await wheelsDelivered(
          page,
          [{ deltaX: 0, deltaY: Math.round((await top(card)) - 5) }],
          0,
        );
        await nextFrames(page, 4);
        expect(Math.abs((await top(card)) - 5)).toBeLessThanOrEqual(1);
        const seen = await paragraphsInView(page);
        expect(seen.length).toBeGreaterThan(0);
        await hideChat(page, hidden);
        await nextMessage(page);
        await hideChat(page, null);
        expect(Math.abs((await top(card)) - 5)).toBeLessThanOrEqual(1);
        expect(await paragraphsInView(page)).toEqual(seen);
      });
    }
  }
}

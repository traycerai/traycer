import { expect, test, type Locator, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// The marks on the Detailed view's agent-to-agent cards, laid out by real
// Chrome (fixture: `src/__tests__/browser/a2a-card-marks.tsx`): a bot's
// mascot is 16px, a worker's and a thread's mark 14px, each centred on the
// line of the peer's name, and a long name truncates while the mark keeps its
// width.

async function openFixture(page: Page): Promise<void> {
  await page.goto(fixture("a2a-card-marks"));
  await expect(page.locator("[data-card]")).toHaveCount(8);
  await nextFrames(page, 3);
}

function pictureOf(page: Page, card: string): Locator {
  return page.locator(`[data-card="${card}"] [data-testid="a2a-peer-picture"]`);
}

/** The peer's name, the text inside the card header's name button. */
function nameOf(page: Page, card: string): Locator {
  return pictureOf(page, card).locator("xpath=following-sibling::*[1]");
}

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  if (found === null)
    throw new Error(`no layout box for ${locator.toString()}`);
  return found;
}

const MARKS: ReadonlyArray<{
  readonly card: string;
  readonly mark: string;
  readonly size: number;
}> = [
  { card: "received-bot", mark: '[data-testid^="bot-mascot-"]', size: 16 },
  { card: "sent-bot", mark: '[data-testid^="bot-mascot-"]', size: 16 },
  { card: "received-worker", mark: '[data-testid="worker-mark"]', size: 14 },
  { card: "sent-worker", mark: '[data-testid="worker-mark"]', size: 14 },
  { card: "sent-thread", mark: '[data-testid="thread-mark"]', size: 14 },
];

test.describe("a mark on an agent message card", () => {
  for (const { card, mark, size } of MARKS) {
    test(`${card}: is ${String(size)}px and centred on the name's line`, async ({
      page,
    }) => {
      await openFixture(page);

      const drawn = pictureOf(page, card).locator(mark);
      await expect(drawn).toHaveCount(1);
      const markBox = await box(drawn);
      const nameBox = await box(nameOf(page, card));

      expect(markBox.width).toBeCloseTo(size, 0);
      expect(markBox.height).toBeCloseTo(size, 0);
      const markCentre = markBox.y + markBox.height / 2;
      const nameCentre = nameBox.y + nameBox.height / 2;
      expect(Math.abs(markCentre - nameCentre)).toBeLessThanOrEqual(1);
    });
  }

  test("a long bot name truncates while its mascot keeps its width", async ({
    page,
  }) => {
    await openFixture(page);

    const mascot = pictureOf(page, "received-long-name").locator(
      '[data-testid^="bot-mascot-"]',
    );
    await expect(mascot).toHaveCount(1);
    const truncated = await nameOf(page, "received-long-name").evaluate(
      (name) => {
        const candidates = [name, ...name.querySelectorAll("*")];
        return candidates.some((el) => el.scrollWidth > el.clientWidth);
      },
    );
    expect(truncated).toBe(true);
    expect((await box(mascot)).width).toBeCloseTo(16, 0);
  });
});

import { expect, test } from "@playwright/test";
import { centreOf, fixture, wheelsDelivered } from "./support/fixtures";

/**
 * A question far taller than its collapsed height mounts above a reader who is
 * scrolling up. The list measures a row in the commit that mounts it, so a
 * question that collapsed only after that would first push the view down by
 * its full height. The rows below it are shorter than that (`short=1`), so the
 * push would end at the end of the chat and lose the reader's place.
 */

declare global {
  interface Window {
    __readingIndexes?: number[];
  }
}

const SCROLL = '[data-testid="chat-messages-scroll"]';
const TALL_INDEX = 30;

test("scrolling up past a very long question never throws the reader back down", async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 700 });
  await page.goto(
    `${fixture("chat-scroll-model")}?short=1&tallUserAt=${String(TALL_INDEX)}`,
  );
  const scroller = page.locator(SCROLL);
  await expect(
    scroller.locator('[data-message-id="message-47"]'),
  ).toBeVisible();

  await page.evaluate(() => {
    const indexes: number[] = [];
    window.__readingIndexes = indexes;
    const sample = (): void => {
      const id = window.__chatScrollProbe.readingRow()?.messageId;
      // No row at the view's top is the blank frame of a thrown reader.
      indexes.push(id ? Number(id.replace("message-", "")) : Infinity);
      requestAnimationFrame(sample);
    };
    sample();
  });

  const { x, y } = await centreOf(scroller);
  await page.mouse.move(x, y);
  // Bounded, as a reader thrown back every time never passes the question.
  for (let wheel = 0; wheel < 40; wheel += 1) {
    await wheelsDelivered(page, [{ deltaX: 0, deltaY: -240 }], 0);
    const index = await page.evaluate(() => window.__readingIndexes?.at(-1));
    if (index !== undefined && index < TALL_INDEX) break;
  }

  const indexes = await page.evaluate(() => window.__readingIndexes ?? []);
  expect(indexes.at(-1)).toBeLessThan(TALL_INDEX);
  const thrownBack = indexes.flatMap((index, sample) => {
    const before = indexes[sample - 1];
    return sample > 0 && index > before ? [`${before} -> ${index}`] : [];
  });
  expect(thrownBack).toEqual([]);
});

import { expect, test } from "@playwright/test";

import {
  openAtRest,
  pointAtTranscript,
  readingOrdinal,
  withTimeline,
} from "./support/chat-scroll-windowed-line";
import { nextFrames } from "./support/fixtures";

/**
 * A reader who wheels through many screens at once passes messages that are
 * not loaded and stand as placeholders. When the first of them load, the list
 * corrects its estimate of everything above and moves the view by tens of
 * thousands of pixels to keep the reader where they are, in the same step in
 * which the chat grows by that much. The move must arrive whole: cut short, it
 * leaves the reader a hundred turns away.
 */

/** Wheel steps from the followed end, `gap` frames apart. Each of these left
 *  the reader far away, though not in every run, before the move could count
 *  on the growth. */
const FAR_WHEELS = [
  {
    name: "two quick steps, then two longer ones",
    flicks: [
      { steps: [-1145, -1972], gap: 0 },
      { steps: [-3470, -2124], gap: 2 },
    ],
  },
  {
    name: "three steps, each longer",
    flicks: [{ steps: [-1096, -3143, -3483], gap: 3 }],
  },
  {
    name: "a step, then one more than twice as long",
    flicks: [{ steps: [-1307, -3467], gap: 1 }],
  },
];
/** No message of this chat is lower, with the space above it. */
const LOWEST_MESSAGE_PX = 45;
const SLACK_MESSAGES = 8;

for (const { name, flicks } of FAR_WHEELS) {
  test(`a far wheel ends no farther away than it went: ${name}`, async ({
    page,
  }) => {
    await openAtRest(page, "&shape=longTail");
    await pointAtTranscript(page);
    await withTimeline(page, async () => {
      for (const { steps, gap } of flicks) {
        const from = await readingOrdinal(page);
        for (const deltaY of steps) {
          await page.mouse.wheel(0, deltaY);
          // `nextFrames` waits for one frame even at 0.
          if (gap > 0) await nextFrames(page, gap);
        }
        await nextFrames(page, 45);
        const to = await readingOrdinal(page);
        if (from === null || to === null) {
          throw new Error(
            `no message at the top: ${String(from)}, ${String(to)}`,
          );
        }
        expect(to, "a wheel up reads farther up").toBeLessThan(from);
        const travel = Math.abs(steps.reduce((sum, step) => sum + step, 0));
        expect(
          Math.abs(to - from),
          `messages from ${String(from)} to ${String(to)} for ${String(travel)}px`,
        ).toBeLessThanOrEqual(travel / LOWEST_MESSAGE_PX + SLACK_MESSAGES);
      }
    });
  });
}

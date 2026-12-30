import { expect, test } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __fillCommits: number;
  }
}

// One tall row raises the list's estimate enough that each short row seems
// to fill the view on its own. Measuring them one commit at a time trips
// React's depth limit before the 84 rows on screen can be drawn.
const MOVES = [
  { move: "below", first: 200, last: 283 },
  { move: "above", first: 117, last: 200 },
  { move: "far-below", first: 316, last: 399 },
  { move: "far-above", first: 100, last: 183 },
  { move: "jump", first: 16, last: 99 },
] as const;

type Move = (typeof MOVES)[number]["move"];

function scroll(tall: Element, move: Move): void {
  const list = tall.closest<HTMLElement>('[data-testid="list"]');
  if (!list) throw new Error("Missing list");
  const view = list.getBoundingClientRect();
  const row = tall.getBoundingClientRect();
  window.__fillCommits = 0;
  switch (move) {
    case "below":
      list.scrollTop += row.bottom - view.top - 5;
      break;
    case "above":
      list.scrollTop += row.top - view.bottom + 5;
      break;
    case "far-below":
      list.scrollTop += 151_500;
      break;
    case "far-above":
      list.scrollTop -= 1_200;
      break;
    case "jump":
      list.scrollTop = 302_000;
      break;
  }
}

// Probe the painted list more often than once per short row. A blank
// stretch between the two ends must not count as a full screen.
function screenRows(): (string | undefined)[] {
  const list = document.querySelector('[data-testid="list"]');
  if (!list) return [];
  const { left, width, top, bottom } = list.getBoundingClientRect();
  const keys: (string | undefined)[] = [];
  for (let y = top + 2; y < bottom; y += 6) {
    const hit = document.elementFromPoint(left + width / 2, y);
    const key = hit?.closest<HTMLElement>("[data-row-key]")?.dataset.rowKey;
    if (!keys.length || key !== keys.at(-1)) keys.push(key);
  }
  return keys;
}

test.describe("LegendList fills a long viewport without a redraw chain", () => {
  for (const { move, first, last } of MOVES) {
    test(move, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });

      await page.setViewportSize({ width: 1000, height: 1100 });
      const jump = move === "jump";
      await page.goto(
        fixture("legend-list-long-fill") + (jump ? "?tall=0" : ""),
      );
      const tall = page.locator(`[data-row-key="message-${jump ? 0 : 200}"]`);
      await expect(tall).toBeInViewport();
      await nextFrames(page, 2);
      await tall.evaluate(scroll, move);

      const expected = Array.from(
        { length: last - first + 1 },
        (_, i) => `message-${first + i}`,
      );
      await expect
        .poll(async () => {
          const rows = await page.evaluate(screenRows);
          return errors.length > 0 || rows.length === expected.length;
        })
        .toBe(true);
      await nextFrames(page, 2);
      expect(errors).toEqual([]);
      expect(await page.evaluate(screenRows)).toEqual(expected);
      const commits = await page.evaluate(() => window.__fillCommits);
      expect(commits).toBeGreaterThan(0);
      expect(commits).toBeLessThan(40);
    });
  }
});

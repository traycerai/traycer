import { expect, test } from "@playwright/test";

import { nextFrames } from "./support/fixtures.ts";

test("a page that stops drawing fails with the frame it owes", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("about:blank");
  await page.evaluate(() => {
    const draw = window.requestAnimationFrame.bind(window);
    let left = 2;
    window.requestAnimationFrame = (callback) => {
      if (left === 0) {
        document.title = "stopped";
        return 0;
      }
      left -= 1;
      return draw(callback);
    };
  });
  const waited = nextFrames(page, 4).then(
    () => "drawn",
    (error: unknown) => String(error),
  );
  await expect(page).toHaveTitle("stopped");
  await page.clock.fastForward(30_000);
  expect(await waited).toContain("no animation frame 3 of 4 in 30000ms");
});

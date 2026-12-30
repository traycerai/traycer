import { expect, test } from "@playwright/test";

import { nextFrames } from "./support/fixtures.ts";

test("a page that stops drawing fails once it has owed one frame for 30 seconds", async ({
  page,
}) => {
  await page.clock.install();
  await page.goto("about:blank");
  // The page draws when told to, and its title counts the frames asked for.
  await page.evaluate(() => {
    let asked = 0;
    window.requestAnimationFrame = (callback) => {
      asked += 1;
      document.title = String(asked);
      document.addEventListener(
        "draw",
        () => {
          callback(0);
        },
        { once: true },
      );
      return asked;
    };
  });
  let outcome = "waiting";
  const wait = nextFrames(page, 2).then(
    () => {
      outcome = "drawn";
    },
    (error: unknown) => {
      outcome = String(error);
    },
  );

  await expect(page).toHaveTitle("1");
  await page.clock.fastForward(20_000);
  await page.evaluate(() => document.dispatchEvent(new Event("draw")));
  await expect(page).toHaveTitle("2");
  await page.clock.fastForward(20_000);
  await page.evaluate(() => undefined);
  expect(outcome).toBe("waiting");

  await page.clock.fastForward(10_000);
  await wait;
  expect(outcome).toContain("no animation frame 2 of 2 in 30000ms");
});

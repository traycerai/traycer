import { expect, test } from "@playwright/test";

import { fixture } from "./support/fixtures.ts";

test("a second navigation reuses the bundled scripts and styles without revalidation", async ({
  page,
}) => {
  test.skip(
    process.env.BROWSER_TESTS_BUNDLE === undefined,
    "preview server only",
  );
  const url = fixture("global-css-rules");
  await page.goto(url);
  await page.goto(url);

  const assets = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .filter(
        (entry): entry is PerformanceResourceTiming =>
          entry instanceof PerformanceResourceTiming &&
          new URL(entry.name).pathname.startsWith("/assets/"),
      )
      .map(({ name, transferSize }) => ({ name, transferSize })),
  );
  expect(assets.length).toBeGreaterThan(0);
  expect(assets.filter((asset) => asset.transferSize > 0)).toEqual([]);
});

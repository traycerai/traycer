import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures";

test("two Detailed readers keep their own screens and load both gaps during a rebuild", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => {
    if (
      m.type() === "error" &&
      /maximum update depth|error #185/i.test(m.text())
    )
      errors.push(m.text());
  });
  await page.setViewportSize({ width: 1440, height: 760 });
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?held=1&history=new&resetRows=900&detailed&twoViews",
  );
  await page.waitForFunction(() => "__resetTile" in window);
  await page.evaluate(() => window.__resetTile.start());
  const lists = page.getByTestId("chat-messages-scroll");
  const readers = [100, 300].map((anchor, index) => ({
    list: lists.nth(index),
    anchor: lists.nth(index).locator(`[data-row-key="row-${anchor}"]`),
    added: lists.nth(index).locator(`[data-row-key="added-${anchor}"]`),
  }));
  for (const reader of readers) {
    await expect(reader.list).toHaveAttribute(
      "data-scroll-mode",
      "free-scrolling",
    );
    await expect(reader.anchor).toBeInViewport();
  }
  expect(
    await page.evaluate(() =>
      window.__resetTile
        .state()
        .log.filter((event) => event.startsWith("attach")),
    ),
  ).toEqual(["attach false"]);
  await page.evaluate(() => window.__resetTile.insertAfterReaders());
  await expect
    .poll(async () => {
      const { pages } = await page.evaluate(() => window.__resetTile.state());
      return (
        errors.length > 0 ||
        [101, 302].every((row) =>
          pages.some(([from, to]) => from <= row && row <= to),
        )
      );
    })
    .toBe(true);
  expect(errors).toEqual([]);
  const { pages } = await page.evaluate(() => window.__resetTile.state());
  expect(pages.filter(([from, to]) => from <= 200 && to >= 200)).toEqual([]);
  for (const reader of readers) {
    await expect(reader.anchor).toBeInViewport();
    await expect(reader.added).not.toBeInViewport();
  }
  await page.evaluate(() => window.__resetTile.finish("burst"));
  for (const reader of readers) await expect(reader.added).toBeInViewport();
  expect(errors).toEqual([]);
});

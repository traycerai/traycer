import { expect, test, type Locator } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";

test.use({ viewport: { width: 1440, height: 960 } });

async function position(scroll: Locator) {
  return scroll.evaluate((node) => {
    const top = node.getBoundingClientRect().top;
    const reading = Array.from(node.querySelectorAll("[data-row-key]")).find(
      (row) => {
        const box = row.getBoundingClientRect();
        return box.top <= top && box.bottom > top;
      },
    );
    return {
      width: node.clientWidth,
      gap: Math.abs(node.scrollHeight - node.clientHeight - node.scrollTop),
      top: node.scrollTop,
      mode: node.dataset.scrollMode,
      row: reading?.getAttribute("data-row-key"),
    };
  });
}

for (const size of [
  { width: 600, height: 800 },
  { width: 480, height: 800 },
  { width: 390, height: 844 },
]) {
  for (const place of ["end", "middle"]) {
    test(`narrowing a task to ${String(size.width)}px keeps a reader at the ${place} of the chat`, async ({
      page,
    }) => {
      // The shell resizes the tile after the responsive header changes height.
      await page.goto(
        `${fixture("courier-old-chat-eye")}?shell&history=new&long=1`,
      );
      const scroll = page.getByTestId("chat-messages-scroll");
      await expect(scroll.locator("[data-row-key]").first()).toBeAttached();
      await expect
        .poll(async () => {
          const view = await position(scroll);
          return (
            view.mode === "following-end" && view.top > 300 && view.gap <= 1
          );
        })
        .toBe(true);

      if (place === "middle") {
        await scroll.hover();
        await page.mouse.wheel(0, -212);
        await expect(scroll).toHaveAttribute(
          "data-scroll-mode",
          "free-scrolling",
        );
        await expect
          .poll(async () => (await position(scroll)).gap)
          .toBeGreaterThan(150);
      }
      const before = await position(scroll);
      await page.setViewportSize(size);
      await expect
        .poll(async () => (await position(scroll)).width)
        .toBeLessThanOrEqual(size.width);
      await nextFrames(page, 3);
      if (place === "end") {
        await expect
          .poll(async () => (await position(scroll)).gap)
          .toBeLessThanOrEqual(1);
        await expect(scroll).toHaveAttribute(
          "data-scroll-mode",
          "following-end",
        );
      } else {
        expect(before.row).toBeTruthy();
        await expect
          .poll(async () => (await position(scroll)).row)
          .toBe(before.row);
        await expect(scroll).toHaveAttribute(
          "data-scroll-mode",
          "free-scrolling",
        );
      }
    });
  }
}

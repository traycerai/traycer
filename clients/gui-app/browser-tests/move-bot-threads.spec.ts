import { test, expect } from "@playwright/test";
import { boxOf, fixture, settledLayer } from "./support/fixtures";

test.use({ deviceScaleFactor: 2, colorScheme: "light" });
for (const width of [1280, 390]) {
  test(
    "chooses threads by keyboard without horizontal scrolling at " + width,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
      await page.goto(fixture("move-dialog") + "?threads");
      const dialog = await settledLayer(
        page,
        page.getByRole("dialog", { name: "Move bot" }),
      );
      const initial = await boxOf(dialog);
      const expectSameFrame = async () => {
        expect(await boxOf(page.getByRole("dialog"))).toEqual(initial);
      };
      const rem = await page.evaluate(() =>
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
      );
      expect(initial.width).toBe(width === 390 ? width : 42 * rem);
      expect(initial.height).toBe(
        width === 390 ? page.viewportSize()?.height : 44 * rem,
      );
      const first = dialog.getByRole("checkbox", { name: "Release checklist" });
      await expect(first).not.toBeChecked({ timeout: 2000 });
      if (width === 1280) {
        const computers = await dialog
          .locator("label")
          .getByText(/^(MacBook Pro|Office Linux|Another Mac)$/)
          .all();
        expect(computers).toHaveLength(5);
        const boxes = await Promise.all(computers.map(boxOf));
        expect(new Set(boxes.map((b) => Math.round(b.x))).size).toBe(1);
      }
      await expect(dialog.getByText("Working", { exact: true })).toHaveCount(1);
      await expect(dialog.getByText("Idle", { exact: true })).toHaveCount(3);
      await page.screenshot({ path: testInfo.outputPath("choose.png") });
      await first.focus();
      await page.keyboard.press("Space");
      await page.keyboard.press("Tab");
      await page.keyboard.press("Space");
      await expect(
        dialog.getByRole("button", { name: "Move bot and 2 threads" }),
      ).toBeEnabled();
      await expect(
        dialog.getByRole("button", { name: "Move bot and 2 threads" }),
      ).toBeInViewport();
      await dialog
        .getByRole("button", { name: "Change" })
        .last()
        .scrollIntoViewIfNeeded();
      await expectSameFrame();
      await page.screenshot({ path: testInfo.outputPath("selected.png") });
      await dialog.getByRole("button", { name: /archived/ }).press("Enter");
      await expect(dialog.getByRole("checkbox")).toHaveCount(44);
      await dialog.getByRole("checkbox").last().focus();
      expect(
        await dialog.evaluate((d) => d.scrollWidth - d.clientWidth),
      ).toBeLessThanOrEqual(1);
      await dialog.getByRole("button", { name: /archived/ }).press("Enter");
      await dialog
        .getByRole("button", { name: "Move bot and 2 threads" })
        .press("Enter");
      await settledLayer(page, page.getByText("Moving", { exact: true }));
      await expect(
        page.getByRole("dialog", { name: "Moving to Office Linux" }),
      ).toBeVisible();
      await expect(page.getByText("1 of 3 chats moved.")).toBeVisible();
      await expectSameFrame();
      await page.screenshot({ path: testInfo.outputPath("moving.png") });
      for (const [event, picture] of [
        ["move-lost", "uncertain.png"],
        ["move-finished", "partial.png"],
        ["move-complete", "complete.png"],
      ]) {
        await page.evaluate(
          (name) => window.dispatchEvent(new Event(name)),
          event,
        );
        const complete = event === "move-complete";
        const result = await settledLayer(
          page,
          page.getByRole("dialog", {
            name: complete ? "Moved 3 of 3 chats" : "Moved 1 of 3 chats",
          }),
        );
        await expect(
          result.getByRole("heading", { name: "Moved", exact: true }),
        ).toBeVisible();
        await expect(
          result.getByRole("heading", { name: "Not moved" }),
        ).toHaveCount(complete ? 0 : 1);
        await expect(
          result.getByRole("heading", { name: "Couldn’t be confirmed" }),
        ).toHaveCount(event === "move-lost" ? 1 : 0);
        await expectSameFrame();
        await page.screenshot({
          path: testInfo.outputPath(picture),
        });
        if (complete) break;
        await result.getByRole("button", { name: "Try again" }).press("Enter");
        await expect(first).toBeChecked();
        await expect(
          dialog.getByRole("checkbox", { name: "Build notes" }),
        ).toBeChecked();
        await dialog
          .getByRole("button", { name: "Move bot and 2 threads" })
          .press("Enter");
        await expect(page.getByText("Moving", { exact: true })).toBeVisible();
      }
    },
  );
}

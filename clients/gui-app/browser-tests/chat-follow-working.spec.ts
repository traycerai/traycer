import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";
import { installFrameReader } from "./support/painted-frames";

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 960 },
]) {
  for (const last of ["outside event", "ordinary reply"]) {
    test(`Working returns below the same ${last} at ${viewport.width}px without a jump`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const outside = last === "outside event";
      await page.goto(
        fixture("courier-old-chat-eye") +
          "?shell&history=new&long=1" +
          (outside ? "&outside" : ""),
      );
      const scroll = page.getByTestId("chat-messages-scroll");
      const message = outside
        ? scroll
            .locator('[data-row-key="incoming"]')
            .or(scroll.getByTestId("outside-fold"))
        : scroll.getByText("Checked step 8:");
      await expect(message).toBeVisible();
      await installFrameReader(page);
      await page.evaluate(() => window.__eyeProbe?.setWorking("first"));
      await expect(
        page.getByRole("button", { name: "Stop", exact: true }),
      ).toBeVisible();
      await nextFrames(page, 10);
      const { frames, moves } = await message.evaluate(async (row) => {
        const probe = window.__eyeProbe;
        const content = row.closest(".legend-list-content-container");
        const list = row.closest('[data-testid="chat-messages-scroll"]');
        if (!probe || !content || !list)
          throw new Error("Expected an open chat");
        // A later correction can hide a second inset before the frame paints.
        // Check the list's writes as well as the last layout in each frame.
        const start = list.scrollTop;
        const moves: number[] = [];
        const record = () => {
          moves.push(list.scrollTop - start);
        };
        list.addEventListener("legend-list-scroller-moved", record);
        const frames: { inset: number; top: number }[] = [];
        const stop = window.__inEveryFrame((frame) => {
          frames[frame - 1] = {
            inset: content.lastElementChild?.clientHeight ?? 0,
            top: row.getBoundingClientRect().top,
          };
        });
        const next = () =>
          new Promise<number>((resolve) => requestAnimationFrame(resolve));
        await next();
        await next();
        probe.setWorking(null);
        await next();
        probe.setWorking("second");
        for (let i = 0; i < 5; i++) await next();
        stop();
        list.removeEventListener("legend-list-scroller-moved", record);
        return { frames, moves };
      });
      expect(Math.max(...moves)).toBe(0);
      const insets = frames.map((frame) => frame.inset);
      expect(insets[0] - Math.min(...insets)).toBe(26);
      expect(insets.at(-1)).toBe(insets[0]);
      // The message moves only by the space taken by Working.
      const positions = frames.map(({ top, inset }) => top + inset);
      expect(
        Math.max(...positions) - Math.min(...positions),
      ).toBeLessThanOrEqual(1);
    });
  }
}

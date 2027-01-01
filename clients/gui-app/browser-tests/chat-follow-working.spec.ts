import { expect, test } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures";
import {
  boxOf,
  capsuleOf,
  expectActionsShown,
  groupOf,
} from "./support/courier-bubble-line";
import { installFrameReader } from "./support/painted-frames";

for (const viewport of [
  { width: 390, height: 844 },
  { width: 1440, height: 960 },
]) {
  const cases = ["outside event", "ordinary reply"];
  if (viewport.width === 1440) cases.push("reply with buttons below");
  for (const last of cases) {
    test(`Working returns below the same ${last} at ${viewport.width}px without a jump`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      const outside = last === "outside event";
      const below = last === "reply with buttons below";
      await page.goto(
        fixture("courier-old-chat-eye") +
          "?shell&history=new&long=1" +
          (outside ? "&outside" : "") +
          (below ? "&messageButtons=below" : ""),
      );
      const scroll = page.getByTestId("chat-messages-scroll");
      const message = outside
        ? scroll.getByTestId("outside-fold")
        : scroll.getByText("Checked step 8:");
      await expect(message).toBeVisible();
      await nextFrames(page, 10);
      const before = await boxOf(message);
      await installFrameReader(page);
      await page.evaluate(() => window.__eyeProbe?.setWorking("first"));
      await expect(
        page.getByRole("button", { name: "Stop", exact: true }),
      ).toBeVisible();
      await nextFrames(page, 10);
      if (below) {
        const group = groupOf(page, "Checked step 8:");
        const actions = capsuleOf(group);
        await message.hover();
        await expectActionsShown(actions);
        const buttons = await boxOf(actions);
        const status = await boxOf(page.getByTestId("courier-working-status"));
        expect(buttons.bottom).toBeGreaterThan(before.bottom);
        expect(buttons.bottom).toBeLessThan(status.top);
        const composer = await boxOf(page.locator("[data-composer-shell]"));
        expect(
          Math.abs(composer.top - buttons.bottom - 34),
        ).toBeLessThanOrEqual(1);
      }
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
        const frames: { inset: number; top: number; ticks: number[] }[] = [];
        const stop = window.__inEveryFrame((frame) => {
          frames[frame - 1] = {
            inset: content.lastElementChild?.clientHeight ?? 0,
            top: row.getBoundingClientRect().top,
            ticks: Array.from(
              document.querySelectorAll(
                '[data-testid="chat-turn-minimap-tick"]',
              ),
              (tick) => tick.getBoundingClientRect().top,
            ),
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
      expect(moves.filter((move) => move !== 0)).toEqual([]);
      const insets = frames.map((frame) => frame.inset);
      expect(Math.max(...insets) - Math.min(...insets)).toBe(0);
      expect(insets.at(-1)).toBe(insets[0]);
      const positions = [before.top, ...frames.map(({ top }) => top)];
      expect(
        Math.max(...positions) - Math.min(...positions),
      ).toBeLessThanOrEqual(1);
      if (viewport.width === 1440) {
        const ticks = frames[0].ticks;
        expect(ticks.length).toBeGreaterThan(0);
        for (const frame of frames) {
          expect(frame.ticks).toHaveLength(ticks.length);
          for (const [i, top] of frame.ticks.entries()) {
            expect(Math.abs(top - ticks[i])).toBeLessThanOrEqual(1);
          }
        }
      }
    });
  }
}

test("a Detailed thread leaves the same space above its box while idle and working", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.goto(
    fixture("courier-old-chat-eye") +
      "?shell&history=new&long=1&detailed&thread=1",
  );
  const scroll = page.getByTestId("chat-messages-scroll");
  await expect(scroll.getByText("Checked step 8:")).toBeVisible();
  const composer = page.locator("[data-composer-shell]");
  const status = page.getByTestId("courier-working-status");
  for (const turn of [null, "running", null]) {
    await page.evaluate((id) => window.__eyeProbe?.setWorking(id), turn);
    if (turn === null) await expect(status).toHaveCount(0);
    else await expect(status).toBeVisible();
    // Detailed adds its own assistant row while the turn runs.
    await nextFrames(page, 10);
    const end = await scroll
      .locator("[data-row-key]")
      .evaluateAll((rows) =>
        Math.max(
          ...rows.map(
            (row) =>
              row.getBoundingClientRect().bottom -
              parseFloat(getComputedStyle(row).paddingBottom),
          ),
        ),
      );
    const box = await boxOf(composer);
    expect(Math.abs(box.top - end - 34)).toBeLessThanOrEqual(1);
  }
});

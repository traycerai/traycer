import { expect, test } from "@playwright/test";
import { z } from "zod";
import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __panelScrollProbe?: {
      reset: () => void;
      dump: () => string;
      startFrames: () => void;
      stopFrames: () => void;
    };
    __showArchivedForProfile?: () => void;
  }
}

test("scroll probe captures a virtualized archived-row update", async ({
  page,
}) => {
  await page.goto(fixture("task-panel-bots-resize"));
  const port = page.getByTestId("task-panel-bots-scrollport");
  await expect(
    page.getByTestId("task-panel-archived-bot-row").first(),
  ).toBeVisible();
  await nextFrames(page, 2);
  await page.evaluate(() => {
    const probe = window.__panelScrollProbe;
    if (probe === undefined) throw new Error("scroll probe missing");
    probe.reset();
    probe.startFrames();
  });
  const box = await port.boundingBox();
  if (box === null) throw new Error("scrollport missing");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 950);
  await expect
    .poll(() => port.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await nextFrames(page, 2);
  await expect
    .poll(() => page.evaluate(() => window.__panelScrollProbe?.dump() ?? ""))
    .toMatch(/"rowResizeEntries":[1-9]/u);
  await nextFrames(page, 2);
  await page.evaluate(() => window.__panelScrollProbe?.stopFrames());
  const dump = await page.evaluate(
    () => window.__panelScrollProbe?.dump() ?? "",
  );
  const result = z
    .object({
      capacity: z.number(),
      entries: z.array(z.record(z.string(), z.number())),
      frameGaps: z.array(z.object({ at: z.number(), gap: z.number() })),
    })
    .parse(JSON.parse(dump));
  expect(result.capacity).toBe(2048);
  expect(result.entries.length).toBeGreaterThan(0);
  expect(result.frameGaps.some((frame) => frame.gap > 0)).toBe(true);
  expect(
    result.entries.some(
      (entry) =>
        entry.kind === 0 &&
        entry.scrollTop > 0 &&
        entry.syncMs > 0 &&
        entry.nextFrameMs > 0,
    ),
  ).toBe(true);
  expect(
    result.entries.some(
      (entry) => entry.kind === 1 && entry.virtualizerChanges > 0,
    ),
  ).toBe(true);
  expect(
    result.entries.reduce((total, entry) => total + entry.archivedMounts, 0),
  ).toBeGreaterThan(0);
  expect(
    result.entries.reduce((total, entry) => total + entry.archivedUnmounts, 0),
  ).toBeGreaterThan(0);
});

test("phone drawer captures frame gaps while archived bots scroll", async ({
  page,
}) => {
  await page.goto(`${fixture("task-panel-bots-resize")}?profile=1&phone=1`);
  await expect(page.getByTestId("mobile-task-panel-drawer")).toBeVisible();
  await page.evaluate(() => {
    if (window.__showArchivedForProfile === undefined)
      throw new Error("archive fixture missing");
    window.__showArchivedForProfile();
  });
  await expect(
    page.getByTestId("task-panel-archived-bot-row").first(),
  ).toBeVisible();
  const port = page.getByTestId("task-panel-bots").locator("..");
  const box = await port.boundingBox();
  if (box === null) throw new Error("phone scrollport missing");
  await page.evaluate(() => {
    if (window.__panelScrollProbe === undefined)
      throw new Error("scroll probe missing");
    window.__panelScrollProbe.reset();
    window.__panelScrollProbe.startFrames();
  });
  await nextFrames(page, 2);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height * 0.7);
  await page.mouse.wheel(0, 400);
  await expect
    .poll(() => port.evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  await expect
    .poll(() => page.evaluate(() => window.__panelScrollProbe?.dump() ?? ""))
    .toMatch(/"rowResizeEntries":[1-9]/u);
  await nextFrames(page, 2);
  await page.evaluate(() => window.__panelScrollProbe?.stopFrames());
  const dump = await page.evaluate(
    () => window.__panelScrollProbe?.dump() ?? "",
  );
  const result = z
    .object({
      frameGaps: z.array(z.object({ at: z.number(), gap: z.number() })),
      entries: z.array(z.record(z.string(), z.number())),
    })
    .parse(JSON.parse(dump));
  expect(result.frameGaps.some((frame) => frame.gap > 0)).toBe(true);
  expect(
    result.entries.some(
      (entry) => entry.listRenders > 0 && entry.shellRenders > 0,
    ),
  ).toBe(true);
});

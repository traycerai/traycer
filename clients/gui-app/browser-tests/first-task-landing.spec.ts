import { expect, test, type Page } from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";
import { installFrameReader } from "./support/painted-frames.ts";

declare global {
  interface Window {
    __answerRecords?: (empty: boolean) => void;
    __activateHistoryTask?: (active: boolean) => void;
  }
}

async function watch(page: Page) {
  await installFrameReader(page);
  return page.evaluateHandle(() => {
    const frames: string[] = [];
    const shown = (el: Element) =>
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const visible = (selector: string) =>
      Array.from(document.querySelectorAll(selector)).some(shown);
    const stop = window.__inEveryFrame((frame) => {
      if (!document.querySelector("[data-testid=epic-shell]")) return;
      const lines = Array.from(document.querySelectorAll("[role=status]"))
        .filter((el) => shown(el) && el.textContent.includes("Loading"))
        .map((el) => {
          const range = document.createRange();
          const label = el.querySelector("p") ?? el;
          range.selectNodeContents(label);
          const rect = range.getBoundingClientRect();
          return label.textContent + " " + [rect.x, rect.y].join();
        });
      if (visible("[data-testid=canvas-skeleton]")) lines.push("skeleton");
      if (
        visible(
          "[data-testid=pane-opener],[data-testid=mobile-epic-empty-pane]",
        )
      )
        lines.push("choices");
      if (
        visible(
          "[data-testid=tab-strip],[data-testid=mobile-current-tile-title]",
        )
      )
        lines.push("header");
      if (visible("[data-message-id]")) lines.push("messages");
      if (visible("[data-chat-composer] [contenteditable=true]"))
        lines.push("editor");
      frames[frame - 1] = lines.join("|");
    });
    return () => {
      stop();
      return frames.filter((state, i) => state !== frames[i - 1]);
    };
  });
}

for (const width of [960, 390])
  for (const answer of [
    "slow",
    "history",
    "fast",
    "empty",
    "failed",
    "seed",
    "reload",
    "projected",
  ]) {
    test(
      "first task without a layout " + width + " " + answer,
      async ({ page }, info) => {
        await page.setViewportSize({ width, height: 740 });
        const empty =
          answer === "empty" || answer === "failed" || answer === "reload";
        await page.goto(
          fixture("chat-unlabelled-closed") +
            "?restore&holdReads&shell&arm&firstOpen&landing&" +
            answer,
        );
        await page.waitForFunction(() => window.__mountTask !== undefined);
        const film = await watch(page);
        const shot = async (name: string) =>
          page.screenshot({ path: info.outputPath(name + ".png") });
        await page.getByText("Open task", { exact: true }).click();
        // History creates the task surface before its address is active.
        if (answer === "history") {
          await page.getByTestId("epic-shell").waitFor();
          await nextFrames(page, 2);
          await page.evaluate(() => window.__activateHistoryTask?.(true));
        }
        if (answer === "fast") {
          await page.evaluate(() => {
            window.__giveHandle?.();
            window.__taskReady?.();
            window.__answerRecords?.(false);
          });
        } else {
          await nextFrames(page, 3);
          await shot("connecting");
          await page.evaluate(() => window.__giveHandle?.());
          await nextFrames(page, 3);
          await shot("snapshot");
          await page.evaluate(() => window.__taskReady?.());
          await nextFrames(page, 8);
          await shot("list");
          await expect(
            page.getByText("Loading conversation…", { exact: true }),
          ).toBeVisible();
          await page.evaluate(
            (noChat) => window.__answerRecords?.(noChat),
            empty,
          );
        }
        if (empty) {
          await expect(
            page
              .locator(
                "[data-testid=pane-opener],[data-testid=mobile-epic-empty-pane]",
              )
              .first(),
          ).toBeVisible({ timeout: 3000 });
        } else {
          await page.waitForFunction(
            () => window.__restoreChat !== undefined,
            undefined,
            { timeout: 3500 },
          );
          if (answer === "slow") await shot("conversation");
          await page.evaluate(() => window.__restoreChat?.arrive());
          await expect(page.locator("[data-message-id]").first()).toBeVisible({
            timeout: 3500,
          });
        }
        await nextFrames(page, 5);
        await shot("answer");
        expect(await film.evaluate((finish) => finish())).toEqual([
          expect.stringMatching(/^Loading conversation… [\d.]+,[\d.]+$/),
          empty ? "choices" : "header|messages|editor",
        ]);
      },
    );
  }

test("a pane the person left empty does not wait on the list", async ({
  page,
}) => {
  await page.goto(
    fixture("chat-unlabelled-closed") +
      "?restore&shell&arm&firstOpen&landing&closed",
  );
  await page.getByText("Open task", { exact: true }).click();
  await page.evaluate(() => {
    window.__giveHandle?.();
    window.__taskReady?.();
  });
  await expect(page.getByTestId("pane-opener")).toBeVisible();
  await page.evaluate(() => window.__answerRecords?.(false));
  await nextFrames(page, 6);
  await expect(page.getByTestId("pane-opener")).toBeVisible();
  await expect(page.getByTestId("first-chat-cover")).toHaveCount(0);
});

for (const width of [960, 390]) {
  test(
    "first chat reveals the controls with its notice " + width,
    async ({ page }, info) => {
      await page.setViewportSize({ width, height: 740 });
      await page.goto(
        fixture("chat-unlabelled-closed") +
          "?restore&shell&arm&firstOpen&landing&holdReads&rail",
      );
      await page.getByText("Open task", { exact: true }).click();
      await page.evaluate(() => {
        window.__giveHandle?.();
        window.__taskReady?.();
        window.__answerRecords?.(false);
      });
      await page.waitForFunction(() => window.__restoreChat !== undefined);
      const header = page
        .getByTestId(width === 960 ? "tab-strip" : "mobile-current-tile-title")
        .first();
      await expect(page.getByTestId("first-chat-cover")).toBeVisible();
      await expect(header).toBeHidden();
      await expect(page.getByTestId("mobile-tile-switch-button")).toHaveCount(
        0,
      );
      await page.evaluate(() => window.__restoreChat?.fatal());
      await expect(
        page.getByText(/couldn't be updated to the new version/).first(),
      ).toBeVisible();
      await expect(header).toBeVisible();
      await expect(page.getByTestId("first-chat-cover")).toHaveCount(0);
      await page.screenshot({ path: info.outputPath("notice.png") });
    },
  );
}

for (const width of [960, 390]) {
  test(
    "visible inactive task opens its own empty pane " + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 740 });
      await page.goto(
        fixture("chat-unlabelled-closed") +
          "?restore&shell&arm&firstOpen&landing&history",
      );
      await page.getByText("Open task", { exact: true }).click();
      await page.getByTestId("epic-shell").waitFor();
      await page.evaluate(() => window.__giveHandle?.());
      await nextFrames(page, 2);
      await page.evaluate(() => window.__taskReady?.());
      await page.evaluate(() => window.__answerRecords?.(true));
      await expect(
        page
          .locator(
            "[data-testid=pane-opener],[data-testid=mobile-epic-empty-pane]",
          )
          .first(),
      ).toBeVisible({ timeout: 2500 });
      await expect(
        page.getByText("Loading conversation…", { exact: true }),
      ).toHaveCount(0);
    },
  );
}

async function openWarmTask(page: Page, width: number) {
  await page.setViewportSize({ width, height: 740 });
  await page.goto(
    fixture("chat-unlabelled-closed") +
      "?restore&holdReads&shell&arm&firstOpen&landing&warm",
  );
  await page.waitForFunction(() => window.__giveHandle !== undefined);
  await page.evaluate(() => {
    window.__giveHandle?.();
    window.__taskReady?.();
    window.__answerRecords?.(false);
  });
  const film = await watch(page);
  await page.getByText("Open task", { exact: true }).click();
  await page.getByTestId("epic-shell").waitFor();
  await nextFrames(page, 4);
  return film;
}

test("leaving a pending warm task route releases the visible inactive pane", async ({
  page,
}) => {
  const film = await openWarmTask(page, 960);
  await page.evaluate(() => window.__activateHistoryTask?.(false));
  await expect(page.getByTestId("pane-opener")).toBeVisible();
  await nextFrames(page, 3);
  expect(await film.evaluate((finish) => finish())).toEqual([
    expect.stringMatching(/^Loading conversation… [\d.]+,[\d.]+$/),
    "choices",
  ]);
});

for (const width of [960, 390]) {
  test(
    "warm task while History navigation is pending " + width,
    async ({ page }) => {
      const film = await openWarmTask(page, width);
      await page.evaluate(() => window.__activateHistoryTask?.(true));
      await page.waitForFunction(
        () => window.__restoreChat !== undefined,
        undefined,
        { timeout: 3000 },
      );
      await nextFrames(page, 3);
      await page.evaluate(() => window.__restoreChat?.arrive());
      await expect(page.locator("[data-message-id]").first()).toBeVisible();
      await nextFrames(page, 3);
      expect(await film.evaluate((finish) => finish())).toEqual([
        expect.stringMatching(/^Loading conversation… [\d.]+,[\d.]+$/),
        "header|messages|editor",
      ]);
    },
  );
}

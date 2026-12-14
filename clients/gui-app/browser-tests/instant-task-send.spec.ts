import { expect, test } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

declare global {
  interface Window {
    __instantTaskSend?: {
      readonly uploads: () => number;
      readonly released: () => boolean;
      readonly release: () => void;
    };
    __instantTaskTiming?: { started: number | null; ready: number | null };
  }
}

test("a sent task shows four pasted images and accepts a follow-up while upload is held", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("new-draft-shortcut")}?pending=1`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type("Please inspect these images");

  // Four distinct PNGs go through the composer's paste ingestion, not a seeded
  // editor document. Chrome still handles the Enter below as keyboard input.
  for (const index of [0, 1, 2, 3]) {
    await editor.evaluate(async (element, color) => {
      const canvas = document.createElement("canvas");
      canvas.width = 8;
      canvas.height = 8;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("canvas context unavailable");
      context.fillStyle = `rgb(${String(color * 50)}, 80, 160)`;
      context.fillRect(0, 0, 8, 8);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((value) => {
          if (value === null) reject(new Error("PNG encoding failed"));
          else resolve(value);
        }, "image/png");
      });
      const clipboard = new DataTransfer();
      clipboard.items.add(
        new File([blob], `image-${String(color)}.png`, { type: "image/png" }),
      );
      element.dispatchEvent(
        new ClipboardEvent("paste", {
          bubbles: true,
          cancelable: true,
          clipboardData: clipboard,
        }),
      );
    }, index);
  }
  await expect(
    page.locator('[data-visible="true"] button[aria-label^="Open "] img'),
  ).toHaveCount(4);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();

  await expect
    .poll(() => page.evaluate(() => window.__instantTaskSend?.uploads() ?? 0))
    .toBeGreaterThan(0);
  await page.evaluate(() => {
    window.__instantTaskTiming = { started: null, ready: null };
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter" || window.__instantTaskTiming === undefined)
          return;
        window.__instantTaskTiming.started = performance.now();
        const watch = (): void => {
          const task = document.querySelector(
            '[aria-label="Task conversation"]',
          );
          const images = task?.querySelectorAll<HTMLImageElement>(
            'button[aria-label^="Open "] img',
          );
          if (
            task instanceof HTMLElement &&
            task.getBoundingClientRect().height > 0 &&
            task.querySelector("textarea:focus") !== null &&
            images?.length === 4 &&
            Array.from(images).every(
              (image) => image.complete && image.naturalWidth > 0,
            )
          ) {
            if (window.__instantTaskTiming !== undefined)
              window.__instantTaskTiming.ready = performance.now();
          } else requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      },
      { once: true, capture: true },
    );
  });
  await editor.click();
  await page.keyboard.press("Enter");
  const task = page.getByRole("region", { name: "Task conversation" });
  await expect(task).toBeVisible();
  await expect(task.getByText("Please inspect these images")).toBeVisible();
  const previews = task.locator('button[aria-label^="Open "] img');
  await expect(previews).toHaveCount(4);
  for (let index = 0; index < 4; index += 1) {
    await expect(previews.nth(index)).toBeVisible();
    await expect
      .poll(() =>
        previews
          .nth(index)
          .evaluate(
            (image) =>
              image instanceof HTMLImageElement &&
              image.complete &&
              image.naturalWidth > 0,
          ),
      )
      .toBe(true);
  }
  expect(await page.evaluate(() => window.__instantTaskSend?.released())).toBe(
    false,
  );
  const followUp = task.getByRole("textbox", { name: "Write a follow-up" });
  await expect(followUp).toBeFocused();
  await page.keyboard.type("One more detail");
  await expect(followUp).toHaveValue("One more detail");
  await expect
    .poll(() => page.evaluate(() => window.__instantTaskTiming?.ready ?? null))
    .not.toBeNull();
  const timing = await page.evaluate(() => window.__instantTaskTiming);
  await testInfo.attach("enter-to-pending-frame.json", {
    body: JSON.stringify({
      milliseconds:
        timing?.started !== null &&
        timing?.started !== undefined &&
        timing.ready !== null
          ? timing.ready - timing.started
          : null,
    }),
    contentType: "application/json",
  });
  await testInfo.attach("pending-task.png", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  expect(
    await page.evaluate(() => window.__newDraftShortcut?.createRequests()),
  ).toBe(0);
  await page.evaluate(() => window.__instantTaskSend?.release());
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(1);
  expect(await page.evaluate(() => window.__instantTaskSend?.uploads())).toBe(
    4,
  );
  await expect(followUp).toHaveValue("One more detail");
});

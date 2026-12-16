import { expect, test, type Page } from "@playwright/test";
import { fixture } from "./support/fixtures.ts";

interface FrameReport {
  /** When Enter's keydown came. */
  started: number;
  /** Frames from the keydown to the first one showing the task surface. */
  shownAfterFrames: number | null;
  shownAt: number | null;
  tabId: string | null;
  draftTabName: string | null;
  draftSurfaceVisible: boolean | null;
  /** Frames after it that lacked the very node the first one showed. */
  framesWithoutSheet: number;
  stopped: boolean;
}

declare global {
  interface Window {
    __instantTaskSend?: {
      readonly uploads: () => number;
      readonly released: () => boolean;
      readonly release: () => void;
      readonly resolveCreate: () => void;
      readonly failCreate: () => void;
      readonly reservation: () => {
        readonly draftId: string;
        readonly epicId: string;
        readonly chatId: string;
        readonly tabId: string;
        readonly state: "reserved" | "adopted";
      } | null;
      readonly requestsFor: (method: string, epicId: string) => number;
      readonly methodsFor: (epicId: string) => readonly string[];
      readonly headerTabName: (ref: string) => string | null;
    };
    __instantTaskFrames?: FrameReport;
    __instantTaskSheet?: Element;
  }
}

async function openDraftWithText(page: Page, text: string) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${fixture("new-draft-shortcut")}?pending=1`);
  const editor = page.locator(
    '[data-visible="true"] [data-testid="composer-editor"]',
  );
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.type(text);
  await expect(page.getByRole("button", { name: "Send" })).toBeEnabled();
  return editor;
}

/** From the Enter's keydown, one record per frame of what the page shows. */
async function watchFramesFromEnter(page: Page): Promise<void> {
  await page.evaluate(() => {
    const report: FrameReport = {
      started: performance.now(),
      shownAfterFrames: null,
      shownAt: null,
      tabId: null,
      draftTabName: null,
      draftSurfaceVisible: null,
      framesWithoutSheet: 0,
      stopped: false,
    };
    window.__instantTaskFrames = report;
    document.addEventListener(
      "keydown",
      (event) => {
        if (event.key !== "Enter") return;
        report.started = performance.now();
        let frames = 0;
        const watch = (): void => {
          if (report.stopped) return;
          frames += 1;
          const reservation = window.__instantTaskSend?.reservation() ?? null;
          const sheet =
            reservation === null
              ? null
              : document.querySelector(
                  `[data-epic-surface="${reservation.tabId}"]`,
                );
          if (report.shownAfterFrames === null) {
            if (
              reservation !== null &&
              sheet !== null &&
              sheet.getBoundingClientRect().height > 0
            ) {
              report.shownAfterFrames = frames;
              report.shownAt = performance.now();
              report.tabId = reservation.tabId;
              report.draftTabName =
                window.__instantTaskSend?.headerTabName(
                  `draft:${reservation.draftId}`,
                ) ?? null;
              report.draftSurfaceVisible =
                document
                  .querySelector(
                    `[data-surface-ref="draft:${reservation.draftId}"]`,
                  )
                  ?.getAttribute("data-visible") === "true";
              window.__instantTaskSheet = sheet;
            }
          } else if (window.__instantTaskSheet !== undefined) {
            const live = document.querySelector(
              `[data-epic-surface="${report.tabId ?? ""}"]`,
            );
            if (live !== window.__instantTaskSheet)
              report.framesWithoutSheet += 1;
          }
          requestAnimationFrame(watch);
        };
        requestAnimationFrame(watch);
      },
      { once: true, capture: true },
    );
  });
}

test("Send shows the real task surface in the draft's slot from the frame after Enter and keeps it, node for node, through the create's answer", async ({
  page,
}, testInfo) => {
  const editor = await openDraftWithText(page, "Please inspect these images");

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

  await watchFramesFromEnter(page);
  await editor.click();
  await page.keyboard.press("Enter");

  // The frame after Enter: the reserved tab's own surface is in the draft's
  // slot, and the draft's tab already reads as the task.
  await expect
    .poll(() =>
      page.evaluate(() => window.__instantTaskFrames?.shownAfterFrames ?? null),
    )
    .not.toBeNull();
  const shown = await page.evaluate(() => window.__instantTaskFrames);
  expect(shown?.shownAfterFrames).toBeLessThanOrEqual(2);
  expect(shown?.draftTabName).toBe("Untitled task");
  expect(shown?.draftSurfaceVisible).toBe(false);
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  if (reservation === null || reservation === undefined)
    throw new Error("expected the Send's reservation");
  expect(reservation.state).toBe("reserved");
  expect(shown?.tabId).toBe(reservation.tabId);
  const sheet = page.locator(`[data-epic-surface="${reservation.tabId}"]`);
  await expect(sheet).toBeVisible();
  await testInfo.attach("enter-to-task-surface.json", {
    body: JSON.stringify({
      milliseconds:
        shown?.shownAt !== null && shown?.shownAt !== undefined
          ? shown.shownAt - shown.started
          : null,
    }),
    contentType: "application/json",
  });
  await testInfo.attach("pending-task.png", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  // Held uploads: the create has not gone out, and nothing is requested for
  // the task from the host.
  expect(await page.evaluate(() => window.__instantTaskSend?.released())).toBe(
    false,
  );
  expect(
    await page.evaluate(() => window.__newDraftShortcut?.createRequests()),
  ).toBe(0);
  expect(
    await page.evaluate(
      (epicId) => window.__instantTaskSend?.methodsFor(epicId),
      reservation.epicId,
    ),
  ).toEqual([]);

  // The uploads finish: the create goes out and is held; still no request for
  // the task but the create itself.
  await page.evaluate(() => window.__instantTaskSend?.release());
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(1);
  expect(await page.evaluate(() => window.__instantTaskSend?.uploads())).toBe(
    4,
  );
  expect(
    await page.evaluate(
      (epicId) => window.__instantTaskSend?.methodsFor(epicId),
      reservation.epicId,
    ),
  ).toEqual(["epic.create"]);

  // The create is answered: the same surface node stays, and the strip's tab
  // of the draft's slot is now the task's own.
  await page.evaluate(() => window.__instantTaskSend?.resolveCreate());
  await expect
    .poll(() =>
      page.evaluate(
        (tabId) => window.__instantTaskSend?.headerTabName(`epic:${tabId}`),
        reservation.tabId,
      ),
    )
    .not.toBeNull();
  await expect
    .poll(() =>
      page.evaluate(() => window.__instantTaskSend?.reservation() ?? null),
    )
    .toBeNull();
  expect(
    await page.evaluate(
      (tabId) =>
        document.querySelector(`[data-epic-surface="${tabId}"]`) ===
        window.__instantTaskSheet,
      reservation.tabId,
    ),
  ).toBe(true);
  await expect(sheet).toBeVisible();
  const final = await page.evaluate(() => {
    const report = window.__instantTaskFrames;
    if (report !== undefined) report.stopped = true;
    return report;
  });
  expect(final?.framesWithoutSheet).toBe(0);
});

test("a refused create brings the draft back with its text and a Retry that sends it again", async ({
  page,
}) => {
  const editor = await openDraftWithText(page, "A task that is refused");
  await watchFramesFromEnter(page);
  await editor.click();
  await page.keyboard.press("Enter");
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(1);
  const reservation = await page.evaluate(() =>
    window.__instantTaskSend?.reservation(),
  );
  if (reservation === null || reservation === undefined)
    throw new Error("expected the Send's reservation");
  await expect(
    page.locator(`[data-epic-surface="${reservation.tabId}"]`),
  ).toBeVisible();

  await page.evaluate(() => window.__instantTaskSend?.failCreate());

  const draftSurface = `draft:${reservation.draftId}`;
  await expect(
    page.locator(
      `[data-surface-ref="${draftSurface}"][data-visible="true"] [data-testid="composer-editor"]`,
    ),
  ).toContainText("A task that is refused");
  await expect(
    page.locator(`[data-epic-surface="${reservation.tabId}"]`),
  ).toHaveCount(0);
  expect(
    await page.evaluate(() => window.__instantTaskSend?.reservation()),
  ).toBeNull();
  expect(
    await page.evaluate(
      (ref) => window.__instantTaskSend?.headerTabName(ref),
      draftSurface,
    ),
  ).not.toBe("Untitled task");

  await page.getByRole("button", { name: "Retry" }).click();
  await expect
    .poll(() =>
      page.evaluate(() => window.__newDraftShortcut?.createRequests()),
    )
    .toBe(2);
  await expect
    .poll(() =>
      page.evaluate(() => window.__instantTaskSend?.reservation()?.state),
    )
    .toBe("reserved");
});

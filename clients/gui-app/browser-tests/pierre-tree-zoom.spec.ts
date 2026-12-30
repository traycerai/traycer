import { expect, test as base } from "@playwright/test";

import {
  ELECTRON_STARTUP_TIMEOUT_MS,
  launchElectronPageApp,
  type ElectronPageApp,
} from "./support/electron-app.ts";
import { fixture } from "./support/fixtures.ts";

// webContents.setZoomFactor reproduces desktop Ctrl-plus rounding. Chrome's
// device-metrics emulation does not.
const ZOOM_LEVELS = [0.8, 0.9, 1, 1.1, 1.25] as const;
const ZOOM_TOLERANCE = 0.0001;

const test = base.extend<
  Record<never, never>,
  { electronApp: ElectronPageApp }
>({
  electronApp: [
    async ({ playwright }, use, workerInfo) => {
      const baseURL = workerInfo.project.use.baseURL;
      if (baseURL === undefined) {
        throw new Error("playwright.config.ts sets no baseURL");
      }
      const app = await launchElectronPageApp({
        chromium: playwright.chromium,
        pageUrl: new URL(fixture("pierre-tree-zoom"), baseURL).href,
        isReady: async (page) => {
          for (const name of ["roomy", "overflow"]) {
            await expect(
              page
                .locator(`[data-tree-case="${name}"] button[data-item-path]`)
                .first(),
            ).toBeVisible();
          }
        },
      });
      await use(app);
      await app.close();
    },
    { scope: "worker", timeout: ELECTRON_STARTUP_TIMEOUT_MS * 2 },
  ],
});

test.describe.configure({ mode: "default" });

// Native ellipses have no DOM node. Repaint the same rows with clipping
// instead. Only a visible ellipsis should change the pixels. Check the
// layout too, so a missing name or an empty tree cannot pass as a fit.
async function checkNames(
  app: ElectronPageApp,
  zoom: number,
  name: "roomy" | "overflow",
): Promise<void> {
  await app.setZoom(zoom);
  const ratio = await app.page.evaluate(() => window.devicePixelRatio);
  expect(Math.abs(ratio - zoom)).toBeLessThan(ZOOM_TOLERANCE);

  const tree = app.page.locator(`[data-tree-case="${name}"]`);
  const labels = tree.locator(
    'button[data-item-path] [data-item-section="content"]',
  );
  const overflowing = await labels.evaluateAll((rows) =>
    rows.map((row) => {
      const parts = [...row.querySelectorAll("[data-truncate-container]")];
      if (!row.textContent || !parts.some((part) => part.clientWidth > 0)) {
        throw new Error("Missing Pierre name");
      }
      return parts.some(
        (part) => part.clientWidth > 0 && part.scrollWidth > part.clientWidth,
      );
    }),
  );
  expect(overflowing).toHaveLength(name === "roomy" ? 5 : 1);
  expect(overflowing.some(Boolean)).toBe(name === "overflow");

  // Page zoom changes the mapping from a locator's CSS box to screenshot
  // pixels. Keep the full frame and change only the tree under test.
  const painted = await app.page.screenshot();
  const clipped = await app.page.screenshot({
    style: `:host-context([data-tree-case="${name}"]) [data-truncate-container] { text-overflow: clip !important; }`,
  });
  expect(
    painted.equals(clipped),
    `Replacing ellipses with clips in the ${name} tree at ${String(zoom)}x`,
  ).toBe(name === "roomy");
}

for (const zoom of ZOOM_LEVELS) {
  test(`at ${String(zoom)}x a name that fits gets no ellipsis`, async ({
    electronApp,
  }) => {
    await checkNames(electronApp, zoom, "roomy");
  });

  test(`at ${String(zoom)}x a name that genuinely overflows keeps its ellipsis`, async ({
    electronApp,
  }) => {
    await checkNames(electronApp, zoom, "overflow");
  });
}

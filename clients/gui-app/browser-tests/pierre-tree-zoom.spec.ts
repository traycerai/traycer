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

// Native ellipses have no DOM node. Compare the actual paint with and
// without each name, then with ellipses disabled.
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
  const names = await labels.evaluateAll((rows) =>
    rows.map((row) => {
      const parts = [...row.querySelectorAll("[data-truncate-container]")];
      const path = row.closest("button")?.dataset.itemPath;
      if (
        !path ||
        !row.textContent ||
        !parts.some((part) => part.clientWidth > 0)
      ) {
        throw new Error("Missing Pierre name");
      }
      return {
        path: CSS.escape(path),
        overflowing: parts.some(
          (part) => part.clientWidth > 0 && part.scrollWidth > part.clientWidth,
        ),
      };
    }),
  );
  expect(names).toHaveLength(name === "roomy" ? 5 : 1);
  expect(names.some((item) => item.overflowing)).toBe(name === "overflow");

  // Page zoom changes the mapping from a locator's CSS box to screenshot
  // pixels. Keep the full frame and change only the tree under test.
  const scope = `:host-context([data-tree-case="${name}"])`;
  const painted = await app.page.screenshot();
  for (const item of names) {
    const hidden = await app.page.screenshot({
      style: `${scope} button[data-item-path="${item.path}"] [data-truncate-container] { -webkit-text-fill-color: transparent !important; }`,
    });
    expect(
      painted.equals(hidden),
      `Hiding ${item.path} at ${String(zoom)}x should change the frame`,
    ).toBe(false);
  }

  // A generated marker would survive text-overflow: clip.
  const withoutMarkers = await app.page.screenshot({
    style: `${scope} *::before, ${scope} *::after { visibility: hidden !important; }`,
  });
  expect(painted.equals(withoutMarkers), "Unexpected generated marker").toBe(
    true,
  );
  const clipped = await app.page.screenshot({
    style: `${scope} [data-truncate-container] { text-overflow: clip !important; }`,
  });
  const restored = await app.page.screenshot();
  expect(painted.equals(restored), "The baseline frame changed").toBe(true);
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

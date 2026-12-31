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
      const { x, y, width, height } = row.getBoundingClientRect();
      if (!row.textContent || !parts.some((part) => part.clientWidth > 0)) {
        throw new Error("Missing Pierre name");
      }
      return {
        box: { x, y, width, height },
        text: row.textContent,
        overflowing: parts.some(
          (part) => part.clientWidth > 0 && part.scrollWidth > part.clientWidth,
        ),
      };
    }),
  );
  expect(names).toHaveLength(name === "roomy" ? 5 : 1);
  expect(names.some((item) => item.overflowing)).toBe(name === "overflow");

  // CDP screenshots can stall on a still, zoomed page. Electron captures one
  // frame per state and crops all names from it so other rows cannot interfere.
  const boxes = names.map((item) => item.box);
  const painted = await app.captureRegions(boxes);
  const style = await tree
    .locator("file-tree-container")
    .evaluateHandle((host) => {
      if (!host.shadowRoot) throw new Error("Missing file tree shadow root");
      const sheet = document.createElement("style");
      host.shadowRoot.append(sheet);
      return sheet;
    });
  const repaint = async (css: string) => {
    await style.evaluate((sheet, rules) => {
      sheet.textContent = rules;
    }, css);
    return app.captureRegions(boxes);
  };
  try {
    const hidden = await repaint(
      "[data-truncate-container] { -webkit-text-fill-color: transparent !important; }",
    );
    for (const [index, item] of names.entries()) {
      expect(hidden[index], `Hiding ${item.text} at ${String(zoom)}x`).not.toBe(
        painted[index],
      );
    }
    // A generated marker would survive text-overflow: clip.
    const withoutMarkers = await repaint(
      "*::before, *::after { visibility: hidden !important; }",
    );
    expect(withoutMarkers, "Unexpected generated marker").toEqual(painted);
    const clipped = await repaint(
      "[data-truncate-container] { text-overflow: clip !important; }",
    );
    if (name === "roomy") expect(clipped).toEqual(painted);
    else expect(clipped).not.toEqual(painted);
  } finally {
    await style.evaluate((sheet) => sheet.remove());
  }
  expect(await app.captureRegions(boxes), "The baseline frame changed").toEqual(
    painted,
  );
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

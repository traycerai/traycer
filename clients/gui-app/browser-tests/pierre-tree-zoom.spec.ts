import { expect, test as base } from "@playwright/test";

import {
  ELECTRON_STARTUP_TIMEOUT_MS,
  launchElectronPageApp,
  type ElectronPageApp,
} from "./support/electron-app.ts";
import { fixture } from "./support/fixtures.ts";

// The Pierre file tree's truncation ellipsis under Electron's page zoom.
//
// Pierre decides a name is middle-truncated by asking whether a hidden
// measurement container is taller than one line. At a fractional zoom that
// container can exceed `1lh` by a subpixel even when the name fits, and the
// tree then paints both ellipsis markers over otherwise roomy rows
// (`PIERRE_FILE_TREE_TRUNCATION_TOLERANCE_CSS` is the workaround). The claim is
// about ELECTRON's zoom - `webContents.setZoomFactor` scales the page the way
// Ctrl-plus does in the desktop app, which Chrome's device-metrics emulation
// does not reproduce - so this runs in a small real Electron app
// (`support/electron-app.ts`). The test process writes a zoom factor to the
// app's stdin, and the app applies it and answers on stdout once two frames
// have painted.
//
// At every zoom from 0.8x to 1.25x a name that fits gets no ellipsis and a name
// that genuinely overflows keeps its own. Each is its own test; a worker starts
// Electron once and every test in it sets the zoom it needs.

const ZOOM_LEVELS = [0.8, 0.9, 1, 1.1, 1.25] as const;
// A zoom the page reports through `devicePixelRatio` is exact to this much.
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
        isReady: (page) =>
          page.waitForFunction(() => {
            const trees = document.querySelectorAll("file-tree-container");
            return (
              trees.length === 2 &&
              [...trees].every((tree) =>
                tree.shadowRoot?.querySelector("[data-truncate-marker]"),
              )
            );
          }),
      });
      await use(app);
      await app.close();
    },
    { scope: "worker", timeout: ELECTRON_STARTUP_TIMEOUT_MS * 2 },
  ],
});

// Every test here runs in one worker, so the Electron app launches once per
// run instead of once per worker that gets a test (the config is
// `fullyParallel`).
test.describe.configure({ mode: "default" });

interface TreeReading {
  readonly rows: number;
  readonly markerOpacities: string[];
}

interface ZoomReading {
  readonly devicePixelRatio: number;
  readonly roomy: TreeReading;
  readonly overflow: TreeReading;
}

/** Zooms the app and reads both trees at that zoom. */
async function readAt(
  app: ElectronPageApp,
  zoom: number,
): Promise<ZoomReading> {
  await app.setZoom(zoom);
  const reading = await app.page.evaluate((): ZoomReading => {
    const inspect = (name: string): TreeReading => {
      const root = document
        .querySelector(`[data-tree-case="${name}"]`)
        ?.querySelector("file-tree-container")?.shadowRoot;
      const markers = [
        ...(root?.querySelectorAll("[data-truncate-marker]") ?? []),
      ];
      return {
        rows: root?.querySelectorAll('button[data-type="item"]').length ?? 0,
        markerOpacities: markers.map(
          (marker) => getComputedStyle(marker).opacity,
        ),
      };
    };
    return {
      devicePixelRatio: window.devicePixelRatio,
      roomy: inspect("roomy"),
      overflow: inspect("overflow"),
    };
  });
  expect(
    Math.abs(reading.devicePixelRatio - zoom),
    `Electron did not apply zoom ${String(zoom)}: ${String(reading.devicePixelRatio)}`,
  ).toBeLessThan(ZOOM_TOLERANCE);
  return reading;
}

for (const zoom of ZOOM_LEVELS) {
  test(`at ${String(zoom)}x a name that fits gets no ellipsis`, async ({
    electronApp,
  }) => {
    const { roomy } = await readAt(electronApp, zoom);
    expect(
      roomy.rows,
      `roomy tree has no rows at zoom ${String(zoom)}`,
    ).toBeGreaterThan(0);
    expect(
      roomy.markerOpacities.length,
      `roomy tree has no truncation markers at zoom ${String(zoom)}`,
    ).toBeGreaterThan(0);
    expect(
      roomy.markerOpacities.every((opacity) => opacity === "0"),
      `roomy names gained an ellipsis at zoom ${String(zoom)}: ${roomy.markerOpacities.join(", ")}`,
    ).toBe(true);
  });

  test(`at ${String(zoom)}x a name that genuinely overflows keeps its ellipsis`, async ({
    electronApp,
  }) => {
    const { overflow } = await readAt(electronApp, zoom);
    expect(
      overflow.markerOpacities.some((opacity) => opacity === "1"),
      `genuine overflow lost its ellipsis at zoom ${String(zoom)}`,
    ).toBe(true);
  });
}

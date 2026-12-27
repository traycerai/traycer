import { expect, test as base } from "@playwright/test";
import { splitWidths } from "./support/comm-graph-bar.ts";
import {
  ELECTRON_STARTUP_TIMEOUT_MS,
  launchElectronPageApp,
  type ElectronPageApp,
} from "./support/electron-app.ts";
import { fixture } from "./support/fixtures.ts";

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
        pageUrl: new URL(
          `${fixture("comm-graph-bar-held")}?family=mono`,
          baseURL,
        ).href,
        isReady: (page) =>
          page.getByTestId("comm-graph-transport-track").waitFor(),
      });
      await use(app);
      await app.close();
    },
    { scope: "worker", timeout: ELECTRON_STARTUP_TIMEOUT_MS * 2 },
  ],
});

// One worker, so that the app starts once. Each test sets all it reads.
test.describe.configure({ mode: "default" });

// A border is a whole number of the screen's pixels: one of a pixel is 1.25px
// wide in a page at 0.8, and 0.8px at 1.25.
for (const { zoom, border } of [
  { zoom: 0.8, border: 1.25 },
  { zoom: 1.25, border: 0.8 },
]) {
  test(`the bar keeps its controls in one row in the app at a zoom of ${String(zoom)}`, async ({
    electronApp,
  }) => {
    const { page } = electronApp;
    await electronApp.setZoom(zoom);
    const speed = page.getByTestId("comm-graph-transport-speed");
    expect(
      await speed.evaluate((button) =>
        Number.parseFloat(getComputedStyle(button).borderRightWidth),
      ),
    ).toBeCloseTo(border, 3);

    expect(await splitWidths(page, { from: 100, to: 600 })).toEqual([]);
  });
}

import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Browser regression: at desktop width, the real `AppColumnFrame` paints an
// opaque shell ground (`md:bg-shell-ground`) that stays darker than the task
// surface in Traycer Green light and dark, and opaque in AMOLED dark.

const DESKTOP = { width: 1280, height: 800 };

type Rgba = readonly [number, number, number, number];

async function open(page: Page): Promise<void> {
  await page.goto(fixture("shell-ground"));
  await page.waitForFunction(() => window.__shellGroundProbe !== undefined);
  await page.getByTestId("fixture-task-area").waitFor({ state: "attached" });
}

async function applyTheme(
  page: Page,
  mode: "light" | "dark",
  preset: string,
): Promise<void> {
  await page.evaluate(
    ([nextMode, nextPreset]) => {
      window.__shellGroundProbe?.setTheme(nextMode, nextPreset);
    },
    [mode, preset] as const,
  );
  await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${mode}\\b`));
  await expect(page.locator("html")).toHaveAttribute("data-theme", preset);
  await nextFrames(page, 2);
}

/** The element's computed background, as the sRGB bytes it paints. */
async function backgroundOf(page: Page, selector: string): Promise<Rgba> {
  return page.locator(selector).evaluate((node) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (context === null) throw new Error("no 2d context");
    context.fillStyle = getComputedStyle(node).backgroundColor;
    context.fillRect(0, 0, 1, 1);
    const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a] as const;
  });
}

/** WCAG relative luminance of an opaque sRGB colour. */
function luminance([r, g, b]: Rgba): number {
  const linear = (byte: number): number => {
    const channel = byte / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

async function groundsUnder(
  page: Page,
  testInfo: TestInfo,
  theme: { readonly mode: "light" | "dark"; readonly preset: string },
): Promise<{ readonly desktopGround: Rgba; readonly taskArea: Rgba }> {
  const name = `${theme.preset}-${theme.mode}`;
  await open(page);
  await applyTheme(page, theme.mode, theme.preset);
  const desktopGround = await backgroundOf(page, "[data-layout-column]");
  const taskArea = await backgroundOf(
    page,
    '[data-testid="fixture-task-area"]',
  );
  await testInfo.attach(`${name}-desktop`, {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  await testInfo.attach(`${name}-grounds`, {
    body: JSON.stringify({ desktopGround, taskArea }),
    contentType: "application/json",
  });
  return { desktopGround, taskArea };
}

test.use({ viewport: DESKTOP, deviceScaleFactor: 1 });

test.describe("the desktop shell ground", () => {
  for (const theme of [
    { mode: "light", preset: "traycer-green" },
    { mode: "dark", preset: "traycer-green" },
  ] as const) {
    test(`is opaque and darker than the task in Traycer Green ${theme.mode}`, async ({
      page,
    }, testInfo) => {
      const { desktopGround, taskArea } = await groundsUnder(
        page,
        testInfo,
        theme,
      );

      expect(desktopGround[3]).toBe(255);
      expect(desktopGround).not.toEqual(taskArea);
      expect(luminance(desktopGround)).toBeLessThan(luminance(taskArea));
    });
  }

  test("is opaque in AMOLED dark", async ({ page }, testInfo) => {
    const { desktopGround } = await groundsUnder(page, testInfo, {
      mode: "dark",
      preset: "amoled",
    });

    expect(desktopGround[3]).toBe(255);
  });
});

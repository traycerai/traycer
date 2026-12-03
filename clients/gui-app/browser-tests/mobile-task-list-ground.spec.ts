import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

declare global {
  interface Window {
    __mobileTaskListGroundProbe?: {
      readonly setTheme: (mode: "light" | "dark", preset: string) => void;
      readonly closeDrawer: () => void;
    };
  }
}

// Browser regression: the phone's task list paints the ground the desktop's
// list shows, in every theme, and that ground stays the darker surface beside
// a task wherever the palette gives the two different tones.
//
// The colours are the computed cascade, read from the real drawer's inner
// panel (the list surface, not the drawer shell), the real column frame's
// ground at a desktop width, and a task area in `task-ground-scope`. Each is
// converted to sRGB bytes through a canvas, so two spellings of one colour
// compare equal.
//
// Pictures: every test attaches the phone and desktop pages it measured.
// MOBILE_LIST_GROUND_SHOTS_DIR=<dir> also writes them into <dir>.

const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const SHOTS_DIR = process.env.MOBILE_LIST_GROUND_SHOTS_DIR;

type Rgba = readonly [number, number, number, number];

async function open(page: Page): Promise<void> {
  await page.setViewportSize(PHONE);
  await page.goto(fixture("mobile-task-list-ground"));
  await page.waitForFunction(
    () => window.__mobileTaskListGroundProbe !== undefined,
  );
  await page.getByTestId("mobile-task-list").waitFor();
  await page.getByTestId("fixture-task-area").waitFor({ state: "attached" });
}

async function applyTheme(
  page: Page,
  mode: "light" | "dark",
  preset: string,
): Promise<void> {
  await page.evaluate(
    ([nextMode, nextPreset]) => {
      window.__mobileTaskListGroundProbe?.setTheme(nextMode, nextPreset);
    },
    [mode, preset] as const,
  );
  await expect(page.locator("html")).toHaveClass(new RegExp(`\\b${mode}\\b`));
  // The preset too: a switch that did not apply must not pass as the theme.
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

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const shot = await page.screenshot();
  await testInfo.attach(name, { body: shot, contentType: "image/png" });
  if (SHOTS_DIR !== undefined) {
    await mkdir(SHOTS_DIR, { recursive: true });
    await writeFile(path.join(SHOTS_DIR, `${name}.png`), shot);
  }
}

interface Grounds {
  readonly phoneList: Rgba;
  readonly desktopList: Rgba;
  readonly taskArea: Rgba;
}

async function groundsUnder(
  page: Page,
  testInfo: TestInfo,
  theme: { readonly mode: "light" | "dark"; readonly preset: string },
): Promise<Grounds> {
  const name = `${theme.preset}-${theme.mode}`;
  await open(page);
  await applyTheme(page, theme.mode, theme.preset);
  const phoneList = await backgroundOf(
    page,
    '[data-testid="mobile-task-list"]',
  );
  await picture(page, testInfo, `${name}-phone`);

  // Closed for the desktop capture, so the picture shows the column's ground
  // rather than the drawer over it.
  await page.evaluate(() => {
    window.__mobileTaskListGroundProbe?.closeDrawer();
  });
  await expect(page.getByTestId("mobile-task-list")).toBeHidden();
  await page.setViewportSize(DESKTOP);
  await nextFrames(page, 2);
  const desktopList = await backgroundOf(page, "[data-layout-column]");
  const taskArea = await backgroundOf(
    page,
    '[data-testid="fixture-task-area"]',
  );
  await picture(page, testInfo, `${name}-desktop`);
  await testInfo.attach(`${name}-grounds`, {
    body: JSON.stringify({ phoneList, desktopList, taskArea }),
    contentType: "application/json",
  });
  return { phoneList, desktopList, taskArea };
}

test.use({ deviceScaleFactor: 1 });

test.describe("the phone task list's ground", () => {
  for (const theme of [
    { mode: "light", preset: "traycer-green" },
    { mode: "dark", preset: "traycer-green" },
  ] as const) {
    test(`is the desktop list's ground, darker than the task, in ${theme.mode}`, async ({
      page,
    }, testInfo) => {
      const { phoneList, desktopList, taskArea } = await groundsUnder(
        page,
        testInfo,
        theme,
      );

      expect(phoneList).toEqual(desktopList);
      expect(desktopList[3]).toBe(255);
      expect(desktopList).not.toEqual(taskArea);
      expect(luminance(desktopList)).toBeLessThan(luminance(taskArea));
    });
  }

  test("is the desktop list's ground in AMOLED dark", async ({
    page,
  }, testInfo) => {
    const { phoneList, desktopList } = await groundsUnder(page, testInfo, {
      mode: "dark",
      preset: "amoled",
    });

    expect(phoneList).toEqual(desktopList);
    expect(desktopList[3]).toBe(255);
  });
});

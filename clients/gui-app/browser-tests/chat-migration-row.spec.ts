import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";

import { centreOf, fixture, nextFrames } from "./support/fixtures.ts";

// The row at the top of a task that says why some of its chats are read-only.
// Geometry and hit testing are the claims: the row takes its own space above
// the canvas and covers none of it, wraps inside a phone's width, and a click
// on the canvas while it shows lands on the canvas. What the row says, and
// when (Try again's pending state, a lost binding, a restatement), is proven
// in Vitest through the real status lane pipeline. The fixture is the real
// `ChatMigrationRow` over a task store driven by a fake status lane, in the
// real `CanvasColumn` above a plain canvas.
//
// Pictures: each state, light and dark, at desktop and phone widths, are
// attached; CHAT_MIGRATION_ROW_SHOTS_DIR=<dir> also writes them into <dir>.

type ShownState = "waiting" | "could-not-finish" | "leftovers";

const STATES: readonly ShownState[] = [
  "waiting",
  "could-not-finish",
  "leftovers",
];
const SHOTS_DIR = process.env.CHAT_MIGRATION_ROW_SHOTS_DIR;
const PHONE = { width: 390, height: 800 };

interface ChatMigrationRowProbe {
  readonly ready: true;
  readonly show: (state: ShownState) => Promise<void>;
  readonly setTheme: (mode: "light" | "dark") => void;
  readonly canvasClicks: () => number;
}

declare global {
  interface Window {
    __chatMigrationRowProbe?: ChatMigrationRowProbe;
  }
}

test.use({ viewport: { width: 1200, height: 700 }, colorScheme: "light" });

function row(page: Page): Locator {
  return page.getByTestId("chat-migration-row");
}

async function open(page: Page): Promise<void> {
  await page.goto(fixture("chat-migration-row"));
  await page.waitForFunction(
    () => window.__chatMigrationRowProbe?.ready === true,
  );
}

async function show(page: Page, state: ShownState): Promise<void> {
  await page.evaluate(
    (shown) => window.__chatMigrationRowProbe?.show(shown),
    state,
  );
  await expect(row(page)).toHaveAttribute("data-state", state);
  await nextFrames(page, 2);
}

async function setTheme(page: Page, mode: "light" | "dark"): Promise<void> {
  await page.evaluate(
    (next) => window.__chatMigrationRowProbe?.setTheme(next),
    mode,
  );
  await expect(page.locator("html")).toHaveClass(
    mode === "dark" ? /\bdark\b/ : /\blight\b/,
  );
  await nextFrames(page, 2);
}

async function picture(
  page: Page,
  testInfo: TestInfo,
  name: string,
): Promise<void> {
  const shot = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: shot });
  await testInfo.attach(name, { path: shot, contentType: "image/png" });
  if (SHOTS_DIR === undefined) return;
  await mkdir(SHOTS_DIR, { recursive: true });
  await copyFile(shot, path.join(SHOTS_DIR, `${name}.png`));
}

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (box === null) throw new Error("not laid out");
  return box;
}

test("each state stands above the canvas, full width, and covers none of it", async ({
  page,
}, testInfo) => {
  await open(page);
  for (const state of STATES) {
    await show(page, state);
    const rowBox = await boxOf(row(page));
    const frameBox = await boxOf(page.locator("[data-epic-canvas-frame]"));

    expect(rowBox.height).toBeGreaterThan(0);
    expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(frameBox.y + 0.5);
    expect(Math.abs(rowBox.x - frameBox.x)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(rowBox.width - frameBox.width)).toBeLessThanOrEqual(0.5);

    await picture(page, testInfo, `desktop-${state}-light`);
    await setTheme(page, "dark");
    await picture(page, testInfo, `desktop-${state}-dark`);
    await setTheme(page, "light");
  }
});

test("on a phone each state wraps inside the screen, with its buttons on it", async ({
  page,
}, testInfo) => {
  await page.setViewportSize(PHONE);
  await open(page);
  for (const state of STATES) {
    await show(page, state);
    const rowBox = await boxOf(row(page));
    expect(rowBox.x).toBeGreaterThanOrEqual(0);
    expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(PHONE.width + 0.5);
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    ).toBe(true);
    for (const button of await row(page).getByRole("button").all()) {
      const buttonBox = await boxOf(button);
      expect(buttonBox.x).toBeGreaterThanOrEqual(rowBox.x);
      expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(
        rowBox.x + rowBox.width + 0.5,
      );
    }

    await picture(page, testInfo, `phone-${state}-light`);
    await setTheme(page, "dark");
    await picture(page, testInfo, `phone-${state}-dark`);
    await setTheme(page, "light");
  }
});

test("Try again while one is out reads as disabled beside its enabled self", async ({
  page,
}, testInfo) => {
  await open(page);
  await show(page, "could-not-finish");
  const tryAgain = row(page).getByRole("button", { name: "Try again" });
  await expect(tryAgain).toBeEnabled();
  const { x, y } = await centreOf(tryAgain);

  await page.mouse.click(x, y);

  await expect(tryAgain).toBeDisabled();
  await nextFrames(page, 2);
  await picture(page, testInfo, "desktop-could-not-finish-pending-light");
  await setTheme(page, "dark");
  await picture(page, testInfo, "desktop-could-not-finish-pending-dark");
});

test("a click on the canvas while the row shows lands on the canvas", async ({
  page,
}) => {
  await open(page);
  await show(page, "could-not-finish");
  const { x, y } = await centreOf(page.getByTestId("canvas-stand-in"));

  await page.mouse.click(x, y);

  await expect
    .poll(() =>
      page.evaluate(() => window.__chatMigrationRowProbe?.canvasClicks()),
    )
    .toBe(1);
});

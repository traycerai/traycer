import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { fixture, nextFrames } from "./support/fixtures.ts";

interface PaintedFrame {
  readonly pressed: string | null;
  readonly focusedMarker: boolean;
  readonly detailedMarker: boolean;
}

declare global {
  interface Window {
    __defaultViewFrames?: PaintedFrame[];
  }
}

/** Record every painted transcript frame from document start. */
async function recordFrames(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const frames: Array<{
      readonly pressed: string | null;
      readonly focusedMarker: boolean;
      readonly detailedMarker: boolean;
    }> = [];
    Reflect.set(window, "__defaultViewFrames", frames);
    const record = (): void => {
      const transcript = document.querySelector(
        '[data-testid="chat-transcript-container"]',
      );
      if (transcript !== null) {
        const box = transcript.getBoundingClientRect();
        if (box.width > 0 && box.height > 0) {
          const eye = document.querySelector<HTMLElement>(
            '[data-testid="courier-detailed-view-toggle"]',
          );
          frames.push({
            pressed: eye?.getAttribute("aria-pressed") ?? null,
            focusedMarker:
              transcript.querySelector(
                '[data-testid="courier-bubble-stamp"]',
              ) !== null,
            detailedMarker:
              transcript.querySelector(
                '[data-testid="chat-message-timestamp"]',
              ) !== null,
          });
        }
      }
      requestAnimationFrame(record);
    };
    requestAnimationFrame(record);
  });
}

async function openSettings(settings: Page): Promise<void> {
  await settings.goto(`${fixture("settings-modal-only")}?section=general`, {
    waitUntil: "commit",
  });
  await settings.getByRole("combobox", { name: "Default chat view" }).waitFor();
}

async function openChat(page: Page, thread: boolean): Promise<void> {
  await page.goto(
    `${fixture("courier-old-chat-eye")}?history=new${thread ? "&thread=1" : ""}`,
    { waitUntil: "commit" },
  );
  await page.waitForFunction(() => window.__eyeProbe?.ready === true);
  await expect(page.getByTestId("chat-tile")).toBeVisible();
}

async function expectOpeningFrames(
  page: Page,
  detailed: boolean,
): Promise<void> {
  await page.waitForFunction(() => {
    const transcript = document.querySelector(
      '[data-testid="chat-transcript-container"]',
    );
    return (
      transcript !== null &&
      transcript.querySelector("[data-message-id][data-row-key]") !== null
    );
  });
  await nextFrames(page, 10);
  const frames = await page.evaluate(() => window.__defaultViewFrames ?? []);
  const expected = detailed ? "true" : "false";
  expect(frames.length).toBeGreaterThan(5);
  expect(frames[0]?.pressed).toBe(expected);
  expect(frames.every((frame) => frame.pressed === expected)).toBe(true);
  expect(
    frames.every((frame) =>
      detailed
        ? !frame.focusedMarker && frame.detailedMarker
        : frame.focusedMarker && !frame.detailedMarker,
    ),
  ).toBe(true);
  expect(
    frames
      .slice(-5)
      .every((frame) =>
        detailed ? frame.detailedMarker : frame.focusedMarker,
      ),
  ).toBe(true);
}

async function chooseDefault(
  settings: Page,
  option: "Focused view" | "Detailed view",
): Promise<void> {
  const select = settings.getByRole("combobox", { name: "Default chat view" });
  await select.click();
  await settings.getByRole("option", { name: option }).click();
  await expect(select).toContainText(option);
}

async function createContext(
  browser: Browser,
  viewport: { readonly width: number; readonly height: number },
  isMobile: boolean,
): Promise<{
  readonly context: BrowserContext;
  readonly settings: Page;
  readonly bot: Page;
  readonly thread: Page;
}> {
  const context = await browser.newContext({
    viewport,
    isMobile,
    hasTouch: isMobile,
  });
  const settings = await context.newPage();
  const bot = await context.newPage();
  const thread = await context.newPage();
  await recordFrames(bot);
  await recordFrames(thread);
  return { context, settings, bot, thread };
}

for (const viewport of [
  { name: "desktop", width: 1280, height: 800, isMobile: false },
  { name: "phone", width: 390, height: 844, isMobile: true },
]) {
  const size = { width: viewport.width, height: viewport.height };

  test.describe(`default chat view on ${viewport.name}`, () => {
    test.describe.configure({ mode: "serial" });
    let context: BrowserContext;
    let settings: Page;
    let bot: Page;
    let thread: Page;

    test.beforeAll(async ({ browser }) => {
      const journey = await createContext(browser, size, viewport.isMobile);
      context = journey.context;
      settings = journey.settings;
      bot = journey.bot;
      thread = journey.thread;
    });

    test.afterAll(async () => context.close());

    test("a Settings click opens a fresh bot and thread Detailed", async () => {
      await openSettings(settings);
      await chooseDefault(settings, "Detailed view");
      await Promise.all([openChat(bot, false), openChat(thread, true)]);
      await Promise.all([
        expectOpeningFrames(bot, true),
        expectOpeningFrames(thread, true),
      ]);
    });

    test("a later Settings click opens fresh bot and thread Focused", async () => {
      await chooseDefault(settings, "Focused view");
      await Promise.all([openChat(bot, false), openChat(thread, true)]);
      await Promise.all([
        expectOpeningFrames(bot, false),
        expectOpeningFrames(thread, false),
      ]);
    });
  });

  test.describe(`hand-switched chat choices on ${viewport.name}`, () => {
    test.describe.configure({ mode: "serial" });
    let context: BrowserContext;
    let settings: Page;
    let bot: Page;
    let thread: Page;

    test.beforeAll(async ({ browser }) => {
      const journey = await createContext(browser, size, viewport.isMobile);
      context = journey.context;
      settings = journey.settings;
      bot = journey.bot;
      thread = journey.thread;
    });

    test.afterAll(async () => context.close());

    test("a bot switched to Focused stays Focused under the Detailed default", async () => {
      await openSettings(settings);
      await chooseDefault(settings, "Detailed view");
      await Promise.all([openChat(bot, false), openChat(thread, true)]);
      const botEye = bot.getByTestId("courier-detailed-view-toggle");
      await expect(botEye).toHaveAttribute("aria-pressed", "true");
      await expect(
        thread.getByTestId("courier-detailed-view-toggle"),
      ).toHaveAttribute("aria-pressed", "true");
      await botEye.click();
      await expect(botEye).toHaveAttribute("aria-pressed", "false");
    });

    test("the Focused choice survives reload while the thread follows the default live", async () => {
      await bot.reload({ waitUntil: "commit" });
      await bot.waitForFunction(() => window.__eyeProbe?.ready === true);
      const botEye = bot.getByTestId("courier-detailed-view-toggle");
      const threadEye = thread.getByTestId("courier-detailed-view-toggle");
      await expect(botEye).toHaveAttribute("aria-pressed", "false");
      await expect(threadEye).toHaveAttribute("aria-pressed", "true");
      await chooseDefault(settings, "Focused view");
      await expect(threadEye).toHaveAttribute("aria-pressed", "false");
      await chooseDefault(settings, "Detailed view");
      await expect(threadEye).toHaveAttribute("aria-pressed", "true");
      await expect(botEye).toHaveAttribute("aria-pressed", "false");
    });
  });

  test.describe(`Focused default with a hand-switched Detailed bot on ${viewport.name}`, () => {
    test.describe.configure({ mode: "serial" });
    let context: BrowserContext;
    let settings: Page;
    let bot: Page;

    test.beforeAll(async ({ browser }) => {
      context = await browser.newContext({
        viewport: size,
        isMobile: viewport.isMobile,
        hasTouch: viewport.isMobile,
      });
      settings = await context.newPage();
      bot = await context.newPage();
    });

    test.afterAll(async () => context.close());

    test("switching the bot to Detailed overrides the Focused default", async () => {
      await openSettings(settings);
      await chooseDefault(settings, "Focused view");
      await openChat(bot, false);
      const eye = bot.getByTestId("courier-detailed-view-toggle");
      await expect(eye).toHaveAttribute("aria-pressed", "false");
      await eye.click();
      await expect(eye).toHaveAttribute("aria-pressed", "true");
    });

    test("the hand-switched Detailed choice survives reload under Focused default", async () => {
      await bot.reload({ waitUntil: "commit" });
      await bot.waitForFunction(() => window.__eyeProbe?.ready === true);
      await expect(
        bot.getByTestId("courier-detailed-view-toggle"),
      ).toHaveAttribute("aria-pressed", "true");
    });
  });
}

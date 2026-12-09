import { expect, test, type Page } from "@playwright/test";

import {
  chromeLaunchOptions,
  fixture,
  nextFrames,
} from "./support/fixtures.ts";

// Real-browser regression for toast theming and description legibility when
// Traycer's resolved theme disagrees with OS `prefers-color-scheme`.
//
// jsdom evaluates neither `prefers-color-scheme` nor Sonner's runtime-injected
// unlayered stylesheet, so it cannot catch Sonner forcing `#e8e8e8` on a light
// card or `#3f3f3f` on a dark card. This mounts the real `<Toaster />` against
// the real stylesheet and checks `data-sonner-theme`, resolved computed colours,
// WCAG AA contrast (4.5:1), and the hovered close button under Chrome's media
// emulation.

const MIN_CONTRAST = 4.5;
const MOUSE_INPUT_ARGS = [
  "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4",
];
const TOAST_SELECTOR = '[data-sonner-toast][data-mounted="true"]';
const DESCRIPTION_SELECTOR = `${TOAST_SELECTOR} [data-description]`;
const CLOSE_BUTTON_SELECTOR = `${TOAST_SELECTOR} [data-close-button]`;

test.use({
  launchOptions: chromeLaunchOptions(MOUSE_INPUT_ARGS),
  viewport: { width: 1200, height: 800 },
  deviceScaleFactor: 1,
});

type Rgba = readonly [number, number, number, number];
type Rgb = readonly [number, number, number];

interface ToastThemeReading {
  readonly osDark: boolean;
  readonly htmlClasses: readonly string[];
  readonly sonnerTheme: string | null;
  readonly toastBg: Rgba;
  readonly titleColor: Rgba;
  readonly descriptionColor: Rgba;
  readonly mutedForegroundToken: Rgba;
  readonly closeButtonBg: Rgba;
}

function isStringArray(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((entry) => typeof entry === "string")
  );
}

function compositeOver(fg: Rgba, bg: Rgb): Rgb {
  const [r, g, b, a] = fg;
  return [
    r * a + bg[0] * (1 - a),
    g * a + bg[1] * (1 - a),
    b * a + bg[2] * (1 - a),
  ];
}

function luminance([r, g, b]: Rgb): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
}

function rgbOfOpaque(rgba: Rgba): Rgb {
  return [rgba[0], rgba[1], rgba[2]];
}

async function openToastFixture(
  page: Page,
  osColorScheme: "light" | "dark",
): Promise<void> {
  await page.emulateMedia({ colorScheme: osColorScheme });
  await page.goto(fixture("toast-theme-contrast"));
  await page.waitForFunction(
    "typeof window.__probeTheme === 'function' && Array.isArray(window.__probePresets)",
  );
  await expect(page.locator(DESCRIPTION_SELECTOR)).toHaveCount(1);
  await page.waitForFunction("document.getAnimations().length === 0");
}

async function setTheme(
  page: Page,
  mode: "light" | "dark" | "system",
  preset: string,
): Promise<void> {
  await page.evaluate(
    ([nextMode, nextPreset]) => {
      const probeWindow = window as Window & {
        __probeTheme?: (m: string, p: string) => void;
      };
      probeWindow.__probeTheme?.(nextMode, nextPreset);
    },
    [mode, preset] as const,
  );
  // `setThemePreset` clears any custom library selection asynchronously before
  // writing `themePreset`, so await the DOM attribute that proves the requested
  // preset landed before measuring computed colours.
  await expect(page.locator("html")).toHaveAttribute("data-theme", preset);
  await nextFrames(page, 2);
}

function readToastTheme(page: Page): Promise<ToastThemeReading> {
  return page.evaluate(
    (selectors: {
      readonly toast: string;
      readonly description: string;
      readonly closeButton: string;
    }): ToastThemeReading => {
      const toast = document.querySelector(selectors.toast);
      const toaster = toast?.closest("[data-sonner-toaster]");
      const title = toast?.querySelector("[data-title]");
      const description = document.querySelector(selectors.description);
      const closeButton = document.querySelector(selectors.closeButton);
      if (
        !(toast instanceof HTMLElement) ||
        !(toaster instanceof HTMLElement) ||
        !(title instanceof HTMLElement) ||
        !(description instanceof HTMLElement) ||
        !(closeButton instanceof HTMLElement)
      ) {
        throw new Error("toast theme probe elements are missing");
      }

      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (ctx === null) throw new Error("no 2d canvas to resolve colours with");
      const toRgba = (css: string): [number, number, number, number] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = "#000";
        ctx.fillStyle = css;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data;
        return [r, g, b, a / 255];
      };

      const rootMutedToken = getComputedStyle(document.documentElement)
        .getPropertyValue("--muted-foreground")
        .trim();

      return {
        osDark: window.matchMedia("(prefers-color-scheme: dark)").matches,
        htmlClasses: [...document.documentElement.classList],
        sonnerTheme: toaster.getAttribute("data-sonner-theme"),
        toastBg: toRgba(getComputedStyle(toast).backgroundColor),
        titleColor: toRgba(getComputedStyle(title).color),
        descriptionColor: toRgba(getComputedStyle(description).color),
        mutedForegroundToken: toRgba(rootMutedToken),
        closeButtonBg: toRgba(getComputedStyle(closeButton).backgroundColor),
      };
    },
    {
      toast: TOAST_SELECTOR,
      description: DESCRIPTION_SELECTOR,
      closeButton: CLOSE_BUTTON_SELECTOR,
    },
  );
}

test("light Traycer on dark OS keeps data-sonner-theme light, legible description, and light close-button hover", async ({
  page,
}) => {
  await openToastFixture(page, "dark");
  await setTheme(page, "light", "neutral");

  const reading = await readToastTheme(page);
  expect(reading.osDark, "premise: OS color-scheme must be dark").toBe(true);
  expect(
    reading.htmlClasses,
    "premise: document root must carry light appearance",
  ).toContain("light");
  expect(
    reading.sonnerTheme,
    "toaster must follow Traycer's light theme instead of OS dark mode",
  ).toBe("light");
  expect(
    reading.descriptionColor,
    "description must match --muted-foreground rather than Sonner's dark-mode #e8e8e8",
  ).toEqual(reading.mutedForegroundToken);

  const bg = rgbOfOpaque(reading.toastBg);
  const descriptionRatio = contrastRatio(
    compositeOver(reading.descriptionColor, bg),
    bg,
  );
  const titleRatio = contrastRatio(compositeOver(reading.titleColor, bg), bg);
  expect(
    descriptionRatio,
    "light toast description must clear WCAG AA on dark OS",
  ).toBeGreaterThanOrEqual(MIN_CONTRAST);
  expect(
    titleRatio,
    "light toast title must clear WCAG AA on dark OS",
  ).toBeGreaterThanOrEqual(MIN_CONTRAST);

  // Hovering the toast reveals the close button; hovering the button itself
  // must stay light rather than flipping to Sonner's dark `--normal-bg-hover`.
  const toastBox = await page.locator(TOAST_SELECTOR).boundingBox();
  if (toastBox === null) throw new Error("toast box missing");
  await page.mouse.move(
    toastBox.x + toastBox.width / 2,
    toastBox.y + toastBox.height / 2,
  );
  await expect(page.locator(CLOSE_BUTTON_SELECTOR)).toHaveCSS("opacity", "1");
  const closeBox = await page.locator(CLOSE_BUTTON_SELECTOR).boundingBox();
  if (closeBox === null) throw new Error("close button box missing");
  await page.mouse.move(
    closeBox.x + closeBox.width / 2,
    closeBox.y + closeBox.height / 2,
  );
  await page.waitForFunction("document.getAnimations().length === 0");
  const hovered = await readToastTheme(page);
  expect(
    luminance(rgbOfOpaque(hovered.closeButtonBg)),
    "hovered close button on light toast must keep a light fill on dark OS",
  ).toBeGreaterThan(0.5);
});

test("dark Traycer on light OS keeps data-sonner-theme dark and legible description", async ({
  page,
}) => {
  await openToastFixture(page, "light");
  await setTheme(page, "dark", "neutral");

  const reading = await readToastTheme(page);
  expect(reading.osDark, "premise: OS color-scheme must be light").toBe(false);
  expect(
    reading.htmlClasses,
    "premise: document root must carry dark appearance",
  ).toContain("dark");
  expect(
    reading.sonnerTheme,
    "toaster must follow Traycer's dark theme instead of OS light mode",
  ).toBe("dark");
  expect(
    reading.descriptionColor,
    "description must match --muted-foreground rather than Sonner's light-mode #3f3f3f",
  ).toEqual(reading.mutedForegroundToken);

  const bg = rgbOfOpaque(reading.toastBg);
  const descriptionRatio = contrastRatio(
    compositeOver(reading.descriptionColor, bg),
    bg,
  );
  expect(
    descriptionRatio,
    "dark toast description must clear WCAG AA on light OS",
  ).toBeGreaterThanOrEqual(MIN_CONTRAST);
});

test("system theme tracks live OS color-scheme changes", async ({ page }) => {
  await openToastFixture(page, "light");
  await setTheme(page, "system", "neutral");

  const lightReading = await readToastTheme(page);
  expect(lightReading.osDark).toBe(false);
  expect(lightReading.sonnerTheme).toBe("light");
  expect(lightReading.descriptionColor).toEqual(
    lightReading.mutedForegroundToken,
  );

  await page.emulateMedia({ colorScheme: "dark" });
  await nextFrames(page, 2);

  const darkReading = await readToastTheme(page);
  expect(darkReading.osDark).toBe(true);
  expect(darkReading.sonnerTheme).toBe("dark");
  expect(darkReading.descriptionColor).toEqual(
    darkReading.mutedForegroundToken,
  );
  const darkBg = rgbOfOpaque(darkReading.toastBg);
  expect(
    contrastRatio(compositeOver(darkReading.descriptionColor, darkBg), darkBg),
  ).toBeGreaterThanOrEqual(MIN_CONTRAST);
});

test("every built-in preset clears WCAG AA and tracks --muted-foreground under mismatched OS polarity", async ({
  page,
}) => {
  await openToastFixture(page, "dark");
  const rawPresets: unknown = await page.evaluate("window.__probePresets");
  if (!isStringArray(rawPresets) || rawPresets.length === 0) {
    throw new Error("fixture published no theme presets");
  }

  const failures: string[] = [];

  for (const [osScheme, appMode] of [
    ["dark", "light"],
    ["light", "dark"],
  ] as const) {
    await page.emulateMedia({ colorScheme: osScheme });
    for (const preset of rawPresets) {
      await setTheme(page, appMode, preset);
      const reading = await readToastTheme(page);
      const bg = rgbOfOpaque(reading.toastBg);
      const ratio = contrastRatio(
        compositeOver(reading.descriptionColor, bg),
        bg,
      );
      if (reading.sonnerTheme !== appMode) {
        failures.push(
          `${preset}/${appMode} (OS ${osScheme}): data-sonner-theme=${String(reading.sonnerTheme)}`,
        );
      }
      if (
        reading.descriptionColor.join(",") !==
        reading.mutedForegroundToken.join(",")
      ) {
        failures.push(
          `${preset}/${appMode} (OS ${osScheme}): description ${reading.descriptionColor.join(",")} != --muted-foreground ${reading.mutedForegroundToken.join(",")}`,
        );
      }
      if (ratio < MIN_CONTRAST) {
        failures.push(
          `${preset}/${appMode} (OS ${osScheme}): contrast ${ratio.toFixed(2)} < ${String(MIN_CONTRAST)}`,
        );
      }
    }
  }

  expect(failures).toEqual([]);
});

test("appearance contrast setting updates toast description contrast", async ({
  page,
}) => {
  await openToastFixture(page, "dark");
  await setTheme(page, "light", "neutral");
  const baseline = await readToastTheme(page);
  const baselineBg = rgbOfOpaque(baseline.toastBg);
  const baselineRatio = contrastRatio(
    compositeOver(baseline.descriptionColor, baselineBg),
    baselineBg,
  );

  const saved = await page.evaluate(async () => {
    const probeWindow = window as Window & {
      __probeContrast?: (contrast: number) => Promise<boolean>;
    };
    if (probeWindow.__probeContrast === undefined) {
      throw new Error("__probeContrast missing");
    }
    return probeWindow.__probeContrast(130);
  });
  expect(saved, "contrast preference must save").toBe(true);
  await nextFrames(page, 2);

  const boosted = await readToastTheme(page);
  const boostedBg = rgbOfOpaque(boosted.toastBg);
  const boostedRatio = contrastRatio(
    compositeOver(boosted.descriptionColor, boostedBg),
    boostedBg,
  );

  expect(boosted.descriptionColor).toEqual(boosted.mutedForegroundToken);
  expect(boostedRatio).toBeGreaterThan(baselineRatio);
});

import type { Page } from "@playwright/test";

export type Mode = "light" | "dark";

/** The fill of each part of an app window that shows a theme. */
interface WindowColors {
  readonly canvas: string;
  readonly sidebar: string;
  readonly ground: string;
  readonly text: string;
  readonly primary: string;
  readonly usageTrack: string;
}

/** What the app's own window paints those parts in now. */
function windowColors(page: Page): Promise<WindowColors> {
  return page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement("div"));
    const fill = (): string => getComputedStyle(probe).backgroundColor;
    const token = (name: string): string => {
      probe.style.backgroundColor = `var(${name})`;
      return fill();
    };
    const colors = {
      canvas: token("--canvas"),
      sidebar: token("--sidebar"),
      ground: token("--shell-ground"),
      text: token("--canvas-foreground"),
      primary: token("--primary"),
    };
    // Worked out apart from the track's own token, which the picture reads
    // too: without it both would paint nothing and still agree.
    const share = document.documentElement.classList.contains("dark") ? 40 : 35;
    probe.style.backgroundColor = `color-mix(in oklab, var(--muted-foreground) ${String(share)}%, transparent)`;
    const usageTrack = fill();
    probe.remove();
    return { ...colors, usageTrack };
  });
}

/** The same parts, read off the picture in a theme's tile. */
export function pictureColors(page: Page, mode: Mode): Promise<WindowColors> {
  return page
    .locator(`[data-theme-scope="${mode}"]`)
    .evaluate((scope): WindowColors => {
      const drawn = (selector: string): CSSStyleDeclaration => {
        const node = scope.querySelector(selector);
        if (node === null) throw new Error(`the picture draws no ${selector}`);
        return getComputedStyle(node);
      };
      return {
        canvas: drawn(".bg-canvas").backgroundColor,
        sidebar: drawn(".bg-\\(--sidebar\\)").backgroundColor,
        ground: drawn('[data-testid="app-miniature"]').backgroundColor,
        text: drawn(".bg-canvas span").color,
        primary: drawn(".bg-primary").backgroundColor,
        usageTrack: drawn('[data-testid="status-bar-provider-mini-bar"]')
          .backgroundColor,
      };
    });
}

export async function setMode(page: Page, mode: Mode): Promise<void> {
  await page.evaluate(`(async () => {
    const { useSettingsStore } = await import("/src/stores/settings/settings-store.ts");
    useSettingsStore.getState().setTheme(${JSON.stringify(mode)});
  })()`);
}

/**
 * Both pictures' colours, each read while the window is in the other mode,
 * beside the window's own in the picture's mode.
 */
export async function readThemePair(page: Page): Promise<{
  readonly pictures: Readonly<Record<Mode, WindowColors>>;
  readonly windows: Readonly<Record<Mode, WindowColors>>;
}> {
  await setMode(page, "light");
  const light = await windowColors(page);
  const darkPicture = await pictureColors(page, "dark");
  await setMode(page, "dark");
  return {
    pictures: { light: await pictureColors(page, "light"), dark: darkPicture },
    windows: { light, dark: await windowColors(page) },
  };
}

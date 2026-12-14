import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Pictures of a new task with text before and after pressing Ctrl+N, in dark
// and light on desktop (1280x800). Saved with the test's output path:
//   before-shortcut-dark.png, after-shortcut-dark.png,
//   before-shortcut-light.png, after-shortcut-light.png.

const DESKTOP = { width: 1280, height: 800 } as const;
const FOCUSED_EDITOR =
  '[data-surface-kind="draft"][data-focused="true"] [data-testid="composer-editor"][contenteditable="true"]';

async function expectTheme(page: Page, theme: "dark" | "light"): Promise<void> {
  if (theme === "dark") {
    await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  } else {
    await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  }
}

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ colorScheme: theme, viewport: DESKTOP });

    test("desktop 1280: Ctrl+N on a new task with text before and after", async ({
      page,
    }, testInfo) => {
      await page.goto(fixture("new-draft-shortcut"));
      const editor = page.locator(FOCUSED_EDITOR);
      await expect(editor).toBeVisible();
      await editor.click();
      const initial = await page.evaluate(
        () => window.__newDraftShortcut?.activeSurface() ?? null,
      );
      expect(initial).not.toBeNull();

      await page.keyboard.press("ControlOrMeta+n");
      await expect
        .poll(async () => {
          const surface = await page.evaluate(
            () => window.__newDraftShortcut?.activeSurface() ?? null,
          );
          return surface !== null && surface !== initial ? surface : null;
        })
        .not.toBeNull();
      const typedSurface = await page.evaluate(
        () => window.__newDraftShortcut?.activeSurface() ?? null,
      );
      expect(typedSurface).not.toBeNull();
      expect(typedSurface).not.toBe(initial);
      await expect
        .poll(() =>
          page.evaluate(() => window.__newDraftShortcut?.activeDraftIntro()),
        )
        .toBe("task");
      await expect(editor).toBeFocused();
      await page.keyboard.type("first prompt");
      await expect(editor).toHaveText("first prompt");
      await nextFrames(page, 4);
      await expectTheme(page, theme);

      await page.screenshot({
        path: testInfo.outputPath(`before-shortcut-${theme}.png`),
      });

      await page.keyboard.press("ControlOrMeta+n");
      await expect
        .poll(async () => {
          const surface = await page.evaluate(
            () => window.__newDraftShortcut?.activeSurface() ?? null,
          );
          return surface !== null &&
            surface !== initial &&
            surface !== typedSurface
            ? surface
            : null;
        })
        .not.toBeNull();
      const freshSurface = await page.evaluate(
        () => window.__newDraftShortcut?.activeSurface() ?? null,
      );
      expect(freshSurface).not.toBeNull();
      if (freshSurface === null) throw new Error("expected a new surface");
      await expect(
        page.locator(
          `[data-surface-ref="${freshSurface}"] [data-testid="composer-editor"]`,
        ),
      ).toBeFocused();
      await expect
        .poll(() =>
          page.evaluate(
            (ref) => window.__newDraftShortcut?.editorText(ref) ?? null,
            freshSurface,
          ),
        )
        .toBe("");
      await nextFrames(page, 4);

      await page.screenshot({
        path: testInfo.outputPath(`after-shortcut-${theme}.png`),
      });
    });
  });
}

import { expect, test, type Page } from "@playwright/test";

import { fixture, nextFrames } from "./support/fixtures.ts";

// Pictures of what tells a person where a new task's message goes, for a
// Personal new task and for a team new task, at desktop 1280x800 in dark and
// light:
//   destination-personal-dark.png, destination-personal-light.png,
//   destination-team-dark.png, destination-team-light.png.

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

async function activeSurface(page: Page): Promise<string> {
  const surface = await page.evaluate(() =>
    window.__newDraftShortcut?.activeSurface(),
  );
  if (surface === null || surface === undefined) {
    throw new Error("no focused Start Page");
  }
  return surface;
}

async function startTaskAndType(
  page: Page,
  url: string,
  theme: "dark" | "light",
): Promise<string> {
  await page.goto(url);
  const editor = page.locator(FOCUSED_EDITOR);
  await expect(editor).toBeVisible();
  await expectTheme(page, theme);
  await editor.click();
  const first = await activeSurface(page);

  await page.keyboard.press("Control+n");
  await expect
    .poll(() =>
      page.evaluate((previous) => {
        const api = window.__newDraftShortcut;
        const surface = api?.activeSurface() ?? null;
        return surface !== null &&
          surface !== previous &&
          api?.activeDraftIntro() === "task"
          ? surface
          : null;
      }, first),
    )
    .not.toBeNull();
  const surface = await activeSurface(page);

  await page.keyboard.type("hello");
  await expect
    .poll(() =>
      page.evaluate(
        (ref) => window.__newDraftShortcut?.editorText(ref) ?? null,
        surface,
      ),
    )
    .toBe("hello");
  return surface;
}

for (const theme of ["dark", "light"] as const) {
  test.describe(theme, () => {
    test.use({ colorScheme: theme, viewport: DESKTOP });

    test("Personal new task from Ctrl+N", async ({ page }, testInfo) => {
      await startTaskAndType(page, fixture("new-draft-shortcut"), theme);
      await expect
        .poll(() =>
          page.evaluate(() =>
            window.__newDraftShortcut?.activeDraftEnvironmentId(),
          ),
        )
        .toBe("personal");
      await nextFrames(page, 4);

      await page.screenshot({
        path: testInfo.outputPath(`destination-personal-${theme}.png`),
      });
    });

    test("Team new task from Ctrl+N shows the team visibility line", async ({
      page,
    }, testInfo) => {
      const surface = await startTaskAndType(
        page,
        `${fixture("new-draft-shortcut")}?owner=team`,
        theme,
      );
      const line = page
        .locator(`[data-surface-ref="${surface}"]`)
        .getByTestId("landing-team-first-chat-line");
      await expect(line).toBeVisible();
      await expect(line).toHaveText(
        "Agents here are visible to everyone in acme",
      );
      await nextFrames(page, 4);

      await page.screenshot({
        path: testInfo.outputPath(`destination-team-${theme}.png`),
      });
    });
  });
}

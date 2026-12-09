import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { fixture, nextFrames } from "./support/fixtures.ts";

// A tall draft must scroll inside the composer. From md up the editor's
// ceiling is the shared 15rem (`max-h-[min(50vh,15rem)]`); below md the phone
// cap is 15rem as well. The composer, toolbar and send included, stays on the
// page. jsdom has no boxes, so this spec is the one that measures them.
//
// The fixture is the row-scroll page plus `ThemeProvider`. Without that
// provider the phone toolbar's options sheet throws and the draft never
// paints.

const DESKTOP = { width: 1280, height: 800 } as const;
const PHONE = { width: 390, height: 844 } as const;
const DESKTOP_EDITOR_CAP_PX = 240;
const PHONE_EDITOR_CAP_PX = 240;
const LINE_COUNT = 80;

const VISIBLE =
  '[data-surface-kind="draft"][data-visible="true"] [data-testid="landing-draft-surface"]';
const EDITOR = `${VISIBLE} [data-testid="composer-editor"]`;
const COMPOSER = `${VISIBLE} [data-composer-placement]`;

const BoxSchema = z.object({
  top: z.number(),
  bottom: z.number(),
  height: z.number(),
});
type Box = z.infer<typeof BoxSchema>;

const EditorMetricsSchema = z.object({
  clientHeight: z.number(),
  scrollHeight: z.number(),
  innerHeight: z.number(),
});
type EditorMetrics = z.infer<typeof EditorMetricsSchema>;

async function openEditor(page: Page): Promise<Locator> {
  await page.goto(fixture("landing-draft-surface-cap"));
  const editor = page.locator(EDITOR);
  await expect(editor).toBeVisible();
  await expect(editor).toHaveAttribute("contenteditable", "true");
  await expect(page.locator(`${EDITOR} p.is-editor-empty`)).toBeVisible();
  await nextFrames(page, 2);
  return editor;
}

/**
 * Enter submits the composer, so a newline in `pressSequentially` would send
 * the draft. `fill` inserts the text, newlines included, without that key.
 */
async function typeTallDraft(editor: Locator): Promise<void> {
  const draft = Array.from({ length: LINE_COUNT }, () => "line").join("\n");
  await editor.click();
  await editor.fill(draft);
}

async function editorMetrics(page: Page): Promise<EditorMetrics> {
  return EditorMetricsSchema.parse(
    await page.evaluate((selector: string) => {
      const editor = document.querySelector(selector);
      if (!(editor instanceof HTMLElement)) {
        throw new Error("the composer editor is missing");
      }
      return {
        clientHeight: editor.clientHeight,
        scrollHeight: editor.scrollHeight,
        innerHeight: window.innerHeight,
      };
    }, EDITOR),
  );
}

/** The composer's own box: the wrapper of the editor, the toolbar and send. */
async function readComposerBox(page: Page): Promise<Box> {
  return BoxSchema.parse(
    await page.evaluate((selector: string) => {
      const composer = document.querySelector(selector);
      if (!(composer instanceof HTMLElement)) {
        throw new Error("the composer is missing");
      }
      const editor = composer.querySelector("[data-testid='composer-editor']");
      if (!(editor instanceof HTMLElement)) {
        throw new Error("the composer editor is missing");
      }
      let wrapper = editor;
      while (wrapper.parentElement !== composer) {
        const parent = wrapper.parentElement;
        if (!(parent instanceof HTMLElement)) {
          throw new Error("the composer wrapper is missing");
        }
        wrapper = parent;
      }
      const box = wrapper.getBoundingClientRect();
      return { top: box.top, bottom: box.bottom, height: box.height };
    }, COMPOSER),
  );
}

async function expectEditorScrollsWithin(
  page: Page,
  cap: number,
): Promise<void> {
  await expect
    .poll(async () => {
      const metrics = await editorMetrics(page);
      return (
        metrics.innerHeight > 0 &&
        metrics.clientHeight <= cap &&
        metrics.scrollHeight > metrics.clientHeight
      );
    })
    .toBe(true);
  const metrics = await editorMetrics(page);
  expect(metrics.clientHeight).toBeLessThanOrEqual(cap);
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight);
}

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("a tall draft scrolls inside the editor and keeps the composer on the page", async ({
    page,
  }) => {
    const editor = await openEditor(page);
    await typeTallDraft(editor);
    await expectEditorScrollsWithin(page, DESKTOP_EDITOR_CAP_PX);

    const after = await readComposerBox(page);
    expect(after.bottom).toBeLessThanOrEqual(DESKTOP.height);
  });
});

test.describe("phone", () => {
  test.use({ viewport: PHONE });

  test("a tall draft stays within the phone editor cap", async ({ page }) => {
    const editor = await openEditor(page);
    await typeTallDraft(editor);
    await expectEditorScrollsWithin(page, PHONE_EDITOR_CAP_PX);
  });
});
